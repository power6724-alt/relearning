// 지우개 판정 시험 (docs/board-design.md 6장 "지우개", 8.1).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { distPointSeg2, distSegSeg2, strokeHitBySegment, smallStrokeTolerance } from '../../src/board/ink/hit.js'
import { strokeBounds, strokeSamples } from '../../src/board/ink/outline.js'
import { GRID, INK } from '../../src/board/config.js'

/** 씨앗이 같으면 늘 같은 수열을 주는 난수 (mulberry32) */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 시험용 선: 설계 4.2의 Stroke에서 판정에 쓰이는 칸만 */
function makeStroke(points, widthBu, pressure = false) {
  const pts = points.flat()
  const n = points.length
  const width = widthBu * GRID
  return { pts, n, width, pressure, bounds: strokeBounds(pts, n, width, pressure ? INK.penThinning : 0) }
}

/** 두 선분 사이 거리를 촘촘히 찍어서 구한다 (맞춰 볼 답) */
function bruteSegSeg(ax, ay, bx, by, cx, cy, dx, dy, steps = 60) {
  let best = Infinity
  for (let i = 0; i <= steps; i++) {
    const px = ax + ((bx - ax) * i) / steps
    const py = ay + ((by - ay) * i) / steps
    best = Math.min(best, distPointSeg2(px, py, cx, cy, dx, dy))
  }
  for (let i = 0; i <= steps; i++) {
    const px = cx + ((dx - cx) * i) / steps
    const py = cy + ((dy - cy) * i) / steps
    best = Math.min(best, distPointSeg2(px, py, ax, ay, bx, by))
  }
  return best
}

test('distPointSeg2: 선분 위, 끝점 밖, 길이 0인 선분', () => {
  assert.equal(distPointSeg2(5, 0, 0, 0, 10, 0), 0)
  assert.equal(distPointSeg2(5, 3, 0, 0, 10, 0), 9)
  assert.equal(distPointSeg2(-4, 3, 0, 0, 10, 0), 25)
  assert.equal(distPointSeg2(14, 3, 0, 0, 10, 0), 25)
  assert.equal(distPointSeg2(3, 4, 0, 0, 0, 0), 25)
})

test('distSegSeg2: 가로지르면 0, 그렇지 않으면 촘촘히 찍은 답과 같다 (2만 쌍)', () => {
  const rand = rng(7)
  const r = () => Math.round((rand() - 0.5) * 2000)
  let mismatches = 0
  let crossings = 0
  for (let k = 0; k < 20000; k++) {
    let [ax, ay, bx, by, cx, cy, dx, dy] = [r(), r(), r(), r(), r(), r(), r(), r()]
    const kind = k % 10
    if (kind === 0) [bx, by] = [ax, ay] // 점 하나
    if (kind === 1) [cx, cy, dx, dy] = [ax, ay, bx, by] // 같은 선분
    if (kind === 2) [dx, dy] = [cx + (bx - ax) * 2, cy + (by - ay) * 2] // 나란한 선분
    if (kind === 3) [cx, cy] = [ax, ay] // 끝점을 함께 쓴다
    const got = distSegSeg2(ax, ay, bx, by, cx, cy, dx, dy)
    const want = bruteSegSeg(ax, ay, bx, by, cx, cy, dx, dy)
    if (got === 0) crossings++
    // 촘촘히 찍은 답은 실제 거리보다 조금 클 수 있다(찍은 점 사이를 놓치므로). 가로지르는 경우도 그만큼만 차이 난다
    const slack = 40
    if (Math.sqrt(got) > Math.sqrt(want) + 1e-6 || Math.sqrt(want) - Math.sqrt(got) > slack) mismatches++
  }
  assert.equal(mismatches, 0)
  assert.ok(crossings > 500, `가로지르는 쌍이 충분히 있어야 한다 (${crossings})`)
})

