// 선생님 화면 시험: 실제 크롬과 Firebase 에뮬레이터 (docs/board-design.md 17.7, 17.9, 17.11).
// 로그인(시험용 구글 계정) → 등록 → 명단 올리기 → 반 화면(더하기·빼기·핀 되돌리기·잠금 풀기) → 입장 QR
// → 수업 열기·끝내기·이어서 열기·지우기 → 명단 다시 올리기(달라지는 것) → 다른 계정 → 반 지우기
// → 엑셀 없이 반 만들기(학년·반, 학번 반)·여러 명 붙여 넣기 → 로그아웃.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/teacher.mjs"
// 이름은 모두 가짜다(학생0801, 가나다). 실제 명단은 시험에 넣지 않는다.
import fs from 'node:fs'
import nodePath from 'node:path'
import { admin, adminPatch } from '../rtdb/kit.js'
import { makeXlsx } from '../shared/makeXlsx.js'
import { BASE_URL, createChecker, launch, newTabletContext, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
// 화면 모습을 눈으로 보고 싶을 때: TEACHER_SHOTS=폴더 를 주면 곳곳에서 캡처를 남긴다 (가짜 이름만 나온다)
const SHOTS = process.env.TEACHER_SHOTS || ''
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true })
const shot = (page, name) => (SHOTS ? page.screenshot({ path: nodePath.join(SHOTS, `${name}.png`), fullPage: true }) : null)
const RUN = Math.random().toString(36).slice(2, 8) // 에뮬레이터를 켜 둔 채 여러 번 돌려도 계정이 겹치지 않게
// 걸러 내는 콘솔 글: 리액트 안내, 그리고 맨 끝의 "화면 코드를 받지 못하게 막기" 시험이 일부러 내는 오류
const NOISE = ['Download the React DevTools', 'Failed to load resource', '[화면 오류]', 'BoardPage.jsx']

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
const card = (name) => `[data-class-card][data-class-name="${name}"]`

/** 확인 창에 답한다. 돌려주는 값: 창의 물음 */
async function answer(page, ok = true, typed) {
  await page.waitForSelector('[data-dialog]')
  const message = await text(page, '[data-dialog-message]')
  if (typed !== undefined) await page.fill('[data-dialog-type]', typed)
  await page.click(ok ? '[data-dialog-ok]' : '[data-dialog-cancel]')
  await page.waitForSelector('[data-dialog]', { state: 'detached' })
  return message
}

// 시험용 명단: 8반 5명, 9반 4명, 10반 3명. change: { '8-2': '새 이름' | null(뺌) }
const SIZES = { 8: 5, 9: 4, 10: 3 }
const fakeName = (c, n) => `학생${String(c).padStart(2, '0')}${String(n).padStart(2, '0')}`
function rosterFile(change = {}) {
  const rows = [['번호', '8반', '9반', '10반']]
  for (let n = 1; n <= 5; n += 1) {
    rows.push([n, ...[8, 9, 10].map((c) => (n > SIZES[c] ? null : `${c}-${n}` in change ? change[`${c}-${n}`] : fakeName(c, n)))])
  }
  return { name: '2026학년도 1학년 명렬.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(makeXlsx(rows)) }
}

async function newEnv(browser, label, options = {}) {
  const context = await newTabletContext(browser, options)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL }).catch(() => {})
  const page = await context.newPage()
  const errors = watchConsole(page, label, { ignore: NOISE })
  const all = SHOTS ? watchConsole(page, label, { ignore: NOISE.slice(0, 1) }) : [] // 캡처를 남길 때는 걸러 낸 것도 모아 보여 준다
  return { context, page, errors, all }
}

/** 시험용 구글 계정으로 로그인해, 등록되지 않은 계정 화면의 교사 번호를 읽는다 */
async function signIn(page, name, { temporary = false } = {}) {
  await page.goto(`${BASE_URL}/t?emu=1&as=${name}`)
  if (temporary) await page.check('[data-temporary]')
  await page.click('[data-sign-in]')
  await page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
  return text(page, '[data-teacher-uid]')
}

