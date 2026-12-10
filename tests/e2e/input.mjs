// 입력 모듈을 실제 크롬에서 확인한다 (tests/harness/input.html).
//   node tests/e2e/input.mjs        ← 개발 서버(http://localhost:5180)가 켜져 있어야 한다
//
// 펜은 CDP의 "마우스 길"로, 손가락은 터치 이벤트로 넣는다. 조사 때의 시나리오 S1~S12를 옮기고,
// 휠·마우스 가운데 버튼·버튼 위의 손바닥(규칙 7)을 더했다.
// 여기서 볼 수 없는 것: 안드로이드의 순서(손가락 취소가 먼저, 펜이 나중)는 PC 크롬으로 만들 수 없다.
// 그 순서는 tests/unit/input-controller.test.js가 가짜 이벤트로 확인한다.
import {
  BASE_URL,
  launch,
  newTabletContext,
  watchConsole,
  createChecker,
  penHover,
  penStroke,
  penUp,
  mouseDrag,
  wheel,
  touch,
  fingerDrag,
  pinch,
  sleep,
} from './lib.mjs'

const PAGE = `${BASE_URL}/tests/harness/input.html`
const TOP = 60 // 캔버스의 위쪽 가장자리 (그 위는 가짜 툴바)
const BUTTON = { x: 72, y: 30 } // 툴바 버튼의 가운데
const checker = createChecker()

// 캔버스 기준 좌표 → 화면 좌표. pt는 손가락 번호가 붙은 점(touch에 넘긴다), at은 번호 없는 점(fingerDrag·pinch에 넘긴다)
const pt = (x, y, id = 1) => ({ id, x, y: y + TOP })
const at = (x, y) => ({ x, y: y + TOP })
const boardAt = (view, x, y) => ({ x: (x - view.tx) / view.s, y: (y - view.ty) / view.s })
const fixed = (n, digits = 3) => (typeof n === 'number' ? n.toFixed(digits) : String(n))

// 화면의 한 점 아래에 있는 판의 점이 한 번에 얼마나 움직였는지의 최댓값 (튀는지 보기 위해)
function maxStep(views, at = { x: 500, y: 300 }) {
  let max = 0
  for (let i = 1; i < views.length; i += 1) {
    const a = boardAt(views[i - 1], at.x, at.y)
    const b = boardAt(views[i], at.x, at.y)
    max = Math.max(max, Math.hypot(a.x - b.x, a.y - b.y))
  }
  return max
}

// 손가락 구성이 같은 동안: 손가락들의 중심 아래에 있는 판의 점은 걸음마다 그대로여야 하고,
// 배율은 벌어진 정도의 비만큼 바뀌어야 한다. (화면의 기록 R.views에는 그 순간의 실제 손가락 자리가 함께 있다.)
function gestureInvariants(views) {
  let underMax = 0
  let ratioMax = 0
  let pairs = 0
  for (let i = 1; i < views.length; i += 1) {
    const a = views[i - 1]
    const b = views[i]
    if (a.source !== 'gesture' || b.source !== 'gesture' || !a.raw || !b.raw || a.raw.n !== b.raw.n) continue
    const ua = boardAt(a, a.raw.cx, a.raw.cy)
    const ub = boardAt(b, b.raw.cx, b.raw.cy)
    underMax = Math.max(underMax, Math.hypot(ua.x - ub.x, ua.y - ub.y))
    if (a.raw.n >= 2 && a.raw.d > 1 && b.s !== a.s) ratioMax = Math.max(ratioMax, Math.abs(b.s / a.s - b.raw.d / a.raw.d))
    pairs += 1
  }
  return { underMax, ratioMax, pairs }
}

// 시간에 기대는 시나리오는 쿨다운을 넉넉히(1.5초) 잡는다. 컴퓨터가 바쁠 때 "0.4초 안"을 맞추지 못해 흔들리지 않게.
// (기본값 0.4초 그대로의 동작은 'S11b'와 단위 시험이 본다.)
const SLOW_COOLDOWN = 1500

// 조건이 맞을 때까지 화면의 기록을 다시 읽는다 (click처럼 조금 늦게 오는 것을 기다릴 때)
async function waitFor(read, predicate, timeoutMs = 2000) {
  const end = Date.now() + timeoutMs
  let snapshot = await read()
  while (!predicate(snapshot) && Date.now() < end) {
    await sleep(20)
    snapshot = await read()
  }
  return snapshot
}

const penMove = (cdp, x, y, force = 0.5) =>
  cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1, pointerType: 'pen', force })

// node tests/e2e/input.mjs --only=S5   ← 이름에 그 글자가 든 시나리오만 돌린다
const only = process.argv.slice(2).find((arg) => arg.startsWith('--only='))?.slice(7)
const SCENARIO_TIMEOUT_MS = 60000
// 크롬이 대답하지 않아도 이 시험이 끝없이 매달려 있지 않게 한다
const deadline = setTimeout(() => {
  console.error('시험이 5분 안에 끝나지 않아 멈춥니다')
  process.exit(1)
}, 300000)

