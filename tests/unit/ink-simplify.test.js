// 쓰면서 점 줄이기 시험 (docs/board-design.md 4.2, 8.1).
//
// 기준은 "실제로 그려지는 곡선"이다: 줄인 조절점으로 4.1의 곡선을 (모듈과 다른 코드로) 촘촘히 만들고,
// 받은 점 하나하나가 그 곡선에서 얼마나 떨어졌는지 잰다. 필압도 세 번째 좌표(z = p × zScale)로 함께 잰다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { StreamSimplifier, simplifyStream } from '../../src/board/ink/simplify.js'
import { strokeSamples, addOutline } from '../../src/board/ink/outline.js'
import { GRID, INK } from '../../src/board/config.js'

// ── 도구 ───────────────────────────────────────────────────────────────────

let checks = 0
const notes = [] // 끝에 보여 줄 잰 값들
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
after(() => {
  console.log(`ink-simplify: 확인 ${checks}건`)
  for (const line of notes) console.log(`  ${line}`)
})

const simplifyTol = (width, scale = 1) =>
  Math.max((INK.simplifyTolPx / scale) * GRID, INK.simplifyTolWidthRatio * width, INK.simplifyTolMinGu)
// 맞춰 볼 때 곡선을 현으로 펴서 거리를 재므로(오차는 tol의 1/10까지) 받은 점은 tol × 1.1 안에 있다
const BOUND = 1.1

/** 씨앗이 같으면 늘 같은 수열을 주는 난수 (mulberry32) */
function rng(seed) {
  let a = seed >>> 0
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  rand.range = (lo, hi) => lo + (hi - lo) * rand()
  rand.int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1))
  rand.gauss = () => {
    let u = 0
    while (u === 0) u = rand()
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand())
  }
  return rand
}

// ── 손글씨 비슷한 획 만들기 (ink-outline·ink-hit 시험에도 같은 코드가 있다. 시험 파일끼리는 불러올 수 없어서) ──
// 뼈대(꼭짓점·원호) → 240Hz로 표본(시작·모서리·끝에서 느려짐) → 필압(오르고, 머물고, 내림) → 떨림 → 격자(gu 정수, 필압 k/63)

const KINDS = ['line', 'corner', 'zigzag', 'loop', 'wave', 'rest', 'hook', 'ramp', 'cusp', 'dot']

function skeleton(rand, kind, size) {
  const keys = []
  const P = (u, v) => keys.push({ x: u * size, y: v * size, corner: true })
  const j = () => rand.range(-0.06, 0.06)
  if (kind === 'line' || kind === 'ramp' || kind === 'rest' || kind === 'hook') {
    const a = rand.range(0, Math.PI * 2)
    const len = rand.range(0.25, 1.1)
    P(0, 0)
    P(Math.cos(a) * len, Math.sin(a) * len)
  } else if (kind === 'corner') {
    // ㄴ 또는 ㄱ: 직각에 가까운 모서리 하나
    if (rand() < 0.5) {
      P(0.15 + j(), 0.1 + j())
      P(0.15 + j(), 0.85 + j())
      P(0.92 + j(), 0.85 + j())
    } else {
      P(0.1 + j(), 0.15 + j())
      P(0.85 + j(), 0.15 + j())
      P(0.72 + j(), 0.92 + j())
    }
  } else if (kind === 'zigzag') {
    // ㄹ처럼 여러 번 급하게 꺾인다
    let x = 0.1
    let y = 0.1
    P(x, y)
    for (let i = 0, turns = rand.int(2, 4); i < turns; i++) {
      if (i % 2 === 0) x = x < 0.5 ? 0.9 + j() : 0.1 + j()
      else y += rand.range(0.2, 0.4)
      P(x, y)
    }
  } else if (kind === 'cusp') {
    // 갔다가 거의 같은 길로 되돌아온다 (180도 가까이 꺾임)
    const a = rand.range(0, Math.PI * 2)
    const len = rand.range(0.4, 1)
    const back = len * rand.range(0.3, 0.9)
    const b = a + rand.range(-0.12, 0.12)
    P(0, 0)
    P(Math.cos(a) * len, Math.sin(a) * len)
    P(Math.cos(a) * len - Math.cos(b) * back, Math.sin(a) * len - Math.sin(b) * back)
  } else if (kind === 'loop') {
    // ㅇ: 한 바퀴를 조금 넘게. 굵은 펜에서는 스스로 겹친다
    const rx = rand.range(0.12, 0.4) * size * rand.range(0.9, 1.1)
    const ry = (rx / size) * size * rand.range(0.8, 1.2)
    const a0 = rand.range(0, 6.28)
    const sweep = (rand() < 0.5 ? -1 : 1) * Math.PI * rand.range(1.9, 2.3)
    const steps = Math.max(16, Math.ceil((Math.abs(sweep) * Math.max(rx, ry)) / 16))
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (sweep * i) / steps
      keys.push({ x: 0.5 * size + Math.cos(a) * rx, y: 0.5 * size + Math.sin(a) * ry, corner: false })
    }
  } else {
    // wave: 부드럽게 굽이치는 선
    const n = rand.int(3, 6)
    for (let i = 0; i <= n * 8; i++) {
      const t = i / (n * 8)
      keys.push({ x: t * 1.4 * size, y: (0.5 + 0.25 * Math.sin(t * n * Math.PI)) * size, corner: false })
    }
  }
  // 8 gu(0.25 bu) 간격으로 촘촘히 나눈다. 곧은 변은 살짝 휘게 한다. slow: 모서리 가까이에서 1 (느려지는 곳)
  const xs = []
  const ys = []
  const slow = []
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]
    const b = keys[i + 1]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    if (len < 1e-6) continue
    const bow = a.corner && b.corner ? rand.gauss() * 0.02 * len : 0
    const n = Math.max(1, Math.round(len / 8))
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const t = k / n
      const off = bow * 4 * t * (1 - t)
      let s = 0
      if (a.corner && i > 0) s = Math.max(s, 1 - (t * len) / 96)
      if (b.corner && i < keys.length - 2) s = Math.max(s, 1 - ((1 - t) * len) / 96)
      xs.push(a.x + dx * t - (dy / len) * off)
      ys.push(a.y + dy * t + (dx / len) * off)
      slow.push(Math.max(0, s))
    }
  }
  return { xs, ys, slow }
}

