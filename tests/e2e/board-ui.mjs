// 판서 화면(React) 시험: 툴바·창·페이지 버튼·나가기 보호·다크 모드를 진짜 엔진에 붙여 확인한다.
// 엔진은 주소에 ?debug=1을 붙였을 때만 생기는 window.__board.engine으로 들여다본다. 명령이 불렸는지는 그 결과(선의 수, 보기)로 본다.
// 필기·확대·PDF 그림 자체는 tests/e2e/board.mjs가 본다.
// 실행: node tests/e2e/board-ui.mjs   (개발 서버가 http://localhost:5180 에 떠 있어야 한다)
import fs from 'node:fs'
import path from 'node:path'
import { BASE_URL, capture, colorNear, createChecker, materialDrawer, forceDark, launch, makeTestPdf, newTabletContext, sleep, watchConsole } from './lib.mjs'

const SHOTS = process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'board-ui-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()

const RAIL_LABELS = ['펜 (Q)', '형광펜 (W)', '지우개 (E)', '화면 이동 (Space)', '화면 확대', '화면에 맞춤 (F, R)', '화면 축소', '더 보기', '되돌리기 (Ctrl+Z)', '다시하기 (Ctrl+Y)']
const pdfFile = (name = 'test-doc.pdf') => ({
  name,
  mimeType: 'application/pdf',
  buffer: makeTestPdf(Array.from({ length: 9 }, (_, i) => ({ width: 960, height: 540, color: [1, 1 - i * 0.05, 1] }))),
})

const rail = (id) => `[data-rail="${id}"]`
const state = (page) => page.evaluate(() => window.__board.engine.getState())
/** 지금 쪽의 선 수와 보기 */
const scene = (page) => page.evaluate(() => {
  const d = window.__board.engine.getDebugStats()
  return { strokes: d.scene.strokes, view: d.view }
})
/** 엔진이 알린 새 상태를 화면(React)이 그릴 때까지 두 프레임 기다린다 */
const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
/**
 * 누른 뒤에는 화면이 다시 그려질 때까지 기다리게 한다.
 * (엔진은 상태가 바뀐 것을 프레임에 한 번 알린다. 누르자마자 화면을 읽으면 옛 모습을 읽을 수 있다)
 */
function steady(page) {
  const click = page.click.bind(page)
  page.click = async (...args) => {
    await click(...args)
    await frames(page).catch(() => {}) // 누른 것이 다른 화면으로 넘어가는 버튼이면 기다릴 화면이 없다
  }
  return page
}
const box = (page, sel) => page.locator(sel).first().boundingBox()
const visible = (page, sel) => page.locator(sel).first().isVisible()

// 개발 서버를 막 켠 뒤의 첫 PDF는 pdf.js를 처음 불러오느라 몇 초 걸린다. PDF를 기다리는 곳은 넉넉히 기다린다
const PDF_WAIT_MS = 20000

async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return true
    await sleep(30)
  }
  return false
}

async function openBoard(page) {
  await page.goto(`${BASE_URL}/board?debug=1`)
  await page.waitForSelector(rail('pen'))
  await page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' }) // 숫자판이 화면을 가리지 않게
}

/** 판서 영역 가운데에서 마우스로 선 하나를 긋는다 */
async function drawStroke(page) {
  const b = await box(page, '[data-live-canvas]')
  const x = b.x + b.width * 0.4
  const y = b.y + b.height * 0.5
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 6; i += 1) await page.mouse.move(x + i * 12, y + i * 4)
  await page.mouse.up()
}

async function addPdf(page, file = pdfFile()) {
  await page.click('button:has-text("자료 추가")')
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('button:has-text("PDF 파일 열기")')])
  await chooser.setFiles(file)
}

/** 사각형 안 픽셀 중 가장 흔한 색(바탕)과, 그 색에서 가장 먼 색(글자·아이콘)의 차이 */
function contrastIn(shot, rect) {
  const counts = new Map()
  const pixels = []
  for (let y = rect.y + 2; y < rect.y + rect.height - 2; y += 1) {
    for (let x = rect.x + 2; x < rect.x + rect.width - 2; x += 1) {
      const p = shot.px(x, y)
      pixels.push(p)
      const key = p.join(',')
      counts.set(key, (counts.get(key) || 0) + 1)
    }
  }
  const bg = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number)
  let far = 0
  for (const p of pixels) far = Math.max(far, Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]))
  return { bg, far }
}

