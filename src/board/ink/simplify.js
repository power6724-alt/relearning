// 쓰면서 점 줄이기 (docs/board-design.md 4.2). 점을 줄이는 곳은 이 파일 하나뿐이다.
//
// 펜은 1초에 점을 60~240개 준다. 그대로 저장하면 선 하나가 500글자를 넘으므로, 그려지는 곡선이
// 허용 오차 안에서 같아지는 "조절점"만 남긴다(조사에서 선 하나에 74개 → 11개).
//
// 지키는 것
//   - 그리는 쪽(outline.js)의 곡선 규칙을 알고 줄인다: 받은 점은 모두, 실제로 그려지는 곡선
//     [확정된 조절점…, 맨 끝 점]에서 tol 안에 있다. (흔한 방법인 RDP로 고른 점을 곡선으로 이으면 모서리가 1px 넘게 깎인다.)
//   - 한번 확정한 조절점은 다시 바뀌지 않는다. 그래서 쓰는 중의 모습 = 저장되는 모습 = 다른 화면이 받는 모습이고,
//     3번에서 쓰는 중인 선을 조각으로 보낼 수 있다.
//   - 조절점은 받은 점 가운데서 고른다(계산해서 만든 점이 없다). 격자에 맞춘 정수를 넣으면 정수가 그대로 나오므로
//     저장했다 읽어도 숫자가 하나도 달라지지 않는다.
//   - 급하게 꺾인 곳은 같은 점을 두 번 넣는다. 곡선이 그 점으로 곧장 들어갔다가 곧장 나와서 모서리가 뾰족하게 남는다.
//   - 필압을 세 번째 좌표로 본다(z = p × zScale). 필압을 빼고 줄이면 곧은 선이 양 끝 점만 남는데,
//     양 끝은 펜을 대고 떼는 순간이라 필압이 약해서 선 전체가 가늘어진다.
//
// 단위는 넣어 준 점의 단위 그대로다(앱에서는 gu). 조사에서 시험한 코드(stroke-render 보고서 5장, 부록 A)를 옮긴 것이다.

// 점 (px, py, pz)에서 선분 A–B까지 거리의 제곱
function distPointSeg3(px, py, pz, ax, ay, az, bx, by, bz) {
  const dx = bx - ax
  const dy = by - ay
  const dz = bz - az
  const l2 = dx * dx + dy * dy + dz * dz
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const ex = px - (ax + dx * t)
  const ey = py - (ay + dy * t)
  const ez = pz - (az + dz * t)
  return ex * ex + ey * ey + ez * ez
}

// 점에서 2차 곡선 A, C, B(k개의 현으로 편 것)까지 거리의 제곱
function distPointQuad3(px, py, pz, ax, ay, az, cx, cy, cz, bx, by, bz, k) {
  let best = Infinity
  let qx = ax
  let qy = ay
  let qz = az
  for (let s = 1; s <= k; s++) {
    const t = s / k
    const mt = 1 - t
    const w0 = mt * mt
    const w1 = 2 * mt * t
    const w2 = t * t
    const x = w0 * ax + w1 * cx + w2 * bx
    const y = w0 * ay + w1 * cy + w2 * by
    const z = w0 * az + w1 * cz + w2 * bz
    const d = distPointSeg3(px, py, pz, qx, qy, qz, x, y, z)
    if (d < best) best = d
    qx = x
    qy = y
    qz = z
  }
  return best
}

// 곡선을 현으로 펴서 생기는 오차가 tol / 10을 넘지 않으려면 현이 몇 개 필요한가 (1~16)
function quadChords(ax, ay, az, cx, cy, cz, bx, by, bz, tol2) {
  const dx = ax - 2 * cx + bx
  const dy = ay - 2 * cy + by
  const dz = az - 2 * cz + bz
  const k = Math.ceil(Math.sqrt(Math.sqrt(dx * dx + dy * dy + dz * dz) / (0.4 * Math.sqrt(tol2))))
  return k > 16 ? 16 : k >= 1 ? k : 1
}

