// 실제 크롬을 띄워 하는 시험의 공용 도구.
//   - 크롬 띄우기 (이 컴퓨터에 깔린 크롬을 쓴다. 따로 내려받지 않는다)
//   - 펜·손가락·마우스 입력 만들기 (크롬 개발자 도구 프로토콜, CDP)
//   - 화면 캡처에서 픽셀 색 읽기 (판서용 캔버스에서 getImageData를 부르지 않기 위해)
//
// 알아 둘 한계: CDP의 펜은 "마우스 길"로 들어온다(윈도우 펜과 같음). 안드로이드의 S펜은 "터치 길"로
// 들어오므로, 손바닥 처리 같은 안드로이드 고유 동작은 여기서 시험할 수 없다.
import zlib from 'node:zlib'
import { chromium } from 'playwright-core'

export const BASE_URL = process.env.BOARD_URL || 'http://localhost:5180'

/** 크롬을 띄운다. args에 '--force-device-scale-factor=1.5' 같은 값을 줄 수 있다. */
export async function launch({ headless = true, args = [] } = {}) {
  return chromium.launch({ channel: 'chrome', headless, args })
}

/** 태블릿과 비슷한 창(가로 1280×800, 배율 2, 터치 가능)을 만든다. */
export async function newTabletContext(browser, options = {}) {
  return browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    hasTouch: true,
    locale: 'ko-KR',
    ...options,
  })
}

/** 콘솔 오류와 페이지 오류를 모은다. 돌려준 배열에 쌓인다. */
export function watchConsole(page, label = 'page', { ignore = [] } = {}) {
  const messages = []
  page.on('console', (msg) => {
    if (!['error', 'warning'].includes(msg.type())) return
    const text = msg.text()
    if (ignore.some((pattern) => text.includes(pattern))) return
    messages.push(`[${label}] ${msg.type()}: ${text}`)
  })
  page.on('pageerror', (err) => messages.push(`[${label}] PAGEERROR: ${err.message}`))
  return messages
}

/** 시험 결과를 모으고 끝에 요약을 찍는 작은 도구. */
export function createChecker() {
  const results = []
  return {
    results,
    check(name, ok, detail = '') {
      results.push({ name, ok: Boolean(ok), detail: String(detail) })
      return Boolean(ok)
    },
    /** 결과를 찍고, 실패가 있으면 process.exitCode = 1 */
    report(title = '') {
      const failed = results.filter((r) => !r.ok)
      if (title) console.log(`\n== ${title}`)
      for (const r of results) console.log(`${r.ok ? '  ok  ' : '  FAIL'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`)
      console.log(`${results.length - failed.length} / ${results.length} 통과`)
      if (failed.length) process.exitCode = 1
      return failed.length === 0
    },
  }
}

// ── 입력 ───────────────────────────────────────────────────────────────────
// 좌표는 모두 화면(뷰포트) 기준 CSS px.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 펜을 화면에 대지 않고 움직인다 (호버). */
export async function penHover(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, pointerType: 'pen', buttons: 0 })
}

/**
 * 펜으로 선 하나를 긋는다.
 * points: [{ x, y, p? }] (p = 필압 0..1, 기본 0.5). stepMs: 점 사이 시간(0이면 기다리지 않음).
 * keepDown: true면 펜을 떼지 않고 끝낸다(중간 상태를 시험할 때). 그 뒤 penUp()으로 뗀다.
 */
export async function penStroke(cdp, points, { stepMs = 4, keepDown = false, tiltX = 0, tiltY = 0 } = {}) {
  if (!points.length) return
  const first = points[0]
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: first.x, y: first.y, button: 'left', buttons: 1, clickCount: 1,
    pointerType: 'pen', force: first.p ?? 0.5, tiltX, tiltY,
  })
  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i]
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: pt.x, y: pt.y, button: 'left', buttons: 1,
      pointerType: 'pen', force: pt.p ?? 0.5, tiltX, tiltY,
    })
    if (stepMs) await sleep(stepMs)
  }
  if (!keepDown) await penUp(cdp, points[points.length - 1])
}

export async function penUp(cdp, point) {
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1, pointerType: 'pen',
  })
}

/** 마우스로 끈다. button: 'left' | 'middle' */
export async function mouseDrag(cdp, points, { button = 'left', stepMs = 4 } = {}) {
  const buttons = button === 'middle' ? 4 : 1
  const first = points[0]
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: first.x, y: first.y, buttons: 0 })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: first.x, y: first.y, button, buttons, clickCount: 1 })
  for (let i = 1; i < points.length; i += 1) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[i].x, y: points[i].y, button, buttons })
    if (stepMs) await sleep(stepMs)
  }
  const last = points[points.length - 1]
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: last.x, y: last.y, button, buttons: 0, clickCount: 1 })
}

