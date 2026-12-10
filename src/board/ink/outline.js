// 선 하나(조절점들) → 색을 채울 윤곽 도형. 뜻과 정한 이유는 docs/board-design.md 4.1 "버전 1이 뜻하는 것"에 있다.
//
// 그리는 규칙 (저장 형식 버전 1의 일부. 바꾸면 이미 저장된 필기의 모양이 달라진다)
//   조절점  P0 … P(n−1). 점마다 [x, y, p] (p = 필압 0..1)
//   반지름  r(p) = 0.5 × 굵기 × (1 − thinning + 2 × thinning × p)
//   중심선  P0 → M0 직선, i = 1 … n−2 마다 Pi를 조절점으로 M(i−1) → Mi 2차 곡선, M(n−2) → P(n−1) 직선
//           (Mi = Pi와 P(i+1)의 가운데. n = 1은 점, n = 2는 직선)
//   반지름도 같은 비율로 섞는다
//   잉크    = 중심선을 따라 반지름 r인 원을 굴린 자리 (끝과 꺾인 곳이 둥글다)
//   같은 조절점이 두 번 이어지면 그 자리는 꺾인 모서리다 (곡선이 그 점으로 곧장 들어갔다가 곧장 나온다)
//
// 단위: 좌표·굵기·허용 오차가 모두 같은 단위이기만 하면 된다(앱에서는 gu). 이 파일은 단위를 모른다.
// DOM을 쓰지 않는다. 경로는 moveTo / lineTo / arc / closePath 를 가진 객체(Path2D, 2D 컨텍스트, 시험용 가짜)에 적는다.
//
// 조사에서 시험한 코드(stroke-render 보고서 부록 A)를 옮긴 것이다. 윤곽을 만드는 규칙 하나하나가
// 실제로 잰 결함을 막고 있으므로 "간단하게" 고치지 말 것 (addOutline의 설명 참고).

const TAU = Math.PI * 2
const HALF_PI = Math.PI / 2

/**
 * 필압에 따른 반지름(굵기의 절반).
 * @param {number} width 굵기
 * @param {number} thinning 필압을 굵기에 반영하는 정도. 0이면 굵기 일정, 0.3이면 0.7배 ~ 1.3배
 * @param {number} p 필압 0..1 (0.5일 때 굵기 그대로)
 * @returns {number}
 */
export function halfWidth(width, thinning, p) {
  return 0.5 * width * (1 - thinning + 2 * thinning * p)
}

// ── 1. 중심선 → 표본 [x, y, r, ...] ────────────────────────────────────────

// 표본 하나를 더한다. 앞 표본과 같은 자리면 더하지 않고 큰 반지름만 남긴다
// (길이가 0인 선분이 생기면 윤곽을 만들 때 0으로 나누게 된다).
function pushSample(out, x, y, r, eps2) {
  const m = out.length
  const dx = x - out[m - 3]
  const dy = y - out[m - 2]
  if (dx * dx + dy * dy <= eps2) {
    if (r > out[m - 1]) out[m - 1] = r
    return
  }
  out.push(x, y, r)
}

/**
 * 중심선(위의 곡선 규칙)을 꺾은선으로 편다. 톡 찍은 점 규칙은 보지 않는다(strokeSamples가 본다).
 * @param {ArrayLike<number>} pts 조절점 [x, y, p, ...]
 * @param {number} n 조절점 개수
 * @param {number} width 굵기
 * @param {number} thinning 0..1
 * @param {number} tol 펼 때의 허용 오차 (곡선과 꺾은선 사이의 가장 먼 거리)
 * @param {number[]} [out] 다시 쓰는 결과 배열 (먼저 비운다)
 * @returns {number[]} 표본 [x, y, r, ...]. 이웃한 표본은 같은 자리에 오지 않는다
 */