/**
 * 점을 하나씩 받아 조절점만 남기는 장치. add()로 받은 점을 넣으면, 확정된 조절점이 out에 쌓인다.
 * 화면에는 [out…, head()]를 그린다. 펜을 떼면 finish()를 부른다.
 */
export class StreamSimplifier {
  /**
   * @param {number} tol 허용 오차 (점과 같은 단위, 0보다 큰 수)
   * @param {number} [zScale] 필압 1이 좌표로 얼마인가 (굵기 × thinning). 0이면 필압을 보지 않는다
   * @param {number} [maxWin] 확정되지 않은 점이 이만큼 쌓이면 무조건 하나를 확정한다 (점 하나에 드는 계산의 상한)
   * @throws {RangeError} 값이 범위를 벗어났을 때 (허용 오차가 수가 아니면 선이 통째로 뭉개지므로 미리 막는다)
   */
  constructor(tol, zScale = 0, maxWin = 48) {
    if (!(tol > 0) || tol === Infinity) {
      throw new RangeError(`점 줄이기: 허용 오차(tol)는 0보다 큰 수여야 합니다 (받은 값: ${String(tol)})`)
    }
    if (!(zScale >= 0) || zScale === Infinity) {
      throw new RangeError(`점 줄이기: zScale은 0 이상의 수여야 합니다 (받은 값: ${String(zScale)})`)
    }
    if (!Number.isInteger(maxWin) || maxWin < 2) {
      throw new RangeError(`점 줄이기: maxWin은 2 이상의 정수여야 합니다 (받은 값: ${String(maxWin)})`)
    }
    /** @type {number[]} 지금까지 확정된 조절점 [x, y, p, ...]. 같은 점 두 번 = 모서리. 길이는 늘 n × 3 */
    this.out = []
    /** @type {number} 확정된 조절점의 수 */
    this.n = 0
    this._tol2 = tol * tol
    this._zScale = zScale
    this._maxWin = maxWin
    this._c0 = [0, 0, 0, 0] // 마지막으로 확정된 조절점 (x, y, z, p)
    this._c1 = [0, 0, 0, 0] // 그 앞의 조절점
    this._prev = [] // 앞 구간의 받은 점 (x, y, z) 가운데, 다음 곡선이 아직 덮어 줘야 하는 것
    this._pend = [] // c0 뒤에 받은 점들 (x, y, z). 마지막이 맨 끝 점(head)
    this._pendP = [] // 그 점들의 필압
  }

  /** 마지막 조절점 뒤에 받아 놓고 아직 확정하지 않은 점의 수 (maxWin을 넘지 않는다) */
  get pending() {
    return this._pendP.length
  }

  /**
   * 받은 점 하나를 넣는다. 확정된 조절점은 다시 바뀌지 않는다.
   * 앞 점과 같은 자리의 점(펜이 멈춰 있음)은 점을 늘리지 않고, 더 센 필압만 맨 끝 점에 남긴다.
   * @param {number} x
   * @param {number} y
   * @param {number} p 필압 0..1 (필압 없는 선은 늘 같은 값)
   * @returns {number} 이번에 새로 확정된 조절점의 수 (0, 1, 2)
   */
  add(x, y, p) {
    const z = p * this._zScale
    if (this.n === 0) {
      this.out.push(x, y, p)
      this.n = 1
      this._c0 = [x, y, z, p]
      return 1
    }
    const pend = this._pend
    const m = pend.length
    const lastX = m ? pend[m - 3] : this._c0[0]
    const lastY = m ? pend[m - 2] : this._c0[1]
    if (lastX === x && lastY === y) {
      // 이미 확정된 점은 고칠 수 없고, 필압이 더 세지 않으면 달라질 것이 없다
      if (m === 0 || z <= pend[m - 1]) return 0
      // 맨 끝 점이 굵어졌다. 새 점이 온 것과 같으므로 아래에서 다시 맞춰 본다
      // (맞춰 보지 않으면, 멈춰서 꾹 누른 끝의 굵기가 앞쪽 가는 선으로 길게 번진다)
      pend[m - 1] = z
      this._pendP[this._pendP.length - 1] = p
    } else {
      pend.push(x, y, z)
      this._pendP.push(p)
    }
    const k = pend.length / 3
    let committed = 0
    if (k >= 2) {
      if (k <= this._maxWin && this._fits()) return 0
      // 맨 끝 점 때문에 곡선이 어긋났다(또는 너무 많이 쌓였다): 그 앞의 점을 조절점으로 확정한다
      this._commit(k - 2)
      committed = 1
    }
    // 이제 확정되지 않은 점은 맨 끝 점 하나다. 이렇게 가까운 점으로도 곡선이 c0와 앞 구간에서 tol 넘게
    // 벗어난다면 c0에서 급하게 꺾인 것이다: c0를 한 번 더 넣어 모서리로 만든다.
    if (!this._fits()) {
      this._corner()
      committed++
    }
    return committed
  }

