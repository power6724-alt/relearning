// 지우개 판정 (docs/board-design.md 6장 "지우개"). 픽셀을 읽지 않고 좌표 계산으로만 한다
// (판서용 캔버스에서 getImageData를 부르면 캔버스가 느린 방식으로 바뀐다).
//
// 지우개는 선을 통째로 지운다. 지우개가 움직인 "선분"으로 검사하므로 빨리 그어도 가는 선을 건너뛰지 않는다.
// 좌표와 길이는 모두 gu다.
import { GRID, INK, smallStrokeFactor } from '../config.js'
import { dotRadius, strokeSamples } from './outline.js'

/**
 * 점 P에서 선분 A–B까지 거리의 제곱. A와 B가 같은 점이어도 된다.
 * @param {number} px
 * @param {number} py
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @returns {number} 거리의 제곱
 */
export function distPointSeg2(px, py, ax, ay, bx, by) {
  const dx = bx - ax
  const dy = by - ay
  const l2 = dx * dx + dy * dy
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const ex = px - (ax + dx * t)
  const ey = py - (ay + dy * t)
  return ex * ex + ey * ey
}

/**
 * 선분 A–B와 선분 C–D 사이 거리의 제곱. 서로 가로지르면 0. 길이가 0인 선분(점)이어도 된다.
 * @param {number} ax
 * @param {number} ay
 * @param {number} bx
 * @param {number} by
 * @param {number} cx
 * @param {number} cy
 * @param {number} dx
 * @param {number} dy
 * @returns {number} 거리의 제곱
 */
export function distSegSeg2(ax, ay, bx, by, cx, cy, dx, dy) {
  // 네 번의 방향 검사: C와 D가 직선 AB의 서로 다른 쪽에 있고, A와 B가 직선 CD의 서로 다른 쪽에 있으면 가로지른다
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax)
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx)
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0
  // 가로지르지 않으면 가장 가까운 곳은 어느 한쪽의 끝점이다
  return Math.min(
    distPointSeg2(ax, ay, cx, cy, dx, dy),
    distPointSeg2(bx, by, cx, cy, dx, dy),
    distPointSeg2(cx, cy, ax, ay, bx, by),
    distPointSeg2(dx, dy, ax, ay, bx, by),
  )
}

// 곡선을 펼 때 다시 쓰는 배열 (strokeHitBySegment 안에서만 쓴다)
const samplesScratch = []

/**
 * 지우개가 (ax, ay)에서 (bx, by)로 움직였을 때 이 선에 닿는가.
 * 닿는 거리 = extra + 그 자리의 반지름. extra가 0이면 지우개가 지나간 길이 잉크에 닿을 때만 true다.
 *
 * 1. 사각형(bounds)으로 먼저 걸러 낸다.
 * 2. 조절점을 이은 꺾은선의 조각마다: 지우개 선분과의 거리 ≤ extra + 두 끝 중 큰 반지름이면 닿은 것이다(6장의 규칙).
 * 3. 2에서 안 닿았더라도, 실제로 그려지는 곡선은 꺾인 곳에서 꺾은선 안쪽으로 조금 들어와 있다.
 *    그만큼 가까울 때만 곡선을 펴서(그릴 때와 같은 표본) 한 번 더 본다. 그래서 잉크에 닿았는데 놓치는 일이 없다.
 *
 * 굵기 변화는 화면 설정과 상관없이 늘 INK.penThinning으로 계산한다(bounds도 그렇게 만든다).
 *
 * @param {{ pts: ArrayLike<number>, n: number, width: number, pressure: boolean, bounds?: ArrayLike<number> }} stroke
 *   설계 4.2의 Stroke. bounds가 없으면 1번을 건너뛴다
 * @param {number} ax 지우개가 움직이기 시작한 자리 (gu)
 * @param {number} ay
 * @param {number} bx 지우개가 움직여 간 자리 (gu). 시작한 자리와 같으면 톡 누른 것이다
 * @param {number} by
 * @param {number} [extra] 잉크 바깥으로 더 봐 주는 거리 (gu)
 * @returns {boolean}
 */
