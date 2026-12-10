// 보기(확대·이동) 계산 (docs/board-design.md 3장 "확대 규칙", 6장의 손가락 계산, 8.1).
//
//   view  = { s, tx, ty }   화면(CSS px) = 판(bu) × s + t.  s는 배율(CSS px / bu)
//   stage = { w, h }        판을 그리는 캔버스의 CSS 크기
//
// 모든 함수는 넘겨받은 객체를 바꾸지 않고 새 객체를 돌려준다.
// 보기는 "어떻게 보느냐"일 뿐이라 저장된 필기와는 상관없다.
//
// 주의: 조사 때의 계산 코드는 화면 = (판 + t) × s 였다. 여기는 화면 = 판 × s + t 다.
// 그 식을 그대로 옮기면 이동 값이 배율만큼 틀어진다.
import { BOARD_W, BOARD_H, ZOOM, FIT_PADDING } from '../config.js'

/** @typedef {{ s: number, tx: number, ty: number }} View */
/** @typedef {{ w: number, h: number }} Stage  CSS px */
/** @typedef {{ x: number, y: number, w: number, h: number }} Rect  bu */
/** @typedef {{ left: number, top: number, right: number, bottom: number }} Padding  CSS px */

// 이보다 덜 어긋난 것은 이미 기기 픽셀에 맞은 것으로 본다 (기기 px).
// snapView를 두 번 불러도 계산 오차 때문에 값이 또 바뀌는 일이 없게 한다.
const SNAP_EPSILON = 1e-6

// lo..hi 안으로 넣는다. 숫자가 아닌 값(NaN)은 lo로 바꾼다.
// (Math.min / Math.max는 NaN을 그대로 돌려줘서, 한 번 생긴 NaN이 보기에 계속 남아 화면이 사라진다.)
function clampNumber(value, lo, hi) {
  if (!(value >= lo)) return lo
  return value > hi ? hi : value
}

function show(value) {
  return typeof value === 'number' ? String(value) : typeof value
}

function checkStage(name, stage) {
  if (!stage || !(stage.w > 0 && stage.h > 0 && stage.w < Infinity && stage.h < Infinity)) {
    throw new RangeError(
      `${name}: 캔버스 크기를 아직 모릅니다 (w = ${show(stage?.w)}, h = ${show(stage?.h)}). 크기를 받은 뒤에 보기를 계산하세요`,
    )
  }
}

function checkRect(name, rect) {
  const ok =
    rect &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.w) &&
    Number.isFinite(rect.h) &&
    rect.w >= 0 &&
    rect.h >= 0
  if (!ok) {
    throw new RangeError(
      `${name}: 사각형이 올바르지 않습니다 (x = ${show(rect?.x)}, y = ${show(rect?.y)}, w = ${show(rect?.w)}, h = ${show(rect?.h)})`,
    )
  }
}

/**
 * 가장 작은 배율. 판이 캔버스의 절반을 채울 때까지 줄일 수 있다. 1을 넘지 않는다.
 * @param {Stage} stage
 * @returns {number}
 */
export function minScale(stage) {
  return Math.min(stage.w / Math.max(BOARD_W * 2, stage.w), stage.h / Math.max(BOARD_H * 2, stage.h), 1)
}

/**
 * 배율을 최소(minScale)와 최대(ZOOM.max) 사이로 넣는다. 숫자가 아닌 값은 최소 배율이 된다.
 * @param {number} s
 * @param {Stage} stage
 * @returns {number}
 */
export function clampScale(s, stage) {
  return clampNumber(s, minScale(stage), ZOOM.max)
}

/**
 * 보기를 한계 안으로 넣는다: 배율 한계, 그리고 3장의 이동 한계.
 * 판이 캔버스보다 크면 판 바깥이 캔버스의 10%까지만 보이고, 작으면 판 전체가 캔버스 안에 머문다.
 * 배율을 고쳐야 했다면 캔버스 가운데에 있던 판의 점이 그대로 가운데에 남게 한다.
 * @param {View} view
 * @param {Stage} stage
 * @returns {View}
 */