/** 받은 점으로 된 획 하나. { pts: [x, y, p, ...] (gu 정수, p = k/63), n, kind } */
function rawStroke(rand, kind, { size = 960, ox = 20000, oy = 12000, round = true } = {}) {
  const snapP = (p) => Math.round(Math.min(1, Math.max(0, p)) * 63) / 63
  const pts = []
  if (kind === 'dot') {
    // 톡 찍은 점: 표본 1~4개가 거의 한 자리에
    const n = rand.int(1, 4)
    const p0 = rand.range(0.1, 0.9)
    for (let i = 0; i < n; i++) {
      const p = p0 * (i === n - 1 ? 0.6 : 1) + rand.gauss() * 0.02
      pts.push(Math.round(ox + rand.gauss() * 2.5), Math.round(oy + rand.gauss() * 2.5), snapP(p))
    }
    return { pts, n, kind }
  }
  const { xs, ys, slow } = skeleton(rand, kind, size)
  if (round) {
    // 모서리를 조금 둥글게 (손으로 쓴 모서리). round가 false면 칼같이 꺾인다
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 1; i < xs.length - 1; i++) {
        xs[i] = (xs[i - 1] + 2 * xs[i] + xs[i + 1]) / 4
        ys[i] = (ys[i - 1] + 2 * ys[i] + ys[i + 1]) / 4
      }
    }
  }
  const m = xs.length
  const cum = new Float64Array(m)
  for (let i = 1; i < m; i++) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1])
  const L = cum[m - 1]
  const dt = 1 / 240
  const peak = 2720 * rand.range(0.7, 1.6) * (0.75 + Math.min(1, L / 1280) * 0.5) // gu/초 (85 bu/초 안팎)
  // rest: 길의 한 곳에서 몇 표본 동안 제자리에 멈춰 꾹 누른다
  const restAt = kind === 'rest' ? rand.range(0, 1) * L : -1
  const restLen = kind === 'rest' ? rand.int(4, 16) : 0
  const restRise = kind === 'rest' ? rand.range(0.2, 0.6) : 0
  const samples = []
  let rested = false
  let s = 0
  let idx = 0
  let time = 0
  for (;;) {
    while (idx < m - 2 && cum[idx + 1] < s) idx++
    const seg = cum[idx + 1] - cum[idx] || 1e-9
    const t = Math.min(1, Math.max(0, (s - cum[idx]) / seg))
    const x = xs[idx] + (xs[idx + 1] - xs[idx]) * t
    const y = ys[idx] + (ys[idx + 1] - ys[idx]) * t
    const sl = slow[idx] + (slow[idx + 1] - slow[idx]) * t
    if (!rested && restAt >= 0 && s >= restAt) {
      rested = true
      for (let k = 0; k < restLen; k++) {
        samples.push([x, y, time, sl, (restRise * (k + 1)) / restLen, true])
        time += dt
      }
    }
    samples.push([x, y, time, sl, rested ? restRise : 0, false])
    if (s >= L) break
    const env = Math.min(
      1,
      0.25 + 0.75 * Math.min(1, s / Math.min(192, L * 0.3)),
      0.3 + 0.7 * Math.min(1, (L - s) / Math.min(160, L * 0.25)),
    )
    s = Math.min(L, s + Math.max(0.6, peak * env * (1 - 0.65 * sl) * dt))
    time += dt
  }
  const T = time
  const plateau = Math.min(0.9, Math.max(0.2, 0.5 + rand.gauss() * 0.1))
  const upMs = rand.range(22, 40)
  const downMs = rand.range(16, 30)
  const jitter = 1.6 // gu (0.05 bu)
  const tremPhase = rand() * 6.28
  const tremFreq = rand.range(7, 11)
  const ramp = kind === 'ramp' ? rand.int(0, 2) : -1 // 0: 0→1로 오름, 1: 1→0으로 내림, 2: 가운데가 볼록
  for (const [x, y, tm, sl, rise, still] of samples) {
    const up = Math.min(1, (tm * 1000) / upMs)
    const down = Math.min(1, ((T - tm) * 1000) / downMs)
    let p = plateau * (0.25 + 0.75 * Math.sin((up * Math.PI) / 2)) * (0.3 + 0.7 * Math.sin((down * Math.PI) / 2))
    p += sl * 0.05 + rand.gauss() * 0.012 + rise
    if (ramp === 0) p = tm / T
    if (ramp === 1) p = 1 - tm / T
    if (ramp === 2) p = 0.15 + 0.8 * Math.exp(-(((tm / T - 0.5) / 0.12) ** 2))
    const trem = Math.sin(tremPhase + tm * tremFreq * 6.283) * jitter * 1.54
    const jx = still ? 0 : rand.gauss() * jitter + trem
    const jy = still ? 0 : rand.gauss() * jitter + trem
    pts.push(Math.round(ox + x + jx), Math.round(oy + y + jy), snapP(p))
  }
  if (kind === 'hook' && pts.length > 36) {
    // 펜을 떼며 생기는 꼬리: 빠르게 옆으로 흐르며 필압이 꺼진다
    const n = pts.length
    const dx = pts[n - 3] - pts[n - 6]
    const dy = pts[n - 2] - pts[n - 5]
    const dl = Math.hypot(dx, dy) || 1
    const side = rand.range(-1, 1)
    let px = pts[n - 3]
    let py = pts[n - 2]
    let pp = pts[n - 1]
    for (let i = 0, k = rand.int(2, 4); i < k; i++) {
      px += ((-dy / dl) * side + (dx / dl) * 0.5) * 14
      py += ((dx / dl) * side + (dy / dl) * 0.5) * 14
      pp *= 0.55
      pts.push(Math.round(px), Math.round(py), snapP(pp))
    }
  }
  return { pts, n: pts.length / 3, kind }
}

/** 여러 종류를 골고루 섞은 획 count개 (판의 여기저기에, 글자 크기 20~40 bu) */
function rawStrokes(seed, count) {
  const rand = rng(seed)
  const out = []
  for (let i = 0; i < count; i++) {
    const ox = rand.int(4000, 56000)
    const oy = rand.int(4000, 30000)
    out.push(rawStroke(rand, KINDS[i % KINDS.length], { ox, oy, size: rand.range(640, 1280), round: rand() < 0.7 }))
  }
  return out
}

