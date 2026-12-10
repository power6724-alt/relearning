// 실시간 연결 (16.6): 필기 허용(canWrite), 파일 없는 PDF 자료와 파일 붙이기, 자료 목록에 올리기, 판서 연습은 그대로.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, makeKit, makePdfFile, deferred, flush } from './engine-kit.js'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'
import { layoutPage } from '../../src/board/view/layout.js'
import { idTime } from '../../src/board/ink/ids.js'
import { parseEntry } from '../../src/board/engine/materials.js'

const eq = assert.deepStrictEqual
const ok = assert.ok
const st = (kit) => kit.engine.getState()
const LOCKED = '선생님이 필기를 잠갔어요'
const savedTool = (kit) => JSON.parse(kit.sessionStorage.getItem('relearning:board:tools') ?? '{}').tool

async function withStudent(options) {
  const room = makeRoom(options)
  const s = room.student('s1')
  await flush()
  return { room, s }
}

test('1. 필기 허용을 끄면 엔진이 모든 바꾸는 명령과 접촉을 받지 않고, 켜면 쓰던 도구로 돌아온다', async () => {
  const { room, s } = await withStudent()
  s.draw([[100, 100], [200, 200]])
  s.engine.setTool('memo')
  s.tap(600, 400)
  s.editor.type('메모')
  s.editor.dispatch('keydown', { key: 'Escape' })
  s.engine.setTool('highlighter')
  eq([s.myLayer().size, st(s).tool, st(s).canUndo], [2, 'highlighter', true])

  // 쓰는 도중에 잠긴다: 그 선은 버린다 (확정하면 서버가 거절한다)
  s.down(300, 300)
  s.move([[350, 350], [400, 300]])
  room.live.set('allowInk', false)
  eq([st(s).canWrite, st(s).allowInk, st(s).tool, st(s).notice.message], [false, false, 'move', LOCKED])
  eq(s.last('setLive'), [])
  s.up()
  eq([s.myLayer().size, savedTool(s)], [2, 'highlighter'], '버린 선은 저장되지 않고, 강제로 바뀐 도구는 적어 두지 않는다')

  // 잠긴 동안: 도구·펜 설정·되돌리기·지우기·물건 고르기·편집·삭제·모양이 모두 듣지 않는다
  const frozen = st(s)
  s.engine.setTool('pen')
  s.engine.setPenOption('pen', { width: 6 })
  s.engine.undo()
  s.engine.redo()
  s.engine.clearMine()
  s.engine.setObjectStyle('memo', { color: '#D0ECFF' })
  s.tap(650, 450) // 메모 위를 펜으로 톡: 고르지 않는다 (화면 이동만 된다)
  s.engine.editSelection()
  s.engine.deleteSelection()
  eq(s.handlers.fingerGrab(s.css(650, 450)), false)
  s.handlers.fingerTap(s.css(900, 900))
  eq([s.myLayer().size, st(s).tool, st(s).pens, st(s).objectStyle, st(s).selection, st(s).editing, st(s).canUndo], [
    2,
    'move',
    frozen.pens,
    frozen.objectStyle,
    null,
    null,
    true,
  ])
  // 화면 이동과 확대는 된다
  const view = { ...s.handlers.getView() }
  s.down(900, 900)
  s.move([[850, 880], [800, 850]])
  s.up()
  ok(s.handlers.getView().tx !== view.tx)

  // 다시 켜면 쓰던 도구로 돌아가고, 되돌리기 기록도 남아 있다
  room.live.set('allowInk', true)
  eq([st(s).canWrite, st(s).tool], [true, 'highlighter'])
  s.engine.undo()
  eq(s.myLayer().size, 1)

  // 편집 창이 열린 채 잠기면: 저장하지 않고 닫는다
  s.engine.setTool('text')
  s.tap(300, 700)
  s.editor.type('쓰던 글')
  eq(st(s).editing.kind, 'text')
  room.live.set('allowInk', false)
  eq([st(s).editing, s.editor.style.display, s.myLayer().size, st(s).notice.message, st(s).tool], [null, 'none', 1, LOCKED, 'move'])
  room.live.set('allowInk', true)
  eq(st(s).tool, 'highlighter')
  // until(학생 쓰기가 허용되는 마지막 시각)이 지나도 잠긴다
  room.live.set('until', Date.now() - 1)
  eq(st(s).canWrite, false)
})

