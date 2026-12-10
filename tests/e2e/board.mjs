// 판서 화면 전체 시험: 화면(React) + 엔진 + 그리는 쪽 + 입력 + PDF를 진짜 크롬에서 함께 돌린다.
// 실행: node tests/e2e/board.mjs [구역 이름…]   (개발 서버가 떠 있어야 한다. 이름을 주면 그 구역만 돈다)
//   BOARD_SHOTS=폴더     스크린샷을 둘 곳 (기본: 임시 폴더의 board-shots)
//   BOARD_TEST_PDF=파일  실제 수업 자료로 여는 시간·넘기는 시간을 잰다 (그 파일은 저장소에 넣지 않는다)
// 엔진은 주소에 ?debug=1을 붙였을 때만 생기는 window.__board.engine으로 들여다본다.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  BASE_URL, colorNear, createChecker, materialDrawer, decodePng, fingerDrag, forceDark, launch, makeTestPdf, mouseDrag, newTabletContext,
  penHover, penStroke, penUp, pinch, sleep, touch, watchConsole, wheel,
} from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(os.tmpdir(), 'board-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()
const only = process.argv.slice(2)

const BOARD = '#f9fafb'
const PAPER = '#ffffff'
const PINK = '#ff508b'
const INK = '#2e3542'
const HL_ON_BOARD = '#fac68b' // 형광펜 #FF971E를 판 바닥 위에 50%
const HL_ON_INK = '#976630' // 같은 형광펜을 펜 색 #2E3542 위에 50%
const rail = (id) => `[data-rail="${id}"]`
const bar = '[aria-label="도구 바로가기"]'
const near = (hex, want, tol = 6) => colorNear(hex, want, tol)

// ── 시험 환경 ──────────────────────────────────────────────────────────────
/** 창 하나를 열고 판서 화면으로 간다. real: 기기 흉내 없이 크롬의 진짜 배율을 쓴다 */
async function openEnv(browser, tag, { real = false, dark = false, viewport = null } = {}) {
  const context = real
    ? await browser.newContext({ viewport: null, hasTouch: true, locale: 'ko-KR', colorScheme: 'light' })
    : await newTabletContext(browser, { colorScheme: 'light', ...(viewport ? { viewport } : {}) })
  const page = await context.newPage()
  const env = { tag, browser, context, page, errors: watchConsole(page, tag) }
  env.cdp = dark ? await forceDark(context, page) : await context.newCDPSession(page)
  // 듣개가 몇 번 달리고 떼였는지 센다 (StrictMode가 두 번 만든 뒤 엔진이 하나만 남았는지 보려고)
  await page.addInitScript(() => {
    const counts = (window.__listeners = { add: {}, remove: {} })
    for (const kind of ['add', 'remove']) {
      const original = EventTarget.prototype[`${kind}EventListener`]
      EventTarget.prototype[`${kind}EventListener`] = function (type, ...rest) {
        if (this instanceof HTMLCanvasElement) counts[kind][type] = (counts[kind][type] || 0) + 1
        return original.call(this, type, ...rest)
      }
    }
  })
  await gotoBoard(env)
  return env
}

async function gotoBoard(env) {
  await env.page.goto(`${BASE_URL}/board?debug=1`)
  await env.page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await env.page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' }) // 숫자판이 판을 가리지 않게
  await idle(env)
}

/** 엔진의 상태와 보기, 캔버스 자리를 한 번에 읽는다 */
const info = (env) =>
  env.page.evaluate(() => {
    const { engine } = window.__board
    const d = engine.getDebugStats()
    const r = document.querySelector('[data-live-canvas]').getBoundingClientRect()
    const { ink: _ink, stage: _stage, ...render } = d.render
    return {
      state: engine.getState(), view: d.view, autoFit: d.autoFit, strokes: d.scene.strokes, pdf: d.pdf, input: d.input, render,
      box: { x: r.x, y: r.y, w: r.width, h: r.height }, width: window.innerWidth, busy: engine.isBusy(),
    }
  })

/** 판 좌표(bu) → 화면 좌표(CSS px) */
const toScreen = (i, bx, by) => ({ x: i.box.x + bx * i.view.s + i.view.tx, y: i.box.y + by * i.view.s + i.view.ty })

/** 그리는 쪽이 다 그릴 때까지(선명하게 다시 그리기, 캐시, 페이지 그림) 기다린다 */
async function idle(env, ms = 8000) {
  const ok = await env.page
    .waitForFunction(() => {
      const { engine } = window.__board
      const r = engine.getDebugStats().render
      const calm = !r.needsSettle && r.settlePhase === 'idle' && r.kept === 0 && !r.ink.base.progress && !r.ink.detail.progress && !r.lost
      return calm && engine.getState().page.status !== 'loading'
    }, null, { timeout: ms })
    .then(() => true, () => false)
  await frames(env)
  return ok
}

/** 화면(React)이 엔진의 새 상태를 그릴 때까지 두 프레임 기다린다 */
const frames = (env) => env.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

/** 화면을 찍어 픽셀을 읽는다 (좌표는 CSS px). 기기 흉내가 없는 창에서도 배율을 맞춘다 */
async function shot(env, name = null) {
  const image = decodePng(await env.page.screenshot(name ? { path: path.join(SHOTS, `${name}.png`) } : {}))
  const scale = image.width / (await env.page.evaluate(() => window.innerWidth))
  const px = (x, y) => {
    const ix = Math.min(image.width - 1, Math.max(0, Math.round(x * scale)))
    const iy = Math.min(image.height - 1, Math.max(0, Math.round(y * scale)))
    const o = (iy * image.width + ix) * 4
    return [image.data[o], image.data[o + 1], image.data[o + 2]]
  }
  /** rect(CSS px) 안의 기기 픽셀을 훑는다: fn(rgb, 기기 x, 기기 y) */
  const scan = (rect, fn) => {
    const x1 = Math.min(image.width, Math.ceil((rect.x + rect.w) * scale))
    const y1 = Math.min(image.height, Math.ceil((rect.y + rect.h) * scale))
    for (let y = Math.max(0, Math.floor(rect.y * scale)); y < y1; y += 1) {
      for (let x = Math.max(0, Math.floor(rect.x * scale)); x < x1; x += 1) {
        const o = (y * image.width + x) * 4
        fn([image.data[o], image.data[o + 1], image.data[o + 2]], x, y)
      }
    }
  }
  return { ...image, scale, px, scan, hex: (x, y) => `#${px(x, y).map((n) => n.toString(16).padStart(2, '0')).join('')}` }
}

/** 판 좌표 한 점의 화면 색 */
const hexAt = (pic, i, bx, by) => {
  const p = toScreen(i, bx, by)
  return pic.hex(p.x, p.y)
}

/** 그 색 픽셀들의 무게중심(CSS px)과 개수. rect를 주지 않으면 판서 영역 전체 */
function blob(pic, i, color, rect = i.box) {
  let n = 0
  let sx = 0
  let sy = 0
  pic.scan(rect, (rgb, x, y) => {
    if (!colorNear(rgb, color, 40)) return
    n += 1
    sx += x
    sy += y
  })
  return { n, x: n ? sx / n / pic.scale : NaN, y: n ? sy / n / pic.scale : NaN }
}

/** 판 좌표 (bx, by)를 지나는 세로줄에서 그 색 픽셀 수 → 선의 굵기(bu). mid: 색도 바닥도 아닌 흐린 픽셀 수 */
function thickness(pic, i, bx, by, color, reach = 20) {
  const c = toScreen(i, bx, by)
  const span = Math.ceil(reach * i.view.s * pic.scale)
  let solid = 0
  let mid = 0
  for (let dy = -span; dy <= span; dy += 1) {
    const rgb = pic.px(c.x, c.y + dy / pic.scale)
    if (colorNear(rgb, color, 24)) solid += 1
    else if (!colorNear(rgb, BOARD, 24) && !colorNear(rgb, '#dbdee4', 24)) mid += 1
  }
  return { bu: (solid + mid / 2) / pic.scale / i.view.s, mid }
}

/** 두 화면이 얼마나 다른가. skip(CSS px 사각형)은 빼고 본다 */
function diff(a, b, rect, skip = null) {
  let max = 0
  let over = 0
  let n = 0
  const inSkip = (x, y) => skip && x >= skip.x * a.scale && x < (skip.x + skip.w) * a.scale && y >= skip.y * a.scale && y < (skip.y + skip.h) * a.scale
  a.scan(rect, (rgb, x, y) => {
    if (inSkip(x, y)) return
    const o = (y * b.width + x) * 4
    const d = Math.max(Math.abs(rgb[0] - b.data[o]), Math.abs(rgb[1] - b.data[o + 1]), Math.abs(rgb[2] - b.data[o + 2]))
    n += 1
    if (d > max) max = d
    if (d > 48) over += 1
  })
  return { max, over, n, text: `최대 차이 ${max}, 48 넘는 픽셀 ${over} / ${n}` }
}

/** 판 좌표의 점들 [[x, y, p?], …]을 잇는 선을 펜(또는 마우스)으로 긋는다. 점 사이를 steps개로 나눈다 */
async function draw(env, points, { steps = 5, mouse = false, ...options } = {}) {
  const i = await info(env)
  const path = []
  points.forEach(([x, y, p = 0.5], k) => {
    if (k === 0) return path.push({ ...toScreen(i, x, y), p })
    const [x0, y0] = points[k - 1]
    for (let n = 1; n <= steps; n += 1) path.push({ ...toScreen(i, x0 + ((x - x0) * n) / steps, y0 + ((y - y0) * n) / steps), p })
    return null
  })
  if (mouse) await mouseDrag(env.cdp, path, { stepMs: 2 })
  else await penStroke(env.cdp, path, { stepMs: 2, ...options })
  return path
}

/** 화면 좌표의 두 점 사이를 n칸으로 나눈 길 */
const line = (from, to, n = 16) => Array.from({ length: n + 1 }, (_, k) => ({ x: from.x + ((to.x - from.x) * k) / n, y: from.y + ((to.y - from.y) * k) / n }))
const E = (env, fn, arg) => env.page.evaluate(fn, arg)
const setPen = (env, kind, changes) => E(env, ([k, c]) => window.__board.engine.setPenOption(k, c), [kind, changes])
/** 지금 페이지의 필기를 모두 지우고 화면에 맞춘다 (구역 사이의 정리) */
async function reset(env) {
  await E(env, () => {
    const { engine } = window.__board
    engine.clearAll()
    engine.setTool('pen')
    engine.fit()
  })
  await idle(env)
}

// ── 1. 빈 화이트보드 ───────────────────────────────────────────────────────
async function emptySection(env) {
  const t = `${env.tag} 빈 판:`
  const i = await info(env)
  const pic = await shot(env, `${env.tag}-1-empty`)
  check(`${t} 화이트보드 자료 하나, 화면에 맞춤`, i.state.materials.length === 1 && i.state.materials[0].kind === 'whiteboard' && i.autoFit, `s ${i.view.s.toFixed(4)}`)
  const fitS = Math.min((i.box.w - 130) / 1920, (i.box.h - 56) / 1080) // 툴바 여백 가로 130, 위 56(도구 바로가기 막대)
  check(`${t} 맞춤 배율 = min((폭 − 130) / 1920, (높이 − 56) / 1080)`, Math.abs(i.view.s - fitS) < 1e-6, `${i.view.s.toFixed(5)} vs ${fitS.toFixed(5)} (판서 영역 ${i.box.w}×${i.box.h})`)
  check(`${t} 판 바닥색·점무늬·판 바깥색`, near(hexAt(pic, i, 30, 30), BOARD, 2) && near(hexAt(pic, i, 20, 20), '#dbdee4', 12) && near(pic.hex(i.box.x + 8, i.box.y + i.box.h - 8), '#e9eff0', 2),
    `${hexAt(pic, i, 30, 30)} ${hexAt(pic, i, 20, 20)} ${pic.hex(i.box.x + 8, i.box.y + i.box.h - 8)}`)
  const labels = await env.page.$$eval('[data-rail]', (els) => els.length)
  check(`${t} 툴바 버튼 10개, 바로가기 막대, 자료 목록`, labels === 10 && (await env.page.locator(bar).isVisible()) && (await env.page.locator('[data-material]').count()) === 1, `${labels}개`)
  const overlay = await E(env, () => {
    const el = document.querySelector('[data-live-canvas]').nextElementSibling
    return { transform: el.style.transform, inv: el.style.getPropertyValue('--inv'), w: el.style.width }
  })
  check(`${t} 오버레이에 보기와 --inv`, Math.abs(Number(/scale\(([\d.]+)\)/.exec(overlay.transform)?.[1]) - i.view.s) < 1e-5 && Math.abs(Number(overlay.inv) - 1 / i.view.s) < 1e-9 && overlay.w === '1920px', JSON.stringify(overlay))
  const listeners = await E(env, () => window.__listeners)
  const live = (type) => (listeners.add[type] || 0) - (listeners.remove[type] || 0)
  // 개발 서버에서는 React StrictMode가 화면을 두 번 만든다(듣개 2번 달기). 배포용 빌드에서는 한 번뿐이다. 어느 쪽이든 하나만 남아야 한다
  check(`${t} 엔진은 하나만 남음 (StrictMode로 두 번 만들어도)`, listeners.add.pointerdown >= 1 && listeners.add.pointerdown <= 2 && live('pointerdown') === 1 && live('contextlost') === 2,
    `pointerdown 듣개 달기 ${listeners.add.pointerdown}, 남은 것 ${live('pointerdown')}, contextlost 남은 것 ${live('contextlost')} (캔버스 2장)`)
  check(`${t} 되돌리기·다시하기 버튼은 꺼져 있음`, (await env.page.locator(rail('undo')).isDisabled()) && (await env.page.locator(rail('redo')).isDisabled()))
}

// ── 2. 펜 ──────────────────────────────────────────────────────────────────
async function penSection(env) {
  const t = `${env.tag} 펜:`
  await reset(env)
  await env.page.click(`${bar} [data-color="#FF508B"]`)
  await env.page.click(`${bar} [data-width="5"]`)
  check(`${t} 바로가기에서 굵기 5를 누르면 펜 굵기 5`, (await E(env, () => window.__board.engine.getState().pens.pen.width)) === 5)
  // 굵기를 재는 시험은 화면에서 또렷한 10 bu로 한다 (목록에 없는 굵기도 쓸 수 있다)
  await E(env, () => window.__board.engine.setPenOption('pen', { width: 10 }))
  await draw(env, [[500, 300, 0.5], [900, 300, 0.5]])
  await draw(env, [[500, 400, 0.1], [900, 400, 0.1]])
  await draw(env, [[500, 500, 0.9], [900, 500, 0.9]])
  await draw(env, [[500, 600], [900, 600]], { mouse: true })
  await draw(env, [[700, 700, 0.5]]) // 톡 찍기
  await idle(env)
  const i = await info(env)
  const pic = await shot(env, `${env.tag}-2-pen`)
  check(`${t} 선 5개, 되돌리기 가능, hasInk`, i.strokes === 5 && i.state.canUndo && i.state.hasInk && i.render.kept === 0, `선 ${i.strokes}개`)
  check(`${t} 그은 자리에 고른 색`, near(hexAt(pic, i, 700, 300), PINK, 2) && near(hexAt(pic, i, 700, 330), BOARD, 2), `${hexAt(pic, i, 700, 300)}, 30bu 아래 ${hexAt(pic, i, 700, 330)}`)
  const end = blob(pic, i, PINK, { ...toScreen(i, 480, 280), w: 440 * i.view.s, h: 40 * i.view.s })
  const want = toScreen(i, 700, 300)
  check(`${t} 선의 가운데가 예상한 자리`, Math.abs(end.x - want.x) < 1.5 && Math.abs(end.y - want.y) < 1, `(${end.x.toFixed(1)}, ${end.y.toFixed(1)}) vs (${want.x.toFixed(1)}, ${want.y.toFixed(1)})`)
  // 필압 반영은 기본으로 꺼져 있다(사용자 결정): 세게 눌러도 약하게 눌러도 10 bu
  const w0 = [300, 400, 500, 600].map((y) => thickness(pic, i, 700, y, PINK).bu)
  check(`${t} 필압 반영 끔(기본): 누르는 힘과 상관없이 굵기 10 bu`, w0.every((n) => Math.abs(n - 10) < 1.2), w0.map((n) => n.toFixed(1)).join(' / '))
  // 켜면: 굵기 10bu, 필압 p → 0.5 × 10 × (0.7 + 0.6 × min(1, 1.3p)) × 2. 저장된 필압으로 다시 그린다
  await E(env, () => window.__board.engine.setSetting('pressure', true))
  await idle(env)
  const picOn = await shot(env)
  const w = [300, 400, 500, 600].map((y) => thickness(picOn, i, 700, y, PINK).bu)
  check(`${t} 필압 반영을 켜면 굵기가 달라짐 (약하게 7.8 / 보통 10.9 / 세게 13, 마우스 10 bu)`,
    Math.abs(w[1] - 7.8) < 1.2 && Math.abs(w[0] - 10.9) < 1.2 && Math.abs(w[2] - 13) < 1.2 && Math.abs(w[3] - 10) < 1.2, w.map((n) => n.toFixed(1)).join(' / '))
  await E(env, () => window.__board.engine.setSetting('pressure', false))
  await idle(env)
  const dot = blob(pic, i, PINK, { ...toScreen(i, 680, 680), w: 40 * i.view.s, h: 40 * i.view.s })
  const dotAt = toScreen(i, 700, 700)
  check(`${t} 톡 찍으면 점 하나`, dot.n > 0 && Math.abs(dot.x - dotAt.x) < 1.5 && Math.abs(dot.y - dotAt.y) < 1.5, `픽셀 ${dot.n}개, (${dot.x.toFixed(1)}, ${dot.y.toFixed(1)}) vs (${dotAt.x.toFixed(1)}, ${dotAt.y.toFixed(1)})`)
}

// ── 3. 형광펜, 선 모양, 창과 바로가기에서 고르기 ───────────────────────────
/** 펜 버튼의 창을 열어 고르고 닫는다. picks: ['[data-width="4"]', …] */
async function pickInPopup(env, kind, picks) {
  await env.page.click(rail(kind))
  for (const sel of picks) await env.page.click(`[data-pen-popup="${kind}"] ${sel}`)
  await env.page.keyboard.press('Escape')
}

/** 판 좌표의 가로줄 (x0..x1, y)에서 그 색이 끊겼다 이어지는 횟수 (점선·파선의 조각 수) */
function runsAlong(pic, i, x0, x1, y, color) {
  const a = toScreen(i, x0, y)
  const b = toScreen(i, x1, y)
  let runs = 0
  let inside = false
  for (let x = a.x; x <= b.x; x += 1 / pic.scale) {
    const hit = colorNear(pic.px(x, a.y), color, 60)
    if (hit && !inside) runs += 1
    inside = hit
  }
  return runs
}

async function styleSection(env) {
  const t = `${env.tag} 형광펜·선 모양:`
  await reset(env)
  await pickInPopup(env, 'pen', ['[data-width="4"]', '[data-color="#2E3542"]', '[data-dash="0"]'])
  await draw(env, [[400, 300], [1000, 300]], { mouse: true })
  await env.page.keyboard.press('KeyW') // 형광펜 (처음 값: 10 bu, #FF971E)
  await draw(env, [[700, 200, 0.2], [700, 400, 0.9]])
  await pickInPopup(env, 'pen', ['[data-width="6"]', '[data-dash="1"]'])
  await draw(env, [[400, 500], [880, 500]], { mouse: true })
  await pickInPopup(env, 'pen', ['[data-dash="2"]'])
  await draw(env, [[400, 600], [880, 600]], { mouse: true })
  await env.page.click(`${bar} [data-dash="1"]`) // 바로가기에서 고르면 순서는 그대로
  await idle(env)
  const i = await info(env)
  const pic = await shot(env, `${env.tag}-3-styles`)
  check(`${t} 형광펜은 판 위에서 50%`, near(hexAt(pic, i, 700, 230), HL_ON_BOARD, 3), hexAt(pic, i, 700, 230))
  check(`${t} 형광펜은 펜 선 위에서도 50% (펜 선은 그대로)`, near(hexAt(pic, i, 700, 300), HL_ON_INK, 3) && near(hexAt(pic, i, 500, 300), INK, 2), `${hexAt(pic, i, 700, 300)}, 펜 ${hexAt(pic, i, 500, 300)}`)
  const hl = [230, 370].map((y) => thickness({ ...pic, px: (x, yy) => pic.px(yy, x) }, { ...i, box: { x: i.box.y, y: i.box.x }, view: { s: i.view.s, tx: i.view.ty, ty: i.view.tx } }, y, 700, HL_ON_BOARD).bu)
  check(`${t} 형광펜 굵기는 필압과 상관없이 10 bu`, Math.abs(hl[0] - 10) < 1.2 && Math.abs(hl[1] - 10) < 1.2, hl.map((n) => n.toFixed(1)).join(' / '))
  const dotted = runsAlong(pic, i, 380, 900, 500, INK)
  const dashed = runsAlong(pic, i, 380, 900, 600, INK)
  check(`${t} 점선 조각 20개(480 ÷ 24), 파선 조각 18개(긴 것·짧은 것 9쌍)`, Math.abs(dotted - 20) <= 1 && Math.abs(dashed - 18) <= 1, `점선 ${dotted}, 파선 ${dashed}`)
  const fav = i.state.favorites.pen
  check(`${t} 창에서 고른 값이 바로가기 맨 앞, 막대에서 고르면 순서 그대로`, fav.widths[0] === 6 && fav.widths[1] === 4 && fav.dashes.join() === '2,1' && i.state.pens.pen.dash === 1 && i.state.tool === 'pen',
    `굵기 ${fav.widths.join()} 선 모양 ${fav.dashes.join()} 지금 ${i.state.pens.pen.dash}`)
}

// ── 4. 지우개 ──────────────────────────────────────────────────────────────
async function eraserSection(env) {
  const t = `${env.tag} 지우개:`
  await reset(env)
  await setPen(env, 'pen', { width: 6, color: '#FF508B', dash: 0 })
  for (const y of [300, 340, 420, 520]) await draw(env, [[500, y], [900, y]], { mouse: true })
  await env.page.keyboard.press('KeyE')
  await draw(env, [[700, 270], [700, 370]]) // 두 선을 가로지른다. 50 bu 아래의 선은 건드리지 않는다
  await idle(env)
  let i = await info(env)
  let pic = await shot(env, `${env.tag}-4-eraser`)
  check(`${t} 끌어서 두 선을 지움, 옆의 선은 남음`, i.strokes === 2 && near(hexAt(pic, i, 600, 300), BOARD, 2) && near(hexAt(pic, i, 600, 340), BOARD, 2) && near(hexAt(pic, i, 600, 420), PINK, 2),
    `선 ${i.strokes}개, ${hexAt(pic, i, 600, 300)} ${hexAt(pic, i, 600, 340)} ${hexAt(pic, i, 600, 420)}`)
  await env.page.keyboard.press('Control+KeyZ')
  check(`${t} 한 번 끌어 지운 것은 되돌리기 한 칸`, (await info(env)).strokes === 4)
  await env.page.keyboard.press('Control+KeyY')
  await draw(env, [[700, 560]]) // 40 bu 떨어진 곳을 톡: 아무것도 지워지지 않는다
  const afterMiss = (await info(env)).strokes
  await draw(env, [[700, 424]]) // 선 위를 톡
  await idle(env)
  i = await info(env)
  pic = await shot(env)
  check(`${t} 톡 누르면 그 자리의 선 하나만 지움`, afterMiss === 2 && i.strokes === 1 && near(hexAt(pic, i, 600, 420), BOARD, 2) && near(hexAt(pic, i, 600, 520), PINK, 2), `빗맞힌 뒤 ${afterMiss}개, 맞힌 뒤 ${i.strokes}개`)
}

// ── 5. 되돌리기 / 다시하기 ─────────────────────────────────────────────────
async function historySection(env) {
  const t = `${env.tag} 되돌리기:`
  await gotoBoard(env) // 기록이 빈 새 판서 화면
  const flags = async () => {
    await frames(env)
    return `${(await env.page.locator(rail('undo')).isDisabled()) ? '-' : 'U'}${(await env.page.locator(rail('redo')).isDisabled()) ? '-' : 'R'}`
  }
  const count = async () => (await info(env)).strokes
  const seen = [await flags()]
  await setPen(env, 'pen', { width: 6, color: '#FF508B', dash: 0 })
  await draw(env, [[500, 300], [900, 300]])
  await draw(env, [[500, 400], [900, 400]])
  seen.push(await flags())
  await env.page.click(rail('undo'))
  seen.push(`${await flags()}${await count()}`)
  await env.page.keyboard.press('Control+KeyZ')
  seen.push(`${await flags()}${await count()}`)
  await env.page.keyboard.press('Control+KeyY')
  seen.push(`${await flags()}${await count()}`)
  await env.page.keyboard.press('Control+Shift+KeyZ')
  seen.push(`${await flags()}${await count()}`)
  check(`${t} 버튼·Ctrl+Z·Ctrl+Y·Ctrl+Shift+Z와 버튼의 켜짐/꺼짐`, seen.join(' ') === '-- U- UR1 -R0 UR1 U-2', seen.join(' '))
  await env.page.click(rail('eraser'))
  await env.page.click('[data-popup] button:has-text("All")')
  const asked = await env.page.locator('[data-dialog]').innerText()
  await env.page.click('[data-dialog] button:has-text("삭제")')
  await idle(env)
  let i = await info(env)
  let pic = await shot(env)
  check(`${t} All 지우기: 묻고 나서 모두 지움`, asked.includes('작성한 내용을 모두 삭제하시겠습니까?') && i.strokes === 0 && near(hexAt(pic, i, 710, 300), BOARD, 2), `선 ${i.strokes}개, ${hexAt(pic, i, 710, 300)}`)
  await env.page.click(rail('undo'))
  await idle(env)
  i = await info(env)
  pic = await shot(env)
  check(`${t} 지운 것을 되돌리기 한 번으로 복구`, i.strokes === 2 && near(hexAt(pic, i, 700, 300), PINK, 2) && near(hexAt(pic, i, 700, 400), PINK, 2), `선 ${i.strokes}개`)
  await env.page.keyboard.press('KeyQ')
  await env.page.keyboard.press('Control+KeyZ')
  await draw(env, [[500, 500], [900, 500]])
  const last = await flags()
  check(`${t} 새로 쓰면 다시하기 목록이 비워짐`, last === 'U-', last)
}

// ── 6. 확대·이동 ───────────────────────────────────────────────────────────
/** 기준 점(판의 (960, 540)에 찍어 둔 분홍 점)이 보기로 계산한 자리에 그려져 있는가 */
async function glued(env, label) {
  await frames(env)
  const i = await info(env)
  const pic = await shot(env)
  const want = toScreen(i, 960, 540)
  const r = 12 * i.view.s + 4
  const got = blob(pic, i, PINK, { x: want.x - r, y: want.y - r, w: 2 * r, h: 2 * r })
  const off = Math.hypot(got.x - want.x, got.y - want.y)
  check(label, got.n > 0 && off < 1.5, `어긋남 ${off.toFixed(2)}px (배율 ${i.view.s.toFixed(3)})`)
  return { i, pic }
}

async function viewSection(env) {
  const t = `${env.tag} 확대·이동:`
  await reset(env)
  await setPen(env, 'pen', { width: 12, color: '#FF508B', dash: 0 })
  await draw(env, [[960, 540]])
  await setPen(env, 'pen', { width: 6, color: '#2E3542', dash: 0 })
  await draw(env, [[800, 620], [1120, 620]], { mouse: true })
  await idle(env)
  const fit = await info(env)
  const center = { x: fit.box.x + fit.box.w / 2, y: fit.box.y + fit.box.h / 2 }
  const shift = (a, b) => `이동 (${(b.view.tx - a.view.tx).toFixed(1)}, ${(b.view.ty - a.view.ty).toFixed(1)}), 배율 ×${(b.view.s / a.view.s).toFixed(4)}`
  // 끌어서 이동은 6px(슬롭)을 넘은 자리부터 센다. 그래서 끈 거리보다 몇 px(슬롭 + 한 걸음) 덜 움직인다
  const movedBy = (a, b, dx, dy, tol = 12) => Math.abs(b.view.tx - a.view.tx - dx) <= tol && Math.abs(b.view.ty - a.view.ty - dy) <= tol && b.view.s === a.view.s
  // "NN%" 표시는 동작 직후에 읽어 둔다 (1.5초 뒤 사라지므로 화면을 찍은 뒤에 읽으면 늦을 수 있다)
  const readBadge = async () => {
    await frames(env) // 화면(React)이 새 배율을 그린 뒤에
    return env.page.locator('[data-zoom-badge]').innerText({ timeout: 1000 }).catch(() => '(없음)')
  }

  for (let n = 0; n < 3; n += 1) await env.page.click(rail('zoomIn'))
  let badge = await readBadge()
  let { i } = await glued(env, `${t} 확대 버튼 뒤에도 필기가 판에 붙어 있음`)
  check(`${t} 확대 버튼은 1.15배씩, 자동 맞춤 꺼짐, "NN%" 표시`, Math.abs(i.view.s / fit.view.s - 1.15 ** 3) < 1e-9 && !i.autoFit && badge === `${i.state.zoom.percent}%`, `${shift(fit, i)}, 표시 ${badge}`)
  await env.page.click(rail('zoomOut'))
  const out = await info(env)
  await env.page.click(rail('fit'))
  i = (await glued(env, `${t} 축소·맞춤 버튼 뒤에도 붙어 있음`)).i
  check(`${t} 축소 버튼은 0.85배, 맞춤 버튼은 처음 보기로`, Math.abs(out.view.s / fit.view.s - 1.15 ** 3 * 0.85) < 1e-9 && i.autoFit && Math.abs(i.view.s - fit.view.s) < 1e-9, shift(fit, out))

  // 휠 값은 브라우저가 준 그대로 견준다 (기기 흉내를 낸 창에서는 CDP에 넣은 값의 1 / 배율이 온다)
  await E(env, () => {
    window.__wheel = { dx: 0, dy: 0 }
    window.addEventListener('wheel', (e) => (window.__wheel = { dx: window.__wheel.dx + e.deltaX, dy: window.__wheel.dy + e.deltaY }), true)
  })
  const lastWheel = () => E(env, () => {
    const sum = window.__wheel
    window.__wheel = { dx: 0, dy: 0 }
    return sum
  })
  // 맞춤 뒤 0.2초에 보기를 기기 픽셀에 맞추는 일(최대 1/3px 이동)이 끝난 다음에 기준을 읽는다.
  // 그 전에 읽으면 그 차이가 확대 배율만큼 커져 "포인터 아래의 점이 움직였다"로 보인다
  await idle(env)
  const pre = await info(env)
  const dotAt ={ x: Math.round(toScreen(pre, 960, 540).x), y: Math.round(toScreen(pre, 960, 540).y) } // 포인터 자리
  const under = { x: (dotAt.x - pre.box.x - pre.view.tx) / pre.view.s, y: (dotAt.y - pre.box.y - pre.view.ty) / pre.view.s } // 그 아래의 판 좌표
  await wheel(env.cdp, dotAt.x, dotAt.y, -600, { modifiers: 2 })
  const spin = await lastWheel()
  badge = await readBadge()
  i = (await glued(env, `${t} Ctrl+휠 뒤에도 붙어 있음`)).i
  const dotNow = toScreen(i, under.x, under.y)
  check(`${t} Ctrl+휠: 1.002^(−deltaY)배, 포인터 아래의 점은 제자리, "NN%"`, spin.dy < 0 && Math.abs(i.view.s / fit.view.s - 1.002 ** -spin.dy) < 1e-6 && Math.hypot(dotNow.x - dotAt.x, dotNow.y - dotAt.y) < 0.5 && badge === `${i.state.zoom.percent}%`,
    `deltaY ${spin.dy}, ×${(i.view.s / fit.view.s).toFixed(6)} (예상 ×${(1.002 ** -spin.dy).toFixed(6)}), 점이 움직인 거리 ${Math.hypot(dotNow.x - dotAt.x, dotNow.y - dotAt.y).toFixed(2)}px (가로 ${(dotNow.x - dotAt.x).toFixed(2)}, 세로 ${(dotNow.y - dotAt.y).toFixed(2)}; 판서 영역 자리 ${pre.box.x},${pre.box.y} → ${i.box.x},${i.box.y}; 맞춤 때 보기 ${pre.view.tx.toFixed(2)},${pre.view.ty.toFixed(2)} ×${pre.view.s.toFixed(5)})`)

  // 멈추고 0.2초 뒤: 가장자리가 또렷하고(늘려 붙인 그림이 아니다), 필기 캐시를 처음부터 다시 그린 화면과 같다
  await idle(env)
  await env.page.waitForSelector('[data-zoom-badge]', { state: 'detached' })
  const sharp = await glued(env, `${t} 선명하게 다시 그린 뒤에도 제자리`)
  const edge = thickness(sharp.pic, sharp.i, 960, 620, INK)
  await E(env, () => {
    window.__board.engine.setSetting('pressure', true)
    window.__board.engine.setSetting('pressure', false)
  })
  await idle(env)
  const same = diff(sharp.pic, await shot(env, `${env.tag}-6-zoomed`), sharp.i.box)
  check(`${t} 멈춘 뒤 선명: 굵기 6 bu, 흐린 가장자리 ≤ 4픽셀, 처음부터 다시 그린 화면과 같음`, Math.abs(edge.bu - 6) < 0.4 && edge.mid <= 4 && same.over === 0, `굵기 ${edge.bu.toFixed(2)} bu, 흐린 픽셀 ${edge.mid}, ${same.text}`)

  let a = await info(env)
  await wheel(env.cdp, center.x, center.y, 120)
  const down = await lastWheel()
  await wheel(env.cdp, center.x, center.y, 90, { modifiers: 8 })
  const side = await lastWheel()
  i = (await glued(env, `${t} 휠로 옮긴 뒤에도 붙어 있음`)).i
  check(`${t} 휠은 위아래, Shift+휠은 좌우`, down.dy > 0 && movedBy(a, i, -(side.dx || side.dy), -down.dy, 0.01), `deltaY ${down.dy}, Shift deltaX ${side.dx} deltaY ${side.dy}, ${shift(a, i)}`)

  a = i
  await pinch(env.cdp, center, 120, 240)
  badge = await readBadge()
  i = (await glued(env, `${t} 두 손가락 확대 직후(선명해지기 전)에도 붙어 있음`)).i
  const zoomed = i.view.s / a.view.s
  check(`${t} 두 손가락을 120 → 240px로 벌리면 1.5~2배 (처음 24px은 확대 시작 전), "NN%"`, zoomed > 1.5 && zoomed < 2.05 && badge === `${i.state.zoom.percent}%`, `${shift(a, i)}, 표시 ${badge}`)

  a = i
  await fingerDrag(env.cdp, center, { x: center.x + 100, y: center.y + 60 }, { steps: 30, stepMs: 4 })
  i = (await glued(env, `${t} 한 손가락 이동 뒤에도 붙어 있음`)).i
  check(`${t} 한 손가락으로 끌면 그만큼 이동`, movedBy(a, i, 100, 60), shift(a, i))

  a = i
  await env.page.click(rail('move'))
  await penStroke(env.cdp, line(center, { x: center.x - 80, y: center.y - 50 }), { stepMs: 2 })
  i = (await glued(env, `${t} 이동 도구로 펜을 끈 뒤에도 붙어 있음`)).i
  check(`${t} 이동 도구: 펜으로 끌면 이동하고 선은 생기지 않음`, movedBy(a, i, -80, -50) && i.strokes === 2, `${shift(a, i)}, 선 ${i.strokes}개`)
  await env.page.keyboard.press('KeyQ')

  a = i
  await env.page.keyboard.down('Space')
  await mouseDrag(env.cdp, line(center, { x: center.x + 60, y: center.y + 40 }), { stepMs: 2 })
  await env.page.keyboard.up('Space')
  i = (await glued(env, `${t} Space + 마우스로 끈 뒤에도 붙어 있음`)).i
  check(`${t} Space를 누른 동안 마우스로 끌면 이동 (도구는 펜 그대로)`, movedBy(a, i, 60, 40) && i.strokes === 2 && i.state.tool === 'pen', `${shift(a, i)}, 선 ${i.strokes}개`)

  await idle(env)
  const rest = await glued(env, `${t} 다시 선명해진 뒤에도 제자리`)
  const edge2 = thickness(rest.pic, rest.i, 960, 620, INK)
  check(`${t} 더 확대한 뒤에도 또렷함`, Math.abs(edge2.bu - 6) < 0.4 && edge2.mid <= 4, `굵기 ${edge2.bu.toFixed(2)} bu, 흐린 픽셀 ${edge2.mid}, 배율 ${rest.i.view.s.toFixed(3)}`)
  await env.page.keyboard.press('KeyF')
  i = await info(env)
  check(`${t} F 키로 화면에 맞춤`, i.autoFit && Math.abs(i.view.s - fit.view.s) < 1e-9, `배율 ${i.view.s.toFixed(4)}`)
}

// ── 성능: 선 300개를 두고 두 손가락으로 확대하는 동안의 프레임 간격 ─────────
async function perfSection(env) {
  const t = `${env.tag} 성능:`
  await reset(env)
  await setPen(env, 'pen', { width: 4, color: '#2E3542', dash: 0 })
  const i0 = await info(env)
  for (let n = 0; n < 300; n += 1) {
    const x = 120 + (n % 30) * 56
    const y = 90 + Math.floor(n / 30) * 100
    await penStroke(env.cdp, [[x, y], [x + 20, y + 40], [x + 40, y + 5], [x + 30, y + 60]].map(([bx, by]) => ({ ...toScreen(i0, bx, by), p: 0.5 })), { stepMs: 0 })
  }
  await idle(env)
  await sleep(500) // 펜을 뗀 뒤 0.4초 동안은 손가락을 손바닥으로 보고 무시한다
  const before = await info(env)
  await E(env, () => {
    const gaps = (window.__gaps = [])
    let last = 0
    const loop = (now) => {
      if (last) gaps.push(now - last)
      last = now
      window.__gapLoop = requestAnimationFrame(loop)
    }
    window.__gapLoop = requestAnimationFrame(loop)
  })
  await pinch(env.cdp, { x: i0.box.x + i0.box.w / 2, y: i0.box.y + i0.box.h / 2 }, 100, 400, { steps: 45, stepMs: 16 })
  const after = await info(env)
  const gaps = (await E(env, () => {
    cancelAnimationFrame(window.__gapLoop)
    return window.__gaps
  })).sort((x, y) => x - y)
  const started = Date.now()
  await idle(env)
  const sharpMs = Date.now() - started
  const pick = (q) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * q))].toFixed(1)
  await shot(env, `${env.tag}-perf-300`)
  check(`${t} 선 300개: 확대하는 동안에는 선을 다시 칠하지 않음`, before.strokes === 300 && after.render.inkFills === before.render.inkFills && after.view.s > before.view.s * 2, `칠한 횟수 ${after.render.inkFills - before.render.inkFills}, 배율 ×${(after.view.s / before.view.s).toFixed(2)}`)
  check(`${t} 확대 중 프레임 간격(중앙값 25ms 미만)`, Number(pick(0.5)) < 25, `프레임 ${gaps.length}개: 중앙값 ${pick(0.5)}ms, 95% ${pick(0.95)}ms, 최대 ${pick(1)}ms. 손을 뗀 뒤 선명해질 때까지 ${sharpMs}ms`)
}