export function clampView(view, stage) {
  const s = clampScale(view.s, stage)
  let tx = view.tx
  let ty = view.ty
  if (s !== view.s) {
    const k = s / view.s
    const cx = stage.w / 2
    const cy = stage.h / 2
    tx = cx - (cx - tx) * k
    ty = cy - (cy - ty) * k
  }
  const m = ZOOM.overscroll
  const bw = BOARD_W * s
  const bh = BOARD_H * s
  return {
    s,
    tx: clampNumber(tx, Math.min(0, (1 - m) * stage.w - bw), Math.max(stage.w - bw, m * stage.w)),
    ty: clampNumber(ty, Math.min(0, (1 - m) * stage.h - bh), Math.max(stage.h - bh, m * stage.h)),
  }
}

/**
 * 화면의 한 점(anchor)을 붙잡고 배율을 바꾼다. 그 점 아래의 판 위치가 그대로 남는다(한계에 걸리지 않으면).
 * @param {View} view
 * @param {number} newScale 바꿀 배율 (한계 안으로 넣는다)
 * @param {{ x: number, y: number }} anchor CSS px
 * @param {Stage} stage
 * @returns {View}
 */
export function zoomAround(view, newScale, anchor, stage) {
  const s = clampScale(newScale, stage)
  const k = s / view.s
  return clampView({ s, tx: anchor.x - (anchor.x - view.tx) * k, ty: anchor.y - (anchor.y - view.ty) * k }, stage)
}

/**
 * 확대·축소 버튼 한 번: 캔버스 가운데를 붙잡고 × 1.15 또는 × 0.85.
 * (확대 한 번 뒤 축소 한 번은 × 0.9775라서 처음 배율로 돌아오지 않는다.)
 * @param {View} view
 * @param {number} direction +1 확대, -1 축소 (0이면 배율을 바꾸지 않는다)
 * @param {Stage} stage
 * @returns {View}
 */
export function zoomStep(view, direction, stage) {
  const factor = direction > 0 ? ZOOM.stepIn : direction < 0 ? ZOOM.stepOut : 1
  return zoomAround(view, view.s * factor, { x: stage.w / 2, y: stage.h / 2 }, stage)
}

/**
 * 사각형(bu)을 여백을 뺀 영역 안에 꽉 차게, 가운데에 놓는 보기 ("화면에 맞춤").
 * 배율은 maxScale을 넘지 않고 최소 배율보다 작아지지 않는다. 여백을 빼고 남는 영역이 없으면 여백 없이 맞춘다.
 *
 * 여기서는 이동 한계(clampView)를 적용하지 않는다. 카드만 또는 판 전체를 맞춘 보기는 그대로도 한계 안에 있다
 * (태블릿·PC 화면 크기 네 가지 × 툴바 위치 세 가지로 시험해 둠). 하지만 카드 옆의 필기까지 포함한 사각형은
 * 판 가운데에 있지 않아서, 맞춘 보기가 한계를 벗어날 수 있다(재 본 최댓값 약 150px). 부른 쪽이 정해야 한다:
 * clampView를 거치면 내용은 여전히 화면 안에 다 보이지만 툴바 여백 안으로 조금(좁은 화면에서 최대 45px) 들어간다.
 * @param {Stage} stage
 * @param {Rect} rect bu
 * @param {Padding} pad CSS px (fitPadding의 결과)
 * @param {number} [maxScale] 기본 ZOOM.fitMax (2배)
 * @returns {View}
 * @throws {RangeError} 캔버스 크기가 0이거나 사각형이 올바르지 않을 때
 */
export function fitRect(stage, rect, pad, maxScale = ZOOM.fitMax) {
  checkStage('fitRect', stage)
  checkRect('fitRect', rect)
  let left = pad && pad.left > 0 ? pad.left : 0
  let top = pad && pad.top > 0 ? pad.top : 0
  let right = pad && pad.right > 0 ? pad.right : 0
  let bottom = pad && pad.bottom > 0 ? pad.bottom : 0
  if (!(stage.w - left - right > 0 && stage.h - top - bottom > 0)) {
    left = 0
    top = 0
    right = 0
    bottom = 0
  }
  const availW = stage.w - left - right
  const availH = stage.h - top - bottom
  // 크기가 0인 사각형(점 하나)은 나눗셈이 Infinity가 되어 maxScale로 정해진다
  let s = Math.min(availW / rect.w, availH / rect.h, maxScale, ZOOM.max)
  const lo = minScale(stage)
  if (!(s >= lo)) s = lo
  return {
    s,
    tx: left + (availW - rect.w * s) / 2 - rect.x * s,
    ty: top + (availH - rect.h * s) / 2 - rect.y * s,
  }
}