// ── 1280 × 800: 기능 시험 전부 ─────────────────────────────────────────────
async function functionalRun(browser) {
  const tag = '[1280]'
  const context = await newTabletContext(browser)
  const page = steady(await context.newPage())
  // 일부러 깨진 파일을 열 때 pdf.js가 남기는 경고는 뺀다
  const errors = watchConsole(page, '1280', { ignore: ['Indexing all PDF objects'] })
  try {
    // 1, 9. 홈 → 카드 → /board, StrictMode 두 번 붙이기 뒤 엔진 하나
    await page.goto(`${BASE_URL}/`)
    check(`${tag} 홈에는 board-active 없음`, !(await page.evaluate(() => document.documentElement.classList.contains('board-active'))))
    await page.click('a[href="/board"]')
    await page.waitForSelector(rail('pen'))
    check(`${tag} 홈 카드로 /board 이동`, page.url().endsWith('/board'), page.url())
    check(`${tag} 판서 화면에서 html.board-active`, await page.evaluate(() => document.documentElement.classList.contains('board-active')))
    check(`${tag} ?debug=1 없이는 점검용 손잡이가 없음`, await page.evaluate(() => window.__board === undefined))
    await openBoard(page)

    // 2. 툴바 버튼 10개, 단축키, 펜 창, promote
    const labels = await page.$$eval('[data-rail]', (els) => els.map((e) => e.getAttribute('aria-label')))
    check(`${tag} 툴바 버튼 10개 순서와 이름`, JSON.stringify(labels) === JSON.stringify(RAIL_LABELS), labels.join(' | '))
    const keyTools = []
    for (const [key, want] of [['KeyW', 'highlighter'], ['KeyE', 'eraser'], ['KeyQ', 'pen']]) {
      await page.keyboard.press(key)
      await sleep(20)
      keyTools.push((await state(page)).tool === want)
    }
    check(`${tag} Q/W/E로 도구 바뀜`, keyTools.every(Boolean), keyTools.join(','))
    await frames(page)
    check(`${tag} 단축키로는 창이 열리지 않음`, (await page.locator('[data-popup]').count()) === 0)
    check(`${tag} 선택된 도구 aria-pressed`, (await page.getAttribute(rail('pen'), 'aria-pressed')) === 'true')
    await page.click(rail('pen'))
    check(`${tag} 펜 버튼 → 펜 창`, await visible(page, '[data-pen-popup="pen"]'))
    await page.click('[data-pen-popup="pen"] [data-width="4"]')
    let st = await state(page)
    const barWidths = await page.$$eval('[aria-label="도구 바로가기"] [data-width]', (els) => els.map((e) => e.dataset.width))
    check(`${tag} 창에서 굵기 4 → pens.pen.width`, st.pens.pen.width === 4, st.pens.pen.width)
    check(`${tag} 굵기 4가 바로가기 맨 앞`, barWidths.join(',') === '4,1.5,3', barWidths.join(','))
    const penPopupBox = await box(page, '[data-popup]')
    const railBox = await box(page, '[role="toolbar"][aria-label="그리기 도구"]')
    check(`${tag} 펜 창은 툴바의 캔버스 쪽(왼쪽)`, penPopupBox.x + penPopupBox.width <= railBox.x, `${Math.round(penPopupBox.x + penPopupBox.width)} <= ${Math.round(railBox.x)}`)
    await page.click(rail('pen'))
    check(`${tag} 열린 도구 버튼을 다시 누르면 창 닫힘`, (await page.locator('[data-popup]').count()) === 0)
    await page.click('[aria-label="도구 바로가기"] [data-color="#FF971E"]')
    st = await state(page)
    check(`${tag} 바로가기 색 클릭: 색 바뀌고 순서 그대로`, st.pens.pen.color === '#FF971E' && st.favorites.pen.colors.join() === '#2E3542,#FF508B,#FF971E', st.favorites.pen.colors.join())

    // 3. 지우개 → My → 확인 창
    await drawStroke(page)
    await page.click(rail('eraser'))
    await page.click('[data-popup] button:has-text("My")')
    const dialogText = await page.locator('[data-dialog]').innerText()
    check(`${tag} My 확인 창 문구`, dialogText.includes('내가 작성한 내용을 모두 삭제하시겠습니까?') && dialogText.includes('되돌리기로 복구할 수 있습니다.'), dialogText.replace(/\n/g, ' / '))
    const before = (await scene(page)).strokes
    await page.click('[data-dialog] button:has-text("취소")')
    check(`${tag} 취소하면 지워지지 않음`, before === 1 && (await scene(page)).strokes === 1, `선 ${before}개`)
    await page.click(rail('eraser'))
    await page.click('[data-popup] button:has-text("My")')
    await page.click('[data-dialog] button:has-text("삭제")')
    check(`${tag} 삭제하면 지워지고 되돌릴 수 있음`, (await scene(page)).strokes === 0 && (await state(page)).canUndo)
    await page.click(rail('eraser'))
    await page.click('[data-popup] button:has-text("All")')
    const allText = await page.locator('[data-dialog]').innerText()
    check(`${tag} All 확인 창 문구`, allText.includes('작성한 내용을 모두 삭제하시겠습니까?') && allText.includes('되돌리기로 복구할 수 있습니다.'))
    await page.keyboard.press('Escape')
    check(`${tag} Escape로 확인 창 닫힘`, (await page.locator('[data-dialog]').count()) === 0)
    await page.keyboard.press('KeyQ')

    // 4. 툴바 위치 (오른쪽 / 왼쪽 / 아래쪽), 새로고침 뒤에도 유지
    const railSel = '[role="toolbar"][aria-label="그리기 도구"]'
    const rightBox = await box(page, railSel)
    await page.click('[aria-label="설정"]')
    await page.click('[data-position="left"]')
    const leftBox = await box(page, railSel)
    await page.click('[data-position="bottom"]')
    const bottomBox = await box(page, railSel)
    check(`${tag} 오른쪽 툴바`, rightBox.x > 1280 - 100 && rightBox.height > rightBox.width, JSON.stringify(rightBox))
    check(`${tag} 왼쪽 툴바 (자료 목록 바로 오른쪽)`, leftBox.x < 300 && leftBox.height > leftBox.width, JSON.stringify(leftBox))
    check(`${tag} 아래쪽 툴바`, bottomBox.y > 800 - 100 && bottomBox.width > bottomBox.height, JSON.stringify(bottomBox))
    await page.reload()
    await page.waitForSelector(rail('pen'))
    const reloadBox = await box(page, railSel)
    check(`${tag} 새로고침 뒤에도 아래쪽`, Math.abs(reloadBox.y - bottomBox.y) < 2, `${reloadBox.y} vs ${bottomBox.y}`)
    await page.click('[aria-label="설정"]')
    await page.click('[data-position="right"]')
    await page.keyboard.press('Escape')

    // 5. PDF 추가, 쪽 이동, 회전, 확대해도 버튼 크기 그대로
    await addPdf(page, { name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('PDF가 아닌 내용') })
    check(`${tag} 열 수 없는 파일이면 오류 알림 (자료는 생기지 않음)`, (await waitFor(() => visible(page, '[data-notice="error"]'), PDF_WAIT_MS)) && (await state(page)).materials.length === 1)
    await page.click('[aria-label="알림 닫기"]')
    // 금방 열리므로 "여는 중…"은 화면이 바뀌는 것을 지켜보다가 잡는다
    await page.evaluate(() => {
      window.__sawLoading = false
      new MutationObserver(() => {
        if (document.querySelector('[data-material]:disabled')?.textContent.includes('여는 중…')) window.__sawLoading = true
      }).observe(document.body, { childList: true, subtree: true, attributes: true })
    })
    await addPdf(page)
    await waitFor(() => visible(page, '[data-footer-chip]'), PDF_WAIT_MS)
    check(`${tag} 여는 동안 "여는 중…"`, await page.evaluate(() => window.__sawLoading))
    check(`${tag} 자료가 열리고 쪽 번호 줄 보임`, await waitFor(() => visible(page, '[data-footer-chip]')))
    const title = await page.locator('[data-material] >> nth=1').innerText()
    await materialDrawer(page)
    const card = await page.locator('[data-material-card] >> nth=1').innerText()
    await materialDrawer(page, false)
    check(`${tag} 탭에 자료 제목, 자료함 카드에 제목과 9p`, title.includes('test-doc') && card.includes('test-doc') && card.includes('9p'), `${title} / ${card.replace(/\n/g, ' ')}`)
    const chip = async () => `${await page.inputValue('[aria-label="쪽 번호"]')} ${await page.locator('[data-footer-chip]').innerText()}`.replace(/\s+/g, ' ').trim()
    check(`${tag} "1 / 9"`, (await chip()) === '1 / 9', await chip())
    check(`${tag} 1쪽에는 이전 버튼 없음`, (await page.locator('[data-page-btn="prev"]').count()) === 0)
    await page.click('[data-page-btn="next"]')
    await frames(page)
    check(`${tag} 다음 → 2`, (await page.inputValue('[aria-label="쪽 번호"]')) === '2')
    await page.click('[data-page-btn="prev"]')
    await frames(page)
    check(`${tag} 이전 → 1`, (await page.inputValue('[aria-label="쪽 번호"]')) === '1')
    await page.fill('[aria-label="쪽 번호"]', '7')
    await page.press('[aria-label="쪽 번호"]', 'Enter')
    check(`${tag} 7 입력 + Enter → 7쪽`, (await state(page)).pageIndex === 6)
    await page.fill('[aria-label="쪽 번호"]', '42')
    await page.press('[aria-label="쪽 번호"]', 'Enter')
    await frames(page)
    check(`${tag} 없는 쪽 번호는 되돌림`, (await state(page)).pageIndex === 6 && (await page.inputValue('[aria-label="쪽 번호"]')) === '7')
    await openBoard(page) // (자료는 메모리에만 있으므로 새로 연다)
    await addPdf(page)
    await waitFor(() => visible(page, '[data-footer-chip]'))
    await page.keyboard.press('KeyR') // 화면에 맞춤
    const chipBefore = await box(page, '[data-footer-chip]')
    await page.click('[aria-label="우로 회전"]')
    st = await state(page)
    const chipAfter = await box(page, '[data-footer-chip]')
    check(`${tag} 우로 회전 → 90°, 세로 카드`, st.page.rotation === 90 && st.page.layout.card.h > st.page.layout.card.w, JSON.stringify(st.page.layout.card))
    check(`${tag} 회전하면 쪽 번호 줄 자리가 바뀜`, Math.abs(chipAfter.y - chipBefore.y) > 5, `${Math.round(chipBefore.y)} → ${Math.round(chipAfter.y)}`)
    await page.click('[aria-label="좌로 회전"]')
    check(`${tag} 좌로 회전 → 0°`, (await state(page)).page.rotation === 0)
    const nextA = await box(page, '[data-page-btn="next"]')
    const chipA = await box(page, '[data-footer-chip]')
    const zoomA = (await state(page)).zoom.percent
    await page.click(rail('zoomOut'))
    await page.click(rail('zoomOut'))
    const nextB = await box(page, '[data-page-btn="next"]')
    const chipB = await box(page, '[data-footer-chip]')
    const zoomB = (await state(page)).zoom.percent
    check(
      `${tag} 배율이 바뀌어도 버튼·줄 크기 그대로`,
      zoomA !== zoomB && Math.abs(nextA.width - nextB.width) < 0.5 && Math.abs(chipA.width - chipB.width) < 0.5,
      `${zoomA}% → ${zoomB}%: 버튼 ${nextA.width.toFixed(2)} → ${nextB.width.toFixed(2)}, 줄 ${chipA.width.toFixed(2)} → ${chipB.width.toFixed(2)}`,
    )
    check(`${tag} 다음 버튼은 56px`, Math.abs(nextA.width - 56) < 1.5, nextA.width.toFixed(2))

    // 6. 바로가기 접기·펼치기, 설정 스위치, "NN%"
    await page.click('[aria-label="도구 바로가기"] [aria-label="툴바 접기/펼치기"]')
    await frames(page)
    check(`${tag} 바로가기 접힘`, (await visible(page, '[data-shortcut-folded]')) && !(await visible(page, '[role="toolbar"][aria-label="도구 바로가기"]')))
    await page.click('[data-shortcut-folded]')
    await frames(page)
    check(`${tag} 바로가기 펼침`, await visible(page, '[role="toolbar"][aria-label="도구 바로가기"]'))
    await page.click('[aria-label="설정"]')
    await page.click('[role="switch"]')
    await frames(page)
    check(`${tag} 설정에서 바로가기 끄기`, (await page.locator('[aria-label="도구 바로가기"]').count()) === 0)
    await page.click('[role="switch"]')
    await frames(page)
    check(`${tag} 다시 켜기`, await visible(page, '[role="toolbar"][aria-label="도구 바로가기"]'))
    check(`${tag} 설정에 제작자`, (await page.locator('[role="dialog"][aria-label="설정"]').innerText()).includes('제작 · '))
    await page.keyboard.press('Escape')
    await sleep(1700) // 앞의 % 표시가 사라지게
    await page.click(rail('zoomIn'))
    const t0 = Date.now()
    const badgeText = (await waitFor(() => visible(page, '[data-zoom-badge]'), 500)) ? await page.locator('[data-zoom-badge]').innerText() : ''
    const percent = (await state(page)).zoom.percent
    check(`${tag} 확대 → "NN%" 표시`, badgeText === `${percent}%`, badgeText)
    await waitFor(async () => (await page.locator('[data-zoom-badge]').count()) === 0, 3000)
    const gone = Date.now() - t0
    check(`${tag} % 표시가 약 1.5초 뒤 사라짐`, gone > 1300 && gone < 2000, `${gone}ms`)
    await page.click(rail('more'))
    check(`${tag} 더 보기 → 텍스트·메모 창`, await visible(page, '[data-more-popup]'))
    await page.click(rail('more')) // 다시 누르면 닫힌다

    // 8. Space, 입력칸에서는 단축키 무시
    const s8 = await scene(page)
    await page.keyboard.down('Space')
    await drawStroke(page)
    await page.keyboard.up('Space')
    const s8b = await scene(page)
    check(`${tag} Space를 누른 동안 끌면 화면이 움직이고 선은 생기지 않음`, s8b.strokes === s8.strokes && Math.abs(s8b.view.tx - s8.view.tx) > 30, `이동 ${(s8b.view.tx - s8.view.tx).toFixed(1)}px, 선 ${s8b.strokes}개`)
    await page.focus('[aria-label="쪽 번호"]')
    await page.keyboard.press('KeyW')
    await page.keyboard.press('KeyE')
    check(`${tag} 쪽 번호 칸에서는 W/E 무시`, (await state(page)).tool === 'pen')
    await page.keyboard.press('Escape')

    // 7. 나가기 (필기 없음 / 있음), 뒤로 가기 보호
    await page.click('button:has-text("나가기")')
    check(`${tag} 필기 없으면 바로 나감`, await waitFor(async () => new URL(page.url()).pathname === '/'))
    check(`${tag} 나가면 board-active 없어짐`, await waitFor(() => page.evaluate(() => !document.documentElement.classList.contains('board-active'))))
    await openBoard(page)
    await drawStroke(page)
    check(`${tag} 선을 그으면 hasInk`, (await state(page)).hasInk)
    await page.click('button:has-text("나가기")')
    const leaveText = await page.locator('[data-dialog]').innerText()
    check(`${tag} 필기 있으면 나가기 확인`, leaveText.includes('나가면 지금까지 쓴 필기가 사라집니다. 나갈까요?'), leaveText.replace(/\n/g, ' / '))
    await page.click('[data-dialog] button:has-text("취소")')
    check(`${tag} 취소하면 그대로`, new URL(page.url()).pathname === '/board')
    await page.goBack({ timeout: 2000 }).catch(() => {})
    check(`${tag} 뒤로 가기 → 확인 창`, await waitFor(() => visible(page, '[data-dialog]')))
    await page.click('[data-dialog] button:has-text("취소")')
    check(`${tag} 취소 → 머무르고 보호 기록 다시 쌓음`, new URL(page.url()).pathname === '/board' && (await page.evaluate(() => Boolean(history.state?.boardGuard))))
    await page.goBack({ timeout: 2000 }).catch(() => {})
    await waitFor(() => visible(page, '[data-dialog]'))
    await page.click('[data-dialog] button:has-text("나가기")')
    check(`${tag} 뒤로 가기 확인 → 나가기 → 홈`, await waitFor(async () => new URL(page.url()).pathname === '/'), page.url())

    check(`${tag} 콘솔 오류 없음`, errors.length === 0, errors.slice(0, 3).join(' | '))
  } finally {
    await context.close()
  }
}

