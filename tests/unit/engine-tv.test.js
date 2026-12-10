// TV 화면 (21.2): liveSync의 'tv'(언제나 따르고 쓰지 않음), 교사는 함께보기가 꺼져도 보기를 내보냄, 엔진 역할 'tv',
// 그리고 모든 역할의 renderPageThumb (21.3).
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, makeKit, makeClock, makePdfFile, flush } from './engine-kit.js'
import { createLiveSync, parseAt } from '../../src/board/engine/liveSync.js'
import { followRect } from '../../src/board/view/viewport.js'
import { LIVE } from '../../src/board/config.js'

const eq = assert.deepStrictEqual
const st = (kit) => kit.engine.getState()
const viewOf = (kit) => kit.engine.getDebugStats().view
const PDF5 = '{"k":"p","t":"교재","n":5,"o":2,"z":[1000,800]}'

// liveSync에 줄 가짜 doc('live'): set을 모두 적는다
function fakeDoc(init) {
  const values = new Map(Object.entries(init))
  const subs = new Set()
  const sets = []
  return {
    sets,
    get: (key) => values.get(key),
    set(key, value) {
      sets.push([key, value])
      values.set(key, value)
      for (const fn of subs) fn(key, value)
      return Promise.resolve()
    },
    /** 다른 기기가 쓴 값이 온다 */
    remote(key, value) {
      values.set(key, value)
      for (const fn of subs) fn(key, value)
    },
    subscribe(fn) {
      subs.add(fn)
      return () => subs.delete(fn)
    },
  }
}

function fakeHost() {
  const host = {
    pos: { material: 'm1', pageIndex: 0 },
    rect: { x: 0, y: 0, w: 1920, h: 1080 },
    calls: [],
    position: () => ({ ...host.pos }),
    visibleRect: () => ({ ...host.rect }),
    hasMaterial: () => true,
    goTo(material, pageIndex) {
      host.calls.push(['goTo', material, pageIndex])
      host.pos = { material, pageIndex }
    },
    isBusy: () => false,
    followView: (rect) => host.calls.push(['follow', rect]),
    unfollowView: () => host.calls.push(['unfollow']),
    onFlags: (flags) => host.calls.push(['flags', flags]),
  }
  return host
}

