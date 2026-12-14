// 실시간 연결 (16.6): 교사 엔진과 학생 엔진을 메모리 저장소 하나에 붙여, 층·함께보기·자리 내보내기를 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, flush } from './engine-kit.js'
import { followRect, clampView } from '../../src/board/view/viewport.js'
import { parseAt } from '../../src/board/engine/liveSync.js'

const eq = assert.deepStrictEqual
const ok = assert.ok
const PDF5 = '{"k":"p","t":"교재","n":5,"o":2,"z":[1920,1080]}'
const WB = (n) => `{"k":"w","t":"화이트보드 ${n}","o":${n}}`
const viewOf = (kit) => ({ ...kit.handlers.getView() })
const st = (kit) => kit.engine.getState()
const following = (kit) => kit.engine.getDebugStats().following
// 교사가 내보낸 사각형을 그 학생 화면에 놓은 보기
const followed = (room, kit) => followRect(kit.renderer.stage, parseAt(room.live.get('at')).rect)

async function setup(options) {
  const room = makeRoom(options)
  room.mats.set('m2', PDF5)
  const t = room.teacher()
  await flush()
  const s = room.student('s1', { stage: [1000, 700] })
  await flush()
  return { room, t, s }
}

test('1. 층: 학생은 교사 필기를 보고, 학생 필기는 교사와 다른 학생에게 보이지 않는다', async () => {
  const { room, t, s } = await setup()
  eq([st(t).role, st(s).role, st(s).canWrite, st(s).follow, st(s).allowInk], ['teacher', 'student', true, true, true])
  eq([st(t).connected, st(t).unsaved], [true, false])
  t.draw([[500, 300], [600, 320], [700, 300]])
  eq(s.renderer.args.getStrokes().length, 1, '학생이 교사 필기를 본다')
  eq(s.draw([[100, 100], [200, 200]]), true)
  eq([s.myLayer().size, t.layer().size, t.renderer.args.getStrokes().length], [1, 1, 1], '학생 필기는 자기 층에만')
  const s2 = room.student('s2')
  await flush()
  eq(s2.renderer.args.getStrokes().length, 1, '다른 학생에게는 교사 필기만')
  s2.draw([[300, 300], [400, 400]])
  eq([s.renderer.args.getStrokes().length, s2.renderer.args.getStrokes().length], [2, 2])

  // 학생의 지우개·My·All은 교사 필기를 건드리지 않는다. All 지우기는 학생에게 없다
  s.engine.setTool('eraser')
  s.draw([[600, 250], [600, 400]])
  s.engine.clearAll()
  eq([t.layer().size, s.myLayer().size], [1, 1])
  s.engine.clearMine()
  eq([t.layer().size, s.myLayer().size, st(s).canUndo], [1, 0, true])
  // 학생은 자료를 더하지도 고르지도, 회전하지도 못한다
  eq(s.engine.addWhiteboard(), null)
  s.engine.selectMaterial('m2')
  s.engine.setFollow(false)
  eq([st(s).materialId, room.live.get('follow')], ['m1', true])
  await assert.rejects(s.engine.addPdfFile({ name: 'a.pdf', pages: [] }))
})

test('2. 함께보기: 자료·페이지·보기를 따르고, 보기는 0.25초에 한 번 + 마지막 값으로 나간다', async () => {
  const { room, t, s } = await setup()
  eq([viewOf(s), following(s)], [followed(room, s), true], '들어오자마자 교사 사각형')
  t.engine.selectMaterial('m2')
  eq([st(s).materialId, st(s).page.status, st(s).pageCount], ['m2', 'nofile', 5])
  t.engine.goToPage(3)
  eq([st(s).pageIndex, room.live.get('at').split(' ')[0]], [3, 'm2/p004'])
  eq(viewOf(s), followed(room, s))
  eq(st(s).zoom.seq, 0, '따라보기로 바뀐 배율에는 NN%를 띄우지 않는다')
  // 함께보기 중인 학생은 스스로 페이지를 넘기지 못한다
  s.engine.nextPage()
  s.engine.goToPage(0)
  eq(st(s).pageIndex, 3)

  // 교사가 확대를 이어 하면: 그동안 한 번도 더 쓰지 않고(방금 썼다), 0.25초 뒤에 마지막 값 하나가 나간다
  const writes = []
  const off = room.live.subscribe((key, value) => key === 'at' && writes.push(value))
  await flush()
  writes.length = 0
  t.engine.zoomIn()
  t.engine.zoomIn()
  t.engine.zoomIn()
  eq(writes.length, 0)
  room.tick(250)
  eq(writes.length, 1)
  eq([t.seen().join(), viewOf(s)], [writes[0].split(' ')[1], followed(room, s)])
  // 쉬었다가 움직이면 바로 나가고, 화면 크기가 바뀌어도 나간다
  room.tick(1000)
  t.engine.zoomOut()
  eq(writes.length, 2)
  room.tick(1000)
  t.renderer.resize(1200, 700)
  eq([writes.length, writes[2].split(' ')[1]], [3, t.seen().join()])
  // 학생 화면 크기가 바뀌어도 교사 사각형을 다시 놓는다 (다시 맞추거나 한계 안으로 넣지 않는다)
  s.renderer.resize(700, 900)
  s.engine.fit()
  eq([viewOf(s), following(s)], [followed(room, s), true])
  off()
})

