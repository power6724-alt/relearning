// 학생·게스트 입장 시험: 실제 크롬 여러 창과 Firebase 에뮬레이터 (docs/board-design.md 17.5 ~ 17.7, 17.11 "실제 크롬 여러 창").
// 반 고르기 → 수업이 없을 때의 입장 화면("지금은 수업이 없어요…") → 들어오면 클래스보드(지난 수업 목록, 20.4)
// → (선생님이 수업을 열면) "수업이 열렸어요…"와 함께 입장 → 0000 → 핀 정하기 → 수업 → 새로고침 → 접속 현황(들어옴·벗어남·끊김)
// → 틀린 핀과 남은 횟수 → 잠김 → 패널에서 풀기 → 다른 기기로 들어오면 앞 기기가 나감 → 다른 반 학생은 못 읽음
// → 게스트(꺼짐·켜기·쓰기·내보내기·새 주소) → 선생님 두 번째 탭의 [여기서 이어 하기] → 수업 끝내기 → 이어서 열기.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/entry.mjs"
// 이름은 모두 가짜다(학생01, 손님가). 실제 명단은 시험에 넣지 않는다.
import { formatPast } from '../../src/lib/past.js'
import { admin, adminPatch, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { BASE_URL, createChecker, lessonMenu, launch, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const RUN = Math.random().toString(36).slice(2, 8) // 에뮬레이터를 켜 둔 채 여러 번 돌려도 계정이 겹치지 않게
// 걸러 내는 콘솔 글: 리액트 안내, 서버가 거절한 쓰기(틀린 핀, 닫힌 게스트 입장, 나가진 뒤의 접속 기록 — 모두 이 시험이 일부러 만드는 일이다),
// 그리고 로그인 부품이 브라우저 저장소를 2.5초 안에 읽지 못했을 때 내는 경고(창을 여러 개 띄운 시험 PC가 바쁠 때 가끔 나온다. 부품이 스스로 다시 읽는다)
const NOISE = ['Download the React DevTools', 'permission_denied', 'cross-tab polling failed']
const PUSHED_OUT = '다른 기기에서 들어왔거나 선생님이 핀번호를 되돌려서 이 기기는 나갔어요. 다시 들어와 주세요.'
const IDLE = '지금은 수업이 없어요. 들어오면 지난 수업을 볼 수 있어요.'
const OPENED = '수업이 열렸어요. 다시 들어와 주세요.'

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(50)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const text = async (page, sel) => ((await page.locator(sel).first().textContent()) ?? '').trim()
const attr = (page, sel, name) => page.locator(sel).first().getAttribute(name)
const path = (page) => new URL(page.url()).pathname
const has = (page, sel, ms = 8000) => page.waitForSelector(sel, { timeout: ms }).then(() => true, () => false)
const board = (page, role = 'student') => has(page, `[data-board-root][data-role="${role}"]`, 20000)
const row = (sid) => `[data-presence-row="${sid}"]`

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL }).catch(() => {})
  const page = await context.newPage()
  const errors = watchConsole(page, label, { ignore: NOISE })
  return { context, page, errors }
}

/** 입장 화면에 번호와 핀을 넣고 [들어가기]. 답이 올 때까지(버튼이 풀리거나 화면이 바뀔 때까지) 기다린다 */
async function submitEntry(page, number, pin) {
  await page.fill('[data-entry-number]', String(number))
  await page.fill('[data-entry-pin]', pin)
  await page.click('[data-entry-submit]')
  await waitFor(async () => (await count(page, '[data-entry-submit]:not([disabled])')) === 1 || (await count(page, '[data-entry-screen="entry"]')) === 0, 15000)
}
/** 핀 정하기 화면에 새 핀을 두 번 넣고 누른다 */
async function submitPin(page, first, second) {
  await page.fill('[data-new-pin]', first)
  await page.fill('[data-new-pin2]', second)
  await page.click('[data-pin-submit]')
  await waitFor(async () => (await count(page, '[data-pin-submit]:not([disabled])')) === 1 || (await count(page, '[data-entry-screen="pin"]')) === 0, 15000)
}
/** 확인 창에 [확인]. 돌려주는 값: 창의 물음 */
async function answer(page) {
  await page.waitForSelector('[data-dialog]')
  const message = await text(page, '[data-dialog-message]')
  await page.click('[data-dialog-ok]')
  await page.waitForSelector('[data-dialog]', { state: 'detached' })
  return message
}
/** 화면이 가려진 것처럼(다른 앱으로 감) 또는 다시 보이는 것처럼 꾸민다 */
const setHidden = (page, hidden) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
/** 창이 선택되어 있지 않은 것처럼(다른 창을 누름) 또는 다시 선택된 것처럼 꾸민다 */
const setFocused = (page, focused) =>
  page.evaluate((f) => {
    document.hasFocus = () => f
    window.dispatchEvent(new Event(f ? 'focus' : 'blur'))
  }, focused)
