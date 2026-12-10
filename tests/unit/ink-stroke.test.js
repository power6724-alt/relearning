// Stroke 만들기·읽기, 격자 맞추기, 허용 오차, 윤곽 만들기 시험 (docs/board-design.md 4.2, 8.1).
// 윤곽은 "불린 명령을 적어 두는 가짜 path"로 본다. 화면(Path2D)이 없어도 된다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  quantizePoint,
  quantizePressure,
  simplifyTolerance,
  flattenTolerance,
  setPenThinning,
  getPenThinning,
  strokeThinning,
  createStroke,
  strokeFromData,
  buildStrokePath,
  strokeCssColor,
  strokeAlpha,
  parseCssColor,
  widthToGu,
} from '../../src/board/ink/stroke.js'
import { STROKE_PATTERN, StrokeEncoder, encodeStroke, decodeStroke } from '../../src/board/ink/codec.js'
import { StreamSimplifier } from '../../src/board/ink/simplify.js'
import {
  GRID,
  GRID_W,
  GRID_H,
  INK,
  DASH,
  PEN_WIDTHS,
  HIGHLIGHTER_WIDTHS,
  PEN_COLORS,
  DEFAULT_PENS,
} from '../../src/board/config.js'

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
const near = (a, b, eps, msg) => {
  assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} ≈ ${b} (±${eps})`)
  checks++
}
/** 숫자 배열 두 개가 칸마다 거의 같다 (윤곽의 좌표는 계산 순서에 따라 마지막 자리가 다를 수 있다) */
const nearAll = (actual, expected, msg, eps = 1e-9) => {
  assert.equal(actual.length, expected.length, msg)
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= eps, `${msg ?? ''} [${i}] ${v} ≈ ${expected[i]}`))
  checks++
}
// 시험이 하나라도 화면용 필압 값을 바꾼 채로 끝나지 않게
after(() => {
  setPenThinning(INK.penThinning)
  console.log(`ink-stroke: 확인 ${checks}건`)
})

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

/** 4.1의 식: 반지름 = 0.5 × 굵기 × (1 − thinning + 2 × thinning × p) */
const radius = (width, thinning, p) => 0.5 * width * (1 - thinning + 2 * thinning * p)

const ID = '-P7fxlVpp2VOkZSVRdrs'
const PEN = { kind: 'p', color: 0x2e3542, width: 48, dash: 0, pressure: true }
const MOUSE_PEN = { kind: 'p', color: 0x2e3542, width: 48, dash: 0, pressure: false }
const HIGHLIGHTER = { kind: 'h', color: 0xff971e, width: 320, dash: 0, pressure: false }

function randomStyle(rand) {
  const kind = rand() < 0.7 ? 'p' : 'h'
  const widths = kind === 'p' ? PEN_WIDTHS : HIGHLIGHTER_WIDTHS
  return {
    kind,
    color: parseCssColor(PEN_COLORS[int(rand, 0, PEN_COLORS.length - 1)]),
    width: widthToGu(widths[int(rand, 0, widths.length - 1)]),
    dash: int(rand, 0, 2),
    pressure: kind === 'p' && rand() < 0.7,
  }
}

/** 손글씨 비슷한 조절점들: 부드럽게 방향이 바뀌고, 가끔 꺾이고(같은 점 두 번), 필압이 천천히 변한다 */
function handwriting(rand, n, step = 60) {
  const pts = []
  let x = int(rand, 3000, GRID_W - 3000)
  let y = int(rand, 3000, GRID_H - 3000)
  let angle = rand() * Math.PI * 2
  let p = 0.2 + rand() * 0.5
  for (let i = 0; i < n; i++) {
    if (i > 0 && rand() < 0.1) {
      // 꺾인 모서리: 같은 점을 한 번 더 넣고 방향을 크게 바꾼다
      pts.push(x, y, pts[pts.length - 1])
      angle += 1.5 + rand() * 2
      if (++i >= n) break
    }
    angle += (rand() - 0.5) * 0.9
    const len = step * (0.3 + rand() * 1.4)
    x = clamp(Math.round(x + Math.cos(angle) * len), 0, GRID_W)
    y = clamp(Math.round(y + Math.sin(angle) * len), 0, GRID_H)
    p = clamp(p + (rand() - 0.5) * 0.12, 0, 1)
    pts.push(x, y, quantizePressure(p / INK.pressureGain, true))
  }
  return pts
}

/** 불린 명령을 차례로 적어 두는 가짜 path. 어떤 이름의 명령이든 받는다 */
function recorder() {
  const cmds = []
  const path = new Proxy(
    {},
    {
      get: (_, name) =>
        (...args) => {
          cmds.push([name, ...args])
        },
    },
  )
  return { path, cmds }
}
function record(shape) {
  const { path, cmds } = recorder()
  const returned = buildStrokePath(shape, path)
  assert.equal(returned, path, 'buildStrokePath는 받은 path를 그대로 돌려준다')
  return cmds
}

/** 명령열을 moveTo로 시작하는 조각(subpath)들로 나눈다 */
function subpaths(cmds) {
  const list = []
  for (const cmd of cmds) {
    if (cmd[0] === 'moveTo') list.push([])
    assert.ok(list.length > 0, `첫 명령은 moveTo여야 한다 (${cmd[0]})`)
    list[list.length - 1].push(cmd)
  }
  return list
}
/** 명령들이 닿을 수 있는 가장 큰 사각형 (호는 원 전체로 본다) */
function extent(cmds) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  const grow = (x, y, r = 0) => {
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(r), `숫자가 아닌 좌표 (${x}, ${y}, ${r})`)
    minX = Math.min(minX, x - r)
    minY = Math.min(minY, y - r)
    maxX = Math.max(maxX, x + r)
    maxY = Math.max(maxY, y + r)
  }
  for (const [name, ...a] of cmds) {
    if (name === 'moveTo' || name === 'lineTo') grow(a[0], a[1])
    else if (name === 'arc') grow(a[0], a[1], a[2])
    else if (name === 'quadraticCurveTo') {
      grow(a[0], a[1])
      grow(a[2], a[3])
    } else assert.equal(name, 'closePath', `모르는 명령 ${String(name)}`)
  }
  return [minX, minY, maxX, maxY]
}
/** 가로로 겹치는 조각들을 하나로 묶어 [왼쪽, 오른쪽] 구간들로 (점선의 조각 수를 세는 데 쓴다) */
function piecesAlongX(cmds) {
  const spans = subpaths(cmds)
    .map((sub) => extent(sub))
    .map(([minX, , maxX]) => [minX, maxX])
    .sort((a, b) => a[0] - b[0])
  const merged = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last && span[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], span[1])
    else merged.push([...span])
  }
  return merged
}
const arcsOf = (cmds) => cmds.filter((cmd) => cmd[0] === 'arc')

/** 닫힌 윤곽인가: 조각마다 moveTo로 시작해 closePath로 끝난다 */
function assertClosed(cmds, msg = '') {
  const subs = subpaths(cmds)
  ok(subs.length >= 1, `${msg} 조각이 하나 이상`)
  for (const sub of subs) {
    assert.equal(sub[0][0], 'moveTo')
    assert.equal(sub[sub.length - 1][0], 'closePath', `${msg} 조각은 closePath로 끝난다`)
    assert.equal(sub.filter((cmd) => cmd[0] === 'closePath').length, 1)
    assert.ok(sub.length >= 3, '점 하나짜리 조각은 없다')
  }
  checks++
  return subs
}

// ── quantizePoint ──────────────────────────────────────────────────────────

test('quantizePoint: bu × 32를 반올림하고 판 안으로 자른다', () => {
  eq(GRID, 32)
  eq(quantizePoint(0, 0), [0, 0])
  eq(quantizePoint(1920, 1080), [GRID_W, GRID_H])
  eq(quantizePoint(1, 1), [32, 32])
  eq(quantizePoint(1.5, 2.25), [48, 72])
  eq(quantizePoint(959.99, 540.01), [30720, 17280])
  // 반올림: 0.48 → 0, 0.512 → 1, 꼭 절반(0.5)은 위로
  eq(quantizePoint(0.015, 0.016), [0, 1])
  eq(quantizePoint(100 + 1 / 64, 200 + 3 / 64), [3201, 6402], '3200.5 → 3201, 6401.5 → 6402')
  eq(quantizePoint(1 / 64 - 1e-9, 1 / 64 + 1e-9), [0, 1])
  // 판 밖은 가장자리로
  eq(quantizePoint(-5, -5), [0, 0])
  eq(quantizePoint(2000, 1100), [GRID_W, GRID_H])
  eq(quantizePoint(1920.4, -0.4), [GRID_W, 0])
  eq(quantizePoint(-1e12, 1e12), [0, GRID_H])
  eq(quantizePoint(Infinity, -Infinity), [GRID_W, 0])
  eq(quantizePoint(1081, 1081), [1081 * 32, GRID_H], '세로가 더 짧다')
  // -0과 NaN도 부호기가 받는 값(0)이 된다
  const edge = quantizePoint(-1 / 64, -0)
  ok(Object.is(edge[0], 0) && Object.is(edge[1], 0), '-0이 아니라 0')
  eq(quantizePoint(NaN, undefined), [0, 0])

  // 아무 값이나: 늘 판 안의 정수이고, 판 안의 값이면 격자까지 0.5 gu(1/64 bu) 이내
  const rand = rng(1)
  const encoder = new StrokeEncoder(MOUSE_PEN)
  for (let i = 0; i < 20000; i++) {
    const xBu = -200 + rand() * 2320
    const yBu = -200 + rand() * 1480
    const [x, y] = quantizePoint(xBu, yBu)
    assert.ok(Number.isInteger(x) && x >= 0 && x <= GRID_W, `x ${x}`)
    assert.ok(Number.isInteger(y) && y >= 0 && y <= GRID_H, `y ${y}`)
    if (xBu >= 0 && xBu <= 1920) assert.ok(Math.abs(x / GRID - xBu) <= 1 / 64 + 1e-9)
    else assert.equal(x, xBu < 0 ? 0 : GRID_W)
    if (yBu >= 0 && yBu <= 1080) assert.ok(Math.abs(y / GRID - yBu) <= 1 / 64 + 1e-9)
    else assert.equal(y, yBu < 0 ? 0 : GRID_H)
    encoder.add(x, y) // 부호기가 오류 없이 받는다
  }
  checks += 20000
  eq(encoder.count, 20000)
  // 이미 격자 위에 있는 값은 그대로다 (다시 맞춰도 달라지지 않는다)
  for (let i = 0; i < 2000; i++) {
    const x = int(rand, 0, GRID_W)
    const y = int(rand, 0, GRID_H)
    eq(quantizePoint(x / GRID, y / GRID), [x, y])
  }
})

// ── quantizePressure ───────────────────────────────────────────────────────

test('quantizePressure: 기기 필압 × 1.3(1을 넘으면 1)을 64단계에 맞춘다. 정확히 k / 63', () => {
  eq(INK.pressureGain, 1.3)
  eq(quantizePressure(0, true), 0)
  eq(quantizePressure(1, true), 1)
  eq(quantizePressure(0.5, true), 41 / 63, '0.65 × 63 = 40.95 → 41')
  eq(quantizePressure(0.74, true), 61 / 63, '교사용 탭의 최대 필압 0.74 → 0.962 × 63 = 60.6 → 61')
  eq(quantizePressure(1 / 1.3, true), 1)
  eq(quantizePressure(0.8, true), 1, '1을 넘으면 1')
  eq(quantizePressure(0.385, true), 32 / 63, '기기 필압 0.385쯤이 "보통"(0.5 근처)')
  // 가늘게 훑기: 결과는 언제나 k / 63과 비트까지 같고, 부호기가 같은 k로 되돌린다
  const seen = new Set()
  for (let i = 0; i <= 10000; i++) {
    const raw = i / 10000
    const p = quantizePressure(raw, true)
    const k = Math.round(p * 63)
    assert.ok(Number.isInteger(k) && k >= 0 && k <= 63)
    assert.ok(Object.is(p, k / 63), `raw ${raw} → ${p}`)
    assert.ok(Math.abs(p - Math.min(1, raw * 1.3)) <= 0.5 / 63 + 1e-12, '가장 가까운 단계')
    seen.add(k)
  }
  checks += 30000
  eq(seen.size, 64, '64단계가 모두 나온다')
  // 필압 글자로 저장했다 읽어도 같은 숫자
  for (let k = 0; k <= 63; k++) {
    const p = k / 63
    const back = decodeStroke(encodeStroke(PEN, [5, 5, p], 1)).pts[2]
    ok(Object.is(back, p), `k = ${k}`)
  }
  // 필압을 쓰지 않는 선(마우스·손가락·형광펜)은 언제나 0.5
  for (const raw of [0, 0.2, 0.5, 1, NaN, undefined, -3]) eq(quantizePressure(raw, false), 0.5)
  // 이상한 값도 0..1 안으로
  eq(quantizePressure(-0.2, true), 0)
  eq(quantizePressure(NaN, true), 0)
  eq(quantizePressure(undefined, true), 0)
  eq(quantizePressure(7, true), 1)
  eq(quantizePressure(Infinity, true), 1)
  ok(Object.is(quantizePressure(-0, true), 0), '-0이 아니라 0')
})

// ── 허용 오차 ──────────────────────────────────────────────────────────────

test('simplifyTolerance: max(0.15px ÷ 배율 × 32, 굵기의 3%, 1 gu). 어느 배율에서도 1 gu 아래로 내려가지 않는다', () => {
  const w1 = widthToGu(1) // 32
  const w15 = widthToGu(1.5) // 48
  // 가장 가는 펜(1 bu)
  near(simplifyTolerance(w1, 0.5), 9.6, 1e-12, '50%')
  near(simplifyTolerance(w1, 1), 4.8, 1e-12, '100%')
  eq(simplifyTolerance(w1, 5), 1, '500%: 0.96 → 바닥 1')
  eq(simplifyTolerance(w1, 15), 1, '1500%: 0.32 → 바닥 1')
  // 기본 펜(1.5 bu): 확대하면 굵기의 3%(1.44 gu)가 바닥
  near(simplifyTolerance(w15, 0.5), 9.6, 1e-12)
  near(simplifyTolerance(w15, 1), 4.8, 1e-12)
  near(simplifyTolerance(w15, 5), 1.44, 1e-12)
  near(simplifyTolerance(w15, 15), 1.44, 1e-12)
  // 굵은 형광펜(20 bu = 640 gu): 굵기의 3% = 19.2 gu가 늘 가장 크다
  for (const s of [0.5, 1, 5, 15]) near(simplifyTolerance(640, s), 19.2, 1e-12)
  // 식 그대로인지, 그리고 바닥
  const rand = rng(2)
  for (const s of [0.5, 1, 5, 15, 0.3657, 2, 14.999]) {
    for (const width of [1, 16, 32, 48, 128, 192, 256, 320, 384, 640, 4095]) {
      const tol = simplifyTolerance(width, s)
      eq(tol, Math.max((0.15 * 32) / s, 0.03 * width, 1), `굵기 ${width}, 배율 ${s}`)
      ok(tol >= 1, '1 gu 이상')
    }
  }
  for (let i = 0; i < 2000; i++) {
    const tol = simplifyTolerance(int(rand, 1, 4095), 0.05 + rand() * 20)
    assert.ok(tol >= 1 && Number.isFinite(tol))
  }
  checks += 2000
  // 배율이 작을수록(멀리서 쓸수록) 오차를 더 허용한다
  ok(simplifyTolerance(48, 0.5) > simplifyTolerance(48, 1) && simplifyTolerance(48, 1) > simplifyTolerance(48, 5))
  // 배율이 이상하면 100%로 본다 (오차가 끝없이 커지거나 NaN이 되지 않게)
  for (const bad of [0, -1, NaN, undefined, Infinity]) near(simplifyTolerance(48, bad), 4.8, 1e-12, `배율 ${bad}`)
  eq(simplifyTolerance(NaN, 15), 1)
})

test('flattenTolerance: max(0.75 gu, 굵기의 1%)', () => {
  eq(flattenTolerance(32), 0.75)
  eq(flattenTolerance(48), 0.75)
  eq(flattenTolerance(75), 0.75)
  near(flattenTolerance(128), 1.28, 1e-12)
  near(flattenTolerance(640), 6.4, 1e-12, '20 bu 형광펜: 0.2 bu')
  for (const width of [1, 32, 48, 74, 76, 192, 320, 4095]) eq(flattenTolerance(width), Math.max(0.75, 0.01 * width))
  eq(flattenTolerance(NaN), 0.75)
  eq(flattenTolerance(-5), 0.75)
  // 15배 확대에서도 화면에서는 0.35px쯤: 0.75 gu = 0.0234 bu
  ok((flattenTolerance(48) / GRID) * 15 < 0.4)
})

// ── 색과 굵기 ──────────────────────────────────────────────────────────────

test('widthToGu: 1.5 → 48. 펜·형광펜의 모든 굵기가 정수 gu가 된다', () => {
  eq(widthToGu(1.5), 48)
  eq(widthToGu(1), 32)
  eq(PEN_WIDTHS.map(widthToGu), [32, 48, 64, 96, 128, 160, 192])
  eq(HIGHLIGHTER_WIDTHS.map(widthToGu), [256, 320, 384, 448, 512, 576, 640])
  eq(widthToGu(DEFAULT_PENS.pen.width), 48)
  eq(widthToGu(DEFAULT_PENS.highlighter.width), 320)
  // 저장할 수 있는 범위(1 ~ 4095 gu) 안으로
  eq(widthToGu(0), 1)
  eq(widthToGu(0.001), 1)
  eq(widthToGu(-3), 1)
  eq(widthToGu(127.97), 4095)
  eq(widthToGu(128), 4095)
  eq(widthToGu(1e9), 4095)
  eq(widthToGu(1 / 32), 1)
  eq(widthToGu(0.05), 2, '1.6 → 2')
  for (const value of [NaN, Infinity, -Infinity, undefined, null, '1.5', {}, [2]]) throws(() => widthToGu(value), TypeError)
  // 돌려준 값은 언제나 부호기가 받는 굵기다
  const rand = rng(3)
  for (let i = 0; i < 2000; i++) {
    const width = widthToGu(rand() * 200 - 20)
    assert.ok(Number.isInteger(width) && width >= 1 && width <= 4095)
    assert.equal(decodeStroke(encodeStroke({ ...PEN, width }, [1, 1, 0.5], 1)).style.width, width)
  }
  checks += 2000
})

test("parseCssColor: '#RRGGBB' → 0xRRGGBB (대문자·소문자). 다른 모양은 오류", () => {
  eq(parseCssColor('#2E3542'), 0x2e3542)
  eq(parseCssColor('#2e3542'), 0x2e3542)
  eq(parseCssColor('#000000'), 0)
  eq(parseCssColor('#FFFFFF'), 0xffffff)
  eq(parseCssColor('#ffFFff'), 0xffffff)
  eq(parseCssColor('#0A99FF'), 0x0a99ff)
  eq(PEN_COLORS.map(parseCssColor), [0x2e3542, 0xff508b, 0xff971e, 0xfcd718, 0x29b9b6, 0x0a99ff, 0x8873f3, 0xffffff])
  const bad = [
    '', '#', '#FFF', '#2E354', '#2E35422', '2E3542', '#2E354G', '#2E3542 ', ' #2E3542', '#2E3542\n', 'red',
    'rgb(46, 53, 66)', '#2E3542FF', '0x2E3542', '#-12345', '#12 456', '#１２３４５６',
  ]
  for (const css of bad) throws(() => parseCssColor(css), RangeError, JSON.stringify(css))
  for (const value of [undefined, null, 0x2e3542, {}, ['#2E3542'], true]) throws(() => parseCssColor(value), TypeError)
})

test("strokeCssColor: '#rrggbb' 소문자 6글자. parseCssColor와 서로 되돌린다", () => {
  eq(strokeCssColor({ color: 0x2e3542 }), '#2e3542')
  eq(strokeCssColor({ color: 0 }), '#000000')
  eq(strokeCssColor({ color: 0xffffff }), '#ffffff')
  eq(strokeCssColor({ color: 0x00000a }), '#00000a')
  eq(strokeCssColor({ color: 0x0a99ff }), '#0a99ff', '앞의 0을 빠뜨리지 않는다')
  for (const css of PEN_COLORS) eq(strokeCssColor({ color: parseCssColor(css) }), css.toLowerCase())
  const rand = rng(4)
  for (let i = 0; i < 3000; i++) {
    const color = int(rand, 0, 0xffffff)
    const css = strokeCssColor({ color })
    assert.ok(/^#[0-9a-f]{6}$/.test(css), css)
    assert.equal(parseCssColor(css), color)
  }
  checks += 3000
  // Stroke에서도
  eq(strokeCssColor(createStroke(ID, HIGHLIGHTER, [10, 10, 0.5], 1)), '#ff971e')
})

test('strokeAlpha: 형광펜 0.5, 펜 1', () => {
  eq(INK.highlighterAlpha, 0.5)
  eq(strokeAlpha({ kind: 'h' }), 0.5)
  eq(strokeAlpha({ kind: 'p' }), 1)
  eq(strokeAlpha(createStroke(ID, HIGHLIGHTER, [10, 10, 0.5], 1)), 0.5)
  eq(strokeAlpha(createStroke(ID, PEN, [10, 10, 0.5], 1)), 1)
  eq(strokeAlpha(createStroke(ID, MOUSE_PEN, [10, 10, 0.5], 1)), 1)
})

// ── createStroke / strokeFromData ──────────────────────────────────────────

test('createStroke: 4.2의 칸을 모두 채우고, 만든 뒤에는 바꿀 수 없다', () => {
  const pts = [10000, 10000, 32 / 63, 10000, 12000, 1, 10000, 12000, 0, 12000, 12000, 5 / 63]
  const stroke = createStroke(ID, PEN, pts, 4)
  eq(Object.keys(stroke), ['id', 'kind', 'color', 'width', 'dash', 'pressure', 'pts', 'n', 'bounds', 'data'])
  eq(stroke.id, ID)
  eq(stroke.kind, 'p')
  eq(stroke.color, 0x2e3542)
  eq(stroke.width, 48)
  eq(stroke.dash, 0)
  eq(stroke.pressure, true)
  eq(stroke.pts, pts)
  eq(stroke.n, 4)
  eq(stroke.data, '1pAYK1-k0VlIVlIV-Vx2z---Vx2-4', '손으로 계산한 글자열 (ink-codec 시험과 같은 선)')
  eq(stroke.data, encodeStroke(PEN, pts, 4))
  ok(STROKE_PATTERN.test(stroke.data))
  // bounds: 점들의 사각형을 가장 큰 반지름(필압 1 → 0.65 × 굵기)만큼 넓힌 것
  const r = radius(48, 0.3, 1)
  near(r, 31.2, 1e-9)
  eq(stroke.bounds.length, 4)
  near(stroke.bounds[0], 10000 - r, 1e-9)
  near(stroke.bounds[1], 10000 - r, 1e-9)
  near(stroke.bounds[2], 12000 + r, 1e-9)
  near(stroke.bounds[3], 12000 + r, 1e-9)
  // pts는 복사본이다: 넘겨준 배열을 나중에 바꿔도 선은 그대로
  ok(stroke.pts !== pts)
  ok(Array.isArray(stroke.pts))
  pts[0] = 0
  eq(stroke.pts[0], 10000)
  // 얼려 있다: 칸을 바꾸거나 덧붙일 수 없다 (Path2D 같은 것은 WeakMap에 둔다)
  ok(Object.isFrozen(stroke))
  throws(() => {
    stroke.path = {}
  }, TypeError)
  throws(() => {
    stroke.color = 0xff0000
  }, TypeError)
  throws(() => {
    delete stroke.data
  }, TypeError)
  // WeakMap의 열쇠로 쓸 수 있다
  const cache = new WeakMap()
  cache.set(stroke, 'path')
  eq(cache.get(stroke), 'path')
  // style 객체와 이어져 있지 않다
  const style = { ...PEN }
  const other = createStroke(ID, style, [1, 2, 0.5], 1)
  style.width = 999
  style.color = 0
  eq(other.width, 48)
  eq(other.color, 0x2e3542)
  // 앞의 n개만 쓴다
  eq(createStroke(ID, PEN, [1, 2, 0, 3, 4, 1, 99999, 99999, 9], 2).pts, [1, 2, 0, 3, 4, 1])
})

test('createStroke → data → strokeFromData: 모든 칸이 같다 (아무 선 2000개, 꺾인 모서리 포함)', () => {
  const rand = rng(5)
  let corners = 0
  let chars = 0
  let points = 0
  for (let iter = 0; iter < 2000; iter++) {
    const style = randomStyle(rand)
    const n = int(rand, 1, 80)
    const pts = handwriting(rand, n)
    const stroke = createStroke(ID, style, pts, n)
    const back = strokeFromData(ID, stroke.data)
    eq(back, stroke)
    ok(back !== stroke && back.pts !== stroke.pts && back.bounds !== stroke.bounds, '새 객체')
    ok(Object.isFrozen(back))
    eq(Object.keys(back), Object.keys(stroke), '칸의 순서까지 같다')
    // 숫자: 좌표는 넣은 그대로, 필압은 필압 있는 선이면 그대로, 없으면 0.5
    for (let i = 0; i < n; i++) {
      assert.equal(stroke.pts[i * 3], pts[i * 3])
      assert.equal(stroke.pts[i * 3 + 1], pts[i * 3 + 1])
      assert.ok(Object.is(stroke.pts[i * 3 + 2], style.pressure ? pts[i * 3 + 2] : 0.5))
      if (i > 0 && pts[i * 3] === pts[i * 3 - 3] && pts[i * 3 + 1] === pts[i * 3 - 2]) corners++
    }
    eq(stroke.n, n)
    eq(stroke.pts.length, n * 3)
    eq({ kind: stroke.kind, color: stroke.color, width: stroke.width, dash: stroke.dash, pressure: stroke.pressure }, style)
    // 한 번 더 저장해도 같은 글자열
    eq(createStroke(ID, style, back.pts, back.n).data, stroke.data)
    chars += stroke.data.length
    points += n
  }
  ok(corners > 2000, `같은 점이 두 번 이어진 곳 ${corners}군데가 그대로 남았다`)
  ok(points > 60000 && chars > points * 3, `점 ${points}개, 글자 ${chars}개`)
})

test('꺾인 모서리(같은 점 두 번)가 든 선이 그대로 돌아온다', () => {
  // ㄴ 모양: 아래로 내려갔다가 꺾어서 오른쪽으로
  const pts = [10000, 10000, 0.5, 10000, 12000, 0.5, 10000, 12000, 0.5, 12000, 12000, 0.5]
  for (const style of [PEN, MOUSE_PEN, HIGHLIGHTER, { ...PEN, dash: DASH.dashed }]) {
    const stroke = createStroke(ID, style, pts, 4)
    eq(stroke.n, 4, '점 4개가 그대로')
    eq(stroke.pts.slice(3, 5), [10000, 12000])
    eq(stroke.pts.slice(6, 8), [10000, 12000])
    const back = strokeFromData(ID, stroke.data)
    eq(back, stroke)
    eq(back.pts.filter((_, i) => i % 3 !== 2), [10000, 10000, 10000, 12000, 10000, 12000, 12000, 12000])
    // 윤곽도 같다
    eq(record(back), record(stroke))
  }
})

test('createStroke는 저장되는 값으로 맞춘다: 필압은 가장 가까운 k/63, 필압 없는 선은 0.5, -0은 0', () => {
  // 격자에 맞추지 않은 필압을 넣어도, 선의 숫자는 저장했다 읽은 것과 같다
  const loose = createStroke(ID, PEN, [100, 200, 0.5, 300, 400, 0.123, 500, 600, 0.999], 3)
  eq(loose.pts, [100, 200, 32 / 63, 300, 400, 8 / 63, 500, 600, 1])
  eq(strokeFromData(ID, loose.data), loose)
  // 필압 없는 선: p에 무엇이 들어 있든 0.5
  const plain = createStroke(ID, MOUSE_PEN, [100, 200, 0.9, 300, 400, NaN, 500, 600, undefined], 3)
  eq(plain.pts, [100, 200, 0.5, 300, 400, 0.5, 500, 600, 0.5])
  eq(strokeFromData(ID, plain.data), plain)
  // Float32Array(필압이 조금 깎인다)로 넣어도 같은 선
  const exact = [100, 200, 31 / 63, 61440, 34560, 62 / 63, 0, 0, 1 / 63]
  eq(createStroke(ID, PEN, Float32Array.from(exact), 3), createStroke(ID, PEN, exact, 3))
  ok(Array.isArray(createStroke(ID, PEN, Float32Array.from(exact), 3).pts), 'pts는 늘 보통 배열')
  // -0
  const zero = createStroke(ID, PEN, [-0, -0, -0], 1)
  ok(zero.pts.every((v) => Object.is(v, 0)))
  eq(strokeFromData(ID, zero.data), zero)
})

test('createStroke: 부호기가 내는 오류를 그대로 낸다', () => {
  // 격자에 맞추지 않은 좌표
  throws(() => createStroke(ID, PEN, [1.5, 2, 0.5], 1), TypeError)
  throws(() => createStroke(ID, PEN, [1, NaN, 0.5], 1), TypeError)
  throws(() => createStroke(ID, PEN, [1, 2, 0.5, '3', 4, 0.5], 2), TypeError)
  // 판 밖
  throws(() => createStroke(ID, PEN, [-1, 2, 0.5], 1), RangeError)
  throws(() => createStroke(ID, PEN, [GRID_W + 1, 2, 0.5], 1), RangeError)
  throws(() => createStroke(ID, PEN, [1, GRID_H + 1, 0.5], 1), RangeError)
  // 필압
  throws(() => createStroke(ID, PEN, [1, 2, 1.5], 1), RangeError)
  throws(() => createStroke(ID, PEN, [1, 2, NaN], 1), TypeError)
  // 점 개수
  throws(() => createStroke(ID, PEN, [], 0), RangeError)
  throws(() => createStroke(ID, PEN, [1, 2, 0.5], 2), RangeError)
  throws(() => createStroke(ID, PEN, [1, 2, 0.5], undefined), TypeError)
  throws(() => createStroke(ID, PEN, null, 1), TypeError)
  // 모양
  throws(() => createStroke(ID, { ...PEN, width: 0 }, [1, 2, 0.5], 1), RangeError)
  throws(() => createStroke(ID, { ...PEN, width: 1.5 }, [1, 2, 0.5], 1), TypeError, 'bu 굵기를 그대로 넣는 실수')
  throws(() => createStroke(ID, { ...PEN, color: '#2E3542' }, [1, 2, 0.5], 1), TypeError, 'CSS 색을 그대로 넣는 실수')
  throws(() => createStroke(ID, { ...PEN, kind: 'pen' }, [1, 2, 0.5], 1), RangeError)
  throws(() => createStroke(ID, { ...PEN, dash: 3 }, [1, 2, 0.5], 1), RangeError)
  throws(() => createStroke(ID, { ...PEN, pressure: 1 }, [1, 2, 0.5], 1), TypeError)
  throws(() => createStroke(ID, null, [1, 2, 0.5], 1), TypeError)
  // 너무 긴 선(조절점 400개 규칙을 지키지 않았을 때): 저장할 수 없는 선을 만들지 않는다
  const worst = []
  for (let i = 0; i < 444; i++) worst.push(i % 2 ? 0 : GRID_W, i % 2 ? 0 : GRID_H, 1)
  throws(() => createStroke(ID, PEN, worst, 444), RangeError)
  eq(createStroke(ID, PEN, worst, 402).data.length, 3627, '규칙 안의 가장 긴 선')
  // 선 ID
  for (const id of [undefined, null, '', 5, {}, ['a']]) throws(() => createStroke(id, PEN, [1, 2, 0.5], 1), TypeError)
})

test('strokeFromData: 읽지 못하는 글자열은 오류 없이 null', () => {
  const good = createStroke(ID, PEN, [10000, 10000, 0.5, 10100, 10050, 0.6, 10200, 10000, 0.7], 3).data
  ok(strokeFromData(ID, good) !== null)
  // 아무 글자
  for (const garbage of ['', 'hello', '안녕하세요', '{"pts":[1,2,3]}', 'undefined', '1', '1p', '!!!!!!!!!!!!', ' ' + good, good + ' ']) {
    eq(strokeFromData(ID, garbage), null, JSON.stringify(garbage))
  }
  // 버전 2 (새 버전의 앱이 쓴 선): 건너뛴다
  eq(strokeFromData(ID, '2' + good.slice(1)), null)
  eq(strokeFromData(ID, '0' + good.slice(1)), null)
  // 끝이 잘린 글자열: 점 중간에서 끊긴 것은 모두 null, 점이 끝나는 자리에서 끊긴 것만 읽힌다
  const cuts = []
  for (let len = 0; len < good.length; len++) {
    const stroke = strokeFromData(ID, good.slice(0, len))
    if (stroke) cuts.push([len, stroke.n])
  }
  eq(good, '1pAYK1-k0' + 'VlIVlIV' + 'c5Z2a' + 'c5Y2g', '손으로 계산한 글자열')
  eq(cuts, [[16, 1], [21, 2]], '머리 9 + 첫 점 7글자, 둘째 점 5글자')
  eq(strokeFromData(ID, good.slice(0, 9)), null, '머리뿐 (점 0개)')
  eq(strokeFromData(ID, good.slice(0, good.length - 1)), null, '마지막 필압 글자가 없다')
  // 그 밖의 거절 조건
  eq(strokeFromData(ID, '1x' + good.slice(2)), null, '모르는 종류')
  eq(strokeFromData(ID, good.slice(0, 8) + '5' + good.slice(9)), null, '깃발 6')
  eq(strokeFromData(ID, good.slice(0, 6) + '--' + good.slice(8)), null, '굵기 0')
  eq(strokeFromData(ID, good.slice(0, 12) + '+' + good.slice(13)), null, '64글자 밖의 글자')
  eq(strokeFromData(ID, '1p-----k-' + 'VVVV0-'), null, '5글자째로 이어지는 숫자')
  eq(strokeFromData(ID, '1p-----k-' + '0-'), null, '판 밖 (x = -1)')
  eq(strokeFromData(ID, '1p-----k-' + '--'.repeat(1996)), null, '4001글자')
  // 글자열이 아닌 것
  for (const value of [undefined, null, 123, {}, [good], true, Symbol('s')]) eq(strokeFromData(ID, value), null)
  // 선 ID가 이상해도 오류를 내지 않는다
  for (const id of [undefined, null, '', 5]) eq(strokeFromData(id, good), null)
})

test('strokeFromData: 망가뜨린 글자열 4천 개에 한 번도 오류를 내지 않고, 읽힌 것은 온전한 선이다', (t) => {
  const rand = rng(6)
  const alphabet = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz'
  const anyChar = () => (rand() < 0.95 ? alphabet[int(rand, 0, 63)] : String.fromCharCode(int(rand, 0, 300)))
  let readable = 0
  let skipped = 0
  for (let i = 0; i < 4000; i++) {
    const n = int(rand, 1, 10)
    let data = createStroke(ID, randomStyle(rand), handwriting(rand, n), n).data
    for (let edits = int(rand, 1, 3); edits > 0; edits--) {
      const at = int(rand, 0, data.length)
      const kind = rand()
      if (kind < 0.5) data = data.slice(0, at) + anyChar() + data.slice(at + 1)
      else if (kind < 0.75) data = data.slice(0, at) + anyChar() + data.slice(at)
      else data = data.slice(0, at) + data.slice(at + 1)
    }
    const stroke = strokeFromData(ID, data)
    if (stroke === null) {
      skipped++
      continue
    }
    readable++
    assert.equal(stroke.data, data, 'data 칸에는 받은 글자열 그대로')
    assert.equal(stroke.pts.length, stroke.n * 3)
    assert.ok(stroke.n >= 1 && stroke.width >= 1 && stroke.bounds.every(Number.isFinite))
    // 같은 숫자로 createStroke를 부른 것과 data 말고는 모두 같다
    const style = { kind: stroke.kind, color: stroke.color, width: stroke.width, dash: stroke.dash, pressure: stroke.pressure }
    const again = createStroke(ID, style, stroke.pts, stroke.n)
    assert.deepStrictEqual({ ...again, data }, { ...stroke })
    // 그릴 수 있다
    assert.ok(record(stroke).length >= 3)
  }
  checks += readable * 5
  ok(readable > 400 && skipped > 1200, `읽힘 ${readable}, 건너뜀 ${skipped}`)
  t.diagnostic(`읽힌 글자열 ${readable}개, 건너뛴 글자열 ${skipped}개`)
})

// ── bounds ─────────────────────────────────────────────────────────────────

test('bounds: 모든 점을 가장 큰 반지름만큼 넓힌 사각형을 담는다 (화면용 필압 값과 상관없이)', (t) => {
  const rand = rng(7)
  let worstOverhang = 0
  let worstRatio = 0
  try {
    for (let iter = 0; iter < 300; iter++) {
      const style = randomStyle(rand)
      const n = int(rand, 1, 40)
      const pts = handwriting(rand, n, int(rand, 5, 200))
      const stroke = createStroke(ID, style, pts, n)
      const [minX, minY, maxX, maxY] = stroke.bounds
      let pMax = 0
      let loX = Infinity
      let loY = Infinity
      let hiX = -Infinity
      let hiY = -Infinity
      for (let i = 0; i < n; i++) {
        loX = Math.min(loX, stroke.pts[i * 3])
        hiX = Math.max(hiX, stroke.pts[i * 3])
        loY = Math.min(loY, stroke.pts[i * 3 + 1])
        hiY = Math.max(hiY, stroke.pts[i * 3 + 1])
        pMax = Math.max(pMax, stroke.pts[i * 3 + 2])
      }
      // 가장 큰 반지름: 필압 있는 선은 0.5 × 굵기 × (0.7 + 0.6 × 가장 센 필압), 없는 선은 굵기의 절반
      const rMax = style.pressure ? radius(style.width, 0.3, pMax) : style.width / 2
      assert.ok(minX <= loX - rMax + 1e-9 && minY <= loY - rMax + 1e-9, '왼쪽 위')
      assert.ok(maxX >= hiX + rMax - 1e-9 && maxY >= hiY + rMax - 1e-9, '오른쪽 아래')
      // 쓸데없이 크지도 않다: 넓힌 폭은 가장 굵을 때의 반지름(0.65 × 굵기) 이하
      const limit = 0.65 * style.width + 1e-9
      assert.ok(loX - minX <= limit && loY - minY <= limit && maxX - hiX <= limit && maxY - hiY <= limit)
      // 실제 윤곽이 bounds 안에 있다: 필압 반영을 켰을 때도 껐을 때도
      // (완만하게 꺾이는 곳의 뾰족한 이음은 둥근 이음보다 flattenTolerance까지 나올 수 있다)
      const slack = flattenTolerance(style.width) + 1e-6
      for (const thinning of [INK.penThinning, 0, 0.15]) {
        setPenThinning(thinning)
        const [oMinX, oMinY, oMaxX, oMaxY] = extent(record(stroke))
        const overhang = Math.max(minX - oMinX, minY - oMinY, oMaxX - maxX, oMaxY - maxY)
        worstOverhang = Math.max(worstOverhang, overhang)
        worstRatio = Math.max(worstRatio, overhang / flattenTolerance(style.width))
        assert.ok(overhang <= slack, `윤곽이 bounds 밖으로 ${overhang} gu (굵기 ${style.width}, 필압 반영 ${thinning})`)
      }
      checks += 6
    }
  } finally {
    setPenThinning(INK.penThinning)
  }
  ok(worstRatio <= 1 + 1e-6, `윤곽이 bounds를 넘은 가장 큰 값 ${worstOverhang.toFixed(4)} gu = 펴는 허용 오차의 ${worstRatio.toFixed(3)}배`)
  t.diagnostic(`윤곽이 bounds 밖으로 나온 가장 큰 값: ${worstOverhang.toFixed(4)} gu (펴는 허용 오차의 ${worstRatio.toFixed(3)}배)`)
})

test('bounds: 점 하나, 가로선, 필압 없는 선', () => {
  // 톡 찍은 점: 필압이 약해도 반지름은 굵기의 절반 이상(필압 0.5로 본다)
  const dot = createStroke(ID, PEN, [5000, 6000, 0], 1)
  const rDot = extent(record(dot))
  ok(dot.bounds[0] <= rDot[0] + 1e-9 && dot.bounds[1] <= rDot[1] + 1e-9)
  ok(dot.bounds[2] >= rDot[2] - 1e-9 && dot.bounds[3] >= rDot[3] - 1e-9)
  near(rDot[2] - rDot[0], 48, 1e-9, '점의 지름 = 굵기')
  // 필압 없는 가로선: 정확히 굵기의 절반만큼
  const line = createStroke(ID, HIGHLIGHTER, [1000, 2000, 0.5, 5000, 2000, 0.5], 2)
  nearAll(line.bounds, [1000 - 160, 2000 - 160, 5000 + 160, 2000 + 160], '가로선의 bounds')
  nearAll(extent(record(line)), [840, 1840, 5160, 2160], '윤곽도 꼭 그만큼')
  // 판의 구석에 걸친 선: bounds는 판 밖으로 나갈 수 있다(굵기 때문에)
  const corner = createStroke(ID, MOUSE_PEN, [0, 0, 0.5, GRID_W, GRID_H, 0.5], 2)
  nearAll(corner.bounds, [-24, -24, GRID_W + 24, GRID_H + 24], '구석에 걸친 선')
})

// ── buildStrokePath ────────────────────────────────────────────────────────

test('buildStrokePath: 실선은 닫힌 윤곽이고, 선의 양 끝과 굵기를 덮는다', () => {
  // 필압 없는 가로선 한 줄: 캡슐 모양
  const line = createStroke(ID, MOUSE_PEN, [10000, 20000, 0.5, 14000, 20000, 0.5], 2)
  const cmds = record(line)
  assertClosed(cmds)
  nearAll(extent(cmds), [10000 - 24, 20000 - 24, 14000 + 24, 20000 + 24], '캡슐의 사각형')
  ok(arcsOf(cmds).length >= 2 && arcsOf(cmds).every((arc) => Math.abs(arc[3] - 24) < 1e-9), '둥근 끝의 반지름 = 굵기의 절반')
  ok(cmds.every((cmd) => ['moveTo', 'lineTo', 'arc', 'closePath'].includes(cmd[0])), '캔버스 path 명령만 쓴다')
  // 손글씨 같은 선들
  const rand = rng(8)
  for (let iter = 0; iter < 300; iter++) {
    const style = { ...randomStyle(rand), dash: 0 }
    const n = int(rand, 2, 60)
    const stroke = createStroke(ID, style, handwriting(rand, n), n)
    const out = record(stroke)
    assertClosed(out)
    assert.ok(out.every((cmd) => cmd.slice(1).every((v) => typeof v === 'boolean' || Number.isFinite(v))), '숫자가 아닌 값이 없다')
    // 같은 선은 늘 같은 명령열이 된다 (임시 배열을 다시 써도)
    assert.deepStrictEqual(record(stroke), out)
    checks += 2
  }
})

test('buildStrokePath: 온전한 Stroke와, 같은 점을 가진 "쓰는 중인 선"의 명령열이 같다', () => {
  const rand = rng(9)
  for (let iter = 0; iter < 300; iter++) {
    const style = randomStyle(rand)
    const n = int(rand, 1, 50)
    const pts = handwriting(rand, n)
    const stroke = createStroke(ID, style, pts, n)
    // 쓰는 중인 선: id·data·bounds·color가 없고, pts는 점 줄이기가 내놓은 배열 그대로(뒤에 남는 칸이 있어도 된다)
    const live = { kind: style.kind, width: style.width, dash: style.dash, pressure: style.pressure, pts: [...pts, 1, 2, 3], n }
    if (!style.pressure) for (let i = 2; i < n * 3; i += 3) live.pts[i] = 0.5 // 엔진은 quantizePressure(…, false) = 0.5를 넣는다
    eq(record(live), record(stroke))
    // 저장했다 읽은 선도 같다
    eq(record(strokeFromData(ID, stroke.data)), record(stroke))
  }
  // 필압 없는 선은 p에 무엇이 들어 있어도 같은 윤곽이다 (굵기가 변하지 않으므로)
  const a = record({ kind: 'h', width: 320, dash: 0, pressure: false, pts: [100, 100, 0, 900, 400, 1, 1500, 100, 0.3], n: 3 })
  const b = record({ kind: 'h', width: 320, dash: 0, pressure: false, pts: [100, 100, 0.5, 900, 400, 0.5, 1500, 100, 0.5], n: 3 })
  eq(a, b)
})

test('buildStrokePath: shape의 칸만 읽고 아무것도 써 넣지 않는다', () => {
  const pts = Object.freeze([10000, 10000, 0.5, 10400, 10300, 0.7, 10900, 10100, 0.4, 11500, 10500, 0.6])
  for (const dash of [0, 1, 2]) {
    const read = new Set()
    const shape = new Proxy(Object.freeze({ kind: 'p', width: 48, dash, pressure: true, pts, n: 4 }), {
      get(target, key) {
        read.add(key)
        return target[key]
      },
      set() {
        throw new Error('shape에 써 넣었다')
      },
      defineProperty() {
        throw new Error('shape에 써 넣었다')
      },
    })
    const cmds = record(shape)
    ok(cmds.length > 0)
    for (const key of read) ok(['kind', 'width', 'dash', 'pressure', 'pts', 'n'].includes(key), `읽은 칸 ${String(key)}`)
    eq(pts.length, 12)
  }
  // 얼린 Stroke(와 얼린 pts)도 그대로 넣을 수 있다
  const stroke = createStroke(ID, PEN, pts, 4)
  Object.freeze(stroke.pts)
  ok(record(stroke).length > 0)
  eq(Object.keys(stroke).length, 10, '덧붙은 칸이 없다')
})

test('buildStrokePath: 점선은 [2, 2] × 굵기, 파선은 [4, 2, 1, 2] × 굵기로 끊긴 여러 조각', () => {
  const w = 96 // 3 bu
  const x0 = 10000
  const y0 = 20000
  const lineOf = (lengthInWidths, dash) =>
    createStroke(ID, { ...MOUSE_PEN, width: w, dash }, [x0, y0, 0.5, x0 + lengthInWidths * w, y0, 0.5], 2)
  // 점선: 길이 19w → 칠함 [0,2] [4,6] [8,10] [12,14] [16,18] × w. 조각마다 양 끝이 반지름(w/2)만큼 둥글게 나온다
  const dotted = record(lineOf(19, DASH.dotted))
  assertClosed(dotted, '점선')
  const dots = piecesAlongX(dotted)
  eq(dots.length, 5, '조각 5개')
  dots.forEach(([left, right], i) => {
    near(left, x0 + i * 4 * w - w / 2, 1e-6, `점선 조각 ${i} 왼쪽`)
    near(right, x0 + (i * 4 + 2) * w + w / 2, 1e-6, `점선 조각 ${i} 오른쪽`)
  })
  // 파선: 길이 26w → 칠함 [0,4] [6,7] [9,13] [15,16] [18,22] [24,25] × w
  const dashed = record(lineOf(26, DASH.dashed))
  assertClosed(dashed, '파선')
  const dashes = piecesAlongX(dashed)
  const expected = [[0, 4], [6, 7], [9, 13], [15, 16], [18, 22], [24, 25]]
  eq(dashes.length, expected.length, '조각 6개')
  dashes.forEach(([left, right], i) => {
    near(left, x0 + expected[i][0] * w - w / 2, 1e-6, `파선 조각 ${i} 왼쪽`)
    near(right, x0 + expected[i][1] * w + w / 2, 1e-6, `파선 조각 ${i} 오른쪽`)
  })
  // 조각 사이는 비어 있다(굵기만큼), 세로로는 선의 굵기 그대로
  for (const pieces of [dots, dashes]) {
    for (let i = 1; i < pieces.length; i++) near(pieces[i][0] - pieces[i - 1][1], w, 1e-6, '조각 사이의 틈 = 굵기')
  }
  for (const cmds of [dotted, dashed]) {
    const [, minY, , maxY] = extent(cmds)
    nearAll([minY, maxY], [y0 - w / 2, y0 + w / 2], '세로 폭')
  }
  // 실선은 한 조각
  const solid = piecesAlongX(record(lineOf(19, DASH.solid)))
  eq(solid.length, 1)
  nearAll(solid[0], [x0 - w / 2, x0 + 19 * w + w / 2], '실선')
  // 무늬 한 바퀴보다 짧은 선은 한 조각
  eq(piecesAlongX(record(lineOf(1, DASH.dotted))).length, 1)
  eq(piecesAlongX(record(lineOf(3, DASH.dashed))).length, 1)
  // 굵기에 비례한다: 굵기가 두 배면 같은 길이에서 조각 수가 절반
  const thick = createStroke(ID, { ...MOUSE_PEN, width: 2 * w, dash: DASH.dotted }, [x0, y0, 0.5, x0 + 19 * w, y0, 0.5], 2)
  const thickPieces = piecesAlongX(record(thick))
  eq(thickPieces.length, 3, '굵기 W = 2w, 길이 9.5W → 칠함 [0,2] [4,6] [8,9.5] × W')
  nearAll(thickPieces[1], [x0 + 8 * w - w, x0 + 12 * w + w], '굵은 점선의 둘째 조각', 1e-6)
  // 굽은 선도 여러 조각으로 끊기고, 조각마다 닫혀 있다
  const rand = rng(10)
  for (let iter = 0; iter < 100; iter++) {
    const style = { ...randomStyle(rand), dash: int(rand, 1, 2) }
    const n = int(rand, 8, 40)
    const stroke = createStroke(ID, style, handwriting(rand, n, 20 * style.width), n)
    const subs = assertClosed(record(stroke))
    assert.ok(subs.length >= 3, `조각 ${subs.length}개`)
    const solidSubs = subpaths(record({ ...stroke, dash: 0 }))
    assert.ok(extent(record(stroke)).every(Number.isFinite) && solidSubs.length >= 1)
  }
  checks += 100
})

test('buildStrokePath: 톡 찍은 점은 선 모양과 상관없이 둥근 점 하나', () => {
  const expectDisc = (shape, r, msg) => {
    const cmds = record(shape)
    const subs = assertClosed(cmds, msg)
    eq(subs.length, 1, `${msg}: 조각 하나`)
    const arcs = arcsOf(cmds)
    eq(arcs.length, 1, `${msg}: 호 하나`)
    const [, x, y, rr, a0, a1] = arcs[0]
    // 중심: 점이 하나면 그 점, 조금 움직인 선이면 그 점들이 놓인 사각형 안
    let loX = Infinity
    let loY = Infinity
    let hiX = -Infinity
    let hiY = -Infinity
    for (let i = 0; i < shape.n; i++) {
      loX = Math.min(loX, shape.pts[i * 3])
      hiX = Math.max(hiX, shape.pts[i * 3])
      loY = Math.min(loY, shape.pts[i * 3 + 1])
      hiY = Math.max(hiY, shape.pts[i * 3 + 1])
    }
    ok(x >= loX && x <= hiX && y >= loY && y <= hiY, `${msg}: 중심 (${x}, ${y})`)
    near(rr, r, 1e-9, `${msg}: 반지름`)
    near(Math.abs(a1 - a0), Math.PI * 2, 1e-9, `${msg}: 한 바퀴`)
    // 호 말고는 원 위의 점으로 옮겨 가는 명령뿐이다
    for (const [name, px, py] of cmds) {
      if (name === 'moveTo' || name === 'lineTo') assert.ok(Math.hypot(px - x, py - y) <= rr + 1e-9, `${msg}: 원 밖의 점`)
    }
    near(extent(cmds)[2] - extent(cmds)[0], 2 * r, 1e-9, `${msg}: 지름`)
  }
  for (const dash of [DASH.solid, DASH.dotted, DASH.dashed]) {
    const name = ['실선', '점선', '파선'][dash]
    // 점 하나: 필압이 0.5보다 약해도 0.5로 본 굵기(= 굵기 그대로)
    expectDisc(createStroke(ID, { ...PEN, dash }, [5000, 6000, 0.2], 1), 24, `${name} 약한 점`)
    // 세게 찍으면 더 크다: 0.5 × 48 × (0.7 + 0.6 × 1) = 31.2
    expectDisc(createStroke(ID, { ...PEN, dash }, [5000, 6000, 1], 1), 31.2, `${name} 센 점`)
    // 마우스·형광펜
    expectDisc(createStroke(ID, { ...MOUSE_PEN, dash }, [5000, 6000, 0.5], 1), 24, `${name} 마우스 점`)
    expectDisc(createStroke(ID, { ...HIGHLIGHTER, dash }, [5000, 6000, 0.5], 1), 160, `${name} 형광펜 점`)
    // 굵기의 절반보다 짧게 움직인 선도 점이다 (펜을 대면 조금은 미끄러진다)
    expectDisc(createStroke(ID, { ...MOUSE_PEN, dash }, [5000, 6000, 0.5, 5010, 6005, 0.5, 5015, 6012, 0.5], 3), 24, `${name} 짧은 선`)
    expectDisc(createStroke(ID, { ...HIGHLIGHTER, dash }, [5000, 6000, 0.5, 5100, 6000, 0.5], 2), 160, `${name} 형광펜 짧은 선`)
    // 같은 점이 두 번(모서리 표시)뿐인 선
    expectDisc(createStroke(ID, { ...MOUSE_PEN, dash }, [5000, 6000, 0.5, 5000, 6000, 0.5], 2), 24, `${name} 같은 점 두 번`)
  }
  // 굵기의 절반보다 길면 점이 아니다
  const short = record(createStroke(ID, MOUSE_PEN, [5000, 6000, 0.5, 5030, 6000, 0.5], 2))
  nearAll(extent(short), [5000 - 24, 6000 - 24, 5030 + 24, 6000 + 24], '굵기의 절반보다 긴 선은 캡슐')
  // 필압 반영을 끄면 센 점도 굵기 그대로
  try {
    setPenThinning(0)
    expectDisc(createStroke(ID, PEN, [5000, 6000, 1], 1), 24, '필압 반영 끔')
  } finally {
    setPenThinning(INK.penThinning)
  }
})

test('buildStrokePath: 점이 없거나 선 모양 값이 없어도 오류를 내지 않는다', () => {
  eq(record({ kind: 'p', width: 48, dash: 0, pressure: false, pts: [], n: 0 }), [])
  eq(record({ kind: 'p', width: 48, dash: 1, pressure: true, pts: [1, 2, 0.5], n: 0 }), [])
  // 점 개수가 숫자가 아니거나 음수여도 아무것도 그리지 않는다 (엉뚱한 자리에 점이 찍히지 않게)
  for (const n of [undefined, null, NaN, -1]) {
    eq(record({ kind: 'p', width: 48, dash: 0, pressure: false, pts: [1000, 1000, 0.5, 3000, 1000, 0.5], n }), [], `n = ${n}`)
  }
  // 굵기가 없는 것도 그리지 않는다 (쓰는 중인 선은 프레임마다 그리므로, 값이 이상해도 오류를 내면 안 된다)
  for (const width of [0, -48, NaN, undefined, null]) {
    for (const dash of [0, 1, 2]) {
      eq(record({ kind: 'p', width, dash, pressure: true, pts: [1000, 1000, 0.5, 3000, 1000, 0.5], n: 2 }), [], `굵기 ${width}, 선 모양 ${dash}`)
    }
  }
  const noDash = record({ kind: 'p', width: 48, pressure: false, pts: [1000, 1000, 0.5, 3000, 1000, 0.5], n: 2 })
  eq(noDash, record({ kind: 'p', width: 48, dash: 0, pressure: false, pts: [1000, 1000, 0.5, 3000, 1000, 0.5], n: 2 }), '선 모양이 없으면 실선')
})

// ── 필압 반영 (화면용) ─────────────────────────────────────────────────────

test('strokeThinning: 필압 있는 선만 굵기가 변한다 (기본 0.3)', () => {
  eq(INK.penThinning, 0.3)
  eq(getPenThinning(), 0.3)
  eq(strokeThinning({ pressure: true }), 0.3)
  eq(strokeThinning({ pressure: false }), 0)
  eq(strokeThinning(createStroke(ID, PEN, [1, 1, 0.5], 1)), 0.3)
  eq(strokeThinning(createStroke(ID, MOUSE_PEN, [1, 1, 0.5], 1)), 0)
  eq(strokeThinning(createStroke(ID, HIGHLIGHTER, [1, 1, 0.5], 1)), 0)
  // 필압 있는 선: 끝의 반지름이 필압을 따른다. 0.5 × 48 × (0.7 + 0.6 × p)
  const stroke = createStroke(ID, PEN, [10000, 10000, 0, 14000, 10000, 1], 2)
  const radii = arcsOf(record(stroke)).map((arc) => arc[3])
  near(Math.min(...radii), 16.8, 1e-9, '필압 0 → 0.7배')
  near(Math.max(...radii), 31.2, 1e-9, '필압 1 → 1.3배')
  near(extent(record(stroke))[0], 10000 - 16.8, 1e-9)
  near(extent(record(stroke))[2], 14000 + 31.2, 1e-9)
})

test('형광펜은 굵기가 일정하다', () => {
  const rand = rng(11)
  for (let iter = 0; iter < 50; iter++) {
    const width = widthToGu(HIGHLIGHTER_WIDTHS[iter % HIGHLIGHTER_WIDTHS.length])
    const n = int(rand, 2, 30)
    // 엔진이 만드는 형광펜 선: 필압 없음. p에 무엇을 넣어도 0.5로 저장된다
    const stroke = createStroke(ID, { kind: 'h', color: 0xfcd718, width, dash: 0, pressure: false }, handwriting(rand, n, 400), n)
    ok(stroke.pts.every((v, i) => i % 3 !== 2 || v === 0.5))
    const radii = arcsOf(record(stroke)).map((arc) => arc[3])
    ok(radii.length >= 2)
    ok(radii.every((r) => Math.abs(r - width / 2) < 1e-9), `모든 둥근 곳의 반지름이 굵기의 절반 (${width / 2})`)
  }
})

test('setPenThinning(0): 필압 있는 선도 굵기가 일정해지고, bounds는 달라지지 않는다', () => {
  const pts = [10000, 10000, 0.1, 10800, 10400, 0.5, 11600, 10000, 1, 12400, 10500, 0.3]
  const before = createStroke(ID, PEN, pts, 4)
  const varied = record(before)
  ok(new Set(arcsOf(varied).map((arc) => arc[3].toFixed(6))).size > 1, '기본값에서는 반지름이 여러 가지')
  try {
    setPenThinning(0)
    eq(getPenThinning(), 0)
    eq(strokeThinning(before), 0)
    eq(strokeThinning({ pressure: false }), 0)
    // 굵기 일정: 모든 둥근 곳의 반지름이 굵기의 절반
    const flat = record(before)
    ok(arcsOf(flat).every((arc) => Math.abs(arc[3] - 24) < 1e-9))
    ok(JSON.stringify(flat) !== JSON.stringify(varied))
    // 필압이 없는 같은 선과 윤곽이 같다
    eq(flat, record(createStroke(ID, MOUSE_PEN, pts, 4)))
    // bounds는 상수 INK.penThinning으로 계산하므로 그대로다. 새로 만든 선도, 읽은 선도
    const during = createStroke(ID, PEN, pts, 4)
    eq(during, before)
    eq(during.bounds, before.bounds)
    eq(strokeFromData(ID, before.data).bounds, before.bounds)
    near(before.bounds[2], 12400 + 31.2, 1e-9, '가장 센 필압(1)의 반지름만큼')
    // 저장되는 글자열도 그대로다 (화면용 값은 저장에 영향이 없다)
    eq(during.data, before.data)
    // 중간 값
    setPenThinning(0.1)
    eq(strokeThinning(before), 0.1)
    // 저장된 필압은 64단계다: 0.1 → 6/63, 0.3 → 19/63
    eq(before.pts.filter((_, i) => i % 3 === 2), [6 / 63, 32 / 63, 1, 19 / 63])
    const mild = arcsOf(record(before))
    const capAt = (x, y) => mild.find((arc) => arc[1] === x && arc[2] === y)
    near(capAt(10000, 10000)[3], radius(48, 0.1, 6 / 63), 1e-9, '시작 끝의 반지름')
    near(capAt(12400, 10500)[3], radius(48, 0.1, 19 / 63), 1e-9, '끝의 반지름')
    ok(mild.every((arc) => arc[3] >= radius(48, 0.1, 0) - 1e-9 && arc[3] <= radius(48, 0.1, 1) + 1e-9), '0.9배 ~ 1.1배 사이')
  } finally {
    setPenThinning(INK.penThinning)
  }
  eq(getPenThinning(), 0.3)
  eq(record(before), varied, '되돌리면 처음과 같은 윤곽')
})

test('setPenThinning: 0 ~ INK.penThinning 밖의 값은 잘라 넣고, 숫자가 아니면 오류', () => {
  try {
    setPenThinning(1)
    eq(getPenThinning(), 0.3, 'bounds를 넘지 않게 INK.penThinning까지만')
    setPenThinning(0.31)
    eq(getPenThinning(), 0.3)
    setPenThinning(-0.5)
    eq(getPenThinning(), 0)
    setPenThinning(-0)
    ok(Object.is(getPenThinning(), 0), '-0이 아니라 0')
    setPenThinning(0.2)
    eq(getPenThinning(), 0.2)
    for (const value of [NaN, undefined, null, '0', true, {}]) {
      throws(() => setPenThinning(value), TypeError)
      eq(getPenThinning(), 0.2, '오류가 나면 값은 그대로')
    }
    setPenThinning(Infinity)
    eq(getPenThinning(), 0.3)
  } finally {
    setPenThinning(INK.penThinning)
  }
})

// ── 쓰는 흐름 전체 ─────────────────────────────────────────────────────────

test('펜 → 격자 맞추기 → 선 만들기 → 저장 → 읽기: 숫자가 하나도 달라지지 않는다', () => {
  // 엔진이 하는 일을 흉내 낸다(점 줄이기는 빼고): 화면에서 온 점을 bu로 바꿔 quantize한 뒤 그대로 선으로 만든다
  const rand = rng(12)
  for (let iter = 0; iter < 300; iter++) {
    const isPen = rand() < 0.7
    const hasPressure = isPen && rand() < 0.8
    const style = {
      kind: isPen ? 'p' : 'h',
      color: parseCssColor(isPen ? DEFAULT_PENS.pen.color : DEFAULT_PENS.highlighter.color),
      width: widthToGu(isPen ? DEFAULT_PENS.pen.width : DEFAULT_PENS.highlighter.width),
      dash: 0,
      pressure: hasPressure,
    }
    const pts = []
    let xBu = -50 + rand() * 2020 // 가끔 판 밖으로 나간다 → 가장자리로 잘린다
    let yBu = -50 + rand() * 1180
    let raw = 0.1
    const count = int(rand, 1, 60)
    for (let i = 0; i < count; i++) {
      xBu += (rand() - 0.5) * 6
      yBu += (rand() - 0.5) * 6
      raw = clamp(raw + (rand() - 0.4) * 0.08, 0, 1)
      const [x, y] = quantizePoint(xBu, yBu)
      pts.push(x, y, quantizePressure(raw, hasPressure))
    }
    const live = { ...style, pts, n: count } // 쓰는 중인 선
    const stroke = createStroke(ID, style, pts, count) // 펜을 뗐을 때
    eq(stroke.pts, pts, '격자에 맞춘 점은 선이 되어도 그대로')
    const remote = strokeFromData(ID, stroke.data) // 다른 화면이 읽은 것
    eq(remote, stroke)
    eq(record(remote), record(live), '다른 화면의 윤곽 = 내가 쓰면서 본 윤곽')
  }
})

test('펜 → 격자 맞추기 → 점 줄이기 → 선: 쓰면서 본 윤곽 = 확정된 선 = 저장했다 읽은 선', (t) => {
  // 엔진이 하는 순서 그대로: 받은 점을 먼저 격자에 맞추고(quantize), 그다음에 줄인다(StreamSimplifier).
  // 쓰는 중에는 [확정된 조절점…, 맨 끝 점]을 그리고, 펜을 떼면 finish()의 결과로 Stroke를 만든다.
  const rand = rng(14)
  let rawPoints = 0
  let controlPoints = 0
  let corners = 0
  let chars = 0
  const COUNT = 400
  for (let iter = 0; iter < COUNT; iter++) {
    const hasPressure = rand() < 0.7
    const widthBu = [1, 1.5, 4, 10][int(rand, 0, 3)]
    const style = { kind: 'p', color: 0x2e3542, width: widthToGu(widthBu), dash: int(rand, 0, 2), pressure: hasPressure }
    const scale = [0.5, 1, 790 / 666.75, 2, 5, 15][int(rand, 0, 5)] // 펜을 댄 순간의 배율 (px / bu)
    const simplifier = new StreamSimplifier(simplifyTolerance(style.width, scale), style.width * INK.storeThinning, INK.simplifierWindow)
    // 꺾이는 손글씨: 몇 구간을 곧게 가다가 방향을 크게 바꾼다 (ㄱ, ㄴ, ㅈ 같은 획). 단위는 화면 px
    let xPx = 200 + rand() * 800
    let yPx = 150 + rand() * 400
    let angle = rand() * Math.PI * 2
    let raw = 0.05
    const legs = int(rand, 1, 4)
    let live = null
    for (let leg = 0; leg < legs; leg++) {
      const steps = int(rand, 4, 40)
      const speed = 0.3 + rand() * 2.5 // 점 사이 거리 (px)
      const bend = (rand() - 0.5) * 0.06
      for (let i = 0; i < steps; i++) {
        angle += bend
        xPx += Math.cos(angle) * speed + (rand() - 0.5) * 0.08
        yPx += Math.sin(angle) * speed + (rand() - 0.5) * 0.08
        raw = clamp(raw + (rand() - 0.35) * 0.06, 0, 1)
        const [x, y] = quantizePoint(xPx / scale, yPx / scale)
        simplifier.add(x, y, quantizePressure(raw, hasPressure))
        rawPoints++
        // 쓰는 중인 선: 확정된 조절점 + 맨 끝 점
        const head = simplifier.head()
        const pts = head ? [...simplifier.out, ...head] : simplifier.out
        live = { kind: style.kind, width: style.width, dash: style.dash, pressure: style.pressure, pts, n: pts.length / 3 }
      }
      angle += (rand() < 0.5 ? 1 : -1) * (1.2 + rand() * 1.6) // 꺾기
    }
    const liveCommands = record(live) // 펜을 떼기 직전에 화면에 그린 것
    const done = simplifier.finish()
    const stroke = createStroke(ID, style, done.pts, done.n)
    // 조절점은 받은 점(격자 위의 정수, 필압 k/63) 가운데서 고른 것이라 Stroke가 되어도 그대로다
    eq(stroke.pts, done.pts.slice(0, done.n * 3))
    ok(stroke.pts !== done.pts, '점 줄이기의 배열을 그대로 물고 있지 않다')
    eq(record(stroke), liveCommands, '확정된 선의 윤곽 = 쓰면서 본 윤곽')
    const remote = strokeFromData(ID, stroke.data)
    eq(remote, stroke)
    eq(record(remote), liveCommands, '다른 화면이 읽은 선의 윤곽도 같다')
    controlPoints += done.n
    chars += stroke.data.length
    for (let i = 1; i < done.n; i++) {
      if (done.pts[i * 3] === done.pts[i * 3 - 3] && done.pts[i * 3 + 1] === done.pts[i * 3 - 2]) corners++
    }
  }
  ok(corners > 100, `꺾인 모서리(같은 점 두 번) ${corners}군데`)
  ok(controlPoints < rawPoints / 2, `받은 점 ${rawPoints}개 → 조절점 ${controlPoints}개`)
  t.diagnostic(
    `선 ${COUNT}개: 받은 점 ${rawPoints}개 → 조절점 ${controlPoints}개 (모서리 ${corners}군데), 선 하나에 평균 ${(chars / COUNT).toFixed(1)}글자`,
  )
})

test('속도: 선 2000개(점 5만 개)를 만들고 읽고 윤곽을 내는 데 3초가 안 걸린다', (t) => {
  const rand = rng(13)
  const inputs = []
  for (let i = 0; i < 2000; i++) {
    const n = int(rand, 5, 45)
    inputs.push([randomStyle(rand), handwriting(rand, n), n])
  }
  const t0 = performance.now()
  let commands = 0
  for (const [style, pts, n] of inputs) {
    const stroke = strokeFromData(ID, createStroke(ID, style, pts, n).data)
    commands += record(stroke).length
  }
  const ms = performance.now() - t0
  ok(commands > 10000)
  ok(ms < 3000, `${ms.toFixed(0)}ms`)
  t.diagnostic(`선 2000개: ${ms.toFixed(0)}ms (윤곽 명령 ${commands}개)`)
})
