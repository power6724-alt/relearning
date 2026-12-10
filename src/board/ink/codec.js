// 선 하나 ↔ 글자열 하나 (저장 형식 버전 1). 형식의 뜻과 정한 이유는 docs/board-design.md 4.1에 있다.
//
//   글자열 = 머리 9글자 + 점들
//   머리   = V K CCCC WW F
//     V     형식 버전 '1'
//     K     종류: 'p' 펜, 'h' 형광펜
//     CCCC  색 24비트 RGB (4글자, 큰 자리 먼저)
//     WW    굵기 gu (2글자, 큰 자리 먼저, 1~4095)
//     F     깃발 1글자: 비트0 = 점마다 필압 있음, 비트1~2 = 선 모양(0 실선, 1 점선, 2 파선). 값은 0~5만
//   점     = vlq(dx) vlq(dy) [P]   앞 점과의 차이(첫 점은 0,0과의 차이). P는 필압이 있을 때만 0~63 한 글자
//   vlq(n) = 지그재그(z = n<0 ? -2n-1 : 2n) 뒤, 낮은 5비트부터 한 글자씩. 뒤에 더 있으면 +32. 1~4글자
//
// 지켜야 하는 것
//   - 부호기는 받은 점을 하나도 빼지 않는다. 앞 점과 같은 자리의 점(dx = dy = 0)도 그대로 쓴다.
//     꺾인 모서리가 "같은 점 두 번"으로 저장되기 때문이다. 점을 줄이는 곳은 simplify.js 하나뿐이다.
//   - 부호기는 정수가 아니거나 범위를 벗어난 값을 받으면 오류를 낸다.
//     (조사 때의 코드는 그런 값을 받으면 글자열에 'undefined'라는 글자를 써 넣었다.)
//   - 길이 표시도 끝 표시도 없다. 그래서 쓰는 중인 선을 조각으로 보내도, 조각을 이어 붙이면 완성된 글자열과 같다.
//   - 복호기는 조금이라도 이상한 글자열을 거절한다. 3번부터는 반의 누구나 글자열을 저장할 수 있기 때문이다.
//     거절된 글자열은 부른 쪽(stroke.js의 strokeFromData)이 건너뛴다.
import { GRID_W, GRID_H, MAX_STROKE_CHARS } from '../config.js'

/** 글자 64개. 값 = 이 글자열에서의 자리(0~63). 글자순 = 값순이고, RTDB 키와 JSON에 그대로 쓸 수 있다. */
export const ALPHABET = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz'
export const CODEC_VERSION = '1'
export const HEADER_LENGTH = 9
/** 굵기(WW 두 글자)에 담을 수 있는 가장 큰 값 (gu) */
export const MAX_WIDTH_GU = 4095
/**
 * 보안 규칙에 넣을 정규식과 같은 식: 버전, 종류, 색·굵기 6글자, 깃발 0~5, 점 글자 2~3990개.
 * 통과했다고 다 읽을 수 있는 것은 아니다(좌표 범위 같은 것은 decodeStroke가 본다).
 */
export const STROKE_PATTERN = /^1[ph][-0-9A-Z_a-z]{6}[-0-4][-0-9A-Z_a-z]{2,3990}$/

// STROKE_PATTERN이 받아 주는 점 글자 수의 상한. encodeStroke는 이보다 긴 글자열을 만들지 않는다.
const MAX_POINT_CHARS = 3990
const MAX_COLOR = 0xffffff
const MAX_PRESSURE = 63
const MAX_DASH = 2

// 글자 → 값 (64글자 밖의 글자는 -1)
const DIGIT = new Int8Array(128).fill(-1)
for (let i = 0; i < 64; i++) DIGIT[ALPHABET.charCodeAt(i)] = i

/**
 * @typedef {Object} StrokeStyle  선의 모양 (머리 9글자에 담기는 것)
 * @property {'p'|'h'} kind       'p' 펜, 'h' 형광펜
 * @property {number} color       0xRRGGBB
 * @property {number} width       굵기 gu (1..4095)
 * @property {0|1|2} dash         0 실선, 1 점선, 2 파선
 * @property {boolean} pressure   점마다 필압이 있는가
 */

// ── 부호기 ─────────────────────────────────────────────────────────────────

