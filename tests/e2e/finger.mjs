// 손가락으로 쓰기 시험 (펜이 없는 휴대폰, 2026-12-05 사용자 결정): 진짜 크롬에 휴대폰 크기 창과 태블릿 크기 창을 띄워
// 판서 연습(/board)에서 손가락 끌기·두 손가락 확대가 선을 남기는지 본다. 설정(⚙)의 "손가락으로 쓰기"(자동·켜기·끄기)도 본다.
// 실행: node tests/e2e/finger.mjs   (개발 서버가 http://localhost:5180 에 떠 있어야 한다. 에뮬레이터는 필요 없다)
import { BASE_URL, createChecker, fingerDrag, launch, newTabletContext, penHover, pinch, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'ko-KR' }

async function openBoard(context, label) {
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools'] })
  await page.goto(`${BASE_URL}/board?debug=1`)
  await page.waitForSelector('[data-rail="pen"]')
  await page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0 && window.__board.engine.getState().page.status === 'ready')
  await page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' })
  return { page, cdp, errors }
}

/** 엔진이 알린 새 상태를 화면(React)이 그릴 때까지 두 프레임 기다린다 */
const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
/** 선 수, 보기, 입력 장치의 손가락 값 */
const look = (page) =>
  page.evaluate(() => {
    const d = window.__board.engine.getDebugStats()
    return { strokes: d.scene.strokes, s: d.view.s, finger: d.input.fingerDraws, setting: window.__board.engine.getState().settings.fingerDraws }
  })
/** 판 좌표(bu) → 화면 좌표 */
async function at(page, x, y) {
  return page.evaluate(([bx, by]) => {
    const v = window.__board.engine.getDebugStats().view
    const r = document.querySelector('[data-live-canvas]').getBoundingClientRect()
    return { x: r.left + v.tx + bx * v.s, y: r.top + v.ty + by * v.s }
  }, [x, y])
}
/** 판 가운데를 손가락 하나로 가로질러 끈다 */
async function swipe(env, y = 540) {
  await env.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }) // (손가락과 상관없음) 포인터를 판 밖으로
  await fingerDrag(env.cdp, await at(env.page, 660, y), await at(env.page, 1260, y), { steps: 14 })
  await sleep(150)
}
/** 판 가운데에서 두 손가락을 벌린다 (첫 손가락이 먼저 닿는다) */
async function spread(env) {
  const c = await at(env.page, 960, 700)
  await pinch(env.cdp, c, 40, 200, { steps: 16 })
  await sleep(150)
}
async function inViewport(page, sel) {
  const b = await page.locator(sel).first().boundingBox()
  const vp = page.viewportSize()
  return Boolean(b) && b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width + 0.5 && b.y + b.height <= vp.height + 0.5
}
async function openSettings(page) {
  if (!(await page.locator('[data-finger-draws]').count())) await page.click('[aria-label="설정"]')
  await page.waitForSelector('[data-finger-draws="auto"]')
}