// ── 7. PDF ─────────────────────────────────────────────────────────────────
const PAGES = [
  { width: 960, height: 540, color: [0.8, 1, 0.8] },
  { width: 540, height: 960, color: [1, 0.9, 0.7] }, // 세로 쪽
  { width: 960, height: 540, color: [0.8, 0.9, 1], rotate: 90 }, // 파일 안에서 90도 돌려 둔 쪽
  { width: 960, height: 540, color: [1, 0.8, 0.9] },
]
const pageHex = (n) => `#${PAGES[n].color.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`
const RED = '#ff0000' // 쪽마다 원래의 왼쪽 위에 빨간 네모가 있다 (방향 확인용)

/** PDF를 "자료 추가"로 넣고 첫 쪽이 다 그려질 때까지 기다린다. file: { name, buffer } 또는 파일 경로 */
async function addPdf(env, file) {
  const count = (await info(env)).state.materials.length
  await env.page.click('button:has-text("자료 추가")')
  const [chooser] = await Promise.all([env.page.waitForEvent('filechooser'), env.page.click('button:has-text("PDF 파일 열기")')])
  await chooser.setFiles(typeof file === 'string' ? file : { mimeType: 'application/pdf', ...file })
  await env.page.waitForFunction((n) => {
    const s = window.__board.engine.getState()
    return s.materials.length > n && s.materials.at(-1).id === s.materialId && s.page.status === 'ready'
  }, count, { timeout: 60000 })
  await idle(env)
}