export function strokeHitBySegment(stroke, ax, ay, bx, by, extra = 0) {
  const bounds = stroke.bounds
  if (
    bounds &&
    ((ax < bx ? ax : bx) - extra > bounds[2] ||
      (ax > bx ? ax : bx) + extra < bounds[0] ||
      (ay < by ? ay : by) - extra > bounds[3] ||
      (ay > by ? ay : by) + extra < bounds[1])
  ) {
    return false
  }
  const pts = stroke.pts
  const n = stroke.n
  if (!(n >= 1)) return false
  const width = stroke.width
  const thinning = stroke.pressure ? INK.penThinning : 0

  // 톡 찍은 점은 원 하나로 그려진다
  const dot = dotRadius(pts, n, width, thinning)
  if (dot > 0) {
    const reach = extra + dot
    return reach >= 0 && distPointSeg2(pts[0], pts[1], ax, ay, bx, by) <= reach * reach
  }

  // 조절점 꺾은선. r = k0 + k1 × p
  const k0 = 0.5 * width * (1 - thinning)
  const k1 = width * thinning
  let minD2 = Infinity // 꺾은선까지 가장 가까운 거리의 제곱
  let maxP = 0
  let slack = 0 // 곡선이 꺾은선에서 떨어질 수 있는 가장 먼 거리
  let prevDx = 0
  let prevDy = 0
  let prevLen = 0
  for (let i = 0; i < n - 1; i++) {
    const a = i * 3
    const x0 = pts[a]
    const y0 = pts[a + 1]
    const x1 = pts[a + 3]
    const y1 = pts[a + 4]
    const p = pts[a + 2] > pts[a + 5] ? pts[a + 2] : pts[a + 5]
    const reach = extra + k0 + k1 * p
    const d2 = distSegSeg2(x0, y0, x1, y1, ax, ay, bx, by)
    if (reach >= 0 && d2 <= reach * reach) return true
    if (d2 < minD2) minD2 = d2
    if (p > maxP) maxP = p
    // 조절점 Pi 둘레의 곡선은 세모 (앞 조각의 가운데, Pi, 이 조각의 가운데) 안에 있고,
    // 그 세모 안의 어느 점도 두 조각에서 |v1 × v2| / (2 × (L1 + L2)) 보다 멀지 않다
    const dx = x1 - x0
    const dy = y1 - y0
    const len = Math.sqrt(dx * dx + dy * dy)
    if (i > 0 && prevLen + len > 0) {
      const cross = prevDx * dy - prevDy * dx
      const dev = (cross < 0 ? -cross : cross) / (2 * (prevLen + len))
      if (dev > slack) slack = dev
    }
    prevDx = dx
    prevDy = dy
    prevLen = len
  }
  // 곡선에도 닿을 수 없을 만큼 멀면 끝
  const far = extra + k0 + k1 * maxP + slack
  if (!(far >= 0 && minD2 <= far * far)) return false

  // 실제로 그려지는 곡선 (stroke.js의 flattenTolerance와 같은 식)
  const tol = Math.max(INK.flattenTolGu, INK.flattenTolWidthRatio * width)
  const S = strokeSamples(pts, n, width, thinning, tol, samplesScratch)
  for (let j = 0; j + 5 < S.length; j += 3) {
    const reach = extra + (S[j + 2] > S[j + 5] ? S[j + 2] : S[j + 5])
    if (reach >= 0 && distSegSeg2(S[j], S[j + 1], S[j + 3], S[j + 4], ax, ay, bx, by) <= reach * reach) return true
  }
  return false
}

/**
 * 작은 선(톡 찍은 점, 짧은 삐침)을 지울 때 봐 주는 거리. 정확히 맞히지 않아도 지워지게 한다.
 * 조절점들의 사각형(굵기를 더하지 않은 것) 대각선이 허용값보다 짧으면 작은 선이다.
 * 허용값 = 굵기 × 2 (굵기 8 bu 이상은 × 1, 12 bu 이상은 × 0.5).
 * 엔진은 extra = Math.max(톡 눌렀을 때의 거리, smallStrokeTolerance(stroke))로 strokeHitBySegment를 부른다.
 * @param {{ pts: ArrayLike<number>, n: number, width: number }} stroke
 * @returns {number} 작은 선이면 허용값(gu), 아니면 0
 */
export function smallStrokeTolerance(stroke) {
  const pts = stroke.pts
  const n = stroke.n
  if (!(n >= 1)) return 0
  const width = stroke.width
  const tol = width * smallStrokeFactor(width / GRID)
  const tol2 = tol * tol
  let minX = pts[0]
  let maxX = pts[0]
  let minY = pts[1]
  let maxY = pts[1]
  // 지우개가 움직일 때마다 모든 선에 대해 불리므로, 작지 않다는 것을 알면 바로 그만둔다(보통 두세 점)
  for (let i = 3; i < n * 3; i += 3) {
    const x = pts[i]
    const y = pts[i + 1]
    if (x < minX) minX = x
    else if (x > maxX) maxX = x
    if (y < minY) minY = y
    else if (y > maxY) maxY = y
    const w = maxX - minX
    const h = maxY - minY
    if (w * w + h * h >= tol2) return 0
  }
  return tol
}