// 오류 문구에 값을 안전하게 넣는다 (Symbol 같은 값은 글자로 바꾸다가 또 오류가 난다)
function show(value) {
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return JSON.stringify(value.length > 20 ? `${value.slice(0, 20)}…` : value)
  return value === null ? 'null' : typeof value
}

// 정수이고 min..max 안인지 본다. 아니면 오류 (정수가 아님 → TypeError, 범위 밖 → RangeError)
function checkInt(name, value, min, max) {
  if (!Number.isInteger(value)) throw new TypeError(`선 부호기: ${name}은(는) 정수여야 합니다 (받은 값: ${show(value)})`)
  if (value < min || value > max) {
    throw new RangeError(`선 부호기: ${name}은(는) ${min}~${max} 사이여야 합니다 (받은 값: ${value})`)
  }
}

// 부호 있는 정수 → 1~4글자. 좌표 범위 검사를 지난 값만 오므로 |n| ≤ 61440이고 z는 17비트에 들어간다.
function vlq(n) {
  let z = n < 0 ? -2 * n - 1 : 2 * n
  let s = ''
  while (z > 31) {
    s += ALPHABET[32 + (z & 31)]
    z >>>= 5
  }
  return s + ALPHABET[z]
}

/**
 * 선 모양을 머리 9글자로 바꾼다.
 * @param {StrokeStyle} style
 * @returns {string} 9글자
 * @throws {TypeError} 값의 종류가 틀리거나 정수가 아닐 때
 * @throws {RangeError} 값이 범위를 벗어났을 때
 */
export function encodeHeader(style) {
  if (style === null || typeof style !== 'object') {
    throw new TypeError(`선 부호기: style은 객체여야 합니다 (받은 값: ${show(style)})`)
  }
  const { kind, color, width, dash, pressure } = style
  if (typeof kind !== 'string') throw new TypeError(`선 부호기: kind는 글자여야 합니다 (받은 값: ${show(kind)})`)
  if (kind !== 'p' && kind !== 'h') throw new RangeError(`선 부호기: kind는 'p' 또는 'h'여야 합니다 (받은 값: ${show(kind)})`)
  checkInt('color', color, 0, MAX_COLOR)
  checkInt('width', width, 1, MAX_WIDTH_GU)
  checkInt('dash', dash, 0, MAX_DASH)
  if (typeof pressure !== 'boolean') {
    throw new TypeError(`선 부호기: pressure는 true 또는 false여야 합니다 (받은 값: ${show(pressure)})`)
  }
  return (
    CODEC_VERSION +
    kind +
    ALPHABET[color >>> 18] +
    ALPHABET[(color >>> 12) & 63] +
    ALPHABET[(color >>> 6) & 63] +
    ALPHABET[color & 63] +
    ALPHABET[width >>> 6] +
    ALPHABET[width & 63] +
    ALPHABET[(pressure ? 1 : 0) | (dash << 1)]
  )
}

/**
 * 점을 하나씩 받아 글자열을 만드는 부호기. 점을 절대 빼지 않는다.
 * 3번에서 쓰는 중인 선을 조각으로 보낼 때는 add()를 하다가 가끔 take()를 부른다.
 */
export class StrokeEncoder {
  /** @param {StrokeStyle} style 잘못된 값이면 encodeHeader와 같은 오류 */
  constructor(style) {
    this._pending = encodeHeader(style)
    this._pressure = style.pressure
    this._x = 0
    this._y = 0
    this._count = 0
    this._length = HEADER_LENGTH
  }

  /** 지금까지 더한 점의 수 (add()를 부른 횟수) */
  get count() {
    return this._count
  }

  /** 지금까지 만든 글자 수 (머리 9글자 포함, take()로 가져간 것도 포함). MAX_STROKE_CHARS를 넘기 전에 선을 나누는 데 쓴다. */
  get length() {
    return this._length
  }

