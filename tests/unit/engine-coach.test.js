// 첨삭 (21.4): 엔진 역할 'coach'는 그 학생의 첨삭 층(f/{self})에만 쓰고, 학생 화면은 받은 첨삭을 보기만 한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, makeKit, makeStorage, flush } from './engine-kit.js'
import { encodeObject } from '../../src/board/objects/objectCodec.js'

const eq = assert.deepStrictEqual
const st = (kit) => kit.engine.getState()
const BOOK = '{"k":"p","t":"교재","n":3,"o":2,"z":[1000,800]}'
const WHO = 'u10801'
const ref = (kind, owner, material = 'm1', page = 'p001') => (kind === 't' ? { material, page, kind } : { material, page, kind, owner })
const drawnIds = (kit) => kit.renderer.args.getStrokes().map((s) => s.id)

// 저장소에 가는 쓰기를 모두 적는 겉옷 (apply는 쓴 층의 종류까지 적는다)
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
      if (key === 'apply') {
        return (ops, options) => {
          for (const op of ops) writes.push(`apply:${op.layer.ref.kind}/${op.layer.ref.owner ?? ''}`)
          return base.apply(ops, options)
        }
      }
      if (key === 'doc') return (name) => wrap(base.doc(name), `doc.${name}`, ['set'])
      if (key === 'props') return (r) => wrap(base.props(r), 'props', ['set'])
      if (key === 'live') return wrap(base.live, 'live', ['publish', 'clear'])
      const value = base[key]
      return typeof value === 'function' ? value.bind(base) : value
    },
  })
  return { store, writes }
}

// 교사·학생 하나·그 학생을 첨삭하는 엔진. 첨삭 엔진의 저장소는 일부러 "모든 층에 쓸 수 있는" 보기로 준다:
// 학생 층을 건드리지 않는 것은 엔진이 지켜야 한다
async function coachRoom(more = {}) {
  const room = makeRoom()
  room.mats.set('m2', BOOK)
  const t = room.teacher()
  const a = room.student(WHO, { follow: false })
  await flush()
  const spy = spyStore(room.store.as({ role: 'solo' }))
  const c = makeKit({ store: spy.store, role: 'coach', self: WHO, clock: room.clock, ...more })
  await flush()
  const layer = (kind, material, page) => room.store.layer(ref(kind, WHO, material, page))
  return { room, t, a, c, spy, layer }
}

test('1. 학생: 받은 첨삭이 보이지만 지우개·모두 지우기·고르기가 닿지 않는다', async () => {
  const { a, c, layer } = await coachRoom()
  assert.ok(a.draw([[600, 600], [700, 620]]), '학생 선')
  assert.ok(c.draw([[300, 300], [400, 320]]), '첨삭 선')
  await flush()
  const fid = layer('f').entries()[0][0]
  assert.ok(drawnIds(a).includes(fid), '학생 화면에 첨삭 선이 그려진다')

  a.engine.setTool('eraser')
  a.draw([[350, 250], [350, 370]])
  a.engine.clearMine()
  await flush()
  eq([layer('f').size, layer('s').size], [1, 0], '첨삭은 그대로, 학생 자기 선만 지워진다')
  assert.ok(drawnIds(a).includes(fid))
  a.engine.undo()
  await flush()
  eq(layer('f').size, 1, '되돌리기도 첨삭에 닿지 않는다')

  // 첨삭 층의 메모는 학생이 고르지 못한다 (첨삭 화면에서는 고른다)
  const memo = encodeObject({ type: 'memo', x: 1000, y: 200, w: 200, h: 200, color: '#FFF59D', text: '잘했어요' })
  c.store.apply([{ layer: c.store.layer(ref('f', WHO)), add: { m_fb_1: memo } }])
  await flush()
  a.engine.setTool('move')
  a.tap(1100, 300)
  eq(st(a).selection, null)
  c.engine.setTool('move')
  c.tap(1100, 300)
  eq(st(c).selection?.id, 'm_fb_1')
})

