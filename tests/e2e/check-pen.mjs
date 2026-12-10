// 기기 점검 화면(/check)의 펜 칸과, 캔버스를 기기 픽셀에 맞추는 도우미(canvasFit)를 실제 크롬으로 확인한다.
//
//   1부  /check 펜 칸: 보통 모드와 강제 다크 모드에서 종이·펜 선의 색, "지우기", 안내 글자, 크기 변화, GPU 복구
//   2부  진짜 화면 배율(1.5, 2, 1.25)로 띄운 크롬에서 캔버스 바탕 크기가 기기 픽셀과 맞는지
//   3부  canvasFit을 직접 불러서: 1픽셀 줄무늬가 흐려지지 않는지, 사파리 방식, 크기 상한, 배율 변화, 그만 지켜보기
//
// 실행: node tests/e2e/check-pen.mjs   (개발 서버가 켜져 있어야 한다. 기본 http://localhost:5180)
//
// 알아 둘 점
// - 배율을 "흉내"만 낸 창(deviceScaleFactor)에서는 브라우저가 알려 주는 기기 픽셀 크기가 진짜 화면 기준으로 나온다.
//   그래서 픽셀이 정확한지는 크롬을 --force-device-scale-factor로 띄운 창(viewport: null)에서만 본다.
// - 삼성 인터넷의 다크 모드는 PC에서 "비슷하게"만 만들 수 있다(lib.mjs의 forceDark). 색 값까지 같지는 않다.
// - 이 시험이 고장을 정말 잡아내는지는, 브라우저가 받는 파일을 일부러 망가뜨려 돌려 보는 방법으로 확인했다
//   (종이를 안 칠함, 투명하게 지움, 안내 글자를 맨 글자로 둠, 기기 픽셀 크기를 안 씀 … 21가지 모두 실패로 잡힘).
import { RENDER } from '../../src/board/config.js'
import {
  BASE_URL,
  capture,
  colorNear,
  createChecker,
  decodePng,
  forceDark,
  launch,
  mouseDrag,
  newTabletContext,
  penStroke,
  touch,
  watchConsole,
} from './lib.mjs'

const PAPER = '#fcfcfd' // PenCheck.jsx의 PAPER_COLOR
const PEN_INK = '#1f2329'
const MOUSE_INK = '#7b61ff'
const TOUCH_DOT = '#fae6e5' // 종이 위에 rgba(239, 106, 95, 0.15)를 한 번 칠한 색
const PEN_WIDTH = 7 // 필압 1로 그은 펜 선의 굵기 (CSS px): 1 + 필압 × 6
const HINT_TEXT = '여기에 써 보세요'
const MIN_HINT_CONTRAST = 150 // 안내 상자의 바탕색과 글자색 차이(R·G·B 차이의 합). 종이에 맨 글자를 올리면 다크 모드에서 20쯤 된다
const HOST_PATH = '/__canvas-fit-host__' // 3부에서 쓰는 빈 시험 화면 (파일은 없고, 아래 HOST_HTML을 직접 내준다)

const { check, report } = createChecker()
const consoleLogs = [] // 창마다 모은 콘솔 오류·경고
const blocked = { sockets: 0, requests: 0 }
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]', new URL(BASE_URL).hostname])

// ── 공통 도구 ──────────────────────────────────────────────────────────────

/**
 * 시험 창이 개발 서버 말고는 어디에도 연결하지 못하게 한다.
 * /check는 Firebase에 연결하려 한다. 시험이 인터넷 사정에 흔들리지 않고, 동시 접속 수도 쓰지 않게 막는다.
 * 웹소켓은 "열렸지만 아무 말도 오지 않는" 상태로 둔다(오류가 나지 않는다). 개발 서버의 자동 새로고침 소켓도
 * 같이 막아서, 시험 도중에 다른 파일이 고쳐져도 화면이 새로고침되지 않는다.
 */
async function isolate(context) {
  await context.routeWebSocket(/.*/, () => {
    blocked.sockets += 1
  })
  await context.route(
    (url) => !localHosts.has(url.hostname),
    (route) => {
      blocked.requests += 1
      return route.abort()
    },
  )
}

/** 화면이 두 번 그려지고 조금 더 지날 때까지 기다린다 (React가 글자를 바꾸는 것까지). */
function settle(page, ms = 80) {
  return page.evaluate(
    (wait) => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, wait)))),
    ms,
  )
}

/**
 * 화면을 캡처한다. 좌표는 CSS px로 준다.
 * (lib.mjs의 capture는 viewport가 없는 창, 곧 진짜 배율로 띄운 창에서 배율을 1로 본다. 그때는 여기서 곱해 준다.)
 */
async function shoot(page, dpr) {
  const image = await capture(page)
  const k = page.viewportSize() ? 1 : dpr
  return {
    image,
    devicePerCss: page.viewportSize() ? image.scale : dpr,
    hex: (point) => image.hex(point.x * k, point.y * k),
    px: (point) => image.px(point.x * k, point.y * k),
  }
}

const hexOf = (rgb) => `#${rgb.map((n) => n.toString(16).padStart(2, '0')).join('')}`
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const colourDistance = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2])
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const isLight = (hex) => luminance(rgbOf(hex)) > 200
const isDark = (hex) => luminance(rgbOf(hex)) < 80

/** point 둘레 1 CSS px 안에서 target에 가장 가까운 색. 가는 선은 픽셀 경계에 걸칠 수 있어서 쓴다. */
function closestColour(shot, point, target) {
  const want = rgbOf(target)
  let best = null
  for (let dy = -1; dy <= 1; dy += 0.5) {
    for (let dx = -1; dx <= 1; dx += 0.5) {
      const rgb = shot.px({ x: point.x + dx, y: point.y + dy })
      if (!best || colourDistance(rgb, want) < colourDistance(best, want)) best = rgb
    }
  }
  return hexOf(best)
}

/** point를 지나는 세로줄에서 target 색(오차 8)인 기기 픽셀을 센다 (가로로 그은 선의 굵기). */
function inkThickness(shot, point, target, reachCss = 10) {
  const { image, devicePerCss: k } = shot
  const ix = Math.round(point.x * k)
  let n = 0
  for (let iy = Math.round((point.y - reachCss) * k); iy <= Math.round((point.y + reachCss) * k); iy += 1) {
    const o = (iy * image.width + ix) * 4
    if (colorNear([image.data[o], image.data[o + 1], image.data[o + 2]], target, 8)) n += 1
  }
  return n
}

/** 상자(CSS px) 안에서 가장 흔한 색(바탕)과 거기서 가장 먼 색(글자)을 찾는다. */
function boxColours(shot, box) {
  const { image, devicePerCss: k } = shot
  const counts = new Map()
  for (let y = Math.ceil(box.y * k); y < Math.floor((box.y + box.height) * k); y += 1) {
    for (let x = Math.ceil(box.x * k); x < Math.floor((box.x + box.width) * k); x += 1) {
      const o = (y * image.width + x) * 4
      const key = (image.data[o] << 16) | (image.data[o + 1] << 8) | image.data[o + 2]
      counts.set(key, (counts.get(key) || 0) + 1)
    }
  }
  const toRgb = (key) => [key >> 16, (key >> 8) & 255, key & 255]
  const background = toRgb([...counts.entries()].sort((a, b) => b[1] - a[1])[0][0])
  let text = background
  for (const key of counts.keys()) {
    if (colourDistance(toRgb(key), background) > colourDistance(text, background)) text = toRgb(key)
  }
  return { background: hexOf(background), text: hexOf(text), contrast: colourDistance(text, background) }
}

/** from에서 to까지 곧게 긋는 점들 (필압 p). */
const line = (from, to, steps = 10, p = 1) =>
  Array.from({ length: steps + 1 }, (_, i) => ({
    x: from.x + ((to.x - from.x) * i) / steps,
    y: from.y + ((to.y - from.y) * i) / steps,
    p,
  }))