export function flattenStroke(pts, n, width, thinning, tol, out = []) {
  out.length = 0
  if (n <= 0) return out
  // r = k0 + k1 × p
  const k0 = 0.5 * width * (1 - thinning)
  const k1 = width * thinning
  // 허용 오차의 1/1000보다 가까운 표본은 같은 점으로 본다
  const eps2 = tol > 0 ? tol * tol * 1e-6 : 0
  const px = pts[0]
  const py = pts[1]
  const pr = k0 + k1 * pts[2]
  out.push(px, py, pr)
  if (n === 1) return out
  if (n === 2) {
    pushSample(out, pts[3], pts[4], k0 + k1 * pts[5], eps2)
    return out
  }
  // (cx, cy, cr): 지금 곡선의 조절점. (ax, ay, ar): 그 곡선이 시작하는 가운데 점
  let cx = pts[3]
  let cy = pts[4]
  let cr = k0 + k1 * pts[5]
  let ax = (px + cx) / 2
  let ay = (py + cy) / 2
  let ar = (pr + cr) / 2
  pushSample(out, ax, ay, ar, eps2)
  for (let i = 1; i < n - 1; i++) {
    const j = (i + 1) * 3
    const nx = pts[j]
    const ny = pts[j + 1]
    const nr = k0 + k1 * pts[j + 2]
    const bx = (cx + nx) / 2
    const by = (cy + ny) / 2
    const br = (cr + nr) / 2
    // 곡선 A, C, B를 k등분하면 곡선과 현 사이가 |A − 2C + B| / (4k²) 만큼 벌어진다
    const ddx = ax - 2 * cx + bx
    const ddy = ay - 2 * cy + by
    const dev = Math.sqrt(ddx * ddx + ddy * ddy)
    let k = dev > 4 * tol ? Math.sqrt(dev / (4 * tol)) : 1
    // 윤곽은 중심선에서 r만큼 더 바깥에 있으므로, 현 하나가 도는 각도도 제한한다
    const ux = cx - ax
    const uy = cy - ay
    const vx = bx - cx
    const vy = by - cy
    const lu = Math.sqrt(ux * ux + uy * uy)
    const lv = Math.sqrt(vx * vx + vy * vy)
    if (lu > 0 && lv > 0) {
      let c = (ux * vx + uy * vy) / (lu * lv)
      c = c > 1 ? 1 : c < -1 ? -1 : c
      const rmax = ar > br ? (ar > cr ? ar : cr) : br > cr ? br : cr
      const ka = Math.acos(c) / Math.min(0.5, Math.sqrt((8 * tol) / (rmax > tol ? rmax : tol)))
      if (ka > k) k = ka
    }
    k = k > 24 ? 24 : Math.ceil(k)
    for (let s = 1; s <= k; s++) {
      const t = s / k
      const mt = 1 - t
      const w0 = mt * mt
      const w1 = 2 * mt * t
      const w2 = t * t
      pushSample(out, w0 * ax + w1 * cx + w2 * bx, w0 * ay + w1 * cy + w2 * by, w0 * ar + w1 * cr + w2 * br, eps2)
    }
    ax = bx
    ay = by
    ar = br
    cx = nx
    cy = ny
    cr = nr
  }
  pushSample(out, cx, cy, cr, eps2)
  return out
}

/**
 * 톡 찍은 점인지 본다: 조절점을 이은 길이가 굵기의 절반보다 짧으면 원 하나로 그린다.
 * 살짝 찍으면 필압이 약해서 점이 굵기의 0.7배로 나와 잘 안 보이므로, 필압을 0.5 이상으로 본다.
 * @param {ArrayLike<number>} pts 조절점 [x, y, p, ...]
 * @param {number} n 조절점 개수
 * @param {number} width 굵기
 * @param {number} thinning 0..1
 * @returns {number} 톡 찍은 점이면 그 원(중심은 첫 조절점)의 반지름, 아니면 0
 */
export function dotRadius(pts, n, width, thinning) {
  if (n <= 0) return 0
  let len = 0
  let pmax = pts[2]
  for (let i = 3; i < n * 3 && len < width; i += 3) {
    const dx = pts[i] - pts[i - 3]
    const dy = pts[i + 1] - pts[i - 2]
    // 정수 좌표에서 어느 기기나 같은 값이 나오게 hypot 대신 sqrt를 쓴다
    len += Math.sqrt(dx * dx + dy * dy)
    if (pts[i + 2] > pmax) pmax = pts[i + 2]
  }
  if (len >= 0.5 * width) return 0
  return halfWidth(width, thinning, pmax > 0.5 ? pmax : 0.5)
}

