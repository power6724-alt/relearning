// 기억 속의 선(Stroke) 만들기·읽기와, 선을 쓰고 그릴 때 필요한 작은 계산들 (docs/board-design.md 4.2, 8.1).
//
// 지켜야 하는 것
//   - "먼저 격자에 맞추고, 그다음에 줄인다." 펜에서 온 점은 모두 quantizePoint·quantizePressure를 거친 뒤에
//     점 줄이기(simplify.js)로 간다. 그래야 화면에 그린 숫자와 저장한 숫자가 하나도 다르지 않다.
//   - Stroke는 만든 뒤에 바꾸지 않고, 아무것도 덧붙이지 않는다(Path2D는 render/strokePaths.js의 WeakMap에 둔다).
//   - createStroke와 strokeFromData는 같은 길(글자열 → 선)로 선을 만든다.
//     그래서 내 화면의 선과, 저장했다가 다른 화면에서 읽은 선이 숫자 하나까지 같다.
//   - 이 파일은 화면(DOM)을 모른다. 윤곽은 moveTo / lineTo / arc / closePath를 가진 객체에 써 넣는다.
//
// 선 하나를 쓰는 흐름 (엔진이 하는 일)
//   펜을 댈 때   tol = simplifyTolerance(굵기, 배율),  줄이기 = new StreamSimplifier(tol, 굵기 × INK.storeThinning)
//   점마다       [x, y] = quantizePoint(bu.x, bu.y),  p = quantizePressure(기기 필압, 필압을 쓰는 선인가)  →  줄이기.add(x, y, p)
//   프레임마다   buildStrokePath({ kind, width, dash, pressure, pts, n }, new Path2D())
//                (pts = 줄이기.out 뒤에 줄이기.head()를 붙인 것. head()가 null이면 out 그대로)
//   펜을 뗄 때   { pts, n } = 줄이기.finish()  →  createStroke(id, style, pts, n)  →  저장소에는 stroke.data를 넣는다
//   읽을 때      strokeFromData(id, data)  (store/scene.js)
import { GRID, GRID_W, GRID_H, INK, DASH_PATTERNS } from '../config.js'
import { MAX_WIDTH_GU, encodeStroke, decodeStroke } from './codec.js'
import { strokeSamples, addOutline, addDashedOutline, strokeBounds } from './outline.js'

/**
 * @typedef {Object} Stroke   기억 속의 선. 만든 뒤에는 바꾸지 않는다(객체가 얼려 있다)
 * @property {string} id        선 ID (ids.js)
 * @property {'p'|'h'} kind     'p' 펜, 'h' 형광펜
 * @property {number} color     0xRRGGBB
 * @property {number} width     굵기 gu
 * @property {0|1|2} dash       0 실선, 1 점선, 2 파선
 * @property {boolean} pressure 점마다 필압이 있는가 (펜으로 쓴 펜 선만 true)
 * @property {number[]} pts     [x0, y0, p0, x1, y1, p1, ...] x·y는 gu 정수, p는 k/63 (필압 없으면 0.5)
 * @property {number} n         점 개수
 * @property {number[]} bounds  [minX, minY, maxX, maxY] gu, 굵기 포함
 * @property {string} data      저장 형식(codec.js)의 글자열
 */
/**
 * @typedef {Object} StrokeShape  그리는 데 필요한 칸만. 쓰는 중인 선도 이 모양이다
 * @property {'p'|'h'} kind
 * @property {number} width     굵기 gu
 * @property {0|1|2} dash
 * @property {boolean} pressure
 * @property {ArrayLike<number>} pts  [x, y, p, ...] gu
 * @property {number} n
 */

// ── 격자에 맞추기 ──────────────────────────────────────────────────────────

// bu → gu 정수, 0..max 안으로. !(g > 0)은 음수와 -0, 숫자가 아닌 값(NaN)을 모두 0으로 만든다.
function snap(bu, max) {
  const g = Math.round(bu * GRID)
  return !(g > 0) ? 0 : g > max ? max : g
}