// ── /check 화면 도구 ───────────────────────────────────────────────────────

/** /check를 열고, 펜 칸의 캔버스가 맞춰질 때까지 기다린 뒤 화면 가운데로 가져온다. */
async function openCheck(context, label, { dark = false } = {}) {
  await isolate(context)
  const page = await context.newPage()
  consoleLogs.push(watchConsole(page, label))
  const cdp = dark ? await forceDark(context, page) : await context.newCDPSession(page)
  await page.goto(`${BASE_URL}/check`)
  // 캔버스의 처음 크기는 300 × 150이다. 그 값에서 바뀌면 칸에 맞춰진 것이다.
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector('canvas')
      return Boolean(canvas) && (canvas.width !== 300 || canvas.height !== 150)
    },
    null,
    { timeout: 15000 },
  )
  await centerPad(page)
  return { page, cdp }
}

async function centerPad(page) {
  await page.evaluate(() => document.querySelector('canvas').parentElement.scrollIntoView({ block: 'center' }))
  await settle(page)
}

/** 펜 칸 캔버스의 자리(화면 기준 CSS px)와 바탕 크기. */
function padInfo(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas')
    const rect = canvas.getBoundingClientRect()
    return {
      x: rect.left,
      y: rect.top,
      w: rect.width,
      h: rect.height,
      dpr: window.devicePixelRatio,
      backing: [canvas.width, canvas.height],
      cssSize: [canvas.style.width, canvas.style.height],
    }
  })
}

/** 펜 칸 안의 한 점 (fx, fy는 0~1 비율). */
const at = (g, fx, fy) => ({ x: g.x + g.w * fx, y: g.y + g.h * fy })
// 자주 보는 자리: 위쪽 가로 선의 가운데, 가운데 가로 선의 가운데, 아무것도 긋지 않는 빈 곳
const TOP = [0.5, 0.22]
const MIDDLE = [0.5, 0.5]
const EMPTY = [0.8, 0.8]
const acrossTop = (g) => line(at(g, 0.15, TOP[1]), at(g, 0.85, TOP[1]))
const acrossMiddle = (g) => line(at(g, 0.15, MIDDLE[1]), at(g, 0.85, MIDDLE[1]))

async function hintBox(page) {
  const hint = page.getByText(HINT_TEXT, { exact: true })
  return (await hint.count()) > 0 ? hint.boundingBox() : null
}

const pageText = (page) => page.evaluate(() => document.body.innerText)

/** GPU 프로세스를 죽이고, 펜 칸 캔버스가 비워졌다 되살아나는지 지켜본다. */
async function crashGpu(browser, page) {
  const outcome = page.evaluate(
    () =>
      new Promise((resolve) => {
        const canvas = document.querySelector('canvas')
        let lost = false
        canvas.addEventListener('contextlost', () => {
          lost = true
        })
        canvas.addEventListener('contextrestored', () => resolve('restored'))
        setTimeout(() => resolve(lost ? 'lost' : 'kept'), 8000)
      }),
  )
  const session = await browser.newBrowserCDPSession()
  await session.send('Browser.crashGpuProcess').catch(() => {})
  return outcome
}

// ── 1부: 색 ────────────────────────────────────────────────────────────────

async function checkColours(browser, { dark }) {
  const tag = dark ? '강제 다크' : '보통 모드'
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, colorScheme: 'light', locale: 'ko-KR' })
  try {
    const { page, cdp } = await openCheck(context, tag, { dark })
    let g = await padInfo(page)
    const m = {} // 잰 값 (두 모드를 견주려고 돌려준다)

    // 쓰기 전: 종이가 이미 칠해져 있고, 안내 글자가 자기 상자 안에서 읽힌다
    let shot = await shoot(page, g.dpr)
    const hint = await hintBox(page)
    m.pageBg = shot.hex({ x: 4, y: g.y + g.h / 2 })
    m.cardBg = shot.hex({ x: g.x - 12, y: g.y + g.h / 2 })
    m.paperBefore = shot.hex(at(g, ...EMPTY))
    check(`${tag}: 쓰기 전에도 종이색이 칠해져 있다`, m.paperBefore === PAPER, m.paperBefore)
    check(`${tag}: 처음에 안내 글자가 보인다`, hint !== null)
    if (hint) {
      // 안내 상자는 양 끝이 둥글다. 둥근 모서리 밖의 종이가 섞이지 않게 가운데 부분만 본다.
      const inside = { x: hint.x + hint.height / 2, y: hint.y + 2, width: hint.width - hint.height, height: hint.height - 4 }
      m.hint = boxColours(shot, inside)
      check(
        `${tag}: 안내 글자가 자기 상자 안에서 읽힌다`,
        m.hint.contrast >= MIN_HINT_CONTRAST,
        `바탕 ${m.hint.background} 글자 ${m.hint.text} 차이 ${m.hint.contrast}`,
      )
    }

    // 펜 선 A: 안내 글자 한가운데에서 시작한다 (안내 글자가 입력을 가로막지 않아야 한다)
    const start = hint ? { x: hint.x + hint.width / 2, y: hint.y + hint.height / 2 } : at(g, ...MIDDLE)
    const end = at(g, 0.22, 0.86)
    const onA = { x: start.x + (end.x - start.x) * 0.75, y: start.y + (end.y - start.y) * 0.75 }
    await penStroke(cdp, line(start, end))
    await settle(page)
    check(`${tag}: 쓰기 시작하면 안내 글자가 사라진다`, (await hintBox(page)) === null)

    // 펜 선 B: 위쪽에 가로로
    await penStroke(cdp, acrossTop(g))
    await settle(page)
    shot = await shoot(page, g.dpr)
    m.ink = shot.hex(at(g, ...TOP))
    m.inkA = shot.hex(onA)
    m.paper = shot.hex(at(g, ...EMPTY))
    m.thickness = inkThickness(shot, at(g, ...TOP), PEN_INK)
    check(`${tag}: 펜 선 위의 픽셀이 펜 색이다`, m.ink === PEN_INK, m.ink)
    check(`${tag}: 안내 글자 위에서 시작한 선도 그어진다`, m.inkA === PEN_INK, m.inkA)
    check(`${tag}: 빈 곳의 픽셀이 종이색이다`, m.paper === PAPER, m.paper)
    check(
      `${tag}: 펜 선의 굵기가 맞다`,
      Math.abs(m.thickness - PEN_WIDTH * shot.devicePerCss) <= 2,
      `${m.thickness}px (기대 ${PEN_WIDTH * shot.devicePerCss}px)`,
    )
    let text = await pageText(page)
    check(`${tag}: 펜으로 2번 쓴 것으로 센다`, text.includes('S펜 2 · 손가락 0 · 마우스 0'))
    check(`${tag}: 필압을 그대로 읽는다`, text.includes('1.00 ~ 1.00'))

    // 지우기: 종이색으로 돌아오고 안내 글자가 다시 나온다
    await page.getByRole('button', { name: '지우기' }).click()
    await centerPad(page)
    g = await padInfo(page)
    shot = await shoot(page, g.dpr)
    m.clearedInk = shot.hex(at(g, ...TOP))
    m.clearedPaper = shot.hex(at(g, ...EMPTY))
    check(`${tag}: 지우기 뒤 선이 있던 곳이 종이색이다`, m.clearedInk === PAPER, m.clearedInk)
    check(`${tag}: 지우기 뒤 빈 곳도 종이색이다`, m.clearedPaper === PAPER, m.clearedPaper)
    check(`${tag}: 지우기 뒤 안내 글자가 다시 보인다`, (await hintBox(page)) !== null)
    text = await pageText(page)
    check(`${tag}: 지우기 뒤 횟수가 0으로 돌아간다`, text.includes('S펜 0 · 손가락 0 · 마우스 0'))

    // 칸 크기가 바뀌면: 캔버스가 다시 맞춰지고(그림은 지워진다) 곧바로 종이색이 칠해진다
    await penStroke(cdp, acrossTop(g))
    await settle(page)
    const before = g.backing
    await page.evaluate(() => {
      document.querySelector('canvas').parentElement.style.height = '281px'
    })
    await centerPad(page)
    g = await padInfo(page)
    shot = await shoot(page, g.dpr)
    m.resizedInk = shot.hex(at(g, ...TOP))
    m.resizedPaper = shot.hex(at(g, ...EMPTY))
    check(
      `${tag}: 칸 높이를 바꾸면 캔버스 바탕 크기도 바뀐다`,
      g.backing[1] !== before[1] && Math.abs(g.backing[1] - g.h * g.dpr) <= 1,
      `${before.join('×')} → ${g.backing.join('×')}`,
    )
    check(
      `${tag}: 크기가 바뀐 뒤에도 종이색이다 (그렸던 선은 지워진다)`,
      m.resizedInk === PAPER && m.resizedPaper === PAPER,
      `${m.resizedInk} ${m.resizedPaper}`,
    )

    if (!dark) {
      // 마우스(PC)로도 선이 그어진다
      await mouseDrag(cdp, acrossMiddle(g))
      await settle(page)
      shot = await shoot(page, g.dpr)
      m.mouseInk = closestColour(shot, at(g, ...MIDDLE), MOUSE_INK)
      check('보통 모드: 마우스 선이 보라색으로 그어진다', colorNear(m.mouseInk, MOUSE_INK, 12), m.mouseInk)
      check('보통 모드: 마우스 입력으로 센다', (await pageText(page)).includes('S펜 1 · 손가락 0 · 마우스 1'))
    } else {
      // GPU가 죽었다 살아나면 캔버스가 투명하게 비워진다. 그때도 종이가 다시 칠해져야 한다.
      // (다크 모드에서만 본다: 보통 모드에서는 비워진 캔버스 뒤의 CSS 배경이 종이와 같은 색이라 구별되지 않는다.)
      await penStroke(cdp, acrossMiddle(g))
      await settle(page)
      m.gpu = await crashGpu(browser, page)
      await settle(page, 400)
      shot = await shoot(page, g.dpr)
      m.restoredPaper = shot.hex(at(g, ...EMPTY))
      m.restoredInk = shot.hex(at(g, ...MIDDLE))
      const what = {
        restored: '캔버스가 비워졌다가 되살아남',
        kept: 'GPU 캔버스가 아니라서 비워지지 않음',
        lost: '8초 안에 되살아나지 않아 확인하지 못함',
      }
      check(
        '강제 다크: GPU가 죽었다 살아난 뒤에도 종이색이다',
        m.gpu === 'lost' || m.restoredPaper === PAPER,
        `${what[m.gpu]}, 종이 ${m.restoredPaper}, 선이 있던 곳 ${m.restoredInk}`,
      )
    }
    return m
  } finally {
    await context.close()
  }
}