/**
 * 저장된 선의 중심선을 표본 [x, y, r, ...]으로 펼친다 (4.1의 곡선 규칙 + 톡 찍은 점 규칙).
 * 톡 찍은 점이면 표본이 하나뿐이고, addOutline은 그것을 원 하나로 그린다.
 * @param {ArrayLike<number>} pts 조절점 [x, y, p, ...]
 * @param {number} n 조절점 개수
 * @param {number} width 굵기
 * @param {number} thinning 0..1
 * @param {number} tol 곡선을 펼 때의 허용 오차
 * @param {number[]} [out] 다시 쓰는 결과 배열 (먼저 비운다)
 * @returns {number[]} 표본 [x, y, r, ...]
 */
export function strokeSamples(pts, n, width, thinning, tol, out = []) {
  const r = dotRadius(pts, n, width, thinning)
  if (r > 0) {
    out.length = 0
    out.push(pts[0], pts[1], r)
    return out
  }
  return flattenStroke(pts, n, width, thinning, tol, out)
}

// ── 2. 표본 → 채울 윤곽 (선 하나에 경로 하나) ──────────────────────────────

// 이 비율(× 반지름)보다 짧은 선분은 양 끝의 원만으로 충분히 덮인다
const SHORT = 0.35

// 계산용 임시 배열 (addOutline 안에서만 쓴다. 겹쳐 부를 수 없다)
//   선분마다: 법선, 길이, 네모를 뺄지.  꼭짓점마다: 모서리 벡터, 종류
let scratchNormal = new Float64Array(512)
let scratchMitre = new Float64Array(512)
let scratchLength = new Float64Array(256)
let scratchKind = new Uint8Array(256)
let scratchDrop = new Uint8Array(256)

// 원 하나. 돌아가는 방향이 사슬과 같아야 한다(반대로 돌면 겹친 곳이 지워진다. 픽셀로 확인한 방향)
function disc(path, x, y, r) {
  path.moveTo(x + r, y)
  path.arc(x, y, r, 0, -TAU, true)
  path.closePath()
}

// 꼭짓점 a부터 b까지(a < b) 이어진 선분들의 닫힌 윤곽 하나. 임시 배열을 읽는다
function chain(path, S, a, b) {
  const N = scratchNormal
  const MV = scratchMitre
  const KIND = scratchKind
  // 왼쪽(+법선) 변을 앞으로
  let i = a * 3
  path.moveTo(S[i] + S[i + 2] * N[a * 2], S[i + 1] + S[i + 2] * N[a * 2 + 1])
  for (let v = a + 1; v < b; v++) {
    i = v * 3
    const x = S[i]
    const y = S[i + 1]
    const r = S[i + 2]
    if (KIND[v] === 0) {
      path.lineTo(x + r * MV[v * 2], y + r * MV[v * 2 + 1])
    } else {
      path.lineTo(x + r * N[v * 2 - 2], y + r * N[v * 2 - 1])
      if (KIND[v] === 1) path.lineTo(x, y) // 꺾인 안쪽은 가운데 점을 지나간다
      path.lineTo(x + r * N[v * 2], y + r * N[v * 2 + 1])
    }
  }
  // 끝의 반원: +법선 쪽에서 앞을 돌아 −법선 쪽으로
  let nx = N[b * 2 - 2]
  let ny = N[b * 2 - 1]
  let angle = Math.atan2(-nx, ny) // 마지막 선분의 방향
  i = b * 3
  path.lineTo(S[i] + S[i + 2] * nx, S[i + 1] + S[i + 2] * ny)
  path.arc(S[i], S[i + 1], S[i + 2], angle + HALF_PI, angle - HALF_PI, true)
  // 오른쪽(−법선) 변을 뒤로
  for (let v = b - 1; v > a; v--) {
    i = v * 3
    const x = S[i]
    const y = S[i + 1]
    const r = S[i + 2]
    if (KIND[v] === 0) {
      path.lineTo(x - r * MV[v * 2], y - r * MV[v * 2 + 1])
    } else {
      path.lineTo(x - r * N[v * 2], y - r * N[v * 2 + 1])
      if (KIND[v] === 2) path.lineTo(x, y) // 꺾인 안쪽은 가운데 점을 지나간다
      path.lineTo(x - r * N[v * 2 - 2], y - r * N[v * 2 - 1])
    }
  }
  // 시작의 반원: −법선 쪽에서 뒤를 돌아 +법선 쪽으로
  nx = N[a * 2]
  ny = N[a * 2 + 1]
  angle = Math.atan2(-nx, ny)
  i = a * 3
  path.lineTo(S[i] - S[i + 2] * nx, S[i + 1] - S[i + 2] * ny)
  path.arc(S[i], S[i + 1], S[i + 2], angle - HALF_PI, angle + HALF_PI, true)
  path.closePath()
}