const browser = await launch()
try {
  const teacher = await newEnv(browser, '교사')
  const page = teacher.page

  // ── 처음 화면, 기기 점검(익명 로그인 뒤에 신호) ─────────────────────────
  await page.goto(`${BASE_URL}/?emu=1`)
  await page.waitForSelector('a[href="/t"]')
  check(
    '처음 화면: QR 안내(또는 [학생 입장] 단추: .env.local의 VITE_HOME_JOIN), 판서 연습, 선생님 로그인·기기 점검 링크만 있다(/s 링크 없음)',
    ((await page.locator('main').innerText()).includes('QR 코드') || (await count(page, '[data-home-join]')) === 1) && (await count(page, 'a[href="/board"]')) === 1 && (await count(page, 'a[href="/check"]')) === 1 && (await count(page, 'a[href^="/s"]')) === 0,
  )
  await page.click('a[href="/check"]')
  const send = page.getByRole('button', { name: '신호 보내기' })
  await waitFor(() => send.isEnabled(), 15000)
  await send.click()
  check('기기 점검: 익명으로 로그인한 뒤 신호를 보내고 왕복 시간이 나온다', await waitFor(async () => (await page.locator('body').innerText()).includes('왕복 시간'), 10000), `신호 ${JSON.stringify(await admin('GET', 'diagnostics/signal/from'))}`)

  // ── 로그인 → 등록되지 않은 계정 → 등록 ────────────────────────────────
  await page.goto(`${BASE_URL}/t?emu=1&as=t1${RUN}`)
  await page.waitForSelector('[data-sign-in-gate]')
  await shot(page, '01-sign-in')
  check('익명으로 들어와 있던 브라우저도 선생님 주소에서는 로그인 화면을 본다', (await count(page, '[data-teacher-uid]')) === 0 && (await count(page, '[data-sign-in]')) === 1)
  await page.evaluate(() => (window.__sameLoad = true))
  await page.click('[data-sign-in]')
  await page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
  const uid = await text(page, '[data-teacher-uid]')
  check('구글 로그인(익명 → 구글): 화면이 새로 열리고, 등록되지 않은 계정에 교사 번호가 보인다', uid.length >= 20 && (await page.evaluate(() => window.__sameLoad)) !== true && (await count(page, '[data-teacher-home]')) === 0, `번호 ${uid.length}글자`)
  await shot(page, '02-not-registered')
  await admin('PUT', `teachers/${uid}`, true) // 콘솔에서 하는 등록
  await page.click('[data-recheck]')
  await page.waitForSelector('[data-no-class]')
  check(
    '등록한 뒤 [다시 확인]: 내 반 화면. 반이 없으면 [명단 올리기]와 [반 만들기], QR은 아직 없다',
    (await count(page, '[data-teacher-home]')) === 1 && (await count(page, '[data-class-card]')) === 0 && (await count(page, '[data-join-qr]')) === 0 && (await count(page, '[data-no-class-create]')) === 1,
  )

  // ── 새 버전 알림 (src/lib/update.js): GitHub 대신 가짜 답을 준다 ───────────
  check('새 버전 알림: 개발 서버에서는 묻지 않아 알림이 없다', (await count(page, '[data-update-notice]')) === 0)
  let versionAsks = 0
  await page.route('https://raw.githubusercontent.com/**', (route) => {
    versionAsks += 1
    route.fulfill({ status: 200, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ name: 'relearning', version: '99.0.0' }) })
  })
  await page.evaluate(() => localStorage.setItem('relearning:update-repo', 'teacher-test/relearning'))
  await page.reload()
  await page.waitForSelector('[data-update-notice="99.0.0"]')
  check(
    '새 버전이 있으면 첫 화면 위에 알림과 [받는 방법] [바뀐 점]',
    versionAsks === 1 &&
      (await attr(page, '[data-update-howto]', 'href')).startsWith('https://github.com/teacher-test/relearning/blob/main/docs/install.md#') &&
      (await attr(page, '[data-update-changes]', 'href')) === 'https://github.com/teacher-test/relearning/blob/main/CHANGES.md',
  )
  await shot(page, '02b-update')
  await page.click('[data-update-dismiss]')
  await page.reload()
  await page.waitForSelector('[data-teacher-home]')
  await sleep(500)
  check('[닫기]: 그 버전은 다시 알리지 않고, 12시간 안에는 GitHub에 다시 묻지 않는다', (await count(page, '[data-update-notice]')) === 0 && versionAsks === 1, `물은 횟수 ${versionAsks}`)
  await page.evaluate(() => ['relearning:update-repo', 'relearning:update', 'relearning:update-dismissed'].forEach((key) => localStorage.removeItem(key)))
  await page.unroute('https://raw.githubusercontent.com/**')
  await page.reload()
  await page.waitForSelector('[data-no-class]')

  // ── 명단 올리기: 두 반 고르기 → 적용 ──────────────────────────────────
  await page.click('[data-open-import]')
  await page.setInputFiles('[data-import-file]', rosterFile())
  await page.waitForSelector('[data-import-class="8"]')
  check(
    '명단 파일: 학년 1(파일 이름에서), 반 셋과 인원 5·4·3, 아무 반도 골라져 있지 않고 [적용]은 잠겨 있다',
    (await page.inputValue('[data-import-grade]')) === '1' &&
      (await count(page, '[data-import-class]')) === 3 &&
      (await count(page, '[data-import-class="8"] [data-import-count="5"]')) === 1 &&
      (await count(page, '[data-import-class="9"] [data-import-count="4"]')) === 1 &&
      (await count(page, '[data-import-class="10"] [data-import-count="3"]')) === 1 &&
      (await count(page, '[data-import] input[type=checkbox]:checked')) === 0 &&
      (await page.isDisabled('[data-import-apply]')),
  )
  await page.check('[data-import-class="8"] input')
  await page.check('[data-import-class="9"] input')
  await shot(page, '03-import')
  check('고른 반은 "새 반"으로 나온다', (await count(page, '[data-import-new]')) === 3)
  await page.click('[data-import-apply]')
  await page.waitForSelector('[data-import-done]')
  await page.waitForSelector(`${card('1학년 9반')} [data-class-count="4"]`)
  await page.waitForSelector(`${card('1학년 8반')} [data-class-count="5"]`)
  const c8 = await attr(page, card('1학년 8반'), 'data-class-card')
  const c9 = await attr(page, card('1학년 9반'), 'data-class-card')
  const pins8 = Object.values((await admin('GET', `pins/${c8}`)) ?? {})
  check(
    '적용: 반 카드 둘(8반 5명, 9반 4명), 고르지 않은 10반은 없다. 핀은 모두 0000',
    (await count(page, '[data-class-card]')) === 2 && (await count(page, `${card('1학년 8반')} [data-class-count="5"]`)) === 1 && pins8.length === 5 && pins8.every((pin) => pin === '0000'),
    `핀 ${pins8.length}개`,
  )
  await page.click('[data-close-import]')

  // ── 학생 입장 QR ───────────────────────────────────────────────────
  const join = await admin('GET', `mine/${uid}/join`)
  const address = await page.inputValue('[data-join-address]')
  check('입장 QR: 주소에 내 입장 코드가 들어 있고 QR 그림이 있다', /^j[a-z0-9]{7}$/.test(join) && address === `${BASE_URL}/j/${join}` && ((await attr(page, '[data-join-qr] svg path', 'd')) ?? '').length > 200, address.replace(BASE_URL, ''))
  await shot(page, '04-home')
  await page.click('[data-big-qr]')
  await shot(page, '05-big-qr')
  const bigOk = (await text(page, '[data-big-qr-view]')).includes(`/j/${join}`)
  await page.click('[data-big-qr-view] button')
  await page.click('[data-copy-join]')
  const copied = await waitFor(async () => (await text(page, '[data-copy-join]')) === '복사했어요', 3000)
  check('[크게 보기]에 주소가 보이고, [주소 복사]가 된다', bigOk && copied && (await count(page, '[data-big-qr-view]')) === 0)

  // ── 반 화면(9반): 더하기 · 빼기 · 핀 0000으로 · 잠금 풀기 ───────────────
  await page.click(`${card('1학년 9반')} [data-class-link]`)
  await page.waitForSelector('[data-student="u10904"]')
  await page.click('[data-toggle-add]')
  await page.fill('[data-add-number]', '30')
  await page.fill('[data-add-name]', '가나다')
  await page.click('[data-add-submit]')
  await page.waitForSelector('[data-student="u10930"]')
  await page.fill('[data-add-number]', '1')
  await page.fill('[data-add-name]', '라마바')
  await page.click('[data-add-submit]')
  await page.waitForSelector('[data-teacher-error]')
  check(
    '학생 더하기: 30번이 생기고(핀 0000), 이미 있는 번호는 받지 않는다',
    (await count(page, '[data-student]')) === 5 && (await admin('GET', `pins/${c9}/u10930`)) === '0000' && (await text(page, '[data-teacher-error]')).includes('이미 명단에 있는 번호') && (await admin('GET', `rosters/${c9}/u10901`)) === fakeName(9, 1),
  )
  await page.click('[data-student="u10904"] [data-remove-student]')
  const askRemove = await answer(page)
  await page.waitForSelector('[data-student="u10904"]', { state: 'detached' })
  check('빼기: 한 번 묻고, 명단과 핀이 지워진다', askRemove.includes('명단에서 뺄까요') && (await admin('GET', `rosters/${c9}/u10904`)) === null && (await admin('GET', `pins/${c9}/u10904`)) === null, askRemove)

  await adminPatch({ [`pins/${c9}/u10902`]: '1234', [`holder/${c9}/u10902`]: 'someone', [`tries/${c9}/u10903`]: 10 })
  await page.waitForSelector('[data-student="u10902"][data-student-state="in"]')
  await page.waitForSelector('[data-student="u10903"][data-student-state="locked"]')
  await shot(page, '06-class')
  await page.click('[data-student="u10902"] [data-reset-pin]')
  await page.waitForSelector('[data-dialog]')
  await shot(page, '07-dialog')
  const askPin = await answer(page)
  const pinBack = await waitFor(async () => (await admin('GET', `pins/${c9}/u10902`)) === '0000')
  await page.waitForSelector('[data-student="u10902"][data-student-state=""]')
  check('핀 0000으로: 핀이 0000이 되고 들어와 있던 자리가 지워진다', askPin.includes('0000') && pinBack && (await admin('GET', `holder/${c9}/u10902`)) === null && (await count(page, '[data-student="u10902"][data-student-state="in"]')) === 0)
  await page.click('[data-student="u10903"] [data-unlock]')
  await answer(page)
  await page.waitForSelector('[data-student="u10903"][data-student-state=""]')
  check('잠금 풀기: "잠김"이 사라지고 틀린 횟수가 지워진다', (await admin('GET', `tries/${c9}/u10903`)) === null)
  await adminPatch({ [`tries/${c9}/u10901`]: 3, [`spent/${c9}/device1`]: { n: 20, s: 'u10901' } })
  await page.click('[data-unlock-all]')
  await answer(page)
  check('모든 잠금 풀기: 틀린 횟수와 기기 한도가 지워진다', await waitFor(async () => (await admin('GET', `tries/${c9}`)) === null && (await admin('GET', `spent/${c9}`)) === null))

  // ── 수업 열기 ──────────────────────────────────────────────────────
  await page.click('[data-back]')
  await page.waitForSelector(`${card('1학년 8반')} [data-open-lesson]:not([disabled])`)
  // 화면이 다시 그려지기 전에 두 번 눌러도 수업은 하나만 만들어져야 한다
  await page.evaluate((sel) => {
    const button = document.querySelector(sel)
    button.click()
    button.click()
  }, `${card('1학년 8반')} [data-open-lesson]`)
  await page.waitForURL(/\/t\/r[a-z0-9]{7}$/, { timeout: 15000 })
  const room1 = path(page).slice(3)
  await page.waitForSelector('[data-board-root][data-role="teacher"]', { timeout: 20000 })
  await page.waitForSelector('[data-live-canvas]')
  const rooms1 = Object.keys((await admin('GET', `mine/${uid}/rooms`)) ?? {})
  check('수업 열기: /t/{방}의 선생님 판서 화면으로 간다. 두 번 눌러도 수업은 하나', rooms1.length === 1 && rooms1[0] === room1 && (await admin('GET', `now/${c8}/room`)) === room1, `수업 ${rooms1.length}개`)

  await page.goto(`${BASE_URL}/t`)
  await page.waitForSelector(`${card('1학년 8반')} [data-lesson-state="open"]`)
  check(
    '내 반으로 돌아오면 카드에 "수업 중 · 시각에 엶"과 [수업으로 가기] [수업 끝내기]',
    /^수업 중 · \d\d:\d\d에 엶$/.test(await text(page, `${card('1학년 8반')} [data-lesson-state]`)) && (await attr(page, `${card('1학년 8반')} [data-go-lesson]`, 'href')) === `/t/${room1}` && (await count(page, `${card('1학년 8반')} [data-end-lesson]`)) === 1,
  )
  const openedAt = await admin('GET', `now/${c8}/at`)
  await admin('PUT', `now/${c8}/at`, openedAt - 2 * 24 * 3600e3)
  await page.waitForSelector(`${card('1학년 8반')} [data-lesson-state="stale"]`)
  await shot(page, '08-home-stale')
  check('그제 연 수업이 그대로면 "N월 N일에 연 수업이 아직 열려 있어요"', /^\d+월 \d+일에 연 수업이 아직 열려 있어요$/.test(await text(page, `${card('1학년 8반')} [data-lesson-state]`)))
  await admin('PUT', `now/${c8}/at`, openedAt)

  // ── 다른 반을 열면 열린 수업을 묻는다 ──────────────────────────────────
  await page.click(`${card('1학년 9반')} [data-open-lesson]`)
  const askOther = await answer(page, false)
  check('9반 [수업 열기]: 8반 수업이 열려 있다고 묻는다. [취소]하면 그대로', askOther.includes('1학년 8반') && path(page) === '/t' && (await admin('GET', `now/${c9}`)) === null && (await admin('GET', `now/${c8}/room`)) === room1, askOther)
  await page.click(`${card('1학년 9반')} [data-open-lesson]`)
  await answer(page, true)
  await page.waitForURL((url) => /^\/t\/r[a-z0-9]{7}$/.test(url.pathname) && url.pathname !== `/t/${room1}`, { timeout: 15000 })
  const room2 = path(page).slice(3)
  await page.waitForSelector('[data-board-root][data-role="teacher"]', { timeout: 20000 })
  check('[끝내고 열기]: 8반 수업이 끝나고 9반 수업이 열린다', (await admin('GET', `now/${c8}`)) === null && (await admin('GET', `now/${c9}/room`)) === room2)

  // ── 수업 끝내기 → 지난 수업 → 이어서 열기 → 끝내기 → 지우기 ─────────────
  await page.goto(`${BASE_URL}/t`)
  await page.click(`${card('1학년 9반')} [data-end-lesson]`)
  const askEnd = await answer(page)
  await page.waitForSelector(`${card('1학년 9반')} [data-lesson-state="closed"]`)
  check('수업 끝내기: 한 번 묻고 닫힌다', askEnd === '수업을 끝낼까요?' && (await admin('GET', `now/${c9}`)) === null)

  await page.click(`${card('1학년 8반')} [data-class-link]`)
  await page.waitForSelector(`[data-lesson-row="${room1}"]`)
  check('반 화면의 지난 수업에 그 수업이 날짜·시각과 함께 있다', (await count(page, '[data-lesson-row]')) === 1 && /\d+월 \d+일 \(.\) \d\d:\d\d/.test(await text(page, `[data-lesson-row="${room1}"]`)) && (await attr(page, '[data-enter-lesson]', 'href')) === `/t/${room1}`)
  await page.click(`[data-lesson-row="${room1}"] [data-resume-lesson]`)
  await page.waitForURL(new RegExp(`/t/${room1}$`), { timeout: 15000 })
  await page.waitForSelector('[data-board-root][data-role="teacher"]', { timeout: 20000 })
  check('이어서 열기: 같은 방이 다시 열린다(새 방을 만들지 않는다)', (await admin('GET', `now/${c8}/room`)) === room1 && Object.keys((await admin('GET', `mine/${uid}/rooms`)) ?? {}).length === 2)
  await page.goto(`${BASE_URL}/t/class/${c8}`)
  await page.waitForSelector(`[data-lesson-row="${room1}"][data-lesson-open="1"]`)
  const noDeleteWhileOpen = (await count(page, '[data-delete-lesson]')) === 0
  await page.click('[data-class-page] [data-end-lesson]')
  await answer(page)
  await page.waitForSelector(`[data-lesson-row="${room1}"] [data-delete-lesson]:not([disabled])`)
  await page.click(`[data-lesson-row="${room1}"] [data-delete-lesson]`)
  await answer(page)
  await page.waitForSelector(`[data-lesson-row="${room1}"]`, { state: 'detached' })
  check('반 화면에서 끝내고 지우기: 열려 있는 동안에는 [지우기]가 없고, 지우면 방과 목록에서 사라진다', noDeleteWhileOpen && (await admin('GET', `rooms/${room1}`)) === null && (await admin('GET', `mine/${uid}/rooms/${room1}`)) === null && (await admin('GET', `now/${c8}`)) === null)

  // ── 명단 다시 올리기: 달라지는 것 ──────────────────────────────────────
  await adminPatch({ [`pins/${c8}/u10801`]: '4321', [`pins/${c8}/u10802`]: '5555' }) // 학생이 정한 핀이라고 치자
  await page.click('[data-back]')
  await page.click('[data-open-import]')
  await page.setInputFiles('[data-import-file]', rosterFile({ '8-2': '바뀐이름', '8-5': null, '9-1': '새01', '9-2': '새02', '9-3': '새03', '9-4': '새04' }))
  await page.waitForSelector('[data-import-class="8"] [data-import-diff]')
  const diff8 = '[data-import-class="8"] [data-import-diff]'
  check(
    '8반(이름 하나 바뀜, 하나 빠짐): 더함 0 · 빠짐 1 · 이름 바뀜 1. 10반은 새 반',
    (await attr(page, diff8, 'data-add')) === '0' && (await attr(page, diff8, 'data-remove')) === '1' && (await attr(page, diff8, 'data-rename')) === '1' && (await count(page, '[data-import-class="10"] [data-import-new]')) === 1,
    await text(page, diff8),
  )
  await page.check('[data-import-class="8"] input')
  await page.check('[data-import-class="9"] input')
  await shot(page, '09-import-diff')
  await page.click('[data-import-apply]')
  const askMuch = await answer(page, false)
  await sleep(300)
  check('9반(절반 넘게 달라짐): "많이 달라요"에서 멈추고, [취소]하면 아무것도 바뀌지 않는다', askMuch.includes('많이 달라요') && (await admin('GET', `rosters/${c8}/u10805`)) === fakeName(8, 5) && (await count(page, '[data-import-done]')) === 0, askMuch)
  await page.uncheck('[data-import-class="9"] input')
  await page.click('[data-import-apply]')
  await page.waitForSelector('[data-import-done]')
  await page.waitForSelector(`${card('1학년 8반')} [data-class-count="4"]`)
  const pinsAfter = await admin('GET', `pins/${c8}`)
  check(
    '8반에 적용: 이름이 바뀐 번호는 핀이 0000으로, 빠진 번호는 지워지고, 그대로인 학생의 핀은 남는다',
    (await admin('GET', `rosters/${c8}/u10802`)) === '바뀐이름' && pinsAfter.u10802 === '0000' && pinsAfter.u10805 === undefined && pinsAfter.u10801 === '4321' && Object.keys(pinsAfter).length === 4,
    JSON.stringify(pinsAfter),
  )
  await page.click('[data-close-import]')

  // ── 좁은 화면(휴대폰 360px) ───────────────────────────────────────────
  await page.setViewportSize({ width: 360, height: 740 })
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  const homeFits = await fits()
  await shot(page, '10-phone-home')
  await page.click(`${card('1학년 9반')} [data-class-link]`)
  await page.waitForSelector('[data-student="u10901"]')
  await shot(page, '11-phone-class')
  check('휴대폰 폭(360px): 내 반 화면과 반 화면이 옆으로 넘치지 않는다', homeFits && (await fits()))
  await page.setViewportSize({ width: 1280, height: 800 })

  // ── 다른 계정은 아무것도 보지 못한다 ────────────────────────────────────
  const other = await newEnv(browser, '다른 교사')
  const uid2 = await signIn(other.page, `t2${RUN}`, { temporary: true }) // "내 기기가 아니에요"
  await admin('PUT', `teachers/${uid2}`, true)
  await other.page.click('[data-recheck]')
  await other.page.waitForSelector('[data-no-class]')
  const sawNothing = uid2 !== uid && (await count(other.page, '[data-class-card]')) === 0 && (await count(other.page, '[data-join-qr]')) === 0
  await other.page.goto(`${BASE_URL}/t/class/${c8}`)
  await other.page.waitForSelector('[data-no-such-class]')
  await other.page.goto(`${BASE_URL}/t/${room2}`)
  await other.page.waitForSelector('[data-room-error="not-owner"]')
  check('다른 선생님 계정: 반 카드가 없고, 남의 반 화면·남의 수업은 열리지 않는다', sawNothing && (await text(other.page, '[data-room-error]')).includes('다른 선생님 계정의 것이에요'))
  // "내 기기가 아니에요"로 로그인했으므로 그 창에서만 로그인되어 있다(위에서 주소를 두 번 옮겨도 유지됐다). 새 창은 로그인 화면
  const secondTab = await other.context.newPage()
  await secondTab.goto(`${BASE_URL}/t?emu=1`)
  await secondTab.waitForSelector('[data-sign-in-gate], [data-teacher-home]')
  check('"내 기기가 아니에요": 로그인이 그 창에만 남는다(같은 브라우저의 새 창은 로그인 화면)', (await count(secondTab, '[data-sign-in-gate]')) === 1 && (await other.page.evaluate(() => Object.keys(sessionStorage).some((key) => key.startsWith('firebase:authUser')))))
  await other.context.close()

  // ── 로그인 전의 선생님 주소, 등록되지 않은 계정의 로그아웃(계정 지우기), 앱 속 브라우저 ──
  const guest = await newEnv(browser, '로그인 전')
  await guest.page.goto(`${BASE_URL}/t/${room2}?emu=1`)
  await guest.page.waitForSelector('[data-sign-in-gate]')
  check('로그인 전에 수업의 선생님 주소를 열면 로그인 화면(/t)으로 간다', path(guest.page) === '/t')
  const uid3 = await signIn(guest.page, `t3${RUN}`)
  await guest.page.click('[data-sign-out]')
  await guest.page.waitForSelector('[data-sign-in-gate]', { timeout: 15000 })
  const uid3again = await signIn(guest.page, `t3${RUN}`)
  check('등록되지 않은 계정의 [로그아웃]: 로그인 화면으로 돌아가고 그 계정은 지워진다(다시 로그인하면 번호가 새로 생긴다)', uid3.length >= 20 && uid3again.length >= 20 && uid3again !== uid3)
  await guest.context.close()

  const inApp = await newEnv(browser, '앱 속 브라우저', { userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 KAKAOTALK 10.9.0' })
  await inApp.page.goto(`${BASE_URL}/t?emu=1`)
  await inApp.page.click('[data-sign-in]')
  await inApp.page.waitForSelector('[data-sign-in-error]')
  check('앱 속 브라우저에서는 로그인하지 않고 "크롬이나 삼성 인터넷에서 열어 주세요"', (await text(inApp.page, '[data-sign-in-error]')).includes('크롬이나 삼성 인터넷에서 열어 주세요'))
  await inApp.context.close()

  // ── 반 지우기 ──────────────────────────────────────────────────────
  await page.click('[data-delete-class]')
  await page.waitForSelector('[data-dialog]')
  const lockedUntilTyped = await page.isDisabled('[data-dialog-ok]')
  await answer(page, true, '1학년 9반')
  await page.waitForURL(/\/t$/, { timeout: 15000 })
  await page.waitForSelector(card('1학년 8반'))
  const left9 = await Promise.all([`classes/${c9}`, `rosters/${c9}`, `pins/${c9}`, `rooms/${room2}`, `mine/${uid}/classes/${c9}`, `join/${join}/classes/${c9}`].map((where) => admin('GET', where)))
  check('반 지우기: 반 이름을 적어야 지워지고, 반·명단·핀·그 반의 수업이 모두 사라진다', lockedUntilTyped && left9.every((value) => value === null) && (await waitFor(async () => (await count(page, '[data-class-card]')) === 1)))

  // ── 엑셀 없이 반 만들기 + 여러 명 붙여 넣기 (2026-12-13) ─────────────────
  await page.click('[data-open-create]')
  await page.selectOption('[data-create-grade]', '1')
  await page.fill('[data-create-no]', '8')
  await page.click('[data-create-submit]')
  await page.waitForSelector('[data-create-error]')
  check('반 만들기: 이미 있는 1학년 8반은 또 만들지 않는다', (await text(page, '[data-create-error]')).includes('이미 있어요'))
  await page.fill('[data-create-no]', '12반')
  await page.click('[data-create-submit]')
  await page.waitForURL(/\/t\/class\/c[0-9a-z]+$/, { timeout: 15000 })
  const c12 = path(page).split('/').pop()
  await page.waitForSelector('[data-paste-students]')
  check(
    '1학년 12반을 만들면 그 반 화면으로 가고, 명단이 비어 있어 붙여 넣기 칸이 열려 있다',
    (await admin('GET', `classes/${c12}/name`)) === '1학년 12반' && (await admin('GET', `classes/${c12}/p`)) === '112' && (await admin('GET', `join/${join}/classes/${c12}`)) === true,
  )
  await page.fill('[data-paste-text]', '가짜하나\n가짜  둘\n5\t가짜셋\n7 ')
  check('받지 못하는 줄(이름 없는 7번)이 있으면 까닭을 보여 주고 넣지 않는다', (await count(page, '[data-paste-problems]')) === 1 && (await page.isDisabled('[data-paste-submit]')))
  await page.fill('[data-paste-text]', '가짜하나\n가짜  둘\n5\t가짜셋')
  check('이름만은 1번부터, "5(탭)이름"은 5번으로: 1, 2, 5번, 3명', (await text(page, '[data-paste-preview]')) === '1, 2, 5번' && (await text(page, '[data-paste-submit]')) === '3명 넣기')
  await shot(page, '13-paste')
  await page.click('[data-paste-submit]')
  await page.waitForSelector('[data-paste-done]')
  check(
    '[3명 넣기]: 명단과 핀 0000이 들어가고 붙여 넣기 칸은 닫힌다',
    (await admin('GET', `rosters/${c12}`))?.u11202 === '가짜 둘' && (await admin('GET', `rosters/${c12}/u11205`)) === '가짜셋' && (await admin('GET', `pins/${c12}/u11201`)) === '0000' &&
      (await waitFor(async () => (await count(page, '[data-student]')) === 3)) && (await count(page, '[data-paste-students]')) === 0,
  )
  await page.click('[data-toggle-paste]')
  await page.fill('[data-paste-text]', '가짜넷\n2 가짜중복')
  check('다시 붙여 넣으면 이름만인 줄은 그다음 번호(6번)부터, 이미 있는 번호는 받지 않는다', (await text(page, '[data-paste-problems] li')).includes('이미 명단에 있는 번호예요(2번)'))
  await page.goto(`${BASE_URL}/t`)
  await page.waitForSelector(card('1학년 12반'))
  await page.click('[data-open-create]')
  await page.click('[data-create-kind="sid"]')
  await page.fill('[data-create-name]', '시험 동아리')
  await shot(page, '13a-create')
  await page.click('[data-create-submit]')
  await page.waitForURL(/\/t\/class\/c[0-9a-z]+$/, { timeout: 15000 })
  const club = path(page).split('/').pop()
  await page.waitForSelector('[data-paste-students]')
  await page.fill('[data-paste-text]', '10805 가짜다섯\n20311\t가짜여섯')
  await page.click('[data-paste-submit]')
  await page.waitForSelector('[data-paste-done]')
  check(
    '학번 반: 앞자리 없이 만들어지고, "학번 이름"을 학번 그대로 넣는다',
    (await admin('GET', `classes/${club}/p`)) === '' && (await admin('GET', `rosters/${club}/u10805`)) === '가짜다섯' && (await admin('GET', `rosters/${club}/u20311`)) === '가짜여섯',
  )
  await page.goto(`${BASE_URL}/t`)
  await page.waitForSelector(card('시험 동아리'))
  await page.click('[data-open-import]')
  const template = await page.request.get(BASE_URL + (await attr(page, '[data-roster-template]', 'href')))
  check('명단 올리기의 [빈 양식 받기]: 양식 파일이 열린다', template.status() === 200 && (await template.body()).length > 1000)

  // ── 새 버전을 올린 직후: 파일을 못 받으면 한 번만 새로 연다. 화면 오류에는 [새로고침] ──
  await page.evaluate(() => (window.__sameLoad = true))
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => void window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }))).catch(() => {})])
  await page.waitForSelector('[data-teacher-home]')
  const reloadedOnce = (await page.evaluate(() => window.__sameLoad)) !== true
  await page.evaluate(() => (window.__sameLoad = true))
  await page.evaluate(() => void window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })))
  await sleep(700)
  check('vite:preloadError: 한 번은 새로 열고, 곧바로 또 나면 새로 열지 않는다', reloadedOnce && (await page.evaluate(() => window.__sameLoad)) === true)
  await page.goto(`${BASE_URL}/`)
  await page.route('**/src/pages/board/BoardPage.jsx*', (route) => route.abort())
  await page.click('a[href="/board"]')
  check('화면 코드를 받지 못하면 하얀 화면 대신 [새로고침]이 나온다', await waitFor(async () => (await count(page, '[data-error-screen] button')) === 1, 10000))
  await shot(page, '12-error-screen')
  await page.unroute('**/src/pages/board/BoardPage.jsx*')

  // ── 로그아웃 ───────────────────────────────────────────────────────
  await page.goto(`${BASE_URL}/t`)
  await page.waitForSelector('[data-teacher-home]')
  await page.click('[data-sign-out]')
  await page.waitForSelector('[data-sign-in-gate]', { timeout: 15000 })
  check('[로그아웃]: 화면이 새로 열리고 로그인 화면이 나온다', (await count(page, '[data-class-card]')) === 0)

  check('콘솔 오류 없음', teacher.errors.length === 0, teacher.errors.slice(0, 5).join(' | '))
  if (SHOTS) console.log(['(걸러 낸 콘솔 글까지 모두)', ...teacher.all].join('\n').slice(0, 6000))
} catch (error) {
  check('시험이 끝까지 돌았다', false, error.stack ?? String(error))
} finally {
  await browser.close()
}
report('선생님 화면')
