// 보기(확대·이동) 계산 시험 (docs/board-design.md 3장 "확대 규칙", 6장의 손가락 계산).
// 다른 방식(화면 = (판 + t) × 배율)으로 따로 짠 기준 계산과도 맞춰 본다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  minScale,
  clampScale,
  clampView,
  zoomAround,
  zoomStep,
  fitRect,
  fitPadding,
  recenter,
  toBoard,
  toCss,
  visibleRect,
  centroidAndSpread,
  applyPanZoom,
  snapView,
  scalePercent,
  followRect,
} from '../../src/board/view/viewport.js'
import { BOARD_RECT, layoutPage, contentBounds } from '../../src/board/view/layout.js'
import { ZOOM, FIT_PADDING } from '../../src/board/config.js'

let checks = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  checks++
}
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
const close = (a, b, eps = 1e-9, msg = '') => {
  assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b} (차이 ${Math.abs(a - b)})`)
  checks++
}
const throws = (fn, expected, msg) => {
  assert.throws(fn, expected, msg)
  checks++
}
after(() => console.log(`view-viewport: 확인 ${checks}건`))

/** 씨앗이 같으면 늘 같은 수열을 주는 난수 (조사 때의 시험과 같은 식) */
function rng(seed) {
  let state = seed
  return () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
}
const deepFreeze = (obj) => {
  for (const value of Object.values(obj)) if (value && typeof value === 'object') deepFreeze(value)
  return Object.freeze(obj)
}

// 조사에서 쓴 화면 크기 (PC, 큰 태블릿, 작은 태블릿 가로·세로)
const STAGES = [
  { w: 1620, h: 790 },
  { w: 1280, h: 735 },
  { w: 1000, h: 535 },
  { w: 600, h: 935 },
]
const POSITIONS = ['right', 'left', 'bottom']
const PC = STAGES[0]
const CARD_16_9 = layoutPage(16 / 9).card // (420, 207, 1080, 666.75)

// ── 기준 계산: 다른 방식 화면 = (판 + t) × scale. 결과를 이 프로젝트 방식(t × scale)으로 바꿔 견준다 ──
function refFit(stage, rect, pad, maxScale = 2) {
  const availW = stage.w - pad.left - pad.right
  const availH = stage.h - pad.top - pad.bottom
  let scale = Math.min(availW / rect.w, maxScale)
  if (rect.h * scale > availH) scale = availH / rect.h
  const tx = (availW - rect.w * scale) / 2 / scale - rect.x + pad.left / scale
  const ty = (availH - rect.h * scale) / 2 / scale - rect.y + pad.top / scale
  return { s: scale, tx: tx * scale, ty: ty * scale }
}
function refZoomAround(view, newScale, anchor) {
  const old = { scale: view.s, tx: view.tx / view.s, ty: view.ty / view.s }
  const worldX = anchor.x / old.scale - old.tx
  const worldY = anchor.y / old.scale - old.ty
  const tx = anchor.x / newScale - worldX
  const ty = anchor.y / newScale - worldY
  return { s: newScale, tx: tx * newScale, ty: ty * newScale }
}
function refFollow(stage, rect) {
  const scale = Math.min(stage.w / rect.w, stage.h / rect.h)
  const cx = rect.x + rect.w / 2
  const cy = rect.y + rect.h / 2
  return { s: scale, tx: (stage.w / 2 / scale - cx) * scale, ty: (stage.h / 2 / scale - cy) * scale }
}
const closeView = (a, b, eps = 1e-9, msg = '') => {
  close(a.s, b.s, eps, `${msg} s`)
  close(a.tx, b.tx, eps, `${msg} tx`)
  close(a.ty, b.ty, eps, `${msg} ty`)
}

// ── 배율 한계 ──────────────────────────────────────────────────────────────

test('minScale: 판이 캔버스의 절반을 채울 때까지', () => {
  eq(minScale({ w: 1620, h: 790 }), 790 / 2160)
  eq(minScale({ w: 1280, h: 735 }), 1280 / 3840)
  eq(minScale({ w: 1000, h: 535 }), 535 / 2160)
  eq(minScale({ w: 600, h: 935 }), 600 / 3840)
  // 조사 보고서의 표 (0.366, 0.333, 0.248, 0.156)
  eq(STAGES.map((stage) => Math.round(minScale(stage) * 1000) / 1000), [0.366, 0.333, 0.248, 0.156])
  // 판 두 배보다 큰 캔버스에서는 1을 넘지 않는다
  eq(minScale({ w: 5000, h: 3000 }), 1)
  eq(minScale({ w: 3840, h: 2160 }), 1)
  eq(minScale({ w: 5000, h: 1080 }), 0.5)
})

test('clampScale: 최소 ~ 15배', () => {
  eq(clampScale(1, PC), 1)
  eq(clampScale(100, PC), ZOOM.max)
  eq(clampScale(15, PC), 15)
  eq(clampScale(0.01, PC), 790 / 2160)
  eq(clampScale(0, PC), 790 / 2160)
  eq(clampScale(-3, PC), 790 / 2160)
  eq(clampScale(Infinity, PC), 15)
  // 숫자가 아닌 값이 보기에 남지 않게 최소 배율로 바꾼다
  eq(clampScale(NaN, PC), 790 / 2160)
  eq(clampScale(undefined, PC), 790 / 2160)
})

// ── 이동 한계 ──────────────────────────────────────────────────────────────

// clampView가 허용하는 tx의 범위를 실제로 재 본다
function txRange(stage, s) {
  return [clampView({ s, tx: -1e9, ty: 0 }, stage).tx, clampView({ s, tx: 1e9, ty: 0 }, stage).tx]
}
function tyRange(stage, s) {
  return [clampView({ s, tx: 0, ty: -1e9 }, stage).ty, clampView({ s, tx: 0, ty: 1e9 }, stage).ty]
}

test('clampView: 설계서의 세 가지 보기', () => {
  // W = 1000, 판 너비 500 → [0, 500]: 판이 캔버스보다 작으면 판 전체가 안에 머문다
  const [lo1, hi1] = txRange({ w: 1000, h: 1000 }, 500 / 1920)
  close(lo1, 0, 1e-9)
  close(hi1, 500, 1e-9)
  // W = 1620, 판 너비 1490 → [-32, 162]
  const [lo2, hi2] = txRange({ w: 1620, h: 2000 }, 1490 / 1920)
  close(lo2, -32, 1e-9)
  close(hi2, 162, 1e-9)
  // W = 1620, 판 너비 2274.9 → [-816.9, 162]: 판이 더 크면 판 바깥이 캔버스의 10%까지만 보인다
  const [lo3, hi3] = txRange({ w: 1620, h: 2000 }, 2274.9 / 1920)
  close(lo3, -816.9, 1e-9)
  close(hi3, 162, 1e-9)
  // 세로도 같은 규칙 (H와 판 높이로)
  const [lo4, hi4] = tyRange({ w: 2000, h: 1000 }, 500 / 1080)
  close(lo4, 0, 1e-9)
  close(hi4, 500, 1e-9)
  const [lo5, hi5] = tyRange({ w: 3000, h: 790 }, 1279.6 / 1080)
  close(lo5, 0.9 * 790 - 1279.6, 1e-9)
  close(hi5, 79, 1e-9)
})

test('clampView: 범위의 뜻', () => {
  const rand = rng(11)
  for (let i = 0; i < 3000; i++) {
    const stage = { w: 300 + Math.floor(rand() * 2500), h: 300 + Math.floor(rand() * 1500) }
    const lo = minScale(stage)
    const s = lo + rand() * rand() * (ZOOM.max - lo)
    const view = clampView({ s, tx: (rand() - 0.5) * 80000, ty: (rand() - 0.5) * 50000 }, stage)
    const bw = 1920 * s
    const bh = 1080 * s
    assert.equal(view.s, s)
    // 판이 캔버스보다 작으면 판 전체가 안에, 크면 판 바깥이 10%까지만
    if (bw <= stage.w * 0.9) assert.ok(view.tx >= 0 && view.tx + bw <= stage.w + 1e-9, `가로: 작은 판이 밖으로 나감 ${JSON.stringify({ stage, view })}`)
    else assert.ok(view.tx <= stage.w * 0.1 + 1e-9 && view.tx + bw >= stage.w * 0.9 - 1e-9, `가로: 바깥이 10%보다 많이 보임 ${JSON.stringify({ stage, view })}`)
    if (bh <= stage.h * 0.9) assert.ok(view.ty >= 0 && view.ty + bh <= stage.h + 1e-9, '세로: 작은 판이 밖으로 나감')
    else assert.ok(view.ty <= stage.h * 0.1 + 1e-9 && view.ty + bh >= stage.h * 0.9 - 1e-9, '세로: 바깥이 10%보다 많이 보임')
    // 한계 안의 보기는 그대로 통과한다 (두 번 넣어도 같다)
    assert.deepStrictEqual(clampView(view, stage), view)
  }
  checks += 3000
})

test('clampView: 한계 안의 보기는 숫자 그대로, 새 객체로', () => {
  const view = { s: 1.2, tx: -300.25, ty: -100.5 }
  const out = clampView(view, PC)
  eq(out, view)
  ok(out !== view)
})

test('clampView: 배율을 고칠 때는 캔버스 가운데의 판 위치를 지킨다', () => {
  const stage = { w: 1000, h: 800 }
  // 가운데에 판의 (960, 540)이 보이는 30배 보기 → 15배로
  const far = { s: 30, tx: 500 - 960 * 30, ty: 400 - 540 * 30 }
  const out = clampView(far, stage)
  eq(out.s, 15)
  const centre = toBoard(out, 500, 400)
  close(centre.x, 960, 1e-9)
  close(centre.y, 540, 1e-9)
  // 너무 작은 배율 → 최소 배율로. 가운데를 지킨 뒤 이동 한계가 적용된다
  const tiny = clampView({ s: 0.01, tx: 490, ty: 395 }, stage)
  eq(tiny.s, minScale(stage))
  eq(clampView(tiny, stage), tiny)
})

test('clampView: 숫자가 아닌 값이 들어와도 쓸 수 있는 보기를 돌려준다', () => {
  for (const bad of [
    { s: NaN, tx: 0, ty: 0 },
    { s: 1, tx: NaN, ty: 5 },
    { s: 1, tx: 5, ty: NaN },
    { s: 0, tx: 10, ty: 10 },
    { s: Infinity, tx: 0, ty: 0 },
    { s: 1, tx: Infinity, ty: -Infinity },
    { s: undefined, tx: undefined, ty: undefined },
  ]) {
    const out = clampView(bad, PC)
    ok(Number.isFinite(out.s) && Number.isFinite(out.tx) && Number.isFinite(out.ty), JSON.stringify(bad))
    eq(clampView(out, PC), out, `${JSON.stringify(bad)}: 결과는 한계 안`)
  }
})

// ── 확대 ───────────────────────────────────────────────────────────────────

test('zoomAround: 붙잡은 점 아래의 판 위치가 그대로다 (한계에 걸리지 않을 때)', () => {
  const rand = rng(12345)
  let tested = 0
  for (let i = 0; i < 20000 && tested < 2000; i++) {
    const stage = STAGES[i % STAGES.length]
    const lo = minScale(stage)
    const view = clampView({ s: lo + rand() * 6, tx: (rand() - 0.5) * 4000, ty: (rand() - 0.5) * 3000 }, stage)
    const anchor = { x: rand() * stage.w, y: rand() * stage.h }
    const target = lo + rand() * 10
    const before = toBoard(view, anchor.x, anchor.y)
    const out = zoomAround(view, target, anchor, stage)
    // 한계에 걸렸는지: 한계를 적용하기 전의 보기(기준 계산)와 같은가
    const free = refZoomAround(view, target, anchor)
    const clamped = Math.abs(out.tx - free.tx) > 1e-9 || Math.abs(out.ty - free.ty) > 1e-9 || out.s !== target
    if (clamped) continue
    tested++
    const after = toBoard(out, anchor.x, anchor.y)
    assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < 1e-9, `붙잡은 점이 움직임: ${Math.hypot(before.x - after.x, before.y - after.y)}`)
    assert.deepStrictEqual(clampView(out, stage), out)
  }
  eq(tested, 2000, '한계에 걸리지 않은 경우 2000건을 확인')
})

test('zoomAround: 배율과 이동을 한계 안으로 넣는다', () => {
  const view = { s: 1.2, tx: -300, ty: -100 }
  const centre = { x: PC.w / 2, y: PC.h / 2 }
  eq(zoomAround(view, 100, centre, PC).s, 15)
  eq(zoomAround(view, 0.001, centre, PC).s, 790 / 2160)
  // 15배에서 붙잡은 점은 그대로 (이동 한계에 걸리지 않는 자리)
  const big = zoomAround(view, 100, centre, PC)
  const p0 = toBoard(view, centre.x, centre.y)
  const p1 = toBoard(big, centre.x, centre.y)
  close(p0.x, p1.x, 1e-9)
  close(p0.y, p1.y, 1e-9)
  // 가장 작게 줄이면 판 전체가 캔버스 안에 들어온다
  const small = zoomAround(view, 0, { x: 0, y: 0 }, PC)
  ok(small.tx >= 0 && small.tx + 1920 * small.s <= PC.w && small.ty >= 0 && small.ty + 1080 * small.s <= PC.h + 1e-9)
  // 기준 계산(다른 방식)과 같다
  closeView(zoomAround(view, 1.2 * 1.15, centre, PC), refZoomAround(view, 1.2 * 1.15, centre))
})

test('zoomStep: 버튼은 × 1.15, × 0.85, 캔버스 가운데 기준', () => {
  const view = { s: 1, tx: -150, ty: -145 } // 가운데(810, 395)에 판의 (960, 540)
  const zin = zoomStep(view, +1, PC)
  eq(zin.s, 1.15)
  const zout = zoomStep(view, -1, PC)
  eq(zout.s, 0.85)
  for (const out of [zin, zout]) {
    const centre = toBoard(out, 810, 395)
    close(centre.x, 960, 1e-9)
    close(centre.y, 540, 1e-9)
  }
  // 확대 한 번 뒤 축소 한 번은 처음으로 돌아오지 않는다: × 0.9775
  const back = zoomStep(zin, -1, PC)
  close(back.s, 0.9775, 1e-12)
  close(back.s / view.s, ZOOM.stepIn * ZOOM.stepOut, 1e-12)
  const centre = toBoard(back, 810, 395)
  close(centre.x, 960, 1e-9)
  close(centre.y, 540, 1e-9)
  // 한계에서 멈춘다
  eq(zoomStep({ s: 14.9, tx: -14000, ty: -8000 }, +1, PC).s, 15)
  eq(zoomStep({ s: 15, tx: -14000, ty: -8000 }, +1, PC).s, 15)
  eq(zoomStep({ s: 0.37, tx: 400, ty: 195 }, -1, PC).s, 790 / 2160)
  // 1에서 확대 6번: 1.15, 1.3225, 1.5209, 1.7490, 2.0114, 2.3131
  let s = 1
  for (let i = 1; i <= 6; i++) {
    s = zoomStep({ s, tx: 0, ty: 0 }, +1, { w: 4000, h: 3000 }).s
    close(s, 1.15 ** i, 1e-12, `확대 ${i}번`)
  }
  close(s, 2.3131, 1e-4)
  // 방향이 0이면 배율을 바꾸지 않는다
  eq(zoomStep(view, 0, PC), view)
})

// 맞춤 계산(fitRect) 시험은 위 여백이 없는 이 여백으로 한다 (숫자를 손으로 셈하기 쉽게). 실제 여백(FIT_PADDING)은 위 56을 더 비운다
const PAD = {
  right: { left: 25, top: 0, right: 105, bottom: 0 },
  left: { left: 105, top: 0, right: 25, bottom: 0 },
  bottom: { left: 25, top: 0, right: 25, bottom: 80 },
}

// ── 화면에 맞춤 ────────────────────────────────────────────────────────────

test('fitPadding: 툴바 자리만큼 비운다', () => {
  eq(fitPadding('right'), { left: 25, top: 56, right: 105, bottom: 0 })
  eq(fitPadding('left'), { left: 105, top: 56, right: 25, bottom: 0 })
  eq(fitPadding('bottom'), { left: 25, top: 56, right: 25, bottom: 80 })
  for (const pos of POSITIONS) eq(fitPadding(pos), FIT_PADDING[pos])
  // 모르는 값은 오른쪽 툴바로 본다 (객체에 원래 있는 이름에 속지 않는다)
  for (const unknown of [undefined, null, 'top', '', 'constructor', 'toString', 3]) eq(fitPadding(unknown), FIT_PADDING.right)
})

test('fitRect: 16:9 카드, 1620 × 790, 툴바 오른쪽 → 배율 790 / 666.75', () => {
  eq(CARD_16_9, { x: 420, y: 207, w: 1080, h: 666.75 })
  const view = fitRect(PC, CARD_16_9, PAD.right)
  eq(view.s, 790 / 666.75)
  eq(scalePercent(view), 118)
  // 카드는 툴바를 뺀 영역(가로 25 ~ 1515)의 가운데, 세로는 꽉 찬다
  const lt = toCss(view, 420, 207)
  const rb = toCss(view, 1500, 873.75)
  close(lt.y, 0, 1e-9)
  close(rb.y, 790, 1e-9)
  close(lt.x - 25, 1515 - rb.x, 1e-9, '좌우 여백이 같다')
  close(lt.x, 25 + (1490 - 1080 * (790 / 666.75)) / 2, 1e-9)
  ok(rb.x <= 1620 - 105 + 1e-9, '툴바 밑으로 들어가지 않는다')
  // 이동 한계를 그대로 통과한다
  eq(clampView(view, PC), view)
  // 선이 없는 페이지의 내용 사각형으로 맞춰도 같다 (엔진이 쓰는 길)
  eq(fitRect(PC, contentBounds(layoutPage(16 / 9), []), PAD.right), view)
  // 기준 계산과 같다
  closeView(view, refFit(PC, CARD_16_9, PAD.right))
})

test('fitRect: 판 전체, 1280 × 735', () => {
  const stage = { w: 1280, h: 735 }
  const view = fitRect(stage, BOARD_RECT, PAD.right)
  eq(view.s, 1150 / 1920) // 가로가 먼저 찬다: (1280 - 130) / 1920 = 0.599
  close(view.tx, 25, 1e-9)
  close(view.ty, (735 - 1080 * (1150 / 1920)) / 2, 1e-9)
  eq(clampView(view, stage), view)
  // 툴바가 아래쪽이면 세로가 먼저 찬다: (735 - 80) / 1080
  const bottom = fitRect(stage, BOARD_RECT, PAD.bottom)
  eq(bottom.s, 655 / 1080)
  close(bottom.ty, 0, 1e-9)
  close(bottom.tx, 25 + (1230 - 1920 * (655 / 1080)) / 2, 1e-9)
  eq(clampView(bottom, stage), bottom)
})

test('fitRect: 조사 보고서의 맞춤 배율 표 (16:9, 툴바 오른쪽)', () => {
  const scales = STAGES.map((stage) => Math.round(fitRect(stage, CARD_16_9, PAD.right).s * 1000) / 1000)
  eq(scales, [1.185, 1.065, 0.802, 0.435])
  const whiteboard = STAGES.map((stage) => Math.round(fitRect(stage, BOARD_RECT, PAD.right).s * 1000) / 1000)
  eq(whiteboard, [0.731, 0.599, 0.453, 0.245])
})

test('fitRect: 카드와 판 전체를 맞춘 보기는 이동 한계를 그대로 통과한다', () => {
  const rects = [
    ['16:9 카드', CARD_16_9],
    ['4:3 카드', layoutPage(4 / 3).card],
    ['A4 세로 카드', layoutPage(1 / Math.SQRT2).card],
    ['A4 가로 카드', layoutPage(Math.SQRT2).card],
    ['판 전체', BOARD_RECT],
  ]
  for (const stage of STAGES) {
    for (const pos of POSITIONS) {
      const pad = PAD[pos]
      for (const [name, rect] of rects) {
        const label = `${stage.w}×${stage.h} ${pos} ${name}`
        const view = fitRect(stage, rect, pad)
        eq(clampView(view, stage), view, `${label}: clampView가 보기를 바꿈`)
        ok(view.s >= minScale(stage) && view.s <= ZOOM.fitMax, `${label}: 배율 범위`)
        // 사각형은 여백을 뺀 영역 안에, 가운데에 놓인다
        const lt = toCss(view, rect.x, rect.y)
        const rb = toCss(view, rect.x + rect.w, rect.y + rect.h)
        ok(lt.x >= pad.left - 1e-9 && rb.x <= stage.w - pad.right + 1e-9, `${label}: 가로로 영역 안`)
        ok(lt.y >= pad.top - 1e-9 && rb.y <= stage.h - pad.bottom + 1e-9, `${label}: 세로로 영역 안`)
        close(lt.x - pad.left, stage.w - pad.right - rb.x, 1e-9, `${label}: 가로 가운데`)
        close(lt.y - pad.top, stage.h - pad.bottom - rb.y, 1e-9, `${label}: 세로 가운데`)
        // 가로나 세로 중 한쪽은 꽉 찬다 (2배에 걸리지 않으면)
        if (view.s < ZOOM.fitMax) ok(Math.abs(lt.x - pad.left) < 1e-9 || Math.abs(lt.y - pad.top) < 1e-9, `${label}: 한쪽은 꽉 참`)
        closeView(view, refFit(stage, rect, pad), 1e-9, label)
      }
    }
  }
})

test('fitRect: 작은 내용은 2배까지만 키운다', () => {
  const view = fitRect(PC, { x: 900, y: 500, w: 100, h: 50 }, PAD.right)
  eq(view.s, 2)
  const centre = toCss(view, 950, 525)
  close(centre.x, 25 + 1490 / 2, 1e-9)
  close(centre.y, 395, 1e-9)
  // 최대 배율을 따로 줄 수 있다. 그래도 15배는 넘지 않는다
  eq(fitRect(PC, { x: 900, y: 500, w: 100, h: 50 }, PAD.right, 5).s, 5)
  eq(fitRect(PC, { x: 900, y: 500, w: 10, h: 5 }, PAD.right, 1000).s, 15)
  // 점 하나(크기 0)도 가운데에 놓는다
  const dot = fitRect(PC, { x: 100, y: 200, w: 0, h: 0 }, PAD.right)
  eq(dot.s, 2)
  close(toCss(dot, 100, 200).x, 25 + 1490 / 2, 1e-9)
  close(toCss(dot, 100, 200).y, 395, 1e-9)
})

test('fitRect: 최소 배율보다 작아지지 않는다', () => {
  // 좁은 캔버스에서 판 전체: (300 - 130) / 1920 = 0.0885 < 최소 300 / 3840 = 0.078? 아니다. 더 좁혀 본다
  const stage = { w: 200, h: 900 }
  const view = fitRect(stage, BOARD_RECT, PAD.right)
  eq(view.s, minScale(stage)) // (200 - 130) / 1920 = 0.036 < 200 / 3840 = 0.052
  ok(Number.isFinite(view.tx) && Number.isFinite(view.ty))
})

test('fitRect: 여백을 빼고 남는 영역이 없으면 여백 없이 맞춘다', () => {
  const narrow = { w: 120, h: 400 } // 가로 120 - 130 < 0
  eq(fitRect(narrow, BOARD_RECT, PAD.right), fitRect(narrow, BOARD_RECT, { left: 0, top: 0, right: 0, bottom: 0 }))
  const flat = { w: 900, h: 80 } // 세로 80 - 80 = 0
  eq(fitRect(flat, BOARD_RECT, PAD.bottom), fitRect(flat, BOARD_RECT, { left: 0, top: 0, right: 0, bottom: 0 }))
  // 여백이 없거나 칸이 빠져 있어도 된다
  eq(fitRect(PC, BOARD_RECT, undefined), fitRect(PC, BOARD_RECT, { left: 0, top: 0, right: 0, bottom: 0 }))
  eq(fitRect(PC, BOARD_RECT, { right: 105 }), fitRect(PC, BOARD_RECT, { left: 0, top: 0, right: 105, bottom: 0 }))
})

test('fitRect: 캔버스 크기를 모르면 RangeError', () => {
  const pad = PAD.right
  throws(() => fitRect({ w: 0, h: 0 }, BOARD_RECT, pad), RangeError)
  for (const stage of [{ w: 0, h: 500 }, { w: 500, h: 0 }, { w: -1, h: 500 }, { w: NaN, h: 500 }, { w: Infinity, h: 500 }, {}, null, undefined]) {
    throws(() => fitRect(stage, BOARD_RECT, pad), RangeError, JSON.stringify(stage))
  }
  // 사각형이 이상해도 RangeError (NaN인 보기를 돌려주지 않는다)
  for (const rect of [{ x: NaN, y: 0, w: 10, h: 10 }, { x: 0, y: 0, w: -1, h: 10 }, { x: 0, y: 0, w: 10, h: Infinity }, {}, null]) {
    throws(() => fitRect(PC, rect, pad), RangeError, JSON.stringify(rect))
  }
})

test('fitRect: clampView를 거치지 않는다 (카드 옆 필기까지 맞추면 한계 밖일 수 있다)', () => {
  // 세로로 세운 작은 태블릿, 툴바 오른쪽, 카드 오른쪽 판 끝까지 필기가 있는 경우
  const stage = { w: 600, h: 935 }
  const rect = contentBounds(layoutPage(16 / 9), [{ bounds: [1900 * 32, 400 * 32, 1920 * 32, 420 * 32] }])
  eq(rect, { x: 420, y: 207, w: 1500, h: 666.75 })
  const view = fitRect(stage, rect, PAD.right)
  eq(view.s, 470 / 1500)
  close(view.tx, 25 - 420 * (470 / 1500), 1e-9) // -106.6: 내용이 툴바 왼쪽 영역에 딱 맞는다
  // 이동 한계는 판의 오른쪽 끝이 캔버스의 90%(540px)까지 오기를 요구하므로 45px 다르다
  close(clampView(view, stage).tx - view.tx, 45, 1e-9)

  // PC 화면에서도 생긴다: A4 세로 페이지의 오른쪽 판 끝에 필기가 있으면, 내용을 가운데에 놓느라
  // 화면보다 작은 판의 왼쪽이 146px 화면 밖으로 나간다 (이동 한계는 작은 판이 화면 안에 다 있기를 요구한다)
  const a4 = contentBounds(layoutPage(1 / Math.SQRT2), [{ bounds: [1900 * 32, 500 * 32, 1920 * 32, 520 * 32] }])
  eq([a4.x, a4.y, a4.w, a4.h], [586, 0, 1334, 1080])
  const fitted = fitRect(PC, a4, PAD.right)
  eq(fitted.s, 790 / 1080)
  close(fitted.tx, 25 + (1490 - 1334 * (790 / 1080)) / 2 - 586 * (790 / 1080), 1e-9) // -146.5
  ok(fitted.tx < -146 && fitted.tx > -147)
  const clamped = clampView(fitted, PC)
  eq(clamped.tx, 0)
  // 한계 안으로 넣어도 내용은 화면 안에 다 보이고, 이 경우에는 툴바 여백도 침범하지 않는다
  const right = toCss(clamped, a4.x + a4.w, 0).x
  ok(toCss(clamped, a4.x, 0).x >= 25 && right <= PC.w - 105, `내용의 오른쪽 끝 ${right}`)
})

test('fitRect 뒤에 clampView를 거쳐도 내용은 화면 안에 다 보인다 (툴바 여백 침범은 좁은 화면에서 최대 45px)', () => {
  const rand = rng(99)
  let worstIntrusion = 0
  let outside = 0
  let total = 0
  for (const aspect of [16 / 9, 1 / Math.SQRT2]) {
    const layout = layoutPage(aspect)
    for (const stage of STAGES) {
      for (const pos of POSITIONS) {
        const pad = PAD[pos]
        for (let i = 0; i < 400; i++) {
          // 판 가장자리에 붙은 선 하나 (한계를 가장 많이 벗어나는 경우)
          const side = Math.floor(rand() * 4)
          const x0 = side === 0 ? 0 : side === 1 ? 1900 : rand() * 1900
          const y0 = side === 2 ? 0 : side === 3 ? 1060 : rand() * 1060
          const rect = contentBounds(layout, [{ bounds: [x0 * 32, y0 * 32, (x0 + 20) * 32, (y0 + 20) * 32] }])
          const fitted = fitRect(stage, rect, pad)
          const view = clampView(fitted, stage)
          if (view.tx !== fitted.tx || view.ty !== fitted.ty) outside++
          total++
          const lt = toCss(view, rect.x, rect.y)
          const rb = toCss(view, rect.x + rect.w, rect.y + rect.h)
          assert.ok(lt.x >= -1e-9 && lt.y >= -1e-9 && rb.x <= stage.w + 1e-9 && rb.y <= stage.h + 1e-9, '내용이 화면 밖으로 나감')
          worstIntrusion = Math.max(worstIntrusion, pad.left - lt.x, rb.x - (stage.w - pad.right), rb.y - (stage.h - pad.bottom))
        }
      }
    }
  }
  checks += total
  ok(outside > 0, '카드 옆 필기까지 맞춘 보기 가운데에는 이동 한계 밖인 것이 있다')
  ok(worstIntrusion <= 45 + 1e-9, `툴바 여백 침범 최대 ${worstIntrusion}px`)
  console.log(`view-viewport: 판 가장자리에 필기가 있을 때 맞춘 보기 ${total}건 중 ${outside}건이 이동 한계 밖 (clampView 뒤 여백 침범 최대 ${worstIntrusion.toFixed(1)}px)`)
})

// ── 화면 크기가 바뀔 때 ────────────────────────────────────────────────────

test('recenter: 보던 가운데가 그대로 가운데에 온다', () => {
  const oldStage = { w: 1620, h: 790 }
  const newStage = { w: 1300, h: 900 }
  const view = { s: 2.5, tx: -1500, ty: -900 }
  const before = toBoard(view, oldStage.w / 2, oldStage.h / 2)
  const out = recenter(view, oldStage, newStage)
  eq(out, { s: 2.5, tx: -1500 + (1300 - 1620) / 2, ty: -900 + (900 - 790) / 2 })
  const after = toBoard(out, newStage.w / 2, newStage.h / 2)
  close(before.x, after.x, 1e-9)
  close(before.y, after.y, 1e-9)
  // 크기가 그대로면 보기도 그대로
  eq(recenter(view, oldStage, oldStage), view)
})

test('recenter: 옮긴 뒤 한계 안으로 넣는다', () => {
  // 작은 판이 캔버스 왼쪽에 붙어 있다가 캔버스가 좁아지면 밖으로 밀려나지 않게
  const view = { s: 0.4, tx: 0, ty: 100 } // 판 768 × 432
  const out = recenter(view, { w: 1620, h: 790 }, { w: 1000, h: 790 })
  eq(out.tx, 0) // -310으로 옮겨졌다가 한계 [0, 232]로
  eq(clampView(out, { w: 1000, h: 790 }), out)
  // 캔버스가 커져 최소 배율이 올라가면 배율도 따라 올라간다
  const tiny = { w: 600, h: 400 }
  const large = { w: 1620, h: 790 }
  const small = clampView({ s: minScale(tiny), tx: 150, ty: 110 }, tiny)
  const grown = recenter(small, tiny, large)
  eq(grown.s, minScale(large))
  eq(clampView(grown, large), grown)
})

// ── 좌표 바꾸기 ────────────────────────────────────────────────────────────

test('toBoard / toCss: 서로 반대', () => {
  const view = { s: 1.5, tx: -200, ty: 50 }
  eq(toCss(view, 100, 200), { x: -50, y: 350 }) // 화면 = 판 × s + t
  eq(toBoard(view, -50, 350), { x: 100, y: 200 })
  eq(toBoard({ s: 2, tx: 10, ty: 20 }, 10, 20), { x: 0, y: 0 }) // -0이 아니라 0
  const rand = rng(99)
  for (let i = 0; i < 1000; i++) {
    const v = { s: 0.15 + rand() * 14.85, tx: (rand() - 0.5) * 30000, ty: (rand() - 0.5) * 20000 }
    const x = rand() * 1920
    const y = rand() * 1080
    const css = toCss(v, x, y)
    const back = toBoard(v, css.x, css.y)
    assert.ok(Math.abs(back.x - x) < 1e-9 && Math.abs(back.y - y) < 1e-9, `왕복 오차 ${back.x - x}, ${back.y - y}`)
  }
  checks += 1000
})

test('visibleRect: 지금 보이는 판의 사각형', () => {
  eq(visibleRect({ s: 2, tx: -100, ty: -50 }, { w: 800, h: 600 }), { x: 50, y: 25, w: 400, h: 300 })
  eq(visibleRect({ s: 1, tx: 0, ty: 0 }, { w: 800, h: 600 }), { x: 0, y: 0, w: 800, h: 600 }) // -0이 아니라 0
  // 모서리가 맞는다
  const view = { s: 0.73, tx: 41.5, ty: -12.25 }
  const rect = visibleRect(view, PC)
  const lt = toCss(view, rect.x, rect.y)
  const rb = toCss(view, rect.x + rect.w, rect.y + rect.h)
  close(lt.x, 0, 1e-9)
  close(lt.y, 0, 1e-9)
  close(rb.x, PC.w, 1e-9)
  close(rb.y, PC.h, 1e-9)
})

// ── 손가락 계산 (조사 때의 math.test.mjs를 옮긴 것) ───────────────────────

const LIMITS = { minScale: 0.1, maxScale: 100 }

test('centroidAndSpread: 중심과 중심까지의 평균 거리', () => {
  eq(centroidAndSpread([{ x: 10, y: 20 }]), { cx: 10, cy: 20, d: 0 })
  eq(centroidAndSpread([{ x: 0, y: 0 }, { x: 6, y: 8 }]), { cx: 3, cy: 4, d: 5 })
  const three = centroidAndSpread([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 0, y: 30 }])
  eq([three.cx, three.cy], [10, 10])
  close(three.d, (Math.hypot(10, 10) + 2 * Math.hypot(20, 10)) / 3, 1e-12)
  // 손가락 정보에 다른 칸이 있어도 된다
  eq(centroidAndSpread([{ x: 1, y: 1, ignored: false }, { x: 3, y: 1, id: 7 }]), { cx: 2, cy: 1, d: 1 })
})

test('applyPanZoom: 두 손가락 — 중심 아래의 판 위치를 지키고, 배율은 벌어진 정도의 비', () => {
  const rand = rng(12345)
  let tested = 0
  for (let i = 0; i < 2000; i++) {
    const v = { s: 0.5 + rand() * 3, tx: rand() * 400 - 200, ty: rand() * 400 - 200 }
    const a0 = { x: rand() * 800, y: rand() * 600 }
    const b0 = { x: rand() * 800, y: rand() * 600 }
    const a1 = { x: rand() * 800, y: rand() * 600 }
    const b1 = { x: rand() * 800, y: rand() * 600 }
    const base = centroidAndSpread([a0, b0])
    const cur = centroidAndSpread([a1, b1])
    if (base.d < 5 || cur.d < 5) continue
    const n = applyPanZoom(v, base, cur, LIMITS)
    const q = toBoard(v, base.cx, base.cy)
    const q2 = toBoard(n, cur.cx, cur.cy)
    assert.ok(Math.abs(q.x - q2.x) < 1e-6 && Math.abs(q.y - q2.y) < 1e-6, '중심 아래의 판 위치가 달라짐')
    if (n.s > LIMITS.minScale && n.s < LIMITS.maxScale) assert.ok(Math.abs(n.s / v.s - cur.d / base.d) < 1e-9, '배율이 벌어진 정도의 비와 다름')
    tested++
  }
  ok(tested > 1900, `두 손가락 걸음 ${tested}건 확인`)
  checks += tested
})

test('applyPanZoom: 두 손가락을 나란히 옮기면 이동만', () => {
  const v = { s: 2, tx: 10, ty: 20 }
  const a0 = { x: 100, y: 100 }
  const b0 = { x: 300, y: 200 }
  const dx = 37
  const dy = -15
  const base = centroidAndSpread([a0, b0])
  const cur = centroidAndSpread([{ x: a0.x + dx, y: a0.y + dy }, { x: b0.x + dx, y: b0.y + dy }])
  const n = applyPanZoom(v, base, cur, LIMITS)
  close(n.s, 2, 1e-9)
  close(n.tx, 10 + dx, 1e-9)
  close(n.ty, 20 + dy, 1e-9)
})

test('applyPanZoom: 가운데를 두고 벌리면 두 손가락 아래의 판 위치가 모두 그대로', () => {
  const v = { s: 1, tx: 0, ty: 0 }
  const a0 = { x: 400, y: 300 }
  const b0 = { x: 600, y: 300 }
  const a1 = { x: 300, y: 300 }
  const b1 = { x: 700, y: 300 }
  const n = applyPanZoom(v, centroidAndSpread([a0, b0]), centroidAndSpread([a1, b1]), LIMITS)
  close(n.s, 2, 1e-9)
  eq(toBoard(n, a1.x, a1.y), toBoard(v, a0.x, a0.y))
  eq(toBoard(n, b1.x, b1.y), toBoard(v, b0.x, b0.y))
})

test('applyPanZoom: 작은 걸음 50번 = 큰 걸음 한 번', () => {
  let v = { s: 1.3, tx: 5, ty: -7 }
  const start = [{ x: 200, y: 200 }, { x: 420, y: 260 }]
  const end = [{ x: 150, y: 320 }, { x: 600, y: 180 }]
  const one = applyPanZoom(v, centroidAndSpread(start), centroidAndSpread(end), LIMITS)
  let prev = centroidAndSpread(start)
  for (let i = 1; i <= 50; i++) {
    const f = i / 50
    const cur = centroidAndSpread(start.map((p, k) => ({ x: p.x + (end[k].x - p.x) * f, y: p.y + (end[k].y - p.y) * f })))
    v = applyPanZoom(v, prev, cur, LIMITS)
    prev = cur
  }
  close(v.s, one.s, 1e-9)
  close(v.tx, one.tx, 1e-6)
  close(v.ty, one.ty, 1e-6)
})

test('applyPanZoom: 배율 한계에서 멈추고, 그때도 중심 아래의 판 위치를 지킨다', () => {
  const v = { s: 7.9, tx: 0, ty: 0 }
  const n = applyPanZoom(v, { cx: 100, cy: 100, d: 50 }, { cx: 120, cy: 100, d: 500 }, { minScale: 0.5, maxScale: 8 })
  close(n.s, 8, 1e-12)
  close((100 - v.tx) / v.s, (120 - n.tx) / n.s, 1e-9)
  const m = applyPanZoom({ s: 0.6, tx: 30, ty: 40 }, { cx: 100, cy: 100, d: 500 }, { cx: 90, cy: 110, d: 50 }, { minScale: 0.5, maxScale: 8 })
  close(m.s, 0.5, 1e-12)
  close((100 - 30) / 0.6, (90 - m.tx) / m.s, 1e-9)
  close((100 - 40) / 0.6, (110 - m.ty) / m.s, 1e-9)
})

test('applyPanZoom: 손가락 하나는 이동만', () => {
  const n = applyPanZoom({ s: 2, tx: 0, ty: 0 }, centroidAndSpread([{ x: 10, y: 10 }]), centroidAndSpread([{ x: 30, y: 5 }]), LIMITS)
  close(n.s, 2, 1e-12)
  close(n.tx, 20, 1e-12)
  close(n.ty, -5, 1e-12)
})

test('applyPanZoom: 세 손가락을 중심에서 1.7배로 벌리면 배율 1.7배', () => {
  const pts = [{ x: 100, y: 100 }, { x: 300, y: 120 }, { x: 180, y: 320 }]
  const c = centroidAndSpread(pts)
  const f = 1.7
  const pts2 = pts.map((p) => ({ x: c.cx + (p.x - c.cx) * f, y: c.cy + (p.y - c.cy) * f }))
  const n = applyPanZoom({ s: 1, tx: 0, ty: 0 }, c, centroidAndSpread(pts2), LIMITS)
  close(n.s, f, 1e-9)
  // 세 손가락 아래의 판 위치도 모두 그대로다
  for (let i = 0; i < 3; i++) {
    const before = toBoard({ s: 1, tx: 0, ty: 0 }, pts[i].x, pts[i].y)
    const after = toBoard(n, pts2[i].x, pts2[i].y)
    close(before.x, after.x, 1e-9)
    close(before.y, after.y, 1e-9)
  }
})

test('applyPanZoom: allowZoom이 false면 벌려도 이동만, 한계를 안 주면 한계 없음', () => {
  const base = centroidAndSpread([{ x: 0, y: 0 }, { x: 100, y: 0 }])
  const cur = centroidAndSpread([{ x: 10, y: 5 }, { x: 310, y: 5 }])
  const n = applyPanZoom({ s: 1.5, tx: 7, ty: 9 }, base, cur, { ...LIMITS, allowZoom: false })
  eq(n, { s: 1.5, tx: 7 + 110, ty: 9 + 5 })
  const free = applyPanZoom({ s: 1.5, tx: 7, ty: 9 }, base, cur)
  close(free.s, 4.5, 1e-12)
  // 이동 한계는 보지 않는다 (받은 쪽이 clampView를 적용한다)
  const far = applyPanZoom({ s: 1, tx: 0, ty: 0 }, { cx: 0, cy: 0, d: 0 }, { cx: 1e6, cy: -1e6, d: 0 }, LIMITS)
  eq(far, { s: 1, tx: 1e6, ty: -1e6 })
})

// ── 기기 픽셀에 맞추기 ─────────────────────────────────────────────────────

test('snapView: anchor가 정수 기기 픽셀에 오고, 1 기기 px 미만으로만 움직이고, 배율은 그대로', () => {
  const rand = rng(2026)
  const anchors = [{ x: 442, y: 229 }, { x: 608, y: 22 }, { x: 0, y: 0 }, { x: 860.5, y: 416.25 }]
  for (const dpr of [1, 1.5, 2, 2.625]) {
    for (let i = 0; i < 500; i++) {
      const anchor = anchors[i % anchors.length]
      const view = { s: 0.15 + rand() * rand() * 14.85, tx: (rand() - 0.5) * 30000, ty: (rand() - 0.5) * 20000 }
      const out = snapView(view, dpr, anchor)
      assert.equal(out.s, view.s, '배율이 바뀜')
      const px = toCss(out, anchor.x, anchor.y)
      const dx = px.x * dpr
      const dy = px.y * dpr
      assert.ok(Math.abs(dx - Math.round(dx)) < 1e-9 && Math.abs(dy - Math.round(dy)) < 1e-9, `dpr ${dpr}: 정수 픽셀이 아님 (${dx}, ${dy})`)
      const shiftX = Math.abs(out.tx - view.tx) * dpr
      const shiftY = Math.abs(out.ty - view.ty) * dpr
      assert.ok(shiftX <= 0.5 + 1e-9 && shiftY <= 0.5 + 1e-9, `dpr ${dpr}: ${shiftX}, ${shiftY} 기기 px 움직임`)
      // 한 번 맞춘 보기는 다시 맞춰도 숫자가 하나도 달라지지 않는다
      assert.deepStrictEqual(snapView(out, dpr, anchor), out)
    }
    checks += 500
  }
})

test('snapView: 글자 그대로 정수가 되지는 않을 수 있다 — 그리는 쪽은 Math.round를 써야 한다', () => {
  // 소수(부동소수점) 계산의 한계다: tx로 쓸 수 있는 값들 사이가 성겨서, 딱 정수가 되는 tx가 아예 없는 경우가 있다
  const rand = rng(77)
  const share = {}
  for (const dpr of [1, 1.5, 2, 2.625]) {
    let exact = 0
    let total = 0
    let worst = 0
    for (let i = 0; i < 4000; i++) {
      const anchor = { x: 442, y: 229 }
      const view = { s: 0.15 + rand() * rand() * 14.85, tx: (rand() - 0.5) * 30000, ty: (rand() - 0.5) * 20000 }
      const before = toCss(view, anchor.x, anchor.y)
      const after = toCss(snapView(view, dpr, anchor), anchor.x, anchor.y)
      for (const [was, now] of [[before.x * dpr, after.x * dpr], [before.y * dpr, after.y * dpr]]) {
        total++
        if (Number.isInteger(now)) exact++
        worst = Math.max(worst, Math.abs(now - Math.round(now)))
        // Math.round로는 언제나 맞춘 그 픽셀이 나온다
        assert.equal(Math.round(now), Math.round(was))
      }
    }
    share[dpr] = Math.round((exact / total) * 100)
    ok(worst < 1e-9, `dpr ${dpr}: 가장 큰 오차 ${worst}`)
    ok(exact > total * 0.7 && exact < total, `dpr ${dpr}: 딱 정수인 비율 ${share[dpr]}%`)
  }
  console.log(`view-viewport: snapView 뒤 (anchor × s + t) × dpr 이 딱 정수인 비율 ${JSON.stringify(share)} % (나머지는 오차 1e-9 미만)`)
})

test('snapView: 맞춘 보기 예 (16:9, 1620 × 790, dpr 1.5)', () => {
  const layout = layoutPage(16 / 9)
  const view = fitRect(PC, layout.card, PAD.right)
  const out = snapView(view, 1.5, layout.image)
  eq(out.s, view.s)
  // 페이지 그림의 왼쪽 위 = 판의 (442, 229)
  const before = toCss(view, 442, 229)
  const after = toCss(out, 442, 229)
  close(after.x * 1.5, Math.round(before.x * 1.5), 1e-9)
  close(after.y * 1.5, Math.round(before.y * 1.5), 1e-9)
  ok(Math.abs(after.x - before.x) * 1.5 <= 0.5 && Math.abs(after.y - before.y) * 1.5 <= 0.5)
  ok(out !== view)
})

test('snapView: anchor를 안 주면 판의 왼쪽 위, 이미 맞은 보기는 그대로', () => {
  eq(snapView({ s: 1.3, tx: 10.4, ty: -7.6 }, 1), { s: 1.3, tx: 10, ty: -8 })
  eq(snapView({ s: 1.3, tx: 10.4, ty: -7.6 }, 2), { s: 1.3, tx: 10.5, ty: -7.5 })
  const exact = { s: 2, tx: -100, ty: 37 }
  const out = snapView(exact, 2, { x: 442, y: 229 })
  eq(out, exact)
  ok(out !== exact, '그대로여도 새 객체')
  // dpr을 모르면(0, NaN) 건드리지 않는다
  for (const dpr of [0, NaN, -1, Infinity, undefined]) eq(snapView({ s: 1.3, tx: 10.4, ty: -7.6 }, dpr), { s: 1.3, tx: 10.4, ty: -7.6 })
})

// ── "NN%" ──────────────────────────────────────────────────────────────────

test('scalePercent: 10 이상은 정수, 그보다 작으면 소수 한 자리', () => {
  eq(scalePercent({ s: 1 }), 100)
  eq(scalePercent({ s: 790 / 666.75 }), 118)
  eq(scalePercent({ s: 1.15 }), 115)
  eq(scalePercent({ s: 15 }), 1500)
  eq(scalePercent({ s: 0.23 }), 23)
  eq(scalePercent({ s: 0.1 }), 10)
  eq(scalePercent({ s: 0.104 }), 10)
  eq(scalePercent({ s: 0.0999 }), 10)
  eq(scalePercent({ s: 0.0994 }), 9.9)
  eq(scalePercent({ s: 0.0666 }), 6.7)
  eq(scalePercent({ s: 0.05 }), 5)
  eq(scalePercent({ s: 600 / 3840 }), 16) // 세로로 세운 작은 태블릿의 최소 배율 15.6%
})

// ── 함께보기 ───────────────────────────────────────────────────────────────

test('followRect: 다른 비율의 캔버스에서도 사각형이 모두 보인다', () => {
  // 가로로 긴 교사 화면이 본 사각형을 세로로 세운 학생 태블릿에
  const stage = { w: 600, h: 935 }
  const rect = { x: 0, y: 0, w: 1367, h: 667 }
  const view = followRect(stage, rect)
  eq(view.s, 600 / 1367)
  const lt = toCss(view, rect.x, rect.y)
  const rb = toCss(view, rect.x + rect.w, rect.y + rect.h)
  close(lt.x, 0, 1e-9) // 가로가 꽉 찬다
  close(rb.x, 600, 1e-9)
  ok(lt.y >= 0 && rb.y <= 935, '세로로는 위아래가 남는다')
  close(lt.y, 935 - rb.y, 1e-9, '세로 가운데')
  closeView(view, refFollow(stage, rect))
})

test('followRect: 임의의 사각형과 캔버스', () => {
  const rand = rng(5)
  for (let i = 0; i < 1000; i++) {
    const stage = { w: 300 + rand() * 2000, h: 300 + rand() * 1500 }
    const rect = { x: (rand() - 0.3) * 1500, y: (rand() - 0.3) * 900, w: 150 + rand() * 5000, h: 100 + rand() * 3000 }
    const view = followRect(stage, rect)
    const lt = toCss(view, rect.x, rect.y)
    const rb = toCss(view, rect.x + rect.w, rect.y + rect.h)
    assert.ok(lt.x >= -1e-6 && lt.y >= -1e-6 && rb.x <= stage.w + 1e-6 && rb.y <= stage.h + 1e-6, '사각형이 캔버스 밖으로 나감')
    // 가운데에 놓이고, 가로나 세로 중 한쪽은 꽉 찬다
    assert.ok(Math.abs(lt.x - (stage.w - rb.x)) < 1e-6 && Math.abs(lt.y - (stage.h - rb.y)) < 1e-6, '가운데가 아님')
    assert.ok(Math.abs(lt.x) < 1e-6 || Math.abs(lt.y) < 1e-6, '어느 쪽도 꽉 차지 않음')
    // 교사가 보는 가운데가 내 캔버스의 가운데
    const centre = toBoard(view, stage.w / 2, stage.h / 2)
    assert.ok(Math.abs(centre.x - (rect.x + rect.w / 2)) < 1e-6 && Math.abs(centre.y - (rect.y + rect.h / 2)) < 1e-6)
  }
  checks += 1000
})

test('followRect: 내 최소 배율보다 작아질 수 있고, 15배는 넘지 않는다', () => {
  // 교사가 가장 작게 줄여 보는 사각형(판 밖까지)은 작은 태블릿의 최소 배율로도 다 안 들어온다
  const teacherStage = { w: 1620, h: 790 }
  const teacherView = clampView({ s: minScale(teacherStage), tx: 0, ty: 0 }, teacherStage)
  const seen = visibleRect(teacherView, teacherStage)
  const stage = { w: 600, h: 935 }
  const view = followRect(stage, seen)
  ok(view.s < minScale(stage), `${view.s} < ${minScale(stage)}`)
  close(toCss(view, seen.x, seen.y).x, 0, 1e-9)
  close(toCss(view, seen.x + seen.w, seen.y).x, 600, 1e-9)
  // 아주 작은 사각형: 15배에서 멈추고 가운데에 놓는다
  const tiny = followRect(stage, { x: 500, y: 500, w: 10, h: 10 })
  eq(tiny.s, 15)
  eq(toBoard(tiny, 300, 467.5), { x: 505, y: 505 })
  // 같은 캔버스에서 교사가 보던 사각형을 따라가면 같은 보기가 된다
  const mine = { s: 2.5, tx: -1500, ty: -900 }
  closeView(followRect(teacherStage, visibleRect(mine, teacherStage)), mine)
})

test('followRect: 캔버스 크기를 모르거나 사각형이 이상하면 RangeError', () => {
  throws(() => followRect({ w: 0, h: 0 }, BOARD_RECT), RangeError)
  throws(() => followRect({ w: 600, h: 0 }, BOARD_RECT), RangeError)
  throws(() => followRect({ w: 600, h: 935 }, { x: 0, y: 0, w: NaN, h: 10 }), RangeError)
  throws(() => followRect({ w: 600, h: 935 }, { x: 0, y: 0, w: -5, h: 10 }), RangeError)
  throws(() => followRect({ w: 600, h: 935 }, null), RangeError)
})

// ── 공통 약속 ──────────────────────────────────────────────────────────────

test('넘겨받은 객체를 바꾸지 않고 새 객체를 돌려준다', () => {
  const view = deepFreeze({ s: 1.2, tx: -300, ty: -100 })
  const stage = deepFreeze({ w: 1620, h: 790 })
  const stage2 = deepFreeze({ w: 1000, h: 535 })
  const anchor = deepFreeze({ x: 400, y: 300 })
  const rect = deepFreeze({ x: 420, y: 207, w: 1080, h: 666.75 })
  const pad = deepFreeze({ left: 25, top: 0, right: 105, bottom: 0 })
  const base = deepFreeze({ cx: 100, cy: 100, d: 50 })
  const cur = deepFreeze({ cx: 120, cy: 90, d: 70 })
  const limits = deepFreeze({ minScale: 0.1, maxScale: 15, allowZoom: true })
  // 얼린 객체를 바꾸려 하면 오류가 나므로, 오류 없이 끝나면 바꾸지 않은 것이다
  const results = [
    clampView(view, stage),
    zoomAround(view, 2, anchor, stage),
    zoomStep(view, +1, stage),
    zoomStep(view, -1, stage),
    fitRect(stage, rect, pad),
    recenter(view, stage, stage2),
    applyPanZoom(view, base, cur, limits),
    snapView(view, 1.5, anchor),
    followRect(stage, rect),
  ]
  for (const out of results) {
    ok(out !== view && !Object.isFrozen(out))
    eq(Object.keys(out).sort(), ['s', 'tx', 'ty'])
    ok(Number.isFinite(out.s) && Number.isFinite(out.tx) && Number.isFinite(out.ty))
  }
  ok(toBoard(view, 1, 2) !== toBoard(view, 1, 2))
  eq(Object.keys(visibleRect(view, stage)).sort(), ['h', 'w', 'x', 'y'])
  centroidAndSpread(deepFreeze([{ x: 1, y: 2 }, { x: 3, y: 4 }]))
  // config의 여백 객체도 그대로다
  eq(FIT_PADDING, {
    right: { left: 25, top: 56, right: 105, bottom: 0 },
    left: { left: 105, top: 56, right: 25, bottom: 0 },
    bottom: { left: 25, top: 56, right: 25, bottom: 80 },
  })
})
