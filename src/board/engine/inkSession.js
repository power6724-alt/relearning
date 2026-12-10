// 펜을 한 번 댔다 뗄 때까지의 선 긋기 (docs/board-design.md 4.2, 4.3, 5장 "쓰는 중인 선", 6장).
//
// 흐름
//   점마다     화면 좌표 → 판 좌표 → 격자에 맞춤(판 안으로 자름) → 점 줄이기
//   프레임마다 [확정된 조절점…, 지금 펜 위치]를 "쓰는 중인 선"으로 그리는 쪽에 넘긴다
//   뗄 때      끝 점까지 확정 → Stroke를 만들어 저장소에 넣는다 (그리기 전에 저장을 기다리지 않는다)
//
// 조절점이 한도(400개)에 닿으면 선을 끝내고, 끝난 바로 그 자리에서 새 ID로 다음 선을 시작한다.
// 그렇게 나뉜 조각들은 한 번 댄 동안의 선이므로 되돌리기 한 칸에 함께 들어간다(엔진이 pieces로 묶는다).
import { INK } from '../config.js'
import { StreamSimplifier } from '../ink/simplify.js'
import { quantizePoint, quantizePressure, simplifyTolerance, createStroke } from '../ink/stroke.js'
import { toBoard } from '../view/viewport.js'

/**
 * 선 긋기 한 번을 시작한다. 첫 점을 넣고 화면에 점 하나를 보여 준다.
 * @param {Object} options
 * @param {{ kind: 'p'|'h', color: number, width: number, dash: number, pressure: boolean }} options.style 굵기는 gu
 * @param {() => { s: number, tx: number, ty: number }} options.getView 지금 보기
 *   (쓰는 동안 보기는 바뀌지 않지만, 화면 크기가 바뀌거나 픽셀에 맞춰진 경우에도 펜 끝과 선이 어긋나지 않게 매번 읽는다)
 * @param {object} options.layer 선을 넣을 층 (store.layer가 준 것)
 * @param {{ next: () => string }} options.ids 선 ID를 만드는 곳
 * @param {{ setLive?: Function, keepOnLive: Function }} options.renderer
 * @param {{ show: (item: { id: string, shape: object } | null) => void }} [options.live]
 *   "쓰는 중인 선" 목록에서 내 몫만 바꾸는 창구 (16.6: 목록의 주인은 엔진이다). 없으면 그리는 쪽에 바로 넘긴다
 * @param {(ops: object[], what: 'commit' | 'discard') => void} options.apply 저장소에 쓰기 (실패 처리는 엔진이 한다).
 *   what: 선을 확정해 넣는 쓰기인가, 버리는 선의 조각을 빼는 쓰기인가
 * @param {number} [options.maxControlPoints] 조절점 한도 (기본 INK.maxControlPoints)
 * @param {{ x: number, y: number, p: number }} options.point 펜을 댄 자리 (캔버스 CSS px)와 기기 필압
 * @returns {{ addPoints: Function, end: Function, discard: Function, piece: Function }}
 */