test('3. 학생의 펜이 닿아 있는 동안 온 보기 변화는 뗀 뒤에, 자리 변화는 쓰던 선을 확정하고 바로', async () => {
  const { room, t, s } = await setup()
  t.engine.selectMaterial('m2')
  const before = viewOf(s)
  s.down(500, 300)
  s.move([[600, 320], [700, 300]])
  t.engine.zoomIn()
  room.tick(300)
  eq(viewOf(s), before, '펜 밑의 판이 움직이지 않는다')
  s.up()
  eq([viewOf(s), s.myLayer('m2', 'p001').size], [followed(room, s), 1], '뗀 뒤에 가장 나중 것을 적용한다')

  // 페이지가 바뀌면: 쓰던 선은 떠나는 페이지에 확정되고 바로 옮긴다
  s.down(500, 500)
  s.move([[600, 520]])
  t.engine.goToPage(1)
  eq([st(s).pageIndex, s.myLayer('m2', 'p001').size, s.myLayer('m2', 'p002').size], [1, 2, 0])
  s.move([[700, 500]])
  s.up()
  eq([s.myLayer('m2', 'p001').size, s.myLayer('m2', 'p002').size, s.input.busy], [2, 0, false])
  // 편집 중이면 저장하고 옮긴다
  s.engine.setTool('memo')
  s.tap(900, 500)
  s.editor.type('메모')
  t.engine.goToPage(2)
  eq([st(s).pageIndex, st(s).editing, s.myLayer('m2', 'p002').size], [2, null, 1])
})

test('4. 학생이 손가락·확대 버튼으로 움직이면 따라보기에서 나오고, 교사가 움직이면 돌아온다', async () => {
  const { room, t, s } = await setup()
  const stage = s.renderer.stage
  s.handlers.gestureStart()
  eq([following(s), viewOf(s)], [false, clampView(followed(room, s), stage)], '나올 때 한계 안으로 한 번 넣는다')
  const v = viewOf(s)
  s.handlers.setView({ s: v.s * 2, tx: v.tx - 100, ty: v.ty }, { source: 'gesture' })
  // 제스처 도중에 온 교사의 보기 변화는 미뤘다가 손을 뗄 때 적용한다
  t.engine.zoomIn()
  room.tick(300)
  eq([following(s), viewOf(s).s], [false, v.s * 2])
  s.handlers.gestureEnd()
  eq([following(s), viewOf(s), st(s).follow], [true, followed(room, s), true])

  s.engine.zoomIn()
  eq([following(s), st(s).follow], [false, true], '확대 버튼으로도 나온다. 표시(State.follow)는 그대로')
  const free = viewOf(s)
  room.tick(1000)
  t.engine.zoomOut()
  eq([following(s), viewOf(s)], [true, followed(room, s)])
  ok(viewOf(s).s !== free.s)
  // 손바닥으로 본 제스처를 되돌리면 다시 따라본다
  s.handlers.gestureStart()
  s.handlers.setView(free, { source: 'gesture' })
  s.handlers.setView(viewOf(s), { source: 'revert' })
  s.handlers.gestureEnd()
  eq([following(s), viewOf(s)], [true, followed(room, s)])
})