/**
 * "화면에 맞춤"의 여백. 떠 있는 툴바에 내용이 가리지 않게 한다. 모르는 값이면 오른쪽 툴바로 본다.
 * @param {'right' | 'left' | 'bottom'} toolbarPosition
 * @returns {Padding} config의 FIT_PADDING에 있는 객체 그대로다. 바꾸지 말 것
 */
export function fitPadding(toolbarPosition) {
  return Object.hasOwn(FIT_PADDING, toolbarPosition) ? FIT_PADDING[toolbarPosition] : FIT_PADDING.right
}

/**
 * 캔버스 크기가 바뀌었을 때(사용자가 직접 확대·이동해 둔 보기): 보던 가운데가 그대로 가운데에 오게 옮긴 뒤 한계 안으로 넣는다.
 * @param {View} view
 * @param {Stage} oldStage
 * @param {Stage} newStage
 * @returns {View}
 */
export function recenter(view, oldStage, newStage) {
  return clampView(
    { s: view.s, tx: view.tx + (newStage.w - oldStage.w) / 2, ty: view.ty + (newStage.h - oldStage.h) / 2 },
    newStage,
  )
}

/**
 * 화면의 점(CSS px) → 판의 점(bu).
 * @param {View} view
 * @param {number} x
 * @param {number} y
 * @returns {{ x: number, y: number }}
 */
export function toBoard(view, x, y) {
  return { x: (x - view.tx) / view.s, y: (y - view.ty) / view.s }
}

/**
 * 판의 점(bu) → 화면의 점(CSS px).
 * @param {View} view
 * @param {number} x
 * @param {number} y
 * @returns {{ x: number, y: number }}
 */
export function toCss(view, x, y) {
  return { x: x * view.s + view.tx, y: y * view.s + view.ty }
}

/**
 * 지금 캔버스에 보이는 판의 사각형 (bu). 판 밖으로 나갈 수 있다.
 * @param {View} view
 * @param {Stage} stage
 * @returns {Rect}
 */
export function visibleRect(view, stage) {
  // 0 - tx: tx가 0일 때 -0이 나오지 않게 한다
  return { x: (0 - view.tx) / view.s, y: (0 - view.ty) / view.s, w: stage.w / view.s, h: stage.h / view.s }
}

/**
 * 손가락들의 중심과 벌어진 정도. d는 중심까지의 평균 거리라서 손가락이 2개든 3개든 쓸 수 있다(1개면 0).
 * @param {ArrayLike<{ x: number, y: number }>} points 하나 이상. 비어 있으면 결과가 NaN이다
 * @returns {{ cx: number, cy: number, d: number }}
 */
export function centroidAndSpread(points) {
  const n = points.length
  let cx = 0
  let cy = 0
  for (let i = 0; i < n; i++) {
    cx += points[i].x
    cy += points[i].y
  }
  cx /= n
  cy /= n
  let d = 0
  for (let i = 0; i < n; i++) d += Math.hypot(points[i].x - cx, points[i].y - cy)
  return { cx, cy, d: d / n }
}

/**
 * 손가락 제스처 한 걸음: base(직전)에서 cur(지금)로. base의 중심 아래에 있던 판의 점이 cur의 중심 아래로 오고,
 * 배율은 벌어진 정도의 비만큼 바뀐다. 걸음마다 base = cur로 바꿔 가며 부르면 작은 걸음 여러 번이 큰 걸음 한 번과 같다.
 * 이동 한계는 여기서 보지 않는다(받은 쪽이 clampView를 적용한다).
 * @param {View} view
 * @param {{ cx: number, cy: number, d: number }} base
 * @param {{ cx: number, cy: number, d: number }} cur
 * @param {{ minScale?: number, maxScale?: number, allowZoom?: boolean }} [limits] allowZoom이 false면 이동만 한다
 * @returns {View}
 */
