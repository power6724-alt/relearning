// 판서 엔진 시험 1: 선 긋기, 지우개, 되돌리기 (docs/board-design.md 4·6장, 8.5).
// 가짜 부품을 끼운 엔진(engine-kit.js)에 입력 콜백을 직접 불러 넣고, 저장소와 그리는 쪽에 간 호출을 확인한다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { makeKit, makePdfFile, flush } from './engine-kit.js'
import { GRID, GRID_W, GRID_H, INK } from '../../src/board/config.js'
import { strokeFromData, createStroke } from '../../src/board/ink/stroke.js'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'
import { layoutPage, contentBounds } from '../../src/board/view/layout.js'
import { fitRect, fitPadding, clampView } from '../../src/board/view/viewport.js'

let checks = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  checks++
}
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
after(() => console.log(`engine-ink: 확인 ${checks}건`))

const strokesOf = (layer) => layer.entries().map(([id, data]) => strokeFromData(id, data))
const firstPoint = (s) => [s.pts[0], s.pts[1]]
const lastPoint = (s) => [s.pts[(s.n - 1) * 3], s.pts[(s.n - 1) * 3 + 1]]
// 조절점 한도를 넘기기 좋은 지그재그 (판 좌표)
const zigzag = (count, x0 = 300, y0 = 300) => Array.from({ length: count }, (_, i) => [x0 + i * 12, y0 + (i % 2) * 40])

async function ready(options) {
  const kit = makeKit(options)
  await flush() // 층의 처음 묶음이 와야 쓸 수 있다
  return kit
}

test('1. 펜으로 선 하나: 저장소에 한 줄, 숫자 그대로, 기록 한 칸, 그리는 쪽 호출 순서', async () => {
  const kit = await ready()
  const from = kit.calls.length
  eq(kit.down(500, 300, { p: 0.4 }), true)
  kit.move([
    [520, 310],
    [560, 330],
    [600, 300],
  ])
  kit.up([640, 280])

  const entries = kit.layer().entries()
  eq(entries.length, 1)
  const stroke = strokeFromData(entries[0][0], entries[0][1])
  eq(stroke, kit.last('keepOnLive'), '화면에 남긴 선 = 저장한 글자열을 푼 선')
  eq(firstPoint(stroke), [500 * GRID, 300 * GRID])
  eq(lastPoint(stroke), [640 * GRID, 280 * GRID])
  eq([stroke.kind, stroke.color, stroke.width, stroke.dash, stroke.pressure], ['p', 0x2e3542, 48, 0, true])
  eq(kit.renderer.args.getStrokes(), [stroke], '그리는 쪽이 읽는 목록')

  eq(kit.names(from), ['setHold', 'setLive', 'setLive', 'keepOnLive', 'inkChanged', 'setLive', 'setHold'])
  const seq = kit.calls.slice(from)
  eq(seq[0][1], { pen: true, gesture: false })
  eq(seq[6][1], { pen: false, gesture: false })
  eq(seq[5][1], [], '쓰는 중인 선은 keepOnLive 뒤에 지운다')
  eq(seq[4][1].added, [stroke])
  // 쓰는 중인 선: [확정된 조절점…, 지금 펜 위치], 선 ID는 시작할 때 만든 것
  const live = seq[2][1][0]
  eq(live.id, stroke.id)
  eq([live.shape.kind, live.shape.color, live.shape.width, live.shape.pressure], ['p', 0x2e3542, 48, true])
  eq(live.shape.pts.length, live.shape.n * 3)
  eq(live.shape.pts.slice(-3, -1), [600 * GRID, 300 * GRID])
  eq(seq[1][1][0].shape.n, 1, '펜을 대면 바로 점 하나가 보인다')

  const s = kit.engine.getState()
  eq([s.canUndo, s.canRedo, s.hasInk], [true, false, true])
  kit.engine.undo()
  eq(kit.layer().size, 0)
  eq([kit.engine.getState().canUndo, kit.engine.getState().canRedo, kit.engine.getState().hasInk], [false, true, false])
  kit.engine.redo()
  eq(kit.layer().entries(), entries, '다시하기는 같은 ID로 되살린다')
})

