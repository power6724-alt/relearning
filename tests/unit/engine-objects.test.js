// 엔진의 텍스트·메모 시험 (docs/board-design.md 15.5–15.7). 가짜 부품과 가짜 편집 창(engine-kit.js)으로 돈다.
// 글자 폭은 가짜: 한 글자 = 글자 크기 × 0.5 bu (크기 40이면 20 bu, 줄 높이 52).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeKit, makePdfFile, makeStorage, flush } from './engine-kit.js'
import { objectFromData, encodeObject } from '../../src/board/objects/objectCodec.js'

const eq = (a, b, msg) => assert.deepStrictEqual(a, b, msg)
const ok = (v, msg) => assert.ok(v, msg)

async function ready(options) {
  const kit = makeKit(options)
  await flush() // 층의 처음 묶음이 와야 쓸 수 있다
  return kit
}
/** 층의 물건들 (ID순) */
const objectsOf = (layer) => layer.entries().flatMap(([id, data]) => objectFromData(id, data) ?? [])
/** 도구로 (x, y)를 눌러 글을 쓰고 마친다. 만든 물건을 돌려준다 */
function create(kit, tool, x, y, text = '') {
  kit.engine.setTool(tool)
  kit.tap(x, y)
  kit.editor.type(text)
  kit.editor.blur()
  return objectsOf(kit.layer()).at(-1)
}
/** 화면 이동 도구로 판 좌표 점들을 끈다 */
function drag(kit, points, opts) {
  kit.down(points[0][0], points[0][1], opts)
  kit.move(points.slice(1))
  kit.up()
}
/** 층의 알림을 모은다 (처음 묶음 빼고) */
function changesOf(layer) {
  const list = []
  layer.subscribe((change, info) => {
    if (!info.initial) list.push(change)
  })
  return list
}

test('1. 텍스트 도구: 빈 곳을 톡 → 그 자리에 편집 창, 글을 쓰고 포커스가 빠지면 하나 저장, 그 전 도구로', async () => {
  const kit = await ready()
  const e = kit.engine
  e.setTool('eraser')
  e.setTool('text')
  ok(kit.tap(400, 300))
  eq(e.getState().editing, { id: null, kind: 'text' })
  const st = kit.editor.style
  eq([st.display, st.left, st.top, st.width, st.color, st.background, st.font.startsWith('40px'), st.lineHeight], ['block', '400px', '300px', '600px', '#2E3542', 'transparent', true, '52px'])
  eq([kit.editor.hasFocus, kit.editor.maxLength, st.height], [true, 1000, '52px'])
  kit.editor.type('안녕하세요\n둘째 줄')
  eq(st.height, '104px', '글을 칠 때마다 높이를 맞춘다')
  eq(kit.layer().size, 0, '편집 중에는 쓰지 않는다')
  kit.editor.blur()
  const entries = kit.layer().entries()
  eq(entries.length, 1)
  ok(entries[0][1].startsWith('O1{'))
  const obj = objectFromData(...entries[0])
  eq([obj.type, obj.x, obj.y, obj.w, obj.size, obj.color, obj.text], ['text', 400, 300, 600, 40, '#2E3542', '안녕하세요\n둘째 줄'])
  const s = e.getState()
  eq([s.editing, s.tool, s.canUndo, st.display, kit.editor.value], [null, 'eraser', true, 'none', ''])
  e.undo()
  eq([kit.layer().size, e.getState().canUndo], [0, false], '되돌리기 한 칸')
  e.destroy()
  eq(kit.editor.listenerCount(), 0, 'destroy 뒤에는 편집 창의 듣개가 없다')
})

test('2. 빈 새 텍스트는 만들지 않는다. 있던 텍스트를 비우면 지운다(되돌리기 가능). 한글 조합 중에는 끝내지 않는다', async () => {
  const kit = await ready()
  const e = kit.engine
  e.setTool('text')
  kit.tap(100, 100)
  kit.editor.type('  \n ')
  kit.editor.dispatch('keydown', { key: 'Escape' })
  eq([kit.layer().size, e.getState().canUndo, e.getState().editing, e.getState().tool], [0, false, null, 'pen'])

  const t = create(kit, 'text', 100, 100, '글')
  e.setTool('text')
  kit.tap(110, 120)
  eq(e.getState().editing, { id: t.id, kind: 'text' })
  eq([kit.editor.value, kit.renderer.overrides.get(t.id)], ['글', null], '편집하는 동안은 캔버스에 그리지 않는다')
  // 조합 중: Escape와 blur로 끝내지 않고, compositionend 뒤에 끝낸다
  kit.editor.dispatch('compositionstart')
  kit.editor.type('')
  kit.editor.dispatch('keydown', { key: 'Escape', isComposing: true })
  kit.editor.blur()
  eq(e.getState().editing, { id: t.id, kind: 'text' })
  kit.editor.dispatch('compositionend')
  eq([e.getState().editing, kit.layer().size, kit.renderer.overrides.has(t.id)], [null, 0, false])
  e.undo()
  eq(objectsOf(kit.layer()).map((o) => o.text), ['글'])
})

