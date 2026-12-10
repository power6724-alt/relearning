// 교재 자동 내려받기 시험 (docs/board-design.md 19.7, 19.8): 에뮬레이터 + 가짜 교재 저장소(tests/harness/fakeStore.mjs).
// 대기 화면에서 미리 받기 → [수업 시작] → 교사·학생 화면에 PDF가 저절로 열림, 교사가 교재를 더하면(engine.addBook) 학생에게 진행률 → 열림,
// 새로고침하면 기기 보관함에서 다시 받지 않고 열림, 없는 파일이면 [다시 받기]와 [이 기기의 파일 열기], f 없는 PDF는 예전 상자 그대로.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/books.mjs"
// 이름은 모두 가짜다(학생01). 구글에는 아무 요청도 보내지 않는다(스크립트 주소는 가짜 저장소로 바뀐다).
import fs from 'node:fs'
import path from 'node:path'
import { admin, adminPatch, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { startFakeStore } from '../harness/fakeStore.mjs'
import { uploadFile } from '../../src/lib/bookStore.js'
import { makeFileRef } from '../../src/lib/bookFiles.js'
import { BASE_URL, capture, createChecker, launch, makeTestPdf, newTabletContext, sleep, watchConsole } from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'books-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()

const RUN = Math.random().toString(36).slice(2, 8)
const DEPLOY = `AKfycb${'x'.repeat(28)}${RUN}` // 40글자 가짜 배포 번호 (개발 서버에서는 가짜 저장소로 바뀐다)
const GREEN = [0.2, 0.8, 0.3] // 교재 1의 바탕색 (화면에서 찾는다)
const ORANGE = [1, 0.6, 0.1] // 교재 2

async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(50)
  }
  return false
}

const count = (page, sel) => page.locator(sel).count()
const text = (page, sel) => page.locator(sel).first().innerText()
const info = (page) =>
  page.evaluate(() => {
    const s = window.__board?.engine.getState()
    if (!s) return null
    return { materialId: s.materialId, pageStatus: s.page.status, pageCount: s.pageCount, materials: s.materials.map((m) => `${m.id}:${m.status}:${m.fileRef ? 'f' : '-'}`).join() }
  })
const until = (page, test, ms) => waitFor(async () => test(await info(page)), ms)
const near = (rgb, tolerance = 14) => (c) => c.every((v, i) => Math.abs(v - Math.round(rgb[i] * 255)) <= tolerance)
/** 화면에서 그 색의 픽셀 수 (PDF 쪽이 실제로 그려졌는가) */
const colorPixels = async (page, rgb) => {
  const pic = await capture(page)
  return pic.count({ x: 0, y: 0, width: pic.width / pic.scale, height: pic.height / pic.scale }, near(rgb))
}

async function boardReady(page, role) {
  await page.waitForSelector(`[data-board-root][data-role="${role}"]`, { timeout: 20000 })
  await page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' })
}

async function newEnv(browser, label, fakeUrl) {
  const context = await newTabletContext(browser)
  // 모든 탭: 스크립트 주소를 가짜 저장소로 (개발 서버에서만 통한다. 19.9)
  await context.addInitScript((url) => localStorage.setItem('rl-fake-store', url), fakeUrl)
  const page = await context.newPage()
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed'] })
  return { context, page, errors, label }
}

/**
 * 가짜 저장소에 PDF 하나를 올리고 자료 줄의 칸을 돌려준다.
 * 저장소 주소는 진짜 모양이어야 하므로(checkStoreUrl) 스크립트 주소를 쓰고, fetch가 그 주소를 가짜 저장소로 바꾼다 (구글로는 나가지 않는다)
 */