// ── 기준: 실제로 그려지는 곡선 ─────────────────────────────────────────────

/**
 * 조절점 → 4.1의 곡선을 (x, y, z = p × zScale) 공간에서 촘촘히 편 꺾은선 [x, y, z, ...].
 * 곡선마다 현과 곡선 사이가 fine을 넘지 않을 만큼 잘게 나눈다.
 */
function drawnCurve(pts, n, zScale, fine) {
  const out = []
  const P = (i) => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2] * zScale]
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
  if (n === 0) return out
  out.push(...P(0))
  if (n === 1) return out
  if (n === 2) {
    out.push(...P(1))
    return out
  }
  let A = mid(P(0), P(1))
  out.push(...A)
  for (let i = 1; i < n - 1; i++) {
    const C = P(i)
    const B = mid(C, P(i + 1))
    const dev = Math.hypot(A[0] - 2 * C[0] + B[0], A[1] - 2 * C[1] + B[1], A[2] - 2 * C[2] + B[2])
    const k = Math.min(2048, Math.max(2, Math.ceil(Math.sqrt(dev / (4 * fine)))))
    for (let s = 1; s <= k; s++) {
      const t = s / k
      const w0 = (1 - t) * (1 - t)
      const w1 = 2 * t * (1 - t)
      const w2 = t * t
      out.push(w0 * A[0] + w1 * C[0] + w2 * B[0], w0 * A[1] + w1 * C[1] + w2 * B[1], w0 * A[2] + w1 * C[2] + w2 * B[2])
    }
    A = B
  }
  out.push(...P(n - 1))
  return out
}

function distToCurve(curve, px, py, pz) {
  if (curve.length === 3) return Math.hypot(px - curve[0], py - curve[1], pz - curve[2])
  let best = Infinity
  for (let i = 0; i + 5 < curve.length; i += 3) {
    const ax = curve[i]
    const ay = curve[i + 1]
    const az = curve[i + 2]
    const dx = curve[i + 3] - ax
    const dy = curve[i + 4] - ay
    const dz = curve[i + 5] - az
    const l2 = dx * dx + dy * dy + dz * dz
    let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const ex = px - (ax + dx * t)
    const ey = py - (ay + dy * t)
    const ez = pz - (az + dz * t)
    const d = ex * ex + ey * ey + ez * ez
    if (d < best) best = d
  }
  return Math.sqrt(best)
}

/**
 * 받은 점에서 "같은 자리에 머문 점들"을 하나로 합친다. 줄이는 쪽의 약속과 같다:
 * 같은 자리의 점은 점을 늘리지 않고 가장 센 필압만 남긴다. 다만 선의 맨 첫 자리는 이미 확정된 뒤라 첫 필압 그대로다.
 */
function mergeResting(pts, n) {
  const out = []
  for (let i = 0; i < n; i++) {
    const x = pts[i * 3]
    const y = pts[i * 3 + 1]
    const p = pts[i * 3 + 2]
    const m = out.length
    if (m && out[m - 3] === x && out[m - 2] === y) {
      if (m > 3 && p > out[m - 1]) out[m - 1] = p
      continue
    }
    out.push(x, y, p)
  }
  return out
}

/** 받은 점들이 조절점의 곡선에서 가장 멀리 떨어진 거리 ÷ tol, 그리고 tol을 넘은 점의 수 */
function worstError(rawPts, rawN, simPts, simN, zScale, tol) {
  const curve = drawnCurve(simPts, simN, zScale, tol / 200)
  const raw = mergeResting(rawPts, rawN)
  let worst = 0
  let over = 0
  for (let k = 0; k < raw.length; k += 3) {
    const d = distToCurve(curve, raw[k], raw[k + 1], raw[k + 2] * zScale) / tol
    if (d > worst) worst = d
    if (d > 1) over++
  }
  return { worst, over, points: raw.length / 3 }
}

function feed(simplifier, pts, n) {
  for (let i = 0; i < n; i++) simplifier.add(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2])
  return simplifier
}

/** 곧게 이어진 받은 점: 꼭짓점들 사이를 step 간격의 정수 점으로 채운다 (같은 점은 한 번만) */
function polyline(corners, step, p = 0.5) {
  const pts = []
  for (let c = 0; c + 1 < corners.length; c++) {
    const [x0, y0] = corners[c]
    const [x1, y1] = corners[c + 1]
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / step))
    for (let i = c === 0 ? 0 : 1; i <= n; i++) {
      pts.push(Math.round(x0 + ((x1 - x0) * i) / n), Math.round(y0 + ((y1 - y0) * i) / n), p)
    }
  }
  return pts
}

function hasDoubledPointNear(pts, n, x, y, radius) {
  for (let i = 1; i < n; i++) {
    const same = pts[i * 3] === pts[i * 3 - 3] && pts[i * 3 + 1] === pts[i * 3 - 2]
    if (same && Math.hypot(pts[i * 3] - x, pts[i * 3 + 1] - y) <= radius) return true
  }
  return false
}

// ── 점 0개, 1개, 2개 ───────────────────────────────────────────────────────

