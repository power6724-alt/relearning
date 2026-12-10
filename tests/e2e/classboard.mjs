// 클래스보드 시험 (docs/board-design.md 20.4): 에뮬레이터 + 가짜 교재 저장소(tests/harness/fakeStore.mjs).
// 반 하나(학생 둘), 지난 수업 둘(차시 수업: 화이트보드·교재·유튜브·링크, 선생님·학생 둘의 필기 / 빈 수업: 목록 줄 없이 만든 방)로
// 선생님 /t → [클래스보드] → 카드(새것부터, 배지·날짜, 빈 수업의 줄 채우기) → 수업 보드(날짜·시간, 차시, 학습주제, 열 셋)
// → 필기 열람(선생님 → 학생 1·2) → 학생이 수업 없이 들어와 같은 카드·보드·필기 열람(처음 값은 자기, 친구 필기도), [PDF], 뒤로 가기
// → 선생님이 수업을 열면 그 카드가 강조되고 누르면 수업으로, 학생은 입장 화면으로.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/classboard.mjs"
// 이름은 모두 가짜다(학생01). 구글·유튜브에는 아무 요청도 보내지 않는다(썸네일은 가짜 그림으로 바꿔 준다).
import fs from 'node:fs'
import path from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { ID, admin, adminPatch, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { startFakeStore } from '../harness/fakeStore.mjs'
import { uploadFile } from '../../src/lib/bookStore.js'
import { makeFileRef } from '../../src/lib/bookFiles.js'
import { formatPast } from '../../src/lib/past.js'
import { encodeStroke } from '../../src/board/ink/codec.js'
import { cardDate, timeRange } from '../../src/pages/review/people.js'
import { BASE_URL, capture, createChecker, launch, makeTestPdf, newTabletContext, sleep, watchConsole } from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'classboard-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()

const RUN = Math.random().toString(36).slice(2, 8)
const DEPLOY = `AKfycb${'c'.repeat(28)}${RUN}`
const NOISE = ['Download the React DevTools', 'permission_denied', 'cross-tab polling failed']
const OPENED = '수업이 열렸어요. 다시 들어와 주세요.'
const VIDEO = 'abcdefghijk'
const TOPIC = '가짜 학습주제를 안다'
const INK = { t: 0xd000d0, u10801: 0x8b4513, u10802: 0xff8000 }
const rgbOf = (hex) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]
// 1×1 회색 PNG (유튜브 썸네일 대신)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64')

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(60)
  }
  return false
}
const count = (page, sel) => page.locator(sel).count()
const text = async (page, sel) => ((await page.locator(sel).first().textContent()) ?? '').trim()
const texts = (page, sel) => page.$$eval(sel, (els) => els.map((el) => el.textContent.trim()))
const attrs = (page, sel, name) => page.$$eval(sel, (els, n) => els.map((el) => el.getAttribute(n)), name)
const has = (page, sel, ms = 10000) => page.waitForSelector(sel, { timeout: ms }).then(() => true, () => false)
const pathOf = (page) => new URL(page.url()).pathname

/** 판 좌표(bu)의 가로 선 하나 (굵기 24 bu) */
function stroke(color, y, x0 = 620, x1 = 1300) {
  const style = { kind: 'p', color, width: 24 * 32, dash: 0, pressure: false }
  return encodeStroke(style, [x0 * 32, y * 32, 0.5, x1 * 32, y * 32, 0.5], 2)
}
const near = (hex, tolerance = 40) => {
  const want = rgbOf(hex)
  return (c) => c.every((v, i) => Math.abs(v - want[i]) <= tolerance)
}
/** 필기 열람 판에서 그 사람의 색 픽셀 수 (오른쪽 도구 막대는 빼고 센다) */
async function inkPixels(page, who) {
  const box = await page.locator('[data-review-viewer] canvas').first().boundingBox()
  const pic = await capture(page)
  return pic.count({ ...box, width: box.width - 100 }, near(INK[who]))
}
async function seen(page) {
  const out = {}
  for (const who of Object.keys(INK)) out[who] = await inkPixels(page, who)
  return out
}
const viewerState = (page) =>
  page.evaluate(() => {
    const s = window.__reviewViewer?.engine?.getState()
    return s ? { materialId: s.materialId, pageIndex: s.pageIndex, status: s.page.status, show: s.show } : null
  })