test('5. 함께보기를 끄면 학생이 페이지를 넘기고, 선생님이 자료를 바꿔도 따라가지 않는다. 다시 켜면 돌아온다', async () => {
  const { room, t, s } = await setup()
  t.engine.selectMaterial('m2')
  t.engine.goToPage(1)
  const at = room.live.get('at')
  const kept = viewOf(s)
  t.engine.setFollow(false)
  eq([st(t).follow, st(s).follow, following(s), viewOf(s)], [false, false, false, kept], '꺼지는 순간에는 보던 자리 그대로')
  s.engine.goToPage(4)
  eq(st(s).pageIndex, 4)
  // 꺼져 있어도 교사의 보기는 나간다(TV가 따른다: 21.2). 학생은 보기도 페이지도 따르지 않는다
  room.tick(1000)
  const mine = viewOf(s)
  t.engine.zoomIn()
  room.tick(1000)
  eq([room.live.get('at') !== at, room.live.get('at').split(' ')[1], viewOf(s), st(s).pageIndex], [true, t.seen().join(), mine, 4])
  t.engine.goToPage(2)
  eq([room.live.get('at').split(' ')[0], st(s).pageIndex], ['m2/p003', 4])
  // 교사가 자료를 바꿔도 학생은 제자리에 있다 (2026-12-14: 화면 공유를 끄면 통제를 다 놓는다)
  t.engine.selectMaterial('m1')
  eq([st(s).materialId, st(s).pageIndex, following(s)], ['m2', 4, false])
  t.engine.selectMaterial('m2')
  eq([st(s).materialId, st(s).pageIndex], ['m2', 4])
  s.engine.goToPage(0)
  t.engine.setFollow(true)
  eq([st(s).follow, st(s).pageIndex, following(s), viewOf(s)], [true, 2, true, followed(room, s)])
  // 교사에게 setAllowInk, 학생 상태에 반영
  t.engine.setAllowInk(false)
  eq([st(t).allowInk, st(t).canWrite, st(s).allowInk, st(s).canWrite], [false, true, false, false])
})

test('6. 아직 목록에 없는 자료를 가리키면 그 자료가 올 때까지 기다렸다 옮긴다', async () => {
  const room = makeRoom()
  room.live.set('at', 'm7/p001 0,0,960,540')
  const s = room.student('s1')
  await flush()
  eq([st(s).materialId, following(s)], ['m1', false], '모르는 자료: 첫 자료에서 기다린다')
  room.mats.set('m7', WB(7))
  eq([st(s).materialId, st(s).materials.length, following(s)], ['m7', 2, true])
  eq(viewOf(s), followRect(s.renderer.stage, { x: 0, y: 0, w: 960, h: 540 }))
  // 교사가 새 자료를 더하면 목록과 자리가 차례로 온다
  const t = room.teacher()
  await flush()
  eq(st(t).materialId, 'm7', '저장된 자리로 간다')
  eq(t.engine.addWhiteboard(), 'm8')
  eq([room.mats.get('m8'), st(s).materialId], ['{"k":"w","t":"화이트보드 3","o":8}', 'm8'])
})

test('7. 교사 엔진은 저장된 자리로 간 뒤에야 내보낸다 (m1/p001로 덮어쓰지 않는다). destroy 뒤에는 쓰지 않는다', async () => {
  const room = makeRoom()
  room.mats.set('m2', PDF5)
  const saved = 'm2/p003 10,20,300,200'
  room.live.set('at', saved)
  const writes = []
  room.live.subscribe((key, value) => key === 'at' && writes.push(value))
  await flush()
  writes.length = 0
  const t = room.teacher({ stage: null })
  await flush()
  eq([st(t).materialId, st(t).pageIndex, room.live.get('at'), writes], ['m2', 2, saved, []])
  t.renderer.resize(1620, 790)
  eq(writes.length, 1)
  eq([writes[0].split(' ')[0], writes[0].split(' ')[1]], ['m2/p003', t.seen().join()])

  // 함께보기가 꺼져 있고 자리가 그대로면 아무것도 쓰지 않는다
  t.engine.destroy()
  room.live.set('follow', false)
  writes.length = 0
  const t2 = room.teacher()
  await flush()
  eq([st(t2).pageIndex, writes], [2, []])
  // destroy 뒤에는 어떤 쓰기도 하지 않는다 (StrictMode가 엔진을 두 번 만든다)
  t2.engine.goToPage(4)
  eq(writes.length, 1)
  t2.down(500, 500)
  t2.engine.destroy()
  t2.handlers.strokeEnd(null)
  t2.engine.goToPage(0)
  t2.engine.setFollow(true)
  room.tick(5000)
  eq([writes.length, room.live.get('follow'), t2.layer('m2', 'p005').size], [1, false, 0])
  // 자료가 하나도 없는 방에 온 교사 엔진은 화이트보드 m1을 쓴다
  const empty = makeRoom({ mats: false })
  const t3 = empty.teacher()
  eq([empty.mats.get('m1'), st(t3).materialId], ['{"k":"w","t":"화이트보드","o":1}', 'm1'])
})