/**
 * 판 좌표(bu)를 저장하는 격자(gu 정수)에 맞추고, 판 밖이면 가장자리로 잘라 넣는다.
 * 돌려주는 값은 언제나 부호기(codec.js)가 받는 값이다(숫자가 아닌 값은 0이 된다).
 * @param {number} xBu
 * @param {number} yBu
 * @returns {[number, number]} [xGu, yGu] x는 0..61440, y는 0..34560
 */
export function quantizePoint(xBu, yBu) {
  return [snap(xBu, GRID_W), snap(yBu, GRID_H)]
}

/**
 * 기기가 준 필압(0..1)을 저장하는 64단계에 맞춘다. 기기마다 다른 필압 범위를 "보통 0.5"로 맞추는 자리다.
 * @param {number} raw 기기 필압 그대로 (PointerEvent.pressure)
 * @param {boolean} hasPressure 필압을 쓰는 선인가 (펜으로 쓰는 펜 선만 true. 마우스·손가락·형광펜은 false)
 * @returns {number} k / 63 (k = 0..63). 필압을 쓰지 않는 선은 언제나 0.5
 */
export function quantizePressure(raw, hasPressure) {
  if (!hasPressure) return 0.5
  const v = raw * INK.pressureGain
  const p = !(v > 0) ? 0 : v > 1 ? 1 : v
  return Math.round(p * 63) / 63
}

// ── 허용 오차 ──────────────────────────────────────────────────────────────

/**
 * 쓰면서 점을 줄일 때의 허용 오차: max(화면 0.15px, 굵기의 3%, 1 gu).
 * 마지막 1 gu는 격자 반올림보다 작아지지 않게 하는 바닥이다.
 * @param {number} widthGu 굵기 gu
 * @param {number} viewScale 펜을 댄 순간의 배율 (CSS px / bu)
 * @returns {number} gu
 */
export function simplifyTolerance(widthGu, viewScale) {
  // 배율은 늘 0보다 크다. 그렇지 않은 값이 오면(오차가 끝없이 커져 글씨가 뭉개지지 않게) 100%로 본다.
  const scale = viewScale > 0 && viewScale < Infinity ? viewScale : 1
  const width = widthGu > 0 ? widthGu : 0
  return Math.max((INK.simplifyTolPx / scale) * GRID, INK.simplifyTolWidthRatio * width, INK.simplifyTolMinGu)
}

/**
 * 곡선을 꺾은선으로 펼 때의 허용 오차: max(0.75 gu, 굵기의 1%).
 * @param {number} widthGu 굵기 gu
 * @returns {number} gu
 */
export function flattenTolerance(widthGu) {
  const width = widthGu > 0 ? widthGu : 0
  return Math.max(INK.flattenTolGu, INK.flattenTolWidthRatio * width)
}

// ── 필압에 따른 굵기 변화 (화면용) ─────────────────────────────────────────

// 화면에 그릴 때만 쓰는 값이다. bounds와 지우개 판정은 상수 INK.penThinning을, 점 줄이기는 INK.storeThinning을 쓴다
// (그래서 이 값을 바꿔도 저장되는 것과 지워지는 범위는 달라지지 않는다).
// 모듈 전체에 하나뿐인 값인 것은 일부러다: 점검용 숫자판에서 "필압 반영 켬 / 끔"을 태블릿에서 바로 비교한다.
let penThinning = INK.penThinning

/**
 * 화면에 그릴 때 필압을 굵기에 얼마나 반영할지 바꾼다. 0이면 굵기가 일정하다.
 * 바꾼 뒤에는 부른 쪽이 윤곽 캐시(render/strokePaths.js)를 비우고 다시 그려야 한다.
 * @param {number} value 0 ~ INK.penThinning. 밖의 값은 그 안으로 자른다
 *   (bounds는 INK.penThinning으로 계산해 두므로, 그보다 크면 윤곽이 bounds 밖으로 나간다)
 * @throws {TypeError} 숫자가 아닐 때
 */