/**
 * 펼친 선(표본)의 윤곽을 path에 더한다. 기본 규칙("nonzero")으로 채우면 된다.
 *
 * 도형은 표본을 따라 원을 굴린 자리다. 모두 **같은 방향으로 도는** 조각들로 만들기 때문에
 * 선이 어떻게 꺾이고 돌고 스스로 겹쳐도 채운 결과는 조각들의 합이고, 구멍이 생기지 않는다.
 *
 *   사슬  이어진 선분들마다 닫힌 윤곽 하나: 왼쪽 변을 따라 올라가 끝의 반원을 돌고, 오른쪽 변으로 내려와
 *         시작의 반원을 돈다. 완만하게 꺾인 곳은 양쪽에 모서리 점을 하나씩 둔다(모서리 끝이 둥근 이음에서
 *         tol 안에 있고, 안쪽 모서리 점이 두 선분 길이의 1/4보다 덜 물러날 때만. 그래야 선분마다의 네모가
 *         꼬이지 않는다). 그 밖의 꼭짓점에서는 선분마다 제 수직 점을 쓰고, 바깥쪽은 현으로 잇고
 *         안쪽은 가운데 점을 지나가게 한다. (급하게 꺾인 안쪽을 현이나 모서리 점으로 이으면 그 세모가
 *         반대 방향으로 돌아서 구멍을 낸다. 조사에서 120개 선 중 36~112개가 그랬다.)
 *   원    모서리 점을 쓰지 않은 꼭짓점(둥근 이음이 된다), 네모를 뺀 선분의 양 끝,
 *         그리고 이웃보다 갑자기 굵어지는 점(펜이 멈춘 채 필압만 오를 때)에 원을 통째로 더한다.
 *   빼기  모서리 점을 쓰지 않은 꼭짓점 옆에서 반지름의 0.35배보다 짧은 선분은 네모를 그리지 않는다.
 *         양 끝의 원이 이미 반지름의 1.5% 안쪽까지 덮는다. 이 규칙이 없으면 긴 두 변이 거의 겹치는
 *         가는 조각이 생기고, 크롬이 그 줄에서 색을 20%쯤 덜 칠한다(잰 값).
 *
 * @param {{ moveTo: Function, lineTo: Function, arc: Function, closePath: Function }} path
 * @param {ArrayLike<number>} samples strokeSamples / flattenStroke가 준 표본 [x, y, r, ...]
 * @param {number} tol 표본을 만들 때 쓴 허용 오차
 * @returns {object} 받은 path (이어 쓰기 편하게)
 */
