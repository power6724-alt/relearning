// 확정된 선(Stroke) → 윤곽 도형(Path2D). 한 번 만든 도형은 기억해 두고 다시 쓴다 (docs/board-design.md 8.4).
//
// Stroke 객체에는 아무것도 덧붙이지 않는다는 약속 때문에 WeakMap에 둔다. 선이 지워져 아무도 그 Stroke를
// 들고 있지 않게 되면 도형도 함께 사라진다. 쓰는 중인 선은 프레임마다 모양이 바뀌므로 여기에 넣지 않고
// buildStrokePath(shape, new Path2D())를 직접 부른다.
import { buildStrokePath } from '../ink/stroke.js'

let paths = new WeakMap()
let built = 0

/**
 * 선의 윤곽 도형. 좌표는 gu 그대로이므로, 그리는 쪽이 ctx.setTransform으로 화면에 맞춘다.
 * @param {import('../ink/stroke.js').Stroke} stroke
 * @returns {Path2D}
 */
export function getStrokePath(stroke) {
  let path = paths.get(stroke)
  if (!path) {
    path = buildStrokePath(stroke, new Path2D())
    paths.set(stroke, path)
    built += 1
  }
  return path
}

/** 기억해 둔 도형을 모두 잊는다. 필압 반영 정도(setPenThinning)를 바꾼 뒤에 부른다. */
export function clearStrokePaths() {
  paths = new WeakMap()
}

/**
 * 점검용: 지금까지 윤곽을 새로 만든 횟수.
 * @returns {number}
 */
export function strokePathBuilds() {
  return built
}
