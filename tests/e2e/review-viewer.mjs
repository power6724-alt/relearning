// 필기 열람 시험 (docs/board-design.md 20.4, 20.5): 에뮬레이터 + 가짜 교재 저장소(tests/harness/fakeStore.mjs).
// 끝난 수업 하나(화이트보드 m1, 교재 m2)에 선생님·학생 둘의 필기를 넣고, 필기 열람 창을 띄워
// 처음 값 = 선생님 필기, 학생으로 바꾸면 그 학생 필기만, ‹ ›(사람·쪽), 교재가 저절로 열림, 펜으로 그어도 쓰이지 않음,
// [PDF] 내려받기(%PDF, 쪽 수·크기, 필기 있는 쪽에만 그림)를 본다.
// 이 창을 여는 화면(클래스보드)은 다른 단계에서 만든다: 개발 서버의 window.__openReviewViewer로 띄운다.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/review-viewer.mjs"
// 이름은 모두 가짜다(학생01). 구글에는 아무 요청도 보내지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { PDFDocument, PDFName } from 'pdf-lib'
import { ID, admin, adminPatch, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { startFakeStore } from '../harness/fakeStore.mjs'
import { uploadFile } from '../../src/lib/bookStore.js'
import { makeFileRef } from '../../src/lib/bookFiles.js'
import { encodeStroke } from '../../src/board/ink/codec.js'
import { BASE_URL, capture, createChecker, launch, makeTestPdf, newTabletContext, penStroke, sleep, watchConsole } from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'review-viewer-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()

const RUN = Math.random().toString(36).slice(2, 8)
const DEPLOY = `AKfycb${'r'.repeat(28)}${RUN}`
const PAPER = [1, 1, 0.85] // 교재 쪽의 바탕색 (옅은 노랑)
// 사람마다 다른 색의 굵은 선 (화면에서 찾는다)
// (청록은 화면의 고른 도구 색과 가까워 쓰지 않는다)
const INK = { t: 0xd000d0, u10801: 0x8b4513, u10802: 0xff8000 }
const rgbOf = (hex) => [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255]

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(60)
  }
  return false
}

/** 판 좌표(bu)의 가로 선 하나 (굵기 24 bu) */
function stroke(color, y, x0 = 620, x1 = 1300) {
  const style = { kind: 'p', color, width: 24 * 32, dash: 0, pressure: false }
  return encodeStroke(style, [x0 * 32, y * 32, 0.5, x1 * 32, y * 32, 0.5], 2)
}

const near = (hex, tolerance = 40) => {
  const want = rgbOf(hex)
  return (c) => c.every((v, i) => Math.abs(v - want[i]) <= tolerance)
}
/** 판서 영역에서 그 사람의 색 픽셀 수 (오른쪽 도구 막대는 빼고 센다) */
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
const state = (page) =>
  page.evaluate(() => {
    const engine = window.__reviewViewer?.engine
    if (!engine) return null
    const s = engine.getState()
    return { materialId: s.materialId, pageIndex: s.pageIndex, pageCount: s.pageCount, status: s.page.status, show: s.show, tool: s.tool, view: engine.getDebugStats().view }
  })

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

const PEOPLE = [
  { key: 't', label: '선생님' },
  { key: 'u10801', label: '1번 학생01' },
  { key: 'u10802', label: '2번 학생02' },
]

async function open(page, props) {
  await page.evaluate(async (p) => {
    await import('/src/pages/review/Viewer.jsx')
    window.__closeReview = window.__openReviewViewer(p)
  }, props)
  await page.waitForSelector('[data-review-viewer]', { timeout: 10000 })
}