test('점 0개, 1개, 2개: finish()와 head()', () => {
  const empty = new StreamSimplifier(4.8)
  eq(empty.head(), null)
  eq([empty.n, empty.out, empty.pending], [0, [], 0])
  eq(empty.finish(), { pts: [], n: 0 })

  const one = new StreamSimplifier(4.8, 14.4)
  eq(one.add(100, 200, 0.25), 1, '첫 점은 바로 확정된다')
  eq([one.n, one.out], [1, [100, 200, 0.25]])
  eq(one.head(), null, '확정되지 않은 점이 없으면 head()는 null')
  const done = one.finish()
  eq(done, { pts: [100, 200, 0.25], n: 1 })
  ok(done.pts === one.out, 'finish()의 pts는 out과 같은 배열')
  eq(one.finish(), { pts: [100, 200, 0.25], n: 1 }, 'finish()를 다시 불러도 같다')

  const two = new StreamSimplifier(4.8, 14.4)
  eq(two.add(100, 200, 0.25), 1)
  eq(two.add(400, 260, 0.5), 0, '둘째 점은 아직 확정되지 않는다')
  eq([two.n, two.out, two.pending], [1, [100, 200, 0.25], 1])
  eq(two.head(), [400, 260, 0.5])
  eq(two.finish(), { pts: [100, 200, 0.25, 400, 260, 0.5], n: 2 })
  eq(two.head(), null)
  eq(two.pending, 0)

  // 같은 자리의 점 둘은 점 하나다
  const twice = new StreamSimplifier(4.8, 14.4)
  twice.add(100, 200, 0.25)
  eq(twice.add(100, 200, 0.25), 0)
  eq(twice.finish(), { pts: [100, 200, 0.25], n: 1 })

  eq(simplifyStream([], 0, 4.8), { pts: [], n: 0 })
  eq(simplifyStream([7, 8, 0.5], 1, 4.8), { pts: [7, 8, 0.5], n: 1 })
  eq(simplifyStream([7, 8, 0.5, 90, 8, 0.5], 2, 4.8), { pts: [7, 8, 0.5, 90, 8, 0.5], n: 2 })
})

test('잘못된 설정은 오류 (허용 오차가 수가 아니면 선이 통째로 뭉개진다)', () => {
  for (const tol of [0, -1, NaN, Infinity, undefined, null]) {
    throws(() => new StreamSimplifier(tol), RangeError, `tol ${String(tol)}`)
  }
  for (const zScale of [-1, NaN, Infinity]) throws(() => new StreamSimplifier(4.8, zScale), RangeError, `zScale ${zScale}`)
  for (const maxWin of [0, 1, 2.5, NaN, Infinity, -3]) {
    throws(() => new StreamSimplifier(4.8, 0, maxWin), RangeError, `maxWin ${maxWin}`)
  }
  throws(() => simplifyStream([1, 2, 0.5], 1, 0), RangeError)
  // 기본값: 필압을 보지 않고, 창은 48
  const s = new StreamSimplifier(1)
  for (let i = 0; i < 200; i++) s.add(i * 10, 0, i / 200)
  eq(s.finish().n, 2 + Math.floor(198 / 48), '기본값 zScale 0, maxWin 48')
  ok(new StreamSimplifier(1, 0, 2).finish().n === 0)
  eq(INK.simplifierWindow, 48)
})

// ── (a) 받은 점은 모두 그려지는 곡선에서 tol 안 ────────────────────────────

test('받은 점은 모두 실제로 그려지는 곡선 가까이에 있다 (획 150개 × 6가지 설정, 필압 포함 3차원)', () => {
  const raws = rawStrokes(11, 150)
  const rawTotal = raws.reduce((sum, s) => sum + s.n, 0)
  // [굵기 bu, 쓰는 배율, 필압을 보는가]
  const configs = [
    [1.5, 1, true],
    [1.5, 1, false],
    [6, 1, true],
    [20, 1, true],
    [1, 5, true], // 크게 확대해서 쓸 때: tol이 바닥값 1 gu (격자 한 칸)
    [1.5, 0.5, true], // 축소해서 쓸 때: tol 9.6 gu
  ]
  let worstAll = 0
  let overAll = 0
  let pointsAll = 0
  for (const [widthBu, scale, aware] of configs) {
    const width = widthBu * GRID
    const tol = simplifyTol(width, scale)
    const zScale = aware ? width * INK.storeThinning : 0
    let worst = 0
    let over = 0
    let kept = 0
    let corners = 0
    for (const raw of raws) {
      const sim = simplifyStream(raw.pts, raw.n, tol, zScale)
      eq(sim.pts.length, sim.n * 3)
      ok(sim.n >= 1 && sim.n <= 2 * raw.n, '조절점 수')
      kept += sim.n
      for (let k = 1; k < sim.n; k++) {
        if (sim.pts[k * 3] === sim.pts[k * 3 - 3] && sim.pts[k * 3 + 1] === sim.pts[k * 3 - 2]) corners++
      }
      const e = worstError(raw.pts, raw.n, sim.pts, sim.n, zScale, tol)
      if (e.worst > worst) worst = e.worst
      over += e.over
      pointsAll += e.points
    }
    ok(worst <= BOUND, `굵기 ${widthBu} bu, 배율 ${scale}: 받은 점이 곡선에서 tol × ${worst} 떨어졌다`)
    // 100%에서 쓴 글씨는 점이 1/4 아래로 준다. (배율 5의 설정은 tol이 만든 획의 떨림보다 작아서 덜 준다. 오차만 본다)
    if (scale <= 1) ok(kept < rawTotal / 4, `굵기 ${widthBu} bu, 배율 ${scale}: 점이 거의 줄지 않았다 (${rawTotal} → ${kept})`)
    worstAll = Math.max(worstAll, worst)
    overAll += over
    notes.push(
      `굵기 ${widthBu} bu, 배율 ${scale}, ${aware ? '필압 포함' : '필압 없이'} (tol ${tol.toFixed(2)} gu): ` +
        `선 하나에 점 ${(rawTotal / raws.length).toFixed(1)} → ${(kept / raws.length).toFixed(1)}개, 모서리(같은 점 두 번) ${corners}곳, ` +
        `최대 오차 tol × ${worst.toFixed(3)}`,
    )
  }
  // tol을 조금이라도 넘는 점은 드물다
  ok(overAll < pointsAll * 0.002, `tol을 넘은 점이 너무 많다 (${overAll} / ${pointsAll})`)
  notes.push(`받은 점 ${pointsAll}개 가운데 tol을 넘은 것 ${overAll}개 (가장 큰 것 tol × ${worstAll.toFixed(3)}, 약속은 tol × ${BOUND})`)
})