/** 태블릿 흉내 창(배율 2는 흉내일 뿐이다): 기기 픽셀 크기를 믿을 수 없을 때도 배율에 맞게 그려진다. */
async function checkEmulatedTablet(browser) {
  const tag = '태블릿 흉내(배율 2)'
  const context = await newTabletContext(browser, { colorScheme: 'light' })
  try {
    const { page, cdp } = await openCheck(context, tag)
    const g = await padInfo(page)
    check(
      `${tag}: 캔버스 바탕 크기가 CSS 크기 × 배율이다`,
      Math.abs(g.backing[0] - g.w * g.dpr) <= 1 && Math.abs(g.backing[1] - g.h * g.dpr) <= 1,
      `바탕 ${g.backing.join('×')}, CSS ${g.w}×${g.h} (${g.cssSize.join(', ')})`,
    )
    await penStroke(cdp, acrossTop(g))
    const finger = at(g, 0.5, 0.6)
    await touch(cdp, 'touchStart', [{ id: 1, ...finger }])
    await touch(cdp, 'touchEnd', [])
    await settle(page)
    const shot = await shoot(page, g.dpr)
    const ink = shot.hex(at(g, ...TOP))
    const dot = shot.hex(finger)
    const thickness = inkThickness(shot, at(g, ...TOP), PEN_INK)
    check(`${tag}: 펜 선이 제자리에 제 색으로 그어진다`, ink === PEN_INK, ink)
    check(`${tag}: 펜 선의 굵기가 배율에 맞다`, Math.abs(thickness - PEN_WIDTH * 2) <= 2, `${thickness}px (기대 ${PEN_WIDTH * 2}px)`)
    check(`${tag}: 손가락은 옅은 동그라미만 남긴다`, colorNear(dot, TOUCH_DOT, 3), dot)
    check(`${tag}: 펜과 손가락을 따로 센다`, (await pageText(page)).includes('S펜 1 · 손가락 1 · 마우스 0'))
  } finally {
    await context.close()
  }
}

// ── 2부: 진짜 배율에서 캔버스 크기 ─────────────────────────────────────────

/** 펜 칸의 캔버스가 화면의 기기 픽셀과 맞는지 잰다. (이 함수는 브라우저 안에서 돈다) */
async function measurePad() {
  const { observeDeviceSize } = await import('/src/board/render/canvasFit.js')
  const canvas = document.querySelector('canvas')
  // 펜 칸과 같은 상자를 한 번 더 지켜봐서, 화면이 받은 것과 같은 크기 정보를 얻는다
  const size = await new Promise((resolve) => {
    const stop = observeDeviceSize(canvas.parentElement, (value) => {
      stop()
      resolve(value)
    })
  })
  // 캔버스 "자신"이 화면에서 차지하는 기기 픽셀 수. 바탕 크기와 같아야 그림이 늘어나지 않는다.
  const own = await new Promise((resolve) => {
    const observer = new ResizeObserver(([entry]) => {
      observer.disconnect()
      const box = entry.devicePixelContentBoxSize[0]
      resolve([box.inlineSize, box.blockSize])
    })
    observer.observe(canvas, { box: 'device-pixel-content-box' })
  })
  const rect = canvas.getBoundingClientRect()
  return {
    dpr: window.devicePixelRatio,
    inner: [window.innerWidth, window.innerHeight],
    backing: [canvas.width, canvas.height],
    css: [rect.width, rect.height],
    size,
    own,
  }
}