/** 쪽 그림 안의 자리(0..1) → 판 좌표 */
const onImage = (i, fx, fy) => [i.state.page.layout.image.x + i.state.page.layout.image.w * fx, i.state.page.layout.image.y + i.state.page.layout.image.h * fy]
const hexImage = (pic, i, fx, fy) => hexAt(pic, i, ...onImage(i, fx, fy))
const typePage = async (env, n) => {
  await env.page.fill('[aria-label="쪽 번호"]', String(n))
  await env.page.press('[aria-label="쪽 번호"]', 'Enter')
  await idle(env)
}
const look = async (env, name = null) => {
  await idle(env)
  return { i: await info(env), pic: await shot(env, name) }
}

async function pdfSection(env) {
  // 세로 쪽을 화면에 맞추면 쪽의 맨 위가 도구 바로가기 막대 밑에 들어간다. 픽셀을 읽으려고 이 구역에서만 막대를 끈다
  await gotoBoard(env)
  await E(env, () => window.__board.engine.setSetting('shortcutBar', false))
  try {
    await pdfChecks(env)
  } finally {
    await E(env, () => window.__board.engine.setSetting('shortcutBar', true))
  }
}

async function pdfChecks(env) {
  const t = `${env.tag} PDF:`
  await addPdf(env, { name: 'deck-a.pdf', buffer: makeTestPdf(PAGES) })
  let { i, pic } = await look(env, `${env.tag}-7-pdf`)
  const { image, card } = i.state.page.layout
  const tabText = await env.page.locator('[data-material]').nth(1).innerText()
  await materialDrawer(env.page)
  await frames(env)
  const item = env.page.locator('[data-material-card]').nth(1)
  const itemText = (await item.innerText()).replace(/\s+/g, ' ')
  const chip = `${await env.page.inputValue('[aria-label="쪽 번호"]')} ${(await env.page.locator('[data-footer-chip]').innerText()).trim()}`
  const thumb = await item.locator('canvas').boundingBox()
  const drawerPic = await shot(env)
  await materialDrawer(env.page, false)
  const thumbHex = [drawerPic.hex(thumb.x + thumb.width * 0.3, thumb.y + thumb.height * 0.3), drawerPic.hex(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2)]
  check(`${t} 탭에 제목, 자료함에 제목·"4p"·작은 그림, 쪽 번호 "1 / 4"`, i.state.materials.length === 2 && tabText.includes('deck-a') && itemText.includes('deck-a') && itemText.includes('4p') && chip === '1 / 4' && near(thumbHex[0], pageHex(0), 8) && near(thumbHex[1], '#0000ff', 40),
    `${itemText} | ${chip} | 작은 그림 ${thumbHex.join(' ')}`)
  check(`${t} 16:9 쪽의 자리 = 배치 규칙 (442, 229, 1036 × 582.75), 자동 맞춤`, image.x === 442 && image.y === 229 && image.w === 1036 && Math.abs(image.h - 582.75) < 1e-9 && i.autoFit, JSON.stringify(image))
  const seen = [hexImage(pic, i, 0.3, 0.3), hexImage(pic, i, 0.03, 0.05), hexImage(pic, i, 0.5, 0.5), hexAt(pic, i, card.x + 8, card.y + card.h / 2), hexAt(pic, i, card.x + 100, card.y - 20)]
  check(`${t} 쪽 그림이 그 자리에: 바탕, 왼쪽 위 빨간 네모, 가운데 파란 띠, 흰 카드, 카드 밖은 판`, near(seen[0], pageHex(0), 3) && near(seen[1], RED, 3) && near(seen[2], '#0000ff', 3) && near(seen[3], PAPER, 2) && near(seen[4], BOARD, 2), seen.join(' '))

  await env.page.click('[data-page-btn="next"]')
  ;({ i, pic } = await look(env))
  const tall = i.state.page.layout.image
  check(`${t} 다음 버튼 → 2쪽(세로 쪽): 세로 카드에 그 쪽의 그림`, i.state.pageIndex === 1 && tall.h > tall.w && near(hexImage(pic, i, 0.3, 0.3), pageHex(1), 3) && near(hexImage(pic, i, 0.05, 0.03), RED, 3), `${tall.w.toFixed(1)} × ${tall.h.toFixed(1)}, ${hexImage(pic, i, 0.3, 0.3)}`)
  await env.page.click('[data-page-btn="prev"]')
  const backTo = (await info(env)).state.pageIndex
  // 화면(React)이 "1쪽"을 그린 다음에 입력한다. 그 전에 입력하면 뒤늦은 다시 그리기가 입력칸을 1로 되돌려 놓는다
  await env.page.waitForFunction(() => document.querySelector('[aria-label="쪽 번호"]')?.value === '1', null, { timeout: 3000 }).catch(() => {})
  await typePage(env, 3)
  ;({ i, pic } = await look(env))
  check(`${t} 이전 버튼 → 1쪽, 쪽 번호 3 + Enter → 3쪽 (파일에서 돌려 둔 쪽: 빨간 네모가 오른쪽 위)`, backTo === 0 && i.state.pageIndex === 2 && i.state.page.layout.image.h > i.state.page.layout.image.w && near(hexImage(pic, i, 0.95, 0.03), RED, 3) && near(hexImage(pic, i, 0.05, 0.03), pageHex(2), 3),
    `${hexImage(pic, i, 0.95, 0.03)} ${hexImage(pic, i, 0.05, 0.03)}`)

  // 쪽마다 필기가 따로, 다녀와도 그대로
  await typePage(env, 1)
  await setPen(env, 'pen', { width: 6, color: '#FF508B', dash: 0 })
  i = await info(env)
  const [x0, y] = onImage(i, 0.3, 0.75)
  const [x1] = onImage(i, 0.7, 0.75)
  const mid = (x0 + x1) / 2
  await draw(env, [[x0, y], [x1, y]])
  await env.page.click('[data-page-btn="next"]')
  const away = await look(env)
  await env.page.click('[data-page-btn="prev"]')
  ;({ i, pic } = await look(env))
  check(`${t} 필기는 쪽마다 따로이고, 다른 쪽에 다녀와도 남아 있음`, away.i.strokes === 0 && !near(hexAt(away.pic, away.i, mid, y), PINK, 40) && i.strokes === 1 && near(hexAt(pic, i, mid, y), PINK, 2), `2쪽 ${away.i.strokes}개, 돌아와서 ${i.strokes}개 ${hexAt(pic, i, mid, y)}`)

  // 회전: 그림만 돌고 필기는 판에 그대로, 되돌리기로 돌아온다
  await env.page.click('[aria-label="우로 회전"]')
  const turned = await look(env, `${env.tag}-7-rotated`)
  await env.page.keyboard.press('Control+KeyZ')
  ;({ i, pic } = await look(env))
  const tl = turned.i.state.page.layout.image
  check(`${t} 우로 회전: 90°, 세로 카드, 빨간 네모가 오른쪽 위, 필기는 판의 제자리, 자동 맞춤`, turned.i.state.page.rotation === 90 && tl.h > tl.w && near(hexImage(turned.pic, turned.i, 0.95, 0.03), RED, 3) && turned.i.strokes === 1 && near(hexAt(turned.pic, turned.i, mid, y), PINK, 2) && turned.i.autoFit,
    `${turned.i.state.page.rotation}°, ${hexImage(turned.pic, turned.i, 0.95, 0.03)}, 필기 ${hexAt(turned.pic, turned.i, mid, y)}`)
  check(`${t} 되돌리기 → 회전만 돌아옴 (필기는 그대로)`, i.state.page.rotation === 0 && i.strokes === 1 && near(hexImage(pic, i, 0.03, 0.05), RED, 3) && near(hexAt(pic, i, mid, y), PINK, 2), `${i.state.page.rotation}°, 선 ${i.strokes}개`)

  // 다른 PDF를 열면 앞 문서는 닫힌다 (pdf.js 워커가 하나만 남는다). 앞 자료를 고르면 다시 열린다
  const workers = async () => {
    for (let n = 0; n < 60 && env.page.workers().length !== 1; n += 1) await sleep(50)
    return env.page.workers().length
  }
  await addPdf(env, { name: 'deck-b.pdf', buffer: makeTestPdf([{ width: 800, height: 600, color: [0.9, 0.9, 1] }, { width: 800, height: 600, color: [1, 1, 0.8] }]) })
  const second = await look(env)
  const w2 = await workers()
  const [whiteboard, first] = second.i.state.materials
  await env.page.click(`[data-material="${first.id}"]`)
  ;({ i, pic } = await look(env))
  check(`${t} 두 번째 PDF가 열리고("1 / 2") 워커는 하나`, second.i.state.materials.length === 3 && second.i.state.pageCount === 2 && near(hexImage(second.pic, second.i, 0.3, 0.3), '#e6e6ff', 3) && w2 === 1, `워커 ${w2}개, ${hexImage(second.pic, second.i, 0.3, 0.3)}`)
  check(`${t} 첫 PDF를 다시 고르면 다시 열림: 보던 쪽·필기 그대로, 워커는 하나`, i.state.materialId === first.id && i.state.pageIndex === 0 && i.strokes === 1 && near(hexImage(pic, i, 0.3, 0.3), pageHex(0), 3) && near(hexAt(pic, i, mid, y), PINK, 2) && (await workers()) === 1,
    `${hexImage(pic, i, 0.3, 0.3)}, 선 ${i.strokes}개`)
  await env.page.click(`[data-material="${whiteboard.id}"]`)
  const board = await look(env)
  await env.page.click(`[data-material="${first.id}"]`)
  const reopened = (await info(env)).pdf
  ;({ i, pic } = await look(env))
  check(`${t} 화이트보드에 다녀와도 PDF 문서는 열려 있고 쪽이 다시 보임`, board.i.state.page.layout === null && near(hexAt(board.pic, board.i, 30, 30), BOARD, 2) && board.i.pdf.open && reopened.open && reopened.opening === null && near(hexImage(pic, i, 0.3, 0.3), pageHex(0), 3),
    `화이트보드에서 문서 열림 ${board.i.pdf.open}, 돌아와서 ${hexImage(pic, i, 0.3, 0.3)}`)
}

