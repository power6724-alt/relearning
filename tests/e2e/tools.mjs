// 수업 도구 시험 (docs/board-design.md 23장): 크롬 창 셋(선생님 태블릿, 같은 계정의 노트북 = TV, 학생)과 Firebase 에뮬레이터.
// ⋯ 메뉴 → 타이머(TV에 크게, 학생에는 없음, 일시정지, 끝, 리셋) → 초시계 → 집중벨(학생 화면이 덮이고 쓰지 못한다)
// → 학생 뽑기(빼기, 중복 없이 이어 뽑기, 순서, 중복 허용, 새로고침) → 학생 섞기(지나간 카드만) → 모둠 활동 중 집중벨 → 수업 끝.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/tools.mjs"
// 이름은 모두 가짜다(학생01). 화면을 그림으로 남기려면 RL_SHOTS=폴더
import path from 'node:path'
import { admin, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { BASE_URL, createChecker, lessonMenu, fingerDrag, launch, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const NAME = `tools${Math.random().toString(36).slice(2, 8)}`
const LONG = 'LONGFAMILYNAMETEST GIVENNAMETEST'
const STUDENTS = { ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`u1080${i + 1}`, `학생0${i + 1}`])), u10806: LONG } // 6번은 긴 이름

async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true
    await sleep(50)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const has = (page, sel, ms = 6000) => page.waitForSelector(sel, { timeout: ms }).then(() => true, () => false)
const gone = (page, sel, ms = 6000) => waitFor(async () => (await count(page, sel)) === 0, ms)
const text = (page, sel) => page.locator(sel).first().textContent({ timeout: 2000 }).catch(() => '')
const strokes = (page) => page.evaluate(() => window.__board.engine.getDebugStats().scene.strokes)
const seconds = (t) => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1])
const names = (page) => page.$$eval('[data-card][data-open="1"]', (els) => els.map((el) => [...el.children].map((c) => c.textContent).join(' ')))

async function shot(page, name) {
  if (process.env.RL_SHOTS) await page.screenshot({ path: path.join(process.env.RL_SHOTS, `${name}.png`) })
}

async function newEnv(browser, label, { tablet = true } = {}) {
  const context = tablet ? await newTabletContext(browser) : await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'ko-KR' })
  // 낸 소리를 센다 (시험 크롬에서도 실제로 소리를 만들었는지)
  await context.addInitScript(() => {
    window.__notes = 0
    const start = OscillatorNode.prototype.start
    OscillatorNode.prototype.start = function (...args) {
      window.__notes++
      return start.apply(this, args)
    }
  })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed', 'set at /presence/', 'AudioContext was not allowed to start'] })
  return { context, page, cdp, errors, label }
}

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
}

async function pickTool(page, id) {
  await page.click('[data-tools-button]')
  await page.click(`[data-tools-menu] [data-tool="${id}"]`)
}