test('2. 첨삭: f/{self}에만 쓰고, 학생 선은 지우지 못하며, 되돌리기·다시하기는 첨삭에만', async () => {
  const { room, a, c, spy, layer } = await coachRoom()
  eq([st(c).role, st(c).canWrite, st(c).follow], ['coach', true, false])
  assert.ok(a.draw([[500, 500], [600, 500]]), '학생 선')
  const sid = layer('s').entries()[0][0]
  room.live.set('allowInk', false) // 첨삭은 필기 허용과 상관없이 쓴다
  await flush()
  assert.ok(c.draw([[500, 500], [600, 500]]), '같은 자리의 첨삭 선')
  eq([layer('f').size, layer('t').size, layer('s').size], [1, 0, 1])

  c.engine.setTool('eraser')
  c.draw([[550, 450], [550, 550]])
  eq([layer('f').size, layer('s').size, layer('s').entries()[0][0]], [0, 1, sid], '지우개는 첨삭만 지운다')
  c.engine.undo()
  eq(layer('f').size, 1, '되돌리기')
  c.engine.redo()
  eq(layer('f').size, 0, '다시하기')
  c.engine.undo()
  c.engine.clearAll()
  c.engine.clearMine()
  eq([layer('f').size, layer('s').size], [0, 1], '모두 지우기도 첨삭 층만')

  // 학생의 메모는 고르지 못한다
  const memo = encodeObject({ type: 'memo', x: 1000, y: 200, w: 200, h: 200, color: '#FFF59D', text: '학생 메모' })
  a.store.apply([{ layer: a.myLayer(), add: { m_s_1: memo } }])
  await flush()
  c.engine.setTool('move')
  c.tap(1100, 300)
  eq(st(c).selection, null)

  // 자료·쪽 넘김은 이 기기에서만: live에 쓰지 않는다. 자료를 더하거나 돌리지 못한다
  const at = room.live.get('at')
  c.engine.selectMaterial('m2')
  c.engine.goToPage(2)
  c.engine.rotatePage(1)
  c.engine.zoomIn()
  eq([c.engine.addWhiteboard(), c.engine.addLink({ kind: 'youtube', url: 'https://youtu.be/abcdefghijk' })], [null, null])
  await assert.rejects(c.engine.addPdfFile({ size: 1 }))
  room.tick(1000)
  eq([st(c).materialId, st(c).pageIndex, room.live.get('at')], ['m2', 2, at])
  eq([...new Set(spy.writes)], [`apply:f/${WHO}`], 'apply는 첨삭 층에만, doc·props·live에는 쓰지 않는다')
})

test('3. 첨삭: start로 그 자리에서 열고, self가 없으면 만들지 않는다', async () => {
  const { room } = await coachRoom()
  assert.throws(() => makeKit({ store: room.store.as({ role: 'solo' }), role: 'coach' }), /self/)
  const c = makeKit({ store: room.store.as({ role: 'solo' }), role: 'coach', self: WHO, start: { material: 'm2', pageIndex: 2 } })
  await flush()
  eq([st(c).materialId, st(c).pageIndex], ['m2', 2])
  const d = makeKit({ store: room.store.as({ role: 'solo' }), role: 'coach', self: WHO, start: { material: 'm9', pageIndex: 0 } })
  eq([st(d).materialId, st(d).pageIndex], ['m1', 0], '모르는 자리면 첫 자료')
})

test('4. 첨삭: 저장해 둔 도구·설정은 읽기만 하고 쓰지 않으며, 모듈 전체의 필압·선 윤곽을 건드리지 않는다', async () => {
  const { room } = await coachRoom()
  const teacherKit = makeKit({ store: room.store.as({ role: 'solo' }), clock: room.clock })
  teacherKit.engine.setPenOption('pen', { color: '#123456' })
  const session = makeStorage(Object.fromEntries(teacherKit.sessionStorage.map))
  const local = makeStorage(Object.fromEntries(teacherKit.localStorage.map))
  const before = [JSON.stringify([...session.map]), JSON.stringify([...local.map])]
  const c = makeKit({ store: room.store.as({ role: 'solo' }), role: 'coach', self: WHO, sessionStorage: session, localStorage: local })
  await flush()
  eq(st(c).pens.pen.color, '#123456', '수업 화면의 펜 설정으로 시작한다')
  c.engine.setPenOption('pen', { color: '#654321' })
  c.engine.setTool('eraser')
  c.engine.setSetting('pressure', !st(c).settings.pressure)
  c.engine.setSetting('toolbarPosition', 'left')
  eq([JSON.stringify([...session.map]), JSON.stringify([...local.map])], before, '저장소에 쓰지 않는다')
  eq(c.cleared.count, 0, '선 윤곽 기억(모듈 전체)을 비우지 않는다')
})