// ── 8. 손바닥 규칙 (CDP로 볼 수 있는 것만) ─────────────────────────────────
/** 닿아 있는 펜을 더 움직인다 */
async function penMove(env, points) {
  for (const pt of points) await env.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'left', buttons: 1, pointerType: 'pen', force: 0.5 })
}
const sameView = (a, b) => a.view.s === b.view.s && Math.abs(a.view.tx - b.view.tx) < 0.5 && Math.abs(a.view.ty - b.view.ty) < 0.5

async function palmSection(env) {
  const t = `${env.tag} 손바닥:`
  await gotoBoard(env)
  const i = await info(env)
  const [a, m, b] = [toScreen(i, 600, 400), toScreen(i, 750, 400), toScreen(i, 900, 400)]
  const from = { x: a.x + 40, y: a.y + 120 }
  const to = { x: a.x + 100, y: a.y + 160 }
  const ignored = (v) => Object.values(v.input.ignoredTouches).reduce((x, n) => x + n, 0)
  await penStroke(env.cdp, line(a, m, 6), { keepDown: true })
  await fingerDrag(env.cdp, from, to)
  await penMove(env, line(m, b, 6).slice(1))
  await penUp(env.cdp, b)
  let j = await info(env)
  check(`${t} 펜이 닿아 있는 동안 얹은 손가락은 화면을 움직이지 못함 (선도 끊기지 않음)`, sameView(i, j) && j.strokes === 1 && ignored(j) === ignored(i) + 1, `무시한 손가락 ${ignored(j) - ignored(i)}, 선 ${j.strokes}개`)
  await penHover(env.cdp, a.x, a.y - 60)
  await fingerDrag(env.cdp, from, to, { steps: 6, stepMs: 4 })
  const soon = await info(env)
  await sleep(500)
  await fingerDrag(env.cdp, from, to)
  const later = await info(env)
  check(`${t} 펜이 가까이 있을 때(0.4초 안) 시작한 손가락은 무시, 그 뒤에는 이동`, sameView(j, soon) && !sameView(soon, later), `이동 (${(later.view.tx - soon.view.tx).toFixed(1)}, ${(later.view.ty - soon.view.ty).toFixed(1)})`)

  const btn = await env.page.locator(rail('eraser')).boundingBox()
  const tap = async () => {
    await touch(env.cdp, 'touchStart', [{ id: 1, x: btn.x + btn.width / 2, y: btn.y + btn.height / 2 }])
    await touch(env.cdp, 'touchEnd', [])
  }
  await penHover(env.cdp, a.x, a.y)
  await tap()
  await sleep(200)
  const blocked = await info(env)
  await sleep(350)
  await tap()
  await env.page.waitForFunction(() => window.__board.engine.getState().tool === 'eraser', null, { timeout: 2000 }).catch(() => {})
  j = await info(env)
  check(`${t} 펜이 떠 있을 때 손가락으로 누른 버튼은 눌리지 않고, 0.4초 뒤에는 눌림`, blocked.state.tool === 'pen' && blocked.input.blockedClicks === later.input.blockedClicks + 1 && j.state.tool === 'eraser', `막은 click ${blocked.input.blockedClicks - later.input.blockedClicks}번, 나중 도구 ${j.state.tool}`)
  await env.page.keyboard.press('Escape')
}