  /**
   * 점 하나를 더한다. 앞 점과 같은 자리여도 언제나 점 하나를 쓴다.
   * 오류가 나면 아무것도 바뀌지 않는다.
   * @param {number} x 정수 0..GRID_W (gu)
   * @param {number} y 정수 0..GRID_H (gu)
   * @param {number} [p63] 정수 0..63. 필압 없는 선에서는 보지 않는다
   * @throws {TypeError} 정수가 아닐 때
   * @throws {RangeError} 범위를 벗어났을 때
   */
  add(x, y, p63 = 0) {
    // 검사를 모두 마친 뒤에 쓴다. 문구는 오류가 날 때만 만든다(점마다 불리는 함수라서).
    if (!Number.isInteger(x) || x < 0 || x > GRID_W) checkInt(`${this._count + 1}번째 점의 x`, x, 0, GRID_W)
    if (!Number.isInteger(y) || y < 0 || y > GRID_H) checkInt(`${this._count + 1}번째 점의 y`, y, 0, GRID_H)
    let chars = vlq(x - this._x) + vlq(y - this._y)
    if (this._pressure) {
      if (!Number.isInteger(p63) || p63 < 0 || p63 > MAX_PRESSURE) {
        checkInt(`${this._count + 1}번째 점의 필압(p63)`, p63, 0, MAX_PRESSURE)
      }
      chars += ALPHABET[p63]
    }
    this._pending += chars
    this._length += chars.length
    this._x = x
    this._y = y
    this._count += 1
  }

  /**
   * 지난 take() 뒤에 생긴 글자들을 가져간다. 첫 take()는 머리 9글자로 시작한다.
   * 가져간 조각을 차례로 이어 붙이면 encodeStroke의 결과와 같다.
   * @returns {string}
   */
  take() {
    const chunk = this._pending
    this._pending = ''
    return chunk
  }
}

/**
 * 선 하나를 한 번에 글자열로 바꾼다.
 * @param {StrokeStyle} style
 * @param {ArrayLike<number>} pts [x, y, p, ...] x·y는 gu 정수, p는 0..1 (필압 없는 선은 p를 보지 않는다)
 * @param {number} n 점 개수 (1 이상)
 * @returns {string} decodeStroke가 읽을 수 있고 STROKE_PATTERN에 맞는 글자열
 * @throws {TypeError} 값의 종류가 틀리거나 정수가 아닐 때
 * @throws {RangeError} 값이 범위를 벗어났을 때, 점이 없을 때, 글자열이 저장할 수 있는 길이를 넘을 때
 */
export function encodeStroke(style, pts, n) {
  const encoder = new StrokeEncoder(style)
  if (pts === null || typeof pts !== 'object' || typeof pts.length !== 'number') {
    throw new TypeError(`선 부호기: pts는 숫자 배열이어야 합니다 (받은 값: ${show(pts)})`)
  }
  if (!Number.isInteger(n)) throw new TypeError(`선 부호기: 점 개수(n)는 정수여야 합니다 (받은 값: ${show(n)})`)
  if (n < 1) throw new RangeError(`선 부호기: 점이 하나도 없는 선은 저장할 수 없습니다 (n = ${n})`)
  if (pts.length < n * 3) {
    throw new RangeError(`선 부호기: 점 ${n}개에는 숫자 ${n * 3}개가 필요한데 pts에는 ${pts.length}개뿐입니다`)
  }
  const hasPressure = style.pressure
  for (let i = 0, a = 0; i < n; i++, a += 3) {
    let p63 = 0
    if (hasPressure) {
      const p = pts[a + 2]
      if (typeof p !== 'number') {
        throw new TypeError(`선 부호기: ${i + 1}번째 점의 필압은 숫자여야 합니다 (받은 값: ${show(p)})`)
      }
      p63 = Math.round(p * MAX_PRESSURE)
    }
    encoder.add(pts[a], pts[a + 1], p63)
  }
  // 이보다 길면 복호기와 보안 규칙이 거절해서, 쓴 선이 조용히 사라진다. 그 전에 여기서 알린다.
  const pointChars = encoder.length - HEADER_LENGTH
  if (pointChars > MAX_POINT_CHARS) {
    throw new RangeError(
      `선 부호기: 선이 너무 깁니다 (점 글자 ${pointChars}개 > ${MAX_POINT_CHARS}개). 조절점 400개쯤에서 선을 나눠야 합니다`,
    )
  }
  return encoder.take()
}

// ── 복호기 ─────────────────────────────────────────────────────────────────

const UNREADABLE = '선 글자열을 읽을 수 없습니다: '

