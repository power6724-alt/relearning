// render/renderMath.js: 나눠 그리기 몫, 여백, 캐시 모양, 붙일 자리, 페이지 detail 계획.
import test from 'node:test'
import assert from 'node:assert/strict'
import { BOARD_W, BOARD_H, GRID, RENDER, PDF } from '../../src/board/config.js'
import { layoutPage } from '../../src/board/view/layout.js'
import { fitRect, fitPadding, snapView } from '../../src/board/view/viewport.js'
import {
  createSliceController,
  detailMargin,
  detailMarginPx,
  visibleBoard,
  rectCovers,
  inkBaseGeometry,
  inkDetailGeometry,
  inkDetailUsable,
  surfaceDest,
  placeBlit,
  boundsToRect,
  rectsIntersect,
  basePageScale,
  pageDetailPlan,
  pageDetailCovers,
  sameScale,
} from '../../src/board/render/renderMath.js'

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps

test('나눠 그리기 몫: 느리면 절반, 세 번 연속 빠르면 1.25배, 300~6000', () => {
  const c = createSliceController()
  assert.equal(c.points, 1500)
  assert.equal(c.frame(25), 750)
  assert.equal(c.frame(21), 375)
  assert.equal(c.frame(40), 300) // 바닥
  assert.equal(c.frame(40), 300)
  assert.equal(c.frame(16), 300)
  assert.equal(c.frame(16.9), 300)
  assert.equal(c.frame(17), 375) // 세 번째 빠른 프레임
  assert.equal(c.frame(16), 375)
  assert.equal(c.frame(18), 375) // 17 초과 20 이하: 그대로, 연속 횟수는 0으로
  assert.equal(c.frame(16), 375)
  assert.equal(c.frame(16), 375)
  assert.equal(c.frame(16), 469)
  for (let i = 0; i < 60; i += 1) c.frame(10)
  assert.equal(c.points, 6000) // 천장
  assert.equal(c.frame(NaN), 6000)
  c.reset()
  assert.equal(c.points, 1500)
})

test('여백: 작은 화면은 0.25, 큰 화면은 600만 픽셀에 맞춰 줄고, 600만을 넘는 화면은 0', () => {
  assert.equal(detailMargin(2000 * 1200), 0.25)
  assert.ok(near(detailMargin(2560 * 1600), (Math.sqrt(6e6 / 4096000) - 1) / 2))
  assert.equal(detailMargin(4096 * 2304), 0)
  assert.equal(detailMargin(0), 0)
  for (const [w, h] of [[2000, 1200], [2560, 1600], [1920, 1200], [4096, 1000], [3000, 2000]]) {
    const { mx, my } = detailMarginPx(w, h)
    assert.ok(Number.isInteger(mx) && Number.isInteger(my) && mx >= 0 && my >= 0)
    assert.ok(w + 2 * mx <= RENDER.maxSidePx && h + 2 * my <= RENDER.maxSidePx, `${w}×${h}: 한 변`)
    assert.ok((w + 2 * mx) * (h + 2 * my) <= Math.max(RENDER.detailMaxPixels, w * h), `${w}×${h}: 픽셀 수`)
  }
  assert.deepEqual(detailMarginPx(4096, 1000), { mx: 0, my: 105 }) // 가로는 4096에 막힌다
})

test('inkBase는 늘 1920 × 1080, 1 px / bu', () => {
  assert.deepEqual(inkBaseGeometry(), { width: BOARD_W, height: BOARD_H, k: 1 / GRID, ox: 0, oy: 0 })
})