/** 마우스 휠. modifiers: 2 = Ctrl, 8 = Shift (CDP 값) */
export async function wheel(cdp, x, y, deltaY, { deltaX = 0, modifiers = 0 } = {}) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY, modifiers })
}

/**
 * 손가락 입력을 직접 보낸다. touches: [{ id, x, y, radius? }].
 * 주의: touchEnd / touchCancel에는 "아직 닿아 있는 손가락"만 적는다. 빈 배열이면 모두 뗀 것.
 */
export async function touch(cdp, type, touches) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: touches.map((t) => ({ id: t.id, x: t.x, y: t.y, radiusX: t.radius ?? 8, radiusY: t.radius ?? 8, force: 0.5 })),
  })
}

/** 한 손가락으로 끈다. */
export async function fingerDrag(cdp, from, to, { steps = 12, stepMs = 8, id = 1 } = {}) {
  await touch(cdp, 'touchStart', [{ id, ...from }])
  for (let i = 1; i <= steps; i += 1) {
    const k = i / steps
    await touch(cdp, 'touchMove', [{ id, x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }])
    if (stepMs) await sleep(stepMs)
  }
  await touch(cdp, 'touchEnd', [])
}

/** 두 손가락을 center에서 gapFrom → gapTo 로 벌리거나 오므린다 (가로 방향). */
export async function pinch(cdp, center, gapFrom, gapTo, { steps = 16, stepMs = 8, moveTo = null } = {}) {
  const at = (k) => {
    const gap = gapFrom + (gapTo - gapFrom) * k
    const cx = moveTo ? center.x + (moveTo.x - center.x) * k : center.x
    const cy = moveTo ? center.y + (moveTo.y - center.y) * k : center.y
    return [
      { id: 1, x: cx - gap / 2, y: cy },
      { id: 2, x: cx + gap / 2, y: cy },
    ]
  }
  await touch(cdp, 'touchStart', at(0).slice(0, 1))
  await touch(cdp, 'touchStart', at(0))
  for (let i = 1; i <= steps; i += 1) {
    await touch(cdp, 'touchMove', at(i / steps))
    if (stepMs) await sleep(stepMs)
  }
  await touch(cdp, 'touchEnd', [])
}

// ── 화면 캡처에서 색 읽기 ──────────────────────────────────────────────────

/** PNG 풀기 (8비트, 인터레이스 없음, RGB 또는 RGBA). */
export function decodePng(buf) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  for (let i = 0; i < 8; i += 1) if (buf[i] !== signature[i]) throw new Error('PNG 파일이 아닙니다')
  let off = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString('latin1', off + 4, off + 8)
    const data = buf.subarray(off + 8, off + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    off += 12 + len
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`지원하지 않는 PNG: depth ${bitDepth} type ${colorType} interlace ${interlace}`)
  }
  const bpp = colorType === 6 ? 4 : 3
  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * bpp
  const out = Buffer.alloc(width * height * 4)
  let prev = Buffer.alloc(stride)
  let p = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[p]
    p += 1
    const line = Buffer.from(raw.subarray(p, p + stride))
    p += stride
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? line[x - bpp] : 0
      const b = prev[x]
      const c = x >= bpp ? prev[x - bpp] : 0
      let v = line[x]
      if (filter === 1) v = (v + a) & 255
      else if (filter === 2) v = (v + b) & 255
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255
      else if (filter === 4) {
        const pp = a + b - c
        const pa = Math.abs(pp - a)
        const pb = Math.abs(pp - b)
        const pc = Math.abs(pp - c)
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255
      } else if (filter !== 0) throw new Error(`PNG 필터 오류 ${filter}`)
      line[x] = v
    }
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4
      out[o] = line[x * bpp]
      out[o + 1] = line[x * bpp + 1]
      out[o + 2] = line[x * bpp + 2]
      out[o + 3] = bpp === 4 ? line[x * bpp + 3] : 255
    }
    prev = line
  }
  return { width, height, data: out }
}

/**
 * 화면을 캡처해 픽셀을 읽을 수 있게 돌려준다.
 * 돌려주는 객체의 좌표는 CSS px (scale = 기기 배율로 나눠 준다).
 *   px(x, y) → [r, g, b]      hex(x, y) → '#rrggbb'
 *   count(rect, test) → rect 안에서 test([r,g,b])가 참인 기기 픽셀 수
 */