  /**
   * 아직 확정되지 않은 맨 끝 점(가장 최근에 받은 자리). 쓰는 중인 선은 [out…, head()]로 그린다.
   * @returns {[number, number, number] | null} [x, y, p]. 확정되지 않은 점이 없으면 null (그때는 out의 마지막 점이 맨 끝이다)
   */
  head() {
    const k = this._pendP.length
    if (k === 0) return null
    return [this._pend[(k - 1) * 3], this._pend[(k - 1) * 3 + 1], this._pendP[k - 1]]
  }

  /**
   * 펜을 뗄 때 부른다: 맨 끝 점까지 확정한다. 결과는 [out…, head()]와 숫자 하나까지 같다.
   * @returns {{ pts: number[], n: number }} 조절점 [x, y, p, ...]와 개수. pts는 out과 같은 배열이다(복사하지 않는다)
   */
  finish() {
    const k = this._pendP.length
    if (k > 0) this._commit(k - 1)
    return { pts: this.out, n: this.n }
  }

  // 맨 끝 점(head)이 다음 조절점이 된다고 할 때, 아직 덮이지 않은 받은 점들이 모두 곡선에서 tol 안에 있는가.
  // 아직 굳지 않은 곡선: quad(mid(c1, c0), c0, mid(c0, head)) 다음에 직선 mid(c0, head) → head.
  // 확정된 점이 하나뿐이면 직선 c0 → head.
  _fits() {
    const pend = this._pend
    const k = pend.length / 3
    const tol2 = this._tol2
    const c0 = this._c0
    const last = (k - 1) * 3
    const qx = pend[last]
    const qy = pend[last + 1]
    const qz = pend[last + 2]
    if (this.n === 1) {
      for (let c = 0; c < last; c += 3) {
        if (distPointSeg3(pend[c], pend[c + 1], pend[c + 2], c0[0], c0[1], c0[2], qx, qy, qz) > tol2) return false
      }
      return true
    }
    const c1 = this._c1
    const sx = (c1[0] + c0[0]) / 2
    const sy = (c1[1] + c0[1]) / 2
    const sz = (c1[2] + c0[2]) / 2
    const mx = (c0[0] + qx) / 2
    const my = (c0[1] + qy) / 2
    const mz = (c0[2] + qz) / 2
    const chords = quadChords(sx, sy, sz, c0[0], c0[1], c0[2], mx, my, mz, tol2)
    // 조절점 c0도 받은 점인데, 곡선은 c0를 지나가지 않는다
    if (distPointQuad3(c0[0], c0[1], c0[2], sx, sy, sz, c0[0], c0[1], c0[2], mx, my, mz, chords) > tol2) return false
    const prev = this._prev
    for (let c = 0; c < prev.length; c += 3) {
      if (distPointQuad3(prev[c], prev[c + 1], prev[c + 2], sx, sy, sz, c0[0], c0[1], c0[2], mx, my, mz, chords) > tol2) {
        return false
      }
    }
    for (let c = 0; c < last; c += 3) {
      const x = pend[c]
      const y = pend[c + 1]
      const z = pend[c + 2]
      if (
        distPointQuad3(x, y, z, sx, sy, sz, c0[0], c0[1], c0[2], mx, my, mz, chords) > tol2 &&
        distPointSeg3(x, y, z, mx, my, mz, qx, qy, qz) > tol2
      ) {
        return false
      }
    }
    return true
  }