// 저장소에 가는 쓰기를 모두 적는 겉옷 (engine-review-role.test.js와 같은 방법)
function spyStore(base) {
  const writes = []
  const wrap = (obj, label, names) =>
    new Proxy({}, {
      has: (_, key) => key in obj,
      get(_, key) {
        if (names.includes(key)) return (...args) => (writes.push(`${label}.${key}`), obj[key](...args))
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

test('1. liveSync 교사: 함께보기가 꺼져 있어도 보기 변화를 0.25초에 한 번 + 마지막 값으로 내보낸다', () => {
  const clock = makeClock()
  const doc = fakeDoc({ follow: false, allowInk: true })
  const host = fakeHost()
  const sync = createLiveSync({ role: 'teacher', doc, now: () => 0, setTimer: clock.setTimeout, clearTimer: clock.clearTimeout, host })
  sync.start()
  eq(doc.sets, [['at', 'm1/p001 0,0,1920,1080']])
  for (const x of [10, 20, 30]) {
    host.rect = { x, y: 0, w: 1000, h: 600 }
    sync.viewChanged()
  }
  eq(doc.sets.length, 2, '처음 것은 바로')
  clock.tick(250)
  eq(doc.sets.slice(1), [['at', 'm1/p001 10,0,1000,600'], ['at', 'm1/p001 30,0,1000,600']], '멈춘 뒤 마지막 값')
  clock.tick(1000)
  eq(doc.sets.length, 3)
  sync.destroy()
})

test('2. liveSync tv: 함께보기가 꺼져 있어도 자료·쪽·보기를 따르고, 아무것도 쓰지 않는다', () => {
  const clock = makeClock()
  const doc = fakeDoc({ follow: false, allowInk: true, until: Date.now() + 1e7, at: 'm1/p001 0,0,1920,1080' })
  const host = fakeHost()
  const sync = createLiveSync({ role: 'tv', doc, now: () => Date.now(), setTimer: clock.setTimeout, clearTimer: clock.clearTimeout, host })
  eq([sync.canWrite, sync.at.material], [false, 'm1'])
  sync.start()
  doc.remote('at', 'm2/p003 100,50,800,450')
  eq(host.calls, [['goTo', 'm2', 2], ['follow', { x: 100, y: 50, w: 800, h: 450 }]])
  doc.remote('at', 'm2/p003 0,0,400,225')
  eq(host.calls.at(-1), ['follow', { x: 0, y: 0, w: 400, h: 225 }], '같은 쪽의 보기 변화도 따른다')
  // 함께보기를 켜고 꺼도 따라보기에서 나오지 않는다. 쓰는 명령은 아무것도 쓰지 않는다
  doc.remote('follow', true)
  doc.remote('follow', false)
  eq(host.calls.some((c) => c[0] === 'unfollow'), false)
  sync.chose()
  doc.remote('at', 'm1/p001 0,0,1920,1080')
  eq(host.pos, { material: 'm1', pageIndex: 0 })
  sync.setFollow(true)
  sync.setAllowInk(false)
  sync.positionChanged()
  sync.viewChanged()
  clock.tick(1000)
  eq([doc.sets, host.calls.filter((c) => c[0] === 'flags').every((c) => c[1].canWrite === false)], [[], true])
  sync.destroy()
})

async function tvRoom() {
  const room = makeRoom()
  room.mats.set('m2', PDF5)
  const t = room.teacher()
  const s = room.student('u10801')
  await flush()
  const spy = spyStore(room.store)
  const tv = makeKit({ store: spy.store, role: 'tv', clock: room.clock, stage: [1280, 720] })
  await flush()
  return { room, t, s, tv, writes: spy.writes }
}

test('3. 엔진 tv: 교사 층만 보이고, 쓰기·입력을 받지 않으며, 함께보기가 꺼져도 쪽과 보기를 따른다', async () => {
  const { room, t, s, tv, writes } = await tvRoom()
  eq([st(tv).role, st(tv).canWrite, st(tv).follow, st(tv).tool], ['tv', false, true, 'move'])
  eq(tv.input.handlers, null, '입력 장치를 달지 않는다: 펜·손가락·마우스·휠이 판에 닿지 않는다')
  t.draw([[300, 300], [400, 320]])
  s.draw([[600, 600], [700, 620]])
  const ids = tv.renderer.args.getStrokes().map((x) => x.id)
  eq(ids, [t.layer().entries()[0][0]], '학생 필기는 보이지 않는다')

  // 쓰고 움직이는 명령은 모두 쉰다
  const view = viewOf(tv)
  tv.engine.setTool('pen')
  tv.engine.zoomIn()
  tv.engine.zoomOut()
  tv.engine.nextPage()
  tv.engine.goToPage(2)
  tv.engine.selectMaterial('m2')
  tv.engine.rotatePage(1)
  tv.engine.undo()
  tv.engine.clearAll()
  tv.engine.clearMine()
  tv.engine.setFollow(false)
  tv.engine.setAllowInk(false)
  eq([tv.engine.addWhiteboard(), tv.engine.addLink({ kind: 'youtube', url: 'https://youtu.be/abcdefghijk' })], [null, null])
  await assert.rejects(tv.engine.addPdfFile(makePdfFile('a.pdf', [{ width: 10, height: 10 }])))
  eq([st(tv).tool, st(tv).materialId, st(tv).pageIndex, viewOf(tv)], ['move', 'm1', 0, view])

  // 교사가 함께보기를 끄고 쪽을 넘기고 확대해도 TV는 따른다 (학생은 보기를 따르지 않는다)
  t.engine.setFollow(false)
  t.engine.selectMaterial('m2')
  t.engine.goToPage(3)
  const studentView = viewOf(s)
  t.engine.zoomIn()
  room.tick(300)
  const rect = parseAt(room.live.get('at')).rect
  eq([st(tv).materialId, st(tv).pageIndex, st(tv).follow], ['m2', 3, true])
  eq(viewOf(tv), followRect(tv.renderer.stage, rect))
  eq(viewOf(s), studentView)
  eq(writes, [], 'TV는 저장소에 아무것도 쓰지 않았다')
})

test('4. 엔진 tv: 교사가 쓰는 중인 선을 받고, 확정되면 미리 보기를 뺀다. 링크 자료는 상태에 나온다', async () => {
  const { room, t, tv, writes } = await tvRoom()
  t.down(100, 300)
  t.move([[150, 380], [200, 300], [250, 380], [300, 300]])
  room.tick(LIVE.startMs)
  eq(tv.last('setLive').length, 1, '펜을 떼기 전에 보인다')
  t.up()
  eq(tv.last('setLive'), [])
  eq(tv.renderer.args.getStrokes().length, 1)
  const id = t.engine.addLink({ kind: 'youtube', title: '', url: 'https://youtu.be/abcdefghijk' })
  eq([st(tv).materialId, st(tv).link?.videoId], [id, 'abcdefghijk'])
  eq(writes, [])
})

test('5. renderPageThumb: 화이트보드·열리지 않은 PDF·없는 쪽·닫힌 엔진은 null, 열린 PDF는 회전을 적용해 그린다', async () => {
  const { room, t, tv } = await tvRoom()
  eq(await tv.engine.renderPageThumb('m1', 0, 200), null, '화이트보드')
  t.engine.selectMaterial('m2')
  await flush()
  eq(await tv.engine.renderPageThumb('m2', 0, 200), null, '문서가 열려 있지 않다')
  const pages = Array.from({ length: 5 }, () => ({ width: 1000, height: 800 }))
  eq(await tv.engine.attachPdfFile('m2', makePdfFile('a.pdf', pages)), true)
  await flush()
  room.store.props({ material: 'm2', page: 'p002' }).set('rot', 90)
  const [a, b] = await Promise.all([tv.engine.renderPageThumb('m2', 1, 240), tv.engine.renderPageThumb('m2', 0, 120)])
  eq([a?.thumbOf, b?.thumbOf], ['a.pdf', 'a.pdf'])
  eq(tv.pageImages.onceRequests.slice(-2), [{ pageIndex: 1, userRotation: 90, widthPx: 240 }, { pageIndex: 0, userRotation: 0, widthPx: 120 }])
  eq(await tv.engine.renderPageThumb('m2', 5, 200), null, '없는 쪽')
  eq(await tv.engine.renderPageThumb('zz', 0, 200), null, '없는 자료')
  tv.engine.destroy()
  eq(await tv.engine.renderPageThumb('m2', 0, 200), null, '닫힌 엔진')
})
