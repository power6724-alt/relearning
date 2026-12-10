// 내 수업·수업 설계 시험 (docs/board-design.md 18.5, 18.7 "실제 크롬"): 설정(교시·시간표·과목·단원) → 수업 설계(단원 → 수업명, 자료 4가지,
// 두 반 배정 → 시각 자동) → 반 카드의 다음 수업 → [수업 입장] → 학생 입장 → 대기 화면 → [수업 시작] → 학생 판서 → 유튜브 영상 틀 → 웹 URL 카드
// → [수업 끝내기] → 차시 목록 "종료". 수업 목록·거르기, 이 차시 지우기, 다른 선생님에게는 아무것도 안 보임, 휴대폰 폭(360px).
// 유튜브 주소는 이 시험 안에서 가짜 응답으로 바꾼다(밖으로 요청을 보내지 않는다).
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/lessons.mjs"
// 이름은 모두 가짜다(학생01).
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_UNITS } from '../../src/config/defaultUnits.js'
import { formatWhen, kstDate, kstTime, nextSlot } from '../../src/lib/schedule.js'
import { countUnits, parseUnits, unitTitle } from '../../src/lib/units.js'
import { admin, adminPatch, joinCode, roomCode, seedClass } from '../rtdb/kit.js'
import { BASE_URL, createChecker, launch, makeTestPdf, newTabletContext, sleep, watchConsole } from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'lessons-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()

const RUN = Math.random().toString(36).slice(2, 8)
const VIDEO = 'dQw4w9WgXcQ'
const BELLS = ['09:00', '09:55', '10:50', '11:45', '13:35', '14:30', '15:25']