test('3. 메모 도구: 비어도 남고 색은 objectStyle.memo.color. 편집 창이 없으면 만들지 않는다', async () => {
  const kit = await ready()
  const e = kit.engine
  e.setObjectStyle('memo', { color: '#ccf3ea' })
  eq(e.getState().objectStyle.memo.color, '#CCF3EA')
  e.setTool('memo')
  kit.tap(500, 500)
  eq([kit.editor.style.background, kit.editor.style.color, kit.editor.style.padding, kit.editor.style.height], ['#CCF3EA', '#2E3542', '20px', '300px'])
  kit.editor.blur()
  const [memo] = objectsOf(kit.layer())
  eq([memo.type, memo.x, memo.y, memo.w, memo.h, memo.color, memo.text], ['memo', 500, 500, 300, 300, '#CCF3EA', ''])
  const saved = JSON.parse(kit.sessionStorage.map.get('relearning:board:tools'))
  eq([saved.objectStyle.memo.color, saved.tool], ['#CCF3EA', 'pen'], '물건 모양도 저장. 도구는 텍스트·메모 대신 그 전 도구')
  const again = makeKit({ sessionStorage: makeStorage({ 'relearning:board:tools': JSON.stringify({ tool: 'memo', objectStyle: { text: { color: 'red', size: 1000 }, memo: { color: '#abcdef' } } }) }) })
  eq([again.engine.getState().tool, again.engine.getState().objectStyle], ['pen', { text: { color: '#2E3542', size: 40 }, memo: { color: '#ABCDEF' } }], '틀린 값은 처음 값으로')

  const bare = await ready({ editorEl: null })
  bare.engine.setTool('memo')
  eq(bare.tap(500, 500), false)
  eq([bare.layer().size, bare.engine.getState().editing], [0, null])
})

test('4. 텍스트 도구로 있던 물건을 누르면 그 물건을 고친다 (새로 만들지 않는다)', async () => {
  const kit = await ready()
  const e = kit.engine
  const memo = create(kit, 'memo', 200, 200, '처음')
  e.setTool('text')
  kit.tap(300, 300)
  eq(e.getState().editing, { id: memo.id, kind: 'memo' })
  kit.editor.type('고침')
  kit.editor.dispatch('keydown', { key: 'Enter', ctrlKey: true })
  eq(objectsOf(kit.layer()).map((o) => [o.id, o.text]), [[memo.id, '고침']])
  eq(e.getState().tool, 'pen', '고친 뒤에도 그 전 도구로')
  // 글이 그대로면 쓰지 않는다
  const writes = changesOf(kit.layer())
  e.setTool('memo')
  kit.tap(300, 300)
  kit.editor.blur()
  await flush()
  eq(writes.length, 0)
})

test('5. 화면 이동 도구: 톡 → 고르기, 또 톡 → 편집, 빈 곳 톡 → 풀기. 손가락은 이동', async () => {
  const kit = await ready()
  const e = kit.engine
  const memo = create(kit, 'memo', 200, 200, '메모')
  e.setTool('move')
  ok(kit.tap(250, 250))
  eq(e.getState().selection, { id: memo.id, kind: 'memo', rect: { x: 200, y: 200, w: 300, h: 300 }, color: '#FFF4B8' })
  kit.tap(250, 250)
  eq([e.getState().editing, e.getState().tool], [{ id: memo.id, kind: 'memo' }, 'move'])
  eq(kit.tap(1000, 900), false, '편집 중에 판을 건드리면 편집만 마친다')
  eq([e.getState().editing, e.getState().selection?.id], [null, memo.id])
  kit.tap(1000, 900)
  eq(e.getState().selection, null)
  eq([kit.handlers.getDragMode('touch'), kit.handlers.getDragMode('pen')], ['pan', 'draw'])
  // 고르기는 화면 이동 도구에서만 남는다
  kit.tap(250, 250)
  e.setTool('pen')
  eq(e.getState().selection, null)
})