test('쓰는 도중에도 지켜진다: 지금까지 받은 점은 모두 [out…, head()]의 곡선 가까이에 있다', () => {
  const width = 6 * GRID
  const tol = simplifyTol(width)
  const zScale = width * INK.storeThinning
  let worst = 0
  let prefixes = 0
  for (const raw of rawStrokes(23, 40)) {
    const s = new StreamSimplifier(tol, zScale)
    for (let i = 0; i < raw.n; i++) {
      s.add(raw.pts[i * 3], raw.pts[i * 3 + 1], raw.pts[i * 3 + 2])
      if (i % 6 !== 0 && i !== raw.n - 1) continue
      const head = s.head()
      const live = head ? [...s.out, ...head] : s.out
      const e = worstError(raw.pts, i + 1, live, live.length / 3, zScale, tol)
      if (e.worst > worst) worst = e.worst
      prefixes++
    }
  }
  ok(worst <= BOUND, `쓰는 도중 받은 점이 곡선에서 tol × ${worst} 떨어졌다`)
  notes.push(`쓰는 도중: 선 40개의 중간 상태 ${prefixes}곳에서 최대 오차 tol × ${worst.toFixed(3)}`)
})

// ── (a) 모서리와 되돌아오는 선 ─────────────────────────────────────────────

test('ㄴ, ㄱ 모양의 모서리가 깎이지 않는다 (다음 점이 멀면 같은 점 두 번으로 남는다)', () => {
  const shapes = [
    ['ㄴ', 48, [[10000, 10000], [10000, 10800], [10900, 10800]]],
    ['ㄱ', 48, [[10000, 10000], [10900, 10000], [10750, 10850]]],
    ['Z', 48, [[10000, 10000], [10800, 10000], [10000, 10700], [10800, 10700]]],
    ['굵은 펜의 ㄴ', 640, [[10000, 10000], [10000, 10800], [10900, 10800]]],
  ]
  let doubledCorners = 0
  for (const [name, width, corners] of shapes) {
    const tol = simplifyTol(width)
    const zScale = width * INK.storeThinning
    for (const step of [6, 13, 37, 60]) {
      const pts = polyline(corners, step)
      const n = pts.length / 3
      const sim = simplifyStream(pts, n, tol, zScale)
      const e = worstError(pts, n, sim.pts, sim.n, zScale, tol)
      ok(e.worst <= BOUND, `${name} (간격 ${step}): 오차 tol × ${e.worst}`)
      const curve = drawnCurve(sim.pts, sim.n, 0, tol / 200)
      for (const [cx, cy] of corners.slice(1, -1)) {
        // 그려지는 곡선이 진짜 모서리를 tol 안에서 지난다
        const d = distToCurve(curve, cx, cy, 0)
        ok(d <= tol * BOUND, `${name} (간격 ${step}): 곡선이 모서리에서 ${d} gu 떨어져 있다`)
        // 모서리 다음 점이 tol의 2.6배보다 멀면, 가까운 조절점 둘로는 모서리를 살릴 수 없어서 같은 점을 두 번 넣는다
        if (step >= 2.6 * tol) {
          ok(hasDoubledPointNear(sim.pts, sim.n, cx, cy, tol * BOUND), `${name} (간격 ${step}): 모서리 (${cx}, ${cy})가 두 번 들어 있지 않다`)
          doubledCorners++
        }
      }
      // 곧은 변에는 점이 거의 남지 않는다: 양 끝 + 모서리마다 둘 (+ 여유 둘).
      // 다만 받은 점이 아주 촘촘하면 maxWin(48)개마다 한 점은 확정되므로 그만큼은 더 남는다.
      const windowCommits = Math.ceil(n / INK.simplifierWindow)
      ok(sim.n <= 2 + 2 * (corners.length - 2) + 2 + windowCommits, `${name} (간격 ${step}): 조절점이 ${sim.n}개나 남았다`)
    }
  }
  ok(doubledCorners >= 12, `같은 점 두 번을 확인한 모서리 ${doubledCorners}곳`)
})

test('모서리를 두 번 넣지 않으면 얼마나 깎이는가 (이 규칙이 왜 있는지)', () => {
  // 같은 점 두 번을 한 번으로 줄여서 그리면 곡선이 모서리 안쪽으로 지나간다
  const corners = [[10000, 10000], [10000, 10800], [10900, 10800]]
  const pts = polyline(corners, 37) // 모서리 다음 점이 tol의 2.6배보다 멀어야 같은 점 두 번이 된다
  const tol = simplifyTol(48)
  const sim = simplifyStream(pts, pts.length / 3, tol)
  const single = []
  for (let i = 0; i < sim.n; i++) {
    if (i > 0 && sim.pts[i * 3] === sim.pts[i * 3 - 3] && sim.pts[i * 3 + 1] === sim.pts[i * 3 - 2]) continue
    single.push(sim.pts[i * 3], sim.pts[i * 3 + 1], sim.pts[i * 3 + 2])
  }
  ok(single.length < sim.pts.length, '모서리가 두 번 들어 있어야 하는 시험이다')
  const cut = distToCurve(drawnCurve(single, single.length / 3, 0, tol / 200), 10000, 10800, 0)
  const kept = distToCurve(drawnCurve(sim.pts, sim.n, 0, tol / 200), 10000, 10800, 0)
  ok(cut > 10 * tol, `한 번만 넣으면 모서리가 ${cut.toFixed(1)} gu 깎인다`)
  ok(kept <= tol * BOUND)
  notes.push(`모서리: 같은 점 두 번이면 진짜 모서리에서 ${kept.toFixed(2)} gu, 한 번이면 ${cut.toFixed(1)} gu (tol ${tol} gu)`)
})