export function applyPanZoom(view, base, cur, limits) {
  // 한계를 주지 않으면 한계가 없는 것으로 본다 (이동만 할 때는 { allowZoom: false }만 넘어온다)
  const { minScale: lo = 0, maxScale: hi = Infinity, allowZoom = true } = limits || {}
  let k = 1
  // 손가락 하나(d = 0)이거나 거의 붙어 있으면 배율을 바꾸지 않는다 (0으로 나누지 않게)
  if (allowZoom && base.d > 1e-3 && cur.d > 1e-3) k = cur.d / base.d
  const s = Math.min(hi, Math.max(lo, view.s * k))
  k = s / view.s
  return { s, tx: cur.cx - k * (base.cx - view.tx), ty: cur.cy - k * (base.cy - view.ty) }
}

// 한 방향: 화면 위치 (a + t) × dpr 이 정수가 되게 t를 옮긴다
function snapAxis(a, t, dpr) {
  const px = (a + t) * dpr
  const target = Math.round(px)
  if (!(Math.abs(target - px) > SNAP_EPSILON)) return t // 이미 맞았다 (또는 숫자가 아니다)
  // 두 가지 길로 계산해 보고, (a + t) × dpr 을 다시 계산했을 때 정수에 더 가까운 쪽을 고른다
  const direct = target / dpr - a
  const stepped = t + (target - px) / dpr
  return Math.abs((a + direct) * dpr - target) <= Math.abs((a + stepped) * dpr - target) ? direct : stepped
}

/**
 * 보기를 기기 픽셀에 맞춘다: 판의 점 anchor가 화면에서 정수 기기 픽셀에 오게 tx, ty를 1 기기 px 미만으로 옮긴다.
 * 배율은 건드리지 않는다. 그리는 쪽은 페이지 그림의 왼쪽 위를 anchor로 넘겨서 그림이 픽셀에 딱 맞게 한다.
 *
 * 주의: 소수 계산이라 (anchor.x × s + tx) × dpr 이 "글자 그대로" 정수가 되지 않을 때가 있다(84.99999999999999 같은 값.
 * 오차는 1e-9 기기 px보다 훨씬 작다). 그리는 쪽은 이 값을 Math.round로 정수로 만들어야 한다. floor / ceil은 안 된다.
 * @param {View} view
 * @param {number} dpr 기기 px ÷ CSS px. 0보다 큰 수가 아니면 보기를 그대로 돌려준다
 * @param {{ x: number, y: number }} [anchor] bu. 기본은 판의 왼쪽 위
 * @returns {View}
 */
export function snapView(view, dpr, anchor = { x: 0, y: 0 }) {
  const { s, tx, ty } = view
  if (!(dpr > 0 && dpr < Infinity)) return { s, tx, ty }
  return { s, tx: snapAxis(anchor.x * s, tx, dpr), ty: snapAxis(anchor.y * s, ty, dpr) }
}

/**
 * "NN%" 표시에 쓸 숫자. 100 = 1 CSS px / bu. 10 이상은 정수, 그보다 작으면 소수 한 자리.
 * @param {View} view
 * @returns {number}
 */
export function scalePercent(view) {
  const percent = view.s * 100
  return percent >= 10 ? Math.round(percent) : Math.round(percent * 10) / 10
}

/**
 * 3번 "함께보기": 교사가 보고 있는 사각형(bu)이 내 캔버스에 모두 들어오게, 가운데에 놓는 보기.
 * 여백이 없고, 내 캔버스의 최소 배율보다 작아질 수 있다(교사 화면이 더 넓을 때). 최대 배율만 지킨다.
 * @param {Stage} stage
 * @param {Rect} rect bu
 * @returns {View}
 * @throws {RangeError} 캔버스 크기가 0이거나 사각형이 올바르지 않을 때
 */
export function followRect(stage, rect) {
  checkStage('followRect', stage)
  checkRect('followRect', rect)
  const s = Math.min(stage.w / rect.w, stage.h / rect.h, ZOOM.max)
  return {
    s,
    tx: stage.w / 2 - (rect.x + rect.w / 2) * s,
    ty: stage.h / 2 - (rect.y + rect.h / 2) * s,
  }
}