test('2. 잠긴 채로 들어온 학생은 화면 이동 도구로 시작하고, 잠긴 동안 온 거절은 조용히 처리한다', async () => {
  const closed = await withStudent({ allowInk: false })
  eq([st(closed.s).canWrite, st(closed.s).tool, st(closed.s).notice], [false, 'move', null])
  eq(closed.s.draw([[100, 100], [200, 200]]), true, '화면 이동으로 받는다')
  eq(closed.s.myLayer().size, 0)
  closed.room.live.set('allowInk', true)
  eq(st(closed.s).tool, 'pen')

  // 서버처럼 거절하는 저장소: 막 쓴 선이 거절되기 전에 필기가 잠겼다
  const room = makeRoom()
  const view = room.store.as({ role: 'student', self: 's1' })
  let deny = false
  const store = {
    ...view,
    apply(ops, options) {
      const done = view.apply(ops, options)
      return deny ? done.then(() => Promise.reject(new Error('PERMISSION_DENIED'))) : done
    },
  }
  const s = makeKit({ store, role: 'student', self: 's1', clock: room.clock })
  await flush()
  deny = true
  s.draw([[100, 100], [200, 200]])
  eq(st(s).canUndo, true)
  room.live.set('allowInk', false)
  await flush()
  eq([st(s).notice.message, st(s).canUndo], [LOCKED, false], '저장 실패 알림 없이 그 되돌리기 칸만 뺀다')
  // 쓸 수 있을 때의 거절은 알린다
  room.live.set('allowInk', true)
  s.draw([[100, 100], [200, 200]])
  await flush()
  eq(st(s).notice.kind, 'error')
})

test('3. 파일이 없는 PDF 자료: 목록의 크기로 놓고 펜을 받는다. attachPdfFile은 쪽수가 다르면 거절, 크기가 다르면 알린다', async () => {
  const room = makeRoom({ follow: false })
  room.mats.set('m2', '{"k":"p","t":"교재","n":3,"o":2,"z":[1000,1000],"zs":{"2":[2000,1000]},"b":1234,"x":"모르는 칸"}')
  room.live.set('at', 'm2/p001 0,0,1920,1080')
  const s = room.student('s1')
  await flush()
  eq([st(s).materialId, st(s).pageCount, st(s).page.status, st(s).materials[1].status], ['m2', 3, 'nofile', 'nofile'])
  eq(st(s).page.layout.card, layoutPage(1).card)
  eq(s.draw([[900, 500], [1000, 600]]), true, '크기를 아는 것으로 친다')
  eq(s.myLayer('m2', 'p001').size, 1)
  s.engine.goToPage(1)
  eq([st(s).page.status, st(s).page.layout.card], ['nofile', layoutPage(2).card])
  s.engine.goToPage(2)
  eq(st(s).page.layout.card, layoutPage(1).card)

  const pages3 = [{ width: 1000, height: 1000 }, { width: 2000, height: 1000 }, { width: 1000, height: 1000 }]
  eq(await s.engine.attachPdfFile('m2', makePdfFile('b.pdf', pages3.slice(0, 2), { size: 1234 })), false)
  ok(st(s).notice.message.includes('쪽수'))
  eq([st(s).page.status, st(s).materials[1].status], ['nofile', 'nofile'])
  eq(await s.engine.attachPdfFile('m1', makePdfFile('b.pdf', pages3)), false, '화이트보드에는 붙이지 않는다')

  eq(await s.engine.attachPdfFile('m2', makePdfFile('c.pdf', pages3, { size: 999 })), true)
  await flush()
  ok(st(s).notice.message.includes('다른 파일일 수 있어요'))
  eq([st(s).page.status, st(s).materials[1].status, s.pdf.docs.at(-1).name], ['loading', 'ready', 'c.pdf'])
  s.pageImages.ready(2)
  eq(st(s).page.status, 'ready')
  eq(await s.engine.attachPdfFile('m2', makePdfFile('d.pdf', pages3)), false, '이미 붙였다')

  // 같은 파일이면 조용히 붙는다. 학생은 자료 목록에 쓰지 않는다
  const s2 = room.student('s2')
  await flush()
  const before = room.mats.get('m2')
  eq(await s2.engine.attachPdfFile('m2', makePdfFile('same.pdf', pages3, { size: 1234 })), true)
  await flush()
  eq([st(s2).notice, room.mats.get('m2')], [null, before])
})