export function addOutline(path, samples, tol) {
  const S = samples
  const m = (S.length / 3) | 0
  if (m === 0) return path
  if (m === 1) {
    disc(path, S[0], S[1], S[2])
    return path
  }
  const last = m - 1
  if (scratchKind.length < m) {
    scratchNormal = new Float64Array(m * 4)
    scratchMitre = new Float64Array(m * 4)
    scratchLength = new Float64Array(m * 2)
    scratchKind = new Uint8Array(m * 2)
    scratchDrop = new Uint8Array(m * 2)
  }
  const N = scratchNormal
  const MV = scratchMitre
  const LEN = scratchLength
  const KIND = scratchKind
  const DROP = scratchDrop
  // 선분마다 단위 법선과 길이
  for (let j = 0; j < last; j++) {
    const a = j * 3
    const dx = S[a + 3] - S[a]
    const dy = S[a + 4] - S[a + 1]
    const len = Math.sqrt(dx * dx + dy * dy)
    N[j * 2] = -dy / len
    N[j * 2 + 1] = dx / len
    LEN[j] = len
  }
  // 안쪽 꼭짓점의 종류: 0 = 모서리 점, 1 = 모서리 점 없음(+법선 쪽이 안쪽), 2 = 모서리 점 없음(−법선 쪽이 안쪽)
  KIND[0] = 0
  KIND[last] = 0
  for (let v = 1; v < last; v++) {
    const ax = N[v * 2 - 2]
    const ay = N[v * 2 - 1]
    const bx = N[v * 2]
    const by = N[v * 2 + 1]
    // 꺾인 각도의 cos과 sin
    const c = ax * bx + ay * by
    const cr = ax * by - ay * bx
    KIND[v] = cr > 0 ? 1 : 2
    if (c > 0.5) {
      const k = 1 / (1 + c)
      const r = S[v * 3 + 2]
      const minLen = LEN[v - 1] < LEN[v] ? LEN[v - 1] : LEN[v]
      // 안쪽이 물러나는 길이 = r × tan(각 / 2). 모서리 끝이 둥근 이음보다 더 나가는 길이 = r × (1 / cos(각 / 2) − 1)
      if (r * (cr < 0 ? -cr : cr) * k <= 0.25 * minLen && r * (Math.sqrt(2 * k) - 1) <= tol) {
        KIND[v] = 0
        MV[v * 2] = (ax + bx) * k
        MV[v * 2 + 1] = (ay + by) * k
      }
    }
  }
  // 네모를 그리지 않을 선분
  for (let j = 0; j < last; j++) {
    const a = j * 3
    const r = S[a + 2] > S[a + 5] ? S[a + 2] : S[a + 5]
    DROP[j] = LEN[j] < SHORT * r && (KIND[j] !== 0 || KIND[j + 1] !== 0) ? 1 : 0
  }
  // 이어진 선분들마다 사슬 하나
  for (let j = 0; j < last; j++) {
    if (DROP[j]) continue
    let e = j
    while (e + 1 < last && !DROP[e + 1]) e++
    chain(path, S, j, e + 1)
    j = e
  }
  // 원
  for (let v = 0; v <= last; v++) {
    const a = v * 3
    const r = S[a + 2]
    if (KIND[v] !== 0 || (v > 0 && DROP[v - 1]) || (v < last && DROP[v])) {
      disc(path, S[a], S[a + 1], r)
      continue
    }
    // 이웃보다 기울기 s로 굵어지는 점은 네모 밖으로 r × s² / 2 쯤 부풀어야 한다
    let slope = 0
    if (v > 0 && r > S[a - 1]) slope = (r - S[a - 1]) / LEN[v - 1]
    if (v < last && r > S[a + 5]) {
      const s2 = (r - S[a + 5]) / LEN[v]
      if (s2 > slope) slope = s2
    }
    if (r * slope * slope * 0.5 > tol) disc(path, S[a], S[a + 1], r)
  }
  return path
}

// ── 3. 점선·파선 ───────────────────────────────────────────────────────────

// 조각에 점을 더한다. 앞 점과 (계산 오차 안에서) 같은 자리면 더하지 않고 큰 반지름만 남긴다
function pushDistinct(arr, x, y, r) {
  const k = arr.length
  if (k) {
    const ex = x - arr[k - 3]
    const ey = y - arr[k - 2]
    if (ex * ex + ey * ey < 1e-18 * (x * x + y * y + 1)) {
      if (r > arr[k - 1]) arr[k - 1] = r
      return
    }
  }
  arr.push(x, y, r)
}

function checkPattern(pattern) {
  if (pattern === null || typeof pattern !== 'object' || typeof pattern.length !== 'number') {
    throw new TypeError('선 모양: 무늬는 [칠함, 빔, 칠함, 빔…] 숫자 배열이어야 합니다')
  }
  const count = pattern.length
  if (count < 2 || count % 2 !== 0) {
    throw new RangeError(`선 모양: 무늬의 칸 수는 2 이상의 짝수여야 합니다 (받은 칸 수: ${count})`)
  }
  for (let i = 0; i < count; i++) {
    const length = pattern[i]
    // 0이나 음수가 섞이면 한 자리에서 끝없이 자르게 된다
    if (typeof length !== 'number' || !(length > 0) || length === Infinity) {
      throw new RangeError(`선 모양: 무늬의 길이는 0보다 큰 수여야 합니다 (${i + 1}번째 칸: ${String(length)})`)
    }
  }
}

