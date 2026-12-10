// TV 화면 시험 (docs/board-design.md 21.2): 크롬 창 셋(선생님 태블릿, 같은 계정의 노트북 = TV, 학생)과 Firebase 에뮬레이터.
// 다른 기기에서 진행 중 → [TV로 보기] → 판만 꽉 찬 화면 → 쪽·확대·쓰는 중인 선을 따른다(함께보기를 꺼도) → 진행권·DB는 그대로
// → 휠·끌기·키는 판을 움직이지 않는다, 구석 단추는 3초 뒤 숨는다 → 수업 끝 → 시작 전 수업의 대기 화면(QR) → [수업 시작]이면 판으로.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/tv.mjs"
// 이름은 모두 가짜다(학생01).
import { followRect, visibleRect } from '../../src/board/view/viewport.js'
import { admin, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { BASE_URL, capture, colorNear, createChecker, lessonMenu, fingerDrag, launch, mouseDrag, newTabletContext, penStroke, penUp, sleep, watchConsole, wheel } from './lib.mjs'

const { check, report } = createChecker()
const RUN = Math.random().toString(36).slice(2, 8)
const NAME = `tv${RUN}` // 태블릿과 노트북이 같은 시험용 구글 계정으로 로그인한다
const INK = '#2e3542'
const PDF5 = '{"k":"p","t":"교재","n":5,"o":2,"z":[960,540]}'

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true
    await sleep(40)
  }
  return false
}
const has = (page, sel, ms = 15000) => page.waitForSelector(sel, { timeout: ms }).then(() => true, () => false)
const count = (page, sel) => page.locator(sel).count()
const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

const info = (page) =>
  page.evaluate(() => {
    const engine = window.__board.engine
    const d = engine.getDebugStats()
    const s = engine.getState()
    const r = document.querySelector('[data-live-canvas]').getBoundingClientRect()
    return { box: { x: r.x, y: r.y }, view: d.view, stage: d.stage, strokes: d.scene.strokes, following: d.following, role: s.role, follow: s.follow, canWrite: s.canWrite, materialId: s.materialId, pageIndex: s.pageIndex }
  })
const toScreen = (i, bx, by) => ({ x: i.box.x + bx * i.view.s + i.view.tx, y: i.box.y + by * i.view.s + i.view.ty })
const sameView = (a, b) => Math.abs(a.s / b.s - 1) < 0.001 && Math.abs(a.tx - b.tx) < 0.5 && Math.abs(a.ty - b.ty) < 0.5

/** TV의 보기가 "선생님이 보는 사각형을 TV 화면에 맞춘 것"과 같은가 */
async function follows(teacher, tv) {
  const t = await info(teacher)
  const v = await info(tv)
  const r = visibleRect(t.view, t.stage)
  const want = followRect(v.stage, { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) })
  return v.following && t.materialId === v.materialId && t.pageIndex === v.pageIndex && Math.abs(v.view.s / want.s - 1) < 0.01 && Math.abs(v.view.tx - want.tx) < 3 && Math.abs(v.view.ty - want.ty) < 3
}

async function newEnv(browser, label, { tablet = true } = {}) {
  const context = tablet ? await newTabletContext(browser) : await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'ko-KR' })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  // 걸러 내는 콘솔 글: 리액트 안내, 로그인 부품의 바쁜 PC 경고, 새 규칙(presence의 v)을 아직 안 올린 에뮬레이터에서 학생 접속 기록이
  // 한 번 거절된 뒤 v 없이 다시 쓰는 것(21.3, 모니터링 쪽의 일)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed', 'set at /presence/'] }) // 수업이 끝나는 순간 학생의 접속 기록 쓰기가 한 번 거절될 수 있다. TV가 쓴 것이 있는지는 DB를 견주어 본다
  return { context, page, cdp, errors, label }
}

/** 시험용 구글 계정으로 로그인한다. 돌려주는 값: 로그인한 번호 */
async function signIn(env) {
  await env.page.goto(`${BASE_URL}/t?emu=1&as=${NAME}`)
  await env.page.click('[data-sign-in]')
  await env.page.waitForSelector('[data-teacher-uid], [data-teacher-home]', { timeout: 15000 })
  return env.page.evaluate(
    () =>
      new Promise((resolve) => {
        import('/src/lib/firebaseAuth.js').then(({ watchUser }) => {
          const stop = watchUser((user) => {
            stop?.()
            resolve(user?.uid ?? null)
          })
        })
      }),
  )
}

