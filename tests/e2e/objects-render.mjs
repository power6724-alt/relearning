// 물건(텍스트·메모) 그리기를 실제 크롬에서 확인한다. 시험 화면은 tests/harness/objects.html.
//
//   node tests/e2e/objects-render.mjs [스크린숏 폴더]   (개발 서버 http://localhost:5180 이 켜져 있어야 한다)
//
// 메모 바탕색이 정확한지, 글자가 텍스트 상자 안에만 있는지, 3배 확대에서도 선명한지(글자 픽셀 중 글자색 그대로인 비율),
// 강제 다크 모드에서도 같은 색인지 픽셀로 잰다.
import { BASE_URL, capture, colorNear, createChecker, forceDark, launch, watchConsole } from './lib.mjs'

const HARNESS = `${BASE_URL}/tests/harness/objects.html`
const SHOT_DIR = process.argv[2] || null
const { check, report } = createChecker()
const TEXT = [10, 153, 255] // #0A99FF
const isInk = ([r, , b]) => b - r > 60 // 파란 글자 (판 #F9FAFB, 메모 분홍과 갈린다)
const isSolid = (px) => colorNear(px, TEXT, 12)

async function open(browser, dark) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' })
  const page = await context.newPage()
  if (dark) await forceDark(context, page)
  const errors = watchConsole(page, dark ? 'dark' : 'light')
  await page.goto(HARNESS)
  await page.waitForFunction(() => window.__ready === true)
  return { context, page, errors }
}

// 보기 하나에서 잰 값들
async function measure(page, view, { shot } = {}) {
  await page.evaluate((v) => window.__t.setView(v), view)
  const img = await capture(page, { path: shot })
  const at = (x, y) => [view.tx + x * view.s, view.ty + y * view.s] // bu → CSS px
  const [mx, my] = at(350, 450) // 메모 아래쪽 (글자가 없는 곳)
  const [tx, ty] = at(700, 300)
  const textRect = { x: tx, y: ty, width: Math.min(600 * view.s, 1280 - tx), height: 2 * 52 * view.s }
  const ink = img.count(textRect, isInk)
  const solid = img.count(textRect, isSolid)
  return {
    memo: img.hex(mx, my),
    ink,
    solidRatio: ink ? solid / ink : 0,
    right: img.count({ x: tx + 600 * view.s + 2, y: ty, width: 60, height: textRect.height }, isInk),
    below: img.count({ x: tx, y: ty + textRect.height + 4, width: Math.min(textRect.width, 400), height: 40 }, isInk),
    board: img.hex(at(1500, 900)[0], at(1500, 900)[1]),
  }
}

const FIT = { s: 0.6, tx: 40, ty: 40 }
const ZOOM3 = { s: 3, tx: -2000, ty: -800 }
const browser = await launch()
try {
  const light = await open(browser, false)
  const a = await measure(light.page, FIT)
  check('메모 바탕색이 정확하다 (#ffdee6)', a.memo === '#ffdee6', a.memo)
  check('텍스트 상자 안에 글자 픽셀이 있다', a.ink > 300, `${a.ink}px`)
  check('텍스트 상자 오른쪽·아래에는 글자 픽셀이 없다', a.right === 0 && a.below === 0, `오른쪽 ${a.right}, 아래 ${a.below}`)
  const z = await measure(light.page, ZOOM3, { shot: SHOT_DIR ? `${SHOT_DIR}/objects-zoom3.png` : undefined })
  check('3배 확대: 글자 픽셀이 9배쯤 늘어난다', z.ink > a.ink * 6, `${a.ink} → ${z.ink}`)
  check('3배 확대: 선명하다 (글자 픽셀 중 글자색 그대로인 비율)', z.solidRatio > 0.6, `${z.solidRatio.toFixed(3)} (맞춤 ${a.solidRatio.toFixed(3)})`)

  // 미리 보기 / 편집 중 숨기기
  await light.page.evaluate(() => window.__t.override('a1', null))
  const hidden = await measure(light.page, FIT)
  check('setObjectOverride(id, null): 그리지 않는다', hidden.memo !== '#ffdee6' && hidden.ink === a.ink, hidden.memo)
  await light.page.evaluate(() => window.__t.override('a1', { ...window.__t.objects[0], x: 1400 }))
  const moved = await measure(light.page, FIT)
  const movedImg = await capture(light.page)
  check('setObjectOverride(id, 물건): 옮긴 자리에 그린다', movedImg.hex(40 + 1550 * 0.6, 40 + 450 * 0.6) === '#ffdee6' && moved.memo !== '#ffdee6')
  await light.page.evaluate(() => window.__t.override('a1', undefined))
  const back = await measure(light.page, FIT)
  check('setObjectOverride(id, undefined): 원래대로', back.memo === '#ffdee6')
  const stats = await light.page.evaluate(() => window.__t.stats())
  check('stats: objectDraws·objectLayouts', stats.objectDraws > 0 && stats.objectLayouts === 2, `${stats.objectDraws}, ${stats.objectLayouts}`)

  const dark = await open(browser, true)
  const d = await measure(dark.page, FIT)
  const dz = await measure(dark.page, ZOOM3)
  check('강제 다크 모드: 메모 색 그대로', d.memo === a.memo, d.memo)
  check('강제 다크 모드: 글자 픽셀 수 그대로', d.ink === a.ink && dz.ink === z.ink, `${d.ink}, ${dz.ink}`)
  const errors = [...light.errors, ...dark.errors]
  check('콘솔 오류 없음', errors.length === 0, errors.join(' | '))
  console.log(JSON.stringify({ fit: a, zoom3: z, dark: d }))
} finally {
  await browser.close()
}
report('물건 그리기')