test('2. 필압은 펜으로 쓰는 펜 선에만', async () => {
  const kit = await ready()
  const line = [
    [400, 400],
    [450, 420],
    [500, 400],
  ]
  kit.draw(line, { pointerType: 'pen', p: 0.4 })
  kit.draw(line, { pointerType: 'mouse', p: 0.4 })
  kit.engine.setTool('highlighter')
  kit.draw(line, { pointerType: 'pen', p: 0.4 })
  const [pen, mouse, hi] = strokesOf(kit.layer())
  eq([pen.kind, pen.pressure], ['p', true])
  eq(pen.pts[2], Math.round(0.4 * INK.pressureGain * 63) / 63, '필압 × 1.3을 64단계로')
  eq([mouse.kind, mouse.pressure, mouse.pts[2]], ['p', false, 0.5])
  eq([hi.kind, hi.pressure, hi.pts[2], hi.color, hi.width], ['h', false, 0.5, 0xff971e, 320])
  ok(pen.id < mouse.id && mouse.id < hi.id, '선 ID는 쓴 순서대로')
})

test('3. 판 밖에서 시작하면 받지 않고, 판 밖으로 나간 점은 가장자리로 자른다', async () => {
  const kit = await ready()
  const from = kit.calls.length
  eq(kit.draw([[-10, 500], [100, 500]]), false)
  eq(kit.draw([[500, 1085], [500, 900]]), false)
  eq(kit.calls.length, from, '그리는 쪽에 아무것도 가지 않는다')
  eq(kit.layer().size, 0)
  eq(kit.engine.getState().canUndo, false)

  kit.down(1900, 1060)
  kit.move([
    [2000, 1070],
    [2100, 1200],
  ])
  kit.up([-50, -50])
  const [stroke] = strokesOf(kit.layer())
  for (let i = 0; i < stroke.n; i++) {
    ok(stroke.pts[i * 3] >= 0 && stroke.pts[i * 3] <= GRID_W && stroke.pts[i * 3 + 1] >= 0 && stroke.pts[i * 3 + 1] <= GRID_H)
  }
  eq(lastPoint(stroke), [0, 0])
  ok(stroke.pts.includes(GRID_W) && stroke.pts.includes(GRID_H), '오른쪽 아래 구석에 닿았다')
})

test('4. 조절점 한도에서 선을 나눈다: 이어진 여러 선, 기록은 한 칸', async () => {
  const kit = await ready({ maxControlPoints: 8 })
  const from = kit.calls.length
  kit.draw(zigzag(60), { pointerType: 'mouse' })
  const entries = kit.layer().entries()
  const strokes = strokesOf(kit.layer())
  ok(strokes.length >= 4, `여러 조각으로 나뉘었다 (${strokes.length})`)
  for (let i = 0; i < strokes.length; i++) {
    ok(strokes[i].n <= 10, '조각의 조절점 수는 한도 + 2 이하')
    if (i > 0) eq(firstPoint(strokes[i]), lastPoint(strokes[i - 1]), '다음 조각은 앞 조각이 끝난 자리에서 시작한다')
  }
  eq(firstPoint(strokes[0]), [300 * GRID, 300 * GRID])
  eq(lastPoint(strokes.at(-1)), [(300 + 59 * 12) * GRID, 340 * GRID])
  const names = kit.names(from)
  eq(names.filter((n) => n === 'inkChanged').length, strokes.length)
  eq(names.filter((n) => n === 'keepOnLive').length, strokes.length)
  eq(names.filter((n) => n === 'setHold').length, 2)

  kit.engine.undo()
  eq(kit.layer().size, 0, '되돌리기 한 번에 모든 조각이 사라진다')
  eq(kit.engine.getState().canUndo, false)
  kit.engine.redo()
  eq(kit.layer().entries(), entries, '다시하기: 같은 ID, 같은 글자열')

  // 진짜 한도(400)로도 선 하나가 저장 형식의 길이 상한을 넘지 않는다
  const big = await ready()
  big.down(100, 100, { pointerType: 'mouse' })
  for (let k = 0; k < 10; k++) big.move(zigzag(90, 100 + k * 3, 100 + k * 50))
  big.up()
  const pieces = strokesOf(big.layer())
  ok(pieces.length >= 2 && pieces.every((p) => p !== null && p.n <= INK.maxControlPoints + 2), `조각 ${pieces.length}개`)
})