export async function capture(page, { path } = {}) {
  const buf = await page.screenshot({ path, type: 'png' })
  const image = decodePng(buf)
  const viewport = page.viewportSize()
  const scale = viewport ? image.width / viewport.width : 1
  const at = (x, y) => {
    const ix = Math.min(image.width - 1, Math.max(0, Math.round(x * scale)))
    const iy = Math.min(image.height - 1, Math.max(0, Math.round(y * scale)))
    const o = (iy * image.width + ix) * 4
    return [image.data[o], image.data[o + 1], image.data[o + 2]]
  }
  return {
    ...image,
    scale,
    px: at,
    hex: (x, y) => `#${at(x, y).map((n) => n.toString(16).padStart(2, '0')).join('')}`,
    count(rect, test) {
      let n = 0
      const x0 = Math.max(0, Math.floor(rect.x * scale))
      const y0 = Math.max(0, Math.floor(rect.y * scale))
      const x1 = Math.min(image.width, Math.ceil((rect.x + rect.width) * scale))
      const y1 = Math.min(image.height, Math.ceil((rect.y + rect.height) * scale))
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const o = (y * image.width + x) * 4
          if (test([image.data[o], image.data[o + 1], image.data[o + 2]])) n += 1
        }
      }
      return n
    },
  }
}

/** 두 색이 tolerance 안에서 같은가. color는 '#rrggbb' 또는 [r,g,b]. */
export function colorNear(a, b, tolerance = 6) {
  const rgb = (c) => (typeof c === 'string' ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : c)
  const [r1, g1, b1] = rgb(a)
  const [r2, g2, b2] = rgb(b)
  return Math.abs(r1 - r2) <= tolerance && Math.abs(g1 - g2) <= tolerance && Math.abs(b1 - b2) <= tolerance
}

/**
 * 삼성 인터넷의 강제 다크 모드와 "비슷한" 상태를 만든다 (사이트가 밝게 해 달라고 해도 무시하고 CSS 색을 어둡게).
 * 색 값까지 삼성과 같지는 않다. 구조(CSS는 어두워지고 캔버스는 그대로)만 같다.
 * 쓰는 법: const context = await browser.newContext({ colorScheme: 'light' }); const page = await context.newPage(); await forceDark(context, page)
 */
export async function forceDark(context, page) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setAutoDarkModeOverride', { enabled: true })
  return cdp
}

/**
 * 시험용 작은 PDF를 만든다 (글꼴 없이 색 사각형만. 쪽마다 색이 다르다).
 * pages: [{ width, height, color: [r,g,b] 0..1, rotate? }]. 돌려주는 값: Buffer
 */
export function makeTestPdf(pages = [{ width: 960, height: 540, color: [1, 1, 1] }]) {
  const objects = []
  const add = (body) => {
    objects.push(body)
    return objects.length // 객체 번호 (1부터)
  }
  const catalogId = add('') // 자리만 잡아 둔다
  const pagesId = add('')
  const kids = []
  for (const page of pages) {
    const [r, g, b] = page.color || [1, 1, 1]
    const w = page.width
    const h = page.height
    // 바탕색 + 왼쪽 위 빨간 네모(방향 확인용) + 가운데 파란 띠
    const stream = [
      `${r} ${g} ${b} rg 0 0 ${w} ${h} re f`,
      `1 0 0 rg 0 ${h - 60} 60 60 re f`,
      `0 0 1 rg ${w * 0.25} ${h * 0.45} ${w * 0.5} ${h * 0.1} re f`,
    ].join('\n')
    const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${w} ${h}] /Contents ${contentId} 0 R /Resources << >>${page.rotate ? ` /Rotate ${page.rotate}` : ''} >>`,
    )
    kids.push(pageId)
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((id) => `${id} 0 R`).join(' ')}] >>`

  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

export { sleep }

/**
 * 선생님 수업 화면의 [수업 메뉴 ▾] 안에 있는 단추를 누른다 (게스트, 수업 끝내기, 설정, 전체화면).
 * 메뉴가 닫혀 있으면 먼저 연다. selector 예: '[data-end-lesson]', '[data-guest-button]', '[aria-label="설정"]'
 */
export async function lessonMenu(page, selector) {
  if (!(await page.locator(`[data-lesson-menu] ${selector}`).count())) await page.click('[data-lesson-menu-button]')
  await page.click(`[data-lesson-menu] ${selector}`)
}

/** [자료함] 서랍을 열거나(open = true) 닫는다. 작은 그림·↑ ↓ ✕·모둠 카드 표시는 서랍 안의 [data-material-card]에 있다 */
export async function materialDrawer(page, open = true) {
  const isOpen = (await page.locator('[data-material-drawer]').count()) > 0
  if (isOpen !== open) await page.click('[data-material-drawer-button]')
  if (open) await page.waitForSelector('[data-material-drawer]')
  else await page.waitForSelector('[data-material-drawer]', { state: 'detached' })
}
