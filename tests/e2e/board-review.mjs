// 판서 화면: 검토에서 찾아 고친 것들이 다시 생기지 않게 지키는 시험 (실제 크롬).
// 실행: node tests/e2e/board-review.mjs   (개발 서버가 떠 있어야 한다)
// 대부분 "태블릿에서만 생기던 일"이다: 손가락·펜은 판 위에서 click을 만들지 않고, 뒤로 가기는 손짓으로 쉽게 눌린다.
import {
  BASE_URL, createChecker, launch, makeTestPdf, mouseDrag, newTabletContext, penHover, penStroke, sleep, touch, watchConsole, wheel,
} from './lib.mjs'

const { check, report } = createChecker()
const rail = (id) => `[data-rail="${id}"]`
const WHITE = { width: 960, height: 540, color: [1, 1, 1] }

async function open(browser, { url = '/board?debug=1', viewport = null, viaHome = false } = {}) {
  const context = await newTabletContext(browser, viewport ? { viewport } : {})
  const page = await context.newPage()
  const errors = watchConsole(page, 'review')
  const cdp = await context.newCDPSession(page)
  if (viaHome) {
    await page.goto(`${BASE_URL}/`)
    await page.click('a[href="/board"]')
  } else {
    await page.goto(`${BASE_URL}${url}`)
  }
  await page.waitForSelector(rail('pen'))
  await sleep(500)
  return { context, page, cdp, errors }
}
const count = (page, selector) => page.locator(selector).count()
const path = (page) => new URL(page.url()).pathname
const state = (page) => page.evaluate(() => window.__board.engine.getState())
const active = (page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName)
const center = (page, selector) =>
  page.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }, selector)
async function tap(cdp, pt) {
  await touch(cdp, 'touchStart', [{ id: 1, x: pt.x, y: pt.y }])
  await sleep(40)
  await touch(cdp, 'touchEnd', [])
  await sleep(250)
}
async function addPdf(page, pages) {
  await page.click('button:has-text("자료 추가")')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('button:has-text("PDF 파일 열기")')])
  await chooser.setFiles({ name: 'review.pdf', mimeType: 'application/pdf', buffer: Buffer.from(makeTestPdf(pages)) })
  await page.waitForSelector('[data-footer-chip] input', { timeout: 20000 })
  await sleep(500)
}