export function createInkSession({ style, getView, layer, ids, renderer, live, apply, maxControlPoints = INK.maxControlPoints, point }) {
  const show = live ? live.show : (item) => renderer.setLive(item ? [item] : [])
  const limit = Math.max(2, Math.floor(maxControlPoints))
  // 허용 오차는 펜을 댄 순간의 배율로 한 번 정한다 (4.2)
  const baseTol = simplifyTolerance(style.width, getView().s)
  // 형광펜은 더 많이 줄인다: 긴 형광펜 선이 한도에 닿아 나뉘면 나뉜 자리가 두 번 칠해져 진한 점이 남기 때문이다
  const tol = style.kind === 'h' ? Math.max(baseTol, style.width * INK.highlighterTolWidthRatio) : baseTol
  const zScale = style.width * INK.storeThinning
  const pieces = {} // 이번 접촉에서 저장소에 넣은 선: ID → 글자열 (넣은 순서)
  let pieceCount = 0
  let id = ''
  let simplifier = null
  let lastP = 0.5 // 직전 점의 필압 (뗀 자리의 점은 필압을 읽지 않고 이 값을 쓴다)

  // 새 선을 시작한다. 선 ID는 시작할 때 만든다 (4.3: 3번에서 쓰는 중인 조각에 실어 보낸다)
  function begin(x, y, p) {
    id = ids.next()
    simplifier = new StreamSimplifier(tol, zScale, INK.simplifierWindow)
    simplifier.add(x, y, p)
  }

  // 지금 선을 끝 점까지 확정해 저장소에 넣는다.
  // keepOnLive를 먼저 불러서, 쓰는 중인 선을 지운 뒤에도 캐시에 그려질 때까지 화면에서 사라지지 않게 한다.
  function commit() {
    const { pts, n } = simplifier.finish()
    let stroke
    try {
      stroke = createStroke(id, style, pts, n)
    } catch {
      return null // 저장할 수 없는 선(있어서는 안 되는 일)은 버린다. 쓰던 화면은 멈추지 않는다
    }
    pieces[id] = stroke.data
    pieceCount += 1
    renderer.keepOnLive(stroke)
    apply([{ layer, add: { [id]: stroke.data } }], 'commit')
    return stroke
  }

  // 조절점이 한도에 닿았다: 지금 선을 끝내고, 끝난 자리에서 새 선을 시작한다
  function split() {
    const out = simplifier.out
    const last = (simplifier.n - 1) * 3
    const carry = simplifier.head() ?? [out[last], out[last + 1], out[last + 2]]
    commit()
    begin(carry[0], carry[1], carry[2])
  }

  function addSample(x, y, p, allowSplit) {
    const view = getView()
    const b = toBoard(view, x, y)
    const [gx, gy] = quantizePoint(b.x, b.y)
    simplifier.add(gx, gy, p)
    // 점마다 본다: 한 번에 여러 점이 몰려와도 선 하나가 저장 형식의 길이 상한을 넘지 않는다
    if (allowSplit && simplifier.n >= limit) split()
  }

  function showLive() {
    const n = simplifier.n
    const head = simplifier.head()
    const pts = simplifier.out.slice(0, n * 3)
    if (head) pts.push(head[0], head[1], head[2])
    show({ id, shape: { ...style, pts, n: head ? n + 1 : n } })
  }

  {
    const b = toBoard(getView(), point.x, point.y)
    const [gx, gy] = quantizePoint(b.x, b.y)
    lastP = quantizePressure(point.p, style.pressure)
    begin(gx, gy, lastP)
    showLive()
  }

  return {
    /**
     * 펜이 움직인 점들 (pointermove 한 번의 묶음).
     * @param {Array<{ x: number, y: number, p: number }>} points 캔버스 CSS px, 기기 필압
     */
    addPoints(points) {
      for (const pt of points) {
        lastP = quantizePressure(pt.p, style.pressure)
        addSample(pt.x, pt.y, lastP, true)
      }
      showLive()
    },

    /**
     * 펜을 뗐다. 끝 점까지 확정해 저장소에 넣고 쓰는 중인 선을 지운다.
     * @param {{ x: number, y: number } | null} endPoint 뗀 자리. 마지막 점과 같으면 null
     * @returns {{ pieces: Object<string, string>, count: number }} 이번 접촉에서 넣은 선들 (되돌리기 한 칸에 들어갈 것)
     */
    end(endPoint) {
      if (endPoint) addSample(endPoint.x, endPoint.y, lastP, false)
      // 마지막 점에서 막 나뉘어 이어받은 점 하나만 남았으면, 앞 조각의 끝과 같은 자리이므로 따로 넣지 않는다
      const onlyCarry = pieceCount > 0 && simplifier.n === 1 && simplifier.head() === null
      if (!onlyCarry) commit()
      show(null)
      return { pieces, count: pieceCount }
    },

    /**
     * 이번 접촉을 버린다 (손바닥, 두 번째 손가락). 나뉘어 이미 들어간 조각도 저장소에서 뺀다. 되돌리기에는 남기지 않는다.
     * @param {{ keep?: boolean }} [options] keep: 이미 들어간 조각은 지우지 않고 그대로 둔다
     *   (필기가 잠기는 순간: 지우는 쓰기도 서버가 거절하므로, 지우면 조각이 되살아나 되돌리기에도 없는 선이 된다)
     * @returns {{ pieces: Object<string, string>, count: number }} 남겨 둔 조각 (keep이 아니면 빈 것)
     */
    discard({ keep = false } = {}) {
      show(null)
      if (keep) return { pieces: { ...pieces }, count: pieceCount }
      if (pieceCount > 0) apply([{ layer, remove: { ...pieces } }], 'discard')
      return { pieces: {}, count: 0 }
    },

    /**
     * 지금 긋고 있는 선 (16.8: 교사가 쓰는 중인 선을 조각으로 보낼 때 읽는다).
     * @returns {{ id: string, style: object, out: number[], n: number }} out: 확정된 조절점 [x, y, p, …] (덧붙기만 한다), n: 그 개수
     */
    piece: () => ({ id, style, out: simplifier.out, n: simplifier.n }),
  }
}