async function checkRealScale(browser, scale) {
  const tag = `배율 ${scale}`
  const context = await browser.newContext({ viewport: null, colorScheme: 'light', locale: 'ko-KR' })
  try {
    const { page, cdp } = await openCheck(context, tag)

    const judge = (m, when) => {
      const viaCss = [m.css[0] * m.dpr, m.css[1] * m.dpr]
      const numbers =
        `바탕 ${m.backing.join('×')}, CSS 크기 × 배율 ${viaCss.map((n) => n.toFixed(3)).join('×')}, ` +
        `캔버스가 차지한 기기 픽셀 ${m.own.join('×')}`
      check(
        `${tag}${when}: 바탕 크기와 CSS 크기 × 배율의 차이가 1px 이하`,
        Math.abs(m.backing[0] - viaCss[0]) <= 1 && Math.abs(m.backing[1] - viaCss[1]) <= 1,
        numbers,
      )
      check(
        `${tag}${when}: 브라우저가 알려 준 기기 픽셀 크기 그대로다 (exact)`,
        m.size.exact === true && m.size.deviceWidth === m.backing[0] && m.size.deviceHeight === m.backing[1],
        JSON.stringify(m.size),
      )
      check(
        `${tag}${when}: 캔버스가 화면에서 차지하는 기기 픽셀 수 = 바탕 크기 (늘어나지 않는다)`,
        m.own[0] === m.backing[0] && m.own[1] === m.backing[1],
        numbers,
      )
      // 상자가 기기 픽셀로 딱 떨어지는 축에서는 CSS 크기 × 배율이 곧 바탕 크기다 (0.01px 안).
      // 소수로 남는 축은 브라우저가 가까운 픽셀 경계에 맞추므로, 위의 "차지하는 기기 픽셀 수"로 확인한다.
      for (const axis of [0, 1]) {
        if (Math.abs(viaCss[axis] - Math.round(viaCss[axis])) > 0.01) continue
        check(
          `${tag}${when}: ${axis ? '세로' : '가로'}가 기기 픽셀로 딱 떨어지면 CSS 크기 × 배율 = 바탕 크기 (0.01px 안)`,
          Math.abs(viaCss[axis] - m.backing[axis]) <= 0.01,
          `${viaCss[axis]} vs ${m.backing[axis]}`,
        )
      }
      check(`${tag}${when}: 한 변이 ${RENDER.maxSidePx}px 이하`, Math.max(...m.backing) <= RENDER.maxSidePx)
    }

    let m = await page.evaluate(measurePad)
    check(
      `${tag}: 크롬이 진짜 배율 ${scale}로 떠 있다`,
      Math.abs(m.dpr - scale) < 1e-6,
      `devicePixelRatio ${m.dpr}, 창 ${m.inner.join('×')}`,
    )
    judge(m, '')

    // 칸의 크기와 자리를 소수로 바꿔도 맞는다
    await page.evaluate(() => {
      const pad = document.querySelector('canvas').parentElement
      pad.style.height = '287.3px'
      pad.style.marginLeft = '0.4px'
    })
    await centerPad(page)
    m = await page.evaluate(measurePad)
    judge(m, ' (칸 크기를 소수로 바꾼 뒤)')

    // 그 배율에서 펜 선이 제자리에, 제 굵기로 그어진다
    const g = await padInfo(page)
    await penStroke(cdp, acrossTop(g))
    await settle(page)
    const shot = await shoot(page, g.dpr)
    const ink = shot.hex(at(g, ...TOP))
    const paper = shot.hex(at(g, ...EMPTY))
    const thickness = inkThickness(shot, at(g, ...TOP), PEN_INK)
    check(`${tag}: 펜 선과 종이의 색`, ink === PEN_INK && paper === PAPER, `선 ${ink} 종이 ${paper}`)
    check(
      `${tag}: 펜 선의 굵기가 배율에 맞다`,
      Math.abs(thickness - PEN_WIDTH * scale) <= 2,
      `${thickness}px (기대 ${PEN_WIDTH * scale}px)`,
    )
  } finally {
    await context.close()
  }
}

// ── 3부: canvasFit 직접 시험 ───────────────────────────────────────────────

const HOST_HTML = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<title>canvasFit 시험</title>
<link rel="icon" href="data:,">
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; background: #fff; }
  #box { position: absolute; left: 31.3px; top: 17.7px; width: 400.4px; height: 300.6px; }
  #box { border: 3px solid #888; overflow: hidden; }
  #box canvas { position: absolute; left: 0; top: 0; width: 100%; height: 100%; display: block; }
</style>
</head>
<body><div id="box"><canvas></canvas></div></body>
</html>`

/** 시험 화면 안에 넣는 도구. window.T 에 모아 둔다. (이 함수는 브라우저 안에서 돈다) */
function installHarness() {
  const box = document.getElementById('box')
  const canvas = box.querySelector('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: false })
  const RealObserver = window.ResizeObserver
  const realMatchMedia = window.matchMedia
  const realDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio')
  const T = (window.T = { box, canvas, sizes: [], frame: 0, own: null, queries: [], refused: 0, stop: null, setCss: false, only: null })

  // 프레임 번호: onChange가 "같은 프레임 안에서" 불렸는지 보려고 센다
  const tick = () => {
    T.frame += 1
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  T.frames = (n = 2) =>
    new Promise((resolve) => {
      const step = () => (n-- > 0 ? requestAnimationFrame(step) : resolve())
      step()
    })
  /** 다음 프레임이 시작될 때 fn을 부르고, 그 프레임 번호를 돌려준다. */
  T.inFrame = (fn) =>
    new Promise((resolve) => {
      requestAnimationFrame(() => {
        fn()
        resolve(T.frame)
      })
    })

  // 캔버스 "자신"이 화면에서 차지하는 기기 픽셀 수
  new RealObserver(([entry]) => {
    const size = entry.devicePixelContentBoxSize[0]
    T.own = [size.inlineSize, size.blockSize]
  }).observe(canvas, { box: 'device-pixel-content-box' })

  // 창에 건 resize 듣개를 센다 (그만 지켜본 뒤 남는 것이 없는지 보려고)
  const resizeListeners = new Set()
  const addListener = window.addEventListener.bind(window)
  const removeListener = window.removeEventListener.bind(window)
  window.addEventListener = (type, fn, options) => {
    if (type === 'resize') {
      resizeListeners.add(fn)
      if (T.only === 'media') return // 창 크기 신호를 끊어 둔다
    }
    addListener(type, fn, options)
  }
  window.removeEventListener = (type, fn, options) => {
    if (type === 'resize') resizeListeners.delete(fn)
    removeListener(type, fn, options)
  }
  // 배율이 바뀌는 것을 알려 주는 진짜 신호 두 가지 가운데 하나만 남긴다 ('media' | 'resize' | null = 둘 다)
  T.keepOnly = (signal) => {
    T.only = signal
    const silent = () => ({ media: 'not all', matches: false, addEventListener() {}, removeEventListener() {} })
    window.matchMedia = signal === 'resize' ? silent : realMatchMedia
  }

  // 1픽셀 줄무늬: 왼쪽 반은 세로줄, 오른쪽 반은 가로줄. 캔버스가 조금이라도 늘어나면 회색으로 뭉개진다.
  T.paint = () => {
    const w = canvas.width
    const h = canvas.height
    const half = Math.floor(w / 2)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = '#000'
    for (let x = 0; x < half; x += 2) ctx.fillRect(x, 0, 1, h)
    for (let y = 0; y < h; y += 2) ctx.fillRect(half, y, w - half, 1)
  }

  T.start = async ({ setCss }) => {
    T.fit = await import('/src/board/render/canvasFit.js')
    T.setCss = setCss
    T.sizes = []
    T.stop = T.fit.observeDeviceSize(box, (size) => {
      T.sizes.push({ ...size, frame: T.frame })
      T.fit.applyCanvasSize(canvas, size, { setCssSize: T.setCss })
      T.paint()
    })
    await T.frames()
  }
  T.end = () => {
    T.stop?.()
    T.stop = null
    canvas.style.width = ''
    canvas.style.height = ''
  }
  T.place = async (left, top, width, height) => {
    Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` })
    await T.frames()
    return T.state()
  }
  T.state = () => {
    const rect = canvas.getBoundingClientRect()
    return {
      dpr: window.devicePixelRatio,
      rect: [rect.left, rect.top, rect.width, rect.height],
      backing: [canvas.width, canvas.height],
      cssSize: [canvas.style.width, canvas.style.height],
      own: T.own,
      calls: T.sizes.length,
      last: T.sizes[T.sizes.length - 1] ?? null,
      queries: T.queries.map((query) => ({ media: query.media, listeners: query.listeners.size })),
      resizeListeners: resizeListeners.size,
    }
  }

  // 사파리 흉내: device-pixel-content-box를 모르고(오류), 기기 픽셀 크기도 알려 주지 않는다
  T.fakeSafari = (on) => {
    if (!on) {
      window.ResizeObserver = RealObserver
      return
    }
    window.ResizeObserver = class {
      constructor(callback) {
        const strip = (entry) => ({ target: entry.target, contentRect: entry.contentRect, contentBoxSize: entry.contentBoxSize })
        this.inner = new RealObserver((entries) => callback(entries.map(strip), this))
      }
      observe(target, options) {
        if (options?.box === 'device-pixel-content-box') {
          T.refused += 1
          throw new TypeError('모르는 box 값')
        }
        this.inner.observe(target, options)
      }
      unobserve(target) {
        this.inner.unobserve(target)
      }
      disconnect() {
        this.inner.disconnect()
      }
    }
  }

  // 배율 지켜보기를 가로채서, 걸린 조건과 듣개 수를 본다
  T.fakeMatchMedia = (on) => {
    T.queries = []
    if (!on) {
      window.matchMedia = realMatchMedia
      return
    }
    window.matchMedia = (media) => {
      const query = {
        media,
        matches: true,
        listeners: new Set(),
        addEventListener(type, fn) {
          if (type === 'change') this.listeners.add(fn)
        },
        removeEventListener(type, fn) {
          if (type === 'change') this.listeners.delete(fn)
        },
      }
      T.queries.push(query)
      return query
    }
  }
  /** 가장 최근에 건 배율 조건이 "달라졌다"고 알리게 한다. */
  T.fireQuery = (index = T.queries.length - 1) => {
    for (const fn of [...T.queries[index].listeners]) fn({ matches: false, media: T.queries[index].media })
  }
  T.fakeDpr = (value) => {
    if (value === null) Object.defineProperty(window, 'devicePixelRatio', realDpr)
    else Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => value })
  }
}