/** [PDF]를 눌러 내려받은 파일의 바이트 */
async function downloadPdf(page) {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('[data-review-pdf]')])
  const file = await download.path()
  return { name: download.suggestedFilename(), bytes: fs.readFileSync(file) }
}
const images = (p) => {
  const xobjects = p.node.Resources()?.lookup(PDFName.of('XObject'))
  return xobjects ? xobjects.keys().length : 0
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/review-viewer.mjs"')
    process.exit(1)
  }
  const fake = await startFakeStore()
  const browser = await launch()
  try {
    const book = await putBook(fake, '교재.pdf', [0, 1, 2].map(() => ({ width: 960, height: 540, color: PAPER })))
    const context = await newTabletContext(browser, { acceptDownloads: true })
    await context.addInitScript((url) => localStorage.setItem('rl-fake-store', url), fake.url)
    const page = await context.newPage()
    const errors = watchConsole(page, '교사', { ignore: ['Download the React DevTools', 'cross-tab polling failed'] })
    const shot = (name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) })

    // ── 준비: 선생님 로그인, 반, 끝난 수업(now 없음), 자료 둘, 필기 ──
    await page.goto(`${BASE_URL}/t?emu=1&as=review${RUN}`)
    await page.click('[data-sign-in]')
    await page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await page.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true)
    await admin('PUT', `mine/${uid}/join`, joinCode())
    const classId = await seedClass(uid)
    const room = await seedLesson(uid, classId, { open: false })
    await adminPatch({
      [`meta/${room}/mats/m2`]: JSON.stringify({ k: 'p', t: '교재', n: 3, o: 2, z: [960, 540], b: book.b, f: book.ref }),
      [`meta/${room}/mats/m3`]: JSON.stringify({ k: 'p', t: '옛 PDF', n: 2, o: 3, z: [960, 540] }),
      [`ink/${room}/t/m1/p001/${ID(1)}`]: stroke(INK.t, 540, 500, 1400),
      [`ink/${room}/t/m2/p002/${ID(2)}`]: stroke(INK.t, 450),
      [`ink/${room}/s/m2/p001/u10801/${ID(3)}`]: stroke(INK.u10801, 400),
      [`ink/${room}/s/m2/p001/u10802/${ID(4)}`]: stroke(INK.u10802, 600),
    })
    check('준비: 끝난 수업이다 (now 없음)', (await admin('GET', `now/${classId}`)) === null)

    // ── 1. 교재 m2를 연다: 교재가 저절로 열리고, 처음 값은 선생님 필기 ──
    await open(page, { room, materialId: 'm2', title: '한국사 교재', people: PEOPLE, initialPerson: 't' })
    const opened = await waitFor(async () => (await state(page))?.status === 'ready', 20000)
    await sleep(400)
    let s = await state(page)
    let px = await seen(page)
    await shot('1-book-teacher')
    check('교재가 저절로 열린다 (쪽 그림 ready, 상자 없음)', opened && (await page.locator('[data-nofile]').count()) === 0, JSON.stringify(s))
    check('처음 값: 선생님, 1쪽. 선생님 필기는 2쪽에만 있어 1쪽에는 아무도 안 보인다', s.show.kind === 't' && s.pageIndex === 0 && px.t + px.u10801 + px.u10802 === 0, JSON.stringify(px))
    check('제목·쪽 표시·사람 고르기', (await page.textContent('[data-review-title]')) === '한국사 교재' && (await page.textContent('[data-review-page-text]')).replace(/\s/g, '') === '1/3' && (await page.inputValue('[data-person-select]')) === 't')

    // ── 2. 쪽 ‹ › ──
    await page.click('[data-review-page="next"]')
    await waitFor(async () => (await inkPixels(page, 't')) > 500, 5000)
    px = await seen(page)
    check('다음 쪽: "2 / 3"에서 선생님 필기가 보인다', (await page.textContent('[data-review-page-text]')).replace(/\s/g, '') === '2/3' && px.t > 500 && px.u10801 + px.u10802 === 0, JSON.stringify(px))
    await page.click('[data-review-page="prev"]')
    await waitFor(async () => (await state(page))?.pageIndex === 0)

    // ── 3. 사람 바꾸기: 고르기, ‹ › ──
    await page.selectOption('[data-person-select]', 'u10801')
    await waitFor(async () => (await inkPixels(page, 'u10801')) > 500, 5000)
    px = await seen(page)
    s = await state(page)
    await shot('3-student1')
    check('학생 1을 고르면 그 학생 필기만 보인다 (같은 쪽)', px.u10801 > 500 && px.t + px.u10802 === 0 && s.pageIndex === 0 && s.show.owner === 'u10801', JSON.stringify(px))
    await page.click('[data-person-next]')
    await waitFor(async () => (await inkPixels(page, 'u10802')) > 500, 5000)
    px = await seen(page)
    check('다음 사람(›): 학생 2의 필기만', px.u10802 > 500 && px.t + px.u10801 === 0 && (await page.inputValue('[data-person-select]')) === 'u10802', JSON.stringify(px))
    check('마지막 사람에서 › 는 누를 수 없다', await page.locator('[data-person-next]').isDisabled())
    await page.click('[data-person-prev]')
    await waitFor(async () => (await inkPixels(page, 'u10801')) > 500, 5000)
    px = await seen(page)
    check('이전 사람(‹): 다시 학생 1', px.u10801 > 500 && px.u10802 === 0 && (await page.inputValue('[data-person-select]')) === 'u10801', JSON.stringify(px))

    // ── 4. 펜으로 그어도 쓰이지 않는다 (화면만 움직인다) ──
    const before = await admin('GET', `ink/${room}`)
    const v0 = (await state(page)).view
    const box = await page.locator('[data-review-viewer] canvas').first().boundingBox()
    const cdp = await context.newCDPSession(page)
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    await penStroke(cdp, Array.from({ length: 12 }, (_, i) => ({ x: cx - 100 + i * 15, y: cy + 60 + i * 4 })))
    await sleep(400)
    const after = await admin('GET', `ink/${room}`)
    const v1 = (await state(page)).view
    check('펜으로 그어도 필기가 생기지 않는다 (DB 그대로), 도구는 화면 이동', JSON.stringify(before) === JSON.stringify(after) && (await state(page)).tool === 'move', `${JSON.stringify(v0)} → ${JSON.stringify(v1)}`)
    check('펜으로 끌면 화면이 움직인다 (S펜은 손가락처럼 이동)', Math.abs(v1.tx - v0.tx) > 20 || Math.abs(v1.ty - v0.ty) > 20, `${JSON.stringify(v0)} → ${JSON.stringify(v1)}`)
    await page.click('[data-review-zoom="fit"]')

    // ── 5. [PDF]: 학생 1의 필기를 얹은 교재 PDF ──
    const pdf = await downloadPdf(page)
    const doc = await PDFDocument.load(pdf.bytes)
    check('[PDF] 내려받기: %PDF로 시작, 3쪽, 원래 크기, 필기가 있는 1쪽에만 그림, 파일 이름', pdf.bytes.subarray(0, 4).toString() === '%PDF' && doc.getPageCount() === 3 &&
      doc.getPages().every((p) => p.getWidth() === 960 && p.getHeight() === 540) && JSON.stringify(doc.getPages().map(images)) === '[1,0,0]' && pdf.name === '한국사 교재 - 1번 학생01.pdf',
      `${pdf.name} ${doc.getPageCount()} ${JSON.stringify(doc.getPages().map(images))}`)
    check('다 만들면 진행 띠가 사라진다', await waitFor(async () => (await page.locator('[data-review-pdf-state]').count()) === 0, 5000))

    // ── 6. 닫기(Esc), 화이트보드 열기 ──
    await page.keyboard.press('Escape')
    check('Esc로 닫힌다', await waitFor(async () => (await page.locator('[data-review-viewer]').count()) === 0, 3000))
    await open(page, { room, materialId: 'm1', title: '화이트보드', people: PEOPLE })
    await waitFor(async () => (await inkPixels(page, 't')) > 500, 8000)
    px = await seen(page)
    await shot('6-whiteboard')
    check('화이트보드: 선생님 필기가 보인다', px.t > 500 && (await state(page))?.materialId === 'm1', JSON.stringify(px))
    const wb = await downloadPdf(page)
    const wbDoc = await PDFDocument.load(wb.bytes)
    check('화이트보드 [PDF]: 16:9 한 쪽에 그림', wbDoc.getPageCount() === 1 && wbDoc.getPage(0).getWidth() / wbDoc.getPage(0).getHeight() === 16 / 9 && images(wbDoc.getPage(0)) === 1,
      `${wbDoc.getPageCount()} ${wbDoc.getPage(0).getWidth()}x${wbDoc.getPage(0).getHeight()}`)
    await page.click('[data-review-close]')
    await waitFor(async () => (await page.locator('[data-review-viewer]').count()) === 0, 3000)

    // ── 7. 없는 자료 ──
    await open(page, { room, materialId: 'm9', people: PEOPLE })
    const missing = await page.waitForSelector('[data-review-problem]', { timeout: 10000 }).then((el) => el.textContent(), () => '')
    check('없는 자료: "이 자료를 찾지 못했어요"', missing === '이 자료를 찾지 못했어요', missing)
    await page.click('[data-review-close]')

    // ── 8. f가 없는 옛 PDF: 필기 열람 창의 안내 문구 ──
    await open(page, { room, materialId: 'm3', people: PEOPLE })
    const box8 = await page.waitForSelector('[data-nofile]', { timeout: 10000 }).then((el) => el.textContent(), () => '')
    check('옛 PDF(f 없음): "이 자료의 PDF 파일을 이 기기에서 열어 주세요"와 [PDF 파일 열기]', box8.includes('이 자료의 PDF 파일을 이 기기에서 열어 주세요') && box8.includes('PDF 파일 열기'), box8)
    await page.click('[data-review-close]')

    check('콘솔 오류·경고 없음', errors.length === 0, errors.slice(0, 6).join(' | ').slice(0, 900))
  } finally {
    await browser.close()
    await fake.close()
  }
  report('필기 열람 (에뮬레이터 + 가짜 저장소)')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
