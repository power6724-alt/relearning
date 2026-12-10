// 선 글자열 부호기·복호기 시험 (docs/board-design.md 4.1).
// 시험 안에 형식 설명서를 보고 따로 짠 "기준 부호기"가 있다. 모듈의 결과를 그것과 글자 하나까지 맞춰 본다.
// (부호기와 복호기를 서로만 맞춰 보면, 둘이 똑같이 틀려도 통과해 버린다.)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  ALPHABET,
  CODEC_VERSION,
  HEADER_LENGTH,
  MAX_WIDTH_GU,
  STROKE_PATTERN,
  encodeHeader,
  decodeHeader,
  StrokeEncoder,
  StrokeDecoder,
  encodeStroke,
  decodeStroke,
} from '../../src/board/ink/codec.js'
import { GRID_W, GRID_H, MAX_STROKE_CHARS, INK } from '../../src/board/config.js'

// ── 도구 ───────────────────────────────────────────────────────────────────

let checks = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  checks++
}
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
const throws = (fn, expected, msg) => {
  assert.throws(fn, expected, msg)
  checks++
}
after(() => console.log(`ink-codec: 확인 ${checks}건`))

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
const int = (rand, min, max) => min + Math.floor(rand() * (max - min + 1))
const clamp = (v, min, max) => (v < min ? min : v > max ? max : v)

// 기준 부호기: 4.1의 글을 그대로 옮긴 것 (모듈과 다른 방식으로 계산한다)
function refVlq(n) {
  let z = n < 0 ? -2 * n - 1 : 2 * n
  let s = ''
  do {
    let d = z % 32
    z = (z - d) / 32
    if (z > 0) d += 32
    s += ALPHABET[d]
  } while (z > 0)
  return s
}
function refFixed(n, width) {
  let s = ''
  for (let i = 0; i < width; i++) {
    s = ALPHABET[n % 64] + s
    n = Math.floor(n / 64)
  }
  return s
}
function refHeader(style) {
  return '1' + style.kind + refFixed(style.color, 4) + refFixed(style.width, 2) + ALPHABET[(style.pressure ? 1 : 0) + 2 * style.dash]
}
function refEncode(style, pts, n) {
  let s = refHeader(style)
  let x = 0
  let y = 0
  for (let i = 0; i < n; i++) {
    s += refVlq(pts[i * 3] - x) + refVlq(pts[i * 3 + 1] - y)
    if (style.pressure) s += ALPHABET[Math.round(pts[i * 3 + 2] * 63)]
    x = pts[i * 3]
    y = pts[i * 3 + 1]
  }
  return s
}
/** 기준 복호기: 검사 없이 점만 읽는다. 글자열의 앞부분만 줘도 "다 읽은 점"까지 돌려준다. */
function refDecodePoints(str, hasPressure) {
  const pts = []
  const ends = [] // 점마다 그 점의 마지막 글자 다음 자리
  let i = HEADER_LENGTH
  let x = 0
  let y = 0
  const readVlq = () => {
    let z = 0
    let mul = 1
    for (;;) {
      if (i >= str.length) return null
      const d = ALPHABET.indexOf(str[i++])
      z += (d % 32) * mul
      mul *= 32
      if (d < 32) break
    }
    return z % 2 ? -(z + 1) / 2 : z / 2
  }
  for (;;) {
    const dx = readVlq()
    if (dx === null) break
    const dy = readVlq()
    if (dy === null) break
    let p = 0
    if (hasPressure) {
      if (i >= str.length) break
      p = ALPHABET.indexOf(str[i++])
    }
    x += dx
    y += dy
    pts.push(x, y, p)
    ends.push(i)
  }
  return { pts, ends }
}

const PEN = { kind: 'p', color: 0x2e3542, width: 48, dash: 0, pressure: true }
const MOUSE_PEN = { kind: 'p', color: 0x2e3542, width: 48, dash: 0, pressure: false }
const HIGHLIGHTER = { kind: 'h', color: 0xff971e, width: 320, dash: 0, pressure: false }

function randomStyle(rand) {
  return {
    kind: rand() < 0.7 ? 'p' : 'h',
    color: int(rand, 0, 0xffffff),
    width: int(rand, 1, MAX_WIDTH_GU),
    dash: int(rand, 0, 2),
    pressure: rand() < 0.6,
  }
}

/** 판 안의 아무 점들: 작은 움직임, 가끔 큰 뜀, 가끔 같은 점 두 번. p는 k/63 */
function randomPoints(rand, n) {
  const pts = []
  let x = int(rand, 0, GRID_W)
  let y = int(rand, 0, GRID_H)
  for (let i = 0; i < n; i++) {
    const r = rand()
    if (i > 0 && r < 0.1) {
      // 같은 자리 (꺾인 모서리)
    } else if (r < 0.15) {
      x = int(rand, 0, GRID_W)
      y = int(rand, 0, GRID_H)
    } else {
      x = clamp(x + int(rand, -200, 200), 0, GRID_W)
      y = clamp(y + int(rand, -200, 200), 0, GRID_H)
    }
    pts.push(x, y, int(rand, 0, 63) / 63)
  }
  return pts
}

/** 손글씨 비슷한 촘촘한 점들 (부드럽게 방향이 바뀌는 걸음). gu 정수, p는 k/63 */
function handwritingPoints(rand, n, step = 24) {
  const pts = []
  let x = int(rand, 4000, GRID_W - 4000)
  let y = int(rand, 4000, GRID_H - 4000)
  let angle = rand() * Math.PI * 2
  let p = 0.3
  for (let i = 0; i < n; i++) {
    angle += (rand() - 0.5) * 0.9
    const len = step * (0.3 + rand() * 1.4)
    x = clamp(Math.round(x + Math.cos(angle) * len), 0, GRID_W)
    y = clamp(Math.round(y + Math.sin(angle) * len), 0, GRID_H)
    p = clamp(p + (rand() - 0.5) * 0.08, 0.02, 1)
    pts.push(x, y, Math.round(p * 63) / 63)
  }
  return pts
}

/** 필압 없는 선을 풀면 p가 모두 0.5가 된다 */
const withHalfPressure = (pts) => pts.map((v, i) => (i % 3 === 2 ? 0.5 : v))

// ── 글자 64개 ──────────────────────────────────────────────────────────────