test('inkDetail 모양: 정수 자리, 판 안, 한 변 4096 이하, 600만 픽셀 이하 (맞춤 ~ 15배)', () => {
  for (const [W, H, dpr] of [[2560, 1600, 2], [2001, 1200, 1.5], [1920, 1200, 1.5]]) {
    const stage = { w: W / dpr, h: H / dpr }
    const fit = fitRect(stage, { x: 0, y: 0, w: BOARD_W, h: BOARD_H }, fitPadding('right'))
    for (const zoom of [1, 3, 15 / fit.s]) {
      const s = fit.s * zoom
      const view = snapView({ s, tx: stage.w / 2 - 700.3 * s, ty: stage.h / 2 - 500.7 * s }, dpr)
      const g = inkDetailGeometry(view, dpr, W, H)
      assert.ok(Number.isInteger(g.width) && Number.isInteger(g.height))
      assert.ok(g.width <= RENDER.maxSidePx && g.height <= RENDER.maxSidePx)
      assert.ok(g.width * g.height <= Math.max(RENDER.detailMaxPixels, W * H), `${W}×${H} ×${zoom}: ${g.width}×${g.height}`)
      assert.ok(near(g.k, (s * dpr) / GRID))
      const dest = surfaceDest(g, view, dpr)
      assert.ok(near(dest.f, 1) && near(dest.x, Math.round(dest.x), 1e-6) && near(dest.y, Math.round(dest.y), 1e-6))
      // 판 밖으로 나가지 않는다 (올림·내림 1픽셀 안에서)
      assert.ok(dest.x >= view.tx * dpr - 1 && dest.x + dest.w <= view.tx * dpr + BOARD_W * s * dpr + 1)
      assert.ok(rectCovers(dest, visibleBoard(view, dpr, W, H)))
      assert.ok(inkDetailUsable(g, view, dpr, W, H, { aligned: true }))
    }
  }
  // 판이 화면 밖이면 null
  assert.equal(inkDetailGeometry({ s: 1, tx: 5000, ty: 0 }, 1, 1000, 800), null)
  assert.equal(visibleBoard({ s: 1, tx: 5000, ty: 0 }, 1, 1000, 800), null)
})

test('inkDetail을 그대로 쓸 수 있는가: 여백 안의 이동은 되고, 벗어나거나 배율이 바뀌면 안 된다', () => {
  const [W, H, dpr] = [2000, 1200, 2]
  const view = { s: 3, tx: -1500, ty: -900 }
  const g = inkDetailGeometry(view, dpr, W, H)
  const { mx } = detailMarginPx(W, H)
  assert.equal(mx, 500)
  const moved = (dx) => ({ s: 3, tx: view.tx + dx / dpr, ty: view.ty })
  assert.ok(inkDetailUsable(g, moved(499), dpr, W, H))
  assert.ok(inkDetailUsable(g, moved(-500), dpr, W, H))
  assert.ok(!inkDetailUsable(g, moved(501), dpr, W, H))
  assert.ok(!inkDetailUsable(g, { ...view, s: 3.01 }, dpr, W, H))
  assert.ok(inkDetailUsable(g, moved(10.4), dpr, W, H)) // 덮기는 하지만 …
  assert.ok(!inkDetailUsable(g, moved(10.4), dpr, W, H, { aligned: true })) // … 정수 자리가 아니다
  assert.ok(!inkDetailUsable(null, view, dpr, W, H))
})

test('붙일 자리: 배율이 정확히 1이고 정수 자리일 때만 exact', () => {
  assert.deepEqual(placeBlit({ x: 84.99999999999999, y: 10, w: 800, h: 600.0000001 }, 800, 600), {
    x: 85, y: 10, w: 800, h: 600, exact: true,
  })
  assert.equal(placeBlit({ x: 85.3, y: 10, w: 800, h: 600 }, 800, 600).exact, false)
  assert.equal(placeBlit({ x: 85, y: 10, w: 800.01, h: 600 }, 800, 600).exact, false)
  assert.ok(sameScale(2, 2 + 1e-7) && !sameScale(2, 2.001))
})