/** 학생 화면 가운데에 펜으로 긋는다 */
async function studentWrites(S) {
  const r = await S.page.evaluate(() => document.querySelector('[data-live-canvas]').getBoundingClientRect().toJSON())
  const y = r.y + r.height / 2
  await penStroke(S.cdp, Array.from({ length: 12 }, (_, i) => ({ x: r.x + r.width / 2 - 100 + i * 15, y })))
  await sleep(400)
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/tools.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const A = await newEnv(browser, '선생님 태블릿')
    const B = await newEnv(browser, '노트북(TV)', { tablet: false })
    const S = await newEnv(browser, '학생')
    const uid = await signIn(A)
    await admin('PUT', `teachers/${uid}`, true)
    await admin('PUT', `mine/${uid}/join`, joinCode())
    const classId = await seedClass(uid, { students: STUDENTS, pins: { u10801: '1111' } })
    const room = await seedLesson(uid, classId)
    await A.page.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await boardReady(A.page, '[data-board-root][data-role="teacher"]')
    await S.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
    await S.page.fill('[data-entry-number]', '1')
    await S.page.fill('[data-entry-pin]', '1111')
    await S.page.click('[data-entry-submit]')
    await boardReady(S.page, '[data-board-root][data-role="student"]')
    await signIn(B)
    await B.page.goto(`${BASE_URL}/t/${room}/tv?emu=1`)
    await boardReady(B.page, '[data-tv-root]')
    await B.page.mouse.click(300, 300) // 노트북에서 화면을 한 번 누르면 소리를 낼 수 있다

    // ── 1. ⋯ 메뉴와 타이머 ──
    await A.page.click('[data-tools-button]')
    const menu = await A.page.$$eval('[data-tools-menu] [data-tool]', (els) => els.map((el) => el.textContent).join(','))
    check('⋯ 메뉴: 타이머·초시계·집중벨·학생 뽑기·학생 섞기', menu === '타이머,초시계,집중벨,학생 뽑기,학생 섞기', menu)
    await shot(A.page, '01-menu')
    await A.page.keyboard.press('Escape')
    check('Escape로 메뉴가 닫힌다', await gone(A.page, '[data-tools-menu]'))
    await pickTool(A.page, 'timer')
    const first = [await A.page.inputValue('[data-number="min"]'), await A.page.inputValue('[data-number="sec"]')].join(':')
    await A.page.click('[data-up="min"]')
    await A.page.click('[data-down="sec"]')
    const stepped = [await A.page.inputValue('[data-number="min"]'), await A.page.inputValue('[data-number="sec"]')].join(':')
    check('타이머는 5분부터, ▲▼로 바꾼다', first === '5:0' && stepped === '6:59', `${first} → ${stepped}`)
    check('맞추는 동안에는 TV에 뜨지 않는다', (await count(B.page, '[data-tv-timer]')) === 0)
    await A.page.fill('[data-number="min"]', '2')
    await A.page.fill('[data-number="sec"]', '0')
    await shot(A.page, '02-timer-set')
    await A.page.click('[data-timer-start]')
    const onTv = await has(B.page, '[data-tv-timer="run"]')
    await sleep(1500)
    const [ta, tb] = [await text(A.page, '[data-timer-text]'), await text(B.page, '[data-tv-timer-text]')]
    const box = await B.page.locator('[data-tv-timer]').boundingBox()
    check('시작하면 TV에 크게 뜨고 초가 같다', onTv && Math.abs(seconds(ta) - seconds(tb)) <= 1 && seconds(tb) <= 119 && seconds(tb) >= 110 && box.height > 90, `${ta} / ${tb} · 높이 ${Math.round(box.height)}`)
    check('학생 화면에는 아무것도 뜨지 않는다', (await count(S.page, '[data-tv-timer], [data-timer-window], [data-pick-stage], [data-bell-cover]')) === 0)
    await shot(A.page, '03-timer-run')
    await shot(B.page, '03-timer-tv')

    // 타이머 창을 손가락으로 끌어 옮긴다. 판서는 그대로 된다
    const w0 = await A.page.locator('[data-timer-window]').boundingBox()
    await fingerDrag(A.cdp, { x: w0.x + 60, y: w0.y + 20 }, { x: w0.x - 240, y: w0.y + 220 })
    const w1 = await A.page.locator('[data-timer-window]').boundingBox()
    check('타이머 창을 손가락으로 끌어 옮긴다', Math.abs(w1.x - (w0.x - 300)) < 4 && Math.abs(w1.y - (w0.y + 200)) < 4, `${JSON.stringify(w0)} → ${JSON.stringify(w1)}`)
    await B.page.mouse.move(box.x + 30, box.y + 30)
    await B.page.mouse.down()
    await B.page.mouse.move(box.x - 270, box.y + 130, { steps: 5 })
    await B.page.mouse.up()
    const box2 = await B.page.locator('[data-tv-timer]').boundingBox()
    check('TV의 타이머도 마우스로 옮긴다', Math.abs(box2.x - (box.x - 300)) < 4 && Math.abs(box2.y - (box.y + 100)) < 4)

    await A.page.click('[data-timer-pause]')
    await has(B.page, '[data-tv-timer="pause"]')
    const p1 = await text(B.page, '[data-tv-timer-text]')
    await sleep(1300)
    check('일시정지하면 TV도 멈춘다', p1 === (await text(B.page, '[data-tv-timer-text]')) && (await text(B.page, '[data-tv-timer]')).includes('일시정지'), p1)
    await A.page.click('[data-timer-pause]')
    check('[계속]이면 멈춘 데서 이어 간다', (await has(B.page, '[data-tv-timer="run"]')) && Math.abs(seconds(await text(B.page, '[data-tv-timer-text]')) - seconds(p1)) <= 2)
    await A.page.reload()
    await boardReady(A.page, '[data-board-root][data-role="teacher"]')
    check('선생님이 새로고침해도 타이머가 이어진다', (await has(A.page, '[data-timer-window="run"]')) && Math.abs(seconds(await text(A.page, '[data-timer-text]')) - seconds(await text(B.page, '[data-tv-timer-text]'))) <= 1)
    await A.page.click('[data-timer-reset]')
    check('[리셋하기] → 맞추는 화면, TV에서 사라진다. 지난번 시간을 기억한다', (await gone(B.page, '[data-tv-timer]')) && (await has(A.page, '[data-timer-window="set"]')) && (await A.page.inputValue('[data-number="min"]')) === '2')
    await A.page.fill('[data-number="min"]', '0')
    await A.page.fill('[data-number="sec"]', '3')
    const notes0 = await B.page.evaluate(() => window.__notes)
    await A.page.click('[data-timer-start]')
    const ended = (await has(A.page, '[data-timer-window="end"]')) && (await has(B.page, '[data-tv-timer="end"]'))
    await sleep(200)
    const heard = [await A.page.evaluate(() => window.__notes), (await B.page.evaluate(() => window.__notes)) - notes0]
    check('시간이 다 되면 선생님과 TV에 "시간이 다 됐어요"와 소리', ended && (await text(B.page, '[data-tv-timer]')) === '00:00시간이 다 됐어요' && heard.every((n) => n > 10), `${await text(B.page, '[data-tv-timer]')} 소리 ${heard}`)
    await shot(B.page, '04-timer-end-tv')
    await A.page.click('[data-timer-window] [data-window-close]')
    check('타이머를 닫으면 TV에서도 사라지고 DB에 남지 않는다', (await gone(B.page, '[data-tv-timer]')) && (await admin('GET', `live/${room}/timer`)) === null)

    // ── 2. 초시계 ──
    await pickTool(A.page, 'watch')
    await A.page.click('[data-watch-start]')
    await has(B.page, '[data-tv-watch="run"]')
    await sleep(1200)
    await A.page.click('[data-watch-pause]')
    await has(B.page, '[data-tv-watch="pause"]')
    const [sa, sb] = [await text(A.page, '[data-watch-text]'), await text(B.page, '[data-tv-watch-text]')]
    check('초시계: 시작·일시정지, TV와 같은 시간', sa === sb && /^00:0[1-4]\.\d$/.test(sa), `${sa} / ${sb}`)
    await A.page.click('[data-watch-window] [data-window-close]')
    check('초시계를 닫으면 TV에서도 사라진다', await gone(B.page, '[data-tv-watch]'))

    // ── 3. 집중벨 ──
    await studentWrites(S)
    const before = await strokes(S.page)
    await pickTool(A.page, 'bell')
    const bellNotes = await B.page.evaluate(() => window.__notes)
    await A.page.click('[data-bell-start]')
    const covered = await has(S.page, '[data-bell-cover]')
    await studentWrites(S)
    const cover = await S.page.locator('[data-bell-cover]').boundingBox()
    const vp = S.page.viewportSize()
    check('집중벨: 학생 화면 전체가 "선생님을 주목해 주세요."로 덮이고 쓰지 못한다', covered && before === 1 && (await strokes(S.page)) === 1 && (await text(S.page, '[data-bell-cover]')) === '선생님을 주목해 주세요.' && cover.width === vp.width && cover.height === vp.height, `선 ${before} → ${await strokes(S.page)}`)
    check('집중벨: 종소리는 TV에서, 학생 화면에서는 나지 않는다. TV는 덮지 않는다', (await B.page.evaluate(() => window.__notes)) > bellNotes && (await S.page.evaluate(() => window.__notes)) === 0 && (await count(B.page, '[data-bell-cover]')) === 0)
    await shot(S.page, '05-bell-student')
    await shot(A.page, '05-bell-teacher')
    await S.page.reload()
    check('학생이 새로고침해도 계속 덮여 있다', await has(S.page, '[data-bell-cover]', 15000))
    await A.page.click('[data-bell-stop]')
    check('[집중벨 종료] → 학생 화면이 돌아온다', (await gone(S.page, '[data-bell-cover]')) && (await gone(A.page, '[data-bell-window]')))
    await boardReady(S.page, '[data-board-root][data-role="student"]')
    await studentWrites(S)
    check('다시 쓸 수 있다', (await strokes(S.page)) === 2, String(await strokes(S.page)))

    // ── 4. 학생 뽑기: 빼기, 중복 없이 이어 뽑기, 순서 ──
    await pickTool(A.page, 'pick')
    await A.page.click('[data-only-online]')
    const online = await A.page.getAttribute('[data-chosen]', 'data-chosen')
    await A.page.click('[data-all-on]')
    await A.page.click('[data-person="u10803"]') // 3번을 뺀다
    check('[접속한 학생만]은 한 명, 이름을 누르면 빠진다 (6명 중 5명)', online === '1' && (await A.page.getAttribute('[data-chosen]', 'data-chosen')) === '5' && (await A.page.getAttribute('[data-person="u10803"]', 'data-out')) === '1', online)
    await A.page.click('[data-count-up]')
    await A.page.click('[data-count-up]')
    await shot(A.page, '06-pick-setup')
    check('설정하는 동안 학생·TV에는 뜨지 않는다', (await count(S.page, '[data-pick-stage]')) + (await count(B.page, '[data-pick-stage]')) === 0)
    await A.page.click('[data-setup-start]')
    const waiting = (await has(S.page, '[data-pick-stage="pick"][data-pick-phase="wait"]')) && (await has(B.page, '[data-pick-stage="pick"][data-pick-phase="wait"]'))
    check('[시작하기] → 학생·TV에도 물음표 카드 3장 "5명 중 3명을 뽑습니다"', waiting && (await count(S.page, '[data-card]')) === 3 && (await text(S.page, '[data-pick-stage] h2')) === '5명 중 3명을 뽑습니다' && (await count(S.page, '[data-pick-stage] button')) === 0)
    await A.page.click('[data-pick-start]')
    check('섞는 움직임이 나온다', await has(S.page, '[data-pick-phase="shuffle"]', 2000))
    // 하나씩 순서대로 열린다
    const seen = []
    await waitFor(async () => {
      const open = await S.page.$$eval('[data-card]', (els) => els.map((el) => el.dataset.open).join(''))
      if (seen.at(-1) !== open) seen.push(open)
      return open === '111'
    }, 8000)
    check('카드는 앞에서부터 하나씩 열린다', seen.join(',') === '000,100,110,111' || seen.join(',') === '100,110,111', seen.join(','))
    await Promise.all([A, B, S].map((e) => has(e.page, '[data-pick-phase="done"]')))
    const round1 = await names(S.page)
    check('세 화면의 결과와 순서가 같다: 1번째 · 2번째 · 3번째, 겹치지 않고 뺀 학생은 없다',
      JSON.stringify(round1) === JSON.stringify(await names(A.page)) && JSON.stringify(round1) === JSON.stringify(await names(B.page)) && round1.every((n, i) => n.startsWith(`${i + 1}번째 `)) && new Set(round1.map((n) => n.slice(4))).size === 3 && !round1.join().includes('학생03'), round1.join(' | '))
    await shot(A.page, '07-pick-done')
    await shot(B.page, '07-pick-done-tv')
    await A.page.reload()
    await boardReady(A.page, '[data-board-root][data-role="teacher"]')
    check('선생님이 새로고침해도 결과와 단추가 그대로', (await has(A.page, '[data-pick-phase="done"]')) && JSON.stringify(await names(A.page)) === JSON.stringify(round1) && (await count(A.page, '[data-pick-again]')) === 1)
    await waitFor(async () => (await A.page.locator('[data-pick-again]').isEnabled())) // 명단이 온 뒤
    await A.page.click('[data-pick-again]')
    await waitFor(async () => (await count(S.page, '[data-card]')) === 2)
    await has(S.page, '[data-pick-phase="done"]')
    const round2 = await names(S.page)
    const all = [...round1, ...round2].map((n) => n.replace(/^\d+번째 /, ''))
    check('이어서 뽑기: 남은 2명만, 번호가 4번째부터 이어지고 앞 순서가 아래에 보인다', round2.length === 2 && round2[0].startsWith('4번째') && round2[1].startsWith('5번째') && new Set(all).size === 5 && (await text(S.page, '[data-pick-before]')).includes(`1. ${all[0]}`), `${round2.join(' | ')} · ${await text(S.page, '[data-pick-before]')}`)
    await shot(B.page, '08-pick-again-tv')
    await has(A.page, '[data-pick-phase="done"]')
    check('모두 뽑으면 [이어서 뽑기]가 막힌다', (await A.page.locator('[data-pick-again]').isDisabled()) && (await text(A.page, '[data-pick-again]')) === '모두 뽑았어요')
    await A.page.click('[data-pick-setup]')
    const back = (await gone(S.page, '[data-pick-stage]')) && (await gone(B.page, '[data-pick-stage]')) && (await has(A.page, '[data-pick-window="pick"]'))
    const list = await A.page.$$eval('[data-history] li', (els) => els.map((el) => el.textContent))
    check('[설정으로]: 학생·TV에서 닫히고, 뽑힌 순서 다섯 명이 남아 있다', back && JSON.stringify(list) === JSON.stringify(all) && (await A.page.locator('[data-setup-start]').isDisabled()), list.join(','))
    await shot(A.page, '09-pick-history')

    // ── 중복 허용: 대상보다 많이 뽑을 수 있다 ──
    await A.page.click('[data-history-clear]')
    await A.page.click('[data-all-off]')
    await A.page.click('[data-person="u10801"]')
    await A.page.click('[data-person="u10802"]')
    const capped = await A.page.getAttribute('[data-count]', 'data-count')
    await A.page.click('[data-repeat]')
    for (let i = Number(await A.page.getAttribute('[data-count]', 'data-count')); i < 5; i++) await A.page.click('[data-count-up]')
    await A.page.click('[data-setup-start]')
    await A.page.click('[data-pick-start]')
    await has(S.page, '[data-pick-phase="done"]', 10000)
    const rep = (await names(S.page)).map((n) => n.replace(/^\d+번째 /, ''))
    check('중복 없이는 넣은 2명까지, 중복을 허용하면 2명에서 5번 뽑는다', capped === '2' && rep.length === 5 && rep.every((n) => n === '1번 학생01' || n === '2번 학생02'), `${capped} · ${rep.join(',')}`)
    await A.page.click('[data-pick-close]')
    check('✕ → 학생·TV에서도 닫히고 DB에 이름이 남지 않는다', (await gone(S.page, '[data-pick-stage]')) && (await gone(B.page, '[data-pick-stage]')) && (await count(A.page, '[data-pick-window]')) === 0 && (await admin('GET', `live/${room}/pick`)) === null)

    // ── 5. 학생 섞기 ──
    await pickTool(A.page, 'mix')
    await A.page.click('[data-all-on]')
    await A.page.click('[data-setup-start]')
    await Promise.all([A, B, S].map((e) => has(e.page, '[data-pick-stage="mix"][data-pick-phase="done"]')))
    check('섞기: 여섯 장이 모두 덮여 있다', (await count(S.page, '[data-card]')) === 6 && (await count(S.page, '[data-card][data-open="1"]')) === 0)
    const c = await Promise.all([0, 1].map((i) => A.page.locator(`[data-card="${i}"]`).boundingBox()))
    const mid = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
    await fingerDrag(A.cdp, mid(c[0]), mid(c[1]), { steps: 8 })
    const two = await waitFor(async () => (await S.page.$$eval('[data-card]', (els) => els.map((el) => el.dataset.open).join(''))) === '110000')
    check('손가락이 지나간 카드만 열린다 (학생·TV도 같다)', two && (await waitFor(async () => (await names(B.page)).length === 2)), (await names(S.page)).join(' | '))
    const sc = await S.page.locator('[data-card="4"]').boundingBox()
    await S.page.touchscreen.tap(mid(sc).x, mid(sc).y)
    await sleep(300)
    check('학생이 카드를 눌러도 열리지 않는다', (await count(S.page, '[data-card][data-open="1"]')) === 2)
    await shot(B.page, '10-mix-tv')
    await A.page.click('[data-pick-open-all]')
    await waitFor(async () => (await names(S.page)).length === 6)
    const order = await names(S.page)
    check('[동시에 열기]: 1번째부터 6번째까지 여섯 명이 한 번씩', order.every((n, i) => n.startsWith(`${i + 1}번째 `)) && new Set(order.map((n) => n.slice(4))).size === 6, order.join(' | '))
    const spill = (page) =>
      page.$$eval('[data-card]', (cards) =>
        cards.filter((card) => {
          const name = card.querySelector('[data-card-name]')
          const [c, n] = [card.getBoundingClientRect(), name.getBoundingClientRect()]
          return name.scrollWidth > name.clientWidth || n.top < c.top || n.bottom > c.bottom
        }).length,
      )
    check('긴 이름도 자르지 않고 칸 안에 다 들어간다 (세 화면 모두)', order.some((n) => n.endsWith(LONG)) && (await spill(A.page)) + (await spill(B.page)) + (await spill(S.page)) === 0, order.find((n) => n.endsWith(LONG)) ?? order.join(' | '))
    await shot(S.page, '11-mix-student')
    await A.page.click('[data-pick-again]')
    check('[다시 섞기]: 다시 모두 덮인다', await waitFor(async () => (await count(S.page, '[data-card]')) === 6 && (await count(S.page, '[data-card][data-open="1"]')) === 0))
    await has(A.page, '[data-pick-phase="done"]')

    // ── 6. 뽑기 중 단축키는 판에 가지 않는다 ──
    const own = await strokes(S.page)
    await S.page.keyboard.press('Control+z')
    await sleep(200)
    check('함께 보는 동안 학생의 Ctrl+Z는 판에 가지 않는다', (await strokes(S.page)) === own)
    await A.page.click('[data-pick-close]')

    // ── 7. 수업을 끝내면 남지 않는다 ──
    await pickTool(A.page, 'timer')
    await A.page.fill('[data-number="min"]', '3')
    await A.page.click('[data-timer-start]')
    await has(B.page, '[data-tv-timer="run"]')
    await lessonMenu(A.page, '[data-end-lesson]')
    await A.page.click('[data-dialog-ok]')
    await A.page.waitForURL(/\/t$/, { timeout: 10000 })
    const live = await admin('GET', `live/${room}`)
    check('수업을 끝내면 타이머가 DB에 남지 않고 화면에서도 사라진다', live && !('timer' in live) && (await gone(A.page, '[data-timer-window]')) && (await gone(B.page, '[data-tv-timer]')))

    for (const env of [A, B, S]) check(`${env.label}: 콘솔 오류 없음`, env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
  } finally {
    await browser.close()
  }
  report('수업 도구')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