async function main() {
  const browser = await launch()
  try {
    // ── 휴대폰 (390×844, 터치, 펜 없음): 자동 = 펜을 볼 때까지 손가락으로 쓴다 ──
    const phoneContext = await browser.newContext(PHONE)
    const phone = await openBoard(phoneContext, '휴대폰')
    let s = await look(phone.page)
    check('휴대폰: 설정은 자동, 입력 장치는 untilPen', s.setting === 'auto' && s.finger === 'untilPen', JSON.stringify(s))
    await swipe(phone)
    s = await look(phone.page)
    check('휴대폰: 손가락 하나로 끌면 선이 하나 생긴다', s.strokes === 1, `선 ${s.strokes}개`)
    const s0 = s.s
    await spread(phone)
    s = await look(phone.page)
    check('휴대폰: 두 손가락으로 벌리면 확대만 하고 선(점)은 남지 않는다', s.strokes === 1 && s.s > s0 * 1.5, `선 ${s.strokes}개, 배율 ${s0.toFixed(3)} → ${s.s.toFixed(3)}`)
    check('휴대폰: 설정(⚙) 단추가 화면 안에 보인다', await inViewport(phone.page, '[aria-label="설정"]'))
    check('휴대폰: 자료는 위의 탭 줄에 있고 판이 화면 폭을 다 쓴다', (await inViewport(phone.page, '[data-material-drawer-button]')) &&
      (await phone.page.evaluate(() => Math.abs(document.querySelector('[data-live-canvas]').getBoundingClientRect().width - window.innerWidth) < 2)))
    await openSettings(phone.page)
    check('휴대폰: 설정에 "손가락으로 쓰기" 줄(자동이 골라짐)이 화면 안에', (await phone.page.getAttribute('[data-finger-draws="auto"]', 'aria-checked')) === 'true' &&
      (await inViewport(phone.page, '[data-finger-draws="off"]')), await phone.page.locator('[data-finger-draws]').allTextContents().then((t) => t.join('/')))
    // 열린 창(설정)은 판을 손가락으로 눌러도 닫힌다 — 손가락으로 쓰는 기기에서는 손가락이 펜과 같다 (2026-12-05 사용자 요청)
    const tapAt = await at(phone.page, 960, 700)
    await phone.page.touchscreen.tap(tapAt.x, tapAt.y)
    await frames(phone.page)
    s = await look(phone.page)
    check('휴대폰: 열린 설정 창은 판을 손가락으로 누르면 닫히고, 그 자리에 점이 찍히지 않는다', (await phone.page.locator('[data-finger-draws]').count()) === 0 && s.strokes === 1, `선 ${s.strokes}개`)
    if (await phone.page.locator('[data-finger-draws]').count()) await phone.page.click('[aria-label="설정"]')
    await phone.page.evaluate(() => window.__board.engine.fit())
    // 펜을 한 번이라도 보면(자동 = untilPen) 그 뒤로 손가락은 이동만 한다
    const mid = await at(phone.page, 960, 300)
    await penHover(phone.cdp, mid.x, mid.y)
    await sleep(600) // 펜이 떠난 뒤 0.4초가 지나야 손가락을 받는다
    await swipe(phone, 300)
    s = await look(phone.page)
    check('휴대폰: 펜을 본 뒤에는 손가락으로 써지지 않는다 (untilPen)', s.strokes === 1, `선 ${s.strokes}개`)
    check('휴대폰: 콘솔 오류 없음', phone.errors.length === 0, phone.errors.slice(0, 3).join(' | '))
    await phoneContext.close()

    // ── 태블릿 (1280×800): 자동 = 지금처럼 손가락은 이동만. 설정에서 켜면 손가락으로 쓴다 ──
    const tabletContext = await newTabletContext(browser)
    const tablet = await openBoard(tabletContext, '태블릿')
    s = await look(tablet.page)
    check('태블릿: 자동이면 입력 장치는 off', s.setting === 'auto' && s.finger === 'off', JSON.stringify(s))
    await swipe(tablet)
    s = await look(tablet.page)
    check('태블릿: 손가락으로 끌어도 선이 생기지 않는다 (지금과 같다)', s.strokes === 0, `선 ${s.strokes}개`)
    // 펜 도구로 손가락을 끌었는데 안 써졌다 → 설정을 알려 주는 안내 한 번 (2026-12-07 사용자 요청). 두 번째에는 다시 띄우지 않는다
    const hint = await tablet.page.waitForSelector('[data-toast]:has-text("손가락으로 쓰기")', { timeout: 3000 }).then(() => true, () => false)
    await tablet.page.waitForFunction(() => !document.querySelector('[data-toast]'), null, { timeout: 9000 }).catch(() => {})
    await swipe(tablet)
    const again = await tablet.page.waitForSelector('[data-toast]:has-text("손가락으로 쓰기")', { timeout: 1500 }).then(() => true, () => false)
    check('태블릿(자동): 펜 도구로 손가락을 끌면 "손가락으로 쓰기 → 켜기" 안내가 한 번만 뜬다', hint && !again)
    await tablet.page.evaluate(() => window.__board.engine.fit())
    await openSettings(tablet.page)
    await tablet.page.click('[data-finger-draws="on"]')
    await frames(tablet.page)
    s = await look(tablet.page)
    check('태블릿: 설정에서 "켜기" → 입력 장치 always, 골라짐 표시', s.setting === 'on' && s.finger === 'always' && (await tablet.page.getAttribute('[data-finger-draws="on"]', 'aria-checked')) === 'true', JSON.stringify(s))
    await tablet.page.click('[aria-label="설정"]')
    await swipe(tablet)
    s = await look(tablet.page)
    check('태블릿: 켜면 손가락 하나로 끌어 선이 생긴다', s.strokes === 1, `선 ${s.strokes}개`)
    const t0 = s.s
    await spread(tablet)
    s = await look(tablet.page)
    check('태블릿: 켜져 있어도 두 손가락 확대는 선을 남기지 않는다', s.strokes === 1 && s.s > t0 * 1.5, `선 ${s.strokes}개, 배율 ${t0.toFixed(3)} → ${s.s.toFixed(3)}`)
    await tablet.page.reload()
    await tablet.page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
    s = await look(tablet.page)
    check('태블릿: 다시 열어도 "켜기"를 기억한다 (기기마다)', s.setting === 'on' && s.finger === 'always', JSON.stringify(s))
    await openSettings(tablet.page)
    await tablet.page.click('[data-finger-draws="auto"]') // 다음 시험을 위해 되돌린다
    check('태블릿: 콘솔 오류 없음', tablet.errors.length === 0, tablet.errors.slice(0, 3).join(' | '))
    await tabletContext.close()
  } finally {
    await browser.close()
  }
  report('손가락으로 쓰기')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