/** 캡처에서 줄무늬가 흐려지지 않은 비율 (1 = 모든 픽셀이 검정 또는 흰색이고 옆·아래 픽셀과 반대). */
function stripeScore(image, state) {
  const k = state.dpr
  const left = state.rect[0] * k
  const top = state.rect[1] * k
  const [w, h] = state.backing
  const half = Math.floor(w / 2)
  const margin = 4 // 캔버스의 첫 픽셀이 어느 기기 픽셀에 놓였는지는 1px까지 모른다. 가장자리와 가운데 경계는 건너뛴다.
  const value = (x, y) => {
    const o = (y * image.width + x) * 4
    const r = image.data[o]
    return r === image.data[o + 1] && r === image.data[o + 2] && (r === 0 || r === 255) ? r : -1
  }
  const y0 = Math.ceil(top) + margin
  const y1 = Math.floor(top + h) - margin
  let good = 0
  let total = 0
  // 왼쪽 반(세로줄): 오른쪽 이웃과 반대여야 한다
  for (let y = y0; y < y1; y += 1) {
    for (let x = Math.ceil(left) + margin; x < Math.floor(left) + half - margin; x += 1) {
      const a = value(x, y)
      total += 1
      if (a >= 0 && value(x + 1, y) === 255 - a) good += 1
    }
  }
  // 오른쪽 반(가로줄): 아래 이웃과 반대여야 한다
  for (let y = y0; y < y1 - 1; y += 1) {
    for (let x = Math.ceil(left) + half + margin; x < Math.floor(left) + w - margin; x += 1) {
      const a = value(x, y)
      total += 1
      if (a >= 0 && value(x, y + 1) === 255 - a) good += 1
    }
  }
  return total ? good / total : 0
}

// 상자를 놓는 자리와 크기 (CSS px). 기기 픽셀로 딱 떨어지지 않게 소수를 섞었다.
const LAYOUTS = [
  [31.3, 17.7, 400.4, 300.6],
  [30, 20, 401, 301],
  [33.33, 21.21, 517.77, 333.33],
  [40.5, 44.2, 480.1, 290.9],
  [36.6, 40.4, 455.5, 312.3],
  [25.9, 33.1, 503.7, 287.2],
]

async function openHost(context, label) {
  await isolate(context)
  await context.route(`**${HOST_PATH}`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: HOST_HTML }))
  const page = await context.newPage()
  consoleLogs.push(watchConsole(page, label))
  await page.goto(`${BASE_URL}${HOST_PATH}`)
  await page.evaluate(installHarness)
  return page
}

const sameBox = (a, b) => a[0] === b[0] && a[1] === b[1]

/** 줄무늬 시험: 여러 배치에서 캔버스가 기기 픽셀과 1:1인지 캡처로 확인한다. */
async function checkStripes(browser, scale) {
  const tag = `배율 ${scale} 줄무늬`
  const context = await browser.newContext({ viewport: null, colorScheme: 'light' })
  try {
    const page = await openHost(context, tag)
    const snap = async () => decodePng(await page.screenshot({ type: 'png' }))
    const place = (layout) => page.evaluate((args) => window.T.place(...args), layout)

    // (가) 보통 브라우저: 기기 픽셀 크기를 그대로 받는다
    for (const setCss of [false, true]) {
      const how = setCss ? 'setCssSize: true' : 'CSS 100%'
      await page.evaluate((value) => window.T.start({ setCss: value }), setCss)
      let worst = 1
      let exact = 0
      let own = 0
      let snapMax = 0
      for (const layout of LAYOUTS) {
        const state = await place(layout)
        const size = state.last
        if (size.exact && !size.capped && size.dpr === state.dpr) exact += 1
        if (sameBox(state.own, state.backing)) own += 1
        snapMax = Math.max(
          snapMax,
          Math.abs(size.deviceWidth - size.cssWidth * size.dpr),
          Math.abs(size.deviceHeight - size.cssHeight * size.dpr),
        )
        worst = Math.min(worst, stripeScore(await snap(), state))
      }
      check(`${tag}: 정확 모드(${how}) — 모든 배치에서 exact`, exact === LAYOUTS.length, `${exact} / ${LAYOUTS.length}`)
      check(
        `${tag}: 정확 모드(${how}) — 캔버스가 차지하는 기기 픽셀 수 = 바탕 크기`,
        own === LAYOUTS.length,
        `${own} / ${LAYOUTS.length}`,
      )
      check(`${tag}: 정확 모드(${how}) — 줄무늬가 흐려지지 않는다`, worst >= 0.999, `가장 나쁜 배치의 선명한 픽셀 비율 ${worst.toFixed(4)}`)
      check(`${tag}: 정확 모드(${how}) — 기기 픽셀 크기와 CSS 크기 × 배율의 차이는 1px 미만`, snapMax < 1, `가장 큰 차이 ${snapMax.toFixed(3)}px`)
      await page.evaluate(() => window.T.end())
    }

    // (나) 자리만 0.1px씩 옮긴다: CSS 크기는 그대로인데 픽셀 경계에 걸리는 모양이 달라져 기기 픽셀 수가 바뀐다.
    //      (보통 방식의 크기 지켜보기는 이때 조용하다. device-pixel-content-box로 지켜봐야 따라갈 수 있다.)
    await page.evaluate(() => window.T.start({ setCss: false }))
    let moved = 0
    let followed = 0
    let previous = null
    for (let i = 0; i <= 10; i += 1) {
      const state = await place([31 + i * 0.1, 17.7, 400.4, 300.6])
      if (previous !== null && state.backing[0] !== previous) moved += 1
      previous = state.backing[0]
      if (sameBox(state.own, state.backing)) followed += 1
    }
    check(
      `${tag}: 자리만 옮겨서 기기 픽셀 수가 달라져도 캔버스가 따라간다`,
      moved >= 1 && followed === 11,
      `가로 픽셀 수가 ${moved}번 달라짐, 11번 중 ${followed}번 맞음`,
    )

    // (다) 일부러 1픽셀 틀리게: 이 시험이 흐려짐을 잡아내는지 확인
    const wrong = await page.evaluate(async () => {
      window.T.canvas.width += 1
      window.T.canvas.height += 1
      window.T.paint()
      await window.T.frames()
      return window.T.state()
    })
    const blurred = stripeScore(await snap(), wrong)
    check(`${tag}: 바탕 크기가 1픽셀 틀리면 줄무늬가 뭉개진다 (시험이 민감한지)`, blurred < 0.9, `선명한 픽셀 비율 ${blurred.toFixed(4)}`)
    await page.evaluate(() => window.T.end())

    // (라) 사파리 흉내: 어림값(반올림)으로 맞추고, CSS 크기를 "바탕 ÷ 배율"로 넣어야 흐려지지 않는다
    await page.evaluate(() => window.T.fakeSafari(true))
    await page.evaluate(() => window.T.start({ setCss: true }))
    let worst = 1
    let rounded = 0
    let cssMax = 0
    for (const layout of LAYOUTS) {
      const state = await place(layout)
      const size = state.last
      const expected = [Math.round(size.cssWidth * state.dpr), Math.round(size.cssHeight * state.dpr)]
      if (!size.exact && sameBox([size.deviceWidth, size.deviceHeight], expected) && size.dpr === state.dpr) rounded += 1
      cssMax = Math.max(
        cssMax,
        Math.abs(state.rect[2] * state.dpr - state.backing[0]),
        Math.abs(state.rect[3] * state.dpr - state.backing[1]),
      )
      worst = Math.min(worst, stripeScore(await snap(), state))
    }
    const refused = await page.evaluate(() => window.T.refused)
    check(
      `${tag}: 사파리 흉내 — box 값이 거절돼도 보통 방식으로 지켜보고 반올림한 크기를 쓴다`,
      refused >= 1 && rounded === LAYOUTS.length,
      `거절 ${refused}번, 반올림 크기 ${rounded} / ${LAYOUTS.length}`,
    )
    check(`${tag}: 사파리 흉내 — 캔버스의 CSS 크기 × 배율 = 바탕 크기 (0.01px 안)`, cssMax <= 0.01, `가장 큰 차이 ${cssMax.toFixed(4)}px`)
    check(`${tag}: 사파리 흉내(setCssSize: true) — 줄무늬가 흐려지지 않는다`, worst >= 0.999, `가장 나쁜 배치의 선명한 픽셀 비율 ${worst.toFixed(4)}`)
    await page.evaluate(() => window.T.end())

    // 참고 숫자: 어림값인데 CSS를 100%로 두면 몇 가지 배치에서 늘어나는가 (setCssSize가 필요한 이유)
    await page.evaluate(() => window.T.start({ setCss: false }))
    let stretched = 0
    for (const layout of LAYOUTS) {
      const state = await place(layout)
      if (!sameBox(state.own, state.backing)) stretched += 1
    }
    await page.evaluate(() => {
      window.T.end()
      window.T.fakeSafari(false)
    })
    return `${stretched} / ${LAYOUTS.length}`
  } finally {
    await context.close()
  }
}

