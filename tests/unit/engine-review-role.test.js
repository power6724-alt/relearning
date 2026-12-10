// 복습 보기 (20.4): 엔진 역할 'review'. 고른 층 하나만 보이고, 아무것도 쓰지 않으며, setShow로 층을 그 자리에서 바꾼다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, makeKit, flush } from './engine-kit.js'
import { encodeObject } from '../../src/board/objects/objectCodec.js'

const eq = assert.deepStrictEqual
const st = (kit) => kit.engine.getState()
const BOOK = '{"k":"p","t":"교재","n":3,"o":2,"z":[1000,800]}'

// 저장소에 가는 쓰기를 모두 적는 겉옷 (읽기는 그대로 넘긴다). 얼린 객체라 빈 객체를 겉에 두고 넘겨준다
function spyStore(base) {
  const writes = []
  const wrap = (obj, label, names) =>
    new Proxy({}, {
      has: (_, key) => key in obj,
      get(_, key) {
        if (names.includes(key)) {
          return (...args) => {
            writes.push(`${label}.${key}`)
            return obj[key](...args)
          }
        }
        const value = obj[key]
        return typeof value === 'function' ? value.bind(obj) : value
      },
    })
  const store = new Proxy({}, {
    has: (_, key) => key in base,
    get(_, key) {
      if (key === 'apply') return wrap(base, 'store', ['apply']).apply
      if (key === 'doc') return (name) => wrap(base.doc(name), `doc.${name}`, ['set'])
      if (key === 'props') return (ref) => wrap(base.props(ref), 'props', ['set'])
      if (key === 'live') return wrap(base.live, 'live', ['publish', 'clear'])
      const value = base[key]
      return typeof value === 'function' ? value.bind(base) : value
    },
  })
  return { store, writes }
}

// 교사 필기(m1 1쪽, m2 2쪽), 학생 둘의 필기(m1 1쪽)와 학생 하나의 메모가 있는 지난 수업
async function seededRoom() {
  const room = makeRoom()
  room.mats.set('m2', BOOK)
  const t = room.teacher()
  const a = room.student('u10801')
  const b = room.student('u10802')
  await flush()
  assert.ok(t.draw([[300, 300], [400, 320], [500, 340]]), '교사 선')
  assert.ok(a.draw([[600, 600], [700, 620]]), '학생 1 선')
  assert.ok(b.draw([[800, 700], [900, 720]]), '학생 2 선')
  const memo = encodeObject({ type: 'memo', x: 100, y: 100, w: 200, h: 200, color: '#FFF59D', text: '가나다' })
  a.store.apply([{ layer: a.myLayer(), add: { m_memo_1: memo } }])
  const id = (layer) => layer.entries()[0][0]
  const ids = { t: id(t.layer()), a: id(a.myLayer()), b: id(b.myLayer()) }
  // 교사가 m2 2쪽에 쓴 선 (같은 글자열을 그 층에 넣는다)
  room.store.apply([{ layer: room.store.layer({ material: 'm2', page: 'p002', kind: 't' }), add: { t_m2: t.layer().get(ids.t) } }])
  t.engine.destroy()
  a.engine.destroy()
  b.engine.destroy()
  await flush()
  return { room, ids }
}

const drawnIds = (kit) => kit.renderer.args.getStrokes().map((s) => s.id)
const objectIds = (kit) => kit.renderer.args.getObjects().map((o) => o.id)
const total = (store) =>
  ['t', 'u10801', 'u10802'].reduce((n, who) => {
    const ref = (material, page) => (who === 't' ? { material, page, kind: 't' } : { material, page, kind: 's', owner: who })
    return n + store.layer(ref('m1', 'p001')).size + store.layer(ref('m2', 'p002')).size
  }, 0)

test('1. 만들 때 show가 꼭 있어야 하고, 상태에 role·show가 나온다. 쓰기는 늘 거짓, 도구는 화면 이동', async () => {
  const { room } = await seededRoom()
  assert.throws(() => makeKit({ store: room.store, role: 'review' }), /show/)
  assert.throws(() => makeKit({ store: room.store, role: 'review', show: { kind: 's' } }), /show/)
  const v = makeKit({ store: room.store, role: 'review', show: { kind: 't' } })
  await flush()
  const s = st(v)
  eq([s.role, s.show, s.canWrite, s.allowInk, s.follow, s.tool], ['review', { kind: 't' }, false, false, false, 'move'])
})

test('2. 고른 층 하나만 그린다 (선과 물건 모두). setShow는 보기·쪽을 그대로 두고 층만 바꾼다', async () => {
  const { room, ids } = await seededRoom()
  const v = makeKit({ store: room.store, role: 'review', show: { kind: 't' } })
  await flush()
  eq(drawnIds(v), [ids.t])
  eq(objectIds(v), [])
  v.engine.zoomIn()
  const view = v.handlers.getView()
  eq(v.engine.setShow({ kind: 's', owner: 'u10801' }), true)
  await flush()
  eq(st(v).show, { kind: 's', owner: 'u10801' })
  eq(drawnIds(v), [ids.a])
  eq(objectIds(v), ['m_memo_1'])
  eq(v.handlers.getView(), view, '보기는 그대로')
  eq([st(v).materialId, st(v).pageIndex], ['m1', 0])
  eq(v.engine.setShow({ kind: 's', owner: 'u10802' }), true)
  await flush()
  eq(drawnIds(v), [ids.b])
  eq(objectIds(v), [])
  // 같은 층, 맞지 않는 값은 바꾸지 않는다
  eq(v.engine.setShow({ kind: 's', owner: 'u10802' }), false)
  eq(v.engine.setShow({ kind: 'x' }), false)
  eq(v.engine.setShow({ kind: 's', owner: 'a/b' }), false)
  eq(v.engine.setShow({ kind: 't' }), true)
  await flush()
  eq(drawnIds(v), [ids.t])
  // 복습 보기가 아닌 엔진에서는 아무 일도 하지 않는다
  const t = room.teacher()
  eq(t.engine.setShow({ kind: 's', owner: 'u10801' }), false)
})