test('6. 끌어서 옮기기: 미리 보기만 하다가 뗄 때 한 번(같은 ID, 새것 더하기 + 옛것 지우기), 판 밖으로 나가지 않는다', async () => {
  const kit = await ready()
  const e = kit.engine
  const memo = create(kit, 'memo', 200, 200)
  const writes = changesOf(kit.layer())
  await flush()
  e.setTool('move')
  kit.down(250, 250)
  kit.move([[300, 300], [400, 350]])
  eq([kit.renderer.overrides.get(memo.id).x, kit.renderer.overrides.get(memo.id).y], [350, 300])
  eq(e.getState().selection.rect, { x: 350, y: 300, w: 300, h: 300 }, '끌면 고르고, 고른 자리는 미리 보기를 따른다')
  eq([kit.layer().get(memo.id), writes.length], [memo.data, 0])
  kit.up()
  eq(writes.length, 1)
  eq([Object.keys(writes[0].add), Object.keys(writes[0].remove), writes[0].remove[memo.id]], [[memo.id], [memo.id], memo.data])
  const moved = objectsOf(kit.layer())[0]
  eq([moved.id, moved.x, moved.y, kit.renderer.overrides.has(memo.id)], [memo.id, 350, 300, false])
  e.undo()
  eq(kit.layer().get(memo.id), memo.data)
  e.redo()
  drag(kit, [[400, 350], [450, 400], [5000, 5000]])
  const edge = objectsOf(kit.layer())[0]
  eq([edge.x, edge.y], [1620, 780], '판 안에 남는다')
})

test('7. 손잡이로 크기 조절: 메모는 폭·높이(최소 크기), 텍스트는 폭만', async () => {
  const kit = await ready()
  const e = kit.engine
  const memo = create(kit, 'memo', 200, 200)
  e.setTool('move')
  kit.tap(250, 250)
  drag(kit, [[500, 500], [600, 550]])
  let m = objectsOf(kit.layer())[0]
  eq([m.x, m.y, m.w, m.h], [200, 200, 400, 350])
  eq(e.getState().selection.rect, { x: 200, y: 200, w: 400, h: 350 })
  drag(kit, [[600, 550], [100, 100]])
  m = objectsOf(kit.layer())[0]
  eq([m.w, m.h], [120, 120], '최소 크기')

  const text = create(kit, 'text', 800, 100, '가나다라마')
  e.setTool('move')
  kit.tap(810, 110)
  eq(e.getState().selection.rect, { x: 800, y: 100, w: 600, h: 52 })
  drag(kit, [[1400, 152], [1100, 400]])
  let t = objectsOf(kit.layer()).find((o) => o.id === text.id)
  eq([t.x, t.y, t.w, 'h' in t], [800, 100, 300, false])
  drag(kit, [[1100, 152], [300, 152]])
  t = objectsOf(kit.layer()).find((o) => o.id === text.id)
  eq([t.w, e.getState().selection.rect.h], [80, 104], '최소 폭. 좁아지면 줄이 늘어난다 (5글자 → 2줄)')
  eq(memo.id < text.id, true)
})

test('8. 화면 이동 도구로 빈 곳을 끌면 화면이 움직인다 (판 밖에서 시작해도)', async () => {
  const kit = await ready()
  const e = kit.engine
  e.zoomIn()
  e.zoomIn()
  e.setTool('move')
  const v0 = kit.handlers.getView()
  const from = kit.calls.length
  ok(kit.down(960, -20), '판 위쪽 밖에서 시작')
  kit.move([[960, -21]])
  eq(kit.handlers.getView(), v0, '슬롭을 넘기 전에는 움직이지 않는다')
  const pts = [[960, 60], [960, 160]].map(([x, y]) => kit.css(x, y))
  kit.handlers.strokePoints(pts)
  const v1 = kit.handlers.getView()
  ok(Math.abs(v1.ty - v0.ty - (pts[1].y - pts[0].y)) < 1e-6, `${v0.ty} → ${v1.ty}`)
  eq(kit.last('setHold'), { pen: false, gesture: true })
  eq(e.getDebugStats().autoFit, false)
  kit.up()
  eq(kit.last('setHold'), { pen: false, gesture: false })
  ok(kit.names(from).includes('setView'))
  eq(kit.layer().size, 0)
})