/** 숫자표, 0 크기, 같은 숫자, 크기 상한, 배율 변화, 그만 지켜보기. (진짜 배율로 띄운 창에서) */
async function checkBehaviour(browser, scale) {
  const tag = 'canvasFit'
  const context = await browser.newContext({ viewport: null, colorScheme: 'light' })
  try {
    const page = await openHost(context, tag)
    const run = (fn, arg) => page.evaluate(fn, arg)
    const state = () => page.evaluate(() => window.T.state())
    const text = (value) => JSON.stringify(value)
    const fills = (s) => s.cssSize.join() === '100%,100%'

    // 계산만 따로: 숫자표
    const table = await run(async () => {
      const { resolveDeviceSize } = await import('/src/board/render/canvasFit.js')
      return [
        resolveDeviceSize(800, 600, 1.5, { width: 1200, height: 900 }),
        resolveDeviceSize(333.3, 222.2, 1.5, { width: 500, height: 333 }),
        resolveDeviceSize(333.3, 222.2, 2, { width: 334, height: 222 }),
        resolveDeviceSize(333.3, 222.2, 2, null),
        resolveDeviceSize(2560, 1440, 2, { width: 5120, height: 2880 }),
        resolveDeviceSize(5000, 10, 1, null),
        resolveDeviceSize(10000, 0.6, 1, null),
        resolveDeviceSize(0, 100, 2, null),
        resolveDeviceSize(100, 0.2, 1, null),
        resolveDeviceSize(0.2, 100, 1, { width: 0, height: 100 }),
      ]
    })
    // want의 exact·capped는 1(참)·0(거짓)으로 적는다
    const same = (got, want) => got !== null && Object.entries(want).every(([key, value]) => Math.abs(got[key] - value) < 1e-9)
    const expectRow = (name, row, want) => check(`${tag}: ${name}`, same(table[row], want), text(table[row]))
    const want = (deviceWidth, deviceHeight, dpr, exact, capped) => ({ deviceWidth, deviceHeight, dpr, exact, capped })
    expectRow('기기 픽셀 크기를 받으면 그대로 쓴다', 0, want(1200, 900, 1.5, 1, 0))
    expectRow('픽셀 경계에 맞추느라 생긴 차이(1px 미만)는 믿는다', 1, want(500, 333, 1.5, 1, 0))
    expectRow('배율과 맞지 않는 크기(기기 흉내)는 믿지 않고 반올림한다', 2, want(667, 444, 2, 0, 0))
    expectRow('기기 픽셀 크기를 모르면 반올림한다', 3, want(667, 444, 2, 0, 0))
    expectRow('5120 × 2880은 같은 비율로 4096 × 2304가 되고 배율도 2 → 1.6', 4, want(4096, 2304, 1.6, 0, 1))
    expectRow('어림값도 상한을 지킨다', 5, want(4096, 8, 0.8192, 0, 1))
    expectRow('줄여도 한 변은 1 이상', 6, want(4096, 1, 0.4096, 0, 1))
    check(`${tag}: 크기가 0이면 알릴 것이 없다 (null)`, table.slice(7).every((row) => row === null), text(table.slice(7)))

    // 숨겨진 상자에서 시작: 보이게 되는 프레임에 처음 한 번 알린다
    await run(() => {
      window.T.box.style.display = 'none'
    })
    await run(() => window.T.start({ setCss: true }))
    let s = await state()
    check(`${tag}: 숨겨진 상자(크기 0)는 알리지 않는다`, s.calls === 0, `${s.calls}번`)
    let frame = await run(() =>
      window.T.inFrame(() => {
        window.T.box.style.display = ''
      }),
    )
    await run(() => window.T.frames())
    s = await state()
    check(`${tag}: 크기를 알게 되면 한 번 알린다`, s.calls === 1 && s.last.exact === true, `${s.calls}번`)
    check(`${tag}: 그 알림은 같은 프레임 안에서 온다 (화면을 칠하기 전)`, s.last.frame === frame, `바꾼 프레임 ${frame}, 알린 프레임 ${s.last.frame}`)
    check(`${tag}: 정확한 크기면 캔버스는 상자를 꽉 채운다 (100%)`, fills(s) && sameBox(s.own, s.backing), s.cssSize.join(', '))

    // 같은 숫자는 두 번 알리지 않는다
    await run(async () => {
      window.T.box.style.display = 'none'
      await window.T.frames()
      window.T.box.style.display = ''
      await window.T.frames()
    })
    s = await state()
    check(`${tag}: 숨겼다 다시 보여도 크기가 같으면 알리지 않는다`, s.calls === 1, `${s.calls}번`)
    const applied = await run(() => {
      const { canvas, fit, sizes } = window.T
      const size = sizes[sizes.length - 1]
      const wider = { ...size, deviceWidth: size.deviceWidth + 1 }
      return [fit.applyCanvasSize(canvas, size), fit.applyCanvasSize(canvas, wider), fit.applyCanvasSize(canvas, size)]
    })
    check(`${tag}: applyCanvasSize는 바탕 크기가 바뀔 때만 true`, applied.join() === 'false,true,true', applied.join(', '))

    // 크기가 바뀌면 같은 프레임 안에서 알린다
    frame = await run(() =>
      window.T.inFrame(() => {
        window.T.box.style.width = '433.3px'
      }),
    )
    await run(() => window.T.frames())
    s = await state()
    check(
      `${tag}: 크기가 바뀌면 같은 프레임 안에서 알린다`,
      s.calls === 2 && s.last.frame === frame,
      `${s.calls}번, 프레임 ${frame} → ${s.last.frame}`,
    )

    // 크기 상한: 아주 큰 상자
    s = await run(() => window.T.place(0, 0, 3600, 200.4))
    const big = s.last
    check(
      `${tag}: 한 변이 ${RENDER.maxSidePx}px를 넘으면 같은 비율로 줄인다`,
      big.capped === true && big.exact === false && big.deviceWidth === RENDER.maxSidePx && s.backing[0] === RENDER.maxSidePx,
      text(big),
    )
    check(
      `${tag}: 줄인 만큼 dpr도 줄어든다 (CSS px × dpr = 바탕)`,
      big.dpr < scale &&
        Math.abs(big.cssWidth * big.dpr - big.deviceWidth) <= 1.5 &&
        Math.abs(big.cssHeight * big.dpr - big.deviceHeight) <= 1.5,
      `dpr ${big.dpr.toFixed(4)}, ${big.cssWidth}×${big.cssHeight} CSS → ${big.deviceWidth}×${big.deviceHeight}`,
    )
    check(
      `${tag}: 줄인 캔버스는 CSS로 상자를 꽉 채운다`,
      fills(s) && Math.abs(s.rect[2] - big.cssWidth) < 0.01 && Math.abs(s.rect[3] - big.cssHeight) < 0.01,
      `${s.cssSize.join(', ')} → ${s.rect[2]}×${s.rect[3]}`,
    )
    s = await run(() => window.T.place(31.3, 17.7, 400.4, 300.6))
    check(
      `${tag}: 다시 작아지면 정확한 크기로 돌아온다`,
      s.last.exact === true && s.last.capped === false && sameBox(s.own, s.backing),
      text(s.last),
    )
    await run(() => window.T.end())

    // ── 배율 변화 ──
    await run(() => window.T.fakeMatchMedia(true))
    await run(() => window.T.start({ setCss: true }))
    /** 지금까지 건 조건이 count개이고, 가장 최근 것(배율 dpr)만 듣고 있는가 (옛 조건의 듣개는 떼었는가) */
    const armed = (st, count, dpr) =>
      st.queries.length === count &&
      st.queries[count - 1].media === `(resolution: ${dpr}dppx)` &&
      st.queries.every((query, i) => query.listeners === (i === count - 1 ? 1 : 0))
    s = await state()
    check(
      `${tag}: 지금 배율을 지켜보는 조건과 창 크기 듣개를 건다`,
      s.calls === 1 && armed(s, 1, scale) && s.resizeListeners === 1,
      `${text(s.queries)}, resize 듣개 ${s.resizeListeners}개`,
    )

    // (가) 배율 조건이 알려 줄 때
    frame = await run(() =>
      window.T.inFrame(() => {
        window.T.fakeDpr(3)
        window.T.fireQuery()
      }),
    )
    await run(() => window.T.frames())
    s = await state()
    check(
      `${tag}: 배율이 바뀌면 같은 프레임 안에서 새 배율로 알린다`,
      s.calls === 2 && s.last.dpr === 3 && s.last.frame === frame,
      `${s.calls}번, dpr ${s.last.dpr}, 프레임 ${frame} → ${s.last.frame}`,
    )
    check(
      `${tag}: 배율과 맞지 않는 기기 픽셀 크기는 버리고 반올림한다`,
      s.last.exact === false && s.last.deviceWidth === Math.round(s.last.cssWidth * 3) && s.backing[0] === s.last.deviceWidth,
      text(s.last),
    )
    check(
      `${tag}: 어림값이면 CSS 크기를 "바탕 ÷ 배율" px로 넣는다`,
      s.cssSize.every((value) => value.endsWith('px')) &&
        Math.abs(parseFloat(s.cssSize[0]) * 3 - s.backing[0]) < 0.01 &&
        Math.abs(parseFloat(s.cssSize[1]) * 3 - s.backing[1]) < 0.01,
      `${s.cssSize.join(', ')} (바탕 ${s.backing.join('×')})`,
    )
    check(`${tag}: 배율 조건을 새 배율로 다시 건다 (옛 듣개는 뗀다)`, armed(s, 2, 3), text(s.queries))

    // (나) 배율 조건은 조용하고 창 크기 변화만 올 때
    frame = await run(() =>
      window.T.inFrame(() => {
        window.T.fakeDpr(2)
        window.dispatchEvent(new Event('resize'))
      }),
    )
    await run(() => window.T.frames())
    s = await state()
    check(
      `${tag}: 배율 조건이 조용해도 창 크기 변화로 배율 변화를 알아챈다`,
      s.calls === 3 && s.last.dpr === 2 && s.last.frame === frame && armed(s, 3, 2),
      `${s.calls}번, dpr ${s.last.dpr}, ${text(s.queries)}`,
    )
    await run(async () => {
      window.dispatchEvent(new Event('resize'))
      await window.T.frames()
    })
    s = await state()
    check(
      `${tag}: 배율이 그대로인 창 크기 변화에는 아무 일도 하지 않는다`,
      s.calls === 3 && s.queries.length === 3,
      `${s.calls}번, 조건 ${s.queries.length}개`,
    )

    // (다) 아무 신호 없이 상자 크기와 배율이 함께 바뀔 때 (크기 콜백이 먼저 알아챈다)
    await run(async () => {
      window.T.fakeDpr(2.5)
      window.T.box.style.width = '420.2px'
      await window.T.frames()
    })
    s = await state()
    check(
      `${tag}: 크기 콜백이 배율 변화를 먼저 알아채도 새 배율로 알리고 조건을 다시 건다`,
      s.calls === 4 && s.last.dpr === 2.5 && armed(s, 4, 2.5),
      `${s.calls}번, dpr ${s.last.dpr}, ${text(s.queries)}`,
    )

    // (라) 숨겨져 있는 동안 배율이 바뀔 때: 알릴 크기는 없지만 새 배율을 지켜보고 있어야 한다
    await run(async () => {
      window.T.box.style.display = 'none'
      await window.T.frames()
      window.T.fakeDpr(3)
      window.T.fireQuery()
      await window.T.frames()
    })
    s = await state()
    check(
      `${tag}: 숨겨져 있는 동안 배율이 바뀌면 알리지는 않고 새 배율을 지켜본다`,
      s.calls === 4 && armed(s, 5, 3),
      `${s.calls}번, ${text(s.queries)}`,
    )
    frame = await run(() =>
      window.T.inFrame(() => {
        window.T.box.style.display = ''
      }),
    )
    await run(() => window.T.frames())
    s = await state()
    check(
      `${tag}: 다시 보이면 그 프레임에 바뀐 배율로 알린다`,
      s.calls === 5 && s.last.dpr === 3 && s.last.frame === frame,
      `${s.calls}번, dpr ${s.last.dpr}, 프레임 ${frame} → ${s.last.frame}`,
    )

    // (마) 진짜 배율로 돌아오면 다시 정확한 크기
    await run(async () => {
      window.T.fakeDpr(null)
      window.dispatchEvent(new Event('resize'))
      await window.T.frames()
    })
    s = await state()
    check(
      `${tag}: 진짜 배율로 돌아오면 다시 정확한 크기가 된다`,
      s.calls === 6 &&
        s.last.exact === true &&
        s.last.dpr === scale &&
        fills(s) &&
        sameBox(s.own, s.backing) &&
        armed(s, 6, scale),
      text(s.last),
    )

    // 알린 기록 전체: 0 크기 없음, 연달아 같은 숫자 없음
    const history = await run(() => window.T.sizes.map(({ frame: _frame, ...size }) => size))
    const zero = history.filter((size) => !(size.deviceWidth >= 1 && size.deviceHeight >= 1)).length
    const repeats = history.filter((size, i) => i > 0 && text(size) === text(history[i - 1])).length
    check(
      `${tag}: 0 크기나 같은 숫자를 연달아 알린 적이 없다`,
      zero === 0 && repeats === 0,
      `알림 ${history.length}번 중 0 크기 ${zero}번, 되풀이 ${repeats}번`,
    )

    // 그만 지켜보기: 듣개가 모두 떨어지고, 그 뒤로는 무엇이 바뀌어도 알리지 않는다
    await run(async () => {
      window.T.stop()
      window.T.stop() // 두 번 불러도 된다
      window.T.box.style.width = '350px'
      window.T.fakeDpr(2.5)
      window.dispatchEvent(new Event('resize'))
      for (let i = 0; i < window.T.queries.length; i += 1) window.T.fireQuery(i)
      await window.T.frames()
      window.T.fakeDpr(null)
    })
    s = await state()
    check(
      `${tag}: 그만 지켜보면 듣개를 모두 떼고 더는 알리지 않는다`,
      s.calls === 6 && s.queries.length === 6 && s.queries.every((query) => query.listeners === 0) && s.resizeListeners === 0,
      `${s.calls}번, 배율 조건 듣개 ${s.queries.map((query) => query.listeners).join('·')}, resize 듣개 ${s.resizeListeners}개`,
    )
    await run(() => {
      window.T.fakeMatchMedia(false)
      window.T.end()
    })
  } finally {
    await context.close()
  }
}