test('글자 64개: 글자순 = 값순이고 RTDB 키·JSON·주소에 그대로 쓸 수 있다', () => {
  eq(ALPHABET.length, 64)
  eq(ALPHABET, '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz')
  ok([...ALPHABET].every((c, i, arr) => i === 0 || arr[i - 1] < c), '글자순으로 놓여 있다')
  eq(new Set(ALPHABET).size, 64, '겹치는 글자가 없다')
  ok(!/[.$#[\]/]/.test(ALPHABET), 'RTDB가 키에 금지한 글자(. $ # [ ] /)가 없다')
  ok([...ALPHABET].every((c) => c.charCodeAt(0) > 32 && c.charCodeAt(0) < 127), '제어 문자·공백·한글 같은 글자가 없다')
  eq(JSON.stringify(ALPHABET).length, 66, 'JSON에서 한 글자도 늘어나지 않는다 (64 + 따옴표 2)')
  eq(encodeURIComponent(ALPHABET), ALPHABET, '주소에 그대로 쓸 수 있다')
  eq(CODEC_VERSION, '1')
  eq(HEADER_LENGTH, 9)
  eq(MAX_WIDTH_GU, 4095)
})

// ── 머리 9글자 ─────────────────────────────────────────────────────────────

test('머리: 손으로 계산한 값과 같다', () => {
  // 색 0x2E3542 = 11·64³ + 35·64² + 21·64 + 2 → 'A' 'Y' 'K' '1', 굵기 48 → '-' 'k', 깃발 1 → '0'
  eq(encodeHeader(PEN), '1pAYK1-k0')
  // 색 0xFF971E = 63·64³ + 57·64² + 28·64 + 30 → 'z' 't' 'R' 'T', 굵기 320 = 5·64 → '4' '-', 깃발 0 → '-'
  eq(encodeHeader(HIGHLIGHTER), '1hztRT4--')
  eq(encodeHeader({ kind: 'p', color: 0, width: 1, dash: 0, pressure: false }), '1p-----0-')
  eq(encodeHeader({ kind: 'h', color: 0xffffff, width: 4095, dash: 2, pressure: true }), '1hzzzzzz4')
  eq(decodeHeader('1pAYK1-k0'), PEN)
  eq(decodeHeader('1hztRT4--'), HIGHLIGHTER)
  eq(decodeHeader('1hzzzzzz4'), { kind: 'h', color: 0xffffff, width: 4095, dash: 2, pressure: true })
})

test('머리: 깃발 글자 = 필압(비트0) + 선 모양(비트1~2), 쓸 수 있는 조합은 6가지뿐', () => {
  const seen = new Set()
  for (const pressure of [false, true]) {
    for (const dash of [0, 1, 2]) {
      const style = { kind: 'p', color: 0x123456, width: 100, dash, pressure }
      const header = encodeHeader(style)
      eq(header.length, HEADER_LENGTH)
      const flags = ALPHABET.indexOf(header[8])
      eq(flags, (pressure ? 1 : 0) | (dash << 1))
      eq(flags & 1, pressure ? 1 : 0, '비트0 = 필압')
      eq((flags >> 1) & 3, dash, '비트1~2 = 선 모양')
      eq(flags >> 3, 0, '나머지 비트는 0')
      eq(decodeHeader(header), style)
      seen.add(header[8])
    }
  }
  eq([...seen].sort().join(''), '-01234', '깃발 글자는 값 0~5')
})

test('머리: 아무 모양이나 넣었다 빼도 같고, 기준 부호기와 글자가 같다', () => {
  const rand = rng(11)
  for (let i = 0; i < 2000; i++) {
    const style = randomStyle(rand)
    const header = encodeHeader(style)
    eq(header, refHeader(style))
    eq(decodeHeader(header), style)
    eq(decodeHeader(header + 'VlIVlIV'), style, '뒤에 점이 붙어 있어도 머리만 읽는다')
  }
  // 색과 굵기는 큰 자리가 먼저라서 글자순 = 숫자순
  const colors = [0, 1, 63, 64, 4095, 4096, 100000, 0xffffff]
  const encoded = colors.map((color) => encodeHeader({ ...PEN, color }).slice(2, 6))
  eq([...encoded].sort(), encoded)
})

// ── 숫자(vlq)의 글자 수 ────────────────────────────────────────────────────

test('좌표 차이 하나는 1~4글자: ±15까지 1글자, ±511까지 2글자, ±16383까지 3글자', () => {
  // 필압 없는 선에서 (x0, 0) → (x0 + d, 0)으로 가면 둘째 점은 vlq(d) + '-'
  const deltaChars = (d) => {
    const x0 = d < 0 ? -d : 0
    const whole = encodeStroke(MOUSE_PEN, [x0, 0, 0, x0 + d, 0, 0], 2)
    const first = encodeStroke(MOUSE_PEN, [x0, 0, 0], 1)
    ok(whole.startsWith(first))
    const rest = whole.slice(first.length)
    eq(rest[rest.length - 1], '-', 'dy = 0은 한 글자')
    return rest.slice(0, -1)
  }
  const sizes = [
    [0, 1], [15, 1], [-16, 1],
    [16, 2], [-17, 2], [511, 2], [-512, 2],
    [512, 3], [-513, 3], [16383, 3], [-16384, 3],
    [16384, 4], [-16385, 4], [GRID_W, 4], [-GRID_W, 4],
  ]
  for (const [d, len] of sizes) {
    eq(deltaChars(d).length, len, `vlq(${d})`)
    eq(deltaChars(d), refVlq(d))
  }
  // 손으로 계산한 값. z = 지그재그 값, 낮은 5비트부터, 뒤에 더 있으면 +32
  const byHand = [
    [0, '-'], // z = 0
    [1, '1'], // z = 2
    [-1, '0'], // z = 1
    [15, 'T'], // z = 30
    [-16, 'U'], // z = 31
    [16, 'V0'], // z = 32 = 0 + 1·32 → (0+32) 1
    [-17, 'W0'], // z = 33 = 1 + 1·32 → (1+32) 1
    [511, 'yU'], // z = 1022 = 30 + 31·32 → (30+32) 31
    [-512, 'zU'], // z = 1023 = 31 + 31·32
    [512, 'VV0'], // z = 1024 = 0 + 0·32 + 1·32²
    [16383, 'yzU'], // z = 32766 = 30 + 31·32 + 31·32²
    [-16384, 'zzU'], // z = 32767
    [16384, 'VVV0'], // z = 32768 = 1·32³
    [GRID_H, 'VkY1'], // 34560 → z = 69120 = 0 + 16·32 + 3·32² + 2·32³ → (0+32) (16+32) (3+32) 2
    [GRID_W, 'VVs2'], // 61440 → z = 122880 = 0 + 0·32 + 24·32² + 3·32³ → (0+32) (0+32) (24+32) 3
    [-GRID_W, 'zzr2'], // z = 122879 = 31 + 31·32 + 23·32² + 3·32³ → (31+32) (31+32) (23+32) 3
  ]
  for (const [d, chars] of byHand) eq(deltaChars(d), chars, `vlq(${d})`)
  const rand = rng(5)
  for (let i = 0; i < 3000; i++) {
    const d = int(rand, -GRID_W, GRID_W)
    eq(deltaChars(d), refVlq(d))
  }
})

// ── 한 번에 바꾸기 ─────────────────────────────────────────────────────────

test('손으로 계산한 글자열 (형식이 바뀌면 여기서 걸린다)', () => {
  // 같은 점 두 번(꺾인 모서리)이 들어 있는 선. 셋째 점은 '---' (dx 0, dy 0, 필압 0)
  const pts = [10000, 10000, 32 / 63, 10000, 12000, 1, 10000, 12000, 0, 12000, 12000, 5 / 63]
  const expected = '1pAYK1-k0' + 'VlIVlIV' + '-Vx2z' + '---' + 'Vx2-4'
  eq(encodeStroke(PEN, pts, 4), expected)
  eq(decodeStroke(expected), { style: PEN, pts, n: 4 })
  // 필압 없는 형광펜: 점마다 글자 2개부터. 뒤로 가는 움직임(음수)
  //   (100, 200): z = 200 = 8 + 6·32 → 'c5',  z = 400 = 16 + 12·32 → 'kB'
  //   (-16, 0):   z = 31 → 'U',  '-'
  //   (0, -17):   '-',  z = 33 = 1 + 1·32 → 'W0'
  const hl = [100, 200, 0.9, 84, 200, 0.1, 84, 183, 0.5]
  eq(encodeStroke(HIGHLIGHTER, hl, 3), '1hztRT4--' + 'c5kB' + 'U-' + '-W0')
  eq(decodeStroke('1hztRT4--c5kBU--W0'), { style: HIGHLIGHTER, pts: [100, 200, 0.5, 84, 200, 0.5, 84, 183, 0.5], n: 3 })
  // 가장 짧은 선: 점 하나 (0, 0)
  eq(encodeStroke({ kind: 'p', color: 0, width: 1, dash: 0, pressure: false }, [0, 0, 0], 1), '1p-----0---')
  eq(decodeStroke('1p-----0---'), { style: { kind: 'p', color: 0, width: 1, dash: 0, pressure: false }, pts: [0, 0, 0.5], n: 1 })
})

test('같은 자리의 점을 빼지 않는다 (꺾인 모서리 = 같은 점 두 번)', () => {
  const corner = [10000, 10000, 0.5, 10000, 12000, 0.5, 10000, 12000, 0.5, 12000, 12000, 0.5]
  for (const style of [PEN, MOUSE_PEN, HIGHLIGHTER]) {
    const pts = style.pressure ? corner.map((v, i) => (i % 3 === 2 ? 32 / 63 : v)) : corner
    const str = encodeStroke(style, pts, 4)
    const back = decodeStroke(str)
    eq(back.n, 4, '점 4개가 그대로')
    eq(back.pts, pts)
    eq(back.pts.slice(3, 5), back.pts.slice(6, 8), '둘째와 셋째 점이 같은 자리')
    // 조각으로 만들어도 같다
    const encoder = new StrokeEncoder(style)
    const chunks = []
    for (let i = 0; i < 4; i++) {
      encoder.add(pts[i * 3], pts[i * 3 + 1], Math.round(pts[i * 3 + 2] * 63))
      chunks.push(encoder.take())
    }
    eq(encoder.count, 4)
    eq(chunks.join(''), str)
    eq(chunks[2], style.pressure ? '--V' : '--', '같은 자리의 점도 글자를 쓴다')
  }
  // 같은 점만 100개여도 100개
  const same = []
  for (let i = 0; i < 100; i++) same.push(777, 888, 1)
  eq(decodeStroke(encodeStroke(PEN, same, 100)).pts, same)
})

test('넣었다 빼면 숫자가 하나도 달라지지 않는다 (아무 선 2000개, 큰 뜀과 같은 점 포함)', () => {
  const rand = rng(42)
  let chars = 0
  let points = 0
  for (let iter = 0; iter < 2000; iter++) {
    const n = int(rand, 1, 60)
    const pts = randomPoints(rand, n)
    const style = randomStyle(rand)
    const str = encodeStroke(style, pts, n)
    eq(str, refEncode(style, pts, n), '기준 부호기와 글자가 같다')
    ok(STROKE_PATTERN.test(str), '보안 규칙 정규식에 맞는다')
    ok(str.length <= MAX_STROKE_CHARS)
    const back = decodeStroke(str)
    eq(back.style, style)
    eq(back.n, n)
    eq(back.pts, style.pressure ? pts : withHalfPressure(pts))
    chars += str.length
    points += n
  }
  ok(points > 50000 && chars > points * 3, '시험이 실제로 많은 점을 지났다')
})

test('판의 네 구석과 가장자리 값이 그대로 돌아온다', () => {
  const corners = [0, 0, 0, GRID_W, 0, 1, GRID_W, GRID_H, 0, 0, GRID_H, 1, 0, 0, 0.5079365079365079]
  const str = encodeStroke(PEN, corners, 5)
  eq(decodeStroke(str).pts, corners)
  for (let k = 0; k <= 63; k++) {
    const back = decodeStroke(encodeStroke(PEN, [5, 5, k / 63], 1))
    eq(back.pts[2], k / 63, `필압 ${k}/63`)
  }
})

test('pts가 필요한 것보다 길거나 Float32Array여도 앞의 n개만 쓴다', () => {
  const pts = [100, 200, 1, 300, 400, 0, 9999, 9999, 0.5]
  eq(decodeStroke(encodeStroke(PEN, pts, 2)).pts, [100, 200, 1, 300, 400, 0])
  const f32 = Float32Array.from([100, 200, 31 / 63, 61440, 34560, 62 / 63])
  eq(decodeStroke(encodeStroke(PEN, f32, 2)).pts, [100, 200, 31 / 63, 61440, 34560, 62 / 63], 'float32로 깎인 필압도 같은 단계로 간다')
})

test('필압 없는 선: p를 보지 않고, 풀면 모두 0.5', () => {
  // 차이가 모두 ±15 안이라 숫자마다 한 글자: (10, 12) → 'JN', (+3, +2) → '53', (+2, -5) → '38'
  const junk = [10, 12, NaN, 13, 14, undefined, 15, 9, 'x']
  const str = encodeStroke(MOUSE_PEN, junk, 3)
  eq(str, '1pAYK1-k-' + 'JN' + '53' + '38')
  eq(str, refEncode(MOUSE_PEN, [10, 12, 0, 13, 14, 0, 15, 9, 0], 3))
  eq(str.length, HEADER_LENGTH + 6, '점마다 글자 2개 (필압 글자 없음)')
  eq(decodeStroke(str).pts, [10, 12, 0.5, 13, 14, 0.5, 15, 9, 0.5])
  // 같은 점들을 필압 있는 선으로 쓰면 점마다 한 글자씩 더 든다
  eq(encodeStroke(PEN, [10, 12, 0, 13, 14, 1, 15, 9, 32 / 63], 3), '1pAYK1-k0' + 'JN-' + '53z' + '38V')
  // 조각 복호기의 points에는 날것(0)이 들어 있다
  const decoder = new StrokeDecoder()
  eq(decoder.feed(str), 3)
  eq(decoder.points, [10, 12, 0, 13, 14, 0, 15, 9, 0])
  // 필압 있는 선의 points는 0~63 그대로
  const withP = new StrokeDecoder()
  withP.feed(encodeStroke(PEN, [10, 20, 1, 30, 40, 31 / 63], 2))
  eq(withP.points, [10, 20, 63, 30, 40, 31])
  eq(withP.style, PEN)
  eq(withP.count, 2)
})

test('decodeStroke는 부를 때마다 새 객체를 준다', () => {
  const str = encodeStroke(PEN, [1, 2, 0, 3, 4, 1], 2)
  const a = decodeStroke(str)
  const b = decodeStroke(str)
  ok(a.pts !== b.pts && a.style !== b.style)
  a.pts[0] = 999
  a.style.width = 7
  eq(b.pts[0], 1)
  eq(b.style.width, 48)
})

// ── 조각으로 보내기 ────────────────────────────────────────────────────────

test('조각: take()를 이어 붙이면 encodeStroke와 같고, 어디서 잘라 넣어도 같은 점이 나온다 (500개)', () => {
  const rand = rng(7)
  for (let iter = 0; iter < 500; iter++) {
    const n = int(rand, 1, 120)
    const style = { ...randomStyle(rand), pressure: rand() < 0.7 }
    const pts = handwritingPoints(rand, n)
    const whole = encodeStroke(style, pts, n)
    const expected = decodeStroke(whole)

    // 부호기: 점을 넣다가 가끔 take()
    const encoder = new StrokeEncoder(style)
    const chunks = []
    if (rand() < 0.3) chunks.push(encoder.take()) // 점이 하나도 없을 때의 take() = 머리만
    for (let i = 0; i < n; i++) {
      encoder.add(pts[i * 3], pts[i * 3 + 1], Math.round(pts[i * 3 + 2] * 63))
      if (rand() < 0.2) chunks.push(encoder.take())
    }
    chunks.push(encoder.take())
    eq(encoder.take(), '', '가져갈 것이 없으면 빈 글자열')
    eq(chunks.join(''), whole, '조각을 이어 붙이면 완성된 글자열')
    ok(chunks[0].startsWith(whole.slice(0, HEADER_LENGTH)), '첫 조각은 머리로 시작')
    eq(encoder.count, n)
    eq(encoder.length, whole.length)

    // 복호기: 그 조각 그대로
    const byChunk = new StrokeDecoder()
    let total = 0
    for (const chunk of chunks) total += byChunk.feed(chunk)
    eq(total, n, 'feed()가 돌려준 수의 합 = 점 개수')
    eq(byChunk.style, style)
    eq(byChunk.count, n)

    // 복호기: 1~7글자씩 아무 데서나 자름 (첫 조각은 늘 머리 안에서 끊긴다)
    const { ends } = refDecodePoints(whole, style.pressure)
    const byCut = new StrokeDecoder()
    for (let i = 0; i < whole.length; ) {
      const len = int(rand, 1, 7)
      const before = ends.filter((end) => end <= i).length
      const after = ends.filter((end) => end <= Math.min(whole.length, i + len)).length
      eq(byCut.feed(whole.slice(i, i + len)), after - before, '이 조각으로 완성된 점의 수')
      eq(byCut.style === null, i + len < HEADER_LENGTH, '머리 9글자를 다 받아야 style이 생긴다')
      i += len
    }
    eq(byCut.points, byChunk.points)
    eq(byCut.style, style)

    // 한 번에 푼 것과 같다 (points는 0~63, decodeStroke는 0~1)
    const scaled = byCut.points.map((v, i) => (i % 3 === 2 ? (style.pressure ? v / 63 : 0.5) : v))
    eq(scaled, expected.pts)
    eq(expected.pts, style.pressure ? pts : withHalfPressure(pts))
  }
})

test('조각: 한 글자씩 넣어도, 두 조각으로 어디서 나눠도 같다', () => {
  const rand = rng(99)
  for (const style of [PEN, MOUSE_PEN, { ...HIGHLIGHTER, dash: 2 }]) {
    const n = 40
    const pts = randomPoints(rand, n)
    const whole = encodeStroke(style, pts, n)
    const raw = refDecodePoints(whole, style.pressure).pts
    const oneByOne = new StrokeDecoder()
    let total = 0
    for (const ch of whole) total += oneByOne.feed(ch)
    eq(total, n)
    eq(oneByOne.points, raw)
    for (let cut = 0; cut <= whole.length; cut++) {
      const decoder = new StrokeDecoder()
      const first = decoder.feed(whole.slice(0, cut))
      const second = decoder.feed(whole.slice(cut))
      eq(first + second, n)
      eq(decoder.points, raw, `자른 자리 ${cut}`)
    }
    // 빈 조각은 아무 일도 하지 않는다
    const withEmpty = new StrokeDecoder()
    eq(withEmpty.feed(''), 0)
    eq(withEmpty.feed(whole.slice(0, 4)), 0)
    eq(withEmpty.feed(''), 0)
    eq(withEmpty.feed(whole.slice(4)), n)
    eq(withEmpty.feed(''), 0)
    eq(withEmpty.points, raw)
  }
})

test('부호기의 count와 length: 더한 점 수, 지금까지 만든 글자 수', () => {
  const encoder = new StrokeEncoder(PEN)
  eq(encoder.count, 0)
  eq(encoder.length, HEADER_LENGTH)
  encoder.add(10000, 10000, 32)
  eq(encoder.count, 1)
  eq(encoder.length, 9 + 7)
  eq(encoder.take(), '1pAYK1-k0VlIVlIV')
  eq(encoder.length, 16, 'take()로 가져가도 length는 줄지 않는다')
  encoder.add(10000, 10000, 0)
  encoder.add(10000, 10000) // 필압을 안 주면 0
  eq(encoder.count, 3)
  eq(encoder.length, 22)
  eq(encoder.take(), '------')
  throws(() => {
    encoder.count = 9
  }, TypeError, 'count는 읽기만 한다')
})

// ── 부호기가 거절하는 값 ───────────────────────────────────────────────────

test('부호기: 모양(style)이 이상하면 오류 (종류가 틀리면 TypeError, 범위 밖이면 RangeError)', () => {
  const bad = (patch, errorType) => {
    const style = { ...PEN, ...patch }
    throws(() => encodeHeader(style), errorType, `encodeHeader ${JSON.stringify(patch)}`)
    throws(() => new StrokeEncoder(style), errorType, `StrokeEncoder ${JSON.stringify(patch)}`)
    throws(() => encodeStroke(style, [1, 2, 0.5], 1), errorType, `encodeStroke ${JSON.stringify(patch)}`)
  }
  for (const style of [null, undefined, 'p', 5, true]) {
    throws(() => encodeHeader(style), TypeError)
    throws(() => new StrokeEncoder(style), TypeError)
    throws(() => encodeStroke(style, [1, 2, 0.5], 1), TypeError)
  }
  for (const kind of [undefined, null, 5, true, ['p']]) bad({ kind }, TypeError)
  for (const kind of ['', 'x', 'P', 'pen', 'ph']) bad({ kind }, RangeError)
  for (const color of [undefined, null, '#2E3542', '5', 1.5, NaN, Infinity, true]) bad({ color }, TypeError)
  for (const color of [-1, 0x1000000, 2 ** 32]) bad({ color }, RangeError)
  for (const width of [undefined, null, '48', 1.5, 47.999, NaN, Infinity]) bad({ width }, TypeError)
  for (const width of [0, -1, 4096, 5000, 100000]) bad({ width }, RangeError)
  for (const dash of [undefined, null, '1', 0.5, NaN, true, false]) bad({ dash }, TypeError)
  for (const dash of [-1, 3, 4, 64]) bad({ dash }, RangeError)
  for (const pressure of [undefined, null, 0, 1, 'true', NaN]) bad({ pressure }, TypeError)
  // 가장자리 값은 받는다
  for (const patch of [{ color: 0 }, { color: 0xffffff }, { width: 1 }, { width: 4095 }, { dash: 0 }, { dash: 2 }]) {
    eq(decodeHeader(encodeHeader({ ...PEN, ...patch })), { ...PEN, ...patch })
  }
  // 조사 때의 버그: 굵기 5000이 조용히 904로 저장됐다
  throws(() => encodeHeader({ ...PEN, width: 5000 }), RangeError)
})

test('부호기: 점이 이상하면 오류를 내고, 그 점은 들어가지 않는다', () => {
  const encoder = new StrokeEncoder(PEN)
  encoder.add(100, 200, 10)
  const snapshot = () => [encoder.count, encoder.length]
  const before = snapshot()
  const typeErrors = [
    [1.5, 2, 0], [NaN, 2, 0], [Infinity, 2, 0], ['3', 2, 0], [undefined, 2, 0], [null, 2, 0],
    [1, 2.25, 0], [1, NaN, 0], [1, -Infinity, 0], [1, '2', 0], [1, undefined, 0],
    [1, 2, 31.5], [1, 2, NaN], [1, 2, '5'], [1, 2, null],
  ]
  for (const [x, y, p] of typeErrors) {
    throws(() => encoder.add(x, y, p), TypeError, `add(${String(x)}, ${String(y)}, ${String(p)})`)
    eq(snapshot(), before)
  }
  const rangeErrors = [
    [-1, 2, 0], [GRID_W + 1, 2, 0], [1e9, 2, 0],
    [1, -1, 0], [1, GRID_H + 1, 0], [GRID_H + 1, GRID_H + 1, 0],
    [1, 2, -1], [1, 2, 64], [1, 2, 1000],
  ]
  for (const [x, y, p] of rangeErrors) {
    throws(() => encoder.add(x, y, p), RangeError, `add(${x}, ${y}, ${p})`)
    eq(snapshot(), before)
  }
  // x는 GRID_H보다 커도 된다(가로가 더 길다). 가장자리 값은 받는다
  encoder.add(GRID_W, GRID_H, 63)
  encoder.add(0, 0, 0)
  eq(encoder.count, 3)
  eq(decodeStroke(encoder.take()).pts, [100, 200, 10 / 63, GRID_W, GRID_H, 1, 0, 0, 0], '오류가 났던 점은 글자열에 흔적이 없다')

  // 필압 없는 선에서는 p63을 보지 않는다
  const plain = new StrokeEncoder(MOUSE_PEN)
  plain.add(5, 6, NaN)
  plain.add(7, 8, 9999)
  plain.add(9, 10)
  eq(decodeStroke(plain.take()).pts, [5, 6, 0.5, 7, 8, 0.5, 9, 10, 0.5])
  throws(() => plain.add(1.5, 6), TypeError)
})

test('부호기: encodeStroke의 pts, n, 필압 검사', () => {
  throws(() => encodeStroke(PEN, null, 1), TypeError)
  throws(() => encodeStroke(PEN, undefined, 1), TypeError)
  throws(() => encodeStroke(PEN, 'abc', 1), TypeError)
  throws(() => encodeStroke(PEN, 5, 1), TypeError)
  throws(() => encodeStroke(PEN, [1, 2, 0.5], 1.5), TypeError)
  throws(() => encodeStroke(PEN, [1, 2, 0.5], '1'), TypeError)
  throws(() => encodeStroke(PEN, [1, 2, 0.5], undefined), TypeError)
  throws(() => encodeStroke(PEN, [1, 2, 0.5], NaN), TypeError)
  throws(() => encodeStroke(PEN, [1, 2, 0.5], 0), RangeError, '점이 없는 선')
  throws(() => encodeStroke(PEN, [], 0), RangeError)
  throws(() => encodeStroke(PEN, [1, 2, 0.5], -1), RangeError)
  throws(() => encodeStroke(PEN, [1, 2, 0.5], 2), RangeError, 'pts가 모자람')
  throws(() => encodeStroke(PEN, [1, 2], 1), RangeError)
  // 필압: 0..1 → 0..63. 그 밖은 오류
  throws(() => encodeStroke(PEN, [1, 2, 1.5], 1), RangeError)
  throws(() => encodeStroke(PEN, [1, 2, -0.5], 1), RangeError)
  throws(() => encodeStroke(PEN, [1, 2, 63], 1), RangeError, '0..63을 그대로 넣는 실수')
  throws(() => encodeStroke(PEN, [1, 2, NaN], 1), TypeError)
  throws(() => encodeStroke(PEN, [1, 2, '0.5'], 1), TypeError, '글자로 된 숫자를 슬쩍 받아 주지 않는다')
  throws(() => encodeStroke(PEN, [1, 2, undefined], 1), TypeError)
  throws(() => encodeStroke(PEN, [1, 2, null], 1), TypeError)
  // 좌표
  throws(() => encodeStroke(PEN, [1, 2, 0.5, 3.5, 4, 0.5], 2), TypeError)
  throws(() => encodeStroke(PEN, [1, 2, 0.5, 3, GRID_H + 1, 0.5], 2), RangeError)
  throws(() => encodeStroke(PEN, ['1', 2, 0.5], 1), TypeError)
  // 필압은 가장 가까운 단계로 간다
  eq(decodeStroke(encodeStroke(PEN, [1, 2, 0.5], 1)).pts[2], 32 / 63)
  eq(decodeStroke(encodeStroke(PEN, [1, 2, 0.004], 1)).pts[2], 0)
  eq(decodeStroke(encodeStroke(PEN, [1, 2, 0.999], 1)).pts[2], 1)
})

test("부호기는 어떤 값을 받아도 'undefined'나 'NaN'을 써 넣지 않는다", () => {
  const rand = rng(3)
  const weird = [undefined, null, NaN, Infinity, -1, 1.5, '7', {}, [], true, 2 ** 40, -0, 0, 5]
  const pick = () => weird[int(rand, 0, weird.length - 1)]
  let accepted = 0
  let rejected = 0
  for (let i = 0; i < 4000; i++) {
    const style = {
      kind: rand() < 0.8 ? 'p' : pick(),
      color: rand() < 0.7 ? 0x123456 : pick(),
      width: rand() < 0.7 ? 48 : pick(),
      dash: rand() < 0.7 ? 1 : pick(),
      pressure: rand() < 0.7 ? rand() < 0.5 : pick(),
    }
    const pts = [rand() < 0.7 ? 5 : pick(), rand() < 0.7 ? 6 : pick(), rand() < 0.7 ? 0.5 : pick()]
    let str
    try {
      str = encodeStroke(style, pts, 1)
    } catch (error) {
      ok(error instanceof TypeError || error instanceof RangeError, '오류는 TypeError 아니면 RangeError')
      rejected++
      continue
    }
    accepted++
    ok(STROKE_PATTERN.test(str), `받아들인 값은 바른 글자열이 된다: ${str}`)
    ok(!/undefined|NaN|null|Infinity/.test(str))
    decodeStroke(str)
  }
  ok(accepted > 100 && rejected > 1000, `받음 ${accepted}, 거절 ${rejected}`)
})

// ── 복호기가 거절하는 글자열 ───────────────────────────────────────────────

/** 거절되는지 본다: decodeStroke도, 조각 복호기도 */
function rejects(str, pattern, msg) {
  throws(() => decodeStroke(str), pattern, msg)
  if (typeof str !== 'string') return
  const decoder = new StrokeDecoder()
  let failed = false
  try {
    for (const ch of str) decoder.feed(ch)
  } catch (error) {
    failed = true
    assert.ok(error instanceof Error)
    assert.throws(() => decoder.feed('-'), (again) => again === error, '한 번 오류가 난 복호기는 같은 오류를 계속 낸다')
  }
  // 끝이 잘린 것, 점이 없는 것은 조각만 봐서는 알 수 없다 (decodeStroke가 본다)
  if (!failed) ok(/잘렸|하나도 없|다 있지 않/.test(messageOf(() => decodeStroke(str))), `조각 복호기가 놓친 오류: ${str}`)
  checks++
}
function messageOf(fn) {
  try {
    fn()
  } catch (error) {
    return error.message
  }
  return ''
}

const H = '1p-----k-' // 펜, 색 0, 굵기 48, 필압 없음, 실선
const HP = '1p-----k0' // 같은 것, 필압 있음

test('복호기: 모르는 버전과 종류', () => {
  eq(decodeStroke(H + '--').n, 1)
  for (const v of ['2', '0', '-', 'p', 'z', '+', ' ', 'V']) rejects(v + H.slice(1) + '--', /버전/, `버전 ${v}`)
  for (const k of ['x', 'P', 'H', 'e', '1', '-', '+', 'z']) rejects('1' + k + H.slice(2) + '--', /종류/, `종류 ${k}`)
  eq(decodeStroke('1h' + H.slice(2) + '--').style.kind, 'h')
  throws(() => decodeHeader('2p-----k-'), /버전/)
  throws(() => decodeHeader('1x-----k-'), /종류/)
})

test('복호기: 64글자 밖의 글자', () => {
  const foreign = ['+', '/', '=', ' ', '.', '~', '\n', '\u0000', '$', '#', '[', ']', 'é', '가', 'ÿ', 'Ā', '😀'[0], '@', '`', '{', ',']
  for (const ch of foreign) {
    for (let at = 2; at < HEADER_LENGTH; at++) {
      rejects(H.slice(0, at) + ch + H.slice(at + 1) + '--', /쓸 수 없는 글자/, `머리 ${at}번 자리의 ${JSON.stringify(ch)}`)
    }
    rejects(H + ch + '-', /쓸 수 없는 글자/)
    rejects(H + '-' + ch, /쓸 수 없는 글자/)
    rejects(H + '----' + ch, /쓸 수 없는 글자/)
    rejects(HP + '--' + ch, /쓸 수 없는 글자/, '필압 자리')
    rejects(HP + 'V' + ch + '--', /쓸 수 없는 글자/, '숫자 가운데')
  }
  throws(() => decodeHeader('1p--+--k-'), /쓸 수 없는 글자/)
  ok(/5번째 글자/.test(messageOf(() => decodeStroke('1p--+--k---'))), '몇 번째 글자인지 알려 준다')
})

test('복호기: 깃발 값 6~63은 거절, 0~5만 받는다', () => {
  for (let flags = 0; flags < 64; flags++) {
    const header = H.slice(0, 8) + ALPHABET[flags]
    if (flags <= 5) {
      const back = decodeStroke(header + (flags & 1 ? '---' : '--'))
      eq(back.style.pressure, (flags & 1) === 1)
      eq(back.style.dash, flags >> 1)
      eq(decodeHeader(header), back.style)
    } else {
      rejects(header + '---', /깃발/, `깃발 ${flags}`)
      throws(() => decodeHeader(header), /깃발/)
      ok(!STROKE_PATTERN.test(header + '---'), '정규식도 거절한다')
    }
  }
})

test('복호기: 굵기 0', () => {
  rejects('1p-------' + '--', /굵기/)
  rejects('1h------0' + '---', /굵기/)
  throws(() => decodeHeader('1p-------'), /굵기/)
  eq(decodeStroke('1p-----0-' + '--').style.width, 1)
  eq(decodeStroke('1p----zz-' + '--').style.width, 4095)
})

test('복호기: 5글자째로 이어지는 숫자', () => {
  eq(decodeStroke(H + 'VVs2' + '-').pts, [GRID_W, 0, 0.5], '4글자 숫자는 받는다')
  eq(decodeStroke(H + '-' + 'VkY1').pts, [0, GRID_H, 0.5], '34560 → z = 69120 = 0 + 16·32 + 3·32² + 2·32³')
  rejects(H + 'VVVV0' + '-', /5글자째/, 'dx')
  rejects(H + 'VVVV', /5글자째/, '4번째 글자에서 이미 틀렸다')
  rejects(H + '-' + 'zzzz-', /5글자째/, 'dy')
  rejects(H + '--' + '--' + 'VVVVVVVV', /5글자째/, '뒤쪽 점')
  rejects(HP + 'VVVVV--', /5글자째/)
  ok(STROKE_PATTERN.test(H + 'VVVV0-'), '정규식은 이것을 못 걸러낸다 → 복호기가 걸러야 한다')
})

test('복호기: 판 밖의 좌표 (차이를 더한 뒤에 본다)', () => {
  const at = (x, y) => H + refVlq(x) + refVlq(y)
  eq(decodeStroke(at(0, 0)).pts, [0, 0, 0.5])
  eq(decodeStroke(at(GRID_W, GRID_H)).pts, [GRID_W, GRID_H, 0.5])
  rejects(at(-1, 0), /판 밖/)
  rejects(at(0, -1), /판 밖/)
  rejects(at(GRID_W + 1, 0), /판 밖/)
  rejects(at(0, GRID_H + 1), /판 밖/)
  rejects(at(GRID_H + 1, GRID_H + 1), /y.*판 밖/, 'x로는 되는 값이 y로는 안 된다')
  // 둘째 점이 밖으로 나감
  rejects(at(100, 100) + refVlq(-101) + '-', /2번째 점의 x.*판 밖/)
  rejects(at(100, 100) + '-' + refVlq(-101), /2번째 점의 y.*판 밖/)
  rejects(at(GRID_W, GRID_H) + '1-', /판 밖/)
  rejects(at(GRID_W, GRID_H) + '-1', /판 밖/)
  eq(decodeStroke(at(GRID_W, GRID_H) + refVlq(-GRID_W) + refVlq(-GRID_H)).pts.slice(3), [0, 0, 0.5])
  // 4글자로 쓸 수 있는 가장 큰 차이(±52만)로 한참 밖
  rejects(H + 'zzyN' + '-', /판 밖/)
  rejects(H + 'zzzN' + '-', /판 밖/)
  rejects(HP + '-' + 'zzzN' + '-', /판 밖/)
  // 조사 때의 버그: 글자 'undefined'가 좌표 110683158647613으로 읽혔다
  throws(() => decodeStroke(H + 'undefined'), Error)
  throws(() => decodeStroke(HP + 'undefinedundefined-'), Error)
})

test('복호기: 점이 없거나, 머리가 모자라거나, 끝이 점 중간에서 잘린 글자열', () => {
  rejects(H, /하나도 없/)
  rejects(HP, /하나도 없/)
  for (const short of ['', '1', '1p', '1p-----k']) rejects(short, /다 있지 않/, `${short.length}글자`)
  throws(() => decodeHeader('1p-----k'), /다 있지 않/)
  rejects(H + '-', /잘렸/, 'dy가 없다')
  rejects(H + 'V', /잘렸/, '숫자가 끝나지 않았다')
  rejects(H + '--' + '-V', /잘렸/)
  rejects(HP + '--', /잘렸/, '필압 글자가 없다')
  rejects(HP + '---' + '--', /잘렸/)
  rejects(HP + '---' + 'V', /잘렸/)
  // 조사 때의 시험: 'h'는 "뒤에 더 있음" 글자
  rejects('1p-----k0h', /잘렸/)

  // 바른 글자열을 앞에서부터 자르면, 점이 끝나는 자리에서만 읽힌다
  const rand = rng(21)
  for (const style of [PEN, MOUSE_PEN]) {
    const n = 25
    const pts = randomPoints(rand, n)
    const whole = encodeStroke(style, pts, n)
    const { ends } = refDecodePoints(whole, style.pressure)
    for (let len = 0; len <= whole.length; len++) {
      const prefix = whole.slice(0, len)
      const complete = ends.indexOf(len) + 1 // 이 길이에서 끝나는 점이 몇 번째인가 (없으면 0)
      if (complete > 0) {
        const back = decodeStroke(prefix)
        eq(back.n, complete)
        eq(back.pts, (style.pressure ? pts : withHalfPressure(pts)).slice(0, complete * 3))
      } else {
        throws(() => decodeStroke(prefix), Error, `길이 ${len}`)
      }
    }
  }
})

test('복호기: MAX_STROKE_CHARS(4000글자)보다 길면 거절', () => {
  eq(MAX_STROKE_CHARS, 4000)
  // 4000글자: 머리 9 + 3글자 점 1개 + 2글자 점 1994개. 복호기는 받는다
  const exact = H + 'V0-' + '--'.repeat(1994)
  eq(exact.length, 4000)
  eq(decodeStroke(exact).n, 1995)
  // 4001글자
  const over = H + 'V0-' + 'V0-' + '--'.repeat(1993)
  eq(over.length, 4001)
  rejects(over, /너무 깁니다/)
  rejects(H + '--'.repeat(5000), /너무 깁니다/)
  rejects('1'.repeat(100000), /너무 깁니다/, '머리를 보기 전에 길이부터 본다')
  // 조각으로 넣어도 합쳐서 4000글자까지
  const decoder = new StrokeDecoder()
  decoder.feed(H)
  for (let i = 0; i < 1995; i++) decoder.feed('--')
  eq(decoder.count, 1995)
  eq(decoder.feed('-'), 0, '3999 + 1 = 4000글자까지는 받는다')
  throws(() => decoder.feed('-'), /너무 깁니다/)
  throws(() => decoder.feed(''), /너무 깁니다/, '그 뒤로는 계속 같은 오류')
  eq(decoder.count, 1995, '오류 전에 읽은 점은 남아 있다')
})

test('복호기: 글자열이 아닌 것', () => {
  for (const value of [undefined, null, 123, {}, [], ['1p-----k---'], true, Symbol('s')]) {
    throws(() => decodeStroke(value), TypeError)
    throws(() => decodeHeader(value), TypeError)
    throws(() => new StrokeDecoder().feed(value), TypeError)
  }
  // 오류 뒤의 복호기는 다시 쓸 수 없다
  const decoder = new StrokeDecoder()
  throws(() => decoder.feed(null), TypeError)
  throws(() => decoder.feed('1p-----k---'), TypeError)
})

test('복호기: 아무 글자나 넣어도 "읽거나, Error를 내거나" 둘 중 하나 (아무 글자열 5천 개 + 망가뜨린 선 5천 개)', (t) => {
  const rand = rng(1234)
  const anyChar = () => (rand() < 0.97 ? ALPHABET[int(rand, 0, 63)] : String.fromCharCode(int(rand, 0, 300)))
  let accepted = 0
  let rejected = 0
  const check = (str) => {
    let back
    try {
      back = decodeStroke(str)
    } catch (error) {
      assert.ok(error instanceof Error && error.message.startsWith('선 글자열을 읽을 수 없습니다'), error.message)
      rejected++
      return
    }
    accepted++
    // 읽힌 것은 모두 판 안의 정수이고, 4000글자 이하다
    ok(str.length <= MAX_STROKE_CHARS)
    ok(back.n >= 1 && back.pts.length === back.n * 3)
    for (let k = 0; k < back.n; k++) {
      const x = back.pts[k * 3]
      const y = back.pts[k * 3 + 1]
      const p = back.pts[k * 3 + 2]
      assert.ok(Number.isInteger(x) && x >= 0 && x <= GRID_W, `x ${x}`)
      assert.ok(Number.isInteger(y) && y >= 0 && y <= GRID_H, `y ${y}`)
      assert.ok(p >= 0 && p <= 1, `p ${p}`)
    }
    // 읽은 것을 다시 쓰면 같은 선이 된다 (글자열은 다를 수 있다: 숫자를 더 길게 쓴 글자열도 읽어 주기 때문)
    const again = encodeStroke(back.style, back.pts, back.n)
    ok(again.length <= str.length, '다시 쓴 글자열이 더 길어지지는 않는다')
    ok(STROKE_PATTERN.test(again))
    eq(decodeStroke(again), back)
  }
  // 아무 글자열
  for (let i = 0; i < 5000; i++) {
    const len = int(rand, 0, 30)
    let str = rand() < 0.8 ? (rand() < 0.5 ? H : HP) : ''
    for (let k = 0; k < len; k++) str += anyChar()
    check(str)
  }
  // 바른 선의 글자를 1~3군데 바꾸거나, 끼워 넣거나, 뺀 것
  for (let i = 0; i < 5000; i++) {
    const n = int(rand, 1, 12)
    let str = encodeStroke(randomStyle(rand), randomPoints(rand, n), n)
    for (let edits = int(rand, 1, 3); edits > 0; edits--) {
      const at = int(rand, 0, str.length)
      const kind = rand()
      if (kind < 0.5) str = str.slice(0, at) + anyChar() + str.slice(at + 1)
      else if (kind < 0.75) str = str.slice(0, at) + anyChar() + str.slice(at)
      else str = str.slice(0, at) + str.slice(at + 1)
    }
    check(str)
  }
  // 두 갈래를 모두 충분히 지났는지 (씨앗이 정해져 있어 늘 같은 수다)
  ok(accepted > 500 && rejected > 2500, `읽음 ${accepted}, 거절 ${rejected}`)
  t.diagnostic(`읽은 글자열 ${accepted}개, 거절한 글자열 ${rejected}개`)
})

// ── 가장 긴 선과 길이 한도 ─────────────────────────────────────────────────

test('가장 긴 선: 점 402개가 모두 가장 큰 차이 + 필압이면 3,627글자', () => {
  const pts = []
  for (let i = 0; i < 402; i++) pts.push(i % 2 ? 0 : GRID_W, i % 2 ? 0 : GRID_H, (i % 64) / 63)
  const str = encodeStroke(PEN, pts, 402)
  eq(str.length, 3627)
  eq(str.length, HEADER_LENGTH + 402 * 9)
  ok(str.length < MAX_STROKE_CHARS)
  ok(STROKE_PATTERN.test(str))
  eq(decodeStroke(str).pts, pts)
  eq(INK.maxControlPoints + 2, 402, '조절점 400개 규칙에서 나올 수 있는 가장 많은 점')
  // 조각으로 만들 때는 length로 한도를 본다
  const encoder = new StrokeEncoder(PEN)
  for (let i = 0; i < 402; i++) encoder.add(pts[i * 3], pts[i * 3 + 1], i % 64)
  eq(encoder.length, 3627)
})

test('encodeStroke는 저장할 수 없을 만큼 긴 글자열을 만들지 않는다 (정규식의 점 글자 3990개까지)', () => {
  eq(STROKE_PATTERN.source, '^1[ph][-0-9A-Z_a-z]{6}[-0-4][-0-9A-Z_a-z]{2,3990}$')
  const worst = (n) => {
    const pts = []
    for (let i = 0; i < n; i++) pts.push(i % 2 ? 0 : GRID_W, i % 2 ? 0 : GRID_H, 1)
    return pts
  }
  const fits = encodeStroke(PEN, worst(443), 443) // 9 + 443 × 9 = 3996
  eq(fits.length, 3996)
  ok(STROKE_PATTERN.test(fits))
  eq(decodeStroke(fits).n, 443)
  throws(() => encodeStroke(PEN, worst(444), 444), RangeError, '9 + 444 × 9 = 4005글자')
  ok(/너무 깁니다/.test(messageOf(() => encodeStroke(PEN, worst(444), 444))))
  // 딱 한도: 점 글자 3990개 (필압 없는 같은 점 1995개) → 전체 3999글자
  const same = (n) => new Array(n * 3).fill(7)
  const atLimit = encodeStroke(MOUSE_PEN, same(1995), 1995)
  eq(atLimit.length, 3999)
  ok(STROKE_PATTERN.test(atLimit))
  eq(decodeStroke(atLimit).n, 1995)
  throws(() => encodeStroke(MOUSE_PEN, same(1996), 1996), RangeError)
  // 4000글자짜리는 복호기는 받지만 정규식(= 보안 규칙)은 받지 않는다. 그래서 부호기는 3999글자에서 멈춘다.
  const exact4000 = H + 'V0-' + '--'.repeat(1994)
  eq(decodeStroke(exact4000).n, 1995)
  ok(!STROKE_PATTERN.test(exact4000))
})

// ── 보안 규칙용 정규식 ─────────────────────────────────────────────────────

test('STROKE_PATTERN: 바른 글자열은 받고, 틀린 글자·깃발·머리뿐인 글자열은 거절', () => {
  ok(STROKE_PATTERN.test('1pAYK1-k0VlIVlIV'))
  ok(STROKE_PATTERN.test('1hztRT4--c5EB'))
  ok(STROKE_PATTERN.test('1p-----0---'), '가장 짧은 선')
  ok(!STROKE_PATTERN.test('1pAYK1-k0'), '머리뿐')
  ok(!STROKE_PATTERN.test('1pAYK1-k0V'), '점 글자 하나')
  ok(!STROKE_PATTERN.test(''), '빈 글자열')
  ok(!STROKE_PATTERN.test('2pAYK1-k0VlIVlIV'), '버전 2')
  ok(!STROKE_PATTERN.test('1xAYK1-k0VlIVlIV'), '모르는 종류')
  ok(!STROKE_PATTERN.test('1PAYK1-k0VlIVlIV'), '대문자 종류')
  for (const ch of ['+', '/', '=', ' ', '.', '\n', '가', '$']) {
    ok(!STROKE_PATTERN.test('1pAY' + ch + '1-k0VlIVlIV'), `머리의 ${JSON.stringify(ch)}`)
    ok(!STROKE_PATTERN.test('1pAYK1-k0VlI' + ch + 'lIV'), `점의 ${JSON.stringify(ch)}`)
    ok(!STROKE_PATTERN.test('1pAYK1-k0VlIVlIV' + ch), `끝의 ${JSON.stringify(ch)}`)
  }
  for (let flags = 0; flags < 64; flags++) {
    eq(STROKE_PATTERN.test('1pAYK1-k' + ALPHABET[flags] + '---'), flags <= 5, `깃발 ${flags}`)
  }
  ok(!STROKE_PATTERN.global && !STROKE_PATTERN.sticky, 'test()를 여러 번 불러도 결과가 같다')
  ok(STROKE_PATTERN.source.startsWith('^' + CODEC_VERSION))
})

// ── 크기 ───────────────────────────────────────────────────────────────────

test('크기: 손글씨처럼 촘촘한 점은 점마다 3~5글자', () => {
  // 조절점 사이가 0.5~2 bu(16~64 gu)쯤일 때. 정확한 숫자는 보고서에 따로 적는다.
  const rand = rng(77)
  let chars = 0
  let points = 0
  for (let i = 0; i < 300; i++) {
    const n = int(rand, 5, 40)
    const pts = handwritingPoints(rand, n, 40)
    chars += encodeStroke(PEN, pts, n).length - HEADER_LENGTH
    points += n
  }
  const perPoint = chars / points
  ok(perPoint > 3 && perPoint < 5, `점마다 ${perPoint.toFixed(2)}글자`)
})