test('9. setObjectStyle: 고른 물건이 그 종류면 그 물건도(되돌리기 한 칸), 아니면 다음 물건의 모양만', async () => {
  const kit = await ready()
  const e = kit.engine
  const text = create(kit, 'text', 100, 100, '글')
  e.setTool('move')
  kit.tap(110, 110)
  e.setObjectStyle('text', { color: '#ff508b', size: 60 })
  let t = objectsOf(kit.layer())[0]
  eq([t.color, t.size, e.getState().objectStyle.text], ['#FF508B', 60, { color: '#FF508B', size: 60 }])
  eq([e.getState().selection.color, e.getState().selection.size], ['#FF508B', 60])
  e.setObjectStyle('memo', { color: '#D0ECFF' })
  eq([objectsOf(kit.layer())[0].data, e.getState().objectStyle.memo.color], [t.data, '#D0ECFF'])
  const style = e.getState().objectStyle
  e.setObjectStyle('text', { size: 7, color: 'red' })
  ok(e.getState().objectStyle === style, '쓸 수 없는 값은 무시')
  e.clearSelection()
  e.setObjectStyle('text', { size: 20 })
  eq([objectsOf(kit.layer())[0].size, e.getState().objectStyle.text.size], [60, 20])
  e.undo()
  t = objectsOf(kit.layer())[0]
  eq([t.color, t.size, t.data], ['#2E3542', 40, text.data])
})

test('10. 고른 물건 지우기(되돌리기 가능). 지우개는 물건을 지우지 않는다. 내 것 모두 지우기는 선과 물건을 한 칸에', async () => {
  const kit = await ready()
  const e = kit.engine
  create(kit, 'memo', 200, 200, '메모')
  e.setTool('pen')
  kit.draw([[150, 350], [600, 350]])
  e.setTool('eraser')
  kit.draw([[150, 250], [600, 250]])
  eq(kit.layer().size, 2, '메모를 가로질러도 메모는 남는다')
  kit.draw([[300, 300], [300, 400]])
  eq(objectsOf(kit.layer()).length === 1 && kit.layer().size === 1, true, '선만 지워졌다')
  e.setTool('move')
  kit.tap(250, 250)
  e.deleteSelection()
  eq([kit.layer().size, e.getState().selection], [0, null])
  e.undo()
  eq(kit.layer().size, 1)
  e.setTool('pen')
  kit.draw([[700, 700], [800, 700]])
  e.clearMine()
  eq(kit.layer().size, 0)
  e.undo()
  eq(kit.layer().size, 2, '한 칸으로 돌아온다')
})

test('11. 편집 중 되돌리기는 편집을 먼저 마치고, 옮긴 것을 되돌리면 고른 자리도, 만든 것을 되돌리면 고르기가 풀린다', async () => {
  const kit = await ready()
  const e = kit.engine
  e.setTool('text')
  kit.tap(100, 100)
  kit.editor.type('abc')
  e.undo()
  eq([e.getState().editing, kit.layer().size, e.getState().canRedo], [null, 0, true])
  e.redo()
  const [t] = objectsOf(kit.layer())
  eq(t.text, 'abc')
  e.setTool('move')
  kit.tap(110, 110)
  drag(kit, [[110, 110], [310, 210]])
  eq(e.getState().selection.rect.x, 300)
  e.undo()
  eq([e.getState().selection.id, e.getState().selection.rect.x], [t.id, 100])
  e.undo()
  eq([kit.layer().size, e.getState().selection], [0, null])
})

test('12. 편집하던 중에 페이지를 넘기면 떠나는 페이지에 저장한다', async () => {
  const kit = await ready()
  const e = kit.engine
  await e.addPdfFile(makePdfFile('a.pdf', [{ width: 1920, height: 1080 }, { width: 1920, height: 1080 }]))
  await flush()
  e.setTool('memo')
  kit.tap(600, 400)
  kit.editor.type('첫 쪽')
  e.nextPage()
  eq([e.getState().pageIndex, e.getState().editing, kit.editor.style.display], [1, null, 'none'])
  eq(objectsOf(kit.layer('m2', 'p001')).map((o) => o.text), ['첫 쪽'])
  eq(kit.layer('m2', 'p002').size, 0)
  e.setTool('move')
  kit.tap(600, 400)
  eq(e.getState().selection, null, '다른 페이지의 물건은 고르지 않는다')
})