/** 그 탭에서 앱이 쓰는 SDK로 DB를 직접 읽어 본다. 돌려주는 값: 'ok' 또는 거절된 까닭 */
const tryRead = (page, where) =>
  page.evaluate(async (target) => {
    const sdkUrl = performance.getEntriesByType('resource').map((entry) => entry.name).find((name) => /firebase_database\.js/.test(name))
    const sdk = await import(/* @vite-ignore */ sdkUrl)
    const { db } = await import('/src/lib/firebase.js')
    return sdk.get(sdk.ref(db, target)).then(() => 'ok', (error) => String(error?.message ?? error))
  }, where)

/** 그 탭이 쓰는 SDK 모듈의 주소 (시계를 바꿔 끼우기 전에 읽어 둔다: 바꿔 끼운 뒤에는 불러온 파일 목록이 비어 보인다) */
const sdkUrlOf = (page) => page.evaluate(() => performance.getEntriesByType('resource').map((entry) => entry.name).find((name) => /firebase_database\.js/.test(name)))
/** 그 탭이 지금 서버에 연결되어 있는가 */
const isConnected = (page, sdkUrl) =>
  page.evaluate(async (url) => {
    const sdk = await import(/* @vite-ignore */ url)
    const { db } = await import('/src/lib/firebase.js')
    return new Promise((resolve) => sdk.onValue(sdk.ref(db, '.info/connected'), (snapshot) => resolve(snapshot.val() === true), { onlyOnce: true }))
  }, sdkUrl)