async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(50)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const text = async (page, sel) => ((await page.locator(sel).first().innerText()) ?? '').replace(/\s+/g, ' ').trim()
const seen = (page, sel, ms = 8000) => page.waitForSelector(sel, { timeout: ms }).then(() => true, () => false)
const where = (page) => new URL(page.url()).pathname

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  await context.route(/youtube-nocookie\.com|youtube\.com/, (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>영상</title><body style="background:#222"></body>' }))
  await context.route(/i\.ytimg\.com/, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>' }))
  const page = await context.newPage()
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed'] })
  return { context, page, errors }
}

/** 선생님 로그인과 등록 (entry-b의 방법) */
async function signIn(page, name) {
  await page.goto(`${BASE_URL}/t?emu=1&as=${name}`)
  await page.click('[data-sign-in]')
  await page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
  const uid = (await page.textContent('[data-teacher-uid]')).trim()
  await admin('PUT', `teachers/${uid}`, true)
  await page.click('[data-recheck]')
  await page.waitForSelector('[data-teacher-home]', { timeout: 15000 })
  return uid
}

/** 가로로 넘치는 것이 없는가 (휴대폰 폭) */
const fitsWidth = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/lessons.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사')
    const student = await newEnv(browser, '학생')
    const other = await newEnv(browser, '다른 교사')
    const page = teacher.page
    const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true })

    // ── 준비: 교사, 반 둘(8반·9반) ──
    const uid = await signIn(page, `plan${RUN}`)
    await admin('PUT', `mine/${uid}/join`, joinCode())
    const A = await seedClass(uid, { o: 8, pins: { u10801: '1111' } })
    const B = await seedClass(uid, { o: 9, p: '109', students: { u10901: '학생01' } })
    await page.reload()
    await page.waitForSelector(`[data-class-card="${B}"]`, { timeout: 15000 })
    check('첫 화면 위에 [수업 설계] [수업 목록] [설정] [명단 올리기], 반 카드에 [빈 수업 열기] [명단·차시], 배정 없으면 "배정된 수업이 없어요"',
      (await count(page, '[data-home-nav] [data-new-lesson]')) === 1 && (await count(page, '[data-home-nav] [data-lessons-link]')) === 1 && (await count(page, '[data-home-nav] [data-settings-link]')) === 1 &&
        (await count(page, '[data-home-nav] [data-open-import]')) === 1 &&
        (await text(page, `[data-class-card="${A}"] [data-open-lesson]`)) === '빈 수업 열기' &&
        (await text(page, `[data-class-card="${A}"] [data-class-link]`)) === '명단·차시' &&
        (await seen(page, `[data-class-card="${A}"] [data-next-lesson=""]`)) && (await count(page, '[data-enter-next]')) === 0)

    // ── 1. 설정: 교시 시각(빈 칸 거절), 수업 길이, 시간표, 과목·단원 ──
    await page.click('[data-settings-link]')
    await page.waitForSelector('[data-bells-form]', { timeout: 10000 })
    for (const [i, time] of BELLS.entries()) if (i !== 2) await page.fill(`[data-bell="${i + 1}"]`, time)
    await page.click('[data-save-bells]')
    const gapError = (await seen(page, '[data-bells-error]')) ? await text(page, '[data-bells-error]') : ''
    check('교시 시각: 3교시를 비우고 저장하면 거절, 우리말 안내, DB에 쓰지 않음', gapError === '3교시 시각이 비어 있어요. 1교시부터 빈 칸 없이 적어 주세요.' && (await admin('GET', `mine/${uid}/bells`)) === null, gapError)
    await page.fill('[data-bell="3"]', BELLS[2])
    await page.fill('[data-len]', '45')
    await page.click('[data-save-bells]')
    check('교시 7개·수업 길이 45분 저장', (await seen(page, '[data-bells-saved]')) && (await admin('GET', `mine/${uid}/bells`)) === BELLS.join(',') && (await admin('GET', `mine/${uid}/len`)) === 45)
    check('시간표 격자: 시각이 있는 교시만(7줄) × 월~금(5칸) × 반 둘', await waitFor(async () => (await count(page, `[data-tt-class="${A}"] [data-tt]`)) === 35 && (await count(page, `[data-tt-class="${B}"] [data-tt]`)) === 35))
    for (const cell of ['1:2', '3:3']) {
      await page.click(`[data-tt-class="${A}"] [data-tt="${cell}"]:not([disabled])`)
      await waitFor(async () => !(await page.locator(`[data-tt-class="${A}"] [data-tt="1:1"]`).isDisabled()))
    }
    for (const cell of ['2:1', '4:4', '2:5']) {
      await page.click(`[data-tt-class="${B}"] [data-tt="${cell}"]:not([disabled])`)
      await waitFor(async () => !(await page.locator(`[data-tt-class="${B}"] [data-tt="1:1"]`).isDisabled()))
    }
    await waitFor(async () => (await admin('GET', `classes/${B}/tt`)) === '2:1,5;4:4')
    check('시간표를 누르는 대로 저장: 8반 "1:2;3:3", 9반 "2:1,5;4:4"', (await admin('GET', `classes/${A}/tt`)) === '1:2;3:3' && (await admin('GET', `classes/${B}/tt`)) === '2:1,5;4:4')

    await page.fill('[data-new-subject]', '한국사2')
    await page.click('[data-add-subject-submit]')
    await page.waitForSelector('[data-subject-name="한국사2"]', { timeout: 8000 })
    const box = '[data-subject-name="한국사2"]'
    await page.selectOption(`${box} [data-preset]`, '한국사2')
    await page.click(`${box} [data-fill-preset]`)
    const want = countUnits(parseUnits(DEFAULT_UNITS['한국사2']))
    const shown = await page.getAttribute(`${box} [data-units-count]`, 'data-units-count')
    check('과목 더하기 → [처음 목록 넣기](한국사2) → 미리보기 개수가 기본 목록과 같다', shown === `${want.big},${want.mid},${want.small}` && want.mid > 0, `${shown} / ${JSON.stringify(want)}`)
    // 처음 목록에는 소단원이 없다. 선생님이 하듯 첫 중단원 아래에 소단원 두 줄을 적어 넣는다
    const unitLines = DEFAULT_UNITS['한국사2'].split('\n')
    const UNITS = [...unitLines.slice(0, 2), '    1. 시험 소단원 하나', '    2. 시험 소단원 둘', ...unitLines.slice(2)].join('\n')
    await page.fill(`${box} [data-units]`, UNITS)
    await page.click(`${box} [data-save-subject]`)
    await seen(page, `${box} [data-subject-saved]`)
    const subjects = (await admin('GET', `mine/${uid}/subjects`)) ?? {}
    const sid = Object.keys(subjects)[0]
    check('과목 저장: 이름과 단원 목록 글자열(소단원을 적어 넣은 것)이 DB에', subjects[sid]?.name === '한국사2' && subjects[sid]?.units === UNITS)
    for (const c of [A, B]) {
      await page.waitForSelector(`[data-class-subject="${c}"]:not([disabled]) option[value="${sid}"]`, { state: 'attached', timeout: 8000 })
      await page.selectOption(`[data-class-subject="${c}"]`, sid)
      await waitFor(async () => (await admin('GET', `classes/${c}/subject`)) === sid)
    }
    check('반의 과목을 고르면 바로 저장', (await admin('GET', `classes/${A}/subject`)) === sid && (await admin('GET', `classes/${B}/subject`)) === sid)
    await page.setViewportSize({ width: 360, height: 740 })
    check('설정 화면: 휴대폰 폭(360px)에서 가로로 넘치지 않는다', await fitsWidth(page))
    await shot(teacher.page, '01-settings-phone')
    await page.setViewportSize({ width: 1280, height: 800 })

    // ── 2. 수업 설계: 단원 → 수업명, 자료 4가지, 두 반 배정 ──
    await page.click('[data-back]')
    await page.click('[data-home-nav] [data-new-lesson]')
    await page.waitForSelector('[data-lesson-editor="new"]', { timeout: 10000 })
    check('새 수업 설계: 과목이 하나면 그 과목, 차시 번호 1, 수업명은 과목 이름', (await page.inputValue('[data-lesson-subject]')) === sid && (await page.inputValue('[data-lesson-no]')) === '1' && (await page.inputValue('[data-lesson-title]')) === '한국사2')
    const tree = parseUnits(UNITS)
    const [big] = tree
    const [mid] = big.children
    const [small, small2] = mid.children
    await page.selectOption('[data-unit="1"]', big.label)
    await page.selectOption('[data-unit="2"]', mid.label)
    await page.selectOption('[data-unit="3"]', small.label)
    const auto = await page.inputValue('[data-lesson-title]')
    check('대·중·소단원을 고르면 수업명이 "한국사2. {소단원 이름(번호 뗌)}"', auto === unitTitle('한국사2', [big.label, mid.label, small.label]), auto)
    await page.selectOption('[data-unit="3"]', small2.label)
    const auto2 = await page.inputValue('[data-lesson-title]')
    const TITLE = '한국사2. 시험 수업'
    await page.fill('[data-lesson-title]', TITLE)
    await page.selectOption('[data-unit="3"]', small.label)
    check('단원을 바꾸면 수업명도 바뀌고, 직접 고친 뒤에는 단원을 바꿔도 그대로', auto2 === unitTitle('한국사2', [small2.label]) && (await page.inputValue('[data-lesson-title]')) === TITLE, auto2)
    const TOPIC = '수업 설계 화면을 시험한다.'
    const NOTICE = '교과서 120쪽을 펴 두세요.'
    await page.fill('[data-lesson-topic]', TOPIC)
    await page.fill('[data-lesson-notice]', NOTICE)

    await page.click('[data-add-mat="w"]')
    await page.setInputFiles('[data-pdf-pick]', { name: '시험 자료.pdf', mimeType: 'application/pdf', buffer: makeTestPdf([{ width: 960, height: 540, color: [1, 1, 1] }, { width: 595, height: 842, color: [0.9, 0.9, 1] }]) })
    const pdfRow = await seen(page, '[data-mat-kind="p"]', 15000)
    check('[PDF]: 고른 파일의 쪽수를 읽어 자료 줄에 "2쪽", 제목은 파일 이름', pdfRow && (await text(page, '[data-mat-kind="p"]')).includes('2쪽') && (await text(page, '[data-mat-kind="p"]')).includes('시험 자료'))
    await page.click('[data-add-mat="y"]')
    await page.fill('[data-link-url]', 'https://example.com/video')
    await page.click('[data-link-add]')
    const ytError = (await seen(page, '[data-link-error]')) ? await text(page, '[data-link-error]') : ''
    await page.fill('[data-link-url]', `https://youtu.be/${VIDEO}?si=abc`)
    await page.click('[data-link-add]')
    await page.click('[data-add-mat="u"]')
    await page.fill('[data-link-url]', 'http://example.org')
    await page.click('[data-link-add]')
    const urlError = (await seen(page, '[data-link-error]')) ? await text(page, '[data-link-error]') : ''
    await page.fill('[data-link-url]', 'example.org/page')
    await page.fill('[data-link-title]', '예시 자료')
    await page.click('[data-link-add]')
    const kinds = () => page.evaluate(() => [...document.querySelectorAll('[data-mat]')].map((el) => el.dataset.matKind).join(''))
    check('[유튜브]·[웹 URL]: 잘못된 주소는 links.js의 안내로 거절, 맞으면 줄이 생긴다 (자료 4가지: 화이트보드·PDF·유튜브·웹 URL)',
      /유튜브/.test(ytError) && urlError === 'https://로 시작하는 주소만 쓸 수 있어요.' && (await kinds()) === 'wpyu', `${ytError} / ${urlError} / ${await kinds()}`)
    await page.click('[data-mat-kind="u"] [data-mat-up]')
    const afterUp = await kinds()
    await page.click('[data-mat-kind="u"] [data-mat-down]')
    await page.click('[data-add-mat="w"]')
    const withExtra = await kinds()
    await page.locator('[data-mat-kind="w"] [data-mat-remove]').last().click()
    check('자료 ↑ ↓ 로 순서 바꾸기, 빼기', afterUp === 'wpuy' && withExtra === 'wpyuw' && (await kinds()) === 'wpyu', `${afterUp} ${withExtra}`)

    const now = Date.now()
    const slotA = nextSlot({ tt: '1:2;3:3', bells: BELLS, after: now })
    const slotB = nextSlot({ tt: '2:1,5;4:4', bells: BELLS, after: now })
    await page.click(`[data-assign="${A}"] [data-assign-check]`)
    await page.click(`[data-assign="${B}"] [data-assign-check]`)
    const valueOf = async (c) => ({ date: await page.inputValue(`[data-assign="${c}"] [data-assign-date]`), period: await page.inputValue(`[data-assign="${c}"] [data-assign-period]`) })
    const [vA, vB] = [await valueOf(A), await valueOf(B)]
    const periodOfSlot = (ms) => String(BELLS.indexOf(kstTime(ms)) + 1)
    check('반을 체크하면 그 반 시간표의 다음 수업 날짜·교시가 저절로 채워진다 (한국 시각)',
      vA.date === kstDate(slotA) && vA.period === periodOfSlot(slotA) && vB.date === kstDate(slotB) && vB.period === periodOfSlot(slotB),
      `${JSON.stringify(vA)} ${kstDate(slotA)} ${kstTime(slotA)} / ${JSON.stringify(vB)} ${kstDate(slotB)} ${kstTime(slotB)}`)
    const firstOption = await page.evaluate((c) => document.querySelector(`[data-assign="${c}"] [data-assign-period] option`).textContent, A)
    check('교시 고르기: 그 날짜 요일의 시간표 교시가 맨 앞에 "(시간표)"로', firstOption.includes('(시간표)') && firstOption.startsWith(`${periodOfSlot(slotA)}교시`), firstOption)
    await page.setViewportSize({ width: 360, height: 740 })
    check('수업 설계 화면: 휴대폰 폭(360px)에서 가로로 넘치지 않는다', await fitsWidth(page))
    await shot(teacher.page, '02-editor-phone')
    await page.setViewportSize({ width: 1280, height: 800 })

    // 저장하지 않고 나가려 하면 묻는다
    await page.click('[data-back]')
    const asked = await seen(page, '[data-dialog]', 3000)
    await page.click('[data-dialog-cancel]')
    check('저장하지 않고 [← 수업 목록]을 누르면 한 번 묻고, [계속 고치기]면 그대로', asked && where(page) === '/t/lesson/new' && (await count(page, '[data-dialog]')) === 0)
    // 태블릿의 뒤로 가기(손짓·키)에도 묻는다
    await page.goBack()
    const askedBack = await seen(page, '[data-dialog]', 3000)
    await page.click('[data-dialog-cancel]')
    check('저장하지 않고 뒤로 가기를 해도 한 번 묻고, [계속 고치기]면 그대로(고친 내용 그대로)', askedBack && where(page) === '/t/lesson/new' && (await count(page, '[data-dialog]')) === 0 && (await page.inputValue('[data-lesson-title]')) === TITLE)

    await page.click('[data-save-lesson]')
    const moved = await waitFor(async () => /^\/t\/lesson\/l[A-Za-z0-9]{7}$/.test(where(page)), 10000)
    const id = where(page).split('/').pop()
    await page.waitForSelector(`[data-lesson-editor="${id}"]`, { timeout: 10000 })
    const saved = (await admin('GET', `lessons/${id}`)) ?? {}
    const mats = Object.entries(saved.mats ?? {}).map(([k, v]) => [k, JSON.parse(v)]).sort((a, b) => a[1].o - b[1].o)
    check('[저장]: 주소가 /t/lesson/{차시}로 바뀌고 "저장했어요", 다시 열어도 같은 값',
      moved && (await seen(page, '[data-editor-saved]')) && (await page.inputValue('[data-lesson-title]')) === TITLE && (await kinds()) === 'wpyu' && (await page.getAttribute('[data-lesson-editor]', 'data-dirty')) === '')
    check('DB의 차시: 과목·번호·단원 경로·수업명·학습주제·공지, 자료 4개(순서 1~4), 두 반의 시각, 내 차시 목록',
      saved.owner === uid && saved.s === sid && saved.no === 1 && saved.u === [big.label, mid.label, small.label].join('|') && saved.title === TITLE && saved.topic === TOPIC && saved.notice === NOTICE &&
        mats.map(([, v]) => `${v.k}${v.o}`).join() === 'w1,p2,y3,u4' && mats[1][1].n === 2 && mats[2][1].u === `https://www.youtube.com/watch?v=${VIDEO}` && mats[3][1].u === 'https://example.org/page' && mats[3][1].t === '예시 자료' &&
        saved.classes?.[A]?.at === slotA && saved.classes?.[B]?.at === slotB && typeof saved.created === 'number' && (await admin('GET', `mine/${uid}/lessons/${id}`)) === true,
      JSON.stringify(saved).slice(0, 400))

    // 다음 수업 판단을 보려고 8반에 더 늦은 차시 하나를 관리자 권한으로 넣는다
    const later = `l${roomCode().slice(1)}` // 차시 키 모양: 'l' + 방 코드와 같은 7글자
    await adminPatch({ [`lessons/${later}`]: { owner: uid, s: sid, no: 2, title: '한국사2. 다음 차시', created: Date.now(), classes: { [A]: { at: slotA + 7 * 86400e3 } } }, [`mine/${uid}/lessons/${later}`]: true })

    // ── 3. 수업 목록 ──
    await page.goto(`${BASE_URL}/t/lessons?emu=1`)
    await page.waitForSelector(`[data-lesson-item="${later}"]`, { timeout: 15000 })
    const order = await page.evaluate(() => [...document.querySelectorAll('[data-lesson-item]')].map((el) => el.dataset.lessonItem))
    const row = await text(page, `[data-lesson-item="${id}"]`)
    check('수업 목록: 차시 번호순, 줄마다 번호·수업명·배정된 반과 날짜·상태 "예정", [고치기]',
      order.join() === `${id},${later}` && row.includes('1차시') && row.includes(TITLE) && row.includes(`1학년 8반 ${formatWhen(slotA, BELLS)}`) && row.includes('1학년 9반') && /예정/.test(row) &&
        (await page.getAttribute(`[data-lesson-item="${id}"] [data-edit-lesson]`, 'href')) === `/t/lesson/${id}`,
      row)
    await page.selectOption('[data-subject-filter]', '-')
    const none = await count(page, '[data-lesson-item]')
    await page.selectOption('[data-subject-filter]', sid)
    check('과목으로 거르기: "과목 없음"이면 0개, 한국사2면 2개', none === 0 && (await count(page, '[data-lesson-item]')) === 2)

    // ── 4. 반 카드의 다음 수업 → [수업 입장] → 대기 화면 ──
    await page.goto(`${BASE_URL}/t?emu=1`)
    await page.waitForSelector(`[data-class-card="${A}"] [data-next-lesson="${id}"]`, { timeout: 15000 })
    const nextA = await text(page, `[data-class-card="${A}"] [data-next-lesson]`)
    check('반 카드: 과목, "다음 수업 {날짜 교시} · 1차시 {수업명}"(가장 이른 것), [수업 입장]',
      nextA === `다음 수업 ${formatWhen(slotA, BELLS)} · 1차시 ${TITLE}` && (await text(page, `[data-class-card="${A}"] [data-class-subject]`)).startsWith('한국사2') && (await count(page, `[data-class-card="${A}"] [data-enter-next]`)) === 1,
      nextA)
    await page.click(`[data-class-card="${A}"] [data-enter-next]:not([disabled])`)
    const waiting = await seen(page, '[data-waiting="teacher"]', 20000)
    const room = where(page).slice(3)
    check('[수업 입장]: /t/{방}의 대기 화면, 방에 차시, 시작 전(started false), 자료 4개 복사, 대기 정보, 차시 배정에 방',
      waiting && (await admin('GET', `rooms/${room}/lesson`)) === id && (await admin('GET', `live/${room}/started`)) === false &&
        Object.keys((await admin('GET', `meta/${room}/mats`)) ?? {}).length === 4 && JSON.parse((await admin('GET', `meta/${room}/info`)) ?? '{}').notice === NOTICE &&
        (await admin('GET', `lessons/${id}/classes/${A}/room`)) === room,
      room)

    // ── 5. 학생 입장 → 대기 화면 → [수업 시작] → 판서 ──
    await student.page.goto(`${BASE_URL}/c/${A}?emu=1`)
    await student.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
    await student.page.fill('[data-entry-number]', '1')
    await student.page.fill('[data-entry-pin]', '1111')
    await student.page.click('[data-entry-submit]')
    check('학생 대기 화면: 공지·학습주제·남은 시간', (await seen(student.page, '[data-waiting="student"]', 20000)) && (await text(student.page, '[data-wait-notice]')) === NOTICE && (await text(student.page, '[data-wait-topic]')) === TOPIC && (await count(student.page, '[data-countdown]')) === 1)
    await page.click('[data-start-lesson]')
    const boards = (await seen(page, '[data-board-root][data-role="teacher"]', 20000)) && (await seen(student.page, '[data-board-root][data-role="student"]', 20000))
    check('[수업 시작]: 교사·학생 모두 판서 화면', boards && (await admin('GET', `live/${room}/started`)) === true)
    await page.click('[data-material="m3"]')
    check('교사가 유튜브 자료로 가면 학생 화면에 영상 틀', await seen(student.page, `iframe[data-youtube-frame="${VIDEO}"]`, 10000))
    await page.click('[data-material="m4"]')
    check('웹 URL 자료로 가면 학생 화면에 주소 카드', (await seen(student.page, '[data-link-card]', 10000)) && (await text(student.page, '[data-link-address]')) === 'https://example.org/page')

    // ── 6. 반 화면의 차시 목록: 진행 → [수업 끝내기] → 종료 ──
    await page.goto(`${BASE_URL}/t/class/${A}?emu=1`)
    await page.waitForSelector(`[data-plan-row="${id}"]`, { timeout: 15000 })
    const planOrder = await page.evaluate(() => [...document.querySelectorAll('[data-plan-row]')].map((el) => el.dataset.planRow))
    check('반 화면 맨 위의 차시 목록: 시작 시각순, 열린 수업은 "진행"과 [들어가기]',
      planOrder.join() === `${id},${later}` && (await waitFor(async () => (await page.getAttribute(`[data-plan-row="${id}"]`, 'data-plan-status')) === 'live')) &&
        (await page.getAttribute(`[data-plan-row="${id}"] [data-plan-go]`, 'href')) === `/t/${room}` && (await text(page, `[data-plan-row="${id}"] [data-plan-state]`)) === '진행' &&
        (await page.evaluate(() => document.querySelector('[data-plans]').compareDocumentPosition(document.querySelector('[data-roster]')) & Node.DOCUMENT_POSITION_FOLLOWING)) > 0)
    await page.click('[data-end-lesson]')
    await page.click('[data-dialog-ok]')
    const ended = await waitFor(async () => (await page.getAttribute(`[data-plan-row="${id}"]`, 'data-plan-status')) === 'done', 10000)
    check('[수업 끝내기] → 차시 목록 "종료", [들어가기]·[이어서 열기], 차시 수업의 방은 "지난 수업(빈 수업)"에 없다',
      ended && (await text(page, `[data-plan-row="${id}"] [data-plan-state]`)) === '종료' && (await count(page, `[data-plan-row="${id}"] [data-plan-resume]`)) === 1 &&
        (await admin('GET', `lessons/${id}/classes/${A}/done`)) === true && (await count(page, '[data-lesson-row]')) === 0 && (await count(page, `[data-plan-row="${later}"] [data-plan-enter]`)) === 1)
    check('학생은 수업이 끝나 나가진다', await waitFor(async () => (await count(student.page, '[data-board-root]')) === 0, 10000))
    await shot(teacher.page, '03-class-plans')

    // 끝낸 수업은 다음 수업이 아니다: 8반 카드의 다음 수업은 2차시
    await page.goto(`${BASE_URL}/t?emu=1`)
    check('수업을 끝내면 반 카드의 다음 수업은 그다음 차시(2차시)', await seen(page, `[data-class-card="${A}"] [data-next-lesson="${later}"]`, 15000))

    // ── 7. 이 차시 지우기 ──
    await page.goto(`${BASE_URL}/t/lesson/${later}?emu=1`)
    await page.waitForSelector(`[data-lesson-editor="${later}"]`, { timeout: 15000 })
    await page.click('[data-delete-plan]')
    await page.click('[data-dialog-ok]')
    const gone = await waitFor(async () => where(page) === '/t/lessons' && (await admin('GET', `lessons/${later}`)) === null && (await admin('GET', `mine/${uid}/lessons/${later}`)) === null, 10000)
    check('[이 차시 지우기]: 묻고 지운 뒤 수업 목록으로, 남은 차시 하나', gone && (await waitFor(async () => (await count(page, '[data-lesson-item]')) === 1)))

    // ── 8. 다른 선생님에게는 아무것도 보이지 않는다 ──
    await signIn(other.page, `other${RUN}`)
    const noCards = (await seen(other.page, '[data-no-class]', 10000)) && (await count(other.page, '[data-class-card]')) === 0
    await other.page.goto(`${BASE_URL}/t/lessons?emu=1`)
    const noLessons = await seen(other.page, '[data-no-lessons]', 15000)
    await other.page.goto(`${BASE_URL}/t/lesson/${id}?emu=1`)
    const noSuch = await seen(other.page, '[data-no-such-lesson]', 15000)
    await other.page.goto(`${BASE_URL}/t/settings?emu=1`)
    await other.page.waitForSelector('[data-bells-form]', { timeout: 15000 })
    const otherBells = await other.page.inputValue('[data-bell="1"]')
    check('다른 선생님: 반 카드 없음, 수업 목록 비어 있음, 남의 차시 주소는 "찾을 수 없어요", 설정도 비어 있음',
      noCards && noLessons && noSuch && otherBells === '' && (await count(other.page, '[data-subject]')) === 0)

    const errors = [...teacher.errors, ...student.errors, ...other.errors]
    check('콘솔 오류·경고 없음', errors.length === 0, errors.slice(0, 6).join(' | ').slice(0, 900))
  } catch (error) {
    check('시험이 도중에 멈췄다', false, String(error?.stack ?? error).slice(0, 700))
  } finally {
    await browser.close()
  }
  report('내 수업·수업 설계: 설정 → 수업 설계 → 다음 수업 → 수업 입장 → 종료 (에뮬레이터)')
}

await main()