/**
 * 점선·파선의 윤곽을 path에 더한다. 펼친 중심선을 그 길이를 따라 무늬대로 자르고,
 * "칠함" 조각마다 addOutline으로 작은 선 하나를 만든다. 그래서 조각마다 끝이 둥글고 필압에 따른 굵기도 그대로다.
 * 조각 끝이 반지름만큼 둥글게 나오므로 보이는 길이는 칠함 + 굵기, 빈 곳은 빔 − 굵기쯤이다.
 *
 * (캔버스의 setLineDash를 굽은 선에 쓰면 조각 자리가 기기와 배율에 따라 밀린다. 조사에서 335px 선에서 5.9px.)
 *
 * @param {{ moveTo: Function, lineTo: Function, arc: Function, closePath: Function }} path
 * @param {ArrayLike<number>} samples strokeSamples가 준 표본 [x, y, r, ...]. 표본이 하나(톡 찍은 점)면 원 하나를 그린다
 * @param {number} tol 표본을 만들 때 쓴 허용 오차
 * @param {ArrayLike<number>} pattern [칠함, 빔, 칠함, 빔…] 길이들(표본과 같은 단위). 칸 수는 2 이상의 짝수. 선을 따라 되풀이한다
 * @returns {object} 받은 path
 * @throws {TypeError} pattern이 배열이 아닐 때
 * @throws {RangeError} 칸 수가 홀수이거나 2보다 적을 때, 길이가 0 이하이거나 수가 아닐 때
 */
export function addDashedOutline(path, samples, tol, pattern) {
  checkPattern(pattern)
  const S = samples
  const m = (S.length / 3) | 0
  if (m < 2) return addOutline(path, S, tol)
  const cells = pattern.length
  const piece = [S[0], S[1], S[2]] // 지금 만들고 있는 "칠함" 조각의 표본
  let cell = 0 // 무늬의 지금 칸. 짝수 칸이 칠함
  let inDash = true
  let left = pattern[0] // 지금 칸에서 남은 길이
  for (let j = 0; j < m - 1; j++) {
    const a = j * 3
    const ax = S[a]
    const ay = S[a + 1]
    const ar = S[a + 2]
    const dx = S[a + 3] - ax
    const dy = S[a + 4] - ay
    const dr = S[a + 5] - ar
    const segLen = Math.sqrt(dx * dx + dy * dy)
    let done = 0
    while (segLen - done > left) {
      // 이 선분 안에서 칸이 끝난다: 그 자리에서 자른다
      done += left
      const t = done / segLen
      const x = ax + dx * t
      const y = ay + dy * t
      const r = ar + dr * t
      if (inDash) {
        pushDistinct(piece, x, y, r)
        addOutline(path, piece, tol)
      }
      piece.length = 0
      cell = cell + 1 === cells ? 0 : cell + 1
      inDash = cell % 2 === 0
      if (inDash) piece.push(x, y, r)
      left = pattern[cell]
    }
    left -= segLen - done
    if (inDash) pushDistinct(piece, S[a + 3], S[a + 4], S[a + 5])
  }
  if (inDash && piece.length) addOutline(path, piece, tol)
  return path
}

// ── 4. 선이 차지하는 사각형 ────────────────────────────────────────────────

/**
 * 조절점들의 사각형을 가장 큰 반지름만큼 키운 것. 지우개가 먼저 걸러 낼 때와 다시 그릴 영역을 정할 때 쓴다.
 * 곡선은 조절점들 안쪽으로만 지나가므로 잉크는 이 사각형 안에 있다.
 * (다만 완만한 모서리의 뾰족한 끝은 addOutline의 tol만큼까지 밖으로 나올 수 있다.)
 * @param {ArrayLike<number>} pts 조절점 [x, y, p, ...]
 * @param {number} n 조절점 개수
 * @param {number} width 굵기
 * @param {number} thinning 0..1
 * @returns {number[]} [minX, minY, maxX, maxY]. 점이 없으면 [Infinity, Infinity, -Infinity, -Infinity]
 */
export function strokeBounds(pts, n, width, thinning) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxP = 0.5 // 톡 찍은 점은 필압을 0.5 이상으로 그린다
  for (let i = 0; i < n * 3; i += 3) {
    const x = pts[i]
    const y = pts[i + 1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (pts[i + 2] > maxP) maxP = pts[i + 2]
  }
  const r = halfWidth(width, thinning, maxP)
  return [minX - r, minY - r, maxX + r, maxY + r]
}