test('3. 쓰는 길이 모두 막히고 저장소에는 아무것도 가지 않는다', async () => {
  const { room } = await seededRoom()
  const spy = spyStore(room.store)
  const v = makeKit({ store: spy.store, role: 'review', show: { kind: 't' } })
  await flush()
  const before = total(room.store)
  const e = v.engine
  e.setTool('pen')
  e.setPenOption('pen', { width: 3 })
  e.setObjectStyle('text', { size: 40 })
  eq(st(v).tool, 'move')
  e.undo()
  e.redo()
  e.clearMine()
  e.clearAll()
  e.rotatePage(1)
  e.deleteSelection()
  e.editSelection()
  eq(e.addWhiteboard(), null)
  eq(e.addLink({ kind: 'link', url: 'https://example.com' }), null)
  eq(e.addBook({ title: '교재', n: 3, z: [1000, 800], f: `${'A'.repeat(40)}/file_0123456789` }), null)
  eq(e.removeMaterial('m2'), false)
  eq(e.moveMaterial('m2', -1), false)
  await assert.rejects(e.addPdfFile({ name: 'x.pdf', pages: [{ width: 10, height: 10 }] }))
  e.setFollow(false)
  e.setAllowInk(false)
  // 손가락 톡(텍스트 도구였다면 새 물건)과 물건 잡기도 받지 않는다
  v.handlers.fingerTap(v.css(500, 500))
  eq(v.handlers.fingerGrab(v.css(150, 150)), false)
  e.selectMaterial('m2')
  e.rotatePage(1)
  await flush()
  eq(st(v).page.rotation, 0)
  eq(spy.writes, [])
  eq(total(room.store), before)
})

test('4. 펜을 대고 끌면 선 대신 화면이 움직인다 (S펜은 손가락처럼 이동)', async () => {
  const { room } = await seededRoom()
  const spy = spyStore(room.store)
  const v = makeKit({ store: spy.store, role: 'review', show: { kind: 's', owner: 'u10801' } })
  await flush()
  const before = total(room.store)
  const from = v.handlers.getView()
  eq(v.handlers.getDragMode('pen'), 'draw', '펜은 엔진이 받아')
  v.down(960, 540)
  v.move([[1000, 560], [1100, 600]])
  v.up()
  await flush()
  const to = v.handlers.getView()
  assert.notDeepEqual([to.tx, to.ty], [from.tx, from.ty], '화면이 움직였다')
  eq(spy.writes, [])
  eq(total(room.store), before)
  eq(v.names().includes('setLive') && v.calls.filter((c) => c[0] === 'setLive').some((c) => c[1].length > 0), false, '쓰는 중인 선도 없다')
})

test('5. 쪽 넘기기와 자료 고르기는 이 기기에서만 (live에 쓰지 않는다). 쪽마다 고른 층을 읽는다', async () => {
  const { room } = await seededRoom()
  const spy = spyStore(room.store)
  const v = makeKit({ store: spy.store, role: 'review', show: { kind: 't' } })
  await flush()
  v.engine.selectMaterial('m2')
  await flush()
  eq([st(v).materialId, st(v).pageIndex, st(v).pageCount], ['m2', 0, 3])
  eq(drawnIds(v), [])
  v.engine.nextPage()
  await flush()
  eq(st(v).pageIndex, 1)
  eq(drawnIds(v), ['t_m2'])
  v.engine.goToPage(2)
  v.engine.prevPage()
  await flush()
  eq(st(v).pageIndex, 1)
  // 다른 사람으로 바꿔도 같은 쪽에 머문다
  v.engine.setShow({ kind: 's', owner: 'u10801' })
  await flush()
  eq([st(v).materialId, st(v).pageIndex], ['m2', 1])
  eq(drawnIds(v), [])
  v.engine.selectMaterial('m1')
  await flush()
  eq(drawnIds(v).length, 1)
  eq(spy.writes, [])
  eq(room.live.get('at')?.material ?? 'm1', 'm1', '교사의 자리(live.at)는 그대로')
})

test('6. 학생을 고르면 그 학생 층 + 받은 첨삭(f)을 함께 그린다. 선생님을 고르면 첨삭은 보이지 않는다 (21.4)', async () => {
  const { room, ids } = await seededRoom()
  const fb = room.store.as({ role: 'solo' })
  const line = room.store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u10801' }).get(ids.a)
  const memo = encodeObject({ type: 'memo', x: 900, y: 100, w: 200, h: 200, color: '#FFF59D', text: '첨삭' })
  fb.apply([{ layer: fb.layer({ material: 'm1', page: 'p001', kind: 'f', owner: 'u10801' }), add: { f_line_1: line, m_fb_1: memo } }])
  const v = makeKit({ store: room.store, role: 'review', show: { kind: 's', owner: 'u10801' } })
  await flush()
  eq(drawnIds(v).sort(), [ids.a, 'f_line_1'].sort())
  eq(objectIds(v).sort(), ['m_fb_1', 'm_memo_1'])
  v.engine.setShow({ kind: 's', owner: 'u10802' })
  await flush()
  eq([drawnIds(v), objectIds(v)], [[ids.b], []], '다른 학생의 첨삭은 보이지 않는다')
  v.engine.setShow({ kind: 't' })
  await flush()
  eq([drawnIds(v), objectIds(v)], [[ids.t], []])
})