/** 사람을 바꾸고 그 사람의 필기가 보일 때까지 기다린다 */
async function showPerson(page, key) {
  if ((await page.inputValue('[data-person-select]')) !== key) await page.selectOption('[data-person-select]', key)
  await waitFor(async () => (await inkPixels(page, key)) > 500, 8000)
  return seen(page)
}
const onlyOne = (px, key) => px[key] > 500 && Object.keys(INK).every((k) => k === key || px[k] === 0)

async function putBook(fake, name, pages) {
  const bytes = makeTestPdf(pages)
  const file = new File([bytes], name, { type: 'application/pdf' })
  const script = `https://script.google.com/macros/s/${DEPLOY}/exec`
  const toFake = (url, init) => {
    if (!String(url).startsWith(script)) throw new Error(`시험이 모르는 주소: ${url}`)
    return fetch(fake.url + String(url).slice(script.length), init)
  }
  const { f, b } = await uploadFile({ url: script, key: fake.key }, file, { fetch: toFake })
  return { ref: makeFileRef(DEPLOY, f), b }
}

async function newEnv(browser, fake, label) {
  const context = await newTabletContext(browser, { acceptDownloads: true })
  await context.addInitScript((url) => localStorage.setItem('rl-fake-store', url), fake.url)
  await context.route('https://i.ytimg.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }))
  const page = await context.newPage()
  const errors = watchConsole(page, label, { ignore: NOISE })
  return { context, page, errors }
}

/** 수업 보드의 열 셋: 열마다 자료 번호 */
async function columns(page) {
  const out = {}
  for (const kind of ['book', 'youtube', 'link']) out[kind] = (await attrs(page, `[data-lesson-column="${kind}"] [data-lesson-mat]`, 'data-lesson-mat')).join()
  return out
}

/** 교재 카드를 눌러 필기 열람이 쪽을 그릴 때까지 */
async function openBook(page, id) {
  await page.click(`[data-lesson-mat="${id}"]:not([disabled])`)
  await page.waitForSelector('[data-review-viewer]', { timeout: 15000 })
  return waitFor(async () => (await viewerState(page))?.status === 'ready', 20000)
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/classboard.mjs"')
    process.exit(1)
  }
  const fake = await startFakeStore()
  const browser = await launch()
  try {
    const book = await putBook(fake, '교재.pdf', [0, 1, 2].map(() => ({ width: 960, height: 540, color: [1, 1, 0.85] })))
    const teacher = await newEnv(browser, fake, '교사')
    const tp = teacher.page

    // ── 준비: 선생님 로그인·등록, 반(학생 둘), 지난 수업 둘 ──
    await tp.goto(`${BASE_URL}/t?emu=1&as=classboard${RUN}`)
    await tp.click('[data-sign-in]')
    await tp.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await tp.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true)
    await admin('PUT', `mine/${uid}/join`, joinCode())
    const A = await seedClass(uid, { students: { u10801: '학생01', u10802: '학생02' }, pins: { u10801: '1111', u10802: '2222' } })
    const lessonRoom = await seedLesson(uid, A, { open: false })
    const AT = Date.now() - 2 * 86400e3
    const END = AT + 50 * 60e3
    await adminPatch({
      [`rooms/${lessonRoom}/created`]: AT,
      [`meta/${lessonRoom}/info`]: JSON.stringify({ t: '가짜 차시 수업', no: 3, topic: TOPIC, notice: '', at: AT }),
      [`meta/${lessonRoom}/mats/m2`]: JSON.stringify({ k: 'p', t: '교재', n: 3, o: 2, z: [960, 540], b: book.b, f: book.ref }),
      [`meta/${lessonRoom}/mats/m3`]: JSON.stringify({ k: 'y', t: '가짜 영상', u: `https://www.youtube.com/watch?v=${VIDEO}`, o: 3 }),
      [`meta/${lessonRoom}/mats/m4`]: JSON.stringify({ k: 'u', t: '가짜 링크', u: 'https://example.com/some/page', o: 4 }),
      [`meta/${lessonRoom}/mats/m5`]: '{"k":"x"}', // 지운 자료
      [`past/${A}/${lessonRoom}`]: formatPast({ title: '가짜 차시 수업', no: 3, at: AT, end: END, topic: TOPIC }),
      [`ink/${lessonRoom}/t/m1/p001/${ID(1)}`]: stroke(INK.t, 540, 500, 1400),
      [`ink/${lessonRoom}/t/m2/p001/${ID(2)}`]: stroke(INK.t, 450),
      [`ink/${lessonRoom}/s/m2/p001/u10801/${ID(3)}`]: stroke(INK.u10801, 350),
      [`ink/${lessonRoom}/s/m2/p001/u10802/${ID(4)}`]: stroke(INK.u10802, 600),
    })
    const blankRoom = await seedLesson(uid, A, { open: false }) // 목록 줄 없이(이 기능 전에 연 방처럼)
    const blankCreated = await admin('GET', `rooms/${blankRoom}/created`)
    check('준비: 빈 수업에는 아직 목록 줄이 없다', (await admin('GET', `past/${A}/${blankRoom}`)) === null)

    // ── 1. /t → [클래스보드] → 카드 둘(새것부터), 배지·날짜, 줄 채우기 ──
    await tp.click('[data-recheck]')
    await tp.click(`[data-class-card="${A}"] [data-open-classboard]`)
    await tp.waitForURL(`**/t/class/${A}/board`, { timeout: 15000 })
    await waitFor(async () => (await count(tp, '[data-past-room]')) === 2, 15000)
    await tp.screenshot({ path: path.join(SHOTS, '1-classboard.png') })
    const rooms = await attrs(tp, '[data-past-room]', 'data-past-room')
    const badges = await texts(tp, '[data-past-badge]')
    const dates = await texts(tp, '[data-past-date]')
    check('[클래스보드] → /t/class/{반}/board, 제목 "1학년 8반 클래스보드"', (await text(tp, '[data-class-board] h1')) === '1학년 8반 클래스보드')
    check('카드 둘이 새것부터, 배지("수업", "3차시")와 날짜(한국 시각)', rooms.join() === [blankRoom, lessonRoom].join() && badges.join() === '수업,3차시' && dates.join() === [cardDate(blankCreated), cardDate(AT)].join(), `${rooms} ${badges} ${dates}`)
    check('줄 채우기: 목록 줄이 없던 빈 수업에 한 줄이 써졌다', typeof (await admin('GET', `past/${A}/${blankRoom}`)) === 'string')
    check('열린 수업이 없으면 강조된 카드가 없다', (await count(tp, '[data-past-room][data-live]')) === 0)

    // ── 2. 수업 보드: 머리(날짜·시간, 차시, 학습주제)와 열 셋 ──
    await tp.click(`[data-past-room="${lessonRoom}"]`)
    await tp.waitForURL(`**/t/class/${A}/board/${lessonRoom}`, { timeout: 10000 })
    await has(tp, '[data-lesson-column="book"] [data-lesson-mat]', 15000)
    await tp.screenshot({ path: path.join(SHOTS, '2-lessonboard.png') })
    check('머리: "11월 30일(월) 11:48 ~ 12:38" 모양의 날짜·시간, 수업명, "3차시", 학습주제',
      (await text(tp, '[data-lesson-when]')) === timeRange(AT, END) && (await text(tp, '[data-lesson-title]')) === '가짜 차시 수업' && (await text(tp, '[data-lesson-no]')) === '3차시' && (await text(tp, '[data-lesson-topic]')) === `학습주제 ${TOPIC}`,
      `${await text(tp, '[data-lesson-when]')} / ${timeRange(AT, END)}`)
    const cols = await columns(tp)
    check('열 셋: 교재(화이트보드 m1, 교재 m2) / 유튜브(m3) / 링크(m4). 지운 자료는 없다', cols.book === 'm1,m2' && cols.youtube === 'm3' && cols.link === 'm4', JSON.stringify(cols))
    const m2Text = await text(tp, '[data-lesson-mat="m2"]')
    check('교재 카드: 제목, "3p", "교재" 표시 / 화이트보드 카드는 "화이트보드"', m2Text.includes('교재') && m2Text.includes('3p') && (await text(tp, '[data-lesson-mat="m1"]')).includes('화이트보드'), m2Text)
    const yt = tp.locator('[data-lesson-mat="m3"]')
    check('유튜브 카드: 썸네일, 새 창(target=_blank, rel=noopener)으로 유튜브 주소',
      (await yt.getAttribute('href')) === `https://www.youtube.com/watch?v=${VIDEO}` && (await yt.getAttribute('target')) === '_blank' && (await yt.getAttribute('rel')) === 'noopener' && (await yt.locator('img').getAttribute('src')) === `https://i.ytimg.com/vi/${VIDEO}/mqdefault.jpg`)
    const link = tp.locator('[data-lesson-mat="m4"]')
    check('링크 카드: 제목·주소, 새 창', (await link.getAttribute('href')) === 'https://example.com/some/page' && (await link.getAttribute('target')) === '_blank' && (await link.textContent()).includes('example.com/some/page'))

    // ── 3. 교재 → 필기 열람: 처음 값은 선생님, 학생 1·2로 바꾸기 ──
    const opened = await openBook(tp, 'm2')
    await sleep(300)
    let px = await showPerson(tp, 't')
    await tp.screenshot({ path: path.join(SHOTS, '3-viewer-teacher.png') })
    check('교재를 누르면 필기 열람: "선생님"이 골라져 있고 쪽(교재)이 그려진다', opened && (await tp.inputValue('[data-person-select]')) === 't' && onlyOne(px, 't'), JSON.stringify(px))
    check('"누구의 필기" 목록: 선생님, 1번 학생01, 2번 학생02', (await texts(tp, '[data-person-select] option')).join() === '선생님,1번 학생01,2번 학생02')
    px = await showPerson(tp, 'u10801')
    const s1px = px
    px = await showPerson(tp, 'u10802')
    check('학생 1, 학생 2로 바꾸면 그 학생 필기만', onlyOne(s1px, 'u10801') && onlyOne(px, 'u10802'), `${JSON.stringify(s1px)} ${JSON.stringify(px)}`)
    // 보는 중에 그 자료가 지워지면 다른 교재를 보여 주지 않고 "이 자료를 찾지 못했어요"
    const m2Line = await admin('GET', `meta/${lessonRoom}/mats/m2`)
    await admin('PUT', `meta/${lessonRoom}/mats/m2`, '{"k":"x"}')
    const goneText = await waitFor(async () => (await count(tp, '[data-review-problem]')) === 1, 8000) ? await text(tp, '[data-review-problem]') : ''
    check('보는 중에 자료가 지워지면 "이 자료를 찾지 못했어요", [PDF]는 누를 수 없다', goneText === '이 자료를 찾지 못했어요' && (await tp.locator('[data-review-pdf]').isDisabled()), goneText)
    await admin('PUT', `meta/${lessonRoom}/mats/m2`, m2Line)
    // 뒤로 가기는 필기 열람 창만 닫는다
    await tp.goBack()
    check('필기 열람에서 뒤로 가기 → 창만 닫히고 수업 보드 그대로', await waitFor(async () => (await count(tp, '[data-review-viewer]')) === 0 && pathOf(tp) === `/t/class/${A}/board/${lessonRoom}` && (await count(tp, '[data-lesson-board]')) === 1, 5000))
    await tp.dblclick('[data-lesson-back]')
    check('수업 보드의 ←(두 번 눌러도) → 클래스보드', await waitFor(async () => pathOf(tp) === `/t/class/${A}/board` && (await count(tp, '[data-past-room]')) === 2, 8000), pathOf(tp))
    await tp.goBack()
    check('←는 기록을 물린다: 다시 뒤로 가기 하면 수업 보드가 아니라 /t', await waitFor(async () => pathOf(tp) === '/t', 8000), pathOf(tp))
    await tp.goForward()
    await waitFor(async () => (await count(tp, '[data-past-room]')) === 2, 8000)
    await tp.click(`[data-past-room="${blankRoom}"]`)
    await has(tp, '[data-lesson-column="book"] [data-lesson-mat]', 15000)
    check('빈 수업 보드: "수업" 배지, 학습주제 없음, 유튜브·링크·모둠 수업 열은 "없어요" (모둠 수업이 없던 옛 수업, 22.5)',
      (await text(tp, '[data-lesson-no]')) === '수업' && (await count(tp, '[data-lesson-topic]')) === 0 && (await text(tp, '[data-lesson-column="youtube"] [data-column-empty]')) === '없어요' && (await text(tp, '[data-lesson-column="link"] [data-column-empty]')) === '없어요' &&
        (await text(tp, '[data-lesson-column="group"] [data-column-empty]')) === '없어요')
    await tp.goto(`${BASE_URL}/t/class/${A}/board/rzzzzzzz?emu=1`)
    check('이 반의 방이 아니면 "이 수업을 찾지 못했어요"', (await has(tp, '[data-lesson-missing]', 15000)) && (await text(tp, '[data-lesson-missing] h1')) === '이 수업을 찾지 못했어요')

    // ── 4. 학생이 집에서(수업 없음) 들어온다 → 같은 카드 → 수업 보드 → 필기 열람(처음 값은 자기, 친구 필기도) → [PDF] ──
    const student = await newEnv(browser, fake, '학생1')
    const sp = student.page
    await sp.goto(`${BASE_URL}/c/${A}?emu=1`)
    await sp.waitForSelector('[data-entry-screen="entry"] [data-entry-idle]', { timeout: 15000 })
    await sp.fill('[data-entry-number]', '1')
    await sp.fill('[data-entry-pin]', '1111')
    await sp.click('[data-entry-submit]')
    const onBoard = await has(sp, '[data-entry-screen="board"] [data-past-room]', 15000)
    await waitFor(async () => (await text(sp, '[data-board-who]')) === '1번 학생01', 5000)
    check('학생: 수업이 없을 때 들어오면 같은 카드(새것부터, 배지), 위에 "1번 학생01"과 [나가기]',
      onBoard && (await attrs(sp, '[data-past-room]', 'data-past-room')).join() === rooms.join() && (await texts(sp, '[data-past-badge]')).join() === '수업,3차시' &&
        (await text(sp, '[data-board-who]')) === '1번 학생01' && (await count(sp, '[data-board-leave]')) === 1 && pathOf(sp) === `/c/${A}`)
    await sp.click(`[data-past-room="${lessonRoom}"]`)
    await has(sp, '[data-lesson-column="book"] [data-lesson-mat]', 15000)
    const sCols = await columns(sp)
    check('학생의 수업 보드: 같은 머리와 열 (주소는 /c/{반} 그대로)', JSON.stringify(sCols) === JSON.stringify(cols) && (await text(sp, '[data-lesson-topic]')) === `학습주제 ${TOPIC}` && pathOf(sp) === `/c/${A}`, JSON.stringify(sCols))
    const sOpened = await openBook(sp, 'm2')
    await sleep(300)
    px = await showPerson(sp, 'u10801')
    await sp.screenshot({ path: path.join(SHOTS, '4-viewer-student.png') })
    check('학생의 필기 열람: 처음 값은 자기 자신, 자기 필기만', sOpened && (await sp.inputValue('[data-person-select]')) === 'u10801' && onlyOne(px, 'u10801'), JSON.stringify(px))
    px = await showPerson(sp, 'u10802')
    check('반 친구로 바꾸면 친구의 필기가 보인다 (수업이 끝난 방)', onlyOne(px, 'u10802'), JSON.stringify(px))
    const [download] = await Promise.all([sp.waitForEvent('download', { timeout: 30000 }), sp.click('[data-review-pdf]')])
    const bytes = fs.readFileSync(await download.path())
    const doc = await PDFDocument.load(bytes)
    check('[PDF]: 친구 필기를 얹은 교재 PDF (3쪽, 파일 이름)', bytes.subarray(0, 4).toString() === '%PDF' && doc.getPageCount() === 3 && download.suggestedFilename() === '교재 - 2번 학생02.pdf', download.suggestedFilename())
    await sp.goBack()
    check('필기 열람에서 뒤로 가기 → 창만 닫히고 수업 보드 그대로', await waitFor(async () => (await count(sp, '[data-review-viewer]')) === 0 && (await count(sp, '[data-lesson-board]')) === 1, 5000))
    await sp.goBack()
    check('뒤로 가기(기록) → 우리 반 클래스보드 (주소 그대로, 입장 화면이 아니다)', await waitFor(async () => (await count(sp, '[data-entry-screen="board"] [data-past-room]')) === 2 && pathOf(sp) === `/c/${A}`, 8000))
    // 두 번 누르기: 카드를 두 번 눌러도 기록은 한 칸, ←를 두 번 눌러도 한 칸만 물린다
    // (기록 길이는 앞으로 갈 칸이 잘려 줄 수 있어 세지 않는다: 뒤로 가기 한 번이 어디로 가는지로 본다)
    const twice = (sel) => sp.evaluate((q) => { const el = document.querySelector(q); el.click(); el.click() }, sel)
    const onClassBoard = () => waitFor(async () => (await count(sp, '[data-entry-screen="board"] [data-past-room]')) === 2 && (await count(sp, '[data-lesson-board]')) === 0 && pathOf(sp) === `/c/${A}`, 5000)
    await twice(`[data-past-room="${lessonRoom}"]`)
    await has(sp, '[data-lesson-board]', 8000)
    await sp.goBack()
    const oneEntry = await onClassBoard()
    await sp.click(`[data-past-room="${lessonRoom}"]`)
    await has(sp, '[data-lesson-board]', 8000)
    await twice('[data-lesson-back]')
    await sleep(600)
    const backState = await sp.evaluate(() => history.state)
    check('카드를 두 번 눌러도 기록은 한 칸(뒤로 가기 한 번에 클래스보드), ←를 두 번 눌러도 /c/{반}의 클래스보드에 남는다 (칸 표시도 없다)',
      oneEntry && (await onClassBoard()) && !backState?.classBoardRoom, JSON.stringify(backState))

    // ── 5. 선생님이 수업을 열면: 카드 강조 → 누르면 수업으로 / 학생은 입장 화면 ──
    await tp.goto(`${BASE_URL}/t?emu=1`)
    await tp.click(`[data-class-card="${A}"] [data-open-lesson]:not([disabled])`, { timeout: 15000 })
    await tp.waitForURL(/\/t\/r[a-z0-9]{7}$/, { timeout: 15000 })
    const liveRoom = pathOf(tp).slice(3)
    const studentOut = await has(sp, '[data-entry-screen="entry"]', 15000)
    check('학생은 "수업이 열렸어요…"와 함께 입장 화면으로', studentOut && (await text(sp, '[data-entry-screen="entry"]')).includes(OPENED))
    await tp.goto(`${BASE_URL}/t/class/${A}/board?emu=1`)
    const lit = await has(tp, `[data-past-room="${liveRoom}"][data-live]`, 15000)
    await tp.screenshot({ path: path.join(SHOTS, '5-live-card.png') })
    const liveBg = lit ? await tp.locator(`[data-past-room="${liveRoom}"] [data-past-badge]`).evaluate((el) => getComputedStyle(el).backgroundColor) : ''
    check('열린 수업의 카드가 맨 앞에 분홍 배지로 강조된다 (다른 카드는 그대로)', lit && (await attrs(tp, '[data-past-room]', 'data-past-room'))[0] === liveRoom && liveBg === 'rgb(255, 95, 162)' && (await count(tp, '[data-past-room][data-live]')) === 1, liveBg)
    await tp.click(`[data-past-room="${liveRoom}"]`)
    check('강조된 카드를 누르면 수업(/t/{방})으로', await waitFor(async () => pathOf(tp) === `/t/${liveRoom}`, 10000))

    const errors = [...teacher.errors, ...student.errors]
    check('콘솔 오류·경고 없음', errors.length === 0, errors.slice(0, 6).join(' | ').slice(0, 900))
  } finally {
    await browser.close()
    await fake.close()
  }
  report('클래스보드 (에뮬레이터 + 가짜 저장소)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
