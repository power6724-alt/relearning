// 모둠 판의 실시간 시험 (docs/board-design.md 22.5 "공유"·"TV", 22.6): 크롬 창 다섯(교사, 학생 셋, TV)과 Firebase 에뮬레이터.
// 1모둠 = 학생01(A)·학생02(B), 2모둠 = 학생03(C). 화이트보드 모둠 판에서 커서 이름표·쓴 사람 이름표·항상 이름보기·[+ 화이트보드]·
// TV 모둠 격자·모니터링 안내·공유하기(학생 드로잉 허용)·뒤로 가기·모둠 판의 단축키를 본다.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/group-live.mjs"
// 이름은 모두 가짜다(학생01).
import { admin, adminPatch, seedClass } from '../rtdb/kit.js'
import { BASE_URL, createChecker, launch, newTabletContext, penHover, penStroke, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const RUN = Math.random().toString(36).slice(2, 8)
const NAME = `glive${RUN}`
const STUDENTS = { u10801: '학생01', u10802: '학생02', u10803: '학생03' }
const ACT = 'm7'
const WB = '{"k":"w","t":"화이트보드","o":1}'
const PDF = '{"k":"p","t":"옛 PDF","n":2,"o":1,"z":[960,540]}' // 2모둠: 파일 없는 PDF (쪽 번호 줄이 있다: 회전 단추를 본다)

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
    return { materialId: s.materialId, pageIndex: s.pageIndex, canWrite: s.canWrite, strokes: e.getDebugStats().scene.strokes }
  })
/** 모둠 판의 판 좌표(bu) → 화면 좌표 */
async function geo(page, root = '[data-group-board]', handle = '__group') {
  return page.evaluate(
    ([sel, h]) => {
      const v = window[h].engine.getDebugStats().view
      const r = document.querySelector(`${sel} [data-live-canvas]`).getBoundingClientRect()
      return { s: v.s, tx: v.tx + r.left, ty: v.ty + r.top }
    },
    [root, handle],
  )
}
const toScreen = (g, x, y) => ({ x: g.tx + x * g.s, y: g.ty + y * g.s })
async function penLine(env, from, to, root, handle) {
  const g = await geo(env.page, root, handle)
  const a = toScreen(g, ...from)
  const b = toScreen(g, ...to)
  await penStroke(env.cdp, Array.from({ length: 16 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / 15, y: a.y + ((b.y - a.y) * i) / 15 })))
  await sleep(200)
}
/** 이름표 요소의 화면 자리와 글자 (보이지 않으면 null) */
const tagAt = (page, sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el || el.style.display === 'none') return null
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, text: el.textContent }
  }, sel)