export function setPenThinning(value) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new TypeError(`setPenThinning: 숫자를 넣어야 합니다 (받은 값: ${String(value)})`)
  }
  // !(value > 0)은 음수와 -0을 0으로 만든다
  penThinning = !(value > 0) ? 0 : value > INK.penThinning ? INK.penThinning : value
}

/**
 * 지금의 화면용 필압 반영 정도 (setPenThinning으로 바꾼 값. 처음에는 INK.penThinning).
 * @returns {number}
 */
export function getPenThinning() {
  return penThinning
}

/**
 * 이 선을 화면에 그릴 때의 굵기 변화 정도. 필압이 있는 선만 변한다.
 * @param {{ pressure: boolean }} shape
 * @returns {number} 필압 있는 선은 지금의 화면용 값, 나머지는 0
 */
export function strokeThinning(shape) {
  return shape.pressure ? penThinning : 0
}

// ── Stroke 만들기·읽기 ─────────────────────────────────────────────────────

// 풀어낸 글자열로 Stroke를 만든다. createStroke와 strokeFromData가 모두 이 길로 온다.
function buildStroke(id, decoded, data) {
  const { style, pts, n } = decoded
  return Object.freeze({
    id,
    kind: style.kind,
    color: style.color,
    width: style.width,
    dash: style.dash,
    pressure: style.pressure,
    pts,
    n,
    // 화면용 값(setPenThinning)이 아니라 상수로 계산한다. 화면용 값은 이보다 클 수 없으므로 늘 윤곽을 덮는다.
    bounds: strokeBounds(pts, n, style.width, style.pressure ? INK.penThinning : 0),
    data,
  })
}

/**
 * 방금 쓴 선을 Stroke로 만든다. data(저장할 글자열)와 bounds를 채운다.
 * pts는 복사한다. 복사하면서 저장되는 값으로 맞춘다: 필압 있는 선의 p는 가장 가까운 k/63, 필압 없는 선의 p는 0.5.
 * (quantizePoint·quantizePressure를 거친 점이면 하나도 달라지지 않는다.)
 * @param {string} id 선 ID
 * @param {import('./codec.js').StrokeStyle} style { kind, color, width (gu), dash, pressure }
 * @param {ArrayLike<number>} pts [x, y, p, ...] x·y는 gu 정수, p는 0..1
 * @param {number} n 점 개수 (1 이상)
 * @returns {Stroke} strokeFromData(id, stroke.data)와 모든 칸이 같다
 * @throws {TypeError|RangeError} 부호기(codec.js)가 내는 오류 그대로: 정수가 아닌 좌표, 판 밖의 좌표, 점 0개 등
 */
export function createStroke(id, style, pts, n) {
  if (typeof id !== 'string' || id === '') {
    throw new TypeError(`createStroke: 선 ID는 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${typeof id})`)
  }
  const data = encodeStroke(style, pts, n)
  return buildStroke(id, decodeStroke(data), data)
}

/**
 * 저장된 글자열을 Stroke로 푼다.
 * 읽지 못하는 글자열(모르는 버전, 망가진 글자열)은 오류를 내지 않고 null을 돌려준다.
 * 선 하나 때문에 페이지 전체가 안 열리면 안 되기 때문이다. 부른 쪽(scene.js)이 건너뛴다.
 * @param {string} id 선 ID
 * @param {string} data 저장 형식의 글자열
 * @returns {Stroke | null} data 칸에는 받은 글자열을 그대로 둔다
 */
export function strokeFromData(id, data) {
  if (typeof id !== 'string' || id === '') return null
  let decoded
  try {
    decoded = decodeStroke(data)
  } catch {
    return null
  }
  return buildStroke(id, decoded, data)
}

// ── 윤곽 만들기 ────────────────────────────────────────────────────────────

// strokeSamples가 채우는 임시 배열. 쓰는 중인 선은 프레임마다 윤곽을 다시 만들므로 매번 새로 만들지 않는다.
const scratch = []