// ── 9. 쓰는 중에는 명령을 받지 않는다 ──────────────────────────────────────
async function busySection(env) {
  const t = `${env.tag} 쓰는 중:`
  await reset(env)
  await setPen(env, 'pen', { width: 8, color: '#2E3542', dash: 0 })
  const i = await info(env)
  const [a, m, b] = [toScreen(i, 500, 500), toScreen(i, 700, 500), toScreen(i, 900, 500)]
  await penStroke(env.cdp, line(a, m, 6), { keepDown: true })
  await env.page.keyboard.press('KeyW')
  await env.page.keyboard.press('Control+KeyZ')
  await wheel(env.cdp, m.x, m.y, -200, { modifiers: 2 })
  const during = await E(env, () => {
    const { engine } = window.__board
    for (const command of ['zoomIn', 'addWhiteboard', 'clearAll', 'nextPage']) engine[command]()
    engine.setTool('eraser')
    return { busy: engine.isBusy(), tool: engine.getState().tool, materials: engine.getState().materials.length }
  })
  await penMove(env, line(m, b, 6).slice(1))
  await penUp(env.cdp, b)
  const { i: j, pic } = await look(env, `${env.tag}-9-busy`)
  check(`${t} 펜이 닿아 있는 동안 단축키(W, Ctrl+Z)·Ctrl+휠·명령은 아무 일도 하지 않음`, during.busy && during.tool === 'pen' && during.materials === i.state.materials.length && sameView(i, j) && j.state.tool === 'pen', JSON.stringify(during))
  check(`${t} 그 선은 끝까지 펜 선 하나`, j.strokes === 1 && near(hexAt(pic, j, 600, 500), INK, 2) && near(hexAt(pic, j, 850, 500), INK, 2), `선 ${j.strokes}개, ${hexAt(pic, j, 600, 500)} ${hexAt(pic, j, 850, 500)}`)
}

