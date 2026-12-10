// 판서 화면(React)의 텍스트·메모 시험: 더 보기 창, 도구 바로가기 칸, 편집 창, 고르기 테두리·막대, 옮기기·크기·색·삭제, 다크 모드, 확대.
// 엔진은 ?debug=1일 때 생기는 window.__board.engine으로 들여다본다. 결과는 엔진 상태와 화면 픽셀로 확인한다.
// 실행: node tests/e2e/board-objects.mjs [스크린샷 폴더]   (개발 서버가 http://localhost:5180 에 떠 있어야 한다)
import fs from 'node:fs'
import path from 'node:path'
import { BASE_URL, capture, colorNear, createChecker, fingerDrag, forceDark, launch, newTabletContext, penStroke, sleep, touch, watchConsole, wheel } from './lib.mjs'

const SHOTS = process.argv[2] || process.env.BOARD_SHOTS || path.join(process.env.TEMP || '.', 'board-objects-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const { check, report } = createChecker()
const rail = (id) => `[data-rail="${id}"]`
const TEXT_COLOR = '#2e3542'
const MEMO_COLOR = '#fff4b8'

const state = (page) => page.evaluate(() => window.__board.engine.getState())
const stats = (page) => page.evaluate(() => {
  const d = window.__board.engine.getDebugStats()
  return { strokes: d.scene.strokes, objects: d.objects.count }
})
const frames = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
const settle = async (page) => {
  await sleep(120)
  await frames(page)
}
/** 판 좌표(bu) → 화면 좌표(CSS px) */
const geo = (page) => page.evaluate(() => {
  const v = window.__board.engine.getDebugStats().view
  const r = document.querySelector('[data-live-canvas]').getBoundingClientRect()
  return { s: v.s, tx: v.tx + r.left, ty: v.ty + r.top }
})
const at = (g, x, y) => ({ x: g.tx + x * g.s, y: g.ty + y * g.s })
const rectOf = (g, r) => ({ x: g.tx + r.x * g.s, y: g.ty + r.y * g.s, width: r.w * g.s, height: r.h * g.s })
const box = (page, sel) => page.locator(sel).first().boundingBox()

async function penTap(env, x, y) {
  await penStroke(env.cdp, [{ x, y }, { x, y }])
  await settle(env.page)
}
async function penDrag(env, from, to) {
  const pts = Array.from({ length: 11 }, (_, i) => ({ x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 }))
  await penStroke(env.cdp, pts, { stepMs: 8 })
  await settle(env.page)
}
/** 판 좌표의 점을 펜으로 톡 */
async function tapBu(env, x, y) {
  const p = at(await geo(env.page), x, y)
  await penTap(env, p.x, p.y)
}
/** 고르기 테두리 왼쪽 선의 화면 두께 (CSS px): 여러 줄에서 청록 픽셀이 이어진 가장 긴 폭 */
async function outlinePx(page) {
  const b = await box(page, '[data-selection-box]')
  const img = await capture(page)
  let best = 0
  for (let y = b.y + 4; y < b.y + b.height - 4 && y < 790; y += 1) {
    if (y < 0) continue
    const n = img.count({ x: b.x - 6, y, width: 12, height: 1 / img.scale }, (c) => colorNear(c, '#00a5a1', 40))
    best = Math.max(best, n / img.scale)
  }
  return best
}
const inkCount = (img, rect, color) => img.count(rect, (c) => colorNear(c, color, 10))

async function open(browser, { dark = false } = {}) {
  const context = await newTabletContext(browser, { colorScheme: 'light' })
  const page = await context.newPage()
  const errors = watchConsole(page, dark ? 'dark' : 'light')
  const cdp = dark ? await forceDark(context, page) : await context.newCDPSession(page)
  await page.goto(`${BASE_URL}/board?debug=1`)
  await page.waitForSelector(rail('pen'))
  await page.waitForFunction(() => window.__board?.engine.getDebugStats().stage?.w > 0)
  await page.addStyleTag({ content: '[data-debug-panel] { display: none !important }' })
  await sleep(300)
  return { context, page, cdp, errors }
}

/** 지금 도구(텍스트·메모)로 판 좌표 (x, y)에 물건을 만들고, 글을 넣고, 빈 곳을 펜으로 눌러 마친다 */
async function place(env, x, y, text) {
  await tapBu(env, x, y)
  if (text) await env.page.keyboard.insertText(text)
  await tapBu(env, 1700, 1000)
}

const browser = await launch()
try {
  // ── 1. 밝은 화면: 만들기 → 고르기 → 옮기기·크기·색·삭제 ──
  {
    const env = await open(browser)
    const { page } = env

    // 더 보기 → 텍스트
    await page.click(rail('more'))
    await settle(page)
    check('더 보기 → 창이 뜬다 ([메모] [텍스트])', (await page.locator('[data-more-popup] [data-object-kind]').count()) === 2)
    await page.click('[data-more-popup] [data-object-kind="text"]')
    await settle(page)
    let s = await state(page)
    const moreOn = await page.getAttribute(rail('more'), 'aria-pressed')
    check('[텍스트] → 도구 text, 더 보기 버튼이 선택된 모양', s.tool === 'text' && moreOn === 'true', `${s.tool}, ${moreOn}`)
    check('텍스트 모양: 크기 5개("40pt") + 색 8개', (await page.locator('[data-more-popup] [data-text-size]').count()) === 5 && (await page.locator('[data-more-popup] button[data-color]').count()) === 8 && (await page.locator('[data-more-popup] [data-text-size="40"]').innerText()) === '40pt')

    // 판을 펜으로 톡 → 편집 창에 포커스
    await tapBu(env, 400, 300)
    s = await state(page)
    const focused = await page.evaluate(() => document.activeElement?.hasAttribute('data-object-editor') === true)
    check('펜으로 톡 → 창이 닫히고 편집 창에 포커스', s.editing?.kind === 'text' && focused && (await page.locator('[data-popup]').count()) === 0, JSON.stringify(s.editing))
    await page.keyboard.insertText('한국사 임시정부')
    await page.keyboard.press('Space') // 편집 중 Space는 글자 (화면 이동이 켜지지 않는다)
    await page.screenshot({ path: path.join(SHOTS, 'objects-1-editing.png') })
    const typed = await page.evaluate(() => document.querySelector('[data-object-editor]').value)
    check('편집 중 Space는 글자로 들어간다', typed === '한국사 임시정부 ', JSON.stringify(typed))
    await page.keyboard.press('Backspace')
    await tapBu(env, 1700, 1000) // 판을 펜으로 눌러 마친다
    s = await state(page)
    let st = await stats(page)
    let g = await geo(page)
    let img = await capture(page, { path: path.join(SHOTS, 'objects-2-text.png') })
    const textInk = inkCount(img, rectOf(g, { x: 400, y: 300, w: 600, h: 52 }), TEXT_COLOR)
    check('판을 눌러 마침 → 텍스트 1개, 점은 안 찍힘, 도구는 펜으로', s.editing === null && st.objects === 1 && st.strokes === 0 && s.tool === 'pen', `물건 ${st.objects}, 선 ${st.strokes}, 도구 ${s.tool}`)
    check('텍스트 픽셀이 상자 안에 글자색으로 있다', textInk > 150, `${textInk}px`)

    // 도구 바로가기 [T] [메모]
    await page.click('[data-object-tool="text"]')
    await settle(page)
    const tTool = (await state(page)).tool
    await page.click('[data-object-tool="memo"]')
    await settle(page)
    s = await state(page)
    check('바로가기 [T] → text, [메모] → memo (칸이 선택된 모양)', tTool === 'text' && s.tool === 'memo' && (await page.getAttribute('[data-object-tool="memo"]', 'aria-pressed')) === 'true', `${tTool}, ${s.tool}`)
    await place(env, 1100, 300, '')
    g = await geo(page)
    img = await capture(page)
    const memoCenter = at(g, 1250, 450)
    check('메모: 빈 메모도 남고, 가운데가 메모 색 그대로', (await stats(page)).objects === 2 && img.hex(memoCenter.x, memoCenter.y) === MEMO_COLOR, img.hex(memoCenter.x, memoCenter.y))

    // 화면 이동 도구로 톡 → 고르기
    await page.click(rail('move'))
    await tapBu(env, 450, 320)
    s = await state(page)
    g = await geo(page)
    const outline = await box(page, '[data-selection-box]')
    const want = rectOf(g, s.selection?.rect || { x: 0, y: 0, w: 0, h: 0 })
    const near = (a, b) => Math.abs(a - b) < 1.5
    check('톡 → 텍스트를 고르고 테두리가 그 자리에', s.selection?.kind === 'text' && outline && near(outline.x, want.x - 3) && near(outline.y, want.y - 3) && near(outline.width, want.width + 6) && near(outline.height, want.height + 6), `${JSON.stringify(outline)} vs ${JSON.stringify(want)}`)
    const bar = await box(page, '[data-action-bar]')
    check('작은 막대가 물건 위에 [편집] [색] [크기] [삭제]', bar && bar.y + bar.height <= outline.y && (await page.locator('[data-action-bar] [data-action]').count()) === 4)
    await page.screenshot({ path: path.join(SHOTS, 'objects-3-selected.png') })

    // 끌어 옮기기 → 되돌리기
    await penDrag(env, at(g, 450, 320), at(g, 650, 420))
    s = await state(page)
    img = await capture(page)
    const movedInk = inkCount(img, rectOf(g, { x: 600, y: 400, w: 600, h: 52 }), TEXT_COLOR)
    const oldInk = inkCount(img, rectOf(g, { x: 400, y: 300, w: 190, h: 52 }), TEXT_COLOR)
    check('끌기 → 텍스트가 (600, 400)으로 옮겨진다 (픽셀)', s.selection?.rect.x === 600 && s.selection?.rect.y === 400 && movedInk > 150 && oldInk === 0, `${JSON.stringify(s.selection?.rect)}, 새 자리 ${movedInk}px, 옛 자리 ${oldInk}px`)
    await page.click(rail('undo'))
    await settle(page)
    s = await state(page)
    img = await capture(page)
    check('되돌리기 → 제자리 (고르기도 따라온다)', s.selection?.rect.x === 400 && inkCount(img, rectOf(g, { x: 400, y: 300, w: 600, h: 52 }), TEXT_COLOR) > 150, JSON.stringify(s.selection?.rect))

    // 크기 ▾ → 80pt
    await page.click('[data-action="size"]')
    await page.click('[data-action-menu="size"] [data-text-size="80"]')
    await settle(page)
    s = await state(page)
    img = await capture(page)
    const bigInk = inkCount(img, rectOf(g, s.selection.rect), TEXT_COLOR)
    check('크기 80pt → 글자가 커진다', s.selection.size === 80 && bigInk > textInk * 2, `${s.selection.size}pt, ${textInk} → ${bigInk}px`)

    // 메모 고르기 → 손잡이로 크기 → 색
    await tapBu(env, 1250, 450)
    s = await state(page)
    const handle = await box(page, '[data-selection-handle]')
    const hc = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }
    const corner = at(g, 1400, 600)
    check('메모를 고르면 손잡이가 오른쪽 아래 모서리에', s.selection?.kind === 'memo' && near(hc.x, corner.x) && near(hc.y, corner.y), `${JSON.stringify(hc)} vs ${JSON.stringify(corner)}`)
    await penDrag(env, corner, { x: corner.x + 100 * g.s, y: corner.y + 50 * g.s })
    s = await state(page)
    check('손잡이를 끌면 메모가 커진다 (400×350)', s.selection?.rect.w === 400 && s.selection?.rect.h === 350, JSON.stringify(s.selection?.rect))
    await page.click('[data-action="color"]')
    check('색 ▾ → 메모 색 6개', (await page.locator('[data-action-menu="color"] button[data-color]').count()) === 6)
    await page.click('[data-action-menu="color"] button[data-color="#CCF3EA"]')
    await settle(page)
    img = await capture(page, { path: path.join(SHOTS, 'objects-4-memo-color.png') })
    check('막대에서 색을 바꾸면 메모 픽셀이 바뀐다', img.hex(memoCenter.x, memoCenter.y) === '#ccf3ea', img.hex(memoCenter.x, memoCenter.y))

    // 삭제 버튼 → 묻기 → 사라짐, 되돌리기 → 돌아옴
    await page.click('[data-action="delete"]')
    const asked = await page.locator('[data-dialog]').innerText()
    await page.click('[data-dialog] button:has-text("삭제")')
    await settle(page)
    s = await state(page)
    img = await capture(page)
    check('삭제 → "삭제 하시겠습니까?" → 메모가 사라진다', asked.includes('삭제 하시겠습니까?') && s.selection === null && (await stats(page)).objects === 1 && img.hex(memoCenter.x, memoCenter.y) !== '#ccf3ea', img.hex(memoCenter.x, memoCenter.y))
    await page.click(rail('undo'))
    await settle(page)
    img = await capture(page)
    check('되돌리기 → 메모가 돌아온다', (await stats(page)).objects === 2 && img.hex(memoCenter.x, memoCenter.y) === '#ccf3ea')

    // Delete 키 → 묻기 → 지움, Escape → 고르기 풀기
    await tapBu(env, 1250, 450)
    await page.keyboard.press('Delete')
    await page.waitForSelector('[data-dialog]')
    await page.click('[data-dialog] button:has-text("삭제")')
    await settle(page)
    check('Delete 키 → 묻고 지운다', (await stats(page)).objects === 1 && (await state(page)).selection === null)
    await page.click(rail('undo'))
    await tapBu(env, 450, 320)
    const before = (await state(page)).selection
    await page.keyboard.press('Escape')
    await settle(page)
    check('Escape → 고르기가 풀리고 테두리가 사라진다', before && (await state(page)).selection === null && (await page.locator('[data-selection-box]').count()) === 0)

    // 확대 3배: 테두리 두께와 막대 크기는 화면에서 같다
    await tapBu(env, 450, 320)
    const bar1 = await box(page, '[data-action-bar]')
    const ow1 = await outlinePx(page)
    const s1 = (await geo(page)).s
    // Ctrl+휠로 글자 위를 중심으로 확대한다 (물건이 화면 안에 남게)
    const zc = at(await geo(page), 420, 326)
    for (let i = 0; i < 20 && (await geo(page)).s < s1 * 2.9; i += 1) {
      await wheel(env.cdp, zc.x, zc.y, -200, { modifiers: 2 })
      await sleep(120)
    }
    await settle(page)
    const g3 = await geo(page)
    const bar3 = await box(page, '[data-action-bar]')
    const ow3 = await outlinePx(page)
    await page.screenshot({ path: path.join(SHOTS, 'objects-5-zoom.png') })
    check(
      '확대해도 막대·테두리는 화면에서 같은 크기',
      g3.s / s1 > 2.5 && near(bar1.width, bar3.width) && near(bar1.height, bar3.height) && ow1 >= 1.5 && ow1 <= 4.5 && Math.abs(ow3 - ow1) <= 1,
      `배율 ${(g3.s / s1).toFixed(2)}, 막대 ${bar1.width.toFixed(1)}×${bar1.height.toFixed(1)} → ${bar3.width.toFixed(1)}×${bar3.height.toFixed(1)}, 테두리 ${ow1} → ${ow3}px`,
    )
    // 손가락으로 화면을 올려 물건 위쪽이 판서 영역 위 끝에 가까워지면 막대가 물건 아래로 간다
    const stageTop = (await box(page, '[data-live-canvas]')).y
    const sel3 = await box(page, '[data-selection-box]')
    const lift = sel3.y - stageTop - 30
    await fingerDrag(env.cdp, { x: 900, y: 600 }, { x: 900, y: 600 - lift })
    await settle(page)
    await sleep(200)
    const flipped = await page.getAttribute('[data-action-bar]', 'data-action-bar')
    const barF = await box(page, '[data-action-bar]')
    const selF = await box(page, '[data-selection-box]')
    check('막대가 위로 나가면 물건 아래에 붙는다', flipped === 'below' && barF.y >= selF.y + selF.height, `${flipped}, 막대 y ${barF.y.toFixed(0)}, 물건 아래 ${(selF.y + selF.height).toFixed(0)}`)
    check('밝은 화면 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
    await env.context.close()
  }

  // ── 2. 강제 다크 모드: 캔버스 안의 색은 그대로, 막대는 불투명 ──
  {
    const env = await open(browser, { dark: true })
    const { page } = env
    await page.click('[data-object-tool="memo"]')
    await place(env, 1100, 300, '메모')
    await page.click('[data-object-tool="text"]')
    await place(env, 400, 300, '한국사 임시정부')
    const g = await geo(page)
    let img = await capture(page)
    const mc = at(g, 1250, 520)
    const textInk = inkCount(img, rectOf(g, { x: 400, y: 300, w: 600, h: 52 }), TEXT_COLOR)
    check('다크: 메모 색과 텍스트 색이 그대로', img.hex(mc.x, mc.y) === MEMO_COLOR && textInk > 150, `${img.hex(mc.x, mc.y)}, 글자 ${textInk}px`)
    await page.click(rail('move'))
    await tapBu(env, 1250, 520)
    const bar = await box(page, '[data-action-bar] [data-action="edit"]')
    img = await capture(page, { path: path.join(SHOTS, 'objects-6-dark.png') })
    // 막대의 [편집] 버튼 왼쪽 위 안쪽 (글자가 없는 바탕): 불투명하면 뒤의 흰 종이가 비치지 않는다
    const bg = img.px(bar.x + 3, bar.y + 3)
    const lum = (bg[0] + bg[1] + bg[2]) / 3
    check('다크: 막대는 어두운 불투명 상자 (흰 종이가 비치지 않음)', lum < 110, `#${bg.map((n) => n.toString(16).padStart(2, '0')).join('')}`)
    // [편집] → 편집 창에 포커스, 막대는 숨는다. 글을 더하고 판을 눌러 마친다
    await page.click('[data-action="edit"]')
    await settle(page)
    const editState = await state(page)
    const editFocused = await page.evaluate(() => document.activeElement?.hasAttribute('data-object-editor') === true)
    check('[편집] → 고른 메모를 편집 (창에 포커스, 막대 숨김)', editState.editing?.kind === 'memo' && editFocused && (await page.locator('[data-action-bar]').count()) === 0)
    await page.keyboard.insertText(' 추가')
    await tapBu(env, 1700, 1000)
    const after = await page.evaluate(() => window.__board.engine.getState())
    check('판을 눌러 편집을 마치면 메모가 다시 고른 상태', after.editing === null && after.selection?.kind === 'memo', JSON.stringify(after.selection))
    check('다크 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
    await env.context.close()
  }

  // ── 3. 검토에서 고친 것: 마칠 때 글이 튀지 않음, 글을 칠 때 화면이 밀리지 않음, 가장자리 물건의 막대 ──
  {
    const env = await open(browser)
    const { page } = env
    const engine = (fn, arg) => page.evaluate(fn, arg)
    // 80pt 텍스트: 편집 창의 글자 윗줄과 마친 뒤 캔버스 글자 윗줄이 같은 높이
    await engine(() => {
      window.__board.engine.setTool('text')
      window.__board.engine.setObjectStyle('text', { size: 80, color: '#FF508B' })
    })
    await tapBu(env, 400, 400)
    await page.keyboard.insertText('가나다')
    await settle(page)
    const g = await geo(page)
    const band = rectOf(g, { x: 400, y: 380, w: 600, h: 160 })
    const topRow = (img) => {
      for (let y = band.y; y < band.y + band.height; y += 1 / img.scale) {
        if (img.count({ x: band.x, y, width: band.width, height: 1 / img.scale }, (c) => colorNear(c, '#ff508b', 40)) > 0) return y
      }
      return null
    }
    const before = topRow(await capture(page))
    await tapBu(env, 1700, 1000)
    const after = topRow(await capture(page))
    check('80pt 텍스트: 편집을 마칠 때 글이 위아래로 튀지 않는다 (1.5px 이내)', before !== null && after !== null && Math.abs(after - before) <= 1.5, `편집 중 ${before?.toFixed(1)}, 마친 뒤 ${after?.toFixed(1)}`)

    // 확대한 채 화면 아래쪽에 여러 줄을 쳐도 판서 영역(툴바 포함)이 밀리지 않는다
    for (let i = 0; i < 3; i += 1) await page.click(rail('zoomIn'))
    await settle(page)
    const railTop = (await box(page, rail('pen'))).y
    await page.evaluate(() => window.__board.engine.setTool('text'))
    await penTap(env, 600, 740)
    await page.keyboard.insertText('하나')
    for (const word of ['둘', '셋', '넷']) {
      await page.keyboard.press('Enter')
      await page.keyboard.insertText(word)
    }
    await settle(page)
    const scrolled = await page.evaluate(() => {
      const st = document.querySelector('[data-live-canvas]').parentElement
      return { top: st.scrollTop, left: st.scrollLeft }
    })
    const railTop2 = (await box(page, rail('pen'))).y
    check('확대한 채 아래쪽에서 여러 줄을 쳐도 판서 영역이 밀리지 않는다', scrolled.top === 0 && scrolled.left === 0 && Math.abs(railTop2 - railTop) < 1, `${JSON.stringify(scrolled)}, 툴바 ${railTop} → ${railTop2}`)
    await penTap(env, 300, 300)

    // 판 왼쪽 끝의 좁은 텍스트: 막대가 판서 영역 안으로 밀려 [편집]·[색]이 눌린다
    await page.click(rail('fit'))
    await settle(page)
    await engine(() => {
      window.__board.engine.setObjectStyle('text', { size: 20 })
      window.__board.engine.setTool('text')
    })
    await tapBu(env, 2, 900)
    await page.keyboard.insertText('가')
    await tapBu(env, 1700, 1000)
    await page.click(rail('move'))
    await tapBu(env, 10, 912)
    await settle(page)
    await sleep(200)
    const reach = await page.evaluate(() => {
      const stage = document.querySelector('[data-live-canvas]').parentElement.getBoundingClientRect()
      return [...document.querySelectorAll('[data-action-bar] [data-action]')].map((b) => {
        const r = b.getBoundingClientRect()
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return { action: b.dataset.action, ok: b.contains(hit) && r.left >= stage.left - 0.5 }
      })
    })
    check('판 왼쪽 끝의 물건: 막대의 버튼이 모두 판서 영역 안에서 눌린다', reach.length >= 3 && reach.every((r) => r.ok), JSON.stringify(reach))
    check('3 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
    await env.context.close()
  }

  // ── 4. 손가락으로 물건 끌기 (화면 이동 도구에서만) ──
  {
    const env = await open(browser)
    const { page, cdp } = env
    await page.evaluate(() => window.__board.engine.setTool('memo'))
    await place(env, 300, 300)
    // 고른 메모의 자리 (bu)
    const objectAt = () => page.evaluate(() => window.__board.engine.getState().selection?.rect ?? null)
    // 펜 도구: 손가락이 메모 위에서 끌어도 화면만 움직이고 메모는 그대로
    await page.evaluate(() => window.__board.engine.setTool('pen'))
    let g = await geo(page)
    const v0 = await page.evaluate(() => window.__board.engine.getDebugStats().view)
    await sleep(500) // 펜을 뗀 직후 0.4초는 손가락을 손바닥으로 보고 무시한다
    await fingerDrag(cdp, at(g, 450, 450), at(g, 550, 500))
    await settle(page)
    const v1 = await page.evaluate(() => window.__board.engine.getDebugStats().view)
    await page.click(rail('move'))
    await tapBu(env, 450, 450)
    const r0 = await objectAt()
    check('펜 도구에서는 손가락이 메모를 끌지 않는다 (화면이 움직이고 메모는 제자리)', v1.tx !== v0.tx && r0 && r0.x === 300 && r0.y === 300, `화면 ${v0.tx.toFixed(1)} → ${v1.tx.toFixed(1)}, 메모 ${JSON.stringify(r0)}`)
    // 화면 이동 도구: 메모 위에서 시작한 손가락은 메모를 옮긴다
    g = await geo(page)
    const vBefore = await page.evaluate(() => window.__board.engine.getDebugStats().view)
    await sleep(500) // 펜을 뗀 직후 0.4초는 손가락을 손바닥으로 보고 무시한다
    await fingerDrag(cdp, at(g, 450, 450), at(g, 650, 550))
    await settle(page)
    const r1 = await objectAt()
    const v2 = await page.evaluate(() => window.__board.engine.getDebugStats().view)
    check('화면 이동 도구: 메모 위의 손가락은 메모를 옮기고 화면은 그대로', r1 && Math.abs(r1.x - 500) <= 3 && Math.abs(r1.y - 400) <= 3 && Math.abs(v2.tx - vBefore.tx) < 1 && Math.abs(v2.ty - vBefore.ty) < 1, `메모 ${JSON.stringify(r1)}, 화면 ${vBefore.tx.toFixed(2)} → ${v2.tx.toFixed(2)}`)
    const img = await capture(page)
    const c = at(await geo(page), 650, 550)
    check('옮긴 자리에 메모 색', colorNear(img.hex(c.x, c.y), MEMO_COLOR, 4), img.hex(c.x, c.y))
    // 빈 곳에서 시작한 손가락은 지금처럼 화면을 옮긴다
    g = await geo(page)
    await sleep(500) // 펜을 뗀 직후 0.4초는 손가락을 손바닥으로 보고 무시한다
    await fingerDrag(cdp, at(g, 1500, 900), at(g, 1400, 850))
    await settle(page)
    const v3 = await page.evaluate(() => window.__board.engine.getDebugStats().view)
    const r2 = await objectAt()
    check('화면 이동 도구: 빈 곳의 손가락은 화면을 옮긴다', v3.tx !== v2.tx && r2 && r2.x === r1.x, `화면 ${v2.tx.toFixed(1)} → ${v3.tx.toFixed(1)}`)
    // 되돌리기로 손가락으로 옮긴 것이 돌아간다
    await page.click(rail('undo'))
    await settle(page)
    const r3 = await objectAt()
    check('손가락으로 옮긴 것도 되돌리기 한 칸', r3 && r3.x === 300 && r3.y === 300, JSON.stringify(r3))
    // 손가락 톡: 메모 도구로 만들고 글을 쓴 뒤, 다른 곳을 손가락으로 톡 → 확정
    const fingerTap = async (p) => {
      await sleep(500) // 펜을 뗀 직후 0.4초는 손가락을 무시한다
      await touch(cdp, 'touchStart', [{ id: 7, x: p.x, y: p.y }])
      await sleep(60)
      await touch(cdp, 'touchEnd', [])
      await settle(page)
    }
    await page.evaluate(() => window.__board.engine.setTool('memo'))
    g = await geo(page)
    await fingerTap(at(g, 1000, 300))
    const focused = await page.evaluate(() => document.activeElement?.hasAttribute('data-object-editor') ?? false)
    await page.keyboard.insertText('손가락으로 쓴 메모')
    await fingerTap(at(g, 1600, 950))
    const done = await page.evaluate(() => {
      const s = window.__board.engine.getState()
      return { editing: s.editing, tool: s.tool, objects: window.__board.engine.getDebugStats().objects.count }
    })
    check('메모 도구에서 손가락 톡 → 메모가 생기고 글 상자에 포커스', focused, String(focused))
    check('입력 중 다른 곳을 손가락으로 톡 → 확정 (편집 끝, 쓰던 도구로)', done.editing === null && done.tool === 'move' && done.objects === 2, JSON.stringify(done))
    check('4 콘솔 오류 없음', env.errors.length === 0, env.errors.slice(0, 3).join(' | '))
    await env.context.close()
  }
} finally {
  await browser.close()
}
report('판서 화면 텍스트·메모')
