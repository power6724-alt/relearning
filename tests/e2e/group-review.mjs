// 모둠 수업의 틀(수업 설계)과 클래스보드 결과 시험 (docs/board-design.md 22.3, 22.5 "클래스보드"): 크롬 창 셋(교사, 학생 둘)과 Firebase 에뮬레이터.
// 수업 설계에서 모둠 수업 틀 둘(2모둠·이름순 / 2모둠·저장한 구성 "가 구성") → 저장 → [수업 입장] → 방에 같은 줄 → [수업 시작] → 첫 모둠 자료의 설정 창이
// 틀로 채워져 열린다 → 저장·시작 → 1모둠 두 학생이 쓴다 → [모둠 종료] → 둘째 자료는 저장한 구성으로 채워진다 → 수업 끝내기
// → 선생님 클래스보드의 "모둠 수업" 열 → 결과 격자(작은 화면·모둠원) → 1모둠 필기 열람(두 사람의 필기)·[PDF] → 학생이 집에서 들어와 2모둠을 연다.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/group-review.mjs"
// 이름은 모두 가짜다(학생가 …).
import fs from 'node:fs'
import { PDFDocument, PDFName } from 'pdf-lib'
import { ID, admin, adminPatch, seedClass } from '../rtdb/kit.js'
import { encodeStroke } from '../../src/board/ink/codec.js'
import { BASE_URL, capture, createChecker, lessonMenu, launch, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const { check, report } = createChecker()
const RUN = Math.random().toString(36).slice(2, 8)
// 이름순(가 나 다 라)이 번호순과 다르게: 1모둠 = 02·04, 2모둠 = 03·01
const STUDENTS = { u10801: '학생라', u10802: '학생가', u10803: '학생다', u10804: '학생나' }
const PINS = { u10801: '1111', u10802: '2222', u10803: '3333', u10804: '4444' }
const TEAM = { name: '가 구성', who: { u10801: 'g01', u10803: 'g01', u10802: 'g02', u10804: 'g02' } }
const TITLE = '모둠 결과 시험'
const MAGENTA = 0xd000d0

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(80)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const text = async (page, sel) => ((await page.locator(sel).first().innerText()) ?? '').replace(/\s+/g, ' ').trim()
const has = (page, sel, ms = 10000) => page.waitForSelector(sel, { timeout: ms }).then(() => true, () => false)
const chips = (page, g) => page.$$eval(`[data-group="${g}"] [data-chip]`, (els) => els.map((el) => el.dataset.chip).sort().join())
const same = (a, b) => [...a].sort().join() === [...b].sort().join()

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed', 'willReadFrequently', 'set at /presence/'] })
  return { context, page, cdp, errors, label }
}
/** 모둠 판의 판 좌표(bu) → 화면 좌표로 펜 선 하나 */
async function penLine(env, y) {
  const g = await env.page.evaluate(() => {
    const v = window.__group.engine.getDebugStats().view
    const r = document.querySelector('[data-group-board] [data-live-canvas]').getBoundingClientRect()
    return { s: v.s, tx: v.tx + r.left, ty: v.ty + r.top }
  })
  const pts = Array.from({ length: 16 }, (_, i) => ({ x: g.tx + (700 + (400 * i) / 15) * g.s, y: g.ty + y * g.s }))
  await penStroke(env.cdp, pts)
  await sleep(250)
}
const groupReady = (page, g) =>
  waitFor(() => page.evaluate((key) => Boolean(document.querySelector(`[data-group-board="${key}"]`)) && window.__group?.g === key && window.__group.engine.getDebugStats().stage?.w > 0, g), 15000)
