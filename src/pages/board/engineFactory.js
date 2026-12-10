// 판서 화면이 쓸 엔진을 만드는 단 하나의 자리.
// 화면(React)은 이 함수만 부르고, 엔진 안쪽(그리기·입력·PDF)은 src/board/BoardEngine.js가 엮는다.
import { createBoardEngine } from '../../board/BoardEngine.js'

/**
 * 판서 엔진을 만든다 (docs/board-design.md 8.5).
 * @param {{ rootEl: HTMLElement, stageEl: HTMLElement, mainCanvas: HTMLCanvasElement, liveCanvas: HTMLCanvasElement, overlayEl: HTMLElement }} elements
 * @returns {object} engine
 */
export function createEngine(elements) {
  return createBoardEngine(elements)
}