test('갔다가 같은 길로 되돌아오는 선(끝이 뾰족한 선)도 끝까지 그려진다', () => {
  const tol = simplifyTol(48)
  for (const [tip, back] of [[11000, 10300], [10700, 10000], [12000, 11900]]) {
    for (const step of [5, 9, 13, 40]) {
      const pts = polyline([[10000, 10000], [tip, 10000], [back, 10000]], step)
      const n = pts.length / 3
      for (const zScale of [0, 14.4]) {
        const sim = simplifyStream(pts, n, tol, zScale)
        const e = worstError(pts, n, sim.pts, sim.n, zScale, tol)
        ok(e.worst <= BOUND, `끝 ${tip}, 되돌아온 곳 ${back}, 간격 ${step}: 오차 tol × ${e.worst}`)
        // 그려지는 곡선이 뾰족한 끝까지 간다
        const reach = distToCurve(drawnCurve(sim.pts, sim.n, 0, tol / 200), tip, 10000, 0)
        ok(reach <= tol * BOUND, `끝 ${tip}, 간격 ${step}: 곡선이 끝에서 ${reach} gu 모자란다`)
        // 되돌아오는 첫 점이 멀면 끝 점이 두 번 들어간다
        if (step >= 2.6 * tol) ok(hasDoubledPointNear(sim.pts, sim.n, tip, 10000, tol * BOUND), `끝 ${tip}이 두 번 들어 있지 않다`)
        ok(sim.n <= 6 + Math.ceil(n / INK.simplifierWindow), `조절점 ${sim.n}개`)
      }
    }
  }
  // 비스듬히 되돌아오는 선 (V를 아주 좁게)
  const pts = polyline([[10000, 10000], [11200, 10900], [10100, 10040]], 13)
  const sim = simplifyStream(pts, pts.length / 3, tol)
  ok(worstError(pts, pts.length / 3, sim.pts, sim.n, 0, tol).worst <= BOUND)
  ok(hasDoubledPointNear(sim.pts, sim.n, 11200, 10900, tol * BOUND))
})

// ── (b) 한번 확정된 조절점은 바뀌지 않는다 ─────────────────────────────────

test('한번 out에 들어간 조절점은 그 뒤의 add()와 finish()로 바뀌지 않는다', () => {
  let adds = 0
  let commits = 0
  for (const [width, seed] of [[48, 31], [320, 32]]) {
    const tol = simplifyTol(width)
    for (const raw of rawStrokes(seed, 60)) {
      const s = new StreamSimplifier(tol, width * INK.storeThinning)
      let before = []
      for (let i = 0; i < raw.n; i++) {
        const n0 = s.n
        const added = s.add(raw.pts[i * 3], raw.pts[i * 3 + 1], raw.pts[i * 3 + 2])
        adds++
        commits += added
        assert.ok(added === 0 || added === 1 || added === 2, 'add()는 0, 1, 2를 돌려준다')
        assert.equal(s.n, n0 + added, 'add()가 돌려준 수만큼 n이 는다')
        assert.equal(s.out.length, s.n * 3, 'out의 길이는 늘 n × 3')
        // 앞에서 본 조절점이 그대로인가
        for (let k = 0; k < before.length; k++) {
          if (s.out[k] !== before[k]) assert.fail(`${i}번째 add() 뒤에 확정된 값이 바뀌었다 (자리 ${k})`)
        }
        if (added) before = s.out.slice()
      }
      const head = s.head()
      const live = head ? [...s.out, ...head] : s.out.slice()
      const done = s.finish()
      eq(done.pts, live, 'finish()의 결과 = 쓰는 중의 [out…, head()]')
      eq(done.n, live.length / 3)
      for (let k = 0; k < before.length; k++) {
        if (done.pts[k] !== before[k]) assert.fail('finish()가 확정된 값을 바꿨다')
      }
    }
  }
  checks += adds
  ok(commits > 500, `확정이 충분히 일어나야 하는 시험이다 (${commits})`)
  notes.push(`되돌아가지 않음: add() ${adds}번, 확정 ${commits}번 동안 이미 확정된 조절점이 바뀐 적 없음`)
})

test('쓰는 중의 윤곽 = 펜을 뗀 뒤의 윤곽 (명령이 하나도 다르지 않다)', () => {
  const width = 192
  const tol = Math.max(INK.flattenTolGu, INK.flattenTolWidthRatio * width)
  const record = (pts, n) => {
    const cmds = []
    const path = {
      moveTo: (x, y) => cmds.push('M', x, y),
      lineTo: (x, y) => cmds.push('L', x, y),
      arc: (...args) => cmds.push('A', ...args),
      closePath: () => cmds.push('Z'),
    }
    addOutline(path, strokeSamples(pts, n, width, INK.penThinning, tol), tol)
    return cmds
  }
  for (const raw of rawStrokes(51, 30)) {
    const s = feed(new StreamSimplifier(simplifyTol(width), width * INK.storeThinning), raw.pts, raw.n)
    const head = s.head()
    const live = head ? [...s.out, ...head] : s.out.slice()
    const liveCmds = record(live, live.length / 3)
    const done = s.finish()
    eq(record(done.pts, done.n), liveCmds, `${raw.kind}`)
  }
})

// ── (c) 필압은 세 번째 좌표 ────────────────────────────────────────────────

test('곧은 선의 가운데에서 필압이 볼록하면, 그 볼록한 곳이 남는다', () => {
  // 곧은 가로선 1200 gu. 필압은 양 끝 0.2, 가운데 0.9
  const pts = []
  for (let i = 0; i <= 100; i++) {
    const p = 0.2 + 0.7 * Math.exp(-(((i - 50) / 12) ** 2))
    pts.push(10000 + i * 12, 10000, Math.round(p * 63) / 63)
  }
  const n = 101
  for (const width of [192, 320, 640]) {
    const tol = simplifyTol(width)
    const zScale = width * INK.storeThinning
    // (창을 넉넉히 줘서, 창 때문에 생기는 점이 섞이지 않게 한다)
    const aware = simplifyStream(pts, n, tol, zScale, 200)
    const blind = simplifyStream(pts, n, tol, 0, 200)
    // 필압을 보지 않으면 양 끝 점만 남고, 양 끝의 약한 필압으로 선 전체가 가늘어진다
    eq(blind.n, 2, `굵기 ${width}: 필압을 보지 않으면 양 끝 점만 남는다`)
    const blindError = worstError(pts, n, blind.pts, blind.n, zScale, tol).worst
    ok(blindError > 5, `굵기 ${width}: 필압을 보지 않았을 때의 굵기 오차가 tol × ${blindError}`)
    // 필압을 보면 볼록한 곳이 남는다
    let maxP = 0
    for (let i = 0; i < aware.n; i++) maxP = Math.max(maxP, aware.pts[i * 3 + 2])
    ok(aware.n > blind.n, `굵기 ${width}: 조절점 ${aware.n}개`)
    ok(maxP >= 0.9 - (BOUND * tol) / zScale - 1 / 63, `굵기 ${width}: 가장 센 필압이 ${maxP}로 줄었다`)
    const e = worstError(pts, n, aware.pts, aware.n, zScale, tol)
    ok(e.worst <= BOUND, `굵기 ${width}: 굵기까지 본 오차 tol × ${e.worst}`)
    // 모든 조절점이 같은 직선 위에 있다 (자리는 곧은 선 그대로)
    for (let i = 0; i < aware.n; i++) eq(aware.pts[i * 3 + 1], 10000)
  }
})

