// 물건(텍스트·메모) 그리기 시험 화면. tests/e2e/objects-render.mjs 가 window.__t 를 쓴다.
// 화이트보드 + 가짜 물건 목록(메모 하나, 두 줄 한글 텍스트 하나)을 렌더러에 넘기고 보기를 바꿔 본다.
import { objectFromData, encodeObject } from '/src/board/objects/objectCodec.js'
import { createBoardRenderer } from '/src/board/render/boardRenderer.js'

const objects = [
  objectFromData('a1', encodeObject({ type: 'memo', x: 200, y: 200, w: 300, h: 300, color: '#FFDEE6', text: '메모 글자' })),
  objectFromData('a2', encodeObject({ type: 'text', x: 700, y: 300, w: 600, size: 40, color: '#0A99FF', text: '첫째 줄 한국어\n둘째 줄 텍스트' })),
]
const renderer = createBoardRenderer({
  stageEl: document.querySelector('#stage'),
  mainCanvas: document.querySelector('#main'),
  liveCanvas: document.querySelector('#live'),
  getStrokes: () => [],
  getObjects: () => objects,
})
async function frames(n) {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve))
}

window.__t = {
  objects,
  /** 보기를 바꾸고 두 프레임 기다린다 */
  async setView(view) {
    renderer.setView(view)
    await frames(3)
    return renderer.stats().view
  },
  override(id, value) {
    renderer.setObjectOverride(id, value)
  },
  stats: () => renderer.stats(),
}
window.__ready = true