test('곧은 선: 가로지르면 지워지고, 반지름의 1.5배 떨어져 지나가면 안 지워진다 (extra = 0)', () => {
  for (const widthBu of [1.5, 6, 20]) {
    const stroke = makeStroke([[10000, 10000, 0.5], [14000, 10000, 0.5]], widthBu)
    const half = (widthBu * GRID) / 2
    assert.equal(strokeHitBySegment(stroke, 12000, 9000, 12000, 11000), true, `굵기 ${widthBu}: 가로지름`)
    assert.equal(strokeHitBySegment(stroke, 11000, 10000 + half * 1.5, 13000, 10000 + half * 1.5), false, `굵기 ${widthBu}: 옆으로 지나감`)
    assert.equal(strokeHitBySegment(stroke, 11000, 10000 + half * 0.9, 13000, 10000 + half * 0.9), true, `굵기 ${widthBu}: 잉크 가장자리에 닿음`)
    // extra를 주면 그만큼 더 멀리서도 닿는다
    assert.equal(strokeHitBySegment(stroke, 11000, 10000 + half * 1.5, 13000, 10000 + half * 1.5, half), true)
    // 끝점 너머로 반지름보다 멀리 떨어진 곳은 닿지 않는다
    assert.equal(strokeHitBySegment(stroke, 14000 + half * 3, 9000, 14000 + half * 3, 11000), false)
  }
})

test('톡 누르기(길이 0인 지우개 움직임)와 점 하나짜리 선', () => {
  const line = makeStroke([[10000, 10000, 0.5], [14000, 10000, 0.5]], 6)
  assert.equal(strokeHitBySegment(line, 12000, 10000, 12000, 10000), true)
  assert.equal(strokeHitBySegment(line, 12000, 10500, 12000, 10500), false)
  assert.equal(strokeHitBySegment(line, 12000, 10500, 12000, 10500, 450), true)

  const dot = makeStroke([[20000, 20000, 0.5]], 6)
  const r = (6 * GRID) / 2
  assert.equal(strokeHitBySegment(dot, 20000, 20000, 20000, 20000), true)
  assert.equal(strokeHitBySegment(dot, 20000 + r * 0.8, 20000, 20000 + r * 0.8, 20000), true)
  assert.equal(strokeHitBySegment(dot, 20000 + r * 2, 20000, 20000 + r * 2, 20000), false)
  // 점 옆을 스쳐 지나가는 지우개: 작은 선 허용값을 더하면 지워진다
  const extra = smallStrokeTolerance(dot)
  assert.ok(extra > 0)
  assert.equal(strokeHitBySegment(dot, 20000 + r * 2, 19000, 20000 + r * 2, 21000, extra), true)
})

test('필압 있는 선은 그 자리의 굵기로 판정한다', () => {
  // 앞쪽은 세게(굵게), 뒤쪽은 약하게(가늘게)
  const stroke = makeStroke([[10000, 10000, 1], [12000, 10000, 1], [14000, 10000, 0], [16000, 10000, 0]], 10, true)
  const w = 10 * GRID
  const thick = 0.5 * w * (1 + INK.penThinning)
  const thin = 0.5 * w * (1 - INK.penThinning)
  // 굵은 반지름과 가는 반지름 사이의 거리에서 지나간다 (경계값과 겹치지 않게 조금 안쪽)
  const between = thin + (thick - thin) * 0.4
  assert.ok(between > thin && between < thick)
  assert.equal(strokeHitBySegment(stroke, 10500, 10000 + between, 11500, 10000 + between), true, '굵은 쪽은 닿는다')
  assert.equal(strokeHitBySegment(stroke, 15300, 10000 + between, 15900, 10000 + between), false, '가는 쪽은 닿지 않는다')
})

test('잉크에 닿았는데 놓치는 일이 없다 (촘촘히 편 곡선과 비교, 무작위 선 300개)', () => {
  const rand = rng(11)
  let hits = 0
  let falseNegatives = 0
  for (let k = 0; k < 300; k++) {
    const n = 2 + Math.floor(rand() * 6)
    const points = []
    let x = 20000 + rand() * 4000
    let y = 12000 + rand() * 4000
    for (let i = 0; i < n; i++) {
      points.push([Math.round(x), Math.round(y), Math.round(rand() * 63) / 63])
      x += (rand() - 0.5) * 1600
      y += (rand() - 0.5) * 1600
    }
    const widthBu = [1.5, 6, 12][k % 3]
    const stroke = makeStroke(points, widthBu, k % 2 === 0)
    const thinning = stroke.pressure ? INK.penThinning : 0
    const S = strokeSamples(stroke.pts, stroke.n, stroke.width, thinning, 0.2)
    for (let t = 0; t < 12; t++) {
      const ax = 19000 + rand() * 6000
      const ay = 11000 + rand() * 6000
      const bx = ax + (rand() - 0.5) * 1200
      const by = ay + (rand() - 0.5) * 1200
      // 맞춰 볼 답: 촘촘한 표본의 조각마다 거리 ≤ 두 끝의 작은 반지름이면 확실히 잉크에 닿은 것
      let touching = false
      for (let j = 0; j + 5 < S.length && !touching; j += 3) {
        const r = Math.min(S[j + 2], S[j + 5]) * 0.98
        if (distSegSeg2(S[j], S[j + 1], S[j + 3], S[j + 4], ax, ay, bx, by) <= r * r) touching = true
      }
      const got = strokeHitBySegment(stroke, ax, ay, bx, by)
      if (got) hits++
      if (touching && !got) falseNegatives++
    }
  }
  assert.equal(falseNegatives, 0)
  assert.ok(hits > 50, `닿는 경우가 충분히 있어야 한다 (${hits})`)
})