test('4. PDF 더하기(교사): 여는 동안은 내 목록에만 있고, 열리면 목록에 쓰고(z, 그 뒤 zs), 못 열면 아무것도 쓰지 않는다', async () => {
  const room = makeRoom()
  const t = room.teacher()
  const s = room.student('s1')
  await flush()
  const writes = []
  room.mats.subscribe((key, value) => writes.push([key, value]))
  await flush()
  writes.length = 0

  const gate = deferred()
  const pages = [{ width: 1920, height: 1080 }, { width: 1080, height: 1920 }, { width: 1920, height: 1080 }]
  const adding = t.engine.addPdfFile(makePdfFile('수업.pdf', pages, { gate, size: 4321 }))
  await flush()
  eq([st(t).materials.map((m) => [m.id, m.status]), st(s).materials.length, writes], [[['m1', 'ready'], ['m2', 'loading']], 1, []])
  gate.resolve()
  eq(await adding, 'm2')
  await flush()
  eq(writes.map((w) => w[0]), ['m2', 'm2'], '1쪽 크기를 알았을 때 한 번, 모든 쪽을 읽은 뒤 한 번')
  eq(writes[0][1], '{"k":"p","t":"수업","n":3,"o":2,"z":[1920,1080],"b":4321}')
  eq(writes[1][1], '{"k":"p","t":"수업","n":3,"o":2,"z":[1920,1080],"zs":{"2":[1080,1920]},"b":4321}')
  eq([...parseEntry(writes[1][1]).zs], [[1, { width: 1080, height: 1920 }]])
  eq([st(t).materialId, st(s).materialId, st(s).pageCount, st(s).page.status], ['m2', 'm2', 3, 'nofile'])
  t.engine.goToPage(1)
  eq([st(s).pageIndex, st(s).page.layout.card], [1, layoutPage(1080 / 1920).card], '학생 화면의 종이 자리가 교사와 같다')

  await assert.rejects(t.engine.addPdfFile(makePdfFile('bad.pdf', pages, { fail: '열 수 없는 파일' })))
  await flush()
  eq([writes.length, room.mats.get('m3'), st(t).materials.length], [2, undefined, 2])

  // 파일이 없는 PDF 자료로 가면 열려 있던 문서를 닫고(그 그림이 남의 종이에 그려지지 않게), 돌아오면 다시 연다
  room.mats.set('m5', '{"k":"p","t":"다른 교재","n":2,"o":5,"z":[1920,1080]}')
  t.engine.selectMaterial('m5')
  eq([st(t).page.status, t.pageImages.doc], ['nofile', null])
  t.engine.selectMaterial('m2')
  await flush()
  eq([t.pageImages.doc.name, st(t).pageIndex], ['수업.pdf', 1])

  // 새로고침한 교사: 그 자료는 파일이 없는 채로 열리고, 다음 자료 번호는 아는 번호 다음이다
  t.engine.destroy()
  const t2 = room.teacher()
  await flush()
  eq([st(t2).materialId, st(t2).pageIndex, st(t2).page.status, st(t2).canWrite], ['m2', 1, 'nofile', true])
  eq(t2.draw([[900, 500], [1000, 600]]), true)
  eq(t2.engine.addWhiteboard(), 'm6')
})

