// 지우개를 한 번 댔다 뗄 때까지 (docs/board-design.md 6장 "지우개").
//
//   - 지우개가 움직인 선분이 잉크에 닿으면 그 선을 통째로, 그 자리에서 바로 지운다.
//   - 점처럼 작은 선은 정확히 맞히지 않아도 허용값 안이면 지운다.
//   - 움직이지 않고 톡 누르기만 했으면 뗄 때 그 자리(화면에서 6px 이내)의 선을 지운다.
//   - 쓸 수 없는 층(writable이 아닌 층)의 선은 건드리지 않는다.
// 이번 접촉에서 지운 선은 층별로 모아 두었다가, 엔진이 되돌리기 한 칸으로 넣는다.
import { GRID, INK } from '../config.js'
import { strokeHitBySegment, smallStrokeTolerance } from '../ink/hit.js'
import { toBoard } from '../view/viewport.js'

/** 이만큼(CSS px)도 움직이지 않았으면 톡 누른 것으로 본다. 유리 위에서 펜 끝이 몇 px 미끄러지는 것은 흔하므로, 톡 눌러 지우는 반경과 같게 둔다 */
const TAP_SLOP_PX = INK.tapEraserRadiusPx

/**
 * 지우기 한 번을 시작한다.
 * @param {Object} options
 * @param {() => { s: number, tx: number, ty: number }} options.getView 지금 보기
 * @param {{ strokes: () => ReadonlyArray<object>, layerOf: (id: string) => object | undefined }} options.scene
 * @param {(ops: object[]) => void} options.apply 저장소에 쓰기 (실패 처리는 엔진이 한다)
 * @param {{ x: number, y: number }} options.point 지우개를 댄 자리 (캔버스 CSS px)
 * @returns {{ addPoints: Function, end: Function }}
 */
export function createEraseSession({ getView, scene, apply, point }) {
  const erased = new Map() // 층 → { 선 ID: 글자열 }  (이번 접촉에서 지운 것)
  const startX = point.x
  const startY = point.y
  let maxMove2 = 0 // 댄 자리에서 가장 멀리 간 거리의 제곱 (CSS px)

  function toGu(x, y) {
    const b = toBoard(getView(), x, y)
    return [b.x * GRID, b.y * GRID]
  }
  let [lastX, lastY] = toGu(startX, startY)

  // 선분들 [ax, ay, bx, by, …] (gu) 가운데 하나라도 닿은 선을 지운다. tapExtra: 톡 눌렀을 때 더 봐 주는 거리
  function sweep(segments, tapExtra) {
    // 선 목록은 바뀔 때마다 새 배열로 갈아 끼워지므로, 지우는 동안에도 지금 잡은 배열은 그대로다
    const strokes = scene.strokes()
    const hits = new Map()
    for (const stroke of strokes) {
      const small = smallStrokeTolerance(stroke)
      const extra = tapExtra > small ? tapExtra : small
      let hit = false
      for (let i = 0; i < segments.length && !hit; i += 4) {
        hit = strokeHitBySegment(stroke, segments[i], segments[i + 1], segments[i + 2], segments[i + 3], extra)
      }
      if (!hit) continue
      const layer = scene.layerOf(stroke.id)
      if (!layer || !layer.writable) continue
      let now = hits.get(layer)
      if (!now) hits.set(layer, (now = {}))
      now[stroke.id] = stroke.data
      let all = erased.get(layer)
      if (!all) erased.set(layer, (all = {}))
      all[stroke.id] = stroke.data
    }
    // 닿은 선은 바로 지운다 (뗄 때까지 기다리지 않는다). 한 번 움직인 묶음은 한 번의 쓰기로
    if (hits.size > 0) apply([...hits].map(([layer, remove]) => ({ layer, remove })))
  }

  function addPoints(points) {
    const segments = []
    for (const pt of points) {
      const dx = pt.x - startX
      const dy = pt.y - startY
      const d2 = dx * dx + dy * dy
      if (d2 > maxMove2) maxMove2 = d2
      const [x, y] = toGu(pt.x, pt.y)
      segments.push(lastX, lastY, x, y)
      lastX = x
      lastY = y
    }
    if (segments.length > 0) sweep(segments, 0)
  }

  return {
    /**
     * 지우개가 움직인 점들 (pointermove 한 번의 묶음).
     * @param {Array<{ x: number, y: number }>} points 캔버스 CSS px
     */
    addPoints,

    /**
     * 지우개를 뗐다(또는 접촉이 취소됐다).
     * @param {{ x: number, y: number } | null} endPoint 뗀 자리. 마지막 점과 같으면 null
     * @param {{ tap?: boolean }} [options] tap이 false면 톡 누르기로 지우지 않는다 (취소된 접촉)
     * @returns {Array<{ layer: object, add: {}, remove: Object<string, string> }>} 되돌리기 칸에 넣을 것 (층은 ref). 지운 것이 없으면 빈 배열
     */
    end(endPoint, { tap = true } = {}) {
      if (endPoint) addPoints([endPoint])
      if (tap && maxMove2 <= TAP_SLOP_PX * TAP_SLOP_PX) {
        const [x, y] = toGu(startX, startY)
        sweep([x, y, x, y], (INK.tapEraserRadiusPx / getView().s) * GRID)
      }
      return [...erased].map(([layer, remove]) => ({ layer: layer.ref, add: {}, remove }))
    },
  }
}
