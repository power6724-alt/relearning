// 윤곽 만들기 시험 (docs/board-design.md 4.1 "버전 1이 뜻하는 것", 8.1).
//
// 가장 중요한 시험은 "감긴 수(winding number)를 정확히 세는 탐침"이다. 명령을 적어 두는 가짜 path에 윤곽을 만들고,
// 진짜 도형(표본마다 원 + 선분마다 네모) 안의 점은 감긴 수가 0이 아닌지, 밖의 점은 0인지 수십만 곳에서 확인한다.
// 픽셀로 보면 놓치는 "구멍"과 "가시"를 숫자로 잡아낸다(조사 때 흔한 방식의 윤곽은 120개 선 중 36~112개가 틀렸다).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  halfWidth,
  flattenStroke,
  dotRadius,
  strokeSamples,
  addOutline,
  addDashedOutline,
  strokeBounds,
} from '../../src/board/ink/outline.js'
import { simplifyStream } from '../../src/board/ink/simplify.js'
import { DASH_PATTERNS, GRID, INK } from '../../src/board/config.js'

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
const near = (a, b, eps, msg) => {
  assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} (받은 값 ${a}, 기대한 값 ${b}, 허용 ${eps})`)
  checks++
}
const throws = (fn, expected, msg) => {
  assert.throws(fn, expected, msg)
  checks++
}
after(() => {
  console.log(`ink-outline: 확인 ${checks}건`)
  for (const line of notes) console.log(`  ${line}`)
})

const THIN = INK.penThinning
const flattenTol = (width) => Math.max(INK.flattenTolGu, INK.flattenTolWidthRatio * width)
const simplifyTol = (width, scale = 1) =>
  Math.max((INK.simplifyTolPx / scale) * GRID, INK.simplifyTolWidthRatio * width, INK.simplifyTolMinGu)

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

// ── 손글씨 비슷한 획 만들기 (ink-simplify·ink-hit 시험에도 같은 코드가 있다. 시험 파일끼리는 불러올 수 없어서) ──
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

// ── 가짜 path와 감긴 수 ────────────────────────────────────────────────────

/**
 * 명령을 적어 두는 가짜 path.
 *   cmds: ['M', x, y, 'L', x, y, 'A', x, y, r, a0, a1, ccw, 'Z', ...]
 *   subs: 닫힌 조각마다 꼭짓점 [x, y, ...]. 호는 진짜 호에서 arcError 넘게 벗어나지 않게 편다
 */
function recorder(arcError = 0.05) {
  const subs = []
  const cmds = []
  let cur = null
  return {
    subs,
    cmds,
    moveTo(x, y) {
      cmds.push('M', x, y)
      cur = [x, y]
      subs.push(cur)
    },
    lineTo(x, y) {
      cmds.push('L', x, y)
      cur.push(x, y)
    },
    arc(x, y, r, a0, a1, ccw) {
      cmds.push('A', x, y, r, a0, a1, ccw ? 1 : 0)
      // 캔버스 규칙: ccw면 각도가 줄어드는 쪽으로 a0에서 a1까지 (한 바퀴를 넘지 않는다)
      let sweep = a1 - a0
      if (ccw) {
        while (sweep > 0) sweep -= Math.PI * 2
        if (sweep < -Math.PI * 2) sweep = -Math.PI * 2
      } else {
        while (sweep < 0) sweep += Math.PI * 2
        if (sweep > Math.PI * 2) sweep = Math.PI * 2
      }
      const step = 2 * Math.acos(Math.max(0, 1 - arcError / Math.max(r, arcError)))
      const n = Math.max(4, Math.ceil(Math.abs(sweep) / step))
      for (let i = 0; i <= n; i++) {
        const a = a0 + (sweep * i) / n
        cur.push(x + r * Math.cos(a), y + r * Math.sin(a))
      }
    },
    closePath() {
      cmds.push('Z')
    },
  }
}

/** 가로줄 y를 지나가는 모든 변: 지나가는 자리 xs(오름차순)와, 그 자리부터 오른쪽 끝까지의 방향 합 suffix */
function rowCrossings(subs, y) {
  const list = []
  for (const poly of subs) {
    const n = poly.length / 2
    for (let i = 0; i < n; i++) {
      const j = i + 1 === n ? 0 : i + 1
      const ay = poly[i * 2 + 1]
      const by = poly[j * 2 + 1]
      // 위로 지나가면 +1, 아래로 지나가면 −1 (끝점은 한쪽에만 넣는다)
      if (ay <= y) {
        if (by > y) list.push([poly[i * 2] + ((y - ay) * (poly[j * 2] - poly[i * 2])) / (by - ay), 1])
      } else if (by <= y) {
        list.push([poly[i * 2] + ((y - ay) * (poly[j * 2] - poly[i * 2])) / (by - ay), -1])
      }
    }
  }
  list.sort((a, b) => a[0] - b[0])
  const xs = new Float64Array(list.length)
  const suffix = new Int32Array(list.length + 1)
  for (let i = list.length - 1; i >= 0; i--) {
    xs[i] = list[i][0]
    suffix[i] = suffix[i + 1] + list[i][1]
  }
  return { xs, suffix }
}

/** 그 줄의 x에서의 감긴 수 = x보다 오른쪽에서 지나가는 변들의 방향 합 */
function windingAt(row, x) {
  let lo = 0
  let hi = row.xs.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (row.xs[mid] > x) hi = mid
    else lo = mid + 1
  }
  return row.suffix[lo]
}

/** 점 하나의 감긴 수를 변을 모두 돌며 직접 센다 (느리다. windingAt을 맞춰 보는 데만 쓴다) */
function windingSlow(subs, px, py) {
  let w = 0
  for (const poly of subs) {
    const n = poly.length / 2
    for (let i = 0; i < n; i++) {
      const j = i + 1 === n ? 0 : i + 1
      const ax = poly[i * 2]
      const ay = poly[i * 2 + 1]
      const bx = poly[j * 2]
      const by = poly[j * 2 + 1]
      const side = (bx - ax) * (py - ay) - (px - ax) * (by - ay)
      if (ay <= py) {
        if (by > py && side > 0) w++
      } else if (by <= py && side < 0) w--
    }
  }
  return w
}

/**
 * 진짜 도형(표본마다 원, 선분마다 수직으로 벌린 네모)의 가장자리까지 거리 비슷한 값: 조각마다 (거리 − 반지름)의 최솟값.
 * 음수면 안, 양수면 밖. segs에 적힌 선분들만 본다.
 */
function shapeMargin(S, segs, x, y) {
  let best = Infinity
  const single = S.length === 3
  for (const j of segs) {
    const a = j * 3
    const ex = x - S[a]
    const ey = y - S[a + 1]
    const e2 = ex * ex + ey * ey
    let d = Math.sqrt(e2) - S[a + 2]
    if (d < best) best = d
    if (single) break
    const fx = x - S[a + 3]
    const fy = y - S[a + 4]
    d = Math.sqrt(fx * fx + fy * fy) - S[a + 5]
    if (d < best) best = d
    const dx = S[a + 3] - S[a]
    const dy = S[a + 4] - S[a + 1]
    const l2 = dx * dx + dy * dy
    const t = (ex * dx + ey * dy) / l2
    if (t < 0 || t > 1) continue
    d = Math.sqrt(Math.max(0, e2 - t * t * l2)) - (S[a + 2] + t * (S[a + 5] - S[a + 2]))
    if (d < best) best = d
  }
  return best
}

/**
 * 윤곽(subs)을 진짜 도형(표본 S)과 탐침으로 비교한다. 탐침은 반지름의 1/5 간격의 격자(줄마다 어긋나게)에 놓는다.
 *   구멍: 진짜 도형 안쪽으로 margin보다 깊은 곳인데 감긴 수가 0
 *   가시: 진짜 도형 밖으로 margin보다 먼 곳인데 감긴 수가 0이 아님
 * tight가 붙은 것은 margin의 절반으로 센 것. 감긴 수의 가장 작은 값과 큰 값도 모은다(부호가 섞이면 반대로 도는 조각이 있다는 뜻).
 */
function probeOutline(S, subs, margin, rand, stats) {
  const m = S.length / 3
  let rmax = 0
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < S.length; i += 3) {
    if (S[i + 2] > rmax) rmax = S[i + 2]
    if (S[i + 1] < minY) minY = S[i + 1]
    if (S[i + 1] > maxY) maxY = S[i + 1]
  }
  const pad = 3 * margin
  const reach = rmax + pad
  const step = rmax / 5
  const segCount = Math.max(1, m - 1)
  for (let y = minY - reach + rand() * step; y <= maxY + reach; y += step) {
    // 이 줄 가까이에 있는 선분과, 탐침을 놓을 x 구간
    const segs = []
    const spans = []
    for (let j = 0; j < segCount; j++) {
      const a = j * 3
      const b = m > 1 ? a + 3 : a
      if (y < Math.min(S[a + 1], S[b + 1]) - reach || y > Math.max(S[a + 1], S[b + 1]) + reach) continue
      segs.push(j)
      spans.push([Math.min(S[a], S[b]) - reach, Math.max(S[a], S[b]) + reach])
    }
    if (segs.length === 0) continue
    spans.sort((p, q) => p[0] - q[0])
    const row = rowCrossings(subs, y)
    let x = -Infinity
    for (const [from, to] of spans) {
      if (x < from) x = from + rand() * step
      for (; x <= to; x += step) {
        const w = windingAt(row, x)
        if (w < stats.minW) stats.minW = w
        if (w > stats.maxW) stats.maxW = w
        const mg = shapeMargin(S, segs, x, y)
        const depth = mg < 0 ? -mg : mg
        if (depth >= margin) {
          stats.probes++
          if (mg < 0) stats.inside++
          if (mg < 0 && w === 0) stats.holes++
          if (mg > 0 && w !== 0) stats.spikes++
        }
        if (depth >= margin / 2) {
          if (mg < 0 && w === 0) stats.tightHoles++
          if (mg > 0 && w !== 0) stats.tightSpikes++
        }
        if (stats.slowEvery && ++stats.count % stats.slowEvery === 0) {
          stats.slowChecks++
          if (windingSlow(subs, x, y) !== w) stats.slowMismatch++
        }
      }
    }
  }
}

function newStats(slowEvery = 0) {
  return {
    probes: 0,
    inside: 0,
    holes: 0,
    spikes: 0,
    tightHoles: 0,
    tightSpikes: 0,
    minW: 0,
    maxW: 0,
    count: 0,
    slowEvery,
    slowChecks: 0,
    slowMismatch: 0,
  }
}

/** 표본 S의 윤곽을 만들어 탐침으로 검사한다. margin = 1 gu + 굵기의 2% (조사 때의 값: 0.03px + 굵기의 2%) */
function buildAndProbe(S, width, rand, stats, build = addOutline) {
  const margin = 1 + 0.02 * width
  const rec = recorder(margin / 32)
  build(rec, S, flattenTol(width))
  probeOutline(S, rec.subs, margin, rand, stats)
  return rec
}

// ── 기준 곡선: 4.1의 규칙을 그대로 옮긴 것 (모듈과 다른 방식으로, 곡선마다 같은 간격으로 촘촘히) ──

function referenceCurve(pts, n, width, thinning, stepsPerQuad = 64) {
  const out = []
  const P = (i) => [pts[i * 3], pts[i * 3 + 1], halfWidth(width, thinning, pts[i * 3 + 2])]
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
    for (let s = 1; s <= stepsPerQuad; s++) {
      const t = s / stepsPerQuad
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

/**
 * 점에서 꺾은선 [x, y, r, ...]까지의 거리. r을 주면 (x, y, r) 세 좌표로 잰다
 * (선이 스스로 가로지르는 곳에서 다른 가지의 반지름과 헷갈리지 않게).
 */
function distToPolyline(poly, x, y, r) {
  const useR = r !== undefined
  let best = Infinity
  if (poly.length === 3) return Math.hypot(x - poly[0], y - poly[1], useR ? r - poly[2] : 0)
  for (let i = 0; i + 5 < poly.length; i += 3) {
    const dx = poly[i + 3] - poly[i]
    const dy = poly[i + 4] - poly[i + 1]
    const dr = useR ? poly[i + 5] - poly[i + 2] : 0
    const ex = x - poly[i]
    const ey = y - poly[i + 1]
    const er = useR ? r - poly[i + 2] : 0
    const l2 = dx * dx + dy * dy + dr * dr
    let t = l2 > 0 ? (ex * dx + ey * dy + er * dr) / l2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const fx = ex - dx * t
    const fy = ey - dy * t
    const fr = er - dr * t
    const d = fx * fx + fy * fy + fr * fr
    if (d < best) best = d
  }
  return Math.sqrt(best)
}

/** 꺾은선(표본)에서 점 (x, y)가 놓인 자리까지, 처음부터 잰 길이 */
function arcPosition(S, x, y) {
  let best = Infinity
  let pos = 0
  let run = 0
  for (let i = 0; i + 5 < S.length; i += 3) {
    const dx = S[i + 3] - S[i]
    const dy = S[i + 4] - S[i + 1]
    const len = Math.hypot(dx, dy)
    let t = ((x - S[i]) * dx + (y - S[i + 1]) * dy) / (len * len)
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const d = Math.hypot(x - (S[i] + dx * t), y - (S[i + 1] + dy * t))
    if (d < best - 1e-9) {
      best = d
      pos = run + len * t
    }
    run += len
  }
  return { pos, dist: best }
}

function polylineLength(S) {
  let run = 0
  for (let i = 0; i + 5 < S.length; i += 3) run += Math.hypot(S[i + 3] - S[i], S[i + 4] - S[i + 1])
  return run
}

/** 꺾은선(표본)을 따라 처음부터 길이 pos인 자리의 [x, y, r] */
function pointAt(S, pos) {
  let run = 0
  for (let i = 0; i + 5 < S.length; i += 3) {
    const len = Math.hypot(S[i + 3] - S[i], S[i + 4] - S[i + 1])
    if (pos <= run + len || i + 8 >= S.length) {
      const t = Math.min(1, Math.max(0, (pos - run) / len))
      return [S[i] + (S[i + 3] - S[i]) * t, S[i + 1] + (S[i + 4] - S[i + 1]) * t, S[i + 2] + (S[i + 5] - S[i + 2]) * t]
    }
    run += len
  }
  return [S[0], S[1], S[2]]
}

/** 적어 둔 명령에서 반원(사슬의 끝)과 온전한 원을 골라낸다. 사슬 하나는 [끝 반원, 시작 반원] 순서로 호가 둘이다 */
function arcsOf(cmds) {
  const caps = []
  const discs = []
  let paths = 0
  for (let i = 0; i < cmds.length; ) {
    const c = cmds[i]
    if (c === 'M') {
      paths++
      i += 3
    } else if (c === 'L') {
      i += 3
    } else if (c === 'A') {
      const arc = { x: cmds[i + 1], y: cmds[i + 2], r: cmds[i + 3], sweep: cmds[i + 5] - cmds[i + 4], ccw: cmds[i + 6] }
      if (Math.abs(Math.abs(arc.sweep) - Math.PI * 2) < 1e-9) discs.push(arc)
      else caps.push(arc)
      i += 7
    } else {
      i += 1
    }
  }
  return { caps, discs, paths }
}

/** 무늬대로 자르면 "칠함" 조각이 어디서 어디까지인가 (길이 total인 선에서). 기준 계산 */
function expectedDashes(pattern, total) {
  const pieces = []
  let pos = 0
  for (let k = 0; pos < total; k = (k + 1) % pattern.length) {
    const end = pos + pattern[k]
    if (k % 2 === 0) pieces.push([pos, Math.min(end, total)])
    pos = end
  }
  return pieces
}

// ── 반지름 ─────────────────────────────────────────────────────────────────

test('halfWidth: 필압 0.5에서 굵기의 절반, thinning 0.3이면 0.7배 ~ 1.3배', () => {
  eq(halfWidth(48, 0, 0), 24)
  eq(halfWidth(48, 0, 1), 24)
  eq(halfWidth(48, 0.3, 0.5), 24)
  near(halfWidth(48, 0.3, 0), 24 * 0.7, 1e-12)
  near(halfWidth(48, 0.3, 1), 24 * 1.3, 1e-12)
  near(halfWidth(640, INK.penThinning, 0.25), 320 * (1 - INK.penThinning + 2 * INK.penThinning * 0.25), 1e-9)
  // 필압에 대해 곧은 비례다
  near(halfWidth(100, 0.3, 0.2) + halfWidth(100, 0.3, 0.8), 2 * halfWidth(100, 0.3, 0.5), 1e-12)
})

// ── 중심선 펴기 ────────────────────────────────────────────────────────────

test('flattenStroke: 점 0개, 1개, 2개', () => {
  eq(flattenStroke([], 0, 48, THIN, 0.75), [])
  eq(flattenStroke([100, 200, 0.5], 1, 48, 0, 0.75), [100, 200, 24])
  // 반지름은 halfWidth와 같은 식이다 (계산 순서가 달라 마지막 자리만 다를 수 있다)
  const two = flattenStroke([100, 200, 0.5, 400, 200, 1], 2, 48, 0.3, 0.75)
  eq([two.length, two[0], two[1], two[3], two[4]], [6, 100, 200, 400, 200])
  near(two[2], 24, 1e-9)
  near(two[5], halfWidth(48, 0.3, 1), 1e-9)
  // 같은 자리 두 번이면 표본 하나로 합치고 큰 반지름을 남긴다 (길이 0인 선분이 생기지 않게)
  const same = flattenStroke([100, 200, 0.2, 100, 200, 0.9], 2, 48, 0.3, 0.75)
  eq([same.length, same[0], same[1]], [3, 100, 200])
  near(same[2], halfWidth(48, 0.3, 0.9), 1e-9)
})

test('flattenStroke: 받은 배열을 비우고 다시 쓴다', () => {
  const out = [1, 2, 3, 4, 5, 6, 7, 8, 9]
  const result = flattenStroke([10, 10, 0.5, 20, 10, 0.5], 2, 48, 0, 0.75, out)
  ok(result === out, '같은 배열을 돌려준다')
  eq(out, [10, 10, 24, 20, 10, 24])
  const same = strokeSamples([10, 10, 0.5, 500, 10, 0.5], 2, 48, 0, 0.75, out)
  ok(same === out)
  eq(out, [10, 10, 24, 500, 10, 24])
})

test('flattenStroke: 조절점 3개 — P0 → M0 직선, P1을 조절점으로 곡선, M1 → P2 직선', () => {
  const pts = [0, 0, 0.5, 1000, 0, 0.5, 1000, 1000, 0.5]
  const S = flattenStroke(pts, 3, 48, 0, 0.75)
  eq(S.slice(0, 6), [0, 0, 24, 500, 0, 24], '첫 표본은 P0, 둘째는 M0')
  eq(S.slice(-6), [1000, 500, 24, 1000, 1000, 24], '끝에서 둘째는 M1, 마지막은 P2')
  // 곡선의 한가운데 표본은 (M0 + 2 × P1 + M1) / 4 = (875, 125)를 지난다
  const apex = distToPolyline(S, 875, 125)
  ok(apex <= 0.75, `곡선의 꼭대기 (875, 125)에서 ${apex}`)
  // 조절점 P1 자체는 지나가지 않는다 (가장 가까운 곳이 177 gu쯤 떨어져 있다)
  near(distToPolyline(S, 1000, 0), Math.hypot(125, 125), 1)
})

test('flattenStroke: 같은 조절점이 두 번이면 그 점을 정확히 지나는 모서리', () => {
  const pts = [0, 0, 0.5, 1000, 0, 0.5, 1000, 0, 0.5, 1000, 1000, 0.5]
  const S = flattenStroke(pts, 4, 48, 0, 0.75)
  let through = false
  for (let i = 0; i < S.length; i += 3) if (S[i] === 1000 && S[i + 1] === 0) through = true
  ok(through, '모서리 점 (1000, 0)이 표본에 들어 있다')
  // 모서리로 들어가는 길과 나오는 길이 곧다: 모든 표본이 두 변 위에 있다
  for (let i = 0; i < S.length; i += 3) {
    ok(Math.abs(S[i + 1]) < 1e-9 || Math.abs(S[i] - 1000) < 1e-9, `표본 (${S[i]}, ${S[i + 1]})`)
  }
})

test('flattenStroke: 표본은 기준 곡선 위에 있고, 곡선과 꺾은선 사이는 tol을 넘지 않는다 (획 80개, 굵기 4가지)', () => {
  let worstOn = 0
  let worstChord = 0
  let samples = 0
  for (const widthBu of [1.5, 6, 10, 20]) {
    const width = widthBu * GRID
    const tol = flattenTol(width)
    for (const raw of rawStrokes(300 + widthBu, 20)) {
      const sim = simplifyStream(raw.pts, raw.n, simplifyTol(width), width * INK.storeThinning)
      const S = flattenStroke(sim.pts, sim.n, width, THIN, tol)
      const ref = referenceCurve(sim.pts, sim.n, width, THIN, 64)
      // 이웃한 표본이 같은 자리에 오지 않는다
      for (let i = 3; i < S.length; i += 3) ok(S[i] !== S[i - 3] || S[i + 1] !== S[i - 2], '이웃한 표본이 겹친다')
      for (let i = 0; i < S.length; i += 3) {
        // 자리와 반지름을 함께 본다
        const d = distToPolyline(ref, S[i], S[i + 1], S[i + 2])
        if (d > worstOn) worstOn = d
        samples++
      }
      for (let i = 0; i < ref.length; i += 3) {
        const d = distToPolyline(S, ref[i], ref[i + 1]) / tol
        if (d > worstChord) worstChord = d
      }
    }
  }
  ok(worstOn < 0.05, `표본이 곡선에서 ${worstOn} gu 떨어져 있다 (자리와 반지름)`)
  ok(worstChord <= 1.0001, `곡선이 꺾은선에서 tol × ${worstChord} 떨어져 있다`)
  notes.push(
    `펴기: 표본 ${samples}개가 기준 곡선에서 최대 ${worstOn.toFixed(4)} gu (자리와 반지름), 곡선–꺾은선 최대 tol × ${worstChord.toFixed(3)}`,
  )
})

// ── 톡 찍은 점 ─────────────────────────────────────────────────────────────

test('톡 찍은 점: 조절점을 이은 길이가 굵기의 절반보다 짧으면 굵기 이상인 원 하나', () => {
  const width = 48
  // 점 하나
  eq(strokeSamples([500, 600, 0.2], 1, width, THIN, 0.75), [500, 600, 24], '살짝 찍어도 반지름은 굵기의 절반')
  eq(dotRadius([500, 600, 0.2], 1, width, THIN), 24)
  // 세게 찍으면 그만큼 크다
  eq(strokeSamples([500, 600, 1], 1, width, THIN, 0.75), [500, 600, halfWidth(width, THIN, 1)])
  // 조금 움직인 점: 길이 10 + 10 = 20 < 24
  const tap = [500, 600, 0.1, 510, 600, 0.3, 510, 610, 0.2]
  eq(strokeSamples(tap, 3, width, THIN, 0.75), [500, 600, 24], '중심은 첫 조절점, 필압은 0.5 이상으로 본다')
  // 필압이 0.5를 넘는 점이 있으면 그 필압으로
  const hard = [500, 600, 0.1, 510, 600, 0.8, 510, 610, 0.2]
  eq(strokeSamples(hard, 3, width, THIN, 0.75), [500, 600, halfWidth(width, THIN, 0.8)])
  ok(strokeSamples(hard, 3, width, THIN, 0.75)[2] >= width / 2, '반지름은 굵기의 절반 이상')
  // 길이가 정확히 굵기의 절반이면 점이 아니라 선이다
  eq(dotRadius([500, 600, 0.5, 524, 600, 0.5], 2, width, THIN), 0)
  eq(strokeSamples([500, 600, 0.5, 524, 600, 0.5], 2, width, 0, 0.75), [500, 600, 24, 524, 600, 24])
  eq(dotRadius([500, 600, 0.5, 523, 600, 0.5], 2, width, THIN), 24)
  // 되돌아와서 양 끝이 가까워도, 지나온 길이가 길면 선이다
  eq(dotRadius([500, 600, 0.5, 560, 600, 0.5, 500, 600, 0.5], 3, width, THIN), 0)
  // 필압을 쓰지 않는 선(thinning 0)은 늘 굵기의 절반
  eq(dotRadius([500, 600, 1], 1, width, 0), 24)
  eq(dotRadius([], 0, width, THIN), 0)
  // 굵은 펜일수록 "점"으로 보는 길이도 길다 (20 bu 펜에서 200 gu 움직인 것은 점)
  eq(strokeSamples([0, 0, 0.5, 200, 0, 0.5], 2, 640, 0, 6.4), [0, 0, 320])
})

test('톡 찍은 점의 윤곽은 원 하나', () => {
  const rec = recorder()
  const result = addOutline(rec, strokeSamples([500, 600, 0.2], 1, 48, THIN, 0.75), 0.75)
  ok(result === rec, 'addOutline은 받은 path를 돌려준다')
  eq(rec.cmds, ['M', 524, 600, 'A', 500, 600, 24, 0, -Math.PI * 2, 1, 'Z'])
  // 표본이 없으면 아무것도 그리지 않는다
  const empty = recorder()
  addOutline(empty, [], 0.75)
  eq(empty.cmds, [])
})

// ── 윤곽: 감긴 수 탐침 ─────────────────────────────────────────────────────

test('탐침 도구 자체가 맞는가: 줄 단위로 센 감긴 수 = 직접 센 감긴 수, 원 하나의 안과 밖', () => {
  const rec = recorder(0.01)
  addOutline(rec, [1000, 1000, 100], 0.75)
  const row = rowCrossings(rec.subs, 1010.5)
  ok(windingAt(row, 1000) !== 0, '원 안')
  eq(windingAt(row, 1200), 0, '원 밖 (오른쪽)')
  eq(windingAt(row, 800), 0, '원 밖 (왼쪽)')
  for (const [x, y] of [[1000, 1000], [1099, 1000.5], [1101, 1000.5], [930, 1070.3], [929, 1073.1]]) {
    eq(windingAt(rowCrossings(rec.subs, y), x), windingSlow(rec.subs, x, y))
    eq(windingSlow(rec.subs, x, y) !== 0, Math.hypot(x - 1000, y - 1000) < 100)
  }
})

test('윤곽에 구멍도 가시도 없다: 손글씨 비슷한 획 × 굵기 1.5 / 6 / 10 / 20 bu (줄인 점과 받은 점 그대로)', () => {
  const rand = rng(77)
  const total = newStats(97)
  let strokes = 0
  let dots = 0
  for (const kind of ['simplified', 'raw']) {
    for (const widthBu of [1.5, 6, 10, 20]) {
      const width = widthBu * GRID
      const stats = newStats(97)
      const raws = rawStrokes(1000 + widthBu, kind === 'raw' ? 10 : 60)
      for (const raw of raws) {
        let pts = raw.pts
        let n = raw.n
        if (kind === 'simplified') {
          const sim = simplifyStream(raw.pts, raw.n, simplifyTol(width), width * INK.storeThinning)
          pts = sim.pts
          n = sim.n
        }
        const S = strokeSamples(pts, n, width, THIN, flattenTol(width), [])
        if (S.length === 3) dots++
        buildAndProbe(S, width, rand, stats)
        strokes++
      }
      const label = `${kind} 굵기 ${widthBu} bu (선 ${raws.length}개, 탐침 ${stats.probes}곳)`
      eq(stats.holes, 0, `${label}: 구멍`)
      eq(stats.spikes, 0, `${label}: 가시`)
      eq(stats.tightHoles, 0, `${label}: 여유를 절반으로 줄였을 때의 구멍`)
      eq(stats.tightSpikes, 0, `${label}: 여유를 절반으로 줄였을 때의 가시`)
      ok(stats.inside > stats.probes * 0.1, `${label}: 안쪽 탐침이 너무 적다 (${stats.inside})`)
      for (const key of ['probes', 'inside', 'slowChecks', 'slowMismatch']) total[key] += stats[key]
      total.minW = Math.min(total.minW, stats.minW)
      total.maxW = Math.max(total.maxW, stats.maxW)
    }
  }
  // 모든 조각이 같은 방향으로 돈다: 감긴 수의 부호가 섞이지 않는다 (섞이면 겹친 곳이 지워진다)
  ok(!(total.minW < 0 && total.maxW > 0), `감긴 수의 부호가 섞였다: ${total.minW} ~ ${total.maxW}`)
  ok(total.minW !== 0 || total.maxW !== 0, '감긴 수가 모두 0이다')
  eq(total.slowMismatch, 0, '줄 단위로 센 감긴 수가 직접 센 값과 다르다')
  ok(total.probes > 300000, `탐침이 너무 적다 (${total.probes})`)
  ok(dots >= 8, `톡 찍은 점이 섞여 있어야 한다 (${dots})`)
  notes.push(
    `감긴 수 탐침: 선 ${strokes}개(그중 점 ${dots}개), 탐침 ${total.probes}곳(안쪽 ${total.inside}), 구멍 0, 가시 0, ` +
      `감긴 수 ${total.minW} ~ ${total.maxW}, 직접 센 값과 비교 ${total.slowChecks}건 일치. 여유 = 1 gu + 굵기의 2% (그 절반에서도 0)`,
  )
})

test('탐침이 틀린 윤곽을 잡아내는가: 흔한 방식(꼭짓점마다 양쪽에 점 하나)은 구멍이 난다', () => {
  // 조사 때의 반례. 급하게 꺾인 안쪽에서 윤곽이 접혀 반대 방향으로 도는 세모가 생기고, 둥근 이음도 빠진다.
  function classic(path, S) {
    const last = S.length / 3 - 1
    const N = []
    for (let j = 0; j < last; j++) {
      const dx = S[j * 3 + 3] - S[j * 3]
      const dy = S[j * 3 + 4] - S[j * 3 + 1]
      const len = Math.hypot(dx, dy)
      N.push(-dy / len, dx / len)
    }
    const side = (v) => {
      if (v === 0) return [N[0], N[1]]
      if (v === last) return [N[last * 2 - 2], N[last * 2 - 1]]
      const x = N[v * 2 - 2] + N[v * 2]
      const y = N[v * 2 - 1] + N[v * 2 + 1]
      const len = Math.hypot(x, y) || 1
      return [x / len, y / len]
    }
    for (let v = 0; v <= last; v++) {
      const [nx, ny] = side(v)
      const x = S[v * 3] + S[v * 3 + 2] * nx
      const y = S[v * 3 + 1] + S[v * 3 + 2] * ny
      if (v === 0) path.moveTo(x, y)
      else path.lineTo(x, y)
    }
    let a = Math.atan2(-N[last * 2 - 2], N[last * 2 - 1])
    path.arc(S[last * 3], S[last * 3 + 1], S[last * 3 + 2], a + Math.PI / 2, a - Math.PI / 2, true)
    for (let v = last; v >= 0; v--) {
      const [nx, ny] = side(v)
      path.lineTo(S[v * 3] - S[v * 3 + 2] * nx, S[v * 3 + 1] - S[v * 3 + 2] * ny)
    }
    a = Math.atan2(-N[0], N[1])
    path.arc(S[0], S[1], S[2], a - Math.PI / 2, a + Math.PI / 2, true)
    path.closePath()
  }
  const width = 6 * GRID
  const rand = rng(5)
  const bad = newStats()
  const good = newStats()
  let badStrokes = 0
  let count = 0
  for (const raw of rawStrokes(2000, 30)) {
    const sim = simplifyStream(raw.pts, raw.n, simplifyTol(width), width * INK.storeThinning)
    const S = strokeSamples(sim.pts, sim.n, width, THIN, flattenTol(width), [])
    if (S.length < 6) continue
    count++
    const before = bad.holes
    buildAndProbe(S, width, rand, bad, (path, samples) => classic(path, samples))
    if (bad.holes > before) badStrokes++
    buildAndProbe(S, width, rand, good)
  }
  ok(bad.holes > 50, `흔한 방식의 구멍이 잡히지 않았다 (${bad.holes})`)
  ok(badStrokes > count / 4, `흔한 방식이 틀린 선이 너무 적다 (${badStrokes} / ${count})`)
  eq(good.holes, 0)
  eq(good.spikes, 0)
  notes.push(
    `반례: 흔한 방식의 윤곽은 같은 탐침으로 선 ${count}개 중 ${badStrokes}개에서 구멍 ${bad.holes}곳, addOutline은 0곳 (탐침 ${good.probes}곳)`,
  )
})

test('윤곽 규칙을 하나씩: 급한 모서리, 되돌아오기, 스스로 겹치기, 멈춰서 굵어지기, 아주 짧은 선분', () => {
  const rand = rng(9)
  const cases = {
    // 60도, 90도, 150도 꺾임 (꺾인 안쪽이 접히지 않는가, 바깥이 둥근가)
    '60도 모서리': [0, 0, 100, 2000, 0, 100, 3000, 1732, 100],
    '90도 모서리': [0, 0, 100, 2000, 0, 100, 2000, 2000, 100],
    '150도 모서리': [0, 0, 100, 2000, 0, 100, 268, 1000, 100],
    // 왔던 길로 그대로 되돌아감 (180도)
    '되돌아오기': [0, 0, 100, 2000, 0, 100, 500, 0, 100],
    // 8자처럼 스스로 가로지름
    '가로지르기': [0, 0, 80, 2000, 1500, 80, 2000, 0, 80, 0, 1500, 80],
    // 반지름보다 훨씬 짧은 선분들이 급하게 꺾이며 이어짐 (네모를 그리지 않는 규칙)
    '짧은 선분': [0, 0, 300, 40, 10, 300, 50, 60, 300, 10, 80, 300, 60, 120, 300, 1500, 200, 300],
    // 펜이 거의 멈춘 채 반지름만 커짐 (반원 끝만으로는 모자라 원을 통째로 더하는 규칙)
    '멈춰서 굵어지기': [0, 0, 40, 600, 0, 40, 604, 0, 120, 608, 0, 260, 612, 0, 400],
    '굵다가 갑자기 가늘어지기': [0, 0, 400, 5, 0, 60, 800, 0, 60],
    // 점 둘이 반지름보다 훨씬 가까움
    '아주 짧은 선': [0, 0, 300, 3, 0, 280],
    // 완만하게 굽은 긴 선 (모서리 점을 쓰는 규칙)
    '완만한 굽이': Array.from({ length: 40 }, (_, i) => [i * 150, Math.sin(i / 6) * 600, 90 + 30 * Math.sin(i / 3)]).flat(),
  }
  for (const [name, flat] of Object.entries(cases)) {
    // 여기서는 표본 [x, y, r]을 직접 준다. 굵기는 가장 큰 반지름의 두 배로 본다
    const S = flat.map((v, i) => (i % 3 === 2 ? v : v + 10000))
    let rmax = 0
    for (let i = 2; i < S.length; i += 3) rmax = Math.max(rmax, S[i])
    const stats = newStats()
    const rec = buildAndProbe(S, 2 * rmax, rand, stats)
    eq(stats.holes, 0, `${name}: 구멍`)
    eq(stats.spikes, 0, `${name}: 가시`)
    ok(!(stats.minW < 0 && stats.maxW > 0), `${name}: 감긴 수의 부호가 섞였다`)
    ok(stats.probes > 100, `${name}: 탐침 ${stats.probes}곳`)
    // 조각마다 닫혀 있다: 'M'의 수 = 'Z'의 수
    eq(rec.cmds.filter((c) => c === 'M').length, rec.cmds.filter((c) => c === 'Z').length, `${name}: 닫히지 않은 조각`)
    // 좌표에 숫자가 아닌 값이 없다
    ok(rec.cmds.every((c) => typeof c === 'string' || Number.isFinite(c)), `${name}: 숫자가 아닌 좌표`)
  }
})

test('멈춰서 굵어진 점은 원이 통째로 들어간다 (반원 끝만으로는 뒤쪽이 비어 버린다)', () => {
  const S = [10000, 10000, 40, 10600, 10000, 40, 10604, 10000, 400]
  const rec = recorder(0.05)
  addOutline(rec, S, 0.75)
  // 굵은 끝 점(10604, 10000, 반지름 400)의 "뒤쪽"(선이 온 쪽)으로 390 떨어진 곳도 칠해져야 한다
  for (const [dx, dy] of [[-390, 0], [-270, 270], [-270, -270], [390, 0], [0, 390]]) {
    ok(windingSlow(rec.subs, 10604 + dx, 10000.5 + dy) !== 0, `(${dx}, ${dy}) 쪽이 비었다`)
  }
  eq(windingSlow(rec.subs, 10604 - 410, 10000.5 + 100), 0, '원 밖은 비어 있다')
})

test('긴 선(표본 256개 초과)과 짧은 선을 번갈아 만들어도 결과가 같다 (임시 배열을 다시 쓰는 것 확인)', () => {
  const rand = rng(3)
  const long = []
  for (let i = 0; i < 320; i++) long.push(8000 + i * 30, 9000 + Math.sin(i / 5) * 400, 0.3 + 0.4 * rand())
  const short = [5000, 5000, 0.5, 5600, 5200, 0.7, 5900, 5900, 0.4]
  const build = (pts) => {
    const rec = recorder(1e9) // 호를 촘촘히 펼 필요가 없다 (명령만 비교한다)
    addOutline(rec, strokeSamples(pts, pts.length / 3, 192, THIN, flattenTol(192), []), flattenTol(192))
    return rec.cmds
  }
  const shortBefore = build(short)
  const longFirst = build(long)
  const samples = strokeSamples(long, 320, 192, THIN, flattenTol(192), [])
  ok(samples.length / 3 > 256, `표본이 256개를 넘어야 하는 시험이다 (${samples.length / 3}개)`)
  eq(build(short), shortBefore, '긴 선을 만든 뒤에도 짧은 선의 윤곽이 같다')
  eq(build(long), longFirst, '같은 선은 언제나 같은 명령이 나온다')
  const stats = newStats()
  buildAndProbe(samples, 192, rand, stats)
  eq(stats.holes + stats.spikes, 0)
  ok(stats.probes > 1000, `탐침 ${stats.probes}곳`)
})

// ── 점선·파선 ──────────────────────────────────────────────────────────────

test('점선: 곧은 선에서 조각의 개수와 자리 (무늬 [2w, 2w])', () => {
  const w = 64
  const pattern = DASH_PATTERNS[1].map((k) => k * w) // [128, 128]
  eq(pattern, [128, 128])
  const table = [
    [1000, [[0, 128], [256, 384], [512, 640], [768, 896]]],
    [850, [[0, 128], [256, 384], [512, 640], [768, 850]]], // 마지막 조각이 선의 끝에서 잘린다
    [768, [[0, 128], [256, 384], [512, 640]]], // 빈 칸이 정확히 선의 끝에서 끝난다: 새 조각은 없다
    [640, [[0, 128], [256, 384], [512, 640]]], // 칠하는 칸이 정확히 선의 끝에서 끝난다
    [100, [[0, 100]]],
  ]
  for (const [length, expected] of table) {
    eq(expectedDashes(pattern, length), expected, '기준 계산')
    const S = strokeSamples([2000, 5000, 0.5, 2000 + length, 5000, 0.5], 2, w, 0, 0.75)
    const rec = recorder()
    const result = addDashedOutline(rec, S, 0.75, pattern)
    ok(result === rec, '받은 path를 돌려준다')
    const { caps, discs, paths } = arcsOf(rec.cmds)
    eq(paths, expected.length, `길이 ${length}: 조각 수`)
    eq(discs.length, 0)
    // 사슬 하나에 호 둘: [끝의 반원, 시작의 반원]
    const got = []
    for (let i = 0; i < caps.length; i += 2) got.push([caps[i + 1].x - 2000, caps[i].x - 2000])
    eq(got, expected, `길이 ${length}: 조각의 자리`)
    for (const cap of caps) {
      eq(cap.y, 5000)
      eq(cap.r, w / 2, '조각 끝은 반지름만큼 둥글다')
    }
  }
})

test('파선: 무늬 [4w, 2w, 1w, 2w]가 되풀이된다', () => {
  const w = 64
  const pattern = DASH_PATTERNS[2].map((k) => k * w) // [256, 128, 64, 128]
  eq(pattern, [256, 128, 64, 128])
  const S = strokeSamples([2000, 5000, 0.5, 4000, 5000, 0.5], 2, w, 0, 0.75)
  const rec = recorder()
  addDashedOutline(rec, S, 0.75, pattern)
  const { caps, paths } = arcsOf(rec.cmds)
  const expected = [[0, 256], [384, 448], [576, 832], [960, 1024], [1152, 1408], [1536, 1600], [1728, 1984]]
  eq(paths, expected.length)
  const got = []
  for (let i = 0; i < caps.length; i += 2) got.push([caps[i + 1].x - 2000, caps[i].x - 2000])
  eq(got, expected)
  // 세로로 그은 선도 같다 (방향과 상관없이 길이를 따라 자른다)
  const vertical = recorder()
  addDashedOutline(vertical, strokeSamples([2000, 5000, 0.5, 2000, 7000, 0.5], 2, w, 0, 0.75), 0.75, pattern)
  const v = arcsOf(vertical.cmds).caps
  const gotV = []
  for (let i = 0; i < v.length; i += 2) gotV.push([v[i + 1].y - 5000, v[i].y - 5000])
  eq(gotV, expected)
})

test('점선·파선: 굽은 선에서도 조각이 중심선의 길이대로 놓이고 서로 겹치지 않는다', () => {
  // 부드럽게 굽은 선 (조절점 24개). 굵기가 가늘어서 조각 하나가 사슬 하나로 나온다
  const pts = []
  for (let i = 0; i < 24; i++) pts.push(6000 + i * 400, 9000 + Math.round(Math.sin(i / 2.5) * 900), 0.5)
  let pieces = 0
  for (const [w, dash] of [[48, 1], [48, 2], [96, 1], [96, 2]]) {
    const tol = flattenTol(w)
    const pattern = DASH_PATTERNS[dash].map((k) => k * w)
    const S = strokeSamples(pts, 24, w, 0, tol)
    const total = polylineLength(S)
    const expected = expectedDashes(pattern, total)
    const rec = recorder()
    addDashedOutline(rec, S, tol, pattern)
    // 조각의 양 끝에는 그 자리를 중심으로 한 둥근 끝(반원, 또는 아주 짧은 선분을 뺀 자리의 원)이 있다.
    // 모든 호의 중심이 중심선 위의 어느 길이에 놓였는지 본다.
    const { caps, discs } = arcsOf(rec.cmds)
    const centres = [...caps, ...discs].map((arc) => {
      near(arc.r, w / 2, 1e-9, '조각 끝은 반지름만큼 둥글다')
      const at = arcPosition(S, arc.x, arc.y)
      ok(at.dist < 1e-6, `호의 중심이 중심선에서 ${at.dist} 떨어져 있다`)
      return at.pos
    })
    const label = `굵기 ${w}, 선 모양 ${dash}`
    for (let k = 0; k < expected.length; k++) {
      const [from, to] = expected[k]
      ok(centres.some((pos) => Math.abs(pos - from) < 1e-6), `${label}: 조각 ${k}의 시작(${from})에 둥근 끝이 없다`)
      ok(centres.some((pos) => Math.abs(pos - to) < 1e-6), `${label}: 조각 ${k}의 끝(${to})에 둥근 끝이 없다`)
      if (k > 0) ok(from > expected[k - 1][1], '기준 계산: 조각이 겹치지 않는다')
    }
    // 빈 칸 안에 중심을 둔 호는 없다 (조각들이 서로 겹치지 않고, 무늬 밖에는 잉크가 없다)
    for (const pos of centres) {
      ok(expected.some(([from, to]) => pos >= from - 1e-6 && pos <= to + 1e-6), `${label}: 빈 칸(길이 ${pos})에 잉크가 있다`)
    }
    pieces += expected.length
    // 감긴 수로도 확인: 칠하는 칸의 한가운데는 칠해지고, 빈 칸의 한가운데는 비어 있다
    for (let k = 0; k + 1 < expected.length; k++) {
      const [mx, my] = pointAt(S, (expected[k][0] + expected[k][1]) / 2)
      ok(windingSlow(rec.subs, mx, my + 0.37) !== 0, `조각 ${k}의 가운데가 비었다`)
      const [gx, gy] = pointAt(S, (expected[k][1] + expected[k + 1][0]) / 2)
      eq(windingSlow(rec.subs, gx, gy + 0.37), 0, `조각 ${k} 뒤의 빈 칸이 칠해졌다`)
    }
  }
  ok(pieces > 100, `조각이 충분히 많아야 한다 (${pieces})`)
  notes.push(`점선·파선: 굽은 선 4가지에서 조각 ${pieces}개의 시작·끝이 중심선 길이 기준 자리와 1e-6 gu 안에서 일치`)
})

test('점선: 조각마다 필압에 따른 굵기가 그대로 남는다', () => {
  const w = 64
  // 필압이 0에서 1로 오르는 곧은 선: 반지름이 22.4에서 41.6으로 곧게 커진다
  const S = strokeSamples([2000, 5000, 0, 3000, 5000, 1], 2, w, 0.3, 0.75)
  const rec = recorder()
  addDashedOutline(rec, S, 0.75, [128, 128])
  const { caps } = arcsOf(rec.cmds)
  ok(caps.length >= 8)
  for (const cap of caps) {
    near(cap.r, 22.4 + (19.2 * (cap.x - 2000)) / 1000, 1e-9, `x = ${cap.x}에서의 반지름`)
  }
})

test('점선: 무늬가 선보다 길면 조각 하나 = 실선과 같은 윤곽', () => {
  for (const raw of rawStrokes(40, 20)) {
    const width = 96
    const tol = flattenTol(width)
    const sim = simplifyStream(raw.pts, raw.n, simplifyTol(width), width * INK.storeThinning)
    const S = strokeSamples(sim.pts, sim.n, width, THIN, tol)
    const solid = recorder()
    addOutline(solid, S, tol)
    const dashed = recorder()
    addDashedOutline(dashed, S, tol, [1e7, 64])
    eq(dashed.cmds, solid.cmds, `${raw.kind}: 무늬가 선보다 길 때`)
  }
})

test('점선: 톡 찍은 점은 선 모양과 상관없이 원 하나', () => {
  const S = strokeSamples([500, 600, 0.2, 503, 601, 0.4], 2, 48, THIN, 0.75)
  eq(S.length, 3)
  const rec = recorder()
  addDashedOutline(rec, S, 0.75, [96, 96])
  eq(rec.cmds, ['M', 524, 600, 'A', 500, 600, 24, 0, -Math.PI * 2, 1, 'Z'])
  const none = recorder()
  addDashedOutline(none, [], 0.75, [96, 96])
  eq(none.cmds, [])
})

test('점선·파선의 윤곽에도 구멍과 가시가 없다 (조각마다 따로 검사)', () => {
  // addDashedOutline이 조각마다 addOutline을 부르는 것을 이용해, 조각의 표본을 다시 만들어 진짜 도형과 비교한다
  const rand = rng(31)
  const stats = newStats()
  let pieces = 0
  for (const widthBu of [1.5, 6, 10]) {
    const width = widthBu * GRID
    const tol = flattenTol(width)
    for (const raw of rawStrokes(700 + widthBu, 12)) {
      const sim = simplifyStream(raw.pts, raw.n, simplifyTol(width), width * INK.storeThinning)
      const S = strokeSamples(sim.pts, sim.n, width, THIN, tol)
      if (S.length < 6) continue
      const pattern = DASH_PATTERNS[1 + (pieces % 2)].map((k) => k * width)
      // 조각의 표본을 기준 계산으로 만든다: 자른 자리의 점 + 그 사이의 표본들
      const total = polylineLength(S)
      const cum = [0]
      for (let i = 0; i + 5 < S.length; i += 3) cum.push(cum[cum.length - 1] + Math.hypot(S[i + 3] - S[i], S[i + 4] - S[i + 1]))
      const whole = recorder((1 + 0.02 * width) / 32)
      addDashedOutline(whole, S, tol, pattern)
      for (const [from, to] of expectedDashes(pattern, total)) {
        const piece = [...pointAt(S, from)]
        for (let v = 1; v < cum.length - 1; v++) {
          if (cum[v] > from + 1e-7 && cum[v] < to - 1e-7) piece.push(S[v * 3], S[v * 3 + 1], S[v * 3 + 2])
        }
        if (to - from > 1e-7) piece.push(...pointAt(S, to))
        pieces++
        // 이 조각의 진짜 도형 안은 전체 윤곽에서도 칠해져 있어야 한다
        const only = newStats()
        probeOutline(piece, whole.subs, 1 + 0.02 * width, rand, only)
        stats.probes += only.probes
        stats.holes += only.holes
        ok(!(only.minW < 0 && only.maxW > 0), '감긴 수의 부호가 섞였다')
      }
    }
  }
  eq(stats.holes, 0, '조각 안에 구멍')
  ok(pieces > 100 && stats.probes > 20000, `조각 ${pieces}개, 탐침 ${stats.probes}곳`)
  notes.push(`점선·파선 윤곽: 조각 ${pieces}개, 탐침 ${stats.probes}곳, 구멍 0`)
})

test('점선: 잘못된 무늬는 오류 (0이나 음수 길이는 한 자리에서 끝없이 자르게 된다)', () => {
  const S = [0, 0, 24, 1000, 0, 24]
  const run = (pattern) => () => addDashedOutline(recorder(), S, 0.75, pattern)
  for (const bad of [[], [5], [5, 0], [0, 5], [5, -1], [NaN, 5], [5, Infinity], [1, 2, 3], [5, 5, 5, 0], ['5', 5]]) {
    throws(run(bad), RangeError, `무늬 ${JSON.stringify(bad)}`)
  }
  for (const bad of [null, undefined, 5, 'ab']) throws(run(bad), TypeError, `무늬 ${String(bad)}`)
  // 톡 찍은 점이어도 무늬는 검사한다
  throws(() => addDashedOutline(recorder(), [0, 0, 24], 0.75, [5, 0]), RangeError)
  // 오류가 나면 path에 아무것도 쓰지 않는다
  const rec = recorder()
  throws(() => addDashedOutline(rec, S, 0.75, [5, 0]), RangeError)
  eq(rec.cmds, [])
  // 앱이 쓰는 무늬는 모두 통과한다
  for (const widthBu of [1, 1.5, 4, 6, 8, 10, 12, 14, 16, 18, 20]) {
    for (const dash of [1, 2]) {
      const ok2 = recorder()
      addDashedOutline(ok2, S, 0.75, DASH_PATTERNS[dash].map((k) => k * widthBu * GRID))
      ok(ok2.cmds.length > 0)
    }
  }
})

// ── 사각형 ─────────────────────────────────────────────────────────────────

test('strokeBounds: 조절점들의 사각형을 가장 큰 반지름만큼 키운 것', () => {
  eq(strokeBounds([100, 200, 0.5], 1, 48, 0), [76, 176, 124, 224])
  // 필압 0.5 아래는 0.5로 본다 (톡 찍은 점은 굵기 그대로 그리므로)
  eq(strokeBounds([100, 200, 0.1], 1, 48, 0.3), [76, 176, 124, 224])
  const r = halfWidth(48, 0.3, 1)
  eq(strokeBounds([100, 200, 0.2, 500, 150, 1, 300, 400, 0.4], 3, 48, 0.3), [100 - r, 150 - r, 500 + r, 400 + r])
  // 필압을 쓰지 않는 선
  eq(strokeBounds([100, 200, 1, 500, 150, 1], 2, 640, 0), [-220, -170, 820, 520])
  eq(strokeBounds([], 0, 48, 0), [Infinity, Infinity, -Infinity, -Infinity])
})

test('strokeBounds: 윤곽이 사각형 안에 있다 (획 240개). 완만한 모서리의 뾰족한 끝만 tol 안에서 나올 수 있다', () => {
  let vertices = 0
  let outside = 0
  let worst = -Infinity
  for (const widthBu of [1.5, 6, 10, 20]) {
    const width = widthBu * GRID
    const tol = flattenTol(width)
    for (const raw of rawStrokes(4000 + widthBu, 60)) {
      const sim = simplifyStream(raw.pts, raw.n, simplifyTol(width), width * INK.storeThinning)
      const b = strokeBounds(sim.pts, sim.n, width, THIN)
      const rec = recorder(1e9)
      addOutline(rec, strokeSamples(sim.pts, sim.n, width, THIN, tol), tol)
      const cmds = rec.cmds
      // 꼭짓점은 그 점이, 호는 원 전체(중심 ± 반지름)가 사각형 안에 있어야 한다
      for (let i = 0; i < cmds.length; ) {
        const isArc = cmds[i] === 'A'
        if (cmds[i] === 'Z') {
          i += 1
          continue
        }
        const x = cmds[i + 1]
        const y = cmds[i + 2]
        const r = isArc ? cmds[i + 3] : 0
        const over = Math.max(b[0] - (x - r), x + r - b[2], b[1] - (y - r), y + r - b[3])
        vertices++
        if (over > 1e-9) outside++
        if (over / tol > worst) worst = over / tol
        i += isArc ? 7 : 3
      }
    }
  }
  ok(worst <= 1, `윤곽이 사각형 밖으로 tol × ${worst} 나갔다`)
  // 나올 수 있는 경우: 이웃한 두 조절점이 사각형의 맨 끝 변에 나란히 있을 때(여기서는 y가 같은 P1, P2).
  // 곡선은 그 가운데 점에서 변에 닿고, 거기서 꺾은선이 살짝 꺾이므로 모서리 점(뾰족한 끝)이
  // 둥근 이음보다 r × (1 / cos(각 / 2) − 1) 만큼 더 나간다. 그 길이는 tol 이하다.
  const width = 640
  const tol = flattenTol(width)
  const flatTop = [10000, 10200, 0.5, 12000, 10000, 0.5, 14000, 10000, 0.5, 16000, 10200, 0.5]
  const b = strokeBounds(flatTop, 4, width, 0)
  const rec = recorder(1e9)
  addOutline(rec, strokeSamples(flatTop, 4, width, 0, tol), tol)
  let top = Infinity
  for (let i = 0; i < rec.cmds.length; i++) {
    // 이 선의 호는 모두 사각형 안이므로 꼭짓점만 본다
    if (rec.cmds[i] === 'M' || rec.cmds[i] === 'L') top = Math.min(top, rec.cmds[i + 2])
  }
  const over = b[1] - top
  ok(over > 0 && over <= tol, `뾰족한 끝이 사각형 위로 ${over} gu (tol ${tol})`)
  notes.push(
    `사각형: 손글씨 획의 윤곽 꼭짓점 ${vertices}개 중 bounds 밖 ${outside}개. 만든 반례(20 bu 펜, 맨 위 변에 조절점 둘)는 ${over.toFixed(3)} gu 밖 (tol ${tol})`,
  )
})

// ── 속도 ───────────────────────────────────────────────────────────────────

test('속도: 줄인 선 300개의 윤곽을 만드는 데 200ms보다 훨씬 덜 걸린다', () => {
  const width = 48
  const tol = flattenTol(width)
  const sims = rawStrokes(8, 300).map((raw) => simplifyStream(raw.pts, raw.n, simplifyTol(width), width * INK.storeThinning))
  const counter = { n: 0, moveTo() { this.n++ }, lineTo() { this.n++ }, arc() { this.n++ }, closePath() { this.n++ } }
  const scratch = []
  let best = Infinity
  for (let rep = 0; rep < 5; rep++) {
    counter.n = 0
    const t0 = performance.now()
    for (const sim of sims) addOutline(counter, strokeSamples(sim.pts, sim.n, width, THIN, tol, scratch), tol)
    best = Math.min(best, performance.now() - t0)
  }
  const points = sims.reduce((sum, sim) => sum + sim.n, 0)
  ok(best < 200, `선 300개에 ${best.toFixed(1)}ms`)
  notes.push(`속도: 줄인 선 300개(조절점 ${points}개) 윤곽 ${best.toFixed(2)}ms, 경로 명령 ${counter.n}개`)
})