// ── 900 × 600: 다시하기까지 넘겨서 누르기, 아래쪽에서 확대 버튼 접기 (판 폭이 1000보다 좁을 때) ───────────
async function smallRun(browser) {
  const tag = '[900]'
  const context = await newTabletContext(browser, { viewport: { width: 900, height: 600 } })
  const page = steady(await context.newPage())
  const errors = watchConsole(page, '1000')
  try {
    await openBoard(page)
    await drawStroke(page)
    await page.keyboard.press('Control+KeyZ')
    check(`${tag} Ctrl+Z → 다시하기 가능`, (await state(page)).canRedo)
    const scroller = page.locator('[aria-label="그리기 도구"] > div')
    const overflow = await scroller.evaluate((el) => el.scrollHeight - el.clientHeight)
    check(`${tag} 툴바가 높이를 넘쳐 안에서 넘김`, overflow > 0, `${overflow}px`)
    check(`${tag} 페이지 자체는 스크롤 없음`, await page.evaluate(() => document.scrollingElement.scrollHeight <= innerHeight))
    for (let i = 0; i < 6; i += 1) {
      if (!(await visible(page, '[aria-label="뒤 도구 보기"]'))) break
      await page.click('[aria-label="뒤 도구 보기"]')
      await sleep(350)
    }
    const redoBox = await box(page, rail('redo'))
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-rail]')?.dataset.rail, { x: redoBox.x + redoBox.width / 2, y: redoBox.y + redoBox.height / 2 })
    check(`${tag} 화살표로 다시하기가 보이게 됨`, hit === 'redo', `elementFromPoint → ${hit}`)
    const before = (await scene(page)).strokes
    await page.mouse.click(redoBox.x + redoBox.width / 2, redoBox.y + redoBox.height / 2)
    check(`${tag} 다시하기를 누르면 되돌린 선이 돌아옴`, before === 0 && (await scene(page)).strokes === 1 && (await state(page)).hasInk)

    await page.click('[aria-label="설정"]')
    await page.click('[data-position="bottom"]')
    await page.keyboard.press('Escape')
    const ids = await page.$$eval('[data-rail]', (els) => els.map((e) => e.dataset.rail))
    check(`${tag} 좁은 화면 + 아래쪽: 확대 버튼 3개 → 1개`, ids.includes('zoomGroup') && !ids.includes('zoomOut'), ids.join(','))
    await page.click(rail('zoomGroup'))
    const groupLabels = await page.$$eval('[data-popup] button', (els) => els.map((e) => e.getAttribute('aria-label')))
    check(`${tag} 접힌 "화면 확대"를 누르면 3개`, groupLabels.length === 3, groupLabels.join(','))
    await page.keyboard.press('Escape')
    await page.click('[aria-label="설정"]')
    await page.click('[data-position="right"]')
    await page.keyboard.press('Escape')
    await addPdf(page)
    await waitFor(() => visible(page, '[data-footer-chip]'))
    await page.screenshot({ path: path.join(SHOTS, 'board-1000x600.png') })
    check(`${tag} 콘솔 오류 없음`, errors.length === 0, errors.slice(0, 3).join(' | '))
  } finally {
    await context.close()
  }
}

