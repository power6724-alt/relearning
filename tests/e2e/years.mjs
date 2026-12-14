// 학년도 교체 시험 (docs/board-design.md 24장): 크롬 창 셋(선생님, 클래스보드를 보는 학생, 반 고르기를 여는 학생)과 Firebase 에뮬레이터.
// 설정 → [새 학년도 시작](열린 수업이 있으면 막힘, 계속 쓸 반 빼기) → 들어와 있던 학생 화면이 닫힌다 → 지난 학년도 → 보관한 반(보기만) → 학생 필기와 PDF
// → 새 명단으로 같은 이름의 새 반 → 지난해 설계를 새 반에 배정해도 보관한 반의 수업이 그대로 → 되돌리기 → 학년도 지우기 → 1년 알림.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/years.mjs"
// 이름은 모두 가짜다(학생01). 화면을 그림으로 남기려면 RL_SHOTS=폴더
import fs from 'node:fs'
import nodePath from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { schoolYearOf } from '../../src/lib/years.js'
import { encodeStroke } from '../../src/board/ink/codec.js'
import { ID, admin, adminPatch, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { makeXlsx } from '../shared/makeXlsx.js'
import { BASE_URL, createChecker, launch, newTabletContext, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const NAME = `years${Math.random().toString(36).slice(2, 8)}`
const YEAR = schoolYearOf(Date.now())

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true
    await sleep(50)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const has = (page, sel, ms = 12000) => page.waitForSelector(sel, { timeout: ms }).then(() => true, () => false)
const gone = (page, sel) => waitFor(async () => (await count(page, sel)) === 0)
const text = async (page, sel) => ((await page.locator(sel).first().textContent({ timeout: 3000 }).catch(() => '')) ?? '').trim()
const texts = (page, sel) => page.$$eval(sel, (els) => els.map((el) => el.textContent.trim()))
const shot = (page, name) => (process.env.RL_SHOTS ? page.screenshot({ path: nodePath.join(process.env.RL_SHOTS, `${name}.png`), fullPage: true }) : null)

async function answer(page, ok = true, typed) {
  await page.waitForSelector('[data-dialog]')
  const message = await text(page, '[data-dialog]')
  const blocked = typed === undefined ? null : await page.isDisabled('[data-dialog-ok]')
  if (typed !== undefined) await page.fill('[data-dialog-type]', typed)
  await page.click(ok ? '[data-dialog-ok]' : '[data-dialog-cancel]')
  await page.waitForSelector('[data-dialog]', { state: 'detached' })
  return { message, blocked }
}

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  const page = await context.newPage()
  // permission_denied: 보관하는 순간 듣고 있던 학생 화면의 듣개가 끊기며 나는 안내 (그것이 이 시험의 목적이다)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'permission_denied', 'cross-tab polling failed'] })
  return { context, page, errors, label }
}

async function signIn(page) {
  await page.goto(`${BASE_URL}/t?emu=1&as=${NAME}`)
  await page.click('[data-sign-in]')
  await page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
  return text(page, '[data-teacher-uid]')
}

async function enterClass(page, classId, no, pin) {
  await page.goto(`${BASE_URL}/c/${classId}?emu=1`)
  await page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
  await page.fill('[data-entry-number]', no)
  await page.fill('[data-entry-pin]', pin)
  await page.click('[data-entry-submit]')
}

const stroke = (y) => encodeStroke({ kind: 'p', color: 0x8b4513, width: 24 * 32, dash: 0, pressure: false }, [620 * 32, y * 32, 0.5, 1300 * 32, y * 32, 0.5], 2)

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/years.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const T = await newEnv(browser, '선생님')
    const S = await newEnv(browser, '학생')
    const J = await newEnv(browser, '반 고르기')
    const page = T.page
    const uid = await signIn(page)
    const code = joinCode()
    await adminPatch({ [`teachers/${uid}`]: true, [`join/${code}/owner`]: uid, [`mine/${uid}/join`]: code })
    // 1학년 8반·10반, 2학년 3반 (학년별 순서를 본다)
    const A = await seedClass(uid, { p: '108', o: 8, pins: { u10801: '1111', u10802: '2222' } })
    const B = await seedClass(uid, { p: '110', o: 10, students: { u11001: '학생91' } })
    const C = await seedClass(uid, { p: '203', o: 3, students: { u20301: '학생71' } })
    await adminPatch({ [`classes/${C}/name`]: '2학년 3반', ...Object.fromEntries([A, B, C].map((id) => [`join/${code}/classes/${id}`, true])) })
    // 8반의 차시 수업 하나(필기가 있다)와 빈 수업 하나
    const room = await seedLesson(uid, A, { open: false })
    const empty = await seedLesson(uid, A, { open: false })
    const lesson = 'labcdefg'
    await adminPatch({
      [`ink/${room}/s/m1/p001/u10801/${ID(1)}`]: stroke(500),
      [`lessons/${lesson}`]: { owner: uid, no: 1, title: '첫 차시', created: Date.now(), classes: { [A]: { at: Date.now() - 86400000, room, done: true } } },
      [`mine/${uid}/lessons/${lesson}`]: true,
      [`past/${A}/${room}`]: JSON.stringify({ t: '첫 차시', no: 1, at: Date.now() - 86400000, end: Date.now() - 86000000 }),
    })

    // ── 1. 여러 학년: 학년 → 반 순서 ──
    await page.reload()
    await waitFor(async () => (await count(page, '[data-class-card]')) === 3)
    const order = await page.$$eval('[data-class-card]', (els) => els.map((el) => el.dataset.className).join(','))
    check('반 카드는 학년끼리 모인다 (1학년 8반, 1학년 10반, 2학년 3반)', order === '1학년 8반,1학년 10반,2학년 3반', order)
    check('보관한 반이 없으면 [지난 학년도]가 없다', (await count(page, '[data-old-link]')) === 0)
    await J.page.goto(`${BASE_URL}/j/${code}?emu=1`)
    await has(J.page, '[data-class-pick]')
    check('학생의 반 고르기도 같은 순서', (await texts(J.page, '[data-class-pick]')).join() === '1학년 8반,1학년 10반,2학년 3반', (await texts(J.page, '[data-class-pick]')).join())

    // ── 2. [새 학년도 시작] ──
    await enterClass(S.page, A, '1', '1111')
    check('학생이 집에서 들어와 클래스보드를 본다', await has(S.page, '[data-past-room]'))
    await admin('PUT', `now/${B}`, { room: await seedLesson(uid, B, { open: false }), at: Date.now() })
    await page.click('[data-settings-link]')
    await page.click('[data-year-open-start]')
    await has(page, '[data-year-open]')
    check('처음에는 모든 반이 체크되고 학년도가 채워져 있다. 열린 수업이 있으면 막힌다',
      (await count(page, '[data-year-class] input:checked')) === 3 && (await page.inputValue('[data-year-input]')) === String(YEAR) && (await text(page, '[data-year-open]')).startsWith('1학년 10반의 수업이 열려 있어요') && (await page.isDisabled('[data-year-go]')), await text(page, '[data-year-open]'))
    await shot(page, '1-start')
    await admin('DELETE', `now/${B}`)
    await gone(page, '[data-year-open]')
    await page.uncheck(`[data-year-class="${C}"] input`)
    check('계속 쓸 반은 체크를 푼다', (await text(page, '[data-year-go]')) === '2개 반 보관하기')
    await page.click('[data-year-go]')
    check('보관이 끝나면 다음 할 일을 알려 준다', (await has(page, '[data-year-start="done"]')) && (await text(page, '[data-year-done]')) === `${YEAR}학년도 반으로 보관했어요: 1학년 8반, 1학년 10반`, await text(page, '[data-year-done]'))
    await shot(page, '2-done')

    // ── 3. 학생 쪽이 닫힌다 ──
    check('클래스보드를 보던 학생의 화면이 그 순간 "닫혔어요"로 바뀐다', (await has(S.page, '[data-entry-screen="archived"]')) && (await text(S.page, '[data-entry-screen] h1')) === '지난 학년도의 반이라 닫혔어요')
    await shot(S.page, '3-closed')
    await S.page.reload()
    check('새로고침하거나 주소로 다시 열어도 닫혀 있고 학번·핀 칸이 없다', (await has(S.page, '[data-entry-screen="archived"]')) && (await count(S.page, '[data-entry-number]')) === 0)
    await J.page.reload()
    await has(J.page, '[data-class-pick]')
    check('반 고르기에는 계속 쓰는 반만 나온다', (await texts(J.page, '[data-class-pick]')).join() === '2학년 3반')

    // ── 4. 지난 학년도와 보관한 반 ──
    await page.goto(`${BASE_URL}/t?emu=1`)
    await has(page, '[data-old-link]')
    await waitFor(async () => (await count(page, '[data-class-card]')) === 1)
    check('첫 화면에는 계속 쓰는 반만, 위에 [지난 학년도]. 1년이 안 됐으니 알림은 없다', (await page.getAttribute('[data-class-card]', 'data-class-name')) === '2학년 3반' && (await count(page, '[data-year-late]')) === 0)
    await page.click('[data-old-link]')
    await waitFor(async () => (await count(page, '[data-old-class]')) === 2)
    check('지난 학년도 화면: 학년도 아래 보관한 반 둘', (await count(page, `[data-old-year="${YEAR}"] [data-old-class]`)) === 2 && (await texts(page, '[data-old-class] strong')).join() === '1학년 8반,1학년 10반')
    await shot(page, '4-old')
    await page.click(`[data-old-class="${A}"] [data-old-open]`)
    await has(page, `[data-archived="${YEAR}"] `)
    await has(page, '[data-old-view]')
    await has(page, '[data-student]')
    check('보관한 반: 차시 수업과 빈 수업에 [보기]만. 수업 열기·이어서 열기·명단 고치기가 없다',
      (await count(page, '[data-old-view]')) === 2 && (await count(page, '[data-student]')) === 3 && (await count(page, '[data-plan-enter], [data-plan-resume], [data-resume-lesson], [data-open-empty], [data-reset-pin], [data-remove-student], [data-toggle-add], [data-unlock-all]')) === 0)
    await shot(page, '5-old-class')
    // 찾는 학생의 필기를 PDF로
    await page.click('[data-open-classboard]')
    await page.click(`[data-past-room="${room}"]`)
    await has(page, '[data-lesson-mat]')
    await page.click('[data-lesson-mat]')
    await has(page, '[data-person-select]')
    await page.selectOption('[data-person-select]', 'u10801')
    await waitFor(async () => !(await page.isDisabled('[data-review-pdf]')))
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('[data-review-pdf]')])
    const doc = await PDFDocument.load(fs.readFileSync(await download.path()))
    check('선생님은 보관한 반에서 학생의 필기를 골라 PDF로 받는다', doc.getPageCount() === 1 && download.suggestedFilename().includes('1번 학생01'), download.suggestedFilename())

    // ── 5. 새 명단으로 같은 이름의 새 반 ──
    await page.goto(`${BASE_URL}/t?emu=1`)
    await page.click('[data-open-import]')
    const rows = [['번호', '8반', '9반'], ...[1, 2, 3].map((n) => [n, `새학생0${n}`, `새학생1${n}`])]
    await page.setInputFiles('[data-import-file]', { name: `${YEAR + 1}학년도 1학년 명렬.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(makeXlsx(rows)) })
    await page.waitForSelector('[data-import-class="8"]')
    await page.check('[data-import-class="8"] input')
    const fresh = await has(page, '[data-import-new]')
    await page.click('[data-import-apply]')
    // 반 카드는 반을 만들자마자 뜨고 명단은 그 뒤에 쓴다: "적용했어요"까지 기다린다
    await page.waitForSelector('[data-import-done]', { timeout: 15000 })
    await waitFor(async () => (await count(page, '[data-class-card]')) === 2)
    const classes = Object.keys(await admin('GET', `mine/${uid}/classes`))
    const A2 = classes.find((id) => id !== C)
    check('같은 이름(1학년 8반)의 새 반이 따로 생기고, 보관한 반의 명단은 그대로다', fresh && classes.length === 2 && A2 !== A && (await admin('GET', `rosters/${A2}/u10801`)) === '새학생01' && (await admin('GET', `rosters/${A}/u10801`)) === '학생01')

    // ── 6. 지난해 설계를 새 반에 ──
    await page.goto(`${BASE_URL}/t/lesson/${lesson}?emu=1`)
    await has(page, `[data-assign="${A2}"]`)
    const listed = await page.$$eval('[data-assign]', (els) => els.length)
    await page.check(`[data-assign="${A2}"] [data-assign-check]`)
    await page.fill(`[data-assign="${A2}"] [data-assign-date]`, `${YEAR + 1}-03-04`)
    if (await count(page, `[data-assign="${A2}"] [data-assign-time]`)) await page.fill(`[data-assign="${A2}"] [data-assign-time]`, '09:00')
    await page.click('[data-save-lesson]')
    await waitFor(async () => Boolean(await admin('GET', `lessons/${lesson}/classes/${A2}`)))
    const kept = await admin('GET', `lessons/${lesson}/classes/${A}`)
    check('지난해 설계를 새 반에 배정해도 보관한 반의 차시 연결이 그대로다 (설계 화면에는 지금 쓰는 반만)', listed === 2 && kept?.room === room && kept.done === true, JSON.stringify(kept))

    // ── 7. 되돌리기 ──
    await page.goto(`${BASE_URL}/t/class/${A}?emu=1`)
    await has(page, '[data-restore]')
    await waitFor(async () => Boolean(await admin('GET', `mine/${uid}/classes/${A2}`)))
    await sleep(500) // 지금 쓰는 반의 이름을 읽을 때까지
    await page.click('[data-restore]')
    const asked = await answer(page)
    check('되돌리기 전에 같은 이름의 반이 있다고 알려 준다', asked.message.includes('같은 이름이 두 개 보여요'), asked.message)
    check('되돌리면 그 자리에서 보통의 반 화면이 된다', (await has(page, '[data-plans] [data-plan-resume]')) && (await count(page, '[data-archived]')) === 0)
    check('닫혀 있던 학생 화면도 입장 화면으로 돌아오고, 쓰던 핀으로 들어온다', await has(S.page, '[data-entry-screen="entry"]'))
    await S.page.fill('[data-entry-number]', '1')
    await S.page.fill('[data-entry-pin]', '1111')
    await S.page.click('[data-entry-submit]')
    check('되돌린 반의 학생이 지난 수업을 본다', await has(S.page, `[data-past-room="${room}"]`))

    // ── 8. 학년도 지우기, 1년 알림 ──
    await page.goto(`${BASE_URL}/t/settings?emu=1`)
    await page.click('[data-year-open-start]')
    await has(page, `[data-year-class="${A2}"]`)
    await page.uncheck(`[data-year-class="${A2}"] input`)
    await page.uncheck(`[data-year-class="${C}"] input`)
    await page.fill('[data-year-input]', String(YEAR - 2))
    await page.click('[data-year-go]')
    await has(page, '[data-year-start="done"]')
    await page.goto(`${BASE_URL}/t?emu=1`)
    check('보관한 지 1년이 넘은 학년도는 첫 화면에서 알려 준다', (await has(page, '[data-year-late]')) && (await text(page, '[data-year-late]')).startsWith(`${YEAR - 2}학년도 자료를 보관한 지 1년이 넘었어요`), await text(page, '[data-year-late]'))
    await page.click('[data-year-late] a')
    await has(page, `[data-old-year="${YEAR - 2}"] [data-year-late]`)
    await page.click(`[data-old-year="${YEAR - 2}"] [data-delete-year]`)
    const del = await answer(page, true, String(YEAR - 2))
    check('지우기는 무엇이 지워지는지 알려 주고, 학년도를 적어야 눌린다', del.message.includes('반 1개와 수업 2개') && del.blocked === true, del.message)
    check('그 학년도만 사라진다', (await gone(page, `[data-old-year="${YEAR - 2}"]`)) && (await count(page, `[data-old-year="${YEAR}"]`)) === 1)
    const everything = JSON.stringify(await admin('GET', ''))
    check('지운 반과 수업의 키가 DB 어디에도 남지 않는다(명단·핀·필기는 모두 그 키 아래에 있다). 새 반과 수업 설계는 남는다', ![A, room, empty].some((key) => everything.includes(key)) && (await admin('GET', `rosters/${A2}/u10801`)) === '새학생01' && (await admin('GET', `lessons/${lesson}/title`)) === '첫 차시')
    check('지운 반의 주소를 연 학생에게는 "반을 찾을 수 없어요"', (await S.page.reload().then(() => has(S.page, '[data-entry-screen="no-class"]'))))

    for (const env of [T, S, J]) check(`${env.label}: 콘솔 오류 없음`, env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
  } finally {
    await browser.close()
  }
  report('학년도 교체')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