if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
  console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/entry.mjs"')
  process.exit(1)
}
const browser = await launch()
try {
  // ── 준비: 선생님 로그인·등록, 반 둘(8반 5명, 9반 1명), 입장 코드 ──────────────
  const teacher = await newEnv(browser, '교사')
  const tp = teacher.page
  await tp.goto(`${BASE_URL}/t?emu=1&as=entry${RUN}`)
  await tp.click('[data-sign-in]')
  await tp.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
  const uid = await text(tp, '[data-teacher-uid]')
  await admin('PUT', `teachers/${uid}`, true) // 콘솔에서 하는 등록
  const students = { u10801: '학생01', u10802: '학생02', u10803: '학생03', u10804: '학생04', u10805: '학생05' }
  const A = await seedClass(uid, { students, pins: { u10802: '2222', u10803: '3333' } })
  const B = await seedClass(uid, { p: '109', o: 9, students: { u10901: '학생21' }, pins: { u10901: '9999' } })
  const join = joinCode()
  await adminPatch({ [`join/${join}`]: { owner: uid, classes: { [A]: true, [B]: true } }, [`mine/${uid}/join`]: join })

  // 지난 수업 둘(이 기능 전에 연 방이 아니라 목록 줄이 있는 방)
  const past1 = await seedLesson(uid, A, { open: false })
  const past2 = await seedLesson(uid, A, { open: false })
  await adminPatch({
    [`past/${A}/${past1}`]: formatPast({ title: '지난수업가', no: 3, at: Date.now() - 2 * 86400e3, end: Date.now() - 2 * 86400e3 + 3000e3 }),
    [`past/${A}/${past2}`]: formatPast({ title: '지난수업나', at: Date.now() - 86400e3 }),
  })

  // ── 1. 반 고르기 → 수업이 없을 때의 입장 화면 ──────────────────────────────
  const s1 = await newEnv(browser, '학생1')
  await s1.page.goto(`${BASE_URL}/j/jzzzzzzz?emu=1`)
  check('없는 입장 코드: "QR 코드를 다시 찍어 주세요"', (await has(s1.page, '[data-join-unknown]', 15000)) && (await text(s1.page, '[data-join-unknown]')).includes('QR 코드를 다시 찍어 주세요'))
  await s1.page.goto(`${BASE_URL}/j/${join}`)
  await s1.page.waitForSelector('[data-class-pick]', { timeout: 15000 })
  const picks = await s1.page.$$eval('[data-class-pick]', (els) => els.map((el) => el.textContent.trim()).join())
  check('입장 코드(QR)의 주소: 그 선생님의 반이 순서대로 나온다', picks === '1학년 8반,1학년 9반', picks)
  await s1.page.click(`[data-class-pick="${A}"]`)
  const idleFirst = await has(s1.page, '[data-entry-screen="entry"] [data-entry-idle]', 15000)
  const idleText = idleFirst ? await text(s1.page, '[data-entry-idle]') : ''
  check(
    '반을 고르면 /c/{반}. 수업이 없어도 번호·핀 화면이고 위에 "지금은 수업이 없어요. 들어오면 지난 수업을 볼 수 있어요." (닫힌 화면은 없다)',
    path(s1.page) === `/c/${A}` && idleText === IDLE && (await text(s1.page, '[data-entry-screen="entry"]')).includes('1학년 8반') && (await count(s1.page, '[data-entry-number]')) === 1 && (await count(s1.page, '[data-entry-screen="closed"]')) === 0,
    idleText,
  )

  // 수업이 없을 때의 입장 화면을 가려 둔 채 1분이 지나면 서버 연결을 끊는다 (그 탭의 시계만 빨리 돌린다)
  const s0 = await newEnv(browser, '가려 둔 화면')
  await s0.page.goto(`${BASE_URL}/c/${A}?emu=1`)
  await s0.page.waitForSelector('[data-entry-screen="entry"] [data-entry-idle]', { timeout: 15000 })
  const sdk0 = await sdkUrlOf(s0.page)
  await s0.page.clock.install()
  await setHidden(s0.page, true)
  await s0.page.clock.fastForward(58000)
  const stillOnline = await isConnected(s0.page, sdk0)
  await s0.page.clock.fastForward(3000)
  const wentOffline = await waitFor(async () => !(await isConnected(s0.page, sdk0)), 3000)

  // ── 1-2. 수업이 없을 때 들어오면 클래스보드(지난 수업 목록, 새것부터) ─────────────────
  // 0000(핀을 정하지 않은 학생)으로는 수업 중에만 들어온다: 시도하지 않고 안내만
  await submitEntry(s1.page, 1, '0000')
  const idleZero = await text(s1.page, '[data-entry-message]')
  check(
    '수업이 없을 때 0000으로 들어오려 하면 "…처음에는 수업 시간에 교실에서 0000으로 들어와 핀번호를 정해요." 틀린 횟수는 늘지 않는다',
    idleZero.includes('처음에는 수업 시간에 교실에서 0000으로 들어와 핀번호를 정해요') && (await admin('GET', `tries/${A}/u10801`)) === null && (await count(s1.page, '[data-entry-screen="entry"]')) === 1,
    idleZero,
  )
  await submitEntry(s1.page, 3, '3333')
  const onBoard = await has(s1.page, '[data-entry-screen="board"] [data-past-room]', 15000)
  const pastRooms = await s1.page.$$eval('[data-past-room]', (els) => els.map((el) => el.getAttribute('data-past-room')))
  const boardText = await text(s1.page, '[data-entry-screen]')
  check(
    '수업이 없을 때 번호·핀으로 들어오면 같은 주소에서 "1학년 8반 클래스보드": 지난 수업이 새것부터(차시 배지·수업명·날짜), [나가기]가 있다. 판서 화면은 아니다',
    onBoard && path(s1.page) === `/c/${A}` && pastRooms.join() === [past2, past1].join() && boardText.includes('1학년 8반 클래스보드') && boardText.includes('3차시') && boardText.includes('지난수업가') && (await count(s1.page, '[data-board-leave]')) === 1 && (await count(s1.page, '[data-board-root]')) === 0,
    boardText.slice(0, 120),
  )
  await s1.page.reload()
  check('클래스보드에서 새로고침해도 다시 묻지 않고 클래스보드', await has(s1.page, '[data-entry-screen="board"] [data-past-room]', 15000))

  // ── 2. 선생님이 수업을 열면 클래스보드의 학생은 "수업이 열렸어요"와 함께 입장 화면 ─────────────
  await tp.click('[data-recheck]')
  await tp.click(`[data-class-card="${A}"] [data-open-lesson]:not([disabled])`)
  await tp.waitForURL(/\/t\/r[a-z0-9]{7}$/, { timeout: 15000 })
  const room = path(tp).slice(3)
  await board(tp, 'teacher')
  const opened = await has(s1.page, '[data-entry-screen="entry"] [data-entry-notice]')
  const openedText = opened ? await text(s1.page, '[data-entry-notice]') : ''
  check(
    '선생님이 수업을 열면 클래스보드의 학생은 저절로 입장 화면이 되고 "수업이 열렸어요. 다시 들어와 주세요." (수업이 없다는 줄은 사라진다). 표·자리는 지워졌다',
    openedText === OPENED && (await count(s1.page, '[data-entry-idle]')) === 0 && (await admin('GET', `members/${A}`)) === null && (await admin('GET', `holder/${A}`)) === null,
    openedText,
  )
  check(
    '입장 화면: 학번 앞자리 108은 고정, 번호·핀 칸은 숫자 자판에 자동 완성 끔',
    opened &&
      (await text(s1.page, '[data-entry-prefix]')) === '108' &&
      (await attr(s1.page, '[data-entry-number]', 'inputmode')) === 'numeric' &&
      (await attr(s1.page, '[data-entry-pin]', 'inputmode')) === 'numeric' &&
      (await attr(s1.page, '[data-entry-pin]', 'autocomplete')) === 'off' &&
      (await s1.page.$eval('[data-entry-pin]', (el) => getComputedStyle(el).webkitTextSecurity)) === 'disc',
  )

  await sleep(1000)
  const sleptThrough = (await count(s0.page, '[data-entry-idle]')) === 1 // 끊겨 있어서 수업이 열린 것을 모른다
  await setHidden(s0.page, false)
  check(
    '가려 둔 입장 화면: 1분이 되기 전에는 연결되어 있고, 1분이 지나면 연결을 끊는다. 다시 보이면 이어져서 "수업이 없어요" 줄이 사라진다',
    stillOnline && wentOffline && sleptThrough && (await waitFor(async () => (await count(s0.page, '[data-entry-screen="entry"]')) === 1 && (await count(s0.page, '[data-entry-idle]')) === 0)) && (await isConnected(s0.page, sdk0)),
    `58초 연결 ${stillOnline}, 61초 끊김 ${wentOffline}, 끊긴 동안 그대로 ${sleptThrough}`,
  )
  await s0.context.close()

  // ── 3. 0000 → 핀 정하기 → 수업 ────────────────────────────────────────
  await submitEntry(s1.page, 1, '0000')
  await s1.page.waitForSelector('[data-entry-screen="pin"]', { timeout: 15000 })
  const whoOk = await waitFor(async () => (await text(s1.page, '[data-pin-who]')).replace(/\s/g, '') === '10801학생01')
  check('0000으로 들어오면 핀 정하기 화면: 학번과 이름이 크게 보인다', whoOk, await text(s1.page, '[data-pin-who]'))
  await submitPin(s1.page, '0000', '0000')
  const zeroMessage = await text(s1.page, '[data-pin-message]')
  await submitPin(s1.page, '1357', '1358')
  const diffMessage = await text(s1.page, '[data-pin-message]')
  check('새 핀으로 0000은 받지 않고, 두 번 적은 것이 다르면 알려 준다', zeroMessage.includes('0000은 쓸 수 없어요') && diffMessage.includes('서로 달라요') && (await admin('GET', `pins/${A}/u10801`)) === '0000', `${zeroMessage} / ${diffMessage}`)
  await s1.page.click('[data-not-me]')
  const backToEntry = await has(s1.page, '[data-entry-screen="entry"]')
  check('[내가 아니에요]: 표와 자리를 지우고 입장 화면으로 돌아간다', backToEntry && (await admin('GET', `members/${A}`)) === null && (await admin('GET', `holder/${A}`)) === null)
  await submitEntry(s1.page, 1, '0000')
  await s1.page.waitForSelector('[data-entry-screen="pin"]', { timeout: 15000 })
  await submitPin(s1.page, '1357', '1357')
  const in1 = await board(s1.page)
  const uid1 = Object.keys((await admin('GET', `members/${A}`)) ?? {})[0]
  const ticket1 = await admin('GET', `members/${A}/${uid1}`)
  check(
    '핀을 정하면 그 자리에서 수업 화면이 된다(주소는 /c/{반} 그대로). 핀이 바뀌었고 표는 "핀을 바꾼 표"다',
    in1 && path(s1.page) === `/c/${A}` && (await admin('GET', `pins/${A}/u10801`)) === '1357' && ticket1?.sid === 'u10801' && ticket1?.d === false && (await admin('GET', `holder/${A}/u10801`)) === uid1,
    JSON.stringify(ticket1),
  )
  check('수업 화면의 위 막대에 "10801 학생01", 설정에 [로그아웃]', (await waitFor(async () => (await text(s1.page, '[data-who]')) === '10801 학생01')) && (await s1.page.click('[aria-label="설정"]').then(() => count(s1.page, '[data-logout]'))) === 1)
  await s1.page.keyboard.press('Escape')

  // ── 4. 새로고침: 다시 묻지 않고 바로 수업 ─────────────────────────────────
  await s1.page.reload()
  check('수업 중 새로고침: 번호·핀을 다시 묻지 않고 바로 수업 화면', (await board(s1.page)) && (await count(s1.page, '[data-entry-number]')) === 0)

  // ── 5. 접속 현황: 들어옴 · 화면 벗어남 · 돌아옴 ────────────────────────────
  await tp.click('[data-presence-count]')
  await tp.waitForSelector('[data-presence-panel]')
  const seen = await has(tp, `${row('u10801')}[data-state="on"]`)
  check(
    '선생님의 접속 현황 패널: 들어온 학생은 초록(접속), 나머지는 미접속이고 [핀 0000으로]가 있다. 위 막대는 1 / 5',
    seen && (await count(tp, '[data-presence-row]')) === 5 && (await count(tp, '[data-presence-row][data-state="off"] [data-reset-pin]')) === 4 && (await attr(tp, '[data-presence-count]', 'data-online')) === '1' && (await attr(tp, '[data-presence-count]', 'data-total')) === '5',
    await text(tp, '[data-presence-count]'),
  )
  // 가려지면 바로 빨간 점 (가려진 탭의 타이머는 태블릿 브라우저가 늦출 수 있어서 기다리지 않는다)
  const hiddenAt = Date.now()
  await setHidden(s1.page, true)
  const wentAway = await has(tp, `${row('u10801')}[data-state="away"]`, 8000)
  const awayAfter = Date.now() - hiddenAt
  check('학생 화면이 가려지면 바로 빨간 점(화면 벗어남)이 된다. 접속 인원에는 그대로 센다', wentAway && awayAfter < 2500 && (await attr(tp, '[data-presence-count]', 'data-online')) === '1', `${awayAfter}ms 뒤`)
  await setHidden(s1.page, false)
  check('돌아오면 바로 초록으로 돌아온다', await has(tp, `${row('u10801')}[data-state="on"]`, 2500))
  // 화면은 보이는데 창 선택만 풀리면(알림창·주소창) 3초 이어질 때만 빨간 점
  const blurAt = Date.now()
  await setFocused(s1.page, false)
  const blurAway = await has(tp, `${row('u10801')}[data-state="away"]`, 8000)
  const blurAfter = Date.now() - blurAt
  check('창 선택만 풀리면 3초가 지나서 빨간 점', blurAway && blurAfter >= 2500, `${blurAfter}ms 뒤`)
  await setFocused(s1.page, true)
  check('다시 선택하면 바로 초록', await has(tp, `${row('u10801')}[data-state="on"]`, 2500))
  // 삼성 인터넷: 탭을 떠날 때 아무 알림 없이 탭을 얼린다(2026-12-02 갤럭시탭에서 확인).
  // 디버거로 그 탭의 코드를 통째로 멈춰 같은 상황을 만든다(크롬의 "탭 얼리기"는 보이는 탭에는 듣지 않는다)
  const frozenCdp = await s1.page.context().newCDPSession(s1.page)
  await frozenCdp.send('Debugger.enable')
  await frozenCdp.send('Debugger.pause')
  const frozenAt = Date.now()
  const frozenAway = await has(tp, `${row('u10801')}[data-state="away"]`, 20000)
  const frozenAfter = Date.now() - frozenAt
  check('탭이 알림 없이 얼면, 소식이 끊긴 지 10초쯤 뒤 빨간 점 (심장 박동이 멈춤)', frozenAway && frozenAfter >= 5000 && frozenAfter < 18000, `${frozenAfter}ms 뒤`)
  await frozenCdp.send('Debugger.resume')
  await frozenCdp.send('Debugger.disable')
  await setHidden(s1.page, false) // 돌아올 때 밀려 있던 "화면 알림"이 도착한다(그때 상태는 "보임")
  check('얼었던 탭이 돌아오면 바로 초록', await has(tp, `${row('u10801')}[data-state="on"]`, 3000))
  await frozenCdp.detach()
  // 삼성 인터넷의 실제 동작(2026-12-02 갤럭시탭의 "1초마다 기록"): 탭이 가려질 때 상태는 "숨김"으로 바뀌는데 알림은 오지 않는다.
  // 알림 없이 상태만 바꿔서, 두 번 연달아 떠났다 돌아와도 매번 빨간 점이 되는지 본다 (첫 번만 되던 문제)
  const quietHidden = (hidden) =>
    s1.page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h })
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') })
    }, hidden)
  const rounds = []
  for (let round = 1; round <= 2; round++) {
    await quietHidden(true)
    const went = await has(tp, `${row('u10801')}[data-state="away"]`, 4000)
    await setHidden(s1.page, false) // 돌아올 때는 알림이 온다
    const back = await has(tp, `${row('u10801')}[data-state="on"]`, 3000)
    rounds.push(`${round}번째: ${went ? '빨강' : '빨강 안 됨'} → ${back ? '초록' : '초록 안 됨'}`)
  }
  check('가려졌다는 알림이 오지 않아도(삼성 인터넷) 떠날 때마다 빨간 점, 돌아오면 초록', rounds.every((line) => !line.includes('안 됨')), rounds.join(' / '))

  // ── 6. 틀린 핀과 남은 횟수 → 10번 잠김 → 패널에서 풀기 ──────────────────────
  const s2 = await newEnv(browser, '학생2')
  await s2.page.goto(`${BASE_URL}/c/${A}?emu=1`)
  await s2.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
  await submitEntry(s2.page, 2, '0000')
  const wrong1 = await text(s2.page, '[data-entry-message]')
  check(
    '틀린 핀: "핀번호가 맞지 않아요. (남은 횟수 9번)". 핀 칸이 비워지고 그 칸에 커서가 간다',
    wrong1 === '핀번호가 맞지 않아요. (남은 횟수 9번)' && (await s2.page.inputValue('[data-entry-pin]')) === '' && (await s2.page.evaluate(() => document.activeElement?.hasAttribute('data-entry-pin'))),
    wrong1,
  )
  await admin('PUT', `tries/${A}/u10802`, 8) // 여덟 번 틀린 것으로 해 둔다
  await submitEntry(s2.page, 2, '1111')
  const wrong9 = await text(s2.page, '[data-entry-message]')
  await submitEntry(s2.page, 2, '1111')
  const wrong10 = await text(s2.page, '[data-entry-message]')
  await submitEntry(s2.page, 2, '2222') // 맞는 핀이어도 잠긴 동안에는 못 들어간다
  const lockedRight = await text(s2.page, '[data-entry-message]')
  check('아홉 번째 "남은 횟수 1번", 열 번째에 잠기고, 잠긴 뒤에는 맞는 핀도 받지 않는다', wrong9.includes('남은 횟수 1번') && wrong10.includes('10번 틀려서 잠겼어요') && lockedRight.includes('10번 틀려서 잠겼어요') && (await admin('GET', `holder/${A}/u10802`)) === null, `${wrong9} / ${wrong10} / ${lockedRight}`)
  const lockShown = await has(tp, `${row('u10802')}[data-locked="1"] [data-unlock]`)
  await tp.click(`${row('u10802')} [data-unlock]`)
  const unlocked = await has(tp, `${row('u10802')}[data-locked="0"]`)
  check('선생님 패널에 "잠김"과 [잠금 풀기]가 나오고, 누르면 풀린다(판서 화면을 떠나지 않는다)', lockShown && unlocked && (await admin('GET', `tries/${A}/u10802`)) === null && (await count(tp, '[data-board-root]')) === 1)
  await submitEntry(s2.page, 2, '2222')
  const in2 = await board(s2.page)
  const uid2 = await admin('GET', `holder/${A}/u10802`)
  check('풀린 뒤 맞는 핀으로 들어간다(이미 핀을 정한 학생은 핀 정하기 없이 바로). 접속 인원 2 / 5', in2 && (await has(tp, '[data-presence-count][data-online="2"]')))
  // 패널에서 미접속 학생의 핀을 0000으로 되돌린다
  await tp.click(`${row('u10803')} [data-reset-pin]`)
  const askReset = await answer(tp)
  check('패널의 [핀 0000으로]: 한 번 묻고 그 학생의 핀이 0000이 된다', askReset.includes('학생03(10803)') && (await waitFor(async () => (await admin('GET', `pins/${A}/u10803`)) === '0000')), askReset)

  // ── 7. 다른 기기에서 같은 번호로 들어오면 앞 기기가 나간다 ────────────────────
  const s3 = await newEnv(browser, '학생2의 다른 기기')
  await s3.page.goto(`${BASE_URL}/c/${A}?emu=1`)
  await s3.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
  await submitEntry(s3.page, 2, '2222')
  const in3 = await board(s3.page)
  const pushed = await has(s2.page, '[data-entry-screen="entry"] [data-entry-notice]')
  const pushedText = pushed ? await text(s2.page, '[data-entry-notice]') : ''
  const uid3 = await admin('GET', `holder/${A}/u10802`)
  check('앞 기기는 판서 화면이 닫히고 입장 화면에 까닭이 나온다(개발자용 문구 없음). 자리는 새 기기의 것', in3 && pushedText === PUSHED_OUT && uid3 !== uid2 && (await count(s2.page, '[data-board-root]')) === 0, pushedText)
  await sleep(600)
  check('밀려난 기기의 표와 접속 기록은 지워지고, 선생님 패널에는 그 학생이 그대로 접속으로 보인다(2 / 5)', (await admin('GET', `members/${A}/${uid2}`)) === null && (await admin('GET', `presence/${room}/u10802/${uid2}`)) === null && (await count(tp, `${row('u10802')}[data-state="on"]`)) === 1 && (await attr(tp, '[data-presence-count]', 'data-online')) === '2')
  await s2.page.reload()
  check('밀려난 기기를 새로고침하면 같은 말이 다시 나오지 않는다(그냥 입장 화면)', (await has(s2.page, '[data-entry-screen="entry"]', 15000)) && (await count(s2.page, '[data-entry-notice]')) === 0)
  await s2.context.close()

  // ── 8. 다른 반 학생은 이 수업을 읽지 못한다 ─────────────────────────────────
  const roomB = await seedLesson(uid, B)
  const s4 = await newEnv(browser, '다른 반 학생')
  await s4.page.goto(`${BASE_URL}/c/${B}?emu=1`)
  await s4.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
  const prefixB = await text(s4.page, '[data-entry-prefix]')
  await submitEntry(s4.page, 1, '9999')
  const in4 = await board(s4.page)
  const reads = [await tryRead(s4.page, `live/${room}`), await tryRead(s4.page, `ink/${room}/t/m1/p001`), await tryRead(s4.page, `meta/${room}/mats`), await tryRead(s4.page, `live/${roomB}`)]
  check('9반 학생은 9반 수업에 들어가 있지만, 8반 수업의 수업 값·교사 필기·자료 목록은 읽지 못한다', in4 && prefixB === '109' && reads.slice(0, 3).every((answerText) => /permission/i.test(answerText)) && reads[3] === 'ok', reads.join(' | '))
  await s4.context.close()
  await adminPatch({ [`now/${B}`]: null, [`members/${B}`]: null, [`holder/${B}`]: null }) // 9반 수업은 닫아 둔다

  // ── 9. 게스트: 꺼져 있으면 못 들어옴 → 켜기 → 들어와서 쓰기 → 내보내기 → 새 주소 ────
  const guest = await newEnv(browser, '게스트')
  const gp = guest.page
  await gp.goto(`${BASE_URL}/g/${room}?k=abcdefgh2345&emu=1`)
  await gp.waitForSelector('[data-guest-screen="form"]', { timeout: 15000 })
  await gp.fill('[data-guest-name]', '손님가')
  await gp.click('[data-guest-submit]:not([disabled])')
  check('게스트 입장이 꺼져 있으면: "게스트 입장이 닫혀 있어요"', (await has(gp, '[data-guest-screen="closed"]')) && (await text(gp, 'h1')) === '게스트 입장이 닫혀 있어요' && (await admin('GET', `guests/${room}`)) === null)
  await lessonMenu(tp, '[data-guest-button]')
  await tp.waitForSelector('[data-guest-popup][data-guest-on="0"]')
  await tp.click('[data-guest-switch]:not([disabled])')
  await tp.waitForSelector('[data-guest-popup][data-guest-on="1"] [data-guest-address]')
  const key1 = await admin('GET', `guestkey/${room}`)
  const address1 = await tp.inputValue('[data-guest-address]')
  await tp.click('[data-copy-guest]')
  const copied = await waitFor(async () => (await text(tp, '[data-copy-guest]')) === '복사했어요', 3000)
  check(
    '선생님의 게스트 창: 스위치를 켜면 열쇠가 만들어지고, 주소(/g/{방}?k=열쇠)와 QR이 나오고, [주소 복사]가 된다',
    /^[a-z0-9]{12}$/.test(key1 ?? '') && address1 === `${BASE_URL}/g/${room}?k=${key1}` && ((await attr(tp, '[data-guest-qr] path', 'd')) ?? '').length > 200 && copied,
    address1.replace(BASE_URL, ''),
  )
  await tp.click('[data-close-guest]')
  await gp.goto(`${address1}&emu=1`)
  await gp.waitForSelector('[data-guest-screen="form"]', { timeout: 15000 })
  await gp.fill('[data-guest-name]', '손님가')
  await gp.click('[data-guest-submit]:not([disabled])')
  const guestIn = await board(gp)
  const guestUid = Object.keys((await admin('GET', `guests/${room}`)) ?? {})[0]
  check('켠 뒤의 주소로는 이름만 적고 학생 판서 화면에 들어간다. 위 막대에 이름과 "게스트"', guestIn && (await text(gp, '[data-who]')) === '손님가게스트' && path(gp) === `/g/${room}`, await text(gp, '[data-who]').catch(() => ''))
  const cdp = await guest.context.newCDPSession(gp)
  await gp.waitForFunction(() => document.querySelector('[data-live-canvas]')?.width > 0)
  await sleep(500)
  await penStroke(cdp, Array.from({ length: 12 }, (_, k) => ({ x: 520 + k * 14, y: 380 + k * 6 })))
  const guestInk = await waitFor(async () => Object.keys((await admin('GET', `ink/${room}/s/m1/p001/g${guestUid}`)) ?? {}).length === 1)
  const guestRow = `[data-guest-row="${guestUid}"]`
  check(
    '게스트가 펜으로 쓰면 자기 층(g + 번호)에 저장되고, 선생님 패널에 게스트가 이름과 함께 접속으로 보인다(위 막대 "+ 게스트 1")',
    guestInk && (await has(tp, `${guestRow}[data-state="on"]`)) && (await attr(tp, guestRow, 'data-guest-name')) === '손님가' && (await text(tp, '[data-presence-count]')).includes('+ 게스트 1'),
    await text(tp, '[data-presence-count]'),
  )
  await setFocused(gp, false)
  const guestAway = await has(tp, `${guestRow}[data-state="away"]`, 8000)
  await setFocused(gp, true)
  check('게스트가 다른 창을 눌러 3초가 지나면 빨간 점, 돌아오면 바로 초록', guestAway && (await has(tp, `${guestRow}[data-state="on"]`, 2500)))
  await tp.click(`${guestRow} [data-kick]`)
  check('[내보내기]: 게스트 화면은 판서 화면이 닫히고 "게스트 입장이 끝났어요"', (await has(gp, '[data-guest-screen="over"]')) && (await text(gp, 'h1')) === '게스트 입장이 끝났어요' && (await count(gp, '[data-board-root]')) === 0 && (await admin('GET', `guests/${room}`)) === null)
  await gp.goto(`${address1}&emu=1`)
  await gp.waitForSelector('[data-guest-screen="form"]', { timeout: 15000 })
  const remembered = await gp.inputValue('[data-guest-name]')
  await gp.click('[data-guest-submit]:not([disabled])')
  const guestAgain = await board(gp)
  await gp.reload()
  const guestReload = await board(gp)
  await lessonMenu(tp, '[data-guest-button]')
  await tp.click('[data-rotate-guest]:not([disabled])')
  const askRotate = await answer(tp)
  const rotated = await waitFor(async () => (await tp.inputValue('[data-guest-address]')) !== address1)
  const key2 = await admin('GET', `guestkey/${room}`)
  check(
    '이름은 기기에 기억되고, 들어와 있던 게스트는 새로고침해도 바로 들어간다. [새 주소 만들기]: 한 번 묻고 열쇠가 바뀌며 들어와 있던 게스트는 나가진다',
    remembered === '손님가' && guestAgain && guestReload && askRotate.includes('새로 만들까요') && rotated && key2 !== key1 && (await has(gp, '[data-guest-screen="over"]')),
    askRotate,
  )
  await tp.click('[data-close-guest]')
  await gp.goto(`${address1}&emu=1`)
  await gp.waitForSelector('[data-guest-screen="form"]', { timeout: 15000 })
  await gp.click('[data-guest-submit]:not([disabled])')
  check('앞의 주소로는 더 들어올 수 없다("게스트 입장이 닫혀 있어요")', (await has(gp, '[data-guest-screen="closed"]')) && (await admin('GET', `guests/${room}`)) === null)
  await guest.context.close()

  // ── 10. 창이 닫히면 미접속 ───────────────────────────────────────────
  await s3.context.close()
  check('학생의 창이 닫히면 접속 기록이 지워져 미접속이 된다(1 / 5). 자리는 남아 있다', (await has(tp, `${row('u10802')}[data-state="off"]`, 15000)) && (await attr(tp, '[data-presence-count]', 'data-online')) === '1' && (await admin('GET', `holder/${A}/u10802`)) === uid3)

  // ── 11. 선생님의 두 번째 탭: 진행 중 안내 → [여기서 이어 하기] ────────────────
  const host1 = await admin('GET', `live/${room}/host`)
  const tab2 = await teacher.context.newPage()
  const errors2 = watchConsole(tab2, '교사 탭2', { ignore: NOISE })
  await tab2.goto(`${BASE_URL}/t/${room}?emu=1`)
  const busyPanel = await has(tab2, '[data-host-panel="busy"]', 15000)
  await sleep(500)
  check('같은 계정의 두 번째 탭: 판서 화면 없이 "이 수업은 다른 기기(탭)에서 진행 중이에요"만 보이고, 진행하는 화면은 그대로다', busyPanel && (await text(tab2, 'h1')) === '이 수업은 다른 기기(탭)에서 진행 중이에요' && (await count(tab2, '[data-board-root]')) === 0 && (await admin('GET', `live/${room}/host`)) === host1)
  await tab2.click('[data-take-over]')
  const took = await board(tab2, 'teacher')
  const lost = await has(tp, '[data-host-panel="lost"]')
  const host2 = await admin('GET', `live/${room}/host`)
  check('[여기서 이어 하기]: 두 번째 탭이 판서 화면이 되고, 첫 탭은 판서 화면이 닫히며 같은 안내가 나온다. 학생은 그대로 수업 중', took && lost && typeof host2 === 'string' && host2 !== host1 && (await count(tp, '[data-board-root]')) === 0 && (await count(s1.page, '[data-board-root]')) === 1, `${host1} → ${host2}`)
  await sleep(1500)
  check('물러난 탭은 진행 표시를 다시 가져가지 않는다', (await admin('GET', `live/${room}/host`)) === host2 && (await count(tab2, '[data-board-root]')) === 1)

  // ── 12. 수업 끝내기 → 학생은 "수업이 끝났어요" 뒤 (수업이 없을 때의) 입장 화면 ─────────────
  await lessonMenu(tab2, '[data-end-lesson]')
  const askEnd = await answer(tab2)
  await tab2.waitForURL(/\/t$/, { timeout: 15000 })
  const sawEnded = await has(s1.page, '[data-entry-screen="ended"]')
  const endedText = sawEnded ? await text(s1.page, '[data-entry-screen="ended"] h1') : ''
  const nowClosed = await has(s1.page, '[data-entry-screen="entry"] [data-entry-idle]')
  check(
    '[수업 끝내기]: 한 번 묻고 내 반(/t)으로 간다. 학생은 "수업이 끝났어요"를 본 뒤 "지금은 수업이 없어요" 입장 화면이 된다. 표·자리·게스트 열쇠가 지워진다',
    askEnd === '수업을 끝낼까요?' && endedText === '수업이 끝났어요' && nowClosed && (await count(s1.page, '[data-board-root]')) === 0 && (await admin('GET', `now/${A}`)) === null && (await admin('GET', `members/${A}`)) === null && (await admin('GET', `holder/${A}`)) === null && (await admin('GET', `guestkey/${room}`)) === null,
    `${askEnd} / ${endedText}`,
  )

  // ── 13. 이어서 열기 → 학생은 핀을 다시 넣는다 ──────────────────────────────
  await tab2.goto(`${BASE_URL}/t/class/${A}`)
  await tab2.click(`[data-lesson-row="${room}"] [data-resume-lesson]:not([disabled])`)
  await tab2.waitForURL(new RegExp(`/t/${room}$`), { timeout: 15000 })
  const resumed = await board(tab2, 'teacher')
  const askedAgain = await waitFor(async () => (await count(s1.page, '[data-entry-screen="entry"]')) === 1 && (await count(s1.page, '[data-entry-idle]')) === 0)
  check('[이어서 열기]: 같은 수업이 다시 열리고, 학생 화면은 입장 화면 그대로("수업이 없어요" 줄만 사라진다. 번호·핀을 다시 넣어야 한다)', resumed && askedAgain && (await admin('GET', `now/${A}/room`)) === room && (await count(s1.page, '[data-board-root]')) === 0)
  await submitEntry(s1.page, 1, '0000')
  const oldPin = await text(s1.page, '[data-entry-message]').catch(() => '')
  await submitEntry(s1.page, 1, '1357')
  check('전에 정한 핀으로만 다시 들어간다(0000은 틀린 핀)', oldPin.includes('핀번호가 맞지 않아요') && (await board(s1.page)) && (await has(tab2, '[data-presence-count][data-online="1"]')), oldPin)

  // ── 14. 로그아웃 ────────────────────────────────────────────────────
  await s1.page.click('[aria-label="설정"]')
  await s1.page.click('[data-logout]')
  const loggedOut = await has(s1.page, '[data-entry-screen="entry"]')
  check('설정의 [로그아웃]: 접속 기록 → 자리·표를 지우고 입장 화면으로 간다', loggedOut && (await admin('GET', `members/${A}`)) === null && (await admin('GET', `holder/${A}/u10801`)) === null && (await admin('GET', `presence/${room}`)) === null && (await count(s1.page, '[data-entry-notice]')) === 0)

  const errors = [...teacher.errors, ...errors2, ...s1.errors]
  check('콘솔 오류·경고 없음 (서버가 거절한 쓰기의 경고는 뺀다)', errors.length === 0, errors.slice(0, 5).join(' | ').slice(0, 900))
} catch (error) {
  check('시험이 끝까지 돌았다', false, String(error?.stack ?? error).slice(0, 900))
} finally {
  await browser.close()
}
report('학생·게스트 입장')