  // 확정되지 않은 점 가운데 i번째를 조절점으로 확정한다
  _commit(i) {
    const pend = this._pend
    const a = i * 3
    const tol2 = this._tol2
    const c0 = this._c0
    const c1 = this._c1
    const nx = pend[a]
    const ny = pend[a + 1]
    const nz = pend[a + 2]
    const np = this._pendP[i]
    this.out.push(nx, ny, np)
    // 방금 굳은 곡선: c0가 첫 점이면 직선 c0 → mid, 아니면 quad(mid(c1, c0), c0, mid(c0, 새 점)).
    // 이 구간의 받은 점 가운데 거기서 tol 밖인 것은 뒤쪽 절반에 있는 점이다. 다음 곡선이 덮어야 하므로 적어 둔다.
    const mx = (c0[0] + nx) / 2
    const my = (c0[1] + ny) / 2
    const mz = (c0[2] + nz) / 2
    const keep = []
    if (this.n === 1) {
      for (let c = 0; c < a; c += 3) {
        if (distPointSeg3(pend[c], pend[c + 1], pend[c + 2], c0[0], c0[1], c0[2], mx, my, mz) > tol2) {
          keep.push(pend[c], pend[c + 1], pend[c + 2])
        }
      }
    } else {
      const sx = (c1[0] + c0[0]) / 2
      const sy = (c1[1] + c0[1]) / 2
      const sz = (c1[2] + c0[2]) / 2
      const chords = quadChords(sx, sy, sz, c0[0], c0[1], c0[2], mx, my, mz, tol2)
      for (let c = 0; c < a; c += 3) {
        if (distPointQuad3(pend[c], pend[c + 1], pend[c + 2], sx, sy, sz, c0[0], c0[1], c0[2], mx, my, mz, chords) > tol2) {
          keep.push(pend[c], pend[c + 1], pend[c + 2])
        }
      }
    }
    this._prev = keep
    this._c1 = c0
    this._c0 = [nx, ny, nz, np]
    this.n++
    this._pend = pend.slice(a + 3)
    this._pendP = this._pendP.slice(i + 1)
  }

  // c0를 한 번 더 넣는다. 곡선이 c0로 곧장 들어갔다가 곧장 나오게 되므로, c0와 앞 구간
  // (c0를 확정할 때 그 곧은 길에 맞춰 본 점들)이 정확히 덮인다.
  _corner() {
    const c0 = this._c0
    this.out.push(c0[0], c0[1], c0[3])
    this._c1 = c0
    this._prev = []
    this.n++
  }
}

/**
 * 선 하나를 한 번에 줄인다 (시험, 그리고 다른 곳에서 받은 점 묶음을 줄일 때).
 * @param {ArrayLike<number>} pts 받은 점 [x, y, p, ...]
 * @param {number} n 점 개수
 * @param {number} tol 허용 오차 (점과 같은 단위)
 * @param {number} [zScale] 굵기 × thinning. 0이면 필압을 보지 않는다
 * @param {number} [maxWin]
 * @returns {{ pts: number[], n: number }} 조절점 [x, y, p, ...]와 개수
 */
export function simplifyStream(pts, n, tol, zScale = 0, maxWin = 48) {
  const simplifier = new StreamSimplifier(tol, zScale, maxWin)
  for (let i = 0; i < n; i++) simplifier.add(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2])
  return simplifier.finish()
}