// ── 강제 다크 모드: 색 견본은 그대로, 상자들은 불투명, 글자는 읽힌다 ───────────
async function darkRun(browser, viewport) {
  const tag = `[dark ${viewport.width}]`
  const context = await newTabletContext(browser, { viewport, colorScheme: 'light' })
  const page = steady(await context.newPage())
  const errors = watchConsole(page, `dark${viewport.width}`)
  try {
    await forceDark(context, page)
    await openBoard(page)
    await addPdf(page)
    await waitFor(() => visible(page, '[data-footer-chip]'))
    await page.mouse.move(5, 5)
    await sleep(300)
    const shot = await capture(page, { path: path.join(SHOTS, `board-dark-${viewport.width}x${viewport.height}.png`) })
    const swatches = await page.$$eval('[aria-label="도구 바로가기"] canvas[data-color]', (els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect()
        return { color: e.dataset.color, x: r.x + r.width / 2, y: r.y + r.height / 2 }
      }),
    )
    const swatchOk = swatches.map((s) => colorNear(shot.hex(s.x, s.y), s.color.toLowerCase(), 4))
    check(`${tag} 색 견본 3개가 원래 색 그대로`, swatches.length === 3 && swatchOk.every(Boolean), swatches.map((s, i) => `${s.color}→${shot.hex(s.x, s.y)}${swatchOk[i] ? '' : '!'}`).join(' '))
    const alphas = await page.evaluate(() =>
      ['[aria-label="그리기 도구"]', '[aria-label="도구 바로가기"]', '[data-footer-chip]', '[data-page-btn="next"]'].map((sel) => {
        const bg = getComputedStyle(document.querySelector(sel)).backgroundColor
        const m = bg.match(/rgba?\(([^)]+)\)/)
        const parts = m ? m[1].split(',').map(Number) : []
        return { sel, bg, opaque: parts.length === 3 || parts[3] === 1 }
      }),
    )
    check(`${tag} 툴바·바로가기·쪽 번호 줄·넘김 버튼은 불투명 배경`, alphas.every((a) => a.opaque), alphas.map((a) => a.bg).join(' '))
    const total = await box(page, '[data-footer-chip] span')
    const c1 = contrastIn(shot, total)
    check(`${tag} "/ 9" 글자가 바탕과 뚜렷이 다름`, c1.far > 150, `바탕 ${c1.bg} 차이 ${c1.far}`)
    const penBtn = await box(page, rail('eraser'))
    const c2 = contrastIn(shot, penBtn)
    check(`${tag} 툴바 아이콘이 바탕과 뚜렷이 다름`, c2.far > 150, `바탕 ${c2.bg} 차이 ${c2.far}`)
    check(`${tag} 콘솔 오류 없음`, errors.length === 0, errors.slice(0, 3).join(' | '))
  } finally {
    await context.close()
  }
}

async function normalShot(browser) {
  const context = await newTabletContext(browser)
  const page = steady(await context.newPage())
  try {
    await openBoard(page)
    await addPdf(page)
    await waitFor(() => visible(page, '[data-footer-chip]'))
    await drawStroke(page)
    await page.click(rail('pen'))
    await sleep(200)
    await page.screenshot({ path: path.join(SHOTS, 'board-1280x800.png') })
  } finally {
    await context.close()
  }
}

const browser = await launch()
try {
  await functionalRun(browser)
  await smallRun(browser)
  await normalShot(browser)
  await darkRun(browser, { width: 1280, height: 800 })
  await darkRun(browser, { width: 1000, height: 600 })
} catch (err) {
  check('시험 도중 오류 없음', false, err.stack || err.message)
} finally {
  await browser.close()
}
report('판서 화면의 버튼과 창 (진짜 엔진)')
console.log(`스크린샷: ${SHOTS}`)
