// 교재 라이브러리 화면 시험 (docs/board-design.md 19.8): 에뮬레이터 + 가짜 교재 저장소(tests/harness/fakeStore.mjs).
// 설정의 교재 저장소(안내 6단계, [스크립트 복사], 틀린 주소, [연결 확인], [점검]) → 첫 화면 [교재 라이브러리](PDF·PPT 올리기, 거절, 검색,
// 미리보기, 지우기) → 수업 설계 [수업 교재](둘 골라 넣고 저장 → mats에 f) → 수업 중 "+ 자료 추가"의 [수업 교재] → 교사·학생에게 열림
// → [연결 끊기] 뒤에는 수업 설계 [PDF]와 판서 화면 [PDF 파일 열기]가 그대로.
// 실행 (저장소 폴더에서. 개발 서버가 http://localhost:5180 에 떠 있어야 한다):
//   npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/library.mjs"
// 이름은 모두 가짜다(학생01). 구글에는 아무 요청도 보내지 않는다(스크립트 주소는 개발 서버에서 가짜 저장소로 바뀐다).
import fs from 'node:fs'
import path from 'node:path'
import { admin, joinCode, seedClass, seedLesson } from '../rtdb/kit.js'
import { startFakeStore } from '../harness/fakeStore.mjs'
import { BASE_URL, createChecker, launch, makeTestPdf, newTabletContext, sleep, watchConsole } from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'library-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()

const RUN = Math.random().toString(36).slice(2, 8)
const DEPLOY = `AKfycb${'y'.repeat(28)}${RUN}` // 40글자 가짜 배포 번호
const SCRIPT_URL = `https://script.google.com/macros/s/${DEPLOY}/exec`
const PAGE = { width: 960, height: 540 }
const GREEN = [0.2, 0.8, 0.3]
const ORANGE = [1, 0.6, 0.1]
const BLUE = [0.2, 0.4, 0.9]
const PDF = 'application/pdf'
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

async function waitFor(fn, ms = 8000) {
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
const info = (page) =>
  page.evaluate(() => {
    const s = window.__board?.engine.getState()
    return s ? { materialId: s.materialId, pageStatus: s.page.status, tool: s.tool, materials: s.materials.map((m) => `${m.id}:${m.status}:${m.fileRef ? 'f' : '-'}`).join() } : null
  })
const until = (page, test, ms) => waitFor(async () => test(await info(page)), ms)

async function newEnv(browser, label) {
  const context = await newTabletContext(browser)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL })
  const page = await context.newPage()
  const errors = watchConsole(page, label, { ignore: ['Download the React DevTools', 'cross-tab polling failed'] })
  return { context, page, errors }
}

/** 모든 탭이 스크립트 주소 대신 가짜 저장소를 부르게 한다 (개발 서버에서만 통한다. 19.9) */
async function pointToFake(env, url) {
  await env.context.addInitScript((u) => localStorage.setItem('rl-fake-store', u), url)
  if (env.page.url().startsWith('http')) await env.page.evaluate((u) => localStorage.setItem('rl-fake-store', u), url)
}

async function boardReady(page, role) {
  await page.waitForSelector(`[data-board-root][data-role="${role}"]`, { timeout: 20000 })
  await page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' })
}

/** 올리는 줄의 단계 글자를 바뀔 때마다 모아 둔다 (가짜 저장소는 빨라서 눈 깜짝할 사이에 지나간다) */
const recordStages = (page) =>
  page.evaluate(() => {
    window.__stages = []
    const seenText = new Set()
    const grab = () => {
      for (const el of document.querySelectorAll('[data-upload-stage]')) {
        const t = el.textContent
        if (!seenText.has(t)) {
          seenText.add(t)
          window.__stages.push(t)
        }
      }
    }
    new MutationObserver(grab).observe(document.body, { subtree: true, childList: true, characterData: true })
  })

