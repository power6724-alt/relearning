// lib/monitor.js (docs/board-design.md 21.3): 가짜 DB(firebase/database 함수들을 바꿔 끼운다)와 가짜 타이머로
// 쪽마다 듣기, 학생 하나만 바뀌기, 10초 뒤 끊기, 거절은 조용히, destroy를 확인한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DROP_MS, MAX_PAGES, createMonitor, planViews } from '../../src/lib/monitor.js'

function fakeDb() {
  const live = new Map() // 번호 → { kind, path, fn, cancel }
  let serial = 0
  const listen = (kind) => (r, fn, cancel) => {
    const id = ++serial
    live.set(id, { kind, path: r.path, fn, cancel })
    return () => live.delete(id)
  }
  const deps = {
    ref: (db, path) => ({ path }),
    onValue: listen('value'),
    onChildAdded: listen('added'),
    onChildChanged: listen('changed'),
    onChildRemoved: listen('removed'),
  }
  const snap = (key, value) => ({ key, val: () => value })
  const find = (kind, path) => [...live.values()].filter((l) => l.kind === kind && l.path === path)
  return {
    deps,
    live,
    paths: () => [...live.values()].map((l) => `${l.kind} ${l.path}`).sort(),
    emit(kind, path, key, value) {
      const found = find(kind, path)
      assert.ok(found.length > 0, `듣는 곳이 없음: ${kind} ${path}`)
      for (const l of found) l.fn(snap(key, value))
    },
    deny(path) {
      for (const l of [...live.values()]) if (l.path === path) l.cancel?.(new Error('permission_denied'))
    },
  }
}
function fakeTimers() {
  let now = 0
  const queue = new Map()
  let serial = 0
  return {
    setTimeout: (fn, ms) => {
      queue.set(++serial, { at: now + ms, fn })
      return serial
    },
    clearTimeout: (id) => queue.delete(id),
    advance(ms) {
      now += ms
      for (const [id, job] of [...queue]) {
        if (job.at <= now) {
          queue.delete(id)
          job.fn()
        }
      }
    },
  }
}
const R = 'rabcdefg'
const setup = () => {
  const db = fakeDb()
  const timers = fakeTimers()
  const changes = []
  const monitor = createMonitor({ db: {}, room: R, onChange: (c) => changes.push(c), deps: db.deps, timers })
  return { db, timers, changes, monitor }
}

test('보는 쪽마다 한 번: t(통째로) · s · f(child 알림 셋씩) · pr/rot를 듣는다', () => {
  const { db, monitor } = setup()
  monitor.setViews([
    { who: 'u1', material: 'm1', pageIndex: 0 },
    { who: 'u2', material: 'm1', pageIndex: 0 },
    { who: 'u3', material: 'm2', pageIndex: 4 },
  ])
  assert.deepEqual(monitor.stats(), { pages: 2, listeners: 16, events: 0 })
  const page = db.paths().filter((p) => p.includes('m1/p001'))
  assert.deepEqual(page, [
    `added ink/${R}/f/m1/p001`,
    `added ink/${R}/s/m1/p001`,
    `changed ink/${R}/f/m1/p001`,
    `changed ink/${R}/s/m1/p001`,
    `removed ink/${R}/f/m1/p001`,
    `removed ink/${R}/s/m1/p001`,
    `value ink/${R}/pr/m1/p001/rot`,
    `value ink/${R}/t/m1/p001`,
  ])
  assert.ok(db.paths().includes(`value ink/${R}/t/m2/p005`))
  monitor.destroy()
})