// ── 10. 나갈 때 묻기 ───────────────────────────────────────────────────────
async function leaveSection(env) {
  const t = `${env.tag} 나가기:`
  const path = () => new URL(env.page.url()).pathname
  const left = () => env.page.waitForFunction(() => window.location.pathname !== '/board', null, { timeout: 3000 }).then(() => true, () => false)
  const dialog = env.page.locator('[data-dialog]')
  await gotoBoard(env)
  await env.page.click('button:has-text("나가기")')
  check(`${t} 필기가 없으면 묻지 않고 홈으로`, (await left()) && path() === '/', env.page.url())
  await gotoBoard(env)
  await draw(env, [[500, 300], [900, 300]])
  await env.page.click('button:has-text("나가기")')
  const asked = (await dialog.count()) ? await dialog.innerText() : ''
  if (asked) await env.page.click('[data-dialog] button:has-text("취소")')
  check(`${t} 필기가 있으면 묻고, 취소하면 남음`, asked.includes('나가면 지금까지 쓴 필기가 사라집니다. 나갈까요?') && path() === '/board', asked.replace(/\n/g, ' / '))
  await env.page.goBack({ timeout: 2000 }).catch(() => {})
  const askedBack = await dialog.waitFor({ timeout: 2000 }).then(() => true, () => false)
  if (askedBack) await env.page.click('[data-dialog] button:has-text("취소")')
  check(`${t} 뒤로 가기도 필기가 있으면 묻고, 취소하면 남음`, askedBack && path() === '/board' && (await info(env)).strokes === 1)
  await env.page.keyboard.press('Control+KeyZ') // 필기를 없앤다
  await frames(env)
  await env.page.goBack({ timeout: 2000 }).catch(() => {})
  check(`${t} 필기가 없으면 뒤로 가기로 바로 나감`, (await left()) && (await dialog.count()) === 0, env.page.url())
  await gotoBoard(env)
}

