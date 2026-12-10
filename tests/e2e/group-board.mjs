// 모둠 판 시험 (docs/board-design.md 22.2, 22.5 "진행 중", 22.6): 크롬 창 다섯(교사, 학생 셋, 게스트 하나)과 Firebase 에뮬레이터.
// 1모둠 = 학생01·학생02, 2모둠 = 학생03·게스트. 화이트보드 모둠 판에서 쓰기·남의 글 못 지우기·쪽 각자·교사 입장·따라보기·쓰기 멈춤·
// 뒤로 가기·카드의 작은 화면·[모둠 종료]를 본다.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/group-board.mjs"
// 이름은 모두 가짜다(학생01, 가나다).
import { admin, adminPatch, seedClass } from '../rtdb/kit.js'
import { BASE_URL, createChecker, launch, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const shot = (page, name) => (process.env.RL_SHOTS ? page.screenshot({ path: `${process.env.RL_SHOTS}/${name}.png` }).catch(() => {}) : null)
const RUN = Math.random().toString(36).slice(2, 8)
const GUEST_KEY = 'gbdkey234567'
const STUDENTS = { u10801: '학생01', u10802: '학생02', u10803: '학생03' }
const ACT = 'm7'
const WB = '{"k":"w","t":"화이트보드","o":1}'

async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(80)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
/** 모둠 판 엔진(window.__group)의 상태 */
const gstate = (page) =>
  page.evaluate(() => {
    const e = window.__group?.engine
    if (!e) return null
    const s = e.getState()
    return { materialId: s.materialId, pageIndex: s.pageIndex, canWrite: s.canWrite, follow: s.follow, strokes: e.getDebugStats().scene.strokes, view: e.getDebugStats().view }
  })
const strokes = async (page) => (await gstate(page))?.strokes ?? -1
/** 모둠 판의 판 좌표(bu) → 화면 좌표 */
async function geo(page) {
  return page.evaluate(() => {
    const v = window.__group.engine.getDebugStats().view
    const r = document.querySelector('[data-group-board] [data-live-canvas]').getBoundingClientRect()
    return { s: v.s, tx: v.tx + r.left, ty: v.ty + r.top }
  })
}
async function penLine(env, from, to) {
  const g = await geo(env.page)
  const a = { x: g.tx + from[0] * g.s, y: g.ty + from[1] * g.s }
  const b = { x: g.tx + to[0] * g.s, y: g.ty + to[1] * g.s }
  await penStroke(env.cdp, Array.from({ length: 16 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / 15, y: a.y + ((b.y - a.y) * i) / 15 })))
  await sleep(200)
}
const setTool = (page, tool) => page.evaluate((t) => window.__group.engine.setTool(t), tool)
const layerOf = async (room, g, who, mat = 'm1') => (await admin('GET', `gink/${room}/${ACT}/${g}/${mat}/p001/${who}`)) ?? {}
/** 카드 작은 화면에서 종이색(왼쪽 위 점)과 크게 다른 점의 수. 캔버스가 없으면 -1 */
const thumbInk = (page, g) =>
  page.evaluate((key) => {
    const canvas = document.querySelector(`[data-group-thumb="${key}"] canvas`)
    if (!canvas || canvas.width === 0) return -1
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    const [r0, g0, b0] = [data[0], data[1], data[2]]
    let n = 0
    for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - r0) + Math.abs(data[i + 1] - g0) + Math.abs(data[i + 2] - b0) > 90) n += 1
    return n
  }, g)
