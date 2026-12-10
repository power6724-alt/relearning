// 화면 이동 도구로 펜·마우스를 댔다 뗄 때까지 (docs/board-design.md 15.5).
//
//   'resize' 고른 물건의 손잡이(오른쪽 아래)에서 시작: 크기 조절. 텍스트는 폭만, 메모는 폭과 높이, 그림은 가로세로비 그대로
//   'move'   물건 위에서 시작: 그 물건을 옮긴다
//   'pan'    빈 곳에서 시작: 화면을 옮긴다 (판 밖에서 시작해도 된다)
// tapSlopPx를 넘게 움직이기 전에는 "톡 누름"이라 아무것도 하지 않는다. 뗄 때 무엇을 할지(고르기·편집·쓰기)는 엔진이 정한다.
// 옮기거나 크기를 바꾸는 동안의 물건은 판 밖으로 나가지 않게 막은 "미리 보기"로만 알린다(저장소에는 뗄 때 한 번 쓴다).
import { BOARD_W, BOARD_H, OBJECTS } from '../config.js'
import { clampObjectToBoard } from '../objects/objectLayout.js'

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi))

/**
 * 끌어서 바뀐 물건 (판 안, 정수). 크기 조절은 최소 크기를 지킨다.
 * @param {'move' | 'resize'} mode
 * @param {object} obj 시작할 때의 물건
 * @param {number} dx bu
 * @param {number} dy bu
 * @param {(obj: object) => { width: number, height: number }} layoutOf
 * @returns {object} 새 물건 (id·종류·색·글은 그대로)
 */
export function dragObject(mode, obj, dx, dy, layoutOf) {
  let next
  if (mode === 'move') {
    next = { ...obj, x: obj.x + dx, y: obj.y + dy }
  } else if (obj.type === 'image') {
    // 가로세로비를 지킨다: 더 많이 끈 쪽을 따른다
    const ratio = obj.h / obj.w
    const byX = obj.w + dx
    const byY = (obj.h + dy) / ratio
    const want = Math.abs(byX - obj.w) >= Math.abs(byY - obj.w) ? byX : byY
    const min = OBJECTS.imageMinSize / Math.min(1, ratio)
    const w = clamp(want, min, Math.min(BOARD_W - obj.x, (BOARD_H - obj.y) / ratio))
    next = { ...obj, w: Math.round(w), h: Math.max(1, Math.round(w * ratio)) }
  } else if (obj.type === 'memo') {
    // 높이는 그려진 높이(글이 넘쳐 늘어난 것 포함)에서 잰다: 손잡이가 거기 있다
    const w = Math.round(clamp(obj.w + dx, OBJECTS.memoMinSize, BOARD_W - obj.x))
    const h = Math.round(clamp(layoutOf(obj).height + dy, OBJECTS.memoMinSize, BOARD_H - obj.y))
    next = { ...obj, w, h }
  } else {
    next = { ...obj, w: Math.round(clamp(obj.w + dx, OBJECTS.textMinWidth, BOARD_W - obj.x)) }
  }
  // 글이 늘어 아래로 넘치면(폭을 줄인 텍스트, 글이 많은 메모) 위로 올린다
  return clampObjectToBoard(next, layoutOf(next))
}

/**
 * 접촉 하나를 시작한다.
 * @param {Object} options
 * @param {'resize' | 'move' | 'pan'} options.mode
 * @param {object | null} options.obj 'resize'·'move'의 물건
 * @param {{ x: number, y: number }} options.point 댄 자리 (캔버스 CSS px)
 * @param {() => { s: number, tx: number, ty: number }} options.getView
 * @param {(obj: object) => object} options.layoutOf
 * @param {(draft: object) => void} options.onPreview 옮기는 중의 물건이 바뀌었다
 * @param {() => void} options.onPanStart 화면 이동을 시작한다 (tapSlopPx를 넘은 순간)
 * @param {(dx: number, dy: number) => void} options.onPan 시작한 뒤로 모두 얼마나 옮겼나 (CSS px)
 * @returns {{ addPoints: (points: Array<{ x: number, y: number }>) => void, end: (point?: object | null) => { moved: boolean, draft: object | null } }}
 */
export function createObjectSession({ mode, obj, point, getView, layoutOf, onPreview, onPan, onPanStart }) {
  const startX = point.x
  const startY = point.y
  let moved = false
  let baseX = 0
  let baseY = 0
  let draft = obj

  function track(pt) {
    if (!moved) {
      if (Math.hypot(pt.x - startX, pt.y - startY) <= OBJECTS.tapSlopPx) return
      moved = true
      // 화면 이동은 슬롭을 넘은 자리부터 잰다 (손가락 이동처럼 튀지 않게)
      baseX = pt.x
      baseY = pt.y
      if (mode === 'pan') onPanStart()
    }
    if (mode === 'pan') {
      onPan(pt.x - baseX, pt.y - baseY)
      return
    }
    // 물건은 펜 밑에 그대로 붙어 다니게 댄 자리부터 잰다
    const s = getView().s
    const next = dragObject(mode, obj, (pt.x - startX) / s, (pt.y - startY) / s, layoutOf)
    if (next.x === draft.x && next.y === draft.y && next.w === draft.w && next.h === draft.h) return
    draft = next
    onPreview(draft)
  }

  return {
    addPoints(points) {
      for (const pt of points) track(pt)
    },
    end(point = null) {
      if (point) track(point)
      return { moved, draft: mode === 'pan' ? null : draft }
    },
  }
}