function digitAt(str, i) {
  const code = str.charCodeAt(i)
  const d = code < 128 ? DIGIT[code] : -1
  if (d < 0) throw new Error(`${UNREADABLE}${i + 1}번째 글자 ${show(str[i])}은(는) 쓸 수 없는 글자입니다`)
  return d
}

/**
 * 글자열의 머리 9글자를 선 모양으로 푼다. 뒤에 점이 붙어 있어도 된다.
 * @param {string} str
 * @returns {StrokeStyle}
 * @throws {Error} 모르는 버전·종류, 64글자 밖의 글자, 깃발 값 6 이상, 굵기 0, 9글자보다 짧을 때
 */
export function decodeHeader(str) {
  if (typeof str !== 'string') throw new TypeError(`${UNREADABLE}글자열이 아닙니다 (받은 값: ${show(str)})`)
  if (str.length < HEADER_LENGTH) {
    throw new Error(`${UNREADABLE}머리 ${HEADER_LENGTH}글자가 다 있지 않습니다 (${str.length}글자)`)
  }
  if (str[0] !== CODEC_VERSION) throw new Error(`${UNREADABLE}모르는 형식 버전 ${show(str[0])}`)
  const kind = str[1]
  if (kind !== 'p' && kind !== 'h') throw new Error(`${UNREADABLE}모르는 선 종류 ${show(kind)}`)
  const color = ((digitAt(str, 2) * 64 + digitAt(str, 3)) * 64 + digitAt(str, 4)) * 64 + digitAt(str, 5)
  const width = digitAt(str, 6) * 64 + digitAt(str, 7)
  const flags = digitAt(str, 8)
  // 깃발의 남은 비트와 선 모양 3은 나중에 형식을 넓힐 자리다. 모르는 값이면 잘못 읽지 말고 건너뛰어야 한다.
  if (flags > 5) throw new Error(`${UNREADABLE}모르는 깃발 값 ${flags}`)
  if (width === 0) throw new Error(`${UNREADABLE}굵기가 0입니다`)
  return { kind, color, width, dash: flags >> 1, pressure: (flags & 1) === 1 }
}

/**
 * 조각으로 오는 글자열을 푸는 복호기. 조각이 어디서 잘려도 된다(머리 안, 숫자 안, 필압 글자 앞).
 * 오류가 한 번 나면 그 복호기는 더 쓸 수 없다(그 뒤의 feed()도 같은 오류를 낸다).
 */
export class StrokeDecoder {
  constructor() {
    /** @type {StrokeStyle | null} 머리 9글자를 다 받기 전에는 null */
    this.style = null
    /** @type {number[]} 다 받은 점들 [x, y, p63, ...]. p63은 0..63 그대로, 필압 없는 선은 0 */
    this.points = []
    this._head = '' // 아직 9글자가 안 된 머리
    this._fed = 0 // 지금까지 받은 글자 수
    this._x = 0 // 마지막으로 다 받은 점
    this._y = 0
    this._nx = 0 // 받고 있는 점의 x (dx를 다 읽은 뒤)
    this._ny = 0
    this._stage = 0 // 받고 있는 점에서 지금 읽는 것: 0 = dx, 1 = dy, 2 = 필압
    this._z = 0 // 읽고 있는 숫자(vlq)의 지금까지 값
    this._shift = 0 // 그 숫자에서 읽은 글자 수 × 5
    this._error = null
  }

  /** 지금까지 다 받은 점의 수 */
  get count() {
    return this.points.length / 3
  }

  _fail(error) {
    this._error = error
    return error
  }