const browser = await launch()
let harnessReady = false

// 시나리오를 한 번 돌린다. 결과는 바로 적지 않고 모아서 돌려준다(다시 해야 할 수도 있어서).
async function attempt(name, options, fn) {
  const context = await newTabletContext(browser, { viewport: { width: 1000, height: 660 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  const messages = watchConsole(page, name)
  const results = []
  const check = (label, ok, detail = '') => {
    results.push([label, Boolean(ok), detail])
    return Boolean(ok)
  }
  let loads = 0
  page.on('load', () => {
    loads += 1
  })
  let timer = null
  try {
    await page.goto(`${PAGE}?o=${encodeURIComponent(JSON.stringify(options))}`)
    await page.waitForFunction(() => window.ready === true, null, { timeout: 15000 })
    const cdp = await context.newCDPSession(page)
    const read = () => page.evaluate(() => window.snapshot())
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${SCENARIO_TIMEOUT_MS / 1000}초 안에 끝나지 않았습니다`)), SCENARIO_TIMEOUT_MS)
    })
    await Promise.race([fn({ page, cdp, read, check }), timeout])
    check('콘솔 오류 없음', messages.length === 0, messages.join(' | '))
  } catch (err) {
    check('끝까지 실행', false, `${err.stack || err.message}${messages.length ? ` · ${messages.join(' | ')}` : ''}`)
  } finally {
    clearTimeout(timer)
    await context.close()
  }
  return { results, reloaded: loads > 1 }
}

async function scenario(name, options, fn) {
  if (!harnessReady || (only && !name.includes(only))) return
  for (let tryNo = 1; ; tryNo += 1) {
    const { results, reloaded } = await attempt(name, options, fn)
    // 도중에 화면이 새로고침됐다면(누군가 파일을 저장해 개발 서버가 새로고침) 기록이 지워져서 결과를 믿을 수 없다. 다시 한다
    if (reloaded && tryNo < 3 && results.some(([, ok]) => !ok)) {
      console.log(`  (${name}: 도중에 화면이 새로고침되어 다시 합니다)`)
      continue
    }
    for (const [label, ok, detail] of results) checker.check(`${name} — ${label}`, ok, detail)
    return
  }
}

try {
  // 먼저 시험 화면이 열리는지 본다. 안 열리면(개발 서버가 꺼져 있거나, 불러오는 파일이 깨져 있거나) 시나리오마다 기다리지 않고 바로 끝낸다
  const first = await attempt('시험 화면', {}, async ({ read, check }) => {
    const r = await read()
    check('열림', r.state.busy === false && r.stats.penSamples === 0)
  })
  harnessReady = first.results.every(([, ok]) => ok)
  for (const [label, ok, detail] of first.results) checker.check(`시험 화면 — ${label}`, ok, detail)
  if (!harnessReady) console.error(`시험 화면(${PAGE})이 열리지 않아 시나리오를 돌리지 않았습니다. 개발 서버가 켜져 있는지 확인하세요.`)

  // ── 손가락 확대·이동 ─────────────────────────────────────────────────────

  await scenario('S1 두 손가락 벌리기', {}, async ({ cdp, read, check }) => {
    await pinch(cdp, at(500, 300), 100, 400, { steps: 75, stepMs: 0 }) // 한 걸음에 사이 거리 4px
    const r = await read()
    // 중심까지 평균 거리가 12px 바뀌면(사이 거리 124) 확대 시작 → 마지막 배율 400 / 124
    check('배율 ≈ 400 / 124', Math.abs(r.view.s - 400 / 124) <= 0.12, `s = ${fixed(r.view.s, 4)} (400/124 = ${fixed(400 / 124, 4)})`)
    const q = boardAt(r.view, 500, 300)
    check('중심 아래의 판 위치가 그대로', Math.hypot(q.x - 500, q.y - 300) <= 0.5, `(${fixed(q.x)}, ${fixed(q.y)})`)
    const inv = gestureInvariants(r.views)
    check('걸음마다 중심 아래의 점이 그대로', inv.pairs > 100 && inv.underMax < 1e-6, `${inv.pairs}걸음, 최대 어긋남 ${inv.underMax.toExponential(2)}px`)
    check('걸음마다 배율 = 벌어진 비', inv.ratioMax < 1e-9, `최대 차이 ${inv.ratioMax.toExponential(2)}`)
    check('손가락은 선을 긋지 않는다', r.strokes.length === 0 && r.dragModeCalls.length === 0)
    check('gestureStart 1번, gestureEnd 1번', r.gestureStarts === 1 && r.gestureEnds === 1, `${r.gestureStarts} / ${r.gestureEnds}`)
    check('setView의 source는 모두 gesture', r.views.every((v) => v.source === 'gesture'))
    check('손가락 이동은 isBusy가 아니다', r.state.busy === false)
  })

  await scenario('S2 벌리다가 한 손가락을 떼고 이동, 다시 대기', {}, async ({ cdp, read, check }) => {
    const a = (x, y) => pt(x, y, 1)
    const b = (x, y) => pt(x, y, 2)
    await touch(cdp, 'touchStart', [a(400, 300)])
    await touch(cdp, 'touchStart', [a(400, 300), b(600, 300)])
    for (let i = 1; i <= 20; i += 1) await touch(cdp, 'touchMove', [a(400 - i * 3, 300), b(600 + i * 3, 300)])
    await touch(cdp, 'touchEnd', [b(660, 300)]) // 2번 손가락을 뗀다 (크롬 158: touchEnd에는 "떼는 손가락"을 적는다)
    for (let i = 1; i <= 20; i += 1) await touch(cdp, 'touchMove', [a(340 + i * 4, 300 + i * 2)])
    await touch(cdp, 'touchStart', [a(420, 340), b(700, 500)]) // 멀리 다시 댄다
    for (let i = 1; i <= 20; i += 1) await touch(cdp, 'touchMove', [a(420 + i * 2, 340), b(700 + i * 2, 500)])
    const r = await read()
    check('보기 갱신이 이어졌다', r.views.length > 30, `${r.views.length}번`)
    check('손가락 수가 바뀔 때 튀지 않는다', maxStep(r.views) <= 6, `가장 큰 한 걸음 ${fixed(maxStep(r.views), 2)}px`)
    const inv = gestureInvariants(r.views)
    check('걸음마다 중심 아래의 점이 그대로', inv.underMax < 1e-6, `${inv.pairs}걸음, 최대 어긋남 ${inv.underMax.toExponential(2)}px`)
    check('같은 제스처로 이어진다', r.gestureStarts === 1 && r.gestureEnds === 0)
    await touch(cdp, 'touchEnd', [])
    check('모두 떼면 gestureEnd', (await read()).gestureEnds === 1)
  })

  await scenario('S3 세 번째 손가락이 닿았다 떨어짐', {}, async ({ cdp, read, check }) => {
    const two = (i) => [pt(400 - i * 2, 300, 1), pt(600 + i * 2, 300, 2)]
    await touch(cdp, 'touchStart', [two(0)[0]])
    await touch(cdp, 'touchStart', two(0))
    for (let i = 1; i <= 15; i += 1) await touch(cdp, 'touchMove', two(i))
    await touch(cdp, 'touchStart', [...two(15), pt(500, 550, 3)])
    for (let i = 16; i <= 30; i += 1) await touch(cdp, 'touchMove', [...two(i), pt(500, 550 + (i - 15), 3)])
    await touch(cdp, 'touchEnd', [pt(500, 565, 3)]) // 3번 손가락을 뗀다
    for (let i = 31; i <= 45; i += 1) await touch(cdp, 'touchMove', two(i))
    const r = await read()
    check('튀지 않는다', r.views.length > 30 && maxStep(r.views) <= 6, `${r.views.length}번, 가장 큰 한 걸음 ${fixed(maxStep(r.views), 2)}px`)
    const inv = gestureInvariants(r.views)
    check('걸음마다 중심 아래의 점이 그대로', inv.underMax < 1e-6, `최대 어긋남 ${inv.underMax.toExponential(2)}px`)
    await touch(cdp, 'touchEnd', [])
  })

  await scenario('S9 이동 중 손가락 취소', {}, async ({ cdp, read, check }) => {
    await touch(cdp, 'touchStart', [pt(500, 300, 1)])
    for (let i = 1; i <= 10; i += 1) await touch(cdp, 'touchMove', [pt(500 + i * 5, 300, 1)])
    await touch(cdp, 'touchCancel', [])
    let r = await read()
    const tx = r.view.tx
    check('취소돼도 그때까지의 이동은 유지', tx > 20, `tx = ${fixed(tx, 1)}`)
    check('남은 손가락 기록 없음, gestureEnd 1번', r.stats.fingers.down === 0 && r.gestureEnds === 1)
    check('취소가 숫자판에 잡힌다', r.stats.pointerTypes.touch.cancel === 1)
    await fingerDrag(cdp, at(500, 300), at(500, 350), { steps: 10, stepMs: 0, id: 2 })
    r = await read()
    check('다음 제스처가 정상', Math.abs(r.view.tx - tx) < 0.01 && r.view.ty > 20, `tx ${fixed(r.view.tx, 1)}, ty ${fixed(r.view.ty, 1)}`)
  })

  await scenario('S12 palmSizePx: 넓은 접촉', { palmSizePx: 40 }, async ({ cdp, read, check }) => {
    await touch(cdp, 'touchStart', [{ ...pt(500, 300), radius: 30 }]) // 폭 60px
    for (let i = 1; i <= 10; i += 1) await touch(cdp, 'touchMove', [{ ...pt(500 + i * 5, 300), radius: 30 }])
    await touch(cdp, 'touchEnd', [])
    const r = await read()
    check('넓은 접촉은 화면을 움직이지 않는다', r.views.length === 0 && r.stats.ignoredTouches.palmSize === 1, `접촉 크기 ${r.stats.touchSize.max}px`)
  })

  // ── 펜 ──────────────────────────────────────────────────────────────────

  await scenario('S4 펜 획: 빠른 움직임 60번', { penCooldownMs: SLOW_COOLDOWN }, async ({ cdp, read, check }) => {
    await penHover(cdp, 200, 200 + TOP)
    await penStroke(cdp, [{ x: 200, y: 200 + TOP, p: 0.4 }], { keepDown: true })
    const sends = [] // 기다리지 않고 한꺼번에 보낸다: 화면 갱신 한 번에 여러 점이 묶여 온다
    for (let i = 1; i <= 60; i += 1) sends.push(penMove(cdp, 200 + i * 3, 200 + TOP + i, 0.4 + i / 200))
    await Promise.all(sends)
    let r = await read()
    check('쓰는 동안 isBusy·isPenDown', r.state.busy === true && r.state.penDown === true)
    await penUp(cdp, { x: 380, y: 260 + TOP })
    r = await read()
    const stroke = r.strokes[0]
    check('선 하나, 점 61개 (하나도 잃지 않는다)', r.strokes.length === 1 && stroke.pts.length === 61, `점 ${stroke?.pts.length}개, pointermove ${stroke?.events}번`)
    check('뗀 자리가 마지막 점과 같으면 strokeEnd(null)', stroke.ended === true && stroke.endPoint === null)
    check('뗀 뒤에 오는 lostpointercapture는 선을 취소하지 않는다', r.cancels.length === 0 && r.order.join() === 'getDragMode,strokeStart,strokeEnd', r.order.join())
    check('pointerType pen, getDragMode 1번', stroke.info.pointerType === 'pen' && r.dragModeCalls.length === 1)
    check('필압이 그대로 온다', Math.abs(stroke.pts[0].p - 0.4) < 0.01 && Math.abs(stroke.pts[60].p - 0.7) < 0.01, `${fixed(stroke.pts[0].p)} … ${fixed(stroke.pts[60].p)}`)
    check('좌표는 캔버스 기준', stroke.pts[0].x === 200 && stroke.pts[0].y === 200 && stroke.pts[60].x === 380 && stroke.pts[60].y === 260, `(${stroke.pts[0].x}, ${stroke.pts[0].y}) … (${stroke.pts[60].x}, ${stroke.pts[60].y})`)
    const ordered = stroke.pts.every((p, i) => i === 0 || (p.x === 200 + i * 3 && p.y === 200 + i))
    check('점의 순서와 자리가 보낸 그대로', ordered)
    check('보기는 그대로, 호버가 먼저 왔다', r.views.length === 0 && r.hovers >= 1 && r.hoverNulls === 1, `hover ${r.hovers}번, null ${r.hoverNulls}번`)
    check('뗀 뒤 isBusy·isPenDown은 false, 쿨다운 동안은 isPenNear', r.state.busy === false && r.state.penDown === false && r.state.penNear === true)
    const s = r.stats
    check('숫자판: 점 61개, 중간 점 지원', s.penSamples === 61 && s.coalescedSupported === true, `이벤트당 평균 ${s.samplesPerEvent.avg} 최대 ${s.samplesPerEvent.max}, 초당 ${s.samplesPerSecond}, 필압 ${s.pressure.min}~${s.pressure.max}`)
    check('숫자판: 최근 이벤트 줄', s.timeline.some((line) => /down pen#\d+$/.test(line)) && s.timeline.some((line) => /up pen#\d+$/.test(line)), s.timeline.slice(-4).join(' | '))
  })

  await scenario('펜 획: 천천히, 다른 자리에서 뗌', {}, async ({ cdp, read, check }) => {
    const points = []
    for (let i = 0; i < 20; i += 1) points.push({ x: 300 + i * 5, y: 300 + TOP, p: 0.5 })
    await penStroke(cdp, points, { stepMs: 2, keepDown: true })
    await penUp(cdp, { x: 400, y: 310 + TOP })
    const r = await read()
    const stroke = r.strokes[0]
    check('점 20개', stroke.pts.length === 20)
    check('뗀 자리를 넘기고 필압은 직전 점의 값', stroke.endPoint && stroke.endPoint.x === 400 && stroke.endPoint.y === 310 && stroke.endPoint.p === stroke.pts[19].p, JSON.stringify(stroke.endPoint))
  })

  await scenario('캔버스에서 시작해 툴바 위에서 뗀 펜', {}, async ({ cdp, read, check }) => {
    // 붙잡기(setPointerCapture) 덕분에 캔버스를 벗어나도 움직임과 뗌이 캔버스로 온다
    await penStroke(cdp, [{ x: BUTTON.x, y: 100 + TOP }, { x: BUTTON.x, y: 40 + TOP }, { x: BUTTON.x, y: BUTTON.y }], { stepMs: 2 })
    const r = await waitFor(read, (snapshot) => snapshot.strokes.length === 1 && snapshot.strokes[0].ended)
    const stroke = r.strokes[0]
    check('선이 끝까지 이어지고 strokeEnd가 온다', stroke.ended === true && stroke.pts.length === 3 && r.cancels.length === 0, `점 ${stroke.pts.length}개`)
    check('캔버스 밖의 점은 음수 좌표', stroke.pts[2].x === BUTTON.x && stroke.pts[2].y === BUTTON.y - TOP, `(${stroke.pts[2].x}, ${stroke.pts[2].y})`)
    await sleep(100)
    check('버튼은 눌리지 않는다', (await read()).clicks.length === 0)
    check('뗀 뒤 isBusy가 풀린다', r.state.busy === false && r.state.penDown === false)
  })

  await scenario('판 밖에서 시작한 선(strokeStart가 false)', {}, async ({ page, cdp, read, check }) => {
    await page.evaluate(() => {
      window.R.accept = false
    })
    await penStroke(cdp, [{ x: 300, y: 300 + TOP }, { x: 320, y: 300 + TOP }, { x: 340, y: 300 + TOP }], { keepDown: true })
    let r = await read()
    check('선은 없고, 뗄 때까지 isBusy', r.strokes.length === 0 && r.state.busy === true && r.order.join() === 'getDragMode,strokeStart', r.order.join())
    await penUp(cdp, { x: 340, y: 300 + TOP })
    r = await read()
    check('떼면 isBusy가 풀린다', r.state.busy === false && r.order.length === 2)
  })

  await scenario('화면 이동 도구: 펜으로 끌어서 이동', {}, async ({ page, cdp, read, check }) => {
    await page.evaluate(() => {
      window.R.dragMode = 'pan'
    })
    const points = []
    for (let i = 0; i <= 20; i += 1) points.push({ x: 300 + i * 5, y: 300 + TOP + i * 2 })
    await penStroke(cdp, points, { stepMs: 0, keepDown: true })
    let r = await read()
    check('끄는 동안 isBusy, 선은 없다', r.state.busy === true && r.strokes.length === 0 && r.gestureStarts === 1 && r.gestureEnds === 0)
    await penUp(cdp, points[20])
    r = await read()
    // 슬롭(6px)을 넘은 자리(둘째 점: 5.4px는 못 넘고 셋째 점에서 넘는다)부터 따라간다
    check('펜을 따라 이동', Math.abs(r.view.tx - 90) < 0.01 && Math.abs(r.view.ty - 36) < 0.01 && r.view.s === 1, `tx ${fixed(r.view.tx, 2)}, ty ${fixed(r.view.ty, 2)}`)
    check('gestureEnd 1번', r.gestureEnds === 1 && r.state.busy === false)
  })

  // ── 손바닥 규칙 (PC 크롬의 순서: 손가락이 닿은 채로 펜이 온다) ─────────────

  await scenario('S5 얼마 안 된 손가락 이동 중에 펜이 닿음', { revertYoungGestureMs: 5000 }, async ({ cdp, read, check }) => {
    await touch(cdp, 'touchStart', [pt(700, 400)])
    for (let i = 1; i <= 10; i += 1) await touch(cdp, 'touchMove', [pt(700 + i * 5, 400 + i * 3)])
    let r = await read()
    check('손바닥이 먼저 화면을 밀었다', Math.abs(r.view.tx) > 20, `tx ${fixed(r.view.tx, 1)}`)
    await penStroke(cdp, [{ x: 300, y: 300 + TOP }, { x: 320, y: 310 + TOP }], { keepDown: true })
    await touch(cdp, 'touchMove', [pt(800, 500)]) // 손바닥이 계속 미끄러진다
    r = await read()
    check('보기를 되돌렸다', r.view.s === 1 && r.view.tx === 0 && r.view.ty === 0, JSON.stringify(r.view))
    const tail = r.order.slice(-4).join()
    check('순서: 되돌림 → gestureEnd → strokeStart', tail === 'setView:revert,gestureEnd,getDragMode,strokeStart', tail)
    check('펜은 쓴다', r.strokes.length === 1 && r.strokes[0].pts.length === 2 && r.stats.reverts.penLanded === 1)
    await penUp(cdp, { x: 320, y: 310 + TOP })
    await sleep(450) // 펜이 멀어진 뒤에도
    await touch(cdp, 'touchMove', [pt(850, 550)])
    r = await read()
    check('그 손가락은 뗄 때까지 무시', r.view.tx === 0 && r.view.ty === 0 && r.gestureEnds === 1)
    await touch(cdp, 'touchEnd', [])
  })

  await scenario('S6 오래 한 손가락 이동 중에 펜이 닿음', { revertYoungGestureMs: 150 }, async ({ cdp, read, check }) => {
    await touch(cdp, 'touchStart', [pt(700, 400)])
    for (let i = 1; i <= 10; i += 1) await touch(cdp, 'touchMove', [pt(700 + i * 5, 400)])
    await sleep(250)
    const before = (await read()).view
    await penStroke(cdp, [{ x: 300, y: 300 + TOP }], { keepDown: true })
    await touch(cdp, 'touchMove', [pt(900, 400)])
    const r = await read()
    check('이동은 멈추고 보기는 그대로', r.view.tx === before.tx && before.tx > 20 && before.tx < 60, `tx ${fixed(r.view.tx, 1)}`)
    check('되돌리지 않았다', r.stats.reverts.penLanded === 0 && r.gestureEnds === 1 && r.order.includes('setView:revert') === false)
    await penUp(cdp, { x: 300, y: 300 + TOP })
    await touch(cdp, 'touchEnd', [])
  })

  await scenario('S7·S8 펜이 닿아 있을 때 / 쿨다운 안 / 그 뒤의 손가락', { penCooldownMs: SLOW_COOLDOWN }, async ({ cdp, read, check }) => {
    await penStroke(cdp, [{ x: 300, y: 300 + TOP }], { keepDown: true })
    await fingerDrag(cdp, at(700, 400), at(750, 400), { steps: 10, stepMs: 0, id: 1 })
    await penUp(cdp, { x: 300, y: 300 + TOP })
    await sleep(100) // 쿨다운 안
    await fingerDrag(cdp, at(700, 400), at(750, 400), { steps: 10, stepMs: 0, id: 2 })
    let r = await read()
    check('둘 다 무시', r.views.length === 0, JSON.stringify(r.stats.ignoredTouches))
    check('무시한 까닭이 숫자판에', r.stats.ignoredTouches.penDown === 1 && r.stats.ignoredTouches.cooldown === 1)
    await sleep(SLOW_COOLDOWN + 200)
    await fingerDrag(cdp, at(700, 400), at(750, 400), { steps: 10, stepMs: 0, id: 3 })
    r = await read()
    check('쿨다운 뒤에는 이동', r.view.tx > 20, `tx ${fixed(r.view.tx, 1)}`)
  })

  await scenario('S11 펜이 떠 있기만 해도 손가락을 무시', { penCooldownMs: SLOW_COOLDOWN }, async ({ cdp, read, check }) => {
    await penHover(cdp, 300, 300 + TOP)
    await penHover(cdp, 302, 301 + TOP)
    let r = await read()
    check('호버 자리는 캔버스 기준', r.hovers === 2 && r.hover && r.hover.x === 302 && r.hover.y === 301, JSON.stringify(r.hover))
    await fingerDrag(cdp, at(700, 450), at(750, 450), { steps: 10, stepMs: 0 })
    r = await read()
    check('무시', r.views.length === 0 && r.stats.ignoredTouches.cooldown === 1, JSON.stringify(r.stats.ignoredTouches))
    r = await waitFor(read, (snapshot) => snapshot.hoverNulls === 1, SLOW_COOLDOWN + 2000)
    check('쿨다운 뒤 hover(null)', r.hoverNulls === 1 && r.hover === null && r.state.penNear === false)
  })

  await scenario('S11b 호버 타이머 (기본값 0.4초 그대로)', {}, async ({ cdp, read, check }) => {
    await penHover(cdp, 300, 300 + TOP)
    await sleep(150)
    await penHover(cdp, 310, 300 + TOP)
    const r = await waitFor(read, (snapshot) => snapshot.hoverNulls === 1, 3000)
    const gap = r.hoverNullAt - r.lastHoverAt
    check('마지막 펜 이벤트 뒤 0.4초에 hover(null) 한 번', r.hoverNulls === 1 && gap >= 399 && gap < 1500, `마지막 호버부터 ${fixed(gap, 1)}ms`)
    check('그 뒤에는 펜이 가까이 있지 않다', r.state.penNear === false)
    await fingerDrag(cdp, at(700, 450), at(750, 450), { steps: 10, stepMs: 0 })
    check('손가락이 이동한다', (await read()).view.tx > 20)
  })

  await scenario('S10 손가락으로 쓰기', { fingerDraws: 'always' }, async ({ cdp, read, check }) => {
    await touch(cdp, 'touchStart', [pt(300, 300, 1)])
    for (let i = 1; i <= 5; i += 1) await touch(cdp, 'touchMove', [pt(300 + i * 4, 300, 1)])
    let r = await read()
    check('한 손가락은 쓴다', r.strokes.length === 1 && r.strokes[0].pts.length === 6 && r.strokes[0].info.pointerType === 'touch' && r.state.busy === true, `점 ${r.strokes[0]?.pts.length}개`)
    await touch(cdp, 'touchStart', [pt(320, 300, 1), pt(600, 300, 2)])
    for (let i = 1; i <= 20; i += 1) await touch(cdp, 'touchMove', [pt(320 + i * 4, 300 + i * 4, 1), pt(600 + i * 4, 300 + i * 4, 2)])
    await touch(cdp, 'touchEnd', [])
    r = await read()
    check("두 번째 손가락 → strokeCancel('second-finger')", r.cancels.join() === 'second-finger' && r.strokes[0].cancelInfo.px === 20, JSON.stringify(r.strokes[0].cancelInfo))
    check('두 손가락이 이동, 배율은 그대로', r.view.tx > 40 && r.view.ty > 40 && Math.abs(r.view.s - 1) < 1e-9, `tx ${fixed(r.view.tx, 1)}, ty ${fixed(r.view.ty, 1)}, s ${r.view.s}`)
    check('튀지 않는다', maxStep(r.views) <= 6, `가장 큰 한 걸음 ${fixed(maxStep(r.views), 2)}px`)
  })

  // ── 버튼 위의 손바닥 (규칙 7) ────────────────────────────────────────────

  await scenario('규칙 7 버튼 위의 손가락', { penCooldownMs: SLOW_COOLDOWN }, async ({ cdp, read, check }) => {
    // 톡 누르고, click이 버튼에 닿거나 막힐 때까지 기다린다
    const settled = (clicks, blocked) => (snapshot) => snapshot.clicks.length === clicks && snapshot.stats.blockedClicks === blocked
    const tap = async (id) => {
      await touch(cdp, 'touchStart', [{ id, ...BUTTON }])
      await touch(cdp, 'touchEnd', [])
    }
    await tap(1)
    let r = await waitFor(read, settled(1, 0))
    check('평소의 손가락 click은 간다', r.clicks.length === 1 && r.clicks[0].pointerType === 'touch', JSON.stringify(r.clicks))
    check('크롬의 click은 어느 포인터에서 왔는지 알려 준다', r.clicks[0].pointerId === r.buttonDowns[0].pointerId, `click ${r.clicks[0]?.pointerId}, pointerdown ${r.buttonDowns[0]?.pointerId}`)

    await penHover(cdp, 400, 300 + TOP) // 펜이 캔버스 위에 떠 있다
    await tap(2)
    r = await waitFor(read, settled(1, 1))
    check('펜이 떠 있을 때의 손가락 click은 막는다', r.clicks.length === 1 && r.stats.blockedClicks === 1, `click ${r.clicks.length}번, 막음 ${r.stats.blockedClicks}번`)

    await sleep(SLOW_COOLDOWN + 200) // 쿨다운이 지났다
    await tap(3)
    r = await waitFor(read, settled(2, 1))
    check('쿨다운 뒤의 손가락 click은 간다', r.clicks.length === 2 && r.stats.blockedClicks === 1, `click ${r.clicks.length}번, 막음 ${r.stats.blockedClicks}번`)

    await touch(cdp, 'touchStart', [{ id: 4, ...BUTTON }]) // 펜이 없을 때 닿았는데
    await penHover(cdp, 410, 300 + TOP) // 닿아 있는 동안 펜이 다가왔다
    await touch(cdp, 'touchEnd', [])
    r = await waitFor(read, settled(2, 2))
    check('닿아 있는 동안 펜 이벤트가 온 손가락의 click도 막는다', r.clicks.length === 2 && r.stats.blockedClicks === 2, `click ${r.clicks.length}번, 막음 ${r.stats.blockedClicks}번`)

    await penStroke(cdp, [BUTTON]) // 펜으로 버튼을 누른다
    r = await waitFor(read, settled(3, 2))
    check('펜의 click은 막지 않는다', r.clicks.length === 3 && r.clicks[2]?.pointerType === 'pen' && r.stats.blockedClicks === 2, JSON.stringify(r.clicks[2]))
    check('버튼을 눌러도 캔버스에는 선이 없다', r.strokes.length === 0 && r.views.length === 0)
    check('숫자판에 막은 기록', r.stats.timeline.some((line) => line.includes('block click touch#')))
  })

  // ── 휠, 마우스 ──────────────────────────────────────────────────────────

  await scenario('휠', {}, async ({ page, cdp, read, check }) => {
    await wheel(cdp, 500, 300 + TOP, 100)
    let r = await read()
    check('휠: 위아래 이동', r.view.tx === 0 && r.view.ty === -100 && r.views[0].source === 'wheel', JSON.stringify(r.view))
    await wheel(cdp, 500, 300 + TOP, 100, { modifiers: 8 })
    r = await read()
    const raw = r.wheels[1]
    check('Shift+휠: 좌우 이동', r.view.tx === -100 && r.view.ty === -100, `보기 ${JSON.stringify(r.view)} · 브라우저가 준 값 deltaX ${raw.deltaX}, deltaY ${raw.deltaY}`)

    const before = boardAt(r.view, 620, 410)
    await wheel(cdp, 620, 410 + TOP, -100, { modifiers: 2 })
    r = await read()
    const after = boardAt(r.view, 620, 410)
    check('Ctrl+휠: 1.002^100배', Math.abs(r.view.s - 1.002 ** 100) < 1e-9, `s = ${fixed(r.view.s, 6)}`)
    check('Ctrl+휠: 포인터 아래의 판 위치가 그대로', Math.hypot(after.x - before.x, after.y - before.y) < 1e-6, `어긋남 ${Math.hypot(after.x - before.x, after.y - before.y).toExponential(2)}`)
    check('브라우저 자체의 확대는 일어나지 않았다', r.page.scale === 1 && r.page.dpr === 1 && r.page.innerWidth === 1000 && r.wheels.every((w) => w.prevented), JSON.stringify(r.page))
    check('휠은 gestureStart·gestureEnd를 부르지 않는다', r.gestureStarts === 0 && r.gestureEnds === 0)

    const count = r.views.length
    await penStroke(cdp, [{ x: 300, y: 300 + TOP }], { keepDown: true })
    await wheel(cdp, 500, 300 + TOP, 100)
    await wheel(cdp, 500, 300 + TOP, -100, { modifiers: 2 })
    r = await read()
    check('펜이 닿아 있는 동안에는 휠이 듣지 않는다', r.views.length === count && r.wheels.slice(-2).every((w) => w.prevented))
    await penUp(cdp, { x: 300, y: 300 + TOP })
    await wheel(cdp, 500, 300 + TOP, 100)
    check('떼면 다시 듣는다', (await read()).views.length === count + 1)

    // 툴바 위에서 굴린 휠은 캔버스의 일이 아니다 (wheelTarget의 기본은 캔버스)
    await wheel(cdp, 500, 30, 100)
    check('캔버스 밖의 휠은 건드리지 않는다', (await read()).views.length === count + 1)
    await page.evaluate(() => window.input.destroy())
  })

  await scenario('마우스', {}, async ({ cdp, read, check }) => {
    await mouseDrag(cdp, [{ x: 300, y: 300 + TOP }, { x: 320, y: 310 + TOP }, { x: 340, y: 320 + TOP }], { stepMs: 0 })
    let r = await read()
    check('왼쪽 버튼은 쓴다', r.strokes.length === 1 && r.strokes[0].info.pointerType === 'mouse' && r.strokes[0].pts.length === 3 && r.strokes[0].ended, `점 ${r.strokes[0]?.pts.length}개`)
    check('마우스의 움직임은 hover가 아니다', r.hovers === 0)

    const path = []
    for (let i = 0; i <= 10; i += 1) path.push({ x: 300 + i * 10, y: 300 + TOP + i * 5 })
    await mouseDrag(cdp, path, { button: 'middle', stepMs: 0 })
    r = await read()
    // 슬롭을 넘은 첫 자리(10, 5)부터 따라간다: 90, 45
    check('가운데 버튼은 끌어서 이동', r.view.tx === 90 && r.view.ty === 45 && r.view.s === 1, JSON.stringify(r.view))
    check('gestureStart·gestureEnd 한 번씩, 선은 늘지 않는다', r.gestureStarts === 1 && r.gestureEnds === 1 && r.strokes.length === 1 && r.dragModeCalls.length === 1)

    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 400, y: 300 + TOP, button: 'right', buttons: 2, clickCount: 1 })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 400, y: 300 + TOP, button: 'right', buttons: 0, clickCount: 1 })
    r = await waitFor(read, (snapshot) => snapshot.contextMenus.length >= 1)
    check('오른쪽 버튼은 아무것도 시작하지 않는다', r.strokes.length === 1 && r.state.busy === false && r.order.filter((name) => name === 'strokeStart').length === 1)
    check('캔버스의 contextmenu를 막는다', r.contextMenus.length >= 1 && r.contextMenus.every((m) => m.prevented), JSON.stringify(r.contextMenus))
  })

  await scenario('destroy', {}, async ({ page, cdp, read, check }) => {
    await penStroke(cdp, [{ x: 300, y: 300 + TOP }, { x: 310, y: 300 + TOP }], { keepDown: true })
    await page.evaluate(() => window.input.destroy())
    let r = await read()
    check("쓰던 선은 'lost'로 끝난다", r.cancels.join() === 'lost' && r.strokes[0].cancelInfo.px === 10 && r.state.busy === false, JSON.stringify(r.strokes[0].cancelInfo))
    await penUp(cdp, { x: 310, y: 300 + TOP })
    const calls = r.order.length
    await penStroke(cdp, [{ x: 400, y: 300 + TOP }, { x: 420, y: 300 + TOP }])
    await fingerDrag(cdp, at(700, 400), at(760, 400), { steps: 6, stepMs: 0 })
    await wheel(cdp, 500, 300 + TOP, 100)
    r = await read()
    check('destroy 뒤에는 아무 콜백도 오지 않는다', r.order.length === calls && r.views.length === 0 && r.strokes.length === 1)
  })
} finally {
  await browser.close()
  clearTimeout(deadline)
}

checker.report('입력 모듈 (실제 크롬)')