test('child 알림은 그 학생만 바꾼다. 선생님 필기·회전·첨삭도 모은다(ID순)', () => {
  const { db, changes, monitor } = setup()
  monitor.setViews([{ who: 'u1', material: 'm1', pageIndex: 0 }])
  const s = `ink/${R}/s/m1/p001`
  db.emit('added', s, 'u1', { b: '1pB', a: '1pA' })
  db.emit('added', s, 'u2', { c: '1pC' })
  assert.deepEqual(monitor.get('u1', 'm1', 0).student, [['a', '1pA'], ['b', '1pB']])
  const before = monitor.get('u2', 'm1', 0).student
  db.emit('changed', s, 'u1', { a: '1pA' })
  assert.deepEqual(monitor.get('u1', 'm1', 0).student, [['a', '1pA']])
  assert.equal(monitor.get('u2', 'm1', 0).student, before, '다른 학생의 것은 그대로(같은 배열)')
  db.emit('removed', s, 'u1', null)
  assert.deepEqual(monitor.get('u1', 'm1', 0), { student: [], feedback: [] })
  db.emit('added', `ink/${R}/f/m1/p001`, 'u2', { z: '1pZ' })
  assert.deepEqual(monitor.get('u2', 'm1', 0).feedback, [['z', '1pZ']])
  db.emit('value', `ink/${R}/t/m1/p001`, 'p001', { t1: '1pT' })
  assert.deepEqual(monitor.teacherEntries('m1', 0), [['t1', '1pT']])
  db.emit('value', `ink/${R}/pr/m1/p001/rot`, 'rot', 90)
  assert.equal(monitor.rotation('m1', 0), 90)
  assert.deepEqual(changes, [
    { kind: 'student', material: 'm1', pageIndex: 0, who: 'u1' },
    { kind: 'student', material: 'm1', pageIndex: 0, who: 'u2' },
    { kind: 'student', material: 'm1', pageIndex: 0, who: 'u1' },
    { kind: 'student', material: 'm1', pageIndex: 0, who: 'u1' },
    { kind: 'feedback', material: 'm1', pageIndex: 0, who: 'u2' },
    { kind: 'teacher', material: 'm1', pageIndex: 0 },
    { kind: 'rotation', material: 'm1', pageIndex: 0 },
  ])
  assert.equal(monitor.stats().events, 7)
  // 듣지 않는 쪽은 비어 있다
  assert.deepEqual(monitor.get('u1', 'm9', 0), { student: [], feedback: [] })
  assert.deepEqual(monitor.teacherEntries('m9', 0), [])
  assert.equal(monitor.rotation('m9', 0), 0)
  monitor.destroy()
})

test('아무도 안 보는 쪽은 10초 뒤에 끊는다. 그 전에 돌아오면 그대로 듣는다', () => {
  const { db, timers, monitor } = setup()
  monitor.setViews([
    { who: 'u1', material: 'm1', pageIndex: 0 },
    { who: 'u2', material: 'm1', pageIndex: 1 },
  ])
  monitor.setViews([{ who: 'u1', material: 'm1', pageIndex: 0 }])
  timers.advance(DROP_MS - 1)
  assert.equal(monitor.stats().pages, 2, '10초 전에는 듣는다')
  monitor.setViews([
    { who: 'u1', material: 'm1', pageIndex: 0 },
    { who: 'u2', material: 'm1', pageIndex: 1 },
  ])
  timers.advance(DROP_MS * 2)
  assert.equal(monitor.stats().pages, 2, '돌아왔으니 끊지 않는다')
  monitor.setViews([{ who: 'u2', material: 'm1', pageIndex: 1 }])
  timers.advance(DROP_MS)
  assert.equal(monitor.stats().pages, 1)
  assert.equal(db.paths().filter((p) => p.includes('m1/p001')).length, 0, '끊은 쪽의 듣기가 모두 풀렸다')
  monitor.destroy()
})

test('듣기가 거절되면(옛 규칙의 f 등) 조용히 빈 것으로 본다. 다른 부분은 그대로', () => {
  const { db, changes, monitor } = setup()
  monitor.setViews([{ who: 'u1', material: 'm1', pageIndex: 0 }])
  db.emit('added', `ink/${R}/s/m1/p001`, 'u1', { a: '1pA' })
  db.emit('added', `ink/${R}/f/m1/p001`, 'u1', { z: '1pZ' })
  changes.length = 0
  assert.doesNotThrow(() => db.deny(`ink/${R}/f/m1/p001`))
  assert.deepEqual(monitor.get('u1', 'm1', 0), { student: [['a', '1pA']], feedback: [] })
  assert.deepEqual(changes, [{ kind: 'feedback', material: 'm1', pageIndex: 0 }], '거절은 한 번만 알린다')
  assert.doesNotThrow(() => db.deny(`ink/${R}/t/m1/p001`))
  assert.deepEqual(monitor.teacherEntries('m1', 0), [])
  monitor.destroy()
})