/** 필기 열람 판에서 판 좌표 y 둘레(가로 650~1150 bu)의 test 픽셀 수 */
async function viewerInk(page, y, test) {
  const g = await page.evaluate(() => {
    const v = window.__reviewViewer.engine.getDebugStats().view
    const r = document.querySelector('[data-review-viewer] [data-live-canvas]').getBoundingClientRect()
    return { s: v.s, tx: v.tx + r.left, ty: v.ty + r.top }
  })
  const pic = await capture(page)
  return pic.count({ x: g.tx + 650 * g.s, y: g.ty + (y - 40) * g.s, width: 500 * g.s, height: 80 * g.s }, test)
}
const dark = (c) => c[0] < 110 && c[1] < 110 && c[2] < 120
const magenta = (c) => Math.abs(c[0] - 0xd0) < 50 && c[1] < 70 && Math.abs(c[2] - 0xd0) < 50
/** 결과 격자 카드의 작은 화면에서 종이색과 크게 다른 점의 수 */
const thumbInk = (page, g) =>
  page.evaluate((key) => {
    const canvas = document.querySelector(`[data-group-results] [data-group-thumb="${key}"] canvas`)
    if (!canvas || canvas.width === 0) return -1
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    const [r0, g0, b0] = [data[0], data[1], data[2]]
    let n = 0
    for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - r0) + Math.abs(data[i + 1] - g0) + Math.abs(data[i + 2] - b0) > 90) n += 1
    return n
  }, g)