test('부분 다시 그리기 사각형: 정수로 넓히고 캐시 안으로 자른다', () => {
  const geom = { width: 100, height: 80, k: 0.5, ox: 10, oy: -5 }
  assert.deepEqual(boundsToRect([10.5, 20, 30, 41], geom), { x0: 15, y0: 5, x1: 25, y1: 16 })
  assert.deepEqual(boundsToRect([10.5, 20, 30, 41], geom, 2), { x0: 13, y0: 3, x1: 27, y1: 18 })
  assert.deepEqual(boundsToRect([-100, -100, 400, 400], geom, 2), { x0: 0, y0: 0, x1: 100, y1: 80 })
  assert.equal(boundsToRect([400, 0, 500, 10], geom, 2), null)
  assert.ok(rectsIntersect({ x0: 0, y0: 0, x1: 10, y1: 10 }, { x0: 9, y0: 9, x1: 20, y1: 20 }))
  assert.ok(!rectsIntersect({ x0: 0, y0: 0, x1: 10, y1: 10 }, { x0: 10, y0: 0, x1: 20, y1: 10 }))
})

test('페이지 base 배율: 카드만 화면에 맞춘 배율 × dpr, 긴 변 4096 이하', () => {
  const layout = layoutPage(16 / 9)
  assert.ok(near(basePageScale(layout, { w: 1620, h: 790, dpr: 1.5 }, 'right'), (734 / 666.75) * 1.5)) // 위 56은 도구 바로가기 막대 자리
  assert.ok(near(basePageScale(layout, { w: 4000, h: 3000, dpr: 3 }, 'right'), RENDER.maxSidePx / 1036))
})

test('페이지 detail 계획: 정수 영역, 페이지 안, 보이는 부분을 덮고, 배율 상한을 지킨다', () => {
  const layout = layoutPage(16 / 9)
  const { image } = layout
  const [W, H, dpr] = [2560, 1600, 2]
  const stage = { w: W / dpr, h: H / dpr }
  for (const s of [1.2, 3, 15]) {
    const view = snapView({ s, tx: stage.w / 2 - 960 * s, ty: stage.h / 2 - 540 * s }, dpr, image)
    const plan = pageDetailPlan(view, dpr, W, H, image)
    const S = s * dpr
    assert.ok(near(plan.scale, Math.min(S, PDF.maxDetailPagePx / image.w)))
    assert.ok(near(plan.widthPx, image.w * plan.scale))
    const { region, visible } = plan
    assert.ok([region.x, region.y, region.w, region.h].every(Number.isInteger))
    assert.ok(region.x >= 0 && region.y >= 0 && region.w >= 1 && region.h >= 1)
    assert.ok(region.x + region.w <= Math.ceil(plan.widthPx - 1e-6))
    assert.ok(region.y + region.h <= Math.ceil(image.h * plan.scale - 1e-6))
    assert.ok(region.w <= RENDER.maxSidePx && region.h <= RENDER.maxSidePx)
    assert.ok(region.w * region.h <= Math.max(RENDER.detailMaxPixels, W * H), `s ${s}: ${region.w}×${region.h}`)
    assert.ok(region.x <= visible.x0 && region.y <= visible.y0)
    assert.ok(region.x + region.w >= visible.x1 && region.y + region.h >= visible.y1)
    const detail = { widthPx: plan.widthPx, region }
    assert.ok(pageDetailCovers(detail, plan))
    assert.ok(!pageDetailCovers({ widthPx: plan.widthPx * 1.01, region }, plan))
    assert.ok(!pageDetailCovers({ widthPx: plan.widthPx, region: { ...region, w: 5 } }, plan))
    assert.ok(!pageDetailCovers(null, plan))
  }
  // 15배: 배율은 6144 / 1036에서 멈춘다
  assert.ok(pageDetailPlan({ s: 15, tx: -9000, ty: -5000 }, dpr, W, H, image).scale < 15 * dpr)
  // 페이지가 화면에 안 보이면 영역이 없다
  const away = pageDetailPlan({ s: 15, tx: 0, ty: 0 }, dpr, W, H, image)
  assert.equal(away.region, null)
  assert.ok(!pageDetailCovers({ widthPx: away.widthPx, region: { x: 0, y: 0, w: 10, h: 10 } }, away))
})