test('13. 선 모음은 물건 글자열을 세지 않는다. 화면에 맞춤은 카드 옆의 물건도 넣는다', async () => {
  const kit = await ready()
  const e = kit.engine
  await e.addPdfFile(makePdfFile('a.pdf', [{ width: 1920, height: 1080 }]))
  await flush()
  e.setTool('pen')
  kit.draw([[700, 500], [800, 500]])
  e.fit()
  const cardOnly = kit.handlers.getView()
  const layer = kit.layer('m2')
  // 다른 기기에서 온 것처럼 저장소에 바로 쓴다: 카드(x 420~1500) 오른쪽의 메모
  await kit.store.apply([{ layer, add: { zz1: encodeObject({ type: 'memo', x: 1560, y: 300, w: 300, h: 300, color: '#FFF4B8', text: '' }) } }])
  const stats = e.getDebugStats()
  eq([stats.scene.strokes, stats.scene.skipped, stats.objects.count, stats.objects.skipped], [1, 0, 1, 0])
  ok(kit.names().includes('objectsChanged'))
  e.fit()
  const withMemo = kit.handlers.getView()
  ok(withMemo.s < cardOnly.s, `배율 ${cardOnly.s} → ${withMemo.s}`)
  const right = (1860 * withMemo.s + withMemo.tx)
  ok(right <= kit.renderer.stage.w, `메모 오른쪽 끝 ${right}px가 화면 안`)
})

test('14. 손가락으로 물건 끌기: 화면 이동 도구에서 물건 위에서만 잡는다. 두 번째 손가락이 닿으면 제자리로', async () => {
  const kit = await ready()
  const e = kit.engine
  const h = kit.handlers
  const memo = create(kit, 'memo', 200, 200)
  await flush()
  const on = kit.css(250, 250)
  const off = kit.css(1200, 800)
  e.setTool('pen')
  eq(h.fingerGrab(on), false, '펜 도구에서는 잡지 않는다 (손바닥이 메모를 밀지 않게)')
  e.setTool('move')
  eq([h.fingerGrab(on), h.fingerGrab(off)], [true, false], '물건 위만 잡는다')
  e.setTemporaryPan(true)
  eq(h.fingerGrab(on), false, 'Space를 누르고 있으면 화면 이동')
  e.setTemporaryPan(false)
  // 손가락으로 끌어 옮긴다
  drag(kit, [[250, 250], [300, 300], [400, 350]], { pointerType: 'touch' })
  const moved = objectsOf(kit.layer())[0]
  eq([moved.id, moved.x, moved.y], [memo.id, 350, 300])
  eq(e.getState().selection?.id, memo.id, '끈 물건이 골라진다')
  // 고른 물건의 손잡이도 손가락으로 잡는다
  const corner = kit.css(350 + 300, 300 + 300)
  eq(h.fingerGrab(corner), true)
  // 두 번째 손가락이 닿으면(입력 쪽이 second-finger로 취소) 옮기던 것을 버린다
  kit.down(400, 400, { pointerType: 'touch' })
  kit.move([[500, 500]])
  kit.cancel('second-finger', { ms: 200, px: 100 })
  const back = objectsOf(kit.layer())[0]
  eq([back.x, back.y, kit.renderer.overrides.has(memo.id)], [350, 300, false])
  // 편집 중에는 잡지 않는다 (손가락은 화면을 옮긴다)
  e.editSelection()
  eq(h.fingerGrab(kit.css(400, 400)), false)
})

test('15. 손가락 톡: 메모·텍스트 도구면 그 자리에 만들고 편집, 편집 중이면 마치고, 화면 이동 도구면 빈 곳 톡으로 고르기를 푼다', async () => {
  const kit = await ready()
  const e = kit.engine
  const h = kit.handlers
  e.setTool('memo')
  h.fingerTap(kit.css(200, 200))
  eq(e.getState().editing?.kind, 'memo', '손가락 톡으로 메모가 생기고 편집이 시작된다')
  kit.editor.type('손가락 메모')
  h.fingerTap(kit.css(1500, 900)) // 다른 곳을 손가락으로 톡: 확정
  eq(e.getState().editing, null)
  const memo = objectsOf(kit.layer()).at(-1)
  eq([memo.type, memo.text, memo.x, memo.y], ['memo', '손가락 메모', 200, 200])
  // 메모 도구로 그 메모를 손가락으로 톡 → 그 메모를 고친다 (새로 만들지 않는다)
  e.setTool('memo')
  h.fingerTap(kit.css(250, 250))
  eq(e.getState().editing?.id, memo.id)
  h.fingerTap(kit.css(1500, 900))
  eq(objectsOf(kit.layer()).length, 1)
  // 펜 도구에서는 손가락 톡이 아무것도 만들지 않는다
  e.setTool('pen')
  h.fingerTap(kit.css(800, 800))
  eq(objectsOf(kit.layer()).length, 1)
  // 화면 이동 도구: 고른 뒤 빈 곳을 손가락으로 톡 → 고르기가 풀린다
  e.setTool('move')
  kit.tap(250, 250)
  ok(e.getState().selection)
  h.fingerTap(kit.css(1500, 900))
  eq(e.getState().selection, null)
})