test('5. 취소: 막 시작한 선은 버리고, 충분히 쓴 선은 살린다', async () => {
  const kit = await ready({ maxControlPoints: 8 })
  // 짧은 pointercancel: 이미 나뉘어 들어간 조각까지 뺀다. 기록에는 남지 않는다
  kit.down(300, 300)
  kit.move(zigzag(40))
  ok(kit.layer().size >= 2, '나뉜 조각이 이미 저장소에 있다')
  kit.cancel('pointercancel', { ms: 50, px: 3 })
  eq(kit.layer().size, 0)
  eq(kit.engine.getState().canUndo, false)
  eq(kit.last('setLive'), [])
  eq(kit.last('setHold'), { pen: false, gesture: false })

  kit.down(300, 300)
  kit.move([[320, 300]])
  kit.cancel('lost', { ms: 40, px: 2 })
  eq(kit.layer().size, 0, "'lost'도 같은 규칙")

  // 오래 썼거나(150ms 넘음) 길게 그은(8px 넘음) 선은 살린다
  kit.down(300, 300)
  kit.move([[340, 300]])
  kit.cancel('pointercancel', { ms: 151, px: 3 })
  eq(kit.layer().size, 1)
  kit.down(300, 400)
  kit.move([[340, 400]])
  kit.cancel('lost', { ms: 10, px: 9 })
  eq(kit.layer().size, 2)
  eq(kit.engine.getState().canUndo, true)
  eq(kit.last('setLive'), [])

  // 두 번째 손가락: 얼마나 썼든 버린다
  kit.down(300, 500)
  kit.move([[400, 500]])
  kit.cancel('second-finger', { ms: 900, px: 300 })
  eq(kit.layer().size, 2)
  kit.engine.undo()
  kit.engine.undo()
  eq([kit.layer().size, kit.engine.getState().canUndo], [0, false], '살린 선마다 기록 한 칸')
})

test('6. 지우개: 가로지른 선은 통째로, 한 번 끈 것은 기록 한 칸, 톡 누르기, 작은 선', async () => {
  const kit = await ready()
  const mouse = { pointerType: 'mouse' }
  kit.draw([[400, 300], [800, 300]], mouse) // A
  kit.draw([[400, 400], [800, 400]], mouse) // B
  kit.draw([[603, 250], [603, 450]], mouse) // C: 지우개가 지나갈 길(x = 600) 옆 3 bu. 굵기 1.5라 닿지 않는다
  kit.draw([[1000, 600]], mouse) // D: 톡 찍은 점
  const before = kit.layer().entries()
  eq(before.length, 4)
  const [a, b, c, d] = before.map(([id]) => id)

  kit.engine.setTool('eraser')
  const from = kit.calls.length
  eq(kit.down(600, 250), true)
  kit.move([[600, 350]])
  eq(kit.layer().entries().map(([id]) => id), [b, c, d], '닿는 순간 바로 지운다')
  kit.move([[600, 450]])
  kit.up()
  eq(kit.layer().entries().map(([id]) => id), [c, d], '옆을 지나간 선은 남는다')
  ok(!kit.names(from).includes('setLive'), '지우개는 쓰는 중인 선을 만들지 않는다')
  kit.engine.undo()
  eq(kit.layer().entries(), before, '되돌리기 한 번에 둘 다, 같은 ID와 순서로')
  kit.engine.redo()
  eq(kit.layer().size, 2)
  kit.engine.undo()

  // 톡 누르기: 화면에서 6px 안의 선을 지운다 (지금 배율에서 약 8 bu)
  const s = kit.handlers.getView().s
  const reach = INK.tapEraserRadiusPx / s
  kit.down(603 + reach + 3, 350)
  kit.up()
  eq(kit.layer().size, 4, '닿는 거리 밖')
  kit.down(603 + reach - 2, 350)
  kit.up()
  eq(kit.layer().entries().map(([id]) => id), [a, b, d])
  kit.engine.undo()
  eq(kit.layer().entries(), before)

  // 점: 정확히 맞히지 않아도 허용값(굵기 × 2 = 3 bu) 안으로 지나가면 지운다. 긴 선 C는 3 bu 옆을 지나가도 남았다
  kit.down(990, 602.5)
  kit.move([[1010, 602.5]])
  kit.up()
  eq(kit.layer().entries().map(([id]) => id), [a, b, c])
  kit.engine.undo()

  // 아무것도 지우지 않은 접촉은 기록에 남지 않는다. 취소된 지우개는 지운 것을 유지한다
  kit.down(100, 900)
  kit.move([[200, 900]])
  kit.up()
  kit.engine.undo() // 남아 있는 기록(점 D를 그린 것)이 되돌려진다 = 빈 칸이 끼어 있지 않다
  eq(kit.layer().entries().map(([id]) => id), [a, b, c])
  kit.engine.redo()
  kit.down(600, 250)
  kit.move([[600, 350]])
  kit.cancel('pointercancel', { ms: 20, px: 2 })
  eq(kit.layer().entries().map(([id]) => id), [b, c, d])
  kit.engine.undo()
  eq(kit.layer().entries(), before)
})