test('destroy: 듣기를 모두 풀고, 기다리던 끊기도 지운다. 그 뒤로는 아무것도 하지 않는다', () => {
  const { db, timers, changes, monitor } = setup()
  monitor.setViews([{ who: 'u1', material: 'm1', pageIndex: 0 }])
  monitor.setViews([])
  monitor.destroy()
  assert.equal(db.live.size, 0)
  assert.deepEqual(monitor.stats(), { pages: 0, listeners: 0, events: 0 })
  timers.advance(DROP_MS)
  monitor.setViews([{ who: 'u1', material: 'm1', pageIndex: 0 }])
  assert.equal(db.live.size, 0, 'destroy 뒤에는 듣지 않는다')
  assert.deepEqual(changes, [])
  monitor.destroy()
})

test('planViews: 목록에 없는 자료·지운 자료·없는 쪽·모양이 틀린 v는 선생님이 보는 곳으로', () => {
  const materials = [{ id: 'm1', pageCount: 1 }, { id: 'm2', pageCount: 5 }] // m3는 지운 자료라 목록에 없다
  const teacherAt = { material: 'm2', pageIndex: 1 }
  const people = [
    { who: 'ok', view: { material: 'm2', pageIndex: 4 } },
    { who: 'gone', view: { material: 'm3', pageIndex: 0 } },
    { who: 'far', view: { material: 'm2', pageIndex: 5 } },
    { who: 'neg', view: { material: 'm1', pageIndex: -1 } },
    { who: 'odd', view: { material: 'm1', pageIndex: 0.5 } },
    { who: 'none', view: null },
  ]
  const plan = planViews(people, { materials, teacherAt })
  assert.deepEqual(plan.get('ok'), { material: 'm2', pageIndex: 4 })
  for (const who of ['gone', 'far', 'neg', 'odd', 'none']) assert.deepEqual(plan.get(who), teacherAt, who)
  assert.equal(planViews([{ who: 'x', view: null }], { materials, teacherAt: { material: 'm9', pageIndex: 0 } }).get('x'), null, '선생님 자리도 모르면 null')
})

test(`planViews: 서로 다른 쪽이 ${MAX_PAGES}개를 넘으면 많이 보는 쪽부터 남기고 나머지는 선생님이 보는 곳으로`, () => {
  const materials = [{ id: 'm1', pageCount: 100 }]
  const teacherAt = { material: 'm1', pageIndex: 0 }
  const people = []
  for (let i = 1; i <= 20; i++) people.push({ who: `u${i}`, view: { material: 'm1', pageIndex: i } })
  people.push({ who: 'v1', view: { material: 'm1', pageIndex: 20 } }, { who: 'v2', view: { material: 'm1', pageIndex: 20 } })
  const plan = planViews(people, { materials, teacherAt })
  const pages = new Set([...plan.values()].map((at) => at.pageIndex))
  assert.equal(pages.size, MAX_PAGES)
  assert.ok(pages.has(0) && pages.has(20), '선생님이 보는 쪽과 가장 많이 보는 쪽은 남는다')
  assert.deepEqual(plan.get('u20'), { material: 'm1', pageIndex: 20 })
  assert.deepEqual(plan.get('u15'), teacherAt, '밀려난 학생은 선생님이 보는 곳')
})

test('pageSize: 자료 목록의 z·zs로 쪽 크기를 준다 (지운 자료·모르는 자료는 null)', () => {
  const { db, changes, monitor } = setup()
  db.emit('value', `meta/${R}/mats`, 'mats', {
    m1: '{"k":"w","t":"화이트보드","o":1}',
    m2: '{"k":"p","t":"교재","n":3,"o":2,"z":[960,540],"zs":{"2":[540,960]}}',
  })
  assert.deepEqual(monitor.pageSize('m2', 0), { width: 960, height: 540 })
  assert.deepEqual(monitor.pageSize('m2', 1), { width: 540, height: 960 })
  assert.equal(monitor.pageSize('m1', 0), null)
  assert.equal(monitor.pageSize('m9', 0), null)
  assert.deepEqual(changes.at(-1), { kind: 'mats' })
  monitor.destroy()
})