/** 모둠 판 밖에 있는 판서 화면(수업 판)의 수 */
const lessonBoards = (page) => page.locator('[data-board-root]').evaluateAll((els) => els.filter((el) => !el.closest('[data-group-board]')).length)

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed', 'willReadFrequently', 'set at /presence/'] })
  return { context, page, cdp, errors, label }
}
async function boardReady(env, role) {
  await env.page.waitForSelector(`[data-board-root][data-role="${role}"]`, { timeout: 20000 })
  await env.page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await env.page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' })
}
async function enterClass(env, classId, number, pin) {
  await env.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
  await env.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
  await env.page.fill('[data-entry-number]', String(number))
  await env.page.fill('[data-entry-pin]', pin)
  await env.page.click('[data-entry-submit]')
  await boardReady(env, 'student')
}
async function enterGuest(env, room, name) {
  await env.page.goto(`${BASE_URL}/g/${room}?k=${GUEST_KEY}&emu=1&debug=1`)
  await env.page.waitForSelector('[data-guest-screen="form"]', { timeout: 15000 })
  await env.page.fill('[data-guest-name]', name)
  await env.page.click('[data-guest-submit]:not([disabled])')
  await boardReady(env, 'student')
  let uid = null
  await waitFor(async () => {
    const guests = (await admin('GET', `guests/${room}`)) ?? {}
    uid = Object.keys(guests).find((key) => guests[key]?.name === name) ?? null
    return uid !== null
  })
  return `g${uid}`
}
/** 모둠 판이 쓸 준비가 될 때까지 (엔진과 판 크기) */
const groupReady = (page, g) =>
  waitFor(() => page.evaluate((key) => Boolean(document.querySelector(`[data-group-board="${key}"]`)) && window.__group?.g === key && window.__group.engine.getDebugStats().stage?.w > 0, g), 15000)

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/group-board.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사')
    const A = await newEnv(browser, '학생A')
    const B = await newEnv(browser, '학생B')
    const C = await newEnv(browser, '학생C')
    const D = await newEnv(browser, '게스트')
    const tp = teacher.page

    // ── 준비: 교사 로그인 → 세 명 반 → 수업 열기 → 학생 셋·게스트 입장 → 모둠 수업 자료를 DB에 심는다(준비 중) ──
    await tp.goto(`${BASE_URL}/t?emu=1&as=gboard${RUN}`)
    await tp.click('[data-sign-in]')
    await tp.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await tp.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true)
    const classId = await seedClass(uid, { students: STUDENTS, pins: { u10801: '1111', u10802: '2222', u10803: '3333' } })
    await tp.click('[data-recheck]')
    await tp.click(`[data-class-card="${classId}"] [data-open-lesson]:not([disabled])`)
    await tp.waitForURL(/\/t\/r[a-z0-9]{7}$/, { timeout: 15000 })
    const room = new URL(tp.url()).pathname.split('/').pop()
    await tp.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await boardReady(teacher, 'teacher')
    await admin('PUT', `guestkey/${room}`, GUEST_KEY)
    await enterClass(A, classId, 1, '1111')
    await enterClass(B, classId, 2, '2222')
    await enterClass(C, classId, 3, '3333')
    const dWho = await enterGuest(D, room, '가나다')
    await adminPatch({
      [`meta/${room}/mats/${ACT}`]: '{"k":"g","t":"모둠 판 시험","o":7}',
      [`group/${room}/${ACT}`]: {
        cfg: JSON.stringify({ t: '모둠 판 시험', n: 2, mode: 'manual', bm: 'one' }),
        state: 'ready',
        who: { u10801: 'g01', u10802: 'g01', u10803: 'g02', [dWho]: 'g02' },
        nick: { [dWho]: '가나다' },
        mats: { g01: { m1: WB }, g02: { m1: WB } },
      },
    })
    await tp.waitForSelector(`[data-material="${ACT}"]`, { timeout: 10000 })
    await tp.click(`[data-material="${ACT}"]`)
    await tp.waitForSelector('[data-group-stage="ready"]', { timeout: 10000 })
    await waitFor(async () => (await admin('GET', `presence/${room}/${dWho}`)) !== null, 8000)

    // ── 1. [시작하기] → 학생마다 자기 모둠 판, 수업 판은 없다 ──
    await tp.click('[data-group-start]')
    const opened = (await groupReady(A.page, 'g01')) && (await groupReady(B.page, 'g01')) && (await groupReady(C.page, 'g02')) && (await groupReady(D.page, 'g02'))
    check('1. 시작 → 학생 A·B는 1모둠 판, C·게스트는 2모둠 판', opened)
    check('1. 모둠 판 밖의 수업 판은 없다 (네 창 모두)', (await lessonBoards(A.page)) === 0 && (await lessonBoards(B.page)) === 0 && (await lessonBoards(C.page)) === 0 && (await lessonBoards(D.page)) === 0)
    // 모둠원 목록은 처음에 접혀 있다(사용자 요청). 펼쳐서 본다
    const closedFirst = (await count(A.page, '[data-group-panel] [data-member]')) === 0
    check('1. 모둠원 목록은 처음에 접혀 있다', closedFirst)
    await A.page.click('[data-group-panel-toggle]')
    await D.page.click('[data-group-panel-toggle]')
    const namesA = await A.page.locator('[data-group-panel] [data-member]').allTextContents()
    const namesD = await D.page.locator('[data-group-panel] [data-member]').allTextContents()
    check('1. 왼쪽 모둠원 목록 "1모둠 | 2명": 학생은 명단 이름, 게스트 화면의 학생은 "3번"',
      JSON.stringify(namesA) === JSON.stringify(['학생01', '학생02']) && JSON.stringify(namesD) === JSON.stringify(['3번', '가나다']) && (await A.page.textContent('[data-group-board-size]')) === '2명', `${namesA} / ${namesD}`)
    await waitFor(async () => (await gstate(A.page))?.canWrite === true, 6000)
    await shot(A.page, 'gb-student')

    // ── 2. A가 쓰면 B에게 보이고 C에게는 보이지 않는다. DB와 authors ──
    await penLine(A, [700, 500], [1300, 500])
    let aLayer = {}
    const aWrote = await waitFor(async () => Object.keys((aLayer = await layerOf(room, 'g01', 'u10801'))).length === 1, 6000)
    check('2. DB: gink/…/g01/m1/p001/u10801에 A의 선 하나', aWrote, JSON.stringify(aLayer).slice(0, 80))
    check('2. 같은 모둠 B의 화면에 A의 선이 보인다', await waitFor(async () => (await strokes(B.page)) === 1, 6000))
    await sleep(500)
    check('2. 다른 모둠 C의 화면에는 없다', (await strokes(C.page)) === 0)
    const authors1 = Object.keys((await admin('GET', `group/${room}/${ACT}/authors/g01`)) ?? {}).sort()
    check('2. authors/g01에 A와 B', JSON.stringify(authors1) === JSON.stringify(['u10801', 'u10802']), JSON.stringify(authors1))

    // ── 3. B의 지우개는 A의 선을 못 지운다. B 자기 선은 지운다 ──
    const aBefore = JSON.stringify(await layerOf(room, 'g01', 'u10801'))
    await setTool(B.page, 'eraser')
    await penLine(B, [1000, 380], [1000, 620])
    await sleep(800)
    check('3. B의 지우개가 A의 선 위를 지나도 A의 선은 그대로 (DB·B 화면)', JSON.stringify(await layerOf(room, 'g01', 'u10801')) === aBefore && (await strokes(B.page)) === 1)
    await setTool(B.page, 'pen')
    await penLine(B, [700, 750], [1300, 750])
    const bWrote = await waitFor(async () => Object.keys(await layerOf(room, 'g01', 'u10802')).length === 1, 6000)
    await setTool(B.page, 'eraser')
    await penLine(B, [1000, 650], [1000, 850])
    const bErased = await waitFor(async () => Object.keys(await layerOf(room, 'g01', 'u10802')).length === 0, 6000)
    check('3. B는 자기 선을 쓰고 지운다', bWrote && bErased && JSON.stringify(await layerOf(room, 'g01', 'u10801')) === aBefore)
    await setTool(B.page, 'pen')

    // ── 4. 화이트보드 하나 더(m2): 자료 탭, A가 m2로 가도 B는 m1에 남는다 ──
    const added = await A.page.evaluate(async ([r, act]) => {
      const { addExtraBoard } = await import('/src/lib/groups.js')
      const { db } = await import('/src/lib/firebase.js')
      return addExtraBoard(db, r, act, 'g01')
    }, [room, ACT])
    const tabs = await waitFor(async () => (await count(A.page, '[data-group-tab]')) === 2 && (await count(B.page, '[data-group-tab]')) === 2, 6000)
    check('4. 모둠원이 화이트보드를 하나 더하면 A·B에 탭 둘 (C는 탭 없음)', added === true && tabs && (await count(C.page, '[data-group-tab]')) === 0)
    await A.page.click('[data-group-tab="m2"]')
    await sleep(800)
    check('4. A가 자료 2로 가도 B는 자료 1에 남는다', (await gstate(A.page)).materialId === 'm2' && (await gstate(B.page)).materialId === 'm1')
    check('4. A의 접속 기록 v가 모둠 판의 자리(m2-p001)를 알린다', await waitFor(async () => Object.values((await admin('GET', `presence/${room}/u10801`)) ?? {}).some((entry) => entry?.v === 'm2-p001'), 6000))
    await A.page.click('[data-group-tab="m1"]')
    await waitFor(async () => (await gstate(A.page)).materialId === 'm1')

    // ── 5. 교사: 카드 작은 화면 → [입장하기] → 교사가 A의 선을 지우고, 쓴다 ──
    check('5. 1모둠 카드의 작은 화면에 A의 선이 그려진다, 2모둠은 빈 판', await waitFor(async () => (await thumbInk(tp, 'g01')) > 20 && (await thumbInk(tp, 'g02')) === 0, 8000),
      `${await thumbInk(tp, 'g01')} / ${await thumbInk(tp, 'g02')}`)
    const draws = Number(await tp.getAttribute('[data-group-thumb="g01"]', 'data-draws'))
    check('5. 카드마다 다시 그린 수(data-draws)가 있다', draws >= 1, String(draws))
    await shot(tp, 'gb-grid')
    await tp.click('[data-group-card="g01"]')
    await tp.click('[data-group-enter="g01"]')
    check('5. [입장하기] → 교사의 1모둠 판', (await groupReady(tp, 'g01')) && (await count(tp, '[data-group-board="g01"][data-role="teacher"]')) === 1)
    await waitFor(async () => (await strokes(tp)) === 1, 6000)
    await setTool(tp, 'eraser')
    await penLine(teacher, [1000, 380], [1000, 620])
    const tErased = await waitFor(async () => Object.keys(await layerOf(room, 'g01', 'u10801')).length === 0, 6000)
    check('5. 교사의 지우개는 A의 선을 지운다 → A·B 화면에서도 사라진다', tErased && (await waitFor(async () => (await strokes(A.page)) === 0 && (await strokes(B.page)) === 0, 6000)))
    await setTool(tp, 'pen')
    await penLine(teacher, [700, 600], [1300, 600])
    const tWrote = await waitFor(async () => Object.keys(await layerOf(room, 'g01', 't')).length === 1, 6000)
    check('5. 교사가 쓰면 t 층에 남고 A·B에게 보인다', tWrote && (await waitFor(async () => (await strokes(A.page)) === 1 && (await strokes(B.page)) === 1, 6000)))
    await shot(tp, 'gb-teacher')

    // ── 6. [선생님 따라보기] ──
    await tp.click('[data-group-lead]')
    const leadOn = await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/live/g01/follow`)) === true, 6000)
    await tp.click('[data-group-tab="m2"]')
    const followed = await waitFor(async () => (await gstate(A.page)).materialId === 'm2' && (await gstate(B.page)).materialId === 'm2', 6000)
    check('6. 따라보기 켬 → A·B가 교사의 자료 2로 따라온다, A의 탭은 잠긴다', leadOn && followed && (await A.page.locator('[data-group-tab="m1"]').isDisabled()) && (await count(A.page, '[data-group-following]')) === 1)
    await tp.evaluate(() => window.__group.engine.zoomIn())
    const tView = async () => (await gstate(tp)).view.s
    const zoomed = await waitFor(async () => Math.abs((await gstate(A.page)).view.s / (await tView()) - 1) < 0.35 && (await gstate(A.page)).view.s > 0, 5000)
    check('6. 교사가 확대하면 A의 보기도 따라간다', zoomed)
    await tp.click('[data-group-lead]')
    const leadOff = await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/live/g01/follow`)) === false, 6000)
    await A.page.click('[data-group-tab="m1"]')
    await sleep(800)
    check('6. 따라보기 끔 → 그 자리에 남고, A는 자료 1로 혼자 가고 B는 자료 2에 남는다', leadOff && (await gstate(A.page)).materialId === 'm1' && (await gstate(B.page)).materialId === 'm2')
    await tp.click('[data-group-tab="m1"]')
    await tp.click('[data-group-lead]')
    await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/live/g01/follow`)) === true, 6000)
    await tp.click('[data-group-back]')
    const backToGrid = await waitFor(async () => (await count(tp, '[data-group-board]')) === 0 && (await count(tp, '[data-group-stage="run"]')) === 1, 6000)
    check('6. [뒤로 가기] → 카드 격자, 따라보기는 꺼진다', backToGrid && (await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/live/g01/follow`)) === false, 6000)))

    // ── 7. 쓰기 멈춤 (모둠 판의 스위치, 그다음 [모두 쓰기 멈춤]) ──
    if ((await count(tp, '[data-group-card="g01"][aria-pressed="true"]')) === 0) await tp.click('[data-group-card="g01"]')
    await tp.click('[data-group-enter="g01"]')
    await groupReady(tp, 'g01')
    await tp.click('[data-group-pause]')
    const paused = await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/live/g01/allowInk`)) === false, 6000)
    await waitFor(async () => (await gstate(A.page)).canWrite === false, 6000)
    const aCount = Object.keys(await layerOf(room, 'g01', 'u10801')).length
    await penLine(A, [700, 300], [1300, 300])
    await sleep(800)
    check('7. 1모둠 쓰기 멈춤 → A는 쓸 수 없다(선이 생기지 않는다), "쓰기를 멈췄어요" 표시',
      paused && Object.keys(await layerOf(room, 'g01', 'u10801')).length === aCount && (await strokes(A.page)) === 1 && (await count(A.page, '[data-group-paused]')) === 1)
    check('7. 교사의 도구는 그대로 쓸 수 있다', (await gstate(tp)).canWrite === true)
    await penLine(C, [700, 500], [1300, 500])
    check('7. 2모둠의 C는 계속 쓴다', await waitFor(async () => Object.keys(await layerOf(room, 'g02', 'u10803')).length === 1, 6000))

    // ── 8. 뒤로 가기 몸짓 → 카드 격자 (수업에서 나가지 않는다) ──
    const url = tp.url()
    await tp.evaluate(() => window.history.back())
    const gridAgain = await waitFor(async () => (await count(tp, '[data-group-board]')) === 0 && (await count(tp, '[data-group-stage="run"]')) === 1, 6000)
    await sleep(600)
    check('8. 교사 판에서 뒤로 가기 → 카드 격자, 주소·수업 판 그대로, 묻는 창 없음',
      gridAgain && tp.url() === url && (await count(tp, '[data-board-root][data-role="teacher"]')) === 1 && (await count(tp, '[data-dialog]')) === 0)

    await tp.click('[data-pause-all]')
    await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/live/g02/allowInk`)) === false, 6000)
    await waitFor(async () => (await gstate(C.page)).canWrite === false, 6000)
    await penLine(C, [700, 700], [1300, 700])
    await sleep(800)
    check('7. [모두 쓰기 멈춤] → 2모둠의 C도 쓰지 못한다', Object.keys(await layerOf(room, 'g02', 'u10803')).length === 1 && (await count(C.page, '[data-group-paused]')) === 1)

    // ── 9. [모둠 종료] → 학생은 수업 판으로, 결과 카드에 작은 화면 ──
    await tp.click('[data-group-end]')
    const back = await waitFor(async () => {
      for (const env of [A, B, C, D]) if ((await count(env.page, '[data-group-student]')) !== 0 || (await lessonBoards(env.page)) !== 1) return false
      return true
    }, 10000)
    check('9. [모둠 종료] → 학생·게스트는 모둠 판 대신 수업 판', back)
    check('9. 결과 카드에도 작은 화면 (1모둠: 교사의 선, 2모둠: C의 선)', await waitFor(async () => (await count(tp, '[data-group-stage="done"]')) === 1 && (await thumbInk(tp, 'g01')) > 20 && (await thumbInk(tp, 'g02')) > 20, 8000),
      `${await thumbInk(tp, 'g01')} / ${await thumbInk(tp, 'g02')}`)
    await shot(tp, 'gb-done')

    const errors = [teacher, A, B, C, D].flatMap((env) => env.errors)
    check('10. 콘솔 오류 없음', errors.length === 0, errors.slice(0, 4).join(' / '))
  } finally {
    await browser.close()
    report('모둠 판') // 도중에 멈춰도 그때까지의 결과를 찍는다
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