async function boardReady(page, sel) {
  await page.waitForSelector(sel, { timeout: 20000 })
  await page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0, null, { timeout: 20000 })
  await page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' })
  await frames(page)
}

/** TV가 들어오기 전후에 비교할 DB 자리들 (live의 at은 선생님이 움직일 때, presence는 학생의 4초 박동으로 바뀌므로 뺀다) */
async function snapshot(room, classId) {
  const live = (await admin('GET', `live/${room}`)) ?? {}
  delete live.at
  const parts = await Promise.all([`meta/${room}`, `ink/${room}`, `rooms/${room}`, `wet/${room}`, `now/${classId}`, `mine`].map((p) => admin('GET', p)))
  return JSON.stringify([live, ...parts])
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/tv.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const A = await newEnv(browser, '선생님 태블릿')
    const B = await newEnv(browser, '노트북(TV)', { tablet: false })
    const S = await newEnv(browser, '학생')

    // ── 준비: 선생님 등록, 반, 시작한 수업(화이트보드 + 파일 없는 PDF) ──
    const uid = await signIn(A)
    await admin('PUT', `teachers/${uid}`, true)
    await admin('PUT', `mine/${uid}/join`, joinCode())
    const classId = await seedClass(uid, { pins: { u10801: '1111' } })
    const room = await seedLesson(uid, classId)
    await admin('PUT', `meta/${room}/mats/m2`, PDF5)
    await A.page.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await boardReady(A.page, '[data-board-root][data-role="teacher"]')
    const host = await admin('GET', `live/${room}/host`)
    await S.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
    await S.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
    await S.page.fill('[data-entry-number]', '1')
    await S.page.fill('[data-entry-pin]', '1111')
    await S.page.click('[data-entry-submit]')
    await boardReady(S.page, '[data-board-root][data-role="student"]')
    const uidB = await signIn(B)
    check('노트북이 같은 계정으로 로그인한다', uidB === uid, `${uid} / ${uidB}`)

    // ── 1. 다른 기기에서 진행 중 → [TV로 보기] → 판만 꽉 찬 화면 ──
    await sleep(500)
    const before = await snapshot(room, classId)
    await B.page.goto(`${BASE_URL}/t/${room}?emu=1`)
    const busy = await has(B.page, '[data-host-panel="busy"]')
    const order = await B.page.$$eval('[data-host-panel] a, [data-host-panel] button', (els) => els.map((el) => el.textContent.trim()).join(','))
    const panelText = busy ? await B.page.textContent('[data-host-panel]') : ''
    check('진행 중 안내: [여기서 이어 하기] [TV로 보기] [나가기] 순서와 TV 안내 한 줄',
      busy && order === '여기서 이어 하기,TV로 보기,나가기' && panelText.includes('이 기기를 TV에 연결했다면 [TV로 보기]로 선생님 화면을 크게 따라 볼 수 있어요.'), order)
    await B.page.click('[data-host-panel] [data-tv-open]')
    await B.page.waitForURL(new RegExp(`/t/${room}/tv$`), { timeout: 10000 })
    await boardReady(B.page, '[data-tv-root]')
    const b0 = await info(B.page)
    check('TV 화면: 역할 tv, 쓰기 없음, 늘 따름. 위 막대·도구·자료 목록·쪽 넘김 단추가 없다',
      b0.role === 'tv' && !b0.canWrite && b0.follow && (await count(B.page, '[data-rail], [data-lesson-bar], [data-page-btn], [aria-label="자료 목록"], [data-board-root]')) === 0, JSON.stringify(b0).slice(0, 200))
    check('TV는 들어오면서 선생님이 보는 곳을 따라 맞춘다', await waitFor(() => follows(A.page, B.page)))
    await sleep(800)
    const after = await snapshot(room, classId)
    check('TV가 들어와도 DB는 그대로다 (진행권·수업 값·자료·필기)', after === before && (await admin('GET', `live/${room}/host`)) === host, after === before ? '' : `${before.slice(0, 300)} → ${after.slice(0, 300)}`)

    // ── 3. 쓰는 중인 선: 펜을 떼기 전에 TV에 보인다 (TV는 작게 보이므로 굵은 펜으로) ──
    await A.page.evaluate(() => window.__board.engine.setPenOption('pen', { width: 10 }))
    const t1 = await info(A.page)
    const wave = Array.from({ length: 60 }, (_, k) => ({ x: 500 + k * 12, y: 500 + 50 * Math.sin(k / 5) }))
    const points = wave.map((p) => toScreen(t1, p.x, p.y))
    await penStroke(A.cdp, points, { stepMs: 20, keepDown: true })
    const inkPixels = async () => {
      const i = await info(B.page)
      const p = toScreen(i, 500, 440)
      return (await capture(B.page)).count({ x: p.x, y: p.y, width: 360 * i.view.s, height: 120 * i.view.s }, (rgb) => colorNear(rgb, INK, 40))
    }
    const wet = await waitFor(async () => (await inkPixels()) > 30, 3000)
    const wetStrokes = (await info(B.page)).strokes
    check('선생님이 긋는 동안(펜을 떼기 전) TV에 미리 보기가 보인다', wet && wetStrokes === 0, `확정된 선 ${wetStrokes}개, 픽셀 ${await inkPixels()}, 선생님 화면 ${JSON.stringify(t1.view)}`)
    await penUp(A.cdp, points.at(-1))
    check('펜을 떼면 TV에 확정된 선이 된다', (await waitFor(async () => (await info(B.page)).strokes === 1)) && (await inkPixels()) > 30, `선생님 선 ${(await info(A.page)).strokes}개, TV 선 ${(await info(B.page)).strokes}개, 픽셀 ${await inkPixels()}`)

    // ── 2. 쪽·확대를 따른다. 함께보기를 꺼도 따르고, 학생은 보기를 따르지 않는다 ──
    await A.page.evaluate(() => {
      const e = window.__board.engine
      e.selectMaterial('m2')
      e.goToPage(2)
      e.zoomIn()
      e.zoomIn()
    })
    check('선생님이 PDF로 가서 3쪽을 확대하면 TV가 쪽과 보기를 따른다', await waitFor(() => follows(A.page, B.page)), JSON.stringify((await info(B.page)).view))
    check('파일 없는 옛 PDF는 TV에 "이 기기의 PDF 파일을 열어 주세요"', (await B.page.locator('[data-nofile]').first().textContent().catch(() => '')).includes('이 기기의 PDF 파일을 열어 주세요'))
    await A.page.evaluate(() => window.__board.engine.setFollow(false))
    await waitFor(async () => !(await info(S.page)).follow)
    await sleep(600) // 함께보기를 끄기 전에 나간 보기(0.25초 묶음)가 학생에게 다 닿을 때까지
    const sView = (await info(S.page)).view
    const sPage = (await info(S.page)).pageIndex
    await A.page.evaluate(() => window.__board.engine.goToPage(3))
    const t2 = await info(A.page)
    await fingerDrag(A.cdp, { x: t2.box.x + 600, y: t2.box.y + 400 }, { x: t2.box.x + 450, y: t2.box.y + 300 })
    await A.page.evaluate(() => window.__board.engine.zoomIn())
    const followedOff = await waitFor(async () => (await info(B.page)).pageIndex === 3 && (await follows(A.page, B.page)))
    await sleep(600)
    const s2 = await info(S.page)
    check('함께보기를 꺼도 TV는 쪽·이동·확대를 따른다', followedOff && (await follows(A.page, B.page)))
    check('학생은 함께보기가 꺼져 있으면 보기와 쪽을 따르지 않는다 (예전 그대로)', sameView(s2.view, sView) && s2.pageIndex === sPage && !s2.following, `${s2.pageIndex} / ${sPage} · ${JSON.stringify(sView)} → ${JSON.stringify(s2.view)} · following ${s2.following}`)
    await A.page.evaluate(() => window.__board.engine.setFollow(true))

    // ── 4. 진행권·접속 기록·쓰기 ──
    const presence = JSON.stringify((await admin('GET', `presence/${room}`)) ?? {})
    const refused = await B.page.evaluate(() => window.__board.store.doc('live').set('follow', false).then(() => 'ok', (error) => error.code))
    check('진행권은 태블릿 그대로, TV의 접속 기록은 없고, TV 저장소는 쓰기를 그 자리에서 거절한다',
      (await admin('GET', `live/${room}/host`)) === host && !presence.includes(uid) && refused === 'PERMISSION_DENIED' && (await admin('GET', `live/${room}/follow`)) === true, `${refused} ${presence.slice(0, 80)}`)

    // ── 5. 휠·끌기·키는 판을 움직이지 않는다. 구석 단추는 마우스가 움직일 때만 ──
    await sleep(500)
    const v0 = await info(B.page)
    const c = { x: v0.box.x + 640, y: v0.box.y + 360 }
    await wheel(B.cdp, c.x, c.y, -400)
    await wheel(B.cdp, c.x, c.y, 300, { modifiers: 2 })
    await mouseDrag(B.cdp, [c, { x: c.x - 200, y: c.y - 100 }, { x: c.x - 300, y: c.y - 150 }])
    for (const key of ['ArrowRight', 'PageDown', ' ', 'f', '=', 'q', 'Control+z']) await B.page.keyboard.press(key)
    await sleep(400)
    const v1 = await info(B.page)
    check('TV에서 휠·Ctrl+휠·마우스 끌기·키를 써도 보기와 쪽이 그대로다', sameView(v0.view, v1.view) && v0.pageIndex === v1.pageIndex && v1.strokes === v0.strokes, `${JSON.stringify(v0.view)} → ${JSON.stringify(v1.view)}`)
    await B.page.mouse.move(300, 300)
    await B.page.mouse.move(320, 310)
    const shown = (await has(B.page, '[data-tv-exit]', 2000)) && (await count(B.page, '[data-tv-fullscreen]')) <= 1
    await sleep(3400)
    const hidden = (await count(B.page, '[data-tv-exit]')) === 0
    const cursor = await B.page.evaluate(() => getComputedStyle(document.querySelector('[data-live-canvas]')).cursor)
    await B.page.mouse.move(400, 300)
    const back = await has(B.page, '[data-tv-exit]', 2000)
    check('[전체 화면] [나가기]는 마우스를 움직이면 보이고 3초 뒤 숨는다 (커서도 숨긴다)', shown && hidden && cursor === 'none' && back, `cursor ${cursor}`)

    // 수업 중에도 [입장 QR]로 TV에 큰 입장 QR을 띄우고, 누르면 닫힌다 (2026-12-06 사용자 요청)
    await B.page.click('[data-tv-qr-toggle]')
    const qrShown = await has(B.page, '[data-tv-qr-cover] [data-tv-join-qr] svg', 5000)
    const qrText = qrShown ? await B.page.textContent('[data-tv-qr-cover]') : ''
    const qrBox = qrShown ? await B.page.locator('[data-tv-qr-cover] svg').boundingBox() : null
    await B.page.click('[data-tv-qr-cover]')
    const qrClosed = await waitFor(async () => (await count(B.page, '[data-tv-qr-cover]')) === 0, 3000)
    check('수업 중 [입장 QR] → TV에 큰 입장 QR(/j/ 주소), 누르면 닫힌다', qrShown && qrText.includes('/j/') && (qrBox?.height ?? 0) > 300 && qrClosed, `${qrText.slice(-40)} h=${Math.round(qrBox?.height ?? 0)}`)
    await B.page.mouse.move(420, 310)

    // 연결이 끊기면 2초 뒤 "연결이 끊겼어요. 다시 연결하는 중…", 다시 이어지면 사라진다
    const setOnline = (page, on) =>
      page.evaluate(async (online) => {
        const sdkUrl = performance.getEntriesByType('resource').map((entry) => entry.name).find((name) => /firebase_database.js/.test(name))
        const sdk = await import(/* @vite-ignore */ sdkUrl)
        const { db } = await import('/src/lib/firebase.js')
        if (online) sdk.goOnline(db)
        else sdk.goOffline(db)
      }, on)
    check('연결이 이어져 있는 동안에는 끊김 안내가 없다', (await count(B.page, '[data-tv-offline]')) === 0)
    await setOnline(B.page, false)
    const offline = await has(B.page, '[data-tv-offline]', 5000)
    const offlineText = offline ? await B.page.textContent('[data-tv-offline]') : ''
    await setOnline(B.page, true)
    const online = await waitFor(async () => (await count(B.page, '[data-tv-offline]')) === 0, 8000)
    check('TV의 연결이 끊기면 "연결이 끊겼어요. 다시 연결하는 중…"이 뜨고, 다시 이어지면 사라진다', offline && offlineText.includes('연결이 끊겼어요. 다시 연결하는 중') && online, offlineText)

    // ── 8. 선생님 첫 화면의 반 카드에 [TV로 보기] ──
    const home = await B.context.newPage()
    await home.goto(`${BASE_URL}/t?emu=1`)
    const cardLink = `[data-class-card="${classId}"] [data-tv-open]`
    check('열린 수업이 있는 반 카드에 [TV로 보기] (/t/{방}/tv)', (await has(home, cardLink)) && (await home.getAttribute(cardLink, 'href')) === `/t/${room}/tv`)
    await home.close()

    // ── 7. 수업 끝 → "수업이 끝났어요" ──
    await lessonMenu(A.page, '[data-end-lesson]')
    await A.page.waitForSelector('[data-dialog]')
    await A.page.click('[data-dialog-ok]')
    const ended = await has(B.page, '[data-tv-ended]', 10000)
    check('선생님이 수업을 끝내면 TV에 "수업이 끝났어요"와 [내 반으로]', ended && (await B.page.textContent('h1')).includes('수업이 끝났어요') && (await count(B.page, '[data-tv-ended] a[href="/t"]')) === 1 && (await count(B.page, '[data-tv-root]')) === 0)
    await B.page.goto(`${BASE_URL}/t/${room}/tv?emu=1`)
    check('이미 끝난 수업의 TV 주소를 열면 같은 안내', await has(B.page, '[data-tv-ended]', 10000))

    // ── 6. 시작 전 수업: TV 대기 화면(큰 QR, 이름 없음) → [수업 시작]이면 저절로 판 ──
    const room2 = await seedLesson(uid, classId, { started: false })
    await admin('PUT', `meta/${room2}/info`, JSON.stringify({ t: '한국사2. 3·1 운동', no: 6, topic: '3·1 운동을 알아본다.', notice: '교과서를 펴 두세요.', at: Date.now() + 600000 }))
    await B.page.goto(`${BASE_URL}/t/${room2}/tv?emu=1`)
    const waiting = await has(B.page, '[data-waiting="tv"] [data-tv-qr] svg')
    await has(B.page, '[data-tv-count]', 5000)
    if (process.env.RL_SHOTS) await B.page.screenshot({ path: `${process.env.RL_SHOTS}/tv-waiting.png` }).catch(() => {}) // 눈으로 확인할 때
    const qrHeight = waiting ? (await B.page.locator('[data-tv-qr] svg').boundingBox()).height : 0
    const body = (await B.page.locator('[data-waiting="tv"]').innerText()).replace(/\s+/g, ' ')
    check('시작 전이면 TV 대기 화면: 수업명·차시·남은 시간, 화면 높이의 절반이 넘는 입장 QR, [수업 시작] 없음, 학생 이름 없음',
      waiting && qrHeight > 360 && body.includes('6차시 한국사2. 3·1 운동') && (await count(B.page, '[data-countdown]')) === 1 && (await count(B.page, '[data-start-lesson]')) === 0 && !body.includes('학생01') && /접속 \d+ \/ 3/.test(body),
      `QR ${Math.round(qrHeight)}px · ${body.slice(0, 120)}`)
    await A.page.goto(`${BASE_URL}/t/${room2}?emu=1&debug=1`)
    await A.page.waitForSelector('[data-start-lesson]', { timeout: 20000 })
    await A.page.click('[data-start-lesson]')
    const switched = await has(B.page, '[data-tv-root]', 15000)
    check('선생님이 [수업 시작]을 누르면 TV가 저절로 판으로 바뀐다', switched && (await count(B.page, '[data-waiting]')) === 0)

    const errors = [...A.errors, ...B.errors, ...S.errors]
    check('콘솔 오류·경고 없음', errors.length === 0, errors.slice(0, 6).join(' | ').slice(0, 900))
  } catch (error) {
    check('시험이 도중에 멈췄다', false, String(error?.stack ?? error).slice(0, 700))
  } finally {
    await browser.close()
  }
  report('TV 화면 (선생님 태블릿·노트북·학생, 에뮬레이터)')
}

await main()