/**
 * 실행 중에 배율이 바뀔 때, 가짜가 아닌 진짜 브라우저 신호로 알아채는지 본다.
 * 배율 "흉내"를 CDP로 바꾸면 크롬이 창 크기 변화(resize)와 배율 조건 변화(matchMedia)를 진짜로 보낸다.
 * 상자의 CSS 크기는 그대로라서 크기 지켜보기는 조용하다. 흉내 배율이라 크기는 어림값(반올림)이 된다.
 */
async function checkScaleSignals(browser) {
  const tag = '배율 변화 신호'
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, colorScheme: 'light' })
  try {
    const page = await openHost(context, tag)
    const cdp = await context.newCDPSession(page)
    const emulate = async (width, deviceScaleFactor) => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor, mobile: false })
      await settle(page, 150)
      return page.evaluate(() => window.T.state())
    }
    const signals = [
      ['media', '배율 조건(matchMedia)'],
      ['resize', '창 크기 변화(resize)'],
    ]
    for (const [signal, name] of signals) {
      await page.evaluate((value) => window.T.keepOnly(value), signal)
      await page.evaluate(() => window.T.start({ setCss: true }))
      let s = await page.evaluate(() => window.T.state())
      const started = s.calls === 1 && s.last.dpr === 1 && s.last.exact === true
      s = await emulate(900, 2)
      check(
        `${tag}: ${name} 신호만으로 배율 1 → 2를 알아챈다`,
        started && s.calls === 2 && s.last.dpr === 2 && s.last.exact === false && s.backing[0] === Math.round(s.last.cssWidth * 2),
        `${s.calls}번, dpr ${s.last.dpr}, 바탕 ${s.backing.join('×')} (${s.cssSize.join(', ')})`,
      )
      s = await emulate(1000, 1)
      check(
        `${tag}: ${name} 신호만으로 배율 2 → 1을 알아챈다 (다시 정확한 크기)`,
        s.calls === 3 && s.last.dpr === 1 && s.last.exact === true && sameBox(s.own, s.backing) && s.cssSize.join() === '100%,100%',
        `${s.calls}번, dpr ${s.last.dpr}, 바탕 ${s.backing.join('×')} (${s.cssSize.join(', ')})`,
      )
      await page.evaluate(() => {
        window.T.end()
        window.T.keepOnly(null)
      })
    }
  } finally {
    await context.close()
  }
}