// ── 멈춰서 꾹 누르기 ───────────────────────────────────────────────────────

test('펜이 멈춘 채 필압이 오르면, 굵어지는 곳이 그 자리에만 남는다 (앞쪽 가는 선으로 번지지 않는다)', () => {
  // 필압 13/63으로 곧게 480 gu를 긋고, 끝의 같은 격자점에서 필압이 63/63까지 오른다
  const pts = []
  for (let i = 0; i <= 40; i++) pts.push(10000 + i * 12, 10000, 13 / 63)
  for (let k = 1; k <= 10; k++) pts.push(10480, 10000, (13 + 5 * k) / 63)
  const n = pts.length / 3
  for (const width of [48, 192, 320, 640]) {
    const tol = simplifyTol(width)
    const zScale = width * INK.storeThinning
    const sim = simplifyStream(pts, n, tol, zScale)
    const e = worstError(pts, n, sim.pts, sim.n, zScale, tol)
    ok(e.worst <= BOUND, `굵기 ${width}: 오차 tol × ${e.worst}`)
    // 끝 점은 가장 센 필압을 갖는다
    eq(sim.pts.slice(-3), [10480, 10000, 1])
    // 끝 바로 앞에 약한 필압의 조절점이 있어서, 굵어지는 구간이 짧다
    ok(sim.n >= 3, `굵기 ${width}: 조절점 ${sim.n}개 (둘뿐이면 선 전체가 쐐기 모양이 된다)`)
    const before = sim.pts.slice(-6, -3)
    eq(before[2], 13 / 63, '끝 앞의 조절점은 약한 필압')
    ok(10480 - before[0] <= 60, `굵기 ${width}: 굵어지는 구간이 ${10480 - before[0]} gu`)
  }
  // 멈춘 동안 head()는 그 자리의 가장 센 필압을 갖는다. 필압이 내려가도 줄지 않는다
  const s = new StreamSimplifier(4.8, 14.4)
  s.add(100, 100, 0.2)
  s.add(160, 100, 0.3)
  s.add(160, 100, 0.8)
  eq(s.head(), [160, 100, 0.8])
  s.add(160, 100, 0.4)
  eq(s.head(), [160, 100, 0.8], '같은 자리에서는 더 센 필압만 남는다')
  eq(s.pending, 1, '같은 자리의 점은 점을 늘리지 않는다')
  // 첫 점의 자리에 머물 때: 첫 점은 이미 확정됐으므로 그대로다
  const first = new StreamSimplifier(4.8, 14.4)
  first.add(100, 100, 0.1)
  eq(first.add(100, 100, 0.9), 0)
  eq([first.out, first.head()], [[100, 100, 0.1], null])
  // 필압을 보지 않는 선(zScale 0)에서는 같은 자리의 점이 아무것도 바꾸지 않는다
  const flat = new StreamSimplifier(4.8)
  flat.add(100, 100, 0.5)
  flat.add(160, 100, 0.5)
  flat.add(160, 100, 0.9)
  eq(flat.head(), [160, 100, 0.5])
})

// ── (d) head()는 늘 가장 최근 자리 ─────────────────────────────────────────

test('head()는 늘 가장 최근에 받은 자리다 (없으면 out의 마지막 점이 그 자리)', () => {
  let adds = 0
  for (const raw of rawStrokes(61, 80)) {
    const s = new StreamSimplifier(simplifyTol(192), 192 * INK.storeThinning)
    let restMax = 0 // 지금 자리에 머무는 동안의 가장 센 필압
    for (let i = 0; i < raw.n; i++) {
      const x = raw.pts[i * 3]
      const y = raw.pts[i * 3 + 1]
      const p = raw.pts[i * 3 + 2]
      const moved = i === 0 || x !== raw.pts[i * 3 - 3] || y !== raw.pts[i * 3 - 2]
      restMax = moved ? p : Math.max(restMax, p)
      s.add(x, y, p)
      adds++
      const head = s.head()
      if (head) {
        if (head[0] !== x || head[1] !== y) assert.fail(`${i}번째 점 뒤 head()가 (${head[0]}, ${head[1]}), 받은 점은 (${x}, ${y})`)
        if (head[2] !== restMax) assert.fail(`${i}번째 점 뒤 head()의 필압 ${head[2]}, 기대한 값 ${restMax}`)
        assert.ok(s.pending >= 1)
      } else {
        const m = s.out.length
        if (s.out[m - 3] !== x || s.out[m - 2] !== y) assert.fail(`${i}번째 점 뒤 head()가 없는데 마지막 조절점이 다른 자리다`)
        assert.equal(s.pending, 0)
      }
      // head()가 돌려준 배열을 고쳐도 안쪽은 바뀌지 않는다
      if (head) {
        head[0] = -1
        assert.equal(s.head()[0], x)
      }
    }
  }
  checks += adds
})

// ── (f) 정수가 들어가면 정수가 나온다 ──────────────────────────────────────