const browser = await launch()
try {
  // ── 1. 열린 창은 펜·마우스가 판에 닿으면 닫힌다 (손가락으로는 닫히지 않는다: 손바닥일 수 있다) ──
  {
    const env = await open(browser)
    const { page, cdp } = env
    await page.click(rail('pen'))
    const opened = await count(page, '[data-popup]')
    await tap(cdp, { x: 500, y: 400 })
    const afterFinger = await count(page, '[data-popup]')
    await penStroke(cdp, [{ x: 450, y: 420 }, { x: 520, y: 440 }, { x: 600, y: 425 }])
    await sleep(250)
    const afterPen = await count(page, '[data-popup]')
    check('펜 설정 창: 손가락이 판에 닿아도 남고, 펜으로 쓰기 시작하면 닫히며 그 선은 그려진다', opened === 1 && afterFinger === 1 && afterPen === 0 && (await state(page)).hasInk, `열림 ${opened}, 손가락 뒤 ${afterFinger}, 펜 뒤 ${afterPen}`)
    await page.click('button[aria-label="설정"]')
    const menu = await count(page, '[data-popup]')
    await mouseDrag(cdp, [{ x: 450, y: 500 }, { x: 520, y: 520 }])
    await sleep(250)
    check('설정 메뉴도 마우스가 판에 닿으면 닫힌다', menu === 1 && (await count(page, '[data-popup]')) === 0)

    // ── 2. 확인 창이 떠 있는 동안에는 그 뒤의 판에 단축키가 먹지 않는다 ──
    await page.click(rail('eraser'))
    await page.click('[data-popup] button:has-text("All")')
    const before = await state(page)
    await page.keyboard.press('Control+KeyZ')
    await page.keyboard.press('KeyW')
    await sleep(200)
    const during = await state(page)
    check('확인 창 뒤로 Ctrl+Z·W가 먹지 않는다', (await count(page, '[data-dialog]')) === 1 && during.canRedo === before.canRedo && during.tool === before.tool, `도구 ${during.tool}, 다시하기 ${during.canRedo}`)
    await page.keyboard.press('Escape')

    // ── 3. 알림이 도구 바로가기 위에 겹쳐도 그 밑의 칸이 눌린다 ──
    // 숫자판의 [복사]로 짧은 알림을 띄운다 (예전에는 "더 보기"의 "준비 중입니다" 알림을 썼다)
    await page.click('[data-debug-panel] button:has-text("복사")')
    await page.waitForSelector('[data-toast]')
    await sleep(100)
    const covered = await page.evaluate(() => {
      const cells = [...document.querySelectorAll('[role="toolbar"][aria-label="도구 바로가기"] button')]
      const hidden = cells.filter((cell) => {
        const r = cell.getBoundingClientRect()
        return !cell.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      })
      return { toast: Boolean(document.querySelector('[data-toast]')), hidden: hidden.map((cell) => cell.getAttribute('aria-label')) }
    })
    check('알림이 떠 있어도 도구 바로가기 칸이 모두 눌린다', covered.toast && covered.hidden.length === 0, JSON.stringify(covered))
    check('1~3 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
    await env.context.close()
  }

  // ── 4. "나갈까요?" 창이 떠 있을 때 뒤로 가기를 또 눌러도 나가지 않는다 ──
  {
    const env = await open(browser, { viaHome: true })
    const { page, cdp } = env
    await mouseDrag(cdp, [{ x: 450, y: 350 }, { x: 520, y: 380 }, { x: 600, y: 360 }])
    await sleep(300)
    await page.goBack({ timeout: 2000 }).catch(() => {})
    await sleep(400)
    const first = { path: path(page), dialog: await count(page, '[data-dialog]') }
    await page.goBack({ timeout: 2000 }).catch(() => {})
    await sleep(500)
    const second = { path: path(page), dialog: await count(page, '[data-dialog]'), board: await count(page, '[data-board-root]') }
    check('뒤로 가기 두 번: 여전히 판서 화면이고 묻는 창이 떠 있다', first.path === '/board' && first.dialog === 1 && second.path === '/board' && second.dialog === 1 && second.board === 1, `${JSON.stringify(first)} → ${JSON.stringify(second)}`)
    await page.click('[data-dialog] button:has-text("취소")')
    await sleep(300)
    const kept = await page.evaluate(() => ({ ink: window.__board ? null : undefined, guard: Boolean(history.state?.boardGuard) }))
    check('취소하면 판서 화면에 남고, 다음 뒤로 가기도 다시 잡힌다', path(page) === '/board' && kept.guard && (await count(page, '[data-dialog]')) === 0, JSON.stringify(kept))
    await page.goBack({ timeout: 2000 }).catch(() => {})
    await sleep(400)
    const again = await count(page, '[data-dialog]')
    await page.click('[data-dialog] button:has-text("나가기")')
    await sleep(900)
    check('다시 뒤로 가기 → 나가기: 홈으로 간다', again === 1 && path(page) === '/' && (await count(page, '[data-board-root]')) === 0, path(page))
    check('4 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
    await env.context.close()
  }

  // ── 5. 판서 화면이 이 탭의 첫 화면일 때(물러날 기록이 없다): 뒤로 가기로 홈에 가고, 다시 들어와 쓴 뒤의 뒤로 가기도 묻는다 ──
  {
    const context = await newTabletContext(browser)
    const page = await context.newPage()
    const errors = watchConsole(page, 'review')
    const cdp = await context.newCDPSession(page)
    // 새 탭의 빈 화면을 판서 화면으로 "바꿔" 열어, 판서 화면 밑에 아무 기록도 없게 한다
    await page.evaluate((url) => window.location.replace(url), `${BASE_URL}/board?debug=1`)
    await page.waitForSelector(rail('pen'))
    await sleep(500)
    const only = await page.evaluate(() => window.history.length)
    await page.goBack({ timeout: 2000 }).catch(() => {}) // 필기 없음: 물러날 곳이 없으니 0.5초 뒤 홈으로 보낸다
    await sleep(1200)
    const home = path(page)
    // 앞으로 가기로 갈 곳(홀로 남은 가드 칸)이 없어야 한다. 있으면 거기서 쓴 뒤의 뒤로 가기가 묻지 않고 나가 버린다
    await page.goForward({ timeout: 1500 }).catch(() => {})
    await sleep(500)
    const forward = path(page)
    await page.goBack({ timeout: 2000 }).catch(() => {}) // 홈에서 뒤로: 판서 화면으로 다시 들어간다
    await page.waitForSelector(rail('pen'))
    await sleep(500)
    await mouseDrag(cdp, [{ x: 450, y: 350 }, { x: 520, y: 380 }, { x: 600, y: 360 }])
    await sleep(300)
    await page.goBack({ timeout: 2000 }).catch(() => {})
    await sleep(500)
    const asked = { path: path(page), dialog: await count(page, '[data-dialog]'), board: await count(page, '[data-board-root]') }
    check('첫 화면으로 연 판서 화면: 뒤로 가기 → 홈(앞으로 갈 곳 없음), 다시 들어와 쓴 뒤 뒤로 가기 → 묻는다', only === 2 && home === '/' && forward === '/' && asked.path === '/board' && asked.dialog === 1 && asked.board === 1, `기록 ${only}칸, ${home} → 앞으로 ${forward} → ${JSON.stringify(asked)}`)
    if (asked.dialog) await page.click('[data-dialog] button:has-text("나가기")')
    await sleep(1200)
    check('그 상태에서 나가기: 물러날 곳이 없어도 홈으로 간다', path(page) === '/' && (await count(page, '[data-board-root]')) === 0, path(page))
    check('5 콘솔 오류 없음', errors.length === 0, errors.slice(0, 3).join(' | '))
    await context.close()
  }

  // ── 6. 쪽 번호 칸: 판을 건드리면 포커스가 풀리고, 펜이 가까이 있을 때의 손바닥 누름으로는 포커스가 가지 않는다 ──
  {
    const env = await open(browser)
    const { page, cdp } = env
    await addPdf(page, [WHITE, WHITE, WHITE])
    const box = await center(page, '[data-footer-chip] input')
    await tap(cdp, box)
    const focused = await active(page)
    await tap(cdp, { x: 500, y: 300 })
    check('쪽 번호 칸을 누르면 포커스가 가고, 손가락으로 판을 건드리면 풀린다', focused === '쪽 번호' && (await active(page)) !== '쪽 번호', `${focused} → ${await active(page)}`)
    await sleep(600)
    await penHover(cdp, 600, 300)
    await sleep(30)
    await tap(cdp, box)
    check('펜이 가까이 있을 때 손바닥이 쪽 번호 칸에 닿아도 포커스가 가지 않는다 (키보드가 뜨지 않는다)', (await active(page)) !== '쪽 번호', await active(page))

    // ── 7. 전체화면은 판서 화면을 나가면 풀린다 ──
    await sleep(600)
    await page.mouse.move(700, 20)
    await page.click('button[aria-label="전체화면"]')
    await sleep(500)
    const on = await page.evaluate(() => Boolean(document.fullscreenElement))
    await page.click('button:has-text("나가기")')
    await sleep(300)
    if (await count(page, '[data-dialog]')) await page.click('[data-dialog] button:has-text("나가기")')
    await sleep(600)
    const off = await page.evaluate(() => Boolean(document.fullscreenElement))
    check('전체화면으로 쓰다가 나가면 전체화면도 풀린다', on && !off && path(page) === '/', `켜짐 ${on}, 나간 뒤 ${off}`)
    check('6~7 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
    await env.context.close()
  }

  // ── 8. 좁은 창: 넘치는 툴바 위의 휠은 툴바를 스크롤한다 (판은 그대로). 폭이 바뀌어 가려진 창은 돌아오지 않는다 ──
  {
    const env = await open(browser, { viewport: { width: 1000, height: 600 } })
    const { page, cdp } = env
    const at = await page.evaluate(() => {
      const button = document.querySelector('[data-rail="move"]')
      const r = button.getBoundingClientRect()
      const scroller = button.parentElement
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, max: scroller.scrollHeight - scroller.clientHeight }
    })
    const view0 = await page.evaluate(() => window.__board.engine.getDebugStats().view)
    await page.mouse.move(at.x, at.y)
    await wheel(cdp, at.x, at.y, 120)
    await sleep(400)
    const scrolled = await page.evaluate(() => document.querySelector('[data-rail="move"]').parentElement.scrollTop)
    const view1 = await page.evaluate(() => window.__board.engine.getDebugStats().view)
    check('넘치는 툴바 위의 휠: 툴바가 스크롤되고 판은 움직이지 않는다', at.max > 0 && scrolled > 0 && view1.ty === view0.ty && view1.tx === view0.tx, `넘침 ${at.max}px, 스크롤 ${scrolled}, 판 ty ${view0.ty} → ${view1.ty}`)
    // 판 위의 휠은 그대로 판을 옮긴다
    await wheel(cdp, 500, 300, 60)
    await sleep(300)
    const view2 = await page.evaluate(() => window.__board.engine.getDebugStats().view)
    check('판 위의 휠은 판을 옮긴다', view2.ty !== view1.ty, `ty ${view1.ty} → ${view2.ty}`)

    await page.setViewportSize({ width: 1300, height: 700 })
    await sleep(300)
    await page.click(rail('pen'))
    const shown = await count(page, '[data-popup]')
    await page.setViewportSize({ width: 900, height: 700 }) // 판 폭이 1000보다 좁아진다
    await sleep(400)
    const hidden = await count(page, '[data-popup]')
    await page.setViewportSize({ width: 1300, height: 700 })
    await sleep(400)
    check('폭이 바뀌어 사라진 창은 폭이 돌아와도 저절로 다시 뜨지 않는다', shown === 1 && hidden === 0 && (await count(page, '[data-popup]')) === 0, `${shown} → ${hidden} → ${await count(page, '[data-popup]')}`)
    check('8 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
    await env.context.close()
  }
} catch (err) {
  check('시험 도중 오류 없음', false, err.stack || err.message)
} finally {
  await browser.close()
}
report('판서 화면: 검토에서 고친 것')