/** 펜을 그 자리에 띄운 채 ms 동안 둔다 (크롬은 펜이 떠난 것을 알리지 않아, 엔진은 0.4초 동안 펜 소식이 없으면 떠난 것으로 본다) */
async function holdPen(env, p, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    await penHover(env.cdp, p.x, p.y).catch(() => {})
    await sleep(100)
  }
}
const near = (a, b, px = 24) => Boolean(a && b && Math.abs(a.x - b.x) <= px && Math.abs(a.y - b.y) <= px)
/** 쓴 것의 수 (아래 모든 층) */
function leaves(value) {
  if (typeof value === 'string') return 1
  if (!value || typeof value !== 'object') return 0
  return Object.values(value).reduce((n, v) => n + leaves(v), 0)
}
const layerOf = async (room, g, who, mat = 'm1') => (await admin('GET', `gink/${room}/${ACT}/${g}/${mat}/p001/${who}`)) ?? {}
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
/** 모둠 판이 쓸 준비가 될 때까지 (엔진과 판 크기) */
const groupReady = (page, g) =>
  waitFor(() => page.evaluate((key) => Boolean(document.querySelector(`[data-group-board="${key}"]`)) && window.__group?.g === key && window.__group.engine.getDebugStats().stage?.w > 0, g), 15000)

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/group-live.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사')
    const A = await newEnv(browser, '학생A')
    const B = await newEnv(browser, '학생B')
    const C = await newEnv(browser, '학생C')
    const tv = await newEnv(browser, 'TV')
    const tp = teacher.page

    // ── 준비: 교사 로그인 → 세 명 반 → 수업 열기 → 교사가 수업 판에 한 줄 → 학생 셋 입장 → 모둠 수업 자료(준비 중)를 DB에 심는다 ──
    await tp.goto(`${BASE_URL}/t?emu=1&as=${NAME}`)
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
    await penLine(teacher, [600, 300], [1200, 300], '[data-board-root][data-role="teacher"]', '__board')
    const lessonInk = async () => leaves(await admin('GET', `ink/${room}/t`))
    await waitFor(async () => (await lessonInk()) === 1, 6000)
    const lessonBefore = await lessonInk()
    await enterClass(A, classId, 1, '1111')
    await enterClass(B, classId, 2, '2222')
    await enterClass(C, classId, 3, '3333')
    await adminPatch({
      [`meta/${room}/mats/${ACT}`]: '{"k":"g","t":"모둠 실시간 시험","o":7}',
      [`group/${room}/${ACT}`]: {
        cfg: JSON.stringify({ t: '모둠 실시간 시험', n: 2, mode: 'manual', bm: 'one' }),
        state: 'ready',
        who: { u10801: 'g01', u10802: 'g01', u10803: 'g02' },
        mats: { g01: { m1: WB }, g02: { m1: PDF } },
      },
    })
    await tp.waitForSelector(`[data-material="${ACT}"]`, { timeout: 10000 })
    await tp.click(`[data-material="${ACT}"]`)
    await tp.waitForSelector('[data-group-stage="ready"]', { timeout: 10000 })
    await tp.click('[data-group-start]')
    const opened = (await groupReady(A.page, 'g01')) && (await groupReady(B.page, 'g01')) && (await groupReady(C.page, 'g02'))
    check('준비: 시작 → A·B는 1모둠 판, C는 2모둠 판', opened)
    await waitFor(async () => (await gstate(A.page))?.canWrite === true, 6000)

    // ── 8. 모니터링: 모둠 활동 중에는 격자 대신 한 줄 안내 ──
    await tp.click('[data-open-monitor]')
    await tp.waitForSelector('[data-monitor]', { timeout: 10000 })
    const monitorLine = await waitFor(async () => (await count(tp, '[data-monitor-group]')) === 1, 5000)
    check('8. 모니터링 창: "모둠 활동 중에는 모둠 카드에서 볼 수 있어요." 한 줄, 학생 카드 없음',
      monitorLine && (await tp.textContent('[data-monitor-group]')).includes('모둠 활동 중에는 모둠 카드에서 볼 수 있어요.') && (await count(tp, '[data-monitor-card]')) === 0)
    await tp.click('[data-monitor-close]')
    await waitFor(async () => (await count(tp, '[data-monitor]')) === 0, 5000)

    // ── 1. 커서 이름표: A가 펜을 띄워 움직이면 B에게 A의 이름표, C에게는 없다 ──
    const ga = await geo(A.page)
    const sentBefore = Number((await A.page.getAttribute('[data-group-debug]', 'data-sent')) ?? 0)
    const recvBefore = Number((await B.page.getAttribute('[data-group-debug]', 'data-received')) ?? 0)
    const hoverStart = Date.now()
    for (let i = 0; i <= 100; i += 1) {
      const p = toScreen(ga, 600 + i * 2, 400 + i)
      await penHover(A.cdp, p.x, p.y)
      await sleep(25)
    }
    const hoverSec = (Date.now() - hoverStart) / 1000
    const holding = holdPen(A, toScreen(ga, 800, 500), 2500)
    await sleep(900)
    const gb = await geo(B.page)
    const want = toScreen(gb, 800, 500)
    const seen = await tagAt(B.page, '[data-group-cursor="u10801"]')
    check('1. B의 화면에 A의 커서와 이름표 "1번 학생01", A가 멈춘 자리 근처', near(seen, want) && seen.text === '1번 학생01', JSON.stringify({ seen, want }))
    check('1. 다른 모둠 C에게는 커서가 없다', (await count(C.page, '[data-group-cursor]')) === 0)
    check('1. A 자기 화면에는 자기 커서를 띄우지 않는다', (await count(A.page, '[data-group-cursor="u10801"]')) === 0)
    const cur = await admin('GET', `gcur/${room}/${ACT}/g01/u10801`)
    check('1. DB: gcur/…/g01/u10801 = "m1-p001 800,500"', cur === 'm1-p001 800,500', String(cur))
    await holding
    check('1. 펜이 떠나면(0.4초 동안 펜 소식 없음) 커서가 지워진다 (DB·B 화면)',
      await waitFor(async () => (await admin('GET', `gcur/${room}/${ACT}/g01/u10801`)) === null && (await count(B.page, '[data-group-cursor="u10801"]')) === 0, 3000))
    await sleep(1100) // 점검 줄은 1초마다 바뀐다
    // 보낸 수 = 움직이는 동안의 쓰기 + 멈춘 자리(같은 글자열이라 더 보내지 않는다) + 떠날 때 지우기 하나
    const sent = Number(await A.page.getAttribute('[data-group-debug]', 'data-sent')) - sentBefore
    const received = Number(await B.page.getAttribute('[data-group-debug]', 'data-received')) - recvBefore
    const rate = (sent - 1) / hoverSec
    check('1. 커서 쓰기는 1초에 4번까지, 멈추면 보내지 않는다 (점검 줄 data-group-debug)', sent >= 4 && sent <= Math.ceil(hoverSec * 4) + 2 && received >= sent - 1,
      `보냄 ${sent}번(지우기 1 포함)/${hoverSec.toFixed(1)}초, B가 받음 ${received}`)
    console.log(`  (커서 양: 펜을 ${hoverSec.toFixed(1)}초 동안 약 40ms마다 움직임 → 보냄 ${sent - 1}번 = ${rate.toFixed(2)}/초 + 떠날 때 지우기 1번, 같은 모둠 B가 받음 ${received}번)`)
    // 교사의 커서는 "선생님" (시험 계정에는 구글 이름이 없다)
    await tp.click('[data-group-card="g01"]')
    await tp.click('[data-group-enter="g01"]')
    await groupReady(tp, 'g01')
    const gt = await geo(tp)
    for (let i = 0; i < 6; i += 1) {
      const p = toScreen(gt, 1000 + i * 10, 700)
      await teacher.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 })
      await sleep(80)
    }
    check('1. 교사가 모둠 판에서 마우스를 움직이면 B에게 "선생님" 이름표', await waitFor(async () => (await tagAt(B.page, '[data-group-cursor="t"]'))?.text === '선생님', 4000))

    // ── 2. 쓴 사람 이름표: A가 쓰면 B에게 3초 동안 "1번 학생01", 그 뒤 사라진다. 항상 이름보기는 교사 화면에만 ──
    await penLine(A, [700, 600], [1100, 650])
    const flash = await waitFor(async () => (await tagAt(B.page, '[data-group-ink-tag="u10801"]'))?.text === '1번 학생01', 3000)
    const flashAt = await tagAt(B.page, '[data-group-ink-tag="u10801"]')
    const gb2 = await geo(B.page)
    check('2. A가 쓰면 B의 화면에 A의 이름표가 마지막 점 근처에 뜬다', flash && near(flashAt, toScreen(gb2, 1100, 650), 40), JSON.stringify(flashAt))
    check('2. 3초 뒤 이름표가 사라진다', await waitFor(async () => (await count(B.page, '[data-group-ink-tag]')) === 0, 4500))
    if (!(await count(tp, '[data-always="u10801"]'))) await tp.click('[data-group-panel-toggle]') // 모둠원 목록은 처음에 접혀 있다
    await tp.click('[data-always="u10801"]')
    const always = await waitFor(async () => (await tagAt(tp, '[data-group-always-tag="u10801"]')) !== null, 5000)
    const gt2 = await geo(tp)
    check('2. 교사가 A의 항상 이름보기를 켜면 A가 마지막으로 쓴 자리에 이름표 (처음 열 때는 DB에서 읽는다)', always && near(await tagAt(tp, '[data-group-always-tag="u10801"]'), toScreen(gt2, 1100, 650), 40))
    await penLine(A, [500, 800], [650, 820])
    check('2. A가 다시 쓰면 이름표가 새 자리로 옮겨 가고 계속 남는다',
      await waitFor(async () => near(await tagAt(tp, '[data-group-always-tag="u10801"]'), toScreen(gt2, 650, 820), 40), 5000))
    await sleep(3500)
    check('2. 3초가 지나도 남아 있다 (교사 화면에만: B에게는 없다)', (await count(tp, '[data-group-always-tag="u10801"]')) === 1 && (await count(B.page, '[data-group-always-tag]')) === 0)

    // ── 7. 교사가 모둠 판에 있는 동안 Ctrl+Z는 수업 판의 필기를 건드리지 않는다 (모둠 판의 되돌리기가 된다) ──
    await penLine(teacher, [700, 300], [1100, 300])
    await waitFor(async () => Object.keys(await layerOf(room, 'g01', 't')).length === 1, 6000)
    await tp.keyboard.press('Control+z')
    const undone = await waitFor(async () => Object.keys(await layerOf(room, 'g01', 't')).length === 0, 4000)
    await sleep(400)
    check('7. 모둠 판에서 Ctrl+Z → 모둠 판의 교사 선이 지워지고, 수업 판의 필기는 그대로', undone && (await lessonInk()) === lessonBefore, `수업 ${await lessonInk()} / ${lessonBefore}`)

    // ── 3. [+ 화이트보드]: B가 누르면 A·B에 탭 둘, 단추가 사라진다 ──
    check('3. 모둠원·교사 화면에 [+ 화이트보드]', (await count(B.page, '[data-group-add-board]')) === 1 && (await count(tp, '[data-group-add-board]')) === 1)
    await B.page.click('[data-group-add-board]')
    const tabs = await waitFor(async () => (await count(A.page, '[data-group-tab]')) === 2 && (await count(B.page, '[data-group-tab]')) === 2, 6000)
    check('3. A·B에 자료 탭 둘, [+ 화이트보드]는 사라진다 (교사 화면도)', tabs && (await count(A.page, '[data-group-add-board]')) === 0 && (await count(B.page, '[data-group-add-board]')) === 0 &&
      (await waitFor(async () => (await count(tp, '[data-group-add-board]')) === 0, 3000)) && (await admin('GET', `group/${room}/${ACT}/mats/g01/m2`)) !== null)
    await tp.click('[data-group-back]')
    await waitFor(async () => (await count(tp, '[data-group-board]')) === 0, 5000)
    // 6장: 교사의 모둠 판(PDF 쪽)에는 쪽 번호만 있고 회전 단추가 없다
    await tp.click('[data-group-card="g02"]')
    await tp.click('[data-group-enter="g02"]')
    await groupReady(tp, 'g02')
    const chip = '[data-group-board] [data-footer-chip]'
    await waitFor(async () => (await count(tp, chip)) === 1, 5000)
    check('6장. 교사의 모둠 판에는 쪽 회전 단추가 없다 (쪽 번호 줄은 있다)', (await count(tp, chip)) === 1 && (await count(tp, `${chip} [aria-label="좌로 회전"]`)) === 0,
      `쪽 번호 ${await count(tp, chip)}, 회전 ${await count(tp, `${chip} [aria-label="좌로 회전"]`)}`)
    await tp.click('[data-group-back]')
    await waitFor(async () => (await count(tp, '[data-group-board]')) === 0, 5000)

    // 쓰기 마감(until)이 지나면 학생에게 "지금은 쓸 수 없어요" (선생님이 멈추지 않았는데 펜이 죽는 것을 알린다)
    const untilPath = `group/${room}/${ACT}/live/g01/until`
    const untilBefore = await admin('GET', untilPath)
    await admin('PUT', untilPath, Date.now() - 1000)
    const expired = await waitFor(async () => (await A.page.textContent('[data-group-paused="expired"]').catch(() => '')) === '지금은 쓸 수 없어요', 6000)
    await admin('PUT', untilPath, untilBefore)
    check('리뷰 2. 쓰기 마감이 지나면 A에게 "지금은 쓸 수 없어요", 다시 늘리면 사라진다',
      expired && (await waitFor(async () => (await count(A.page, '[data-group-paused]')) === 0 && (await gstate(A.page))?.canWrite === true, 6000)))

    // ── 4. TV: 진행 중에는 모둠 카드 격자와 시계, 이름은 없다 ──
    await tv.page.goto(`${BASE_URL}/t?emu=1&as=${NAME}`)
    await tv.page.click('[data-sign-in]')
    await tv.page.waitForSelector('[data-teacher-uid], [data-teacher-home]', { timeout: 15000 })
    await tv.page.goto(`${BASE_URL}/t/${room}/tv?emu=1`)
    const grid = await waitFor(async () => (await count(tv.page, '[data-tv-group-card]')) === 2, 15000)
    const tvText = await tv.page.evaluate(() => document.body.innerText)
    const clock = await tv.page.textContent('[data-tv-group-clock]').catch(() => '')
    check('4. TV: 모둠 카드 둘("1모둠" "2모둠"), "모둠 수업 중"과 시계', grid && tvText.includes('1모둠') && tvText.includes('2모둠') && tvText.includes('모둠 수업 중') && /^\d\d:\d\d$/.test(clock ?? ''), clock)
    check('4. TV 화면 글자에 학생 이름이 없다', !/학생0\d/.test(tvText))
    const tvInk = () =>
      tv.page.evaluate(() => {
        const box = document.querySelector('[data-tv-group-card="g01"] [data-group-thumb]')
        const canvas = box?.querySelector('canvas')
        if (!canvas || canvas.width === 0) return { n: -1, draws: box?.dataset.draws ?? null }
        const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
        let n = 0
        for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - data[0]) + Math.abs(data[i + 1] - data[1]) + Math.abs(data[i + 2] - data[2]) > 90) n += 1
        return { n, draws: box.dataset.draws ?? null }
      })
    const tvThumb = await waitFor(async () => (await tvInk()).n > 20, 10000)
    check('4. TV의 1모둠 카드에 A의 글씨가 작게 그려진다', tvThumb, JSON.stringify(await tvInk()))

    // ── 5. [모둠 종료] → 1모둠 고르기 → [공유하기] ──
    await tp.click('[data-group-end]')
    await tp.waitForSelector('[data-group-stage="done"]', { timeout: 10000 })
    if ((await count(tp, '[data-group-card="g01"][aria-pressed="true"]')) === 0) await tp.click('[data-group-card="g01"]')
    await tp.click('[data-group-share]')
    const sharedAll = (await groupReady(tp, 'g01')) && (await groupReady(A.page, 'g01')) && (await groupReady(B.page, 'g01')) && (await groupReady(C.page, 'g01'))
    check('5. [공유하기] → A·B·C 모두 1모둠 판, 교사 화면에 "1조 공유 중"과 [학생 드로잉 허용]',
      sharedAll && (await count(C.page, '[data-group-shared="g01"]')) === 1 && (await tp.textContent('[data-group-share-pill]')) === '1조 공유 중' && (await count(tp, '[data-share-ink="off"]')) === 1 && (await count(tp, '[data-group-lead]')) === 0)
    const tvShare = await waitFor(async () => (await count(tv.page, '[data-tv-share-pill]')) === 1 && (await tv.page.evaluate(() => window.__board?.engine.getState().authors?.includes('u10801') ?? false)), 10000)
    check('5. TV는 공유한 판 ("1조 공유 중", 1모둠 쓴 사람 층)', tvShare)
    await tp.click('[data-group-tab="m2"]')
    const followed = await waitFor(async () => {
      for (const env of [A, B, C]) if ((await gstate(env.page))?.materialId !== 'm2') return false
      return tv.page.evaluate(() => window.__board?.engine.getState().materialId === 'm2')
    }, 8000)
    check('5. 교사가 자료 2로 넘기면 A·B·C와 TV가 따라온다', followed)
    await tp.click('[data-group-tab="m1"]')
    await waitFor(async () => (await gstate(C.page))?.materialId === 'm1', 6000)
    const aStrokes = (await gstate(A.page)).strokes
    await penLine(C, [700, 900], [1200, 900])
    await sleep(800)
    check('5. 학생 드로잉 허용 꺼짐: C는 쓸 수 없다', (await gstate(C.page)).canWrite === false && Object.keys(await layerOf(room, 'g01', 'u10803')).length === 0)
    // 허용이 꺼져 있으면 학생은 커서를 쓰지 않는다 (반 전체의 커서 양을 줄인다). 선생님 커서는 그대로
    const gc = await geo(C.page)
    await holdPen(C, toScreen(gc, 900, 500), 1200)
    const gtShare = await geo(tp)
    for (let i = 0; i < 6; i += 1) {
      const p = toScreen(gtShare, 1000 + i * 10, 500)
      await teacher.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, buttons: 0 })
      await sleep(80)
    }
    check('5. 허용 꺼짐: 학생 C의 커서는 쓰지 않고, 교사의 커서는 C에게 보인다',
      (await admin('GET', `gcur/${room}/${ACT}/g01/u10803`)) === null && (await waitFor(async () => (await tagAt(C.page, '[data-group-cursor="t"]'))?.text === '선생님', 4000)))
    await tp.click('[data-share-ink]')
    const inkOn = await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/shareInk`)) === true && (await gstate(C.page))?.canWrite === true, 6000)
    await penLine(C, [700, 950], [1200, 950])
    const cWrote = await waitFor(async () => Object.keys(await layerOf(room, 'g01', 'u10803')).length === 1, 6000)
    check('5. 허용 켬 → C가 쓴 선이 gink/…/g01/m1/p001/u10803에 남고, C가 쓴 사람 목록에 오른다', inkOn && cWrote && (await admin('GET', `group/${room}/${ACT}/authors/g01/u10803`)) === true)
    check('5. A의 화면에 C의 선이 보인다', await waitFor(async () => (await gstate(A.page)).strokes === aStrokes + 1, 6000))
    // 허용 켬: 모둠원이 아닌 C도 커서를 쓰고 B에게 보인다 (share === g)
    const cHold = holdPen(C, toScreen(gc, 900, 500), 2500)
    check('5. 허용 켬: C의 커서가 B에게 "3번 학생03"으로 보인다', await waitFor(async () => (await tagAt(B.page, '[data-group-cursor="u10803"]'))?.text === '3번 학생03', 2400))
    await cHold
    // A의 페이지를 닫으면 끊길 때 지우기로 A의 커서가 사라진다
    const ga2 = await geo(A.page)
    const aHold = holdPen(A, toScreen(ga2, 900, 600), 4000)
    const aCur = await waitFor(async () => typeof (await admin('GET', `gcur/${room}/${ACT}/g01/u10801`)) === 'string', 3000)
    await A.page.close() // 펜이 떠 있는 채로 닫는다: 화면이 지우지 못하고, 서버의 "끊기면 지우기"가 지운다
    await aHold
    check('1. A의 페이지를 닫으면 DB의 gcur/…/g01/u10801이 사라진다', aCur && (await waitFor(async () => (await admin('GET', `gcur/${room}/${ACT}/g01/u10801`)) === null, 10000)))
    await tp.click('[data-share-ink]')
    await waitFor(async () => (await gstate(C.page))?.canWrite === false, 6000)
    await penLine(C, [700, 1000], [1200, 1000])
    await sleep(800)
    check('5. 허용 끔 → C는 다시 쓸 수 없다', Object.keys(await layerOf(room, 'g01', 'u10803')).length === 1 && (await gstate(C.page)).canWrite === false)

    // ── 6. [뒤로 가기] → 공유 끝, 학생은 수업 판, TV는 보통 판 ──
    await tp.click('[data-group-back]')
    const stopped = await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/share`)) === null && (await admin('GET', `live/${room}/group`)) === null, 6000)
    const studentsBack = await waitFor(async () => {
      for (const env of [B, C]) if ((await count(env.page, '[data-group-student]')) !== 0 || (await lessonBoards(env.page)) !== 1) return false
      return true
    }, 10000)
    check('6. [뒤로 가기] → 공유가 끝나고 B·C는 수업 판으로', stopped && studentsBack)
    check('6. 교사는 결과 격자로', await waitFor(async () => (await count(tp, '[data-group-board]')) === 0 && (await count(tp, '[data-group-stage="done"]')) === 1, 5000))
    check('6. TV는 공유 판 대신 보통 판', await waitFor(async () => (await count(tv.page, '[data-tv-share-pill]')) === 0 && (await count(tv.page, '[data-tv-group-grid]')) === 0 && (await count(tv.page, '[data-tv-root]')) === 1, 8000))
    // 뒤로 가기 몸짓도 공유를 끝낸다
    await tp.click('[data-group-card="g02"]')
    await tp.click('[data-group-share]')
    await groupReady(tp, 'g02')
    // 학생의 모둠 판(공유 판)에서 뒤로 가기: 저장되지 않은 필기가 없으면 묻지 않고 한 번에 수업 화면을 나간다 (죽은 기록 칸이 없다)
    await groupReady(C.page, 'g02')
    const cUrl = C.page.url()
    await C.page.evaluate(() => window.history.back())
    check('리뷰 4. 학생 모둠 판에서 뒤로 가기 한 번 → 묻는 창 없이 수업 화면을 나간다',
      await waitFor(async () => C.page.url() !== cUrl || (await count(C.page, '[data-group-board]')) === 0, 5000), C.page.url())
    await tp.evaluate(() => window.history.back())
    check('6. 공유 중 뒤로 가기 몸짓 → 공유가 끝나고 결과 격자', await waitFor(async () => (await admin('GET', `group/${room}/${ACT}/share`)) === null && (await count(tp, '[data-group-stage="done"]')) === 1, 6000))

    const errors = [teacher, A, B, C, tv].flatMap((env) => env.errors)
    check('9. 콘솔 오류 없음', errors.length === 0, errors.slice(0, 4).join(' / '))
  } finally {
    await browser.close()
    report('모둠 실시간') // 도중에 멈춰도 그때까지의 결과를 찍는다
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