// ── 11. 강제 다크 모드: 캔버스 안의 색은 그대로 ────────────────────────────
async function darkSection(env) {
  const t = `${env.tag} 다크:`
  await addPdf(env, { name: 'white.pdf', buffer: makeTestPdf([{ width: 960, height: 540, color: [1, 1, 1] }]) })
  await setPen(env, 'pen', { width: 8, color: '#2E3542', dash: 0 })
  const [x0, y] = onImage(await info(env), 0.2, 0.3)
  await draw(env, [[x0, y], [x0 + 300, y]], { mouse: true })
  await env.page.keyboard.press('KeyW')
  await draw(env, [[440, 150, 0.5], [600, 150, 0.5]]) // 카드 위쪽의 판 위에 형광펜
  const { i, pic } = await look(env, `${env.tag}-11-dark`)
  const { card } = i.state.page.layout
  const swatches = await env.page.$$eval(`${bar} canvas[data-color]`, (els) => els.map((e) => ({ color: e.dataset.color.toLowerCase(), x: e.getBoundingClientRect().x + e.getBoundingClientRect().width / 2, y: e.getBoundingClientRect().y + e.getBoundingClientRect().height / 2 })))
  const panel = pic.px(Math.round(i.box.x + i.box.w * 0.6), 30) // 위 막대의 빈 곳 (CSS 색)
  const seen = [hexAt(pic, i, card.x + 8, card.y + card.h / 2), hexImage(pic, i, 0.3, 0.6), hexAt(pic, i, x0 + 150, y), hexAt(pic, i, 520, 150), hexAt(pic, i, 470, 190)]
  check(`${t} 화면 틀(CSS)은 어두워져 있음`, panel[0] + panel[1] + panel[2] < 300, `위 막대 바탕 ${panel.join(',')}`)
  check(`${t} 종이(카드·쪽)는 #ffffff, 펜 색·판 색은 그대로, 형광펜은 밝은 화면과 같은 색`, seen[0] === PAPER && seen[1] === PAPER && seen[2] === INK && near(seen[3], HL_ON_BOARD, 3) && seen[4] === BOARD, seen.join(' '))
  check(`${t} 색 견본 3개가 원래 색`, swatches.length === 3 && swatches.every((s) => near(pic.hex(s.x, s.y), s.color, 4)), swatches.map((s) => `${s.color}→${pic.hex(s.x, s.y)}`).join(' '))
}

// ── 13. 쓰는 중에 GPU가 죽었다 살아난다 ────────────────────────────────────
async function gpuSection(env) {
  const t = `${env.tag} GPU:`
  await gotoBoard(env)
  await addPdf(env, { name: 'deck-a.pdf', buffer: makeTestPdf(PAGES) })
  await setPen(env, 'pen', { width: 8, color: '#FF508B', dash: 0 })
  const i = await info(env)
  const [x0, y0] = onImage(i, 0.15, 0.25)
  const [x1, y1] = onImage(i, 0.45, 0.8)
  await draw(env, [[x0, y0], [x1, y0]]) // 죽기 전부터 있던 필기
  await env.page.waitForSelector('[data-zoom-badge]', { state: 'detached' }) // "NN%" 표시가 사라진 뒤에 찍는다
  const before = (await look(env)).pic
  const [a, m, b] = [toScreen(i, x0, y1), toScreen(i, (x0 + x1) / 2, y1), toScreen(i, x1, y1)]
  await penStroke(env.cdp, line(a, m, 6), { keepDown: true })
  const session = await env.browser.newBrowserCDPSession()
  await session.send('Browser.crashGpuProcess').catch(() => {})
  const recovered = await env.page.waitForFunction(() => window.__board.engine.getDebugStats().render.recoveries >= 1 && !window.__board.engine.getDebugStats().render.lost, null, { timeout: 20000 }).then(() => true, () => false)
  await penMove(env, line(m, b, 6).slice(1))
  await penUp(env.cdp, b)
  await idle(env, 20000)
  const { i: j, pic: after } = await look(env, `${env.tag}-13-gpu`)
  const band = { x: a.x - 10, y: a.y - 10, w: b.x - a.x + 20, h: 20 }
  const rest = diff(before, after, i.box, band)
  const ink = blob(after, j, PINK, band)
  check(`${t} 펜으로 쓰는 중에 GPU가 죽었다 살아남`, recovered && j.render.contextLosses >= 1 && j.render.recoveries >= 1, `잃음 ${j.render.contextLosses}번, 복구 ${j.render.recoveries}번`)
  await materialDrawer(env.page)
  const thumb = await env.page.locator('[data-material-card] canvas').nth(1).boundingBox()
  const thumbBack = await env.page.waitForFunction(() => window.__board.engine.getState().materials[1].thumbSeq >= 3, null, { timeout: 5000 }).then(() => true, () => false)
  await frames(env)
  const small = await shot(env)
  check(`${t} 자료함의 작은 그림도 다시 그려짐`, thumbBack && near(small.hex(thumb.x + thumb.width * 0.3, thumb.y + thumb.height * 0.3), pageHex(0), 8), small.hex(thumb.x + thumb.width * 0.3, thumb.y + thumb.height * 0.3))
  await materialDrawer(env.page, false)
  check(`${t} 펜을 뗀 뒤의 화면 = 죽기 전 화면 + 그 선 (색 견본 포함)`, j.strokes === 2 && rest.over <= 20 && Math.abs(ink.x - m.x) < 2 && Math.abs(ink.y - m.y) < 1.5, `선 ${j.strokes}개, 선 밖 ${rest.text}, 선의 가운데 (${ink.x.toFixed(1)}, ${ink.y.toFixed(1)}) vs (${m.x.toFixed(1)}, ${m.y.toFixed(1)})`)
}