// ── 실행 ───────────────────────────────────────────────────────────────────

let chromeVersion = ''

async function withBrowser(args, fn) {
  const browser = await launch({ args })
  chromeVersion = browser.version()
  try {
    return await fn(browser)
  } finally {
    await browser.close()
  }
}

async function main() {
  // 1부: 배율 1 창에서 색 확인
  const { light, dark } = await withBrowser([], async (browser) => {
    const lightResult = await checkColours(browser, { dark: false })
    await checkEmulatedTablet(browser)
    await checkScaleSignals(browser)
    const darkResult = await checkColours(browser, { dark: true }) // GPU를 죽이는 시험이 들어 있어 마지막에 한다
    return { light: lightResult, dark: darkResult }
  })
  check(
    '강제 다크: 종이와 펜 선의 색이 보통 모드와 똑같다',
    dark.paper === light.paper && dark.ink === light.ink && dark.paperBefore === light.paperBefore,
    `종이 ${light.paper} → ${dark.paper}, 펜 선 ${light.ink} → ${dark.ink}`,
  )
  check(
    '강제 다크: 카드와 페이지 바탕은 어두워졌다 (다크 모드가 켜져 있다는 증거)',
    isDark(dark.pageBg) && isDark(dark.cardBg) && isLight(light.pageBg) && isLight(light.cardBg),
    `페이지 ${light.pageBg} → ${dark.pageBg}, 카드 ${light.cardBg} → ${dark.cardBg}`,
  )

  // 2부·3부: 진짜 배율로 띄운 크롬
  const stretched = []
  for (const scale of [1.5, 2, 1.25]) {
    await withBrowser([`--force-device-scale-factor=${scale}`, '--window-size=1280,1000'], async (browser) => {
      await checkRealScale(browser, scale)
      stretched.push(`배율 ${scale}: ${await checkStripes(browser, scale)}`)
      if (scale === 1.5) await checkBehaviour(browser, scale)
    })
  }

  // 이 시험은 바깥으로 나가는 요청을 일부러 막는다(isolate). /check는 4번부터 신호를 쓰기 전에 익명 로그인을 하므로,
  // 그 요청이 막힌 것(net::ERR_FAILED)이 콘솔에 찍힌다. 우리가 막은 요청이므로 뺀다(없는 파일은 404로 찍혀 걸러지지 않는다)
  const messages = consoleLogs.flat().filter((line) => !line.includes('net::ERR_FAILED'))
  check('콘솔 오류·경고가 없다', messages.length === 0, messages.join(' | '))

  report('펜 점검 칸과 canvasFit')
  const row = (name, m) =>
    `  ${name}  종이 ${m.paper}  펜 선 ${m.ink}  페이지 바탕 ${m.pageBg}  카드 ${m.cardBg}  안내 상자 ${m.hint?.background} / 글자 ${m.hint?.text}`
  console.log(`\n잰 값 (크롬 ${chromeVersion}, 개발 서버 ${BASE_URL})`)
  console.log(row('보통 모드', light))
  console.log(row('강제 다크', dark))
  console.log(`  지우기 뒤   보통 ${light.clearedInk}  다크 ${dark.clearedInk}    GPU 복구(다크): ${dark.gpu}, 종이 ${dark.restoredPaper}`)
  console.log(`  어림값(사파리 방식)인데 CSS를 100%로 두면 늘어나는 배치 — ${stretched.join(', ')}`)
  console.log(`  막은 바깥 연결: 웹소켓 ${blocked.sockets}개(개발 서버의 자동 새로고침 포함), 요청 ${blocked.requests}개`)
}

// 브라우저가 멎어도 시험이 끝없이 기다리지 않게 한다 (보통 30초~1분 30초 걸린다)
const deadline = setTimeout(() => {
  console.error('\n시험이 5분 안에 끝나지 않아 멈춥니다.')
  process.exit(1)
}, 5 * 60 * 1000)

try {
  await main()
} catch (error) {
  console.error('\n시험이 중간에 멈췄습니다:', error)
  console.error(`개발 서버(${BASE_URL})가 켜져 있는지 확인해 주세요.`)
  process.exitCode = 1
} finally {
  clearTimeout(deadline)
}