async function main() {
  if (!(await admin('GET', 'teachers').then(() => true, () => false))) {
    console.error('Firebase 에뮬레이터가 켜져 있어야 합니다.\n  npx firebase emulators:exec --only database,auth --project demo-relearning "node tests/e2e/library.mjs"')
    process.exit(1)
  }
  const browser = await launch()
  let fake = null
  try {
    const teacher = await newEnv(browser, '교사')
    const student = await newEnv(browser, '학생')
    const page = teacher.page
    const shot = (p, name) => p.screenshot({ path: path.join(SHOTS, `${name}.png`) })

    // ── 준비: 선생님 로그인·등록 ──
    await page.goto(`${BASE_URL}/t?emu=1&as=lib${RUN}`)
    await page.click('[data-sign-in]')
    await page.waitForSelector('[data-teacher-uid]', { timeout: 15000 })
    const uid = (await page.textContent('[data-teacher-uid]')).trim()
    await admin('PUT', `teachers/${uid}`, true)
    await admin('PUT', `mine/${uid}/join`, joinCode())
    await page.click('[data-recheck]')
    await page.waitForSelector('[data-teacher-home]', { timeout: 15000 })

    // ── 1. 설정: 교재 저장소 ──
    await page.goto(`${BASE_URL}/t/settings?emu=1`)
    await page.waitForSelector('[data-store-setup][data-store-state="none"]', { timeout: 15000 })
    const key = await waitFor(async () => /^[A-Za-z0-9]{32}$/.test((await admin('GET', `mine/${uid}/store/key`)) ?? '')).then(() => admin('GET', `mine/${uid}/store/key`))
    check('설정: 교재 저장소 칸에 안내 6단계, 열쇠가 DB에 먼저 생긴다(영숫자 32자)', (await count(page, '[data-store-steps] > li')) === 6 && /^[A-Za-z0-9]{32}$/.test(key ?? ''), String(key))

    await page.click('[data-copy-script]')
    const copied = await seen(page, '[data-copied]')
    const clip = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '')
    check('[스크립트 복사]: "복사했어요", 클립보드의 코드에 DB의 열쇠가 들어 있고 __KEY__는 없다',
      copied && clip.includes(`const KEY = '${key}'`) && !clip.includes('__KEY__') && clip.length > 5000, `copied=${copied} len=${clip.length}`)

    await page.fill('[data-store-url]', 'https://example.com/macros/s/abc/exec')
    await page.click('[data-store-connect]')
    const shapeError = (await seen(page, '[data-store-error]')) ? await text(page, '[data-store-error]') : ''
    check('틀린 모양의 주소: 우리말 안내, 저장하지 않음', shapeError.includes('웹 앱 주소 모양이 아니에요') && (await admin('GET', `mine/${uid}/store/url`)) === null, shapeError)

    // 가짜 저장소는 앱이 만든 열쇠로 띄운다. PPT를 바꾸면 4쪽 PDF(주황)가 나온다
    fake = await startFakeStore({ key, convertedPdf: makeTestPdf([0, 1, 2, 3].map(() => ({ ...PAGE, color: ORANGE }))) })
    await pointToFake(teacher, fake.url)
    await pointToFake(student, fake.url)
    await page.fill('[data-store-url]', SCRIPT_URL)
    await page.click('[data-store-connect]')
    const connected = await seen(page, '[data-store-connected]', 15000)
    check('웹 앱 주소 + 맞는 열쇠 → "연결됨", DB에 주소', connected && (await text(page, '[data-store-connected]')).startsWith('연결됨') && (await admin('GET', `mine/${uid}/store/url`)) === SCRIPT_URL)

    await page.click('[data-store-check]')
    const hint = (await seen(page, '[data-check-hint]', 3000)) ? await text(page, '[data-check-hint]') : ''
    await page.waitForSelector('[data-check-step="delete"]', { timeout: 90000 })
    const stepList = await page.evaluate(() => [...document.querySelectorAll('[data-check-step]')].map((el) => `${el.dataset.checkStep}:${el.dataset.ok}`).join(','))
    check('[점검]: 여섯 줄이 차례대로, 연결·올리기·직접 받기·지우기 ✓, 빠른 길과 Cloudflare 미리 저장은 개발 서버에서 ✗ (안내 줄), 도는 동안 8MB 안내',
      stepList === 'ping:true,upload:true,viaEdge:false,direct:true,warm:false,delete:true' && (await seen(page, '[data-dev-edge-note]', 2000)) && hint.startsWith('시험 파일(약 8MB)'),
      `${stepList} / ${hint}`)
    await shot(page, '01-settings-store')

    // ── 2. 첫 화면 [교재 라이브러리]: 올리기, 거절, 검색, 미리보기, 지우기 ──
    await page.goto(`${BASE_URL}/t?emu=1`)
    await page.click('[data-open-library]')
    await page.waitForSelector('[data-library="manage"]', { timeout: 10000 })
    const empty = await seen(page, '[data-library-empty]')
    check('라이브러리(관리): 빈 목록 안내, 체크와 [선택 항목 추가]는 없다', empty && (await count(page, '[data-book-add]')) === 0)

    await recordStages(page)
    await page.setInputFiles('[data-book-input]', [
      { name: '교재 가.pdf', mimeType: PDF, buffer: makeTestPdf([0, 1, 2].map(() => ({ ...PAGE, color: GREEN }))) },
      { name: '메모.txt', mimeType: 'text/plain', buffer: Buffer.from('메모') },
    ])
    await page.waitForSelector('[data-book-row]', { timeout: 20000 })
    const rejected = await text(page, '[data-upload-row][data-upload-state="rejected"]').catch(() => '')
    const firstStages = await page.evaluate(() => window.__stages.slice())
    check('PDF: 단계가 보이고(읽는 중… → 올리는 중 N% → 끝) 목록에 "3p"로 생긴다',
      firstStages.includes('읽는 중…') && firstStages.some((t) => /^올리는 중 \d+%$/.test(t)) && firstStages.includes('끝') && (await text(page, '[data-book-row] [data-book-pages]')) === '3p',
      firstStages.join(' / '))
    check('PDF·PPT가 아닌 파일은 올리지 않고 우리말 안내', rejected.includes('PDF·PPT 파일만 올릴 수 있어요.'), rejected)

    await page.setInputFiles('[data-book-input]', [
      { name: '발표 나.pptx', mimeType: PPTX, buffer: Buffer.from('fake pptx bytes '.repeat(64)) },
      { name: '지울 다.pdf', mimeType: PDF, buffer: makeTestPdf([0, 1].map(() => ({ ...PAGE, color: BLUE }))) },
    ])
    const three = await waitFor(async () => (await count(page, '[data-book-row]')) === 3, 30000)
    const stages = await page.evaluate(() => window.__stages.slice())
    const books = Object.entries((await admin('GET', `mine/${uid}/books`)) ?? {}).map(([id, v]) => ({ id, ...v, entry: JSON.parse(v.e) }))
    const byName = (name) => books.find((b) => b.name === name)
    const ppt = byName('발표 나.pptx')
    check('PPT: "PDF로 바꾸는 중…"을 거쳐 바뀐 PDF의 쪽수(4p)로 목록에 생긴다. 파일은 하나씩 차례로 올라간다',
      three && stages.some((t) => t.startsWith('PDF로 바꾸는 중…')) && Boolean(ppt) && (await text(page, `[data-book-row="${ppt?.id}"] [data-book-pages]`)) === '4p' && (await count(page, '[data-upload-row][data-upload-state="done"]')) === 3,
      stages.join(' / '))
    const order = await page.evaluate(() => [...document.querySelectorAll('[data-book-row] [data-book-name]')].map((el) => el.textContent).join(','))
    check('내 교재는 새것부터, 날짜는 YYYY-MM-DD HH:mm', order === '지울 다.pdf,발표 나.pptx,교재 가.pdf' && /\d{4}-\d\d-\d\d \d\d:\d\d/.test(await text(page, '[data-book-row]')), order)

    await page.fill('[data-book-search]', '  발표 ')
    const found = await waitFor(async () => (await count(page, '[data-book-row]')) === 1)
    const foundName = await text(page, '[data-book-row] [data-book-name]')
    await page.fill('[data-book-search]', 'PDF')
    const upper = await waitFor(async () => (await count(page, '[data-book-row]')) === 2)
    await page.fill('[data-book-search]', '')
    check('검색: 앞뒤 빈칸을 떼고, 대소문자를 가리지 않고 이름으로 거른다', found && foundName === '발표 나.pptx' && upper && (await count(page, '[data-book-row]')) === 3, foundName)

    const pdfA = byName('교재 가.pdf')
    await page.click(`[data-book-row="${pdfA.id}"] [data-book-preview-open]`)
    const drawn0 = await seen(page, '[data-book-preview][data-preview-state="ready"] [data-preview-drawn="0"]', 15000)
    const pixel = () =>
      page.evaluate(() => {
        const c = document.querySelector('[data-preview-drawn]')
        const d = c.getContext('2d').getImageData(Math.floor(c.width * 0.75), Math.floor(c.height * 0.8), 1, 1).data
        return [d[0], d[1], d[2]]
      })
    const px = drawn0 ? await pixel() : []
    const isGreen = px.length === 3 && Math.abs(px[0] - 51) < 20 && Math.abs(px[1] - 204) < 20 && Math.abs(px[2] - 77) < 20
    check('[미리보기]: 1쪽이 그려지고 "1 / 3"', drawn0 && isGreen && (await text(page, '[data-preview-page]')) === '1 / 3', JSON.stringify(px))
    await page.click('[data-preview-next]')
    const drawn1 = await seen(page, '[data-preview-drawn="1"]')
    const p2 = await text(page, '[data-preview-page]')
    await page.click('[data-preview-prev]')
    const back = await seen(page, '[data-preview-drawn="0"]')
    check('미리보기 › ‹ 로 쪽을 넘긴다 ("2 / 3" → "1 / 3")', drawn1 && p2 === '2 / 3' && back && (await text(page, '[data-preview-page]')) === '1 / 3', p2)
    await shot(page, '02-library-preview')
    await page.keyboard.press('Escape')
    const previewGone = await waitFor(async () => (await count(page, '[data-book-preview]')) === 0)
    check('Esc는 미리보기만 닫는다 (라이브러리는 남는다)', previewGone && (await count(page, '[data-library]')) === 1)

    const doomed = byName('지울 다.pdf')
    const doomedFile = doomed.entry.f.split('/')[1]
    await page.click(`[data-book-row="${doomed.id}"] [data-book-remove]`)
    await page.waitForSelector('[data-dialog-ok]', { timeout: 5000 })
    const askText = await text(page, '[role="alertdialog"]')
    await page.click('[data-dialog-ok]')
    const removed = await waitFor(async () => (await count(page, `[data-book-row="${doomed.id}"]`)) === 0)
    const trashed = await waitFor(async () => fake.drive.files.get(doomedFile)?.trashed === true)
    check('[지우기]: 묻고 → 목록에서 빠지고, DB에서 지워지고, 드라이브 파일은 휴지통으로',
      askText.includes('이 교재를 지울까요?') && removed && trashed && (await admin('GET', `mine/${uid}/books/${doomed.id}`)) === null, askText)
    await page.click('[data-library-close]')
    check('[✕]로 닫힌다', await waitFor(async () => (await count(page, '[data-library]')) === 0))

    // ── 3. 수업 설계: [수업 교재] → 둘 골라 넣기 → 저장하면 mats에 f ──
    await page.goto(`${BASE_URL}/t/lesson/new?emu=1`)
    await page.waitForSelector('[data-lesson-editor="new"]', { timeout: 15000 })
    const bookBtn = await seen(page, '[data-add-book]')
    check('저장소를 연결한 선생님: [PDF] 대신 [수업 교재], 안내 "수업 교재는 학생 기기에서 저절로 열려요."',
      bookBtn && (await count(page, '[data-add-mat="p"]')) === 0 && (await text(page, '[data-mats-hint="book"]')) === '수업 교재는 학생 기기에서 저절로 열려요.')
    await page.click('[data-add-book]')
    await page.waitForSelector('[data-library="pick"] [data-book-row]', { timeout: 10000 })
    const addDisabled = await page.locator('[data-book-add]').isDisabled()
    await page.click(`[data-book-row="${ppt.id}"] [data-book-name]`) // 줄을 눌러도 체크된다
    await page.click(`[data-book-row="${pdfA.id}"] [data-book-check]`)
    const checkedBoth = (await page.getAttribute(`[data-book-row="${ppt.id}"]`, 'data-checked')) === 'true' && (await page.getAttribute(`[data-book-row="${pdfA.id}"]`, 'data-checked')) === 'true'
    check('고르는 창: 아무것도 고르지 않으면 [선택 항목 추가]가 잠겨 있고, 줄이나 체크 상자를 누르면 골라진다', addDisabled && checkedBoth && !(await page.locator('[data-book-add]').isDisabled()))
    // 올리는 중에 [선택 항목 추가]: 닫기와 같이 묻는다. [계속 올리기]면 창이 남고, [추가하고 닫기]면 올리기를 그만두고 더한다
    fake.slow(4000)
    await page.setInputFiles('[data-book-input]', { name: '느린 라.pdf', mimeType: PDF, buffer: makeTestPdf([{ ...PAGE, color: GREEN }]) })
    await page.waitForSelector('[data-upload-row][data-upload-state="upload"]', { timeout: 10000 })
    await page.click('[data-book-add]')
    const askPick = (await seen(page, '[role="alertdialog"]', 5000)) ? await text(page, '[role="alertdialog"]') : ''
    await page.click('[data-dialog-cancel]')
    const stayed = (await count(page, '[data-library="pick"]')) === 1 && (await count(page, '[data-mat-book]')) === 0 && (await count(page, '[data-upload-row][data-upload-state="upload"]')) === 1
    await page.click('[data-book-add]')
    await page.waitForSelector('[data-dialog-ok]', { timeout: 5000 })
    const okLabel = await text(page, '[data-dialog-ok]')
    await page.click('[data-dialog-ok]')
    fake.slow(0)
    check('올리는 중에 [선택 항목 추가]: "올리는 중인 파일이 있어요" 물음 → [계속 올리기]면 창과 올리기가 남고, [추가하고 닫기]면 닫고 더한다',
      askPick.includes('올리는 중인 파일이 있어요.') && stayed && okLabel === '추가하고 닫기', `${askPick} / stayed=${stayed} / ${okLabel}`)
    const twoRows = await waitFor(async () => (await count(page, '[data-mat-book]')) === 2 && (await count(page, '[data-library]')) === 0)
    const tags = await page.evaluate(() => [...document.querySelectorAll('[data-mat-book] [data-mat-tag]')].map((el) => el.textContent.trim()).join(','))
    check('[선택 항목 추가] → 자료 줄 둘, 꼬리표 "교재", 목록 순서(새것부터)', twoRows && tags === '교재,교재' && (await text(page, '[data-mat-book]')).includes('발표 나'), tags)
    await page.fill('[data-lesson-title]', '교재 시험')
    await page.click('[data-save-lesson]')
    await page.waitForURL(/\/t\/lesson\/[^/?]+$/, { timeout: 15000 }).catch(() => {})
    const lessonId = new URL(page.url()).pathname.split('/').pop()
    const mats = Object.values((await admin('GET', `lessons/${lessonId}/mats`)) ?? {}).map((v) => JSON.parse(v))
    check('저장: 차시의 mats 두 줄에 모두 f(배포 번호/파일 번호)', mats.length === 2 && mats.every((m) => m.k === 'p' && typeof m.f === 'string' && m.f.startsWith(`${DEPLOY}/`)), JSON.stringify(mats).slice(0, 300))

    // ── 4. 수업 중 "+ 자료 추가" → [수업 교재] → 교사·학생에게 열린다 ──
    const classId = await seedClass(uid, { pins: { u10801: '1111' } })
    const room = await seedLesson(uid, classId, { started: true })
    await page.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await boardReady(page, 'teacher')
    await student.page.goto(`${BASE_URL}/c/${classId}?emu=1&debug=1`)
    await student.page.waitForSelector('[data-entry-screen="entry"]', { timeout: 15000 })
    await student.page.fill('[data-entry-number]', '1')
    await student.page.fill('[data-entry-pin]', '1111')
    await student.page.click('[data-entry-submit]')
    await boardReady(student.page, 'student')

    const addBtn = page.locator('[data-popup-trigger]', { hasText: '자료 추가' })
    await addBtn.click()
    const menuBook = await seen(page, '[role="menu"] [data-add-book]')
    check('판서 화면 "+ 자료 추가": [PDF 파일 열기] 대신 [수업 교재]', menuBook && (await text(page, '[role="menu"]')).includes('수업 교재') && !(await text(page, '[role="menu"]')).includes('PDF 파일 열기'))
    await page.click('[role="menu"] [data-add-book]')
    await page.waitForSelector('[data-library="pick"] [data-book-row]', { timeout: 15000 })
    const toolBefore = (await info(page)).tool
    await page.keyboard.press('KeyE') // 지우개 단축키: 창이 떠 있는 동안에는 판이 받지 않는다
    const toolAfter = (await info(page)).tool
    check('라이브러리 창이 떠 있는 동안 판은 단축키를 받지 않는다', toolBefore === toolAfter && toolAfter !== 'eraser', `${toolBefore} → ${toolAfter}`)
    await page.click(`[data-book-row="${pdfA.id}"]`)
    // 판서 화면 위에서도 창의 단추가 제 모양이어야 한다 (판서 화면의 단추 모양 지우기가 [선택 항목 추가]를 흰 바탕에 흰 글자로 만든 적이 있다)
    const addLook = await page.locator('[data-book-add]').evaluate((el) => {
      const s = getComputedStyle(el)
      return { bg: s.backgroundColor, inBoard: Boolean(el.closest('[data-board-root]')) }
    })
    check('판서 화면의 라이브러리 창: [선택 항목 추가]에 바탕색이 있고 판서 화면 밖에 그려진다', !addLook.inBoard && addLook.bg !== 'rgba(0, 0, 0, 0)' && addLook.bg !== 'transparent', JSON.stringify(addLook))
    await page.click('[data-book-add]')
    const tOpen =await until(page, (i) => i?.materialId === 'm2' && i.pageStatus === 'ready' && i.materials.includes('m2:ready:f'), 20000)
    const chip = tOpen ? await text(page, '[data-footer-chip]') : ''
    const line = JSON.parse((await admin('GET', `meta/${room}/mats/m2`)) ?? 'null')
    check('고른 교재가 자료 줄(f 있음)로 더해지고 교사 화면에 열린다 (쪽 표시 "/ 3")', tOpen && chip.includes('/ 3') && line?.f === pdfA.entry.f && (await count(page, '[data-library]')) === 0, `${chip} ${JSON.stringify(await info(page))}`)
    const sOpen = await until(student.page, (i) => i?.materialId === 'm2' && i.pageStatus === 'ready', 20000)
    check('방에 있던 학생 화면에도 그 교재가 저절로 열린다', sOpen && (await count(student.page, '[data-nofile]')) === 0, JSON.stringify(await info(student.page)))
    await shot(student.page, '03-student-book')

    // ── 5. 연결을 끊은 선생님: 수업 설계 [PDF], 판서 화면 [PDF 파일 열기] ──
    await page.goto(`${BASE_URL}/t/settings?emu=1`)
    await page.waitForSelector('[data-store-disconnect]', { timeout: 15000 })
    await page.click('[data-store-disconnect]')
    await page.click('[data-dialog-ok]')
    const cut = await seen(page, '[data-store-setup][data-store-state="none"]')
    check('[연결 끊기]: 묻고 → 주소만 지우고 열쇠는 남는다', cut && (await admin('GET', `mine/${uid}/store/url`)) === null && (await admin('GET', `mine/${uid}/store/key`)) === key)
    await page.goto(`${BASE_URL}/t/lesson/new?emu=1`)
    await page.waitForSelector('[data-lesson-editor="new"]', { timeout: 15000 })
    const pdfBtn = await seen(page, '[data-add-mat="p"]')
    check('저장소가 없으면 수업 설계는 [PDF] 그대로, 설정으로 가는 안내 한 줄', pdfBtn && (await count(page, '[data-add-book]')) === 0 && (await text(page, '[data-mats-hint="store"]')).includes('설정에서 교재 저장소를 연결하면'))
    await page.goto(`${BASE_URL}/t/${room}?emu=1&debug=1`)
    await boardReady(page, 'teacher')
    await page.locator('[data-popup-trigger]', { hasText: '자료 추가' }).click()
    await page.waitForSelector('[role="menu"]', { timeout: 5000 })
    check('저장소가 없으면 판서 화면 "+ 자료 추가"는 [PDF 파일 열기] 그대로', (await text(page, '[role="menu"]')).includes('PDF 파일 열기') && (await count(page, '[data-add-book]')) === 0)

    const errors = [...teacher.errors, ...student.errors]
    check('콘솔 오류·경고 없음', errors.length === 0, errors.slice(0, 6).join(' | ').slice(0, 900))
  } finally {
    await browser.close()
    await fake?.close()
  }
  report('교재 라이브러리 화면 (에뮬레이터 + 가짜 저장소)')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