test('7. 모두 지우기와 되돌리기. 빈 페이지에서는 기록을 만들지 않는다', async () => {
  const kit = await ready()
  kit.engine.clearMine()
  kit.engine.clearAll()
  eq(kit.engine.getState().canUndo, false)
  for (let i = 0; i < 5; i++) kit.draw([[300, 200 + i * 50], [700, 200 + i * 50]])
  // 앱이 읽지 못하는 글자열(새 버전이 쓴 선)도 모두 지우기에는 포함한다
  kit.store.apply([{ layer: kit.layer(), add: { zzzUnknown: '9x-unknown-format' } }])
  const before = kit.layer().entries()
  eq([before.length, kit.renderer.args.getStrokes().length], [6, 5])
  const from = kit.calls.length
  kit.engine.clearAll()
  eq(kit.layer().size, 0)
  eq(kit.names(from).filter((n) => n === 'inkChanged').length, 1, '한 번의 쓰기')
  eq(kit.engine.getState().hasInk, false)
  kit.engine.undo()
  eq(kit.layer().entries(), before)
  eq(kit.engine.getState().hasInk, true)
  kit.engine.clearMine()
  eq(kit.layer().size, 0)
  kit.engine.undo()
  kit.engine.undo()
  eq(kit.layer().size, 5, '지우기 한 칸 다음은 마지막에 그은 선')
})

test('9. 펜이 닿아 있는 동안에는 명령을 받지 않는다', async () => {
  const kit = await ready()
  await kit.engine.addPdfFile(makePdfFile('a.pdf', [{ width: 1920, height: 1080 }, { width: 1920, height: 1080 }]))
  await flush()
  kit.draw([[500, 300], [600, 300]])
  kit.down(500, 400)
  kit.move([[600, 400]])
  eq(kit.engine.isBusy(), true)
  const before = kit.engine.getState()
  const view = kit.handlers.getView()
  const e = kit.engine
  e.setTool('eraser')
  e.setPenOption('pen', { width: 10 })
  e.nextPage()
  e.goToPage(1)
  e.undo()
  e.clearAll()
  e.zoomIn()
  e.zoomOut()
  e.fit()
  e.rotatePage(1)
  e.selectMaterial('m1')
  eq(e.addWhiteboard(), null)
  eq(e.getState(), before)
  ok(e.getState() === before, '상태 묶음이 그대로다')
  eq(kit.handlers.getView(), view)
  eq(kit.layer('m2').size, 1)
  kit.up()
  eq(kit.layer('m2').size, 2)
  eq(e.isBusy(), false)
  e.setTool('eraser')
  eq(e.getState().tool, 'eraser')
})