test('조절점은 받은 점 그대로다: 정수 좌표와 k/63 필압이 하나도 달라지지 않는다 (저장했다 읽어도 같은 숫자)', () => {
  let points = 0
  for (const width of [48, 640]) {
    for (const raw of rawStrokes(71, 100)) {
      const sim = simplifyStream(raw.pts, raw.n, simplifyTol(width), width * INK.storeThinning)
      // 받은 점을 차례로 훑으며 조절점을 찾는다: 순서가 그대로이고(같은 점 두 번은 허용), 값이 정확히 같다
      let at = 0
      for (let k = 0; k < sim.n; k++) {
        const x = sim.pts[k * 3]
        const y = sim.pts[k * 3 + 1]
        const p = sim.pts[k * 3 + 2]
        if (!Number.isInteger(x) || !Number.isInteger(y)) assert.fail(`정수가 아닌 조절점 (${x}, ${y})`)
        if (Math.round(p * 63) / 63 !== p) assert.fail(`k/63이 아닌 필압 ${p}`)
        const doubled = k > 0 && x === sim.pts[k * 3 - 3] && y === sim.pts[k * 3 - 2] && p === sim.pts[k * 3 - 1]
        if (doubled) continue
        // 받은 점 가운데 같은 자리이고, 그 자리에 머무는 동안 받은 필압 중에 p가 있는 첫 점을 찾는다
        let found = -1
        for (let r = at; r < raw.n && found < 0; r++) {
          if (raw.pts[r * 3] !== x || raw.pts[r * 3 + 1] !== y) continue
          for (let q = r; q < raw.n && raw.pts[q * 3] === x && raw.pts[q * 3 + 1] === y; q++) {
            if (raw.pts[q * 3 + 2] === p) found = r
          }
        }
        if (found < 0) assert.fail(`조절점 (${x}, ${y}, ${p})가 받은 점에 없거나 순서가 바뀌었다`)
        at = found
        points++
      }
      // 첫 점과 끝 점은 언제나 남는다
      eq(sim.pts.slice(0, 2), raw.pts.slice(0, 2))
      eq(sim.pts.slice(-3, -1), raw.pts.slice(-3, -1))
    }
  }
  checks += points
  // 정수가 아닌 값을 넣어도 계산해서 만든 점은 없다 (받은 값 그대로)
  const sim = simplifyStream([0.25, 0.75, 0.123, 100.5, 3.25, 0.456, 200.125, 90.5, 0.789], 3, 2)
  for (let k = 0; k < sim.n * 3; k++) ok([0.25, 0.75, 0.123, 100.5, 3.25, 0.456, 200.125, 90.5, 0.789].includes(sim.pts[k]))
})

// ── (g) 창 크기 ────────────────────────────────────────────────────────────

test('확정되지 않은 점은 maxWin개를 넘지 않는다 (아무리 곧은 선이어도 maxWin개마다 한 점은 확정된다)', () => {
  const N = 1000
  for (const maxWin of [2, 8, 48, 200]) {
    const s = new StreamSimplifier(4.8, 0, maxWin)
    let most = 0
    for (let i = 0; i < N; i++) {
      s.add(10000 + i * 10, 10000 + i * 3, 0.5)
      if (s.pending > most) most = s.pending
      assert.ok(s.pending <= maxWin, `확정되지 않은 점 ${s.pending}개 (maxWin ${maxWin})`)
    }
    eq(most, Math.min(maxWin, N - 1), `maxWin ${maxWin}: 가장 많이 쌓인 수`)
    const done = s.finish()
    eq(done.n, 2 + Math.floor((N - 2) / maxWin), `maxWin ${maxWin}: 곧은 선의 조절점 수`)
    // 확정된 점들은 maxWin 간격의 받은 점이다
    for (let k = 1; k < done.n - 1; k++) eq(done.pts[k * 3], 10000 + k * maxWin * 10)
  }
  // 굽은 선에서도 넘지 않는다
  for (const raw of rawStrokes(81, 30)) {
    const s = new StreamSimplifier(200, 0, 16) // 허용 오차를 아주 크게 줘서 거의 다 맞는다고 보게 한다
    for (let i = 0; i < raw.n; i++) {
      s.add(raw.pts[i * 3], raw.pts[i * 3 + 1], raw.pts[i * 3 + 2])
      assert.ok(s.pending <= 16)
    }
    checks++
  }
})

// ── 그 밖 ──────────────────────────────────────────────────────────────────

test('simplifyStream은 StreamSimplifier에 차례로 넣은 것과 같고, 같은 입력은 같은 결과를 낸다', () => {
  for (const raw of rawStrokes(91, 40)) {
    const tol = simplifyTol(192)
    const a = simplifyStream(raw.pts, raw.n, tol, 57.6)
    const b = feed(new StreamSimplifier(tol, 57.6), raw.pts, raw.n).finish()
    eq(a, { pts: b.pts, n: b.n })
    eq(simplifyStream(raw.pts, raw.n, tol, 57.6), a)
    ok(Array.isArray(a.pts), 'pts는 보통 배열 (Stroke.pts와 같은 모양)')
    // 형식 있는 배열(Float64Array)로 넣어도 같다
    eq(simplifyStream(Float64Array.from(raw.pts), raw.n, tol, 57.6), a)
    // n이 배열보다 짧으면 앞의 n개만 본다
    const half = Math.ceil(raw.n / 2)
    eq(simplifyStream(raw.pts, half, tol, 57.6), simplifyStream(raw.pts.slice(0, half * 3), half, tol, 57.6))
  }
})

test('허용 오차가 클수록 점이 적게 남는다', () => {
  const raws = rawStrokes(101, 60)
  let prev = Infinity
  const counts = []
  for (const tol of [1, 2.4, 4.8, 9.6, 19.2]) {
    let kept = 0
    for (const raw of raws) kept += simplifyStream(raw.pts, raw.n, tol, 14.4).n
    ok(kept < prev, `tol ${tol}: ${kept}개 (앞 단계 ${prev}개)`)
    prev = kept
    counts.push(`${tol} gu → ${(kept / raws.length).toFixed(1)}`)
  }
  notes.push(`허용 오차별 선 하나의 조절점 수 (굵기 1.5 bu): ${counts.join(', ')}`)
})

test('속도: 받은 점 하나에 몇 마이크로초 (손글씨 300획)', () => {
  const raws = rawStrokes(111, 300)
  const total = raws.reduce((sum, s) => sum + s.n, 0)
  const tol = simplifyTol(48)
  let best = Infinity
  for (let rep = 0; rep < 3; rep++) {
    const t0 = performance.now()
    for (const raw of raws) simplifyStream(raw.pts, raw.n, tol, 14.4)
    best = Math.min(best, performance.now() - t0)
  }
  // 펜은 1초에 점을 240개까지 준다. 점 하나에 0.1ms가 걸려도 1초에 24ms다
  ok(best < total * 0.1, `받은 점 ${total}개에 ${best.toFixed(1)}ms`)
  notes.push(`속도: 받은 점 ${total}개를 ${best.toFixed(1)}ms에 줄임 (점 하나에 ${((best / total) * 1000).toFixed(2)}µs)`)
})