async function enterStudent(env, classId, number) {
  await env.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
  await env.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
  await env.page.fill('[data-entry-number]', String(number))
  await env.page.fill('[data-entry-pin]', PINS[`u1080${number}`])
  await env.page.click('[data-entry-submit]')
}
/** 수업 보드의 모둠 수업 열 → 결과 격자 → 그 모둠의 필기 열람 */
async function openGroupViewer(page, g) {
  await page.click('[data-lesson-column="group"] [data-lesson-mat="m1"]:not([disabled])')
  await page.waitForSelector('[data-group-results="m1"] [data-result-card]', { timeout: 15000 })
  await page.click(`[data-result-open="${g}"]`)
  await page.waitForSelector(`[data-review-group="m1/${g}"]`, { timeout: 15000 })
  return waitFor(() => page.evaluate(() => Boolean(window.__reviewViewer?.engine?.getDebugStats().stage?.w > 0)), 15000)
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/group-review.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  try {
    const teacher = await newEnv(browser, '교사')
    const A = await newEnv(browser, '학생가')
    const B = await newEnv(browser, '학생나')
    const tp = teacher.page

    // ── 준비: 교사 로그인·등록, 네 명 반, 그 반에 저장한 구성 "가 구성" ──
    await tp.goto(`${BASE_URL}/t?emu=1&as=greview${RUN}`)
    await tp.click('[data-sign-in]')
    await tp.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await tp.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true)
    const classId = await seedClass(uid, { students: STUDENTS, pins: PINS })
    await admin('PUT', `teams/${classId}/kteamabc`, { name: TEAM.name, n: 2, who: TEAM.who, at: Date.now() })
    await tp.click('[data-recheck]')
    await tp.waitForSelector('[data-teacher-home]', { timeout: 15000 })

    // ── 1. 수업 설계: 모둠 수업 틀 둘 → 저장 ──
    await tp.goto(`${BASE_URL}/t/lesson/new?emu=1`)
    await tp.waitForSelector('[data-lesson-editor="new"]', { timeout: 15000 })
    await tp.fill('[data-lesson-title]', TITLE)
    await tp.click('[data-add-group-template]')
    await tp.waitForSelector('[data-group-template-form]')
    const topic0 = await tp.inputValue('[data-template-topic]')
    await tp.click('[data-template-mode="name"]')
    await tp.click('[data-template-add]')
    await tp.click('[data-add-group-template]')
    await tp.fill('[data-template-topic]', '구성 시험')
    await tp.click('[data-template-mode="team"]')
    const teamPick = await waitFor(async () => (await count(tp, `[data-template-team] option[value="${TEAM.name}"]`)) === 1, 10000)
    const teamLabel = teamPick ? ((await tp.textContent(`[data-template-team] option[value="${TEAM.name}"]`)) ?? '').trim() : ''
    await tp.selectOption('[data-template-team]', TEAM.name)
    await tp.click('[data-template-add]')
    const rows = await tp.$$eval('[data-mat-group]', (els) => els.map((el) => el.textContent.trim()))
    check('설계: [모둠 수업] 창의 주제 처음 값은 수업명, 저장한 구성 목록에 "가 구성 (1학년 8반)", 자료 줄 "모둠 수업 · 2모둠 · …"',
      topic0 === TITLE && teamLabel === `${TEAM.name} (1학년 8반)` && rows[0] === '모둠 수업 · 2모둠 · 이름순 · 화이트보드' && rows[1] === `모둠 수업 · 2모둠 · 구성 "${TEAM.name}" · 화이트보드`,
      JSON.stringify({ topic0, teamLabel, rows }))
    await tp.click(`[data-assign="${classId}"] [data-assign-check]`)
    await tp.click('[data-save-lesson]')
    await tp.waitForURL(/\/t\/lesson\/l[a-z0-9]{7}$/, { timeout: 15000 })
    const lessonId = new URL(tp.url()).pathname.split('/').pop()
    const mats = (await admin('GET', `lessons/${lessonId}/mats`)) ?? {}
    const m1 = JSON.parse(mats.m1 ?? '{}')
    const m2 = JSON.parse(mats.m2 ?? '{}')
    check('저장: lessons/{차시}/mats에 모둠 줄 {"k":"g",t,o,n,mode}과 team 줄 (교재 없음)',
      m1.k === 'g' && m1.t === TITLE && m1.o === 1 && m1.n === 2 && m1.mode === 'name' && m1.bk === undefined && m2.k === 'g' && m2.t === '구성 시험' && m2.team === TEAM.name && m2.mode === 'random' && m2.n === 2,
      JSON.stringify(mats))
    await tp.reload()
    check('다시 열어도 모둠 자료 줄 둘이 남는다', (await has(tp, '[data-mat="m2"][data-mat-kind="g"]', 15000)) && (await count(tp, '[data-mat-kind="g"]')) === 2)

    // ── 2. [수업 입장] → 방의 자료 → [수업 시작] → 틀로 채운 설정 창 ──
    await tp.click(`[data-assign="${classId}"] [data-assign-enter]:not([disabled])`)
    await tp.waitForSelector('[data-waiting="teacher"]', { timeout: 20000 })
    const room = new URL(tp.url()).pathname.split('/').pop()
    const roomMats = (await admin('GET', `meta/${room}/mats`)) ?? {}
    check('[수업 입장]: 방의 자료가 설계의 줄과 글자 그대로 같다', roomMats.m1 === mats.m1 && roomMats.m2 === mats.m2, JSON.stringify(roomMats))
    await tp.click('[data-start-lesson]')
    const setupOpen = await has(tp, '[data-group-setup][data-group-template="on"]', 20000)
    await waitFor(async () => (await chips(tp, 'g01')).split(',').filter(Boolean).length === 2, 8000)
    const setup = {
      topic: await tp.inputValue('[data-group-topic-input]').catch(() => ''),
      n: await tp.inputValue('[data-group-count]').catch(() => ''),
      name: await tp.getAttribute('[data-compose="name"]', 'aria-pressed').catch(() => ''),
      g01: await chips(tp, 'g01'),
      g02: await chips(tp, 'g02'),
    }
    check('[수업 시작] 뒤 첫 모둠 자료: 설정 창이 틀로 채워져 열린다 (주제, 2모둠, 이름순이 명단에 적용됨)',
      setupOpen && setup.topic === TITLE && setup.n === '2' && setup.name === 'true' && setup.g01 === 'u10802,u10804' && setup.g02 === 'u10801,u10803' && (await admin('GET', `group/${room}/m1`)) === null,
      JSON.stringify(setup))
    await tp.click('[data-group-save]')
    await tp.waitForSelector('[data-group-stage="ready"]', { timeout: 10000 })
    const saved = (await admin('GET', `group/${room}/m1`)) ?? {}
    check('[모둠/발표 수업 저장]: cfg(이름순 2모둠), 편성, 화이트보드 판', JSON.parse(saved.cfg ?? '{}').mode === 'name' && same(Object.keys(saved.who ?? {}), Object.keys(STUDENTS)) && saved.who?.u10802 === 'g01' && saved.who?.u10801 === 'g02' && /"k":"w"/.test(saved.mats?.g01?.m1 ?? ''))
    await tp.click('[data-group-start]')
    await tp.waitForSelector('[data-group-stage="run"]', { timeout: 10000 })

    // 1모둠 두 학생이 쓴다 (가: y 300, 나: y 700). 2모둠에는 학생다의 선을 DB에 넣어 둔다(분홍)
    await enterStudent(A, classId, 2)
    await enterStudent(B, classId, 4)
    const ready = (await groupReady(A.page, 'g01')) && (await groupReady(B.page, 'g01'))
    await penLine(A, 300)
    await penLine(B, 700)
    const layer = async (who) => Object.keys((await admin('GET', `gink/${room}/m1/g01/m1/p001/${who}`)) ?? {}).length
    check('두 학생이 1모둠 판에 쓴다 (각자의 층)', ready && (await waitFor(async () => (await layer('u10802')) >= 1 && (await layer('u10804')) >= 1, 8000)))
    const style = { kind: 'p', color: MAGENTA, width: 24 * 32, dash: 0, pressure: false }
    await adminPatch({
      [`gink/${room}/m1/g02/m1/p001/u10803/${ID(1)}`]: encodeStroke(style, [650 * 32, 500 * 32, 0.5, 1150 * 32, 500 * 32, 0.5], 2),
      [`group/${room}/m1/authors/g02/u10803`]: true,
      // 2모둠은 화이트보드를 하나 더해 거기에도 썼다 (필기 열람의 자료 탭)
      [`group/${room}/m1/mats/g02/m2`]: '{"k":"w","t":"화이트보드 2","o":2}',
      [`gink/${room}/m1/g02/m2/p001/u10803/${ID(2)}`]: encodeStroke(style, [650 * 32, 800 * 32, 0.5, 1150 * 32, 800 * 32, 0.5], 2),
    })
    await tp.click('[data-group-end]')
    check('[모둠 종료]', await waitFor(async () => (await admin('GET', `group/${room}/m1/state`)) === 'done', 8000))

    // ── 5. 둘째 자료: 저장한 구성 "가 구성"이 오늘 명단에 적용된다 ──
    await tp.click('[data-material="m2"]')
    const teamOpen = await has(tp, '[data-group-setup][data-group-template="on"]', 15000)
    await waitFor(async () => (await chips(tp, 'g01')) === 'u10801,u10803', 8000)
    check('저장한 구성 틀: 처음 열 때 "가 구성"의 편성 그대로 (직접 구성으로)',
      teamOpen && (await chips(tp, 'g01')) === 'u10801,u10803' && (await chips(tp, 'g02')) === 'u10802,u10804' && (await tp.getAttribute('[data-compose="manual"]', 'aria-pressed')) === 'true' && (await tp.inputValue('[data-group-topic-input]')) === '구성 시험',
      `${await chips(tp, 'g01')} / ${await chips(tp, 'g02')}`)
    await tp.click('[data-group-close]')
    check('닫으면 저장하지 않고 닫힌다 (손대지 않았으므로 묻지 않는다)', (await waitFor(async () => (await count(tp, '[data-group-setup]')) === 0, 5000)) && (await admin('GET', `group/${room}/m2`)) === null)

    // 수업 끝내기
    await lessonMenu(tp, '[data-end-lesson]')
    await tp.click('[data-dialog-ok]')
    await tp.waitForURL(/\/t$/, { timeout: 15000 })

    // ── 3. 선생님 클래스보드 → 모둠 수업 열 → 결과 격자 → 1모둠 필기 열람·PDF ──
    await tp.goto(`${BASE_URL}/t/class/${classId}/board/${room}?emu=1`)
    await tp.waitForSelector('[data-lesson-column="group"] [data-lesson-mat="m1"] [data-group-state]', { timeout: 15000 })
    const card1 = await text(tp, '[data-lesson-column="group"] [data-lesson-mat="m1"]')
    const card2 = await text(tp, '[data-lesson-column="group"] [data-lesson-mat="m2"]')
    check('수업 보드의 "모둠 수업" 열: 주제·"2모둠"·종료됨 / 정하지 않은 모둠 수업', card1.includes(TITLE) && card1.includes('2모둠') && card1.includes('종료됨') && card2.includes('모둠을 정하지 않았어요'), `${card1} / ${card2}`)
    await tp.click('[data-lesson-column="group"] [data-lesson-mat="m1"]:not([disabled])')
    await tp.waitForSelector('[data-group-results="m1"] [data-result-card]', { timeout: 15000 })
    const thumbs = await waitFor(async () => (await thumbInk(tp, 'g01')) > 100 && (await thumbInk(tp, 'g02')) > 100, 10000)
    const members1 = await tp.$$eval('[data-result-members="g01"] [data-result-member]', (els) => els.map((el) => el.textContent.trim()))
    check('결과 격자: 카드 둘("1모둠 | 2명"), 작은 화면에 필기, 모둠원 이름(명단)',
      (await count(tp, '[data-result-card]')) === 2 && (await text(tp, '[data-result-open="g01"]')).startsWith('1모둠 | 2명') && thumbs && members1.join() === '2번 학생가,4번 학생나',
      JSON.stringify({ members1, g01: await thumbInk(tp, 'g01'), g02: await thumbInk(tp, 'g02') }))
    await tp.click('[data-result-open="g01"]')
    await tp.waitForSelector('[data-review-group="m1/g01"]', { timeout: 15000 })
    await waitFor(() => tp.evaluate(() => Boolean(window.__reviewViewer?.engine?.getDebugStats().stage?.w > 0)), 15000)
    const both = await waitFor(async () => (await viewerInk(tp, 300, dark)) > 40 && (await viewerInk(tp, 700, dark)) > 40, 10000)
    check('1모둠 필기 열람: 두 사람의 필기가 함께 보인다, "누구의 필기" 고르기는 없다',
      both && (await count(tp, '[data-person-select]')) === 0 && (await count(tp, '[data-review-authors]')) === 1,
      JSON.stringify({ a: await viewerInk(tp, 300, dark), b: await viewerInk(tp, 700, dark) }))
    const [download] = await Promise.all([tp.waitForEvent('download', { timeout: 30000 }), tp.click('[data-review-pdf]')])
    const bytes = fs.readFileSync(await download.path())
    const doc = await PDFDocument.load(bytes)
    const xobjects = doc.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'))
    check('[PDF]: 모둠 판(화이트보드 1쪽)에 필기 그림, 파일 이름', doc.getPageCount() === 1 && (xobjects?.keys().length ?? 0) >= 1 && download.suggestedFilename() === `${TITLE} · 1모둠 - 화이트보드.pdf`, download.suggestedFilename())
    await tp.click('[data-review-close]')
    const backToGrid = await waitFor(async () => (await count(tp, '[data-review-viewer]')) === 0 && (await count(tp, '[data-group-results]')) === 1, 5000)
    await tp.goBack()
    check('필기 열람 [닫기] → 결과 격자, 뒤로 가기 → 수업 보드', backToGrid && (await waitFor(async () => (await count(tp, '[data-group-results]')) === 0 && (await count(tp, '[data-lesson-board]')) === 1, 5000)))

    // ── 4. 학생이 집에서 들어와 같은 결과를 보고, 자기 모둠이 아닌 2모둠을 연다 ──
    const sp = A.page
    await enterStudent(A, classId, 2)
    await sp.waitForSelector(`[data-entry-screen="board"] [data-past-room="${room}"]`, { timeout: 15000 })
    await sp.click(`[data-past-room="${room}"]`)
    await sp.waitForSelector('[data-lesson-column="group"] [data-lesson-mat="m1"]', { timeout: 15000 })
    const opened = await openGroupViewer(sp, 'g02')
    const pink = await waitFor(async () => (await viewerInk(sp, 500, magenta)) > 40, 10000)
    const sMembers = await sp.$$eval('[data-result-members="g02"] [data-result-member]', (els) => els.map((el) => el.textContent.trim()))
    check('학생(집): 결과 격자와 모둠원 이름, 2모둠(남의 모둠) 필기 열람에 그 모둠의 필기', opened && pink && sMembers.join() === '1번 학생라,3번 학생다', JSON.stringify({ sMembers, pink: await viewerInk(sp, 500, magenta) }))
    const tabs = await sp.$$eval('[data-review-mat]', (els) => els.map((el) => `${el.dataset.reviewMat}:${el.textContent.trim()}`))
    await sp.click('[data-review-mat="m2"]')
    const second = await waitFor(async () => (await viewerInk(sp, 800, magenta)) > 40 && (await viewerInk(sp, 500, magenta)) === 0, 10000)
    check('모둠 판의 자료가 둘이면 자료 탭: 화이트보드 2로 바꾸면 그 판의 필기', tabs.join() === 'm1:화이트보드,m2:화이트보드 2' && second, tabs.join())

    // ── 6. 콘솔 오류 ──
    const errors = [teacher, A, B].flatMap((env) => env.errors)
    check('콘솔 오류 없음 (세 창)', errors.length === 0, errors.slice(0, 5).join(' | '))
  } finally {
    await browser.close()
    report('모둠 수업 틀과 클래스보드 결과') // 도중에 멈춰도 그때까지의 결과를 찍는다
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