test('14. 저장소가 쓰기를 거절하면 그 기록 칸을 빼고 알린다', async () => {
  const real = createMemoryStore()
  let deny = false
  const store = {
    layer: real.layer,
    props: real.props,
    apply(ops) {
      const done = real.apply(ops)
      return deny ? done.then(() => Promise.reject(new Error('PERMISSION_DENIED'))) : done
    },
  }
  const kit = await ready({ store })
  deny = true
  kit.draw([[500, 300], [600, 300]])
  eq(kit.engine.getState().canUndo, true, '거절은 나중에 온다')
  await flush()
  let s = kit.engine.getState()
  eq([s.canUndo, s.canRedo], [false, false])
  eq([s.notice.kind, s.notice.message], ['error', '저장하지 못했어요. 다시 시도해 주세요.'])
  const firstId = s.notice.id

  deny = false
  kit.draw([[500, 400], [600, 400]])
  await flush()
  eq(kit.engine.getState().canUndo, true)
  deny = true
  kit.engine.undo()
  eq(kit.engine.getState().canRedo, true)
  await flush()
  s = kit.engine.getState()
  eq([s.canUndo, s.canRedo], [false, false], '되돌리기가 거절되면 그 칸은 두 목록에서 빠진다')
  ok(s.notice.id > firstId, '알림 번호는 늘어난다')
  kit.engine.dismissNotice(firstId)
  ok(kit.engine.getState().notice !== null, '번호가 다르면 닫지 않는다')
  kit.engine.dismissNotice(s.notice.id)
  eq(kit.engine.getState().notice, null)
})

// (실시간 연결 16.6에서 일부러 바꾼 것: 펜은 층의 처음 묶음을 기다리지 않는다. 지우개·되돌리기는 기다린다)
test('16. 층의 처음 묶음이 오기 전에도 펜은 쓸 수 있고, 온 뒤에는 있던 필기까지 화면에 맞춘다', async () => {
  const store = createMemoryStore()
  // 카드 왼쪽 바깥에 미리 있던 필기 (m2 = 곧 더할 PDF의 1쪽)
  const style = { kind: 'p', color: 0x2e3542, width: 48, dash: 0, pressure: false }
  const old = createStroke('-OldStroke0000000001', style, [50 * GRID, 500 * GRID, 0.5, 60 * GRID, 560 * GRID, 0.5], 2)
  store.apply([{ layer: store.layer({ material: 'm2', page: 'p001', kind: 't' }), add: { [old.id]: old.data } }])

  const kit = makeKit({ store })
  kit.engine.setTool('eraser')
  eq(kit.draw([[500, 300], [600, 300]]), false, '지우개는 처음 묶음을 받기 전에 쓰지 못한다')
  kit.engine.setTool('pen')
  eq(kit.draw([[500, 300], [600, 300]]), true, '펜은 처음 묶음을 받기 전에도 쓴다')
  eq(kit.layer().size, 1)
  await flush()
  eq(kit.draw([[500, 300], [600, 300]]), true)

  await kit.engine.addPdfFile(makePdfFile('a.pdf', [{ width: 1920, height: 1080 }]))
  await flush()
  const strokes = kit.renderer.args.getStrokes()
  eq(strokes.map((s) => s.id), [old.id])
  const layout = layoutPage(16 / 9)
  const stage = kit.renderer.stage
  const want = clampView(fitRect(stage, contentBounds(layout, strokes), fitPadding('right')), stage)
  eq({ ...kit.handlers.getView() }, want)
  ok(want.s < 790 / 666.75 - 0.05, '카드만 맞춘 것보다 작은 배율')
  ok(50 * want.s + want.tx >= 0, '있던 필기가 화면 안에 있다')
  eq(kit.engine.getDebugStats().autoFit, true)
  eq(kit.engine.getState().hasInk, true, '첫 자료에 쓴 것이 남아 있다')
})