test('5. 판서 연습(solo)은 그대로: 상태의 처음 값, 자료 목록은 메모리 저장소의 doc에, 선 ID는 저장소의 시계로', async () => {
  const kit = makeKit()
  await flush()
  const s = st(kit)
  eq([s.role, s.follow, s.allowInk, s.canWrite, s.connected, s.unsaved], ['solo', false, true, true, true, false])
  eq(kit.store.doc('mats').all(), { m1: '{"k":"w","t":"화이트보드","o":1}' })
  kit.engine.setFollow(true)
  kit.engine.setAllowInk(false)
  eq([kit.store.doc('live').all(), st(kit).follow, st(kit).canWrite], [{}, false, true])
  eq(kit.engine.addWhiteboard(), 'm2')
  eq(kit.store.doc('mats').get('m2'), '{"k":"w","t":"화이트보드 2","o":2}')
  await kit.engine.addPdfFile(makePdfFile('a.pdf', [{ width: 1920, height: 1080 }, { width: 100, height: 100 }]))
  await flush()
  eq(kit.store.doc('mats').get('m3'), '{"k":"p","t":"a","n":2,"o":3,"z":[1920,1080]}', '판서 연습은 모든 쪽을 읽지 않는다 (zs 없음)')
  const list = st(kit).materials
  kit.store.doc('mats').set('m3', '{"k":"p","t":"a","n":2,"o":3,"z":[1920,1080],"zs":{"2":[100,100]}}')
  ok(st(kit).materials === list, '쪽 크기만 달라진 줄은 화면에 내주는 목록 객체를 바꾸지 않는다')
  eq(await kit.engine.attachPdfFile('m3', makePdfFile('b.pdf', [{}, {}])), false)

  // ids를 주지 않으면 저장소의 시계(store.now)로 선 ID를 만든다
  const store = { ...createMemoryStore(), now: () => 1_234_567_890_123 }
  const own = makeKit({ store, ownIds: false })
  await flush()
  own.draw([[100, 100], [200, 200]])
  eq(idTime(own.layer().entries()[0][0]), 1_234_567_890_123)
  assert.throws(() => makeKit({ role: 'student' }), TypeError)
  assert.throws(() => makeKit({ role: 'boss' }), TypeError)
})

test('6. 쓰기 전에 기다리는 것: 회전을 모르면 펜을 받지 않고, 층을 불러오기 전에는 펜만 받고, 앞뒤 쪽의 층을 미리 듣게 한다', async () => {
  const room = makeRoom({ follow: false })
  room.mats.set('m2', '{"k":"p","t":"교재","n":3,"o":2,"z":[1920,1080]}')
  room.live.set('at', 'm2/p002 0,0,1920,1080')
  const view = room.store.as({ role: 'student', self: 's1' })
  const gate = deferred()
  let ready = false
  const warm = []
  // 실시간 저장소처럼: 그 자료의 회전 값을 아직 받지 못했다
  const props = (ref) => {
    const real = view.props(ref)
    return ref.material !== 'm2' ? real : { ...real, whenReady: () => gate.promise, get ready() { return ready } }
  }
  const s = makeKit({ store: { ...view, props, keepWarm: (refs) => warm.push(refs) }, role: 'student', self: 's1', clock: room.clock })
  await flush()
  eq([st(s).pageIndex, st(s).page.status], [1, 'nofile'])
  eq(s.draw([[900, 500], [1000, 600]]), false, '회전을 모르면 페이지 크기를 모르는 것과 같다')
  ready = true
  gate.resolve()
  await flush()
  eq(s.draw([[900, 500], [1000, 600]]), true)
  const t = (page) => ({ material: 'm2', page, kind: 't' })
  const mine = (page) => ({ material: 'm2', page, kind: 's', owner: 's1' })
  const fb = (page) => ({ material: 'm2', page, kind: 'f', owner: 's1' }) // 받은 첨삭 층 (21.4)
  eq(warm.at(-1), [t('p003'), mine('p003'), fb('p003'), t('p001'), mine('p001'), fb('p001')])

  // 페이지를 넘기자마자(층의 처음 묶음이 오기 전): 펜은 받고, 지우개·되돌리기·지우기는 조용히 무시한다
  s.engine.goToPage(2)
  eq(warm.at(-1), [t('p002'), mine('p002'), fb('p002')])
  eq(s.draw([[900, 500], [1000, 600]]), true)
  s.engine.undo()
  s.engine.clearMine()
  s.engine.setTool('eraser')
  eq([s.draw([[900, 400], [950, 700]]), s.myLayer('m2', 'p003').size, st(s).canUndo], [false, 1, true])
  await flush()
  eq([s.draw([[900, 400], [950, 700]]), s.myLayer('m2', 'p003').size], [true, 0])
  s.engine.undo()
  eq(s.myLayer('m2', 'p003').size, 1)
})