  /**
   * 다음 조각을 넣는다.
   * @param {string} chunk
   * @returns {number} 이 조각으로 완성된 점의 수
   * @throws {Error} 4.1의 거절 조건 (끝이 잘린 것은 조각만 봐서는 알 수 없으므로 decodeStroke가 본다)
   */
  feed(chunk) {
    if (this._error) throw this._error
    if (typeof chunk !== 'string') throw this._fail(new TypeError(`${UNREADABLE}글자열이 아닙니다 (받은 값: ${show(chunk)})`))
    const base = this._fed // 이 조각의 첫 글자가 전체에서 몇 번째인가 (오류 문구용)
    const n = chunk.length
    this._fed = base + n
    if (this._fed > MAX_STROKE_CHARS) {
      throw this._fail(new Error(`${UNREADABLE}너무 깁니다 (${this._fed}글자 > ${MAX_STROKE_CHARS}글자)`))
    }
    let i = 0
    if (this.style === null) {
      const need = HEADER_LENGTH - this._head.length
      if (n < need) {
        this._head += chunk
        return 0
      }
      this._head += chunk.slice(0, need)
      i = need
      try {
        this.style = decodeHeader(this._head)
      } catch (error) {
        throw this._fail(error)
      }
    }
    const hasPressure = this.style.pressure
    const points = this.points
    let x = this._x
    let y = this._y
    let nx = this._nx
    let ny = this._ny
    let stage = this._stage
    let z = this._z
    let shift = this._shift
    let added = 0
    for (; i < n; i++) {
      const code = chunk.charCodeAt(i)
      const d = code < 128 ? DIGIT[code] : -1
      if (d < 0) {
        throw this._fail(new Error(`${UNREADABLE}${base + i + 1}번째 글자 ${show(chunk[i])}은(는) 쓸 수 없는 글자입니다`))
      }
      if (stage === 2) {
        // 필압 한 글자로 점이 끝난다
        x = nx
        y = ny
        points.push(x, y, d)
        added++
        stage = 0
        continue
      }
      z |= (d & 31) << shift
      if (d > 31) {
        // 뒤에 글자가 더 있다. 판 안의 좌표 차이는 4글자면 되므로, 4번째 글자가 "더 있음"이면 틀린 글자열이다.
        shift += 5
        if (shift > 15) {
          throw this._fail(new Error(`${UNREADABLE}${base + i + 1}번째 글자에서 숫자가 5글자째로 이어집니다`))
        }
        continue
      }
      const delta = z & 1 ? -((z + 1) >>> 1) : z >>> 1
      z = 0
      shift = 0
      if (stage === 0) {
        nx = x + delta
        if (nx < 0 || nx > GRID_W) {
          throw this._fail(new Error(`${UNREADABLE}${points.length / 3 + 1}번째 점의 x(${nx})가 판 밖입니다 (0~${GRID_W})`))
        }
        stage = 1
        continue
      }
      ny = y + delta
      if (ny < 0 || ny > GRID_H) {
        throw this._fail(new Error(`${UNREADABLE}${points.length / 3 + 1}번째 점의 y(${ny})가 판 밖입니다 (0~${GRID_H})`))
      }
      if (hasPressure) {
        stage = 2
        continue
      }
      x = nx
      y = ny
      points.push(x, y, 0)
      added++
      stage = 0
    }
    this._x = x
    this._y = y
    this._nx = nx
    this._ny = ny
    this._stage = stage
    this._z = z
    this._shift = shift
    return added
  }
}

/**
 * 완성된 글자열 하나를 푼다.
 * @param {string} str
 * @returns {{ style: StrokeStyle, pts: number[], n: number }} pts = [x, y, p, ...], p = 글자값 / 63 (필압 없는 선은 모두 0.5)
 * @throws {Error} 4.1의 거절 조건: 모르는 버전·종류, 깃발 값 6 이상, 64글자 밖의 글자, 5글자째로 이어지는 숫자,
 *   판 밖의 좌표, 굵기 0, 점 0개, 끝이 점 중간에서 잘림, MAX_STROKE_CHARS보다 긺
 */
export function decodeStroke(str) {
  if (typeof str !== 'string') throw new TypeError(`${UNREADABLE}글자열이 아닙니다 (받은 값: ${show(str)})`)
  const decoder = new StrokeDecoder()
  decoder.feed(str)
  const style = decoder.style
  if (style === null) throw new Error(`${UNREADABLE}머리 ${HEADER_LENGTH}글자가 다 있지 않습니다 (${str.length}글자)`)
  if (decoder._stage !== 0 || decoder._shift !== 0) throw new Error(`${UNREADABLE}끝이 점 중간에서 잘렸습니다`)
  const pts = decoder.points
  const n = pts.length / 3
  if (n === 0) throw new Error(`${UNREADABLE}점이 하나도 없습니다`)
  if (style.pressure) {
    for (let i = 2; i < pts.length; i += 3) pts[i] /= MAX_PRESSURE
  } else {
    for (let i = 2; i < pts.length; i += 3) pts[i] = 0.5
  }
  return { style, pts, n }
}