async function putBook(fake, name, pages) {
  const bytes = makeTestPdf(pages)
  const file = new File([bytes], name, { type: 'application/pdf' })
  const script = `https://script.google.com/macros/s/${DEPLOY}/exec`
  const toFake = (url, init) => {
    if (!String(url).startsWith(script)) throw new Error(`시험이 모르는 주소: ${url}`)
    return fetch(fake.url + String(url).slice(script.length), init)
  }
  const { f, b } = await uploadFile({ url: script, key: fake.key }, file, { fetch: toFake })
  return { ref: makeFileRef(DEPLOY, f), b, bytes }
}

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/books.mjs"')
    process.exit(1)
  }
  const fake = await startFakeStore()
  const browser = await launch()
  try {
    const PAGE = { width: 960, height: 540 }
    const book1 = await putBook(fake, '교재 1.pdf', [0, 1, 2].map(() => ({ ...PAGE, color: GREEN })))
    const book2 = await putBook(fake, '교재 2.pdf', [0, 1].map(() => ({ ...PAGE, color: ORANGE })))
    check('준비: 가짜 저장소에 교재 둘을 올렸다 (fileRef 모양)', Boolean(book1.ref && book2.ref) && book1.b === book1.bytes.length, `${book1.ref} ${book1.b}`)

    const teacher = await newEnv(browser, '교사', fake.url)
    const student = await newEnv(browser, '학생', fake.url)
    const shot = (env, name) => env.page.screenshot({ path: path.join(SHOTS, `${name}.png`) })

    await teacher.page.goto(`${BASE_URL}/t?emu=1&as=books${RUN}`)
    await teacher.page.click('[data-sign-in]')
    await teacher.page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await teacher.page.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true)
    await admin('PUT', `mine/${uid}/join`, joinCode())
    const classId = await seedClass(uid, { pins: { u10801: '1111' } })
    const room = await seedLesson(uid, classId, { started: false })
    // 첫 자료가 교재다 (수업 설계에서 교재를 넣은 차시)
    await adminPatch({ [`meta/${room}/mats/m1`]: JSON.stringify({ k: 'p', t: '교재 1', n: 3, o: 1, z: [960, 540], b: book1.b, f: book1.ref }) })

    // ── 1. 교사 대기 화면에서 미리 받는다 ──
    fake.stats.reset()
    await teacher.page.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await teacher.page.waitForSelector('[data-waiting="teacher"]', { timeout: 20000 })
    const tPrefetched = await teacher.page.waitForFunction(() => document.querySelector('[data-prefetch]')?.textContent === '교재를 받아 두었어요', null, { timeout: 15000 }).then(() => true, () => false)
    const tParts = fake.stats.parts
    check('교사 대기 화면: "교재를 받아 두었어요"가 뜨고 가짜 저장소에서 조각을 받았다', tPrefetched && tParts >= 1, `parts=${tParts}`)

    // ── 2. 학생 대기 화면에서도 미리 받는다 ([수업 시작] 전) ──
    await student.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
    await student.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
    await student.page.fill('[data-entry-number]', '1')
    await student.page.fill('[data-entry-pin]', '1111')
    await student.page.click('[data-entry-submit]')
    await student.page.waitForSelector('[data-waiting="student"]', { timeout: 20000 })
    const sLine = await student.page.waitForSelector('[data-prefetch]', { timeout: 10000 }).then((el) => el.textContent(), () => '')
    const sPrefetched = await student.page.waitForFunction(() => document.querySelector('[data-prefetch]')?.textContent === '교재를 받아 두었어요', null, { timeout: 15000 }).then(() => true, () => false)
    check('학생 대기 화면: 미리 받는 줄이 뜨고("…1/1" 또는 "받아 두었어요"), 수업 시작 전에 조각을 받았다',
      /^(교재를 미리 받는 중… 1\/1|교재를 받아 두었어요)$/.test(sLine) && sPrefetched && fake.stats.parts > tParts && (await admin('GET', `live/${room}/started`)) === false,
      `${sLine} parts=${fake.stats.parts}`)

    // ── 3. [수업 시작] → 교사·학생 모두 PDF가 저절로 열린다 ──
    fake.stats.reset()
    await teacher.page.click('[data-start-lesson]')
    await boardReady(teacher.page, 'teacher')
    await boardReady(student.page, 'student')
    const tOpen = await until(teacher.page, (i) => i?.materialId === 'm1' && i.pageStatus === 'ready', 15000)
    const sOpen = await until(student.page, (i) => i?.materialId === 'm1' && i.pageStatus === 'ready', 15000)
    await sleep(300)
    const tGreen = await colorPixels(teacher.page, GREEN)
    const sGreen = await colorPixels(student.page, GREEN)
    check('교사: 교재가 저절로 열린다 (상자 없음, 쪽 표시 "/ 3", 쪽이 그려짐)',
      tOpen && (await count(teacher.page, '[data-nofile]')) === 0 && (await text(teacher.page, '[data-footer-chip]')).includes('/ 3') && tGreen > 20000,
      `${JSON.stringify(await info(teacher.page))} green=${tGreen}`)
    check('학생: 아무것도 누르지 않아도 교재가 열린다 (상자 없음, 쪽이 그려짐)',
      sOpen && (await count(student.page, '[data-nofile]')) === 0 && sGreen > 20000, `${JSON.stringify(await info(student.page))} green=${sGreen}`)
    check('미리 받아 두었으니 판서 화면은 조각을 다시 받지 않았다', fake.stats.parts === 0, `parts=${fake.stats.parts}`)
    await shot(student, '01-student-book-open')

    // ── 4. 수업 중 교사가 교재를 더한다(engine.addBook) — 느린 저장소: 학생에게 진행률, 그다음 쪽 ──
    fake.slow(2500)
    const added = await teacher.page.evaluate(
      ([b, f]) => window.__board.engine.addBook({ title: '교재 2', n: 2, z: [960, 540], b, f }),
      [book2.b, book2.ref],
    )
    const sawLoading = await student.page.waitForSelector('[data-book-state="loading"]', { timeout: 8000 }).then(() => true, () => false)
    const loadingText = sawLoading ? await text(student.page, '[data-book-state="loading"]') : ''
    await shot(student, '02-student-book-loading')
    fake.slow(0)
    const s2Open = await until(student.page, (i) => i?.materialId === 'm2' && i.pageStatus === 'ready', 20000)
    await sleep(300)
    const orange = await colorPixels(student.page, ORANGE)
    const line2 = JSON.parse((await admin('GET', `meta/${room}/mats/m2`)) ?? 'null')
    check('addBook: 자료 줄에 f가 쓰이고 교사도 그 교재로 간다', added === 'm2' && line2?.f === book2.ref && line2.n === 2, JSON.stringify(line2))
    check('학생: "교재를 받는 중… N%" (단추 없음) → 쪽이 열린다',
      sawLoading && /^교재를 받는 중… \d{1,3}%$/.test(loadingText.trim()) && s2Open && orange > 20000, `${loadingText} orange=${orange}`)

    // ── 5. 학생 새로고침: 기기 보관함에서 열고 조각을 다시 받지 않는다 ──
    await until(teacher.page, (i) => i?.materialId === 'm2' && i.pageStatus === 'ready', 15000)
    await sleep(500) // 학생 쪽 뒤에서 받던 것이 끝나게
    fake.stats.reset()
    await student.page.reload()
    await boardReady(student.page, 'student')
    const reOpen = await until(student.page, (i) => i?.materialId === 'm2' && i.pageStatus === 'ready', 15000)
    await sleep(500)
    check('새로고침해도 교재가 다시 열리고 저장소에서 조각을 받지 않는다 (기기 보관함)', reOpen && fake.stats.parts === 0, `parts=${fake.stats.parts} ${JSON.stringify(await info(student.page))}`)

    // ── 6. 없는 파일: [다시 받기]와 [이 기기의 파일 열기] (교사가 이 기기의 파일로 붙이고, 줄의 f는 남는다) ──
    const missing = makeFileRef(DEPLOY, `missing_${RUN}_0000`)
    const m3 = await teacher.page.evaluate((f) => window.__board.engine.addBook({ title: '없는 교재', n: 2, z: [960, 540], b: 1234, f }), missing)
    const tError = await teacher.page.waitForSelector('[data-book-state="error"]', { timeout: 10000 }).then(() => true, () => false)
    const errText = tError ? await text(teacher.page, '[data-book-state="error"]') : ''
    check('없는 파일: "교재를 받지 못했어요", [다시 받기], [이 기기의 파일 열기] (학생도 같은 상자)',
      m3 === 'm3' && tError && errText.includes('교재를 받지 못했어요') && (await count(teacher.page, '[data-book-retry]')) === 1 && errText.includes('이 기기의 파일 열기') &&
        (await student.page.waitForSelector('[data-book-state="error"]', { timeout: 10000 }).then(() => true, () => false)),
      errText.replace(/\s+/g, ' '))
    await shot(teacher, '03-teacher-book-error')
    const before = fake.stats.parts
    await teacher.page.click('[data-book-retry]')
    const asked = await waitFor(async () => fake.stats.parts > before, 8000)
    const errAgain = await teacher.page.waitForSelector('[data-book-state="error"]', { timeout: 10000 }).then(() => true, () => false)
    check('[다시 받기]를 누르면 저장소에 다시 묻고(없는 파일이라 다시 실패) 상자가 남는다', asked && errAgain, `asked=${fake.stats.parts - before}`)
    const local = path.join(SHOTS, 'local-book.pdf')
    fs.writeFileSync(local, makeTestPdf([0, 1].map(() => ({ ...PAGE, color: ORANGE }))))
    await teacher.page.setInputFiles('[data-attach-input]', local)
    const attached = await until(teacher.page, (i) => i?.materialId === 'm3' && i.pageStatus === 'ready', 10000)
    await sleep(800) // 쪽 크기를 다시 적는다
    const line3 = JSON.parse((await admin('GET', `meta/${room}/mats/m3`)) ?? 'null')
    check('[이 기기의 파일 열기]로 고른 파일이 붙고, 다시 적힌 자료 줄에 f와 b가 남는다',
      attached && (await count(teacher.page, '[data-nofile]')) === 0 && line3?.f === missing && line3.b === 1234, JSON.stringify(line3))

    // ── 7. f가 없는 PDF 줄: 예전 상자 그대로 ──
    await adminPatch({ [`meta/${room}/mats/m4`]: '{"k":"p","t":"옛 PDF","n":2,"o":4,"z":[960,540]}' })
    await teacher.page.waitForSelector('[data-material="m4"]', { timeout: 8000 })
    await teacher.page.click('[data-material="m4"]')
    const oldBox = await teacher.page.waitForSelector('[data-nofile]', { timeout: 8000 }).then(() => true, () => false)
    const oldText = oldBox ? await text(teacher.page, '[data-nofile]') : ''
    check('f가 없는 PDF는 예전처럼 "PDF 파일 열기" 상자 (진행률·다시 받기 없음)',
      oldBox && oldText.includes('PDF 파일 열기') && (await count(teacher.page, '[data-book-state]')) === 0 && (await count(teacher.page, '[data-book-retry]')) === 0, oldText.replace(/\s+/g, ' '))

    // ── 8. 보는 교재는 뒤에서 받던 교재를 기다리지 않는다 (느린 저장소: A를 더하고 곧바로 B를 더해 B를 본다) ──
    const bookA = await putBook(fake, '교재 A.pdf', [0, 1].map(() => ({ ...PAGE, color: GREEN })))
    const bookB = await putBook(fake, '교재 B.pdf', [0, 1, 2].map(() => ({ ...PAGE, color: ORANGE })))
    const SLOW = 3000
    fake.slow(SLOW)
    const keyA = await teacher.page.evaluate(([b, f]) => window.__board.engine.addBook({ title: '교재 A', n: 2, z: [960, 540], b, f }), [bookA.b, bookA.ref])
    await sleep(150) // A가 먼저 받기 시작한다
    const addedB = Date.now()
    const keyB = await teacher.page.evaluate(([b, f]) => window.__board.engine.addBook({ title: '교재 B', n: 3, z: [960, 540], b, f }), [bookB.b, bookB.ref])
    const bOpen = await until(teacher.page, (i) => i?.materialId === keyB && i.pageStatus === 'ready', 20000)
    const bMs = Date.now() - addedB
    fake.slow(0)
    // 예전처럼 하나씩이면 B는 A가 끝난 뒤에야 시작해 2×SLOW가 넘게 걸린다. 그 경계로 잰다(기기가 바쁠 때 고정 지연이 1~2초 붙는다: 2026-12-06)
    check('보는 교재(B)는 뒤에서 받던 교재(A)를 기다리지 않고 바로 받아 열린다', keyA && keyB && bOpen && bMs < SLOW * 2, `B ${bMs}ms (느린 저장소 ${SLOW}ms/요청)`)
    await until(teacher.page, (i) => i?.materials.includes(`${keyA}:`) && !i.materials.includes(`${keyA}:loading`), 15000)

    // ── 9. 받지 못한 교재는 저장소가 고쳐진 뒤 그 교재로 다시 오면 저절로 열린다 (단추를 누르지 않는다) ──
    const bookE = await putBook(fake, '교재 E.pdf', [0, 1].map(() => ({ ...PAGE, color: GREEN })))
    const fileE = bookE.ref.split('/')[1]
    const recE = fake.drive.files.get(fileE)
    fake.drive.files.delete(fileE) // 저장소에서 잠깐 사라진다 (!notfound는 바로 실패로 끝난다)
    const keyE = await teacher.page.evaluate(([b, f]) => window.__board.engine.addBook({ title: '교재 E', n: 2, z: [960, 540], b, f }), [bookE.b, bookE.ref])
    const eError = await teacher.page.waitForSelector('[data-book-state="error"]', { timeout: 10000 }).then(() => true, () => false)
    const sError = await student.page.waitForSelector('[data-book-state="error"]', { timeout: 10000 }).then(() => true, () => false)
    fake.drive.files.set(fileE, recE) // 저장소가 고쳐졌다
    await teacher.page.click('[data-material="m1"]')
    await until(teacher.page, (i) => i?.materialId === 'm1' && i.pageStatus === 'ready', 10000)
    await teacher.page.click(`[data-material="${keyE}"]`)
    const eHealed = await until(teacher.page, (i) => i?.materialId === keyE && i.pageStatus === 'ready', 15000)
    const sHealed = await until(student.page, (i) => i?.materialId === keyE && i.pageStatus === 'ready', 15000)
    check('받지 못한 교재: 저장소가 고쳐진 뒤 다른 자료에 갔다 오면 교사·학생 모두 저절로 다시 받아 열린다',
      eError && sError && eHealed && sHealed && (await count(teacher.page, '[data-nofile]')) === 0 && (await count(student.page, '[data-nofile]')) === 0,
      `${eError} ${sError} ${JSON.stringify(await info(teacher.page))} / ${JSON.stringify(await info(student.page))}`)

    const errors = [...teacher.errors, ...student.errors]
    check('콘솔 오류·경고 없음', errors.length === 0, errors.slice(0, 6).join(' | ').slice(0, 900))
  } finally {
    await browser.close()
    await fake.close()
  }
  report('교재 자동 내려받기 (에뮬레이터 + 가짜 저장소)')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