test('사각형으로 먼저 걸러도 진짜 닿는 것은 버리지 않는다', () => {
  const stroke = makeStroke([[10000, 10000, 0.5], [10800, 10600, 0.5], [11500, 10100, 0.5]], 8)
  const noBounds = { ...stroke, bounds: undefined }
  const rand = rng(3)
  for (let k = 0; k < 3000; k++) {
    const ax = 9000 + rand() * 3500
    const ay = 9000 + rand() * 2600
    const bx = ax + (rand() - 0.5) * 900
    const by = ay + (rand() - 0.5) * 900
    const extra = k % 3 === 0 ? 200 : 0
    assert.equal(strokeHitBySegment(stroke, ax, ay, bx, by, extra), strokeHitBySegment(noBounds, ax, ay, bx, by, extra))
  }
})

test('smallStrokeTolerance: 점·짧은 삐침은 허용값, 긴 선은 0. 굵기에 따라 배수가 달라진다', () => {
  // 굵기 1.5 bu (48 gu): 허용값 = 굵기 × 2 = 96 gu
  assert.equal(smallStrokeTolerance(makeStroke([[5000, 5000, 0.5]], 1.5)), 96)
  assert.equal(smallStrokeTolerance(makeStroke([[5000, 5000, 0.5], [5050, 5040, 0.5]], 1.5)), 96) // 대각선 64 < 96
  assert.equal(smallStrokeTolerance(makeStroke([[5000, 5000, 0.5], [5100, 5000, 0.5]], 1.5)), 0) // 100 ≥ 96
  // 굵기 8 bu (256 gu): × 1
  assert.equal(smallStrokeTolerance(makeStroke([[5000, 5000, 0.5], [5100, 5000, 0.5]], 8)), 256)
  assert.equal(smallStrokeTolerance(makeStroke([[5000, 5000, 0.5], [5300, 5000, 0.5]], 8)), 0)
  // 굵기 12 bu (384 gu): × 0.5
  assert.equal(smallStrokeTolerance(makeStroke([[5000, 5000, 0.5], [5100, 5000, 0.5]], 12)), 192)
  assert.equal(smallStrokeTolerance(makeStroke([[5000, 5000, 0.5], [5200, 5000, 0.5]], 12)), 0)
  // 점이 없는 선
  assert.equal(smallStrokeTolerance({ pts: [], n: 0, width: 48 }), 0)
})

test('속도: 선 300개에 지우개 한 번 움직임을 견줘도 1ms를 넘지 않는다', () => {
  const rand = rng(5)
  const strokes = []
  for (let k = 0; k < 300; k++) {
    const points = []
    let x = rand() * 60000
    let y = rand() * 33000
    for (let i = 0; i < 10; i++) {
      points.push([Math.round(x), Math.round(y), 0.5])
      x += (rand() - 0.5) * 400
      y += (rand() - 0.5) * 400
    }
    strokes.push(makeStroke(points, 1.5))
  }
  const t0 = performance.now()
  const moves = 200
  for (let m = 0; m < moves; m++) {
    const ax = rand() * 60000
    const ay = rand() * 33000
    for (const s of strokes) strokeHitBySegment(s, ax, ay, ax + 300, ay + 200, smallStrokeTolerance(s))
  }
  const perMove = (performance.now() - t0) / moves
  assert.ok(perMove < 1, `지우개 한 번 움직임에 ${perMove.toFixed(3)}ms`)
})