// ── 14. 창 크기가 바뀔 때 ──────────────────────────────────────────────────
async function resizeSection(env) {
  const t = `${env.tag} 크기 바꿈:`
  const size = env.page.viewportSize()
  await gotoBoard(env)
  await addPdf(env, { name: 'deck-a.pdf', buffer: makeTestPdf(PAGES) })
  await setPen(env, 'pen', { width: 12, color: '#FF508B', dash: 0 })
  await draw(env, [[960, 540]])
  await idle(env)
  // 크기를 바꾼 바로 그 화면을 찍는다. 캔버스가 지워진 채 한 번이라도 보이면 새까만 픽셀이 찍힌다
  const black = (pic, i) => {
    let n = 0
    pic.scan(i.box, (rgb) => {
      if (rgb[0] + rgb[1] + rgb[2] === 0) n += 1
    })
    return n
  }
  const center = (v) => ({ x: (v.box.w / 2 - v.view.tx) / v.view.s, y: (v.box.h / 2 - v.view.ty) / v.view.s })
  let a = await info(env)
  await env.page.setViewportSize({ width: 1100, height: 700 })
  let pic = await shot(env)
  let i = await info(env)
  check(`${t} 자동 맞춤일 때 줄이면: 다시 맞추고, 빈 화면이 끼지 않음`, i.autoFit && i.view.s < a.view.s && i.box.w < a.box.w && black(pic, i) === 0, `배율 ${a.view.s.toFixed(3)} → ${i.view.s.toFixed(3)}, 검은 픽셀 ${black(pic, i)}`)
  await glued(env, `${t} 줄인 뒤에도 필기가 판에 붙어 있음`)
  for (let n = 0; n < 3; n += 1) await env.page.click(rail('zoomIn'))
  await idle(env)
  a = await info(env)
  await env.page.setViewportSize(size)
  pic = await shot(env, `${env.tag}-14-resized`)
  i = await info(env)
  const drift = Math.hypot(center(a).x - center(i).x, center(a).y - center(i).y) * i.view.s
  check(`${t} 확대한 채 키우면: 배율 그대로, 보던 가운데가 그대로 가운데, 빈 화면 없음`, !i.autoFit && i.view.s === a.view.s && drift < 1 && black(pic, i) === 0, `가운데가 ${drift.toFixed(2)}px 움직임, 검은 픽셀 ${black(pic, i)}`)
  await idle(env)
  const rest = await glued(env, `${t} 키운 뒤에도 필기가 판에 붙어 있음`)
  check(`${t} 쪽 그림도 제자리 (선명하게 다시 그린 뒤)`, near(hexImage(rest.pic, rest.i, 0.3, 0.3), pageHex(0), 3) && near(hexImage(rest.pic, rest.i, 0.5, 0.42), pageHex(0), 3) && near(hexImage(rest.pic, rest.i, 0.5, 0.47), '#0000ff', 3), `${hexImage(rest.pic, rest.i, 0.3, 0.3)} ${hexImage(rest.pic, rest.i, 0.5, 0.47)}`)
}

// ── 15. 실제 수업 자료 (BOARD_TEST_PDF가 있을 때만. 숫자를 재서 알려 준다) ──
async function deckSection(env) {
  const file = process.env.BOARD_TEST_PDF
  if (!file) return
  const t = `${env.tag} 실제 자료:`
  await gotoBoard(env)
  // 파일을 고른 때부터 첫 쪽이 그려질 때까지
  await E(env, () => {
    window.__opened = null
    document.addEventListener('change', () => {
      const t0 = performance.now()
      const tick = () => {
        const s = window.__board.engine.getState()
        if (s.pageCount > 1 && s.page.status === 'ready') window.__opened = performance.now() - t0
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, { capture: true, once: true })
  })
  await addPdf(env, file)
  const first = await look(env, `${env.tag}-15-deck`)
  const opened = await E(env, () => window.__opened)
  check(`${t} 9쪽이 열리고 첫 쪽이 보임`, first.i.state.pageCount === 9 && first.i.render.surfaces.pageBase !== null, `파일을 고르고 첫 쪽까지 ${Math.round(opened)}ms, 쪽 그림 ${first.i.render.surfaces.pageBase}, 캔버스 ${first.i.render.surfaces.main}`)
  /** 그 쪽으로 넘기고: 쪽 그림이 보일 때까지(ready), 선명하게 다시 그려질 때까지(sharp)의 ms */
  const turn = (index) => E(env, (n) => new Promise((done) => {
    const { engine } = window.__board
    const t0 = performance.now()
    engine.goToPage(n)
    let ready = null
    const tick = () => {
      const now = performance.now() - t0
      const r = engine.getDebugStats().render
      if (ready === null && engine.getState().page.status === 'ready') ready = Math.round(now)
      if ((ready !== null && !r.needsSettle && r.settlePhase === 'idle') || now > 30000) done({ ready, sharp: Math.round(now) })
      else requestAnimationFrame(tick)
    }
    tick()
  }), index)
  const neighborReady = (index) => env.page.waitForFunction((n) => window.__board.engine.getDebugStats().render.pageBases.some((text) => text.startsWith(`${n}:`)), index, { timeout: 30000 }).then(() => true, () => false)
  const text = (r) => `보일 때까지 ${r.ready}ms, 선명해질 때까지 ${r.sharp}ms`
  const warm = (await neighborReady(1)) ? await turn(1) : null
  const cold = await turn(5)
  check(`${t} 맞춤 배율에서 쪽 넘김`, warm !== null && warm.ready !== null && cold.ready !== null, `미리 그려 둔 옆 쪽: ${warm ? text(warm) : '준비 안 됨'} / 처음 보는 쪽: ${text(cold)}`)
  // 300%로 확대한 뒤 같은 것
  const { box } = await info(env)
  let gain = 1 // 기기 흉내를 낸 창에서는 CDP에 넣은 휠 값의 일부만 온다. 한 번 보내 보고 맞춘다
  for (let n = 0; n < 8; n += 1) {
    const { view } = await info(env)
    const need = Math.log(3 / view.s) / Math.log(1.002)
    if (Math.abs(need) < 1) break
    await wheel(env.cdp, box.x + box.w / 2, box.y + box.h / 2, -need * gain, { modifiers: 2 })
    await frames(env)
    const got = Math.log((await info(env)).view.s / view.s) / Math.log(1.002)
    if (got) gain *= need / got
  }
  await idle(env, 30000)
  const zoomed = await look(env, `${env.tag}-15-deck-300`)
  const warm3 = (await neighborReady(6)) ? await turn(6) : null
  const cold3 = await turn(8)
  const end = await info(env)
  check(`${t} 300%에서 쪽 넘김`, Math.abs(zoomed.i.view.s - 3) < 0.05 && warm3 !== null && warm3.ready !== null && cold3.ready !== null,
    `배율 ${zoomed.i.state.zoom.percent}%, 미리 그려 둔 옆 쪽: ${warm3 ? text(warm3) : '준비 안 됨'} / 처음 보는 쪽: ${text(cold3)} / 캐시 ${JSON.stringify(end.render.surfaces)}, 어림 ${end.render.estimatedMB}MB`)
}

// ── 구역 목록 ──────────────────────────────────────────────────────────────
const MAIN = [
  ['empty', emptySection], ['pen', penSection], ['style', styleSection], ['eraser', eraserSection], ['history', historySection], ['view', viewSection],
  ['perf', perfSection], ['pdf', pdfSection], ['palm', palmSection], ['busy', busySection], ['leave', leaveSection], ['resize', resizeSection], ['deck', deckSection],
]
const REAL = [['pen', penSection], ['view', viewSection], ['pdf', pdfSection]] // 12. 기기 흉내 없이 진짜 배율 1.5로 한 번 더
const wants = (name) => only.length === 0 || only.includes(name)

async function runSections(env, list, all = false) {
  for (const [name, fn] of list) {
    if (!all && !wants(name)) continue
    try {
      await fn(env)
    } catch (err) {
      check(`${env.tag} ${name}: 시험 도중 오류 없음`, false, err.stack || err.message)
      await gotoBoard(env).catch(() => {})
    }
  }
}

async function withBrowser(args, run) {
  const browser = await launch({ args })
  try {
    await run(browser)
  } catch (err) {
    check('시험 도중 오류 없음', false, err.stack || err.message)
  } finally {
    await browser.close()
  }
}

await withBrowser([], async (browser) => {
  const env = await openEnv(browser, 'tab')
  await runSections(env, MAIN)
  if (wants('dark')) {
    const dark = await openEnv(browser, 'dark', { dark: true })
    await runSections(dark, [['dark', darkSection]])
    check('dark 콘솔 오류 없음', dark.errors.length === 0, dark.errors.slice(0, 4).join(' | '))
    await dark.context.close()
  }
  await runSections(env, [['gpu', gpuSection]]) // 크롬의 GPU 프로세스를 죽이므로 맨 끝에
  check('tab 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 4).join(' | '))
})
if (wants('real')) {
  await withBrowser(['--force-device-scale-factor=1.5', '--window-size=1280,800'], async (browser) => {
    const env = await openEnv(browser, 'real', { real: true })
    await runSections(env, REAL, true)
    check('real 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 4).join(' | '))
  })
}
report('판서 화면 (화면 + 엔진 + 그리는 쪽 + 입력 + PDF)')
console.log(`스크린샷: ${SHOTS}`)