/**
 * 선의 윤곽을 path에 써 넣는다(gu 좌표). 실선, 점선, 파선, 톡 찍은 점을 모두 다룬다.
 * 한 번에 칠하면(fill, 기본 nonzero 규칙) 선 하나가 된다.
 * shape에서는 width, dash, pressure, pts, n만 읽고 아무것도 써 넣지 않는다.
 * 그래서 쓰는 중인 선(id·data·bounds가 없는 것)도 그대로 넣을 수 있다.
 * @template T
 * @param {StrokeShape} shape Stroke 또는 쓰는 중인 선
 * @param {T} path moveTo / lineTo / arc / closePath를 가진 객체 (Path2D, 캔버스 컨텍스트, 시험용 가짜)
 * @returns {T} 받은 path 그대로
 */
export function buildStrokePath(shape, path) {
  const { width, pts, n } = shape
  // 점이 없거나 굵기가 없는 것은 그리지 않는다(프레임마다 불리므로, 값이 이상해도 오류로 그리기를 멈추지 않는다)
  if (!(n > 0) || !(width > 0)) return path
  const tol = flattenTolerance(width)
  scratch.length = 0
  const samples = strokeSamples(pts, n, width, strokeThinning(shape), tol, scratch)
  const pattern = DASH_PATTERNS[shape.dash]
  // 톡 찍은 점(표본이 하나)은 선 모양과 상관없이 둥근 점 하나로 그린다
  if (!pattern || samples.length <= 3) addOutline(path, samples, tol)
  else addDashedOutline(path, samples, tol, pattern.map((k) => k * width))
  return path
}

// ── 색과 굵기 ──────────────────────────────────────────────────────────────

/**
 * 선의 색을 캔버스에 넣을 글자열로.
 * @param {{ color: number }} stroke
 * @returns {string} '#rrggbb' (소문자)
 */
export function strokeCssColor(stroke) {
  return `#${(stroke.color & 0xffffff).toString(16).padStart(6, '0')}`
}

/**
 * 선을 칠할 때의 투명도. 형광펜은 반투명, 펜은 불투명.
 * @param {{ kind: 'p'|'h' }} stroke
 * @returns {number} 형광펜 INK.highlighterAlpha, 펜 1
 */
export function strokeAlpha(stroke) {
  return stroke.kind === 'h' ? INK.highlighterAlpha : 1
}

const CSS_COLOR = /^#[0-9a-fA-F]{6}$/

/**
 * '#RRGGBB' 글자열을 저장하는 색 값으로.
 * @param {string} css '#' + 16진수 6글자 (대문자·소문자 모두)
 * @returns {number} 0xRRGGBB
 * @throws {TypeError} 글자열이 아닐 때
 * @throws {RangeError} '#RRGGBB' 모양이 아닐 때 ('#FFF', 'red', 'rgb(...)' 등)
 */
export function parseCssColor(css) {
  if (typeof css !== 'string') throw new TypeError(`parseCssColor: 글자열을 넣어야 합니다 (받은 값: ${typeof css})`)
  if (!CSS_COLOR.test(css)) {
    throw new RangeError(`parseCssColor: '#RRGGBB' 모양이어야 합니다 (받은 값: ${JSON.stringify(css.slice(0, 20))})`)
  }
  return parseInt(css.slice(1), 16)
}

/**
 * 펜 굵기(bu, 화면에 보이는 "1.5")를 저장하는 굵기(gu 정수)로. 1.5 → 48.
 * 저장할 수 있는 범위(1 ~ 4095 gu) 밖이면 그 안으로 자른다.
 * @param {number} widthBu
 * @returns {number} gu 정수 1..4095
 * @throws {TypeError} 숫자가 아닐 때
 */
export function widthToGu(widthBu) {
  if (typeof widthBu !== 'number' || !Number.isFinite(widthBu)) {
    throw new TypeError(`widthToGu: 굵기는 숫자여야 합니다 (받은 값: ${String(widthBu)})`)
  }
  const gu = Math.round(widthBu * GRID)
  return gu < 1 ? 1 : gu > MAX_WIDTH_GU ? MAX_WIDTH_GU : gu
}
