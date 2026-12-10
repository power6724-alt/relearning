// 모둠 수업 시험 (docs/board-design.md 22.5): 크롬 창 여섯(교사, 학생 셋, 게스트 둘)과 Firebase 에뮬레이터.
// 다섯 명 반(둘은 들어오지 않는다) + 게스트 → "+ 자료 추가 → 모둠/발표 수업" 설정(랜덤·이름순·칩 옮기기) → 저장 → 학생 "준비" 카드
// → [시작하기] → 학생마다 자기 모둠 카드, 교사 자료 잠금 → 늦은 게스트 넣기 → 쓰기 멈춤 → [모둠 종료] → [이어하기] → 구성 저장·불러오기.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/group.mjs"
// 이름은 모두 가짜다(학생01, 가나다). 실제 명단은 시험에 넣지 않는다.
import { encodeStroke } from '../../src/board/ink/codec.js'
import { admin, adminPatch, seedClass } from '../rtdb/kit.js'
import { BASE_URL, createChecker, materialDrawer, launch, newTabletContext, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const shot = (page, name) => (process.env.RL_SHOTS ? page.screenshot({ path: `${process.env.RL_SHOTS}/${name}.png` }).catch(() => {}) : null)
const RUN = Math.random().toString(36).slice(2, 8)
const GUEST_KEY = 'grpkey234567'
const STUDENTS = { u10801: '학생01', u10802: '학생02', u10803: '학생03', u10804: '학생04', u10805: '학생05' }
const stroke = (y) => encodeStroke({ kind: 'p', color: 0xff971e, width: 24 * 32, dash: 0, pressure: false }, [600 * 32, y * 32, 0.5, 1300 * 32, y * 32, 0.5], 2)

async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(80)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const text = (page, sel) => page.locator(sel).first().textContent().then((t) => (t ?? '').trim(), () => '')
const chipsOf = (page, g) => page.locator(`[data-group-setup] [data-group="${g}"] [data-chip]`).evaluateAll((els) => els.map((el) => el.getAttribute('data-chip')))
const strokes = (page) => page.evaluate(() => window.__board?.engine.getDebugStats().scene.strokes ?? -1)
/** 모둠 칸의 빈 자리(왼쪽 아래)를 누른다: 칩 위를 누르면 칩을 집는 것이 된다 */
async function tapGroup(page, g) {
  const box = await page.locator(`[data-group-setup] [data-group="${g}"]`).boundingBox()
  await page.mouse.click(box.x + 8, box.y + box.height - 8)
}

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  const page = await context.newPage()
  // 수업을 끝내는 순간 학생의 접속 기록 쓰기가 한 번 거절될 수 있다(화면이 닫히기 직전). 해롭지 않다
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed', 'willReadFrequently', 'set at /presence/'] })
  return { context, page, errors, label }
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
async function enterGuest(env, room, name, { board = true } = {}) {
  await env.page.goto(`${BASE_URL}/g/${room}?k=${GUEST_KEY}&emu=1&debug=1`)
  await env.page.waitForSelector('[data-guest-screen="form"]', { timeout: 15000 })
  await env.page.fill('[data-guest-name]', name)
  await env.page.click('[data-guest-submit]:not([disabled])')
  // 모둠 활동 중이면 수업 판 대신 모둠 화면이 뜬다
  if (board) await boardReady(env, 'student')
  else await env.page.waitForSelector('[data-group-student]', { timeout: 20000 })
  let uid = null
  await waitFor(async () => {
    const guests = (await admin('GET', `guests/${room}`)) ?? {}
    uid = Object.keys(guests).find((key) => guests[key]?.name === name) ?? null
    return uid !== null
  })
  return `g${uid}`
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/group.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사')
    const s1 = await newEnv(browser, '학생1')
    const s2 = await newEnv(browser, '학생2')
    const s3 = await newEnv(browser, '학생3')
    const guest = await newEnv(browser, '게스트')
    const late = await newEnv(browser, '늦은 게스트')
    const tp = teacher.page

    // ── 준비: 교사 로그인 → 다섯 명 반 → 수업 열기 → 학생 셋·게스트 입장 → 학생1의 필기 하나 ──
    await tp.goto(`${BASE_URL}/t?emu=1&as=group${RUN}`)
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
    await enterClass(s1, classId, 1, '1111')
    await enterClass(s2, classId, 2, '2222')
    await enterClass(s3, classId, 3, '3333')
    const gWho = await enterGuest(guest, room, '가나다')
    await adminPatch({ [`ink/${room}/s/m1/p001/u10801/-Grp${RUN}0000000001`]: stroke(400) })
    check('준비: 학생1의 화면에 자기 필기 하나', await waitFor(async () => (await strokes(s1.page)) >= 1))
    // 교사 화면이 게스트를 접속 중으로 볼 때까지 (설정의 사람 = 명단 + 지금 들어와 있는 게스트)
    await waitFor(async () => (await admin('GET', `presence/${room}/${gWho}`)) !== null, 8000)
    await sleep(2500)

    // ── 1. "+ 자료 추가 → 모둠/발표 수업": 명단 다섯 + 게스트, 2모둠 랜덤 3/3, 이름순, 칩 옮기기, 저장 ──
    await tp.click('button:has-text("자료 추가")')
    await tp.click('[data-add-group]')
    await tp.waitForSelector('[data-group-setup="new"]', { timeout: 10000 })
    const all = await tp.locator('[data-group-setup] [data-chip]').evaluateAll((els) => els.map((el) => el.getAttribute('data-chip')).sort())
    const want = [...Object.keys(STUDENTS), gWho].sort()
    check('1. 설정 창에 명단 다섯(접속하지 않은 둘 포함)과 게스트가 있다', JSON.stringify(all) === JSON.stringify(want), JSON.stringify(all))
    const topic = await tp.inputValue('[data-group-topic-input]')
    check('1. 처음 값: 2모둠 · 랜덤 · 주제가 비어 있지 않다', (await tp.inputValue('[data-group-count]')) === '2' && (await count(tp, '[data-compose="random"][aria-pressed="true"]')) === 1 && topic.length > 0, topic)
    check('1. 랜덤 2모둠은 3명 / 3명', (await chipsOf(tp, 'g01')).length === 3 && (await chipsOf(tp, 'g02')).length === 3)
    await tp.click('[data-compose="name"]')
    const byName = [(await chipsOf(tp, 'g01')).sort(), (await chipsOf(tp, 'g02')).sort()]
    check('1. 이름순: 1모둠 = 가나다(게스트)·학생01·학생02, 2모둠 = 학생03·04·05',
      JSON.stringify(byName) === JSON.stringify([[gWho, 'u10801', 'u10802'].sort(), ['u10803', 'u10804', 'u10805']]), JSON.stringify(byName))
    await tp.click('[data-group-setup] [data-chip="u10803"]')
    const pickedOn = (await count(tp, '[data-chip="u10803"][aria-pressed="true"]')) === 1
    await tapGroup(tp, 'g01')
    const moved = [await chipsOf(tp, 'g01'), await chipsOf(tp, 'g02')]
    check('1. 칩을 눌러 집고(밝게) 1모둠을 누르면 옮겨진다 (4명 / 2명, 구성은 "직접")',
      pickedOn && moved[0].includes('u10803') && moved[0].length === 4 && moved[1].length === 2 && (await count(tp, '[data-compose="manual"][aria-pressed="true"]')) === 1, JSON.stringify(moved))
    await shot(tp, 'group-setup')
    await tp.fill('[data-group-topic-input]', '모둠 토의')
    await tp.click('[data-group-save]')
    const closed = await waitFor(async () => (await count(tp, '[data-group-setup]')) === 0, 8000)
    const act = await tp.evaluate(() => window.__board.engine.getState().materialId)
    const card = `[data-material-card="${act}"][data-material-kind="group"]` // 자료함 서랍 안의 카드
    await materialDrawer(tp)
    const cardOk = await waitFor(async () => (await text(tp, `${card} [data-group-badge]`)) === '2모둠' && (await text(tp, `${card} [data-group-tag]`)) === '준비 중')
    const g = await admin('GET', `group/${room}/${act}`)
    const who = g?.who ?? {}
    check('1. 저장 → 창이 닫히고 자료함에 모둠 카드("2모둠", 준비 중)', closed && cardOk && (await text(tp, `[data-material="${act}"]`)).includes('준비 중'), act)
    await materialDrawer(tp, false)
    check('1. DB: cfg(2모둠·직접·단일), who 여섯 명, 게스트의 nick, 두 모둠의 mats(화이트보드), state ready',
      JSON.parse(g?.cfg ?? '{}').n === 2 && JSON.parse(g.cfg).t === '모둠 토의' && Object.keys(who).length === 6 && who.u10803 === 'g01' && who.u10804 === 'g02' &&
        g.nick?.[gWho] === '가나다' && JSON.parse(g.mats?.g01?.m1 ?? '{}').k === 'w' && JSON.parse(g.mats?.g02?.m1 ?? '{}').k === 'w' && g.state === 'ready', JSON.stringify(g))
    check('1. 판 자리에 모둠 화면(시작 전): 카드 둘, "모둠/발표 수업을 시작해 주세요."', await waitFor(async () => (await count(tp, '[data-group-stage="ready"] [data-group-card]')) === 2) &&
      (await text(tp, '[data-group-card="g01"]')).includes('모둠/발표 수업을 시작해 주세요.'), `${await count(tp, '[data-group-stage]')} ${await tp.locator('[data-group-stage]').first().getAttribute('data-group-stage').catch(() => '')}`)
    await shot(tp, 'group-ready')

    // ── 2. 학생: 선생님이 그 자료를 보는 동안 "모둠 수업을 준비하고 있어요" ──
    const waitCards = await waitFor(async () => {
      for (const env of [s1, guest]) if ((await count(env.page, '[data-group-wait="ready"]')) !== 1) return false
      return true
    }, 8000)
    check('2. 학생·게스트의 판 자리에 "모둠 수업을 준비하고 있어요"', waitCards && (await text(s1.page, '[data-group-wait]')).includes('모둠 수업을 준비하고 있어요'))

    // ── 3. [시작하기] → run, live.group, 시계, 학생마다 자기 모둠 카드, 교사 자료 잠금 ──
    await tp.click('[data-group-start]')
    const started = await waitFor(async () => (await admin('GET', `group/${room}/${act}/state`)) === 'run' && (await admin('GET', `live/${room}/group`)) === act)
    const clock1 = await text(tp, '[data-group-clock]')
    await sleep(2200)
    const clock2 = await text(tp, '[data-group-clock]')
    check('3. [시작하기] → state run, live/{방}/group, 위 막대의 시계가 간다', started && /^\d\d:\d\d$/.test(clock1) && clock1 !== clock2, `${clock1} → ${clock2}`)
    const mineOk = await waitFor(async () =>
      (await count(s1.page, '[data-group-mine="g01"]')) === 1 && (await count(s2.page, '[data-group-mine="g01"]')) === 1 &&
      (await count(s3.page, '[data-group-mine="g01"]')) === 1 && (await count(guest.page, '[data-group-mine="g01"]')) === 1, 10000)
    // 모둠 판(3B2)도 판서 화면을 끼워 쓰므로, 모둠 판 밖의 판서 화면(수업 판)이 없는지 본다
    const lessonBoards = await s1.page.locator('[data-board-root]').evaluateAll((els) => els.filter((el) => !el.closest('[data-group-board]')).length)
    check('3. 학생 셋과 게스트가 수업 판 대신 자기 모둠 판(1모둠)', mineOk && lessonBoards === 0 && (await count(s1.page, '[data-group-student]')) === 1)
    await s1.page.click('[data-group-mine] [data-group-panel-toggle]') // 모둠원 목록은 처음에 접혀 있다
    await guest.page.click('[data-group-mine] [data-group-panel-toggle]')
    const names1 = await s1.page.locator('[data-group-mine] [data-member]').allTextContents()
    const namesG = await guest.page.locator('[data-group-mine] [data-member]').allTextContents()
    check('3. 학생은 명단에서 이름을, 게스트 화면은 학생을 "n번"으로, 게스트 이름은 nick으로',
      JSON.stringify(names1) === JSON.stringify(['학생01', '학생02', '학생03', '가나다']) && JSON.stringify(namesG) === JSON.stringify(['1번', '2번', '3번', '가나다']), `${names1} / ${namesG}`)
    await shot(guest.page, 'group-student')
    await tp.click('[data-material="m1"]')
    const toast = await waitFor(async () => (await text(tp, '[data-toast]')).includes('모둠 수업 중에는 다른 자료로 갈 수 없어요'), 3000)
    check('3. 진행 중에는 다른 자료를 누르면 알림만 뜨고 그대로', toast && (await tp.evaluate(() => window.__board.engine.getState().materialId)) === act)
    await tp.click('button:has-text("자료 추가")')
    check('3. "+ 자료 추가"도 열리지 않는다', (await count(tp, '[data-add-group]')) === 0)
    await shot(tp, 'group-run')

    // ── 4. 늦은 게스트 → "모둠이 정해지지 않았어요" → [모둠 수정]으로 넣으면 바뀐다. 이미 있는 학생은 옮기지 못한다 ──
    const lateWho = await enterGuest(late, room, '라마바', { board: false })
    check('4. 늦게 온 게스트: "모둠이 정해지지 않았어요. 선생님께 알려 주세요."', await waitFor(async () => (await count(late.page, '[data-group-none]')) === 1, 10000))
    await waitFor(async () => (await admin('GET', `presence/${room}/${lateWho}`)) !== null, 8000)
    await sleep(2500)
    await tp.click('[data-group-edit]')
    await tp.waitForSelector('[data-group-setup="edit"]', { timeout: 8000 })
    check('4. 진행 중의 설정: 한 줄 안내, 설정은 잠김, 늦은 게스트는 "모둠 없음"에',
      (await count(tp, '[data-group-running]')) === 1 && (await tp.locator('[data-group-count]').isDisabled()) && (await count(tp, `[data-group="none"] [data-chip="${lateWho}"]`)) === 1)
    await tp.click('[data-group-setup] [data-chip="u10801"]')
    check('4. 이미 모둠에 있는 학생을 옮기려 하면 거절 안내', (await text(tp, '[data-group-setup-error]')).includes('진행 중일 때는 모둠을 옮길 수 없어요'))
    await tp.click(`[data-group-setup] [data-chip="${lateWho}"]`)
    await tapGroup(tp, 'g02')
    await tp.click('[data-group-save]')
    await waitFor(async () => (await count(tp, '[data-group-setup]')) === 0, 8000)
    check('4. 저장 → 늦은 게스트의 화면이 2모둠 카드로 바뀐다', await waitFor(async () => (await count(late.page, '[data-group-mine="g02"]')) === 1, 8000) &&
      (await admin('GET', `group/${room}/${act}/nick/${lateWho}`)) === '라마바')

    // ── 5. [모두 쓰기 멈춤] → 모든 allowInk false. 카드의 스위치로 한 모둠만 풀기 ──
    await tp.click('[data-pause-all]')
    const pausedAll = await waitFor(async () => {
      const live = (await admin('GET', `group/${room}/${act}/live`)) ?? {}
      return live.g01?.allowInk === false && live.g02?.allowInk === false
    })
    await tp.click('[data-pause="g01"]')
    const oneBack = await waitFor(async () => {
      const live = (await admin('GET', `group/${room}/${act}/live`)) ?? {}
      return live.g01?.allowInk === true && live.g02?.allowInk === false
    })
    check('5. [모두 쓰기 멈춤] → 두 모둠 모두 멈춤, 1모둠 스위치 → 1모둠만 풀림', pausedAll && oneBack && (await count(tp, '[data-pause="g02"][aria-checked="true"]')) === 1)

    // ── 6. [모둠 종료] → done, live.group 없음, 학생은 수업 판으로(필기 그대로), 카드는 종료됨 ──
    await tp.click('[data-group-end]')
    const ended = await waitFor(async () => (await admin('GET', `group/${room}/${act}/state`)) === 'done' && (await admin('GET', `live/${room}/group`)) === null)
    const back = await waitFor(async () => (await count(s1.page, '[data-board-root][data-role="student"]')) === 1 && (await count(s1.page, '[data-group-student]')) === 0 && (await count(guest.page, '[data-board-root]')) === 1, 10000)
    check('6. [모둠 종료] → state done, live/{방}/group 지움, 학생·게스트는 수업 판으로', ended && back)
    await materialDrawer(tp)
    check('6. 자료 카드 "종료됨", 판 자리는 결과(End)와 [이어하기]', await waitFor(async () => (await text(tp, `${card} [data-group-tag]`)) === '종료됨') &&
      (await count(tp, '[data-group-stage="done"] [data-group-resume]')) === 1 && (await count(tp, '[data-group-thumb]')) === 2)
    await materialDrawer(tp, false)
    check('6. 학생 판 자리에는 "모둠 활동이 끝났어요"', await waitFor(async () => (await count(s1.page, '[data-group-wait="done"]')) === 1, 6000))
    await tp.click('[data-material="m1"]')
    check('6. 잠금이 풀려 교사가 화이트보드로 가면, 학생1의 앞서 쓴 필기가 그대로 보인다', await waitFor(async () => (await strokes(s1.page)) >= 1, 8000))

    // ── 7. [이어하기] → 다시 진행 중. 다시 끝내기 ──
    await tp.click(`[data-material="${act}"]`)
    await tp.click('[data-group-resume]')
    const resumed = await waitFor(async () => (await admin('GET', `group/${room}/${act}/state`)) === 'run' && (await admin('GET', `live/${room}/group`)) === act)
    check('7. [이어하기] → 다시 진행 중, 학생은 다시 모둠 카드', resumed && (await waitFor(async () => (await count(s2.page, '[data-group-mine="g01"]')) === 1, 8000)))
    await tp.click('[data-group-end]')
    check('7. 다시 [모둠 종료]', await waitFor(async () => (await admin('GET', `group/${room}/${act}/state`)) === 'done'))

    // ── 8. 구성 저장 "가 구성" → 3모둠으로 바꾸기 → 불러오기 → 저장한 편성·모둠 수가 돌아온다 → 지우기 ──
    await tp.click('[data-group-edit]')
    await tp.waitForSelector('[data-group-setup="edit"]', { timeout: 8000 })
    const savedGroups = { g01: await chipsOf(tp, 'g01'), g02: await chipsOf(tp, 'g02') }
    await tp.click('[data-team-save]')
    await tp.fill('[data-team-name]', '가 구성')
    await tp.click('[data-team-save-ok]')
    let teamId = null
    const teamSaved = await waitFor(async () => {
      const teams = (await admin('GET', `teams/${classId}`)) ?? {}
      teamId = Object.keys(teams)[0] ?? null
      return teamId !== null && teams[teamId].name === '가 구성' && teams[teamId].n === 2
    })
    check('8. [구성 저장] "가 구성" → teams/{반}에 저장(2모둠, 학생만)', teamSaved && Object.keys((await admin('GET', `teams/${classId}/${teamId}/who`)) ?? {}).every((k) => k.startsWith('u')))
    await tp.selectOption('[data-group-count]', '3')
    check('8. 3모둠으로 바꾸면 칸이 셋', (await count(tp, '[data-group-setup] [data-group^="g0"]')) === 3)
    await tp.click('[data-team-load]')
    await tp.waitForSelector(`[data-team="${teamId}"]`, { timeout: 5000 })
    await tp.click(`[data-team-apply="${teamId}"]`)
    const loaded = { g01: await chipsOf(tp, 'g01'), g02: await chipsOf(tp, 'g02') }
    const studentsOnly = (list) => list.filter((w) => w.startsWith('u'))
    check('8. [구성 불러오기] → 2모둠, 학생들은 저장한 모둠으로',
      (await tp.inputValue('[data-group-count]')) === '2' && (await count(tp, '[data-group-setup] [data-group^="g0"]')) === 2 &&
        JSON.stringify(studentsOnly(loaded.g01)) === JSON.stringify(studentsOnly(savedGroups.g01)) && JSON.stringify(studentsOnly(loaded.g02)) === JSON.stringify(studentsOnly(savedGroups.g02)), `${JSON.stringify(savedGroups)} → ${JSON.stringify(loaded)}`)
    await tp.click('[data-team-load]')
    await tp.waitForSelector(`[data-team-delete="${teamId}"]`, { timeout: 5000 })
    await tp.click(`[data-team-delete="${teamId}"]`)
    await tp.click('[data-dialog-ok]')
    check('8. 구성 지우기 (묻고 지운다)', await waitFor(async () => (await admin('GET', `teams/${classId}`)) === null))
    await tp.click('[data-group-close]')
    await tp.click('[data-dialog-ok]')
    check('8. 바꾼 채 닫으면 묻고 닫는다', await waitFor(async () => (await count(tp, '[data-group-setup]')) === 0, 4000))

    const errors = [teacher, s1, s2, s3, guest, late].flatMap((env) => env.errors)
    check('9. 콘솔 오류 없음', errors.length === 0, errors.slice(0, 4).join(' / '))
  } finally {
    await browser.close()
  }
  report('모둠 수업')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
