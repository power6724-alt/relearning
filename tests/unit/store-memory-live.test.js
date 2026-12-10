// 메모리 저장소에 더한 것들의 시험 (docs/board-design.md 16.5): doc, live, 역할별 writable, as(), destroy 등.
// 실시간 저장소와 함께 지키는 약속은 tests/shared/storeContract.js에 있고, 여기서 메모리 저장소로 한 번 돌린다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'
import { storeContract } from '../shared/storeContract.js'

let checks = 0
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
const throws = (fn, expected, msg) => {
  assert.throws(fn, expected, msg)
  checks++
}
after(() => console.log(`store-memory-live: 확인 ${checks}건`))

const tick = () => new Promise((resolve) => setImmediate(resolve))
const T = { material: 'm1', page: 'p001', kind: 't' }
const S = (owner) => ({ material: 'm1', page: 'p001', kind: 's', owner })

storeContract('메모리 저장소', async () => {
  const teacher = createMemoryStore({ role: 'teacher' })
  const student = teacher.as({ role: 'student', self: 'u10801' })
  // 방 만들기가 넣어 두는 값들 (실시간 방과 같게)
  const live = teacher.doc('live')
  live.set('follow', true)
  live.set('allowInk', true)
  live.set('until', Date.now() + 3600e3)
  teacher.doc('mats').set('m1', '{"k":"w","t":"화이트보드","o":1}')
  return { teacher, student, self: 'u10801' }
})

test('역할을 주지 않으면 지금까지와 같다: 모든 층에 쓸 수 있고, 새 API도 다 있다', async () => {
  const store = createMemoryStore()
  eq(store.layer(T).writable, true)
  eq(store.layer(S('a')).writable, true)
  eq(createMemoryStore({ role: 'solo' }).layer(S('a')).writable, true)
  eq(store.layer({ material: 'x', page: 'y', kind: 'g', owner: 'g1' }, { writable: false }).writable, false)
  eq([store.connection.connected, store.connection.everConnected, store.pending.count], [true, true, 0])
  eq(Math.abs(store.now() - Date.now()) < 1000, true)
  eq(store.keepWarm([T]), undefined)
  for (const subscribe of [store.connection.subscribe, store.pending.subscribe, store.onError]) {
    eq(typeof subscribe(() => {}), 'function')
    throws(() => subscribe('x'), TypeError)
  }
  const page = store.props(T)
  eq(page.ready, true)
  eq(await page.whenReady(), undefined)
  eq(await store.doc('mats').whenReady(), undefined)
  throws(() => createMemoryStore({ role: 'admin' }), TypeError)
  throws(() => createMemoryStore({ role: 'student' }), TypeError, '학생은 self가 있어야 한다')
})

test('역할: 교사는 t 층, 학생은 자기 s 층만 쓸 수 있다. as()로 만든 저장소는 내용을 같이 본다', async () => {
  const teacher = createMemoryStore({ role: 'teacher' })
  const ann = teacher.as({ role: 'student', self: 'ann' })
  const bob = teacher.as({ role: 'student', self: 'bob' })
  eq([teacher.layer(T).writable, teacher.layer(S('ann')).writable], [true, false])
  eq([ann.layer(T).writable, ann.layer(S('ann')).writable, ann.layer(S('bob')).writable], [false, true, false])
  eq(ann.layer(T) === teacher.layer(T), false, '층 객체는 보는 쪽마다 따로')
  eq(ann.layer(T), ann.layer({ ...T }))

  const calls = []
  ann.layer(T).subscribe((change, info) => calls.push({ change, info }))
  bob.layer(S('ann')).subscribe((change) => calls.push({ bob: change }))
  await tick()
  calls.length = 0
  await teacher.apply([{ layer: teacher.layer(T), add: { a: '1' } }])
  eq(calls, [{ change: { add: { a: '1' }, remove: {} }, info: { initial: false } }])
  eq(ann.layer(T).get('a'), '1')
  await ann.apply([{ layer: ann.layer(S('ann')), add: { b: '2' } }])
  eq(calls[1], { bob: { add: { b: '2' }, remove: {} } })
  await assert.rejects(ann.apply([{ layer: ann.layer(T), remove: { a: '1' } }]), { code: 'PERMISSION_DENIED' })
  await assert.rejects(bob.apply([{ layer: bob.layer(S('ann')), remove: { b: '2' } }]), { code: 'PERMISSION_DENIED' })
  eq([teacher.layer(T).size, teacher.layer(S('ann')).size], [1, 1])
  throws(() => ann.apply([{ layer: teacher.layer(T), add: { c: '3' } }]), TypeError, '다른 쪽의 층 객체로는 쓰지 못한다')

  // 작은 값들도 같이 본다
  const seen = []
  ann.doc('live').subscribe((key, value) => seen.push([key, value]))
  ann.props(T).subscribe((key, value) => seen.push([key, value]))
  await tick()
  teacher.doc('live').set('follow', true)
  teacher.props(T).set('rot', 90)
  eq(seen, [['follow', true], ['rot', 90]])
  eq(ann.doc('live').get('follow'), true)
})

test('doc: 이름 검사, 지금 값 다시 알리기, 지우기', async () => {
  const store = createMemoryStore()
  for (const bad of ['', 'x', undefined, null, 1]) throws(() => store.doc(bad), TypeError)
  const mats = store.doc('mats')
  eq(mats === store.doc('mats'), true)
  eq(mats === store.doc('live'), false)
  eq(mats.ready, true)
  await mats.set('m2', 'B')
  await mats.set('m1', 'A')
  eq(mats.all(), { m1: 'A', m2: 'B' })
  const calls = []
  const stop = mats.subscribe((key, value) => calls.push([key, value]))
  eq(calls, [])
  await tick()
  eq(calls, [['m1', 'A'], ['m2', 'B']], '키 순서로 한 번씩')
  mats.set('m1', 'A')
  mats.set('m1', undefined)
  mats.set('m9', null)
  eq(calls.slice(2), [['m1', undefined]])
  eq(store.doc('live').all(), {}, 'live는 따로')
  throws(() => mats.set('', 'x'), TypeError)
  throws(() => mats.set('m3', [1]), TypeError)
  stop()
  mats.set('m3', 'C')
  eq(calls.length, 3)
})

test('live: 조각 내기·듣기·지우기, 늦게 들어온 쪽, 첫 조각이 없으면 무시', async () => {
  const teacher = createMemoryStore({ role: 'teacher' })
  const student = teacher.as({ role: 'student', self: 'ann' })
  const got = []
  const stop = student.live.subscribe((chunks) => got.push(chunks))
  await tick()
  eq(got, [], '조각이 없으면 처음 알림도 없다')

  teacher.live.publish(1, 'bb')
  eq(got, [], '첫 조각(c000)이 없으면 무시한다')
  teacher.live.publish(0, 'aa')
  eq(got, [['aa', 'bb']])
  eq(Object.isFrozen(got[0]), true)
  teacher.live.publish(3, 'dd')
  eq(got.length, 1, '건너뛴 번호 뒤의 조각은 이어 붙일 수 없다')
  teacher.live.publish(2, 'cc')
  eq(got[1], ['aa', 'bb', 'cc', 'dd'])
  teacher.live.publish(2, 'cc')
  eq(got.length, 2, '같은 값은 알리지 않는다')

  // 늦게 들어온 쪽은 지금 있는 조각을 subscribe()가 돌아온 뒤에 한 번 받는다
  const late = []
  teacher.as({ role: 'student', self: 'bob' }).live.subscribe((chunks) => late.push(chunks))
  eq(late, [])
  await tick()
  eq(late, [['aa', 'bb', 'cc', 'dd']])

  // 완성된 선을 넣으면서 조각을 지운다
  const layerCalls = []
  student.layer(T).subscribe((change) => layerCalls.push(change))
  await tick()
  await teacher.apply([{ layer: teacher.layer(T), add: { a: '1' } }], { clearLive: true })
  eq(got[2], [])
  eq(late[1], [])
  eq(layerCalls[1], { add: { a: '1' }, remove: {} })
  await teacher.apply([{ layer: teacher.layer(T), add: { b: '2' } }], { clearLive: true })
  await teacher.apply([{ layer: teacher.layer(T), add: { c: '3' } }], null)
  eq(got.length, 3, '지울 조각이 없으면 알림도 없다')

  teacher.live.publish(0, 'next')
  eq(got[3], ['next'])
  teacher.live.clear()
  teacher.live.clear()
  eq(got.slice(4), [[]])
  stop()
  teacher.live.publish(0, 'x')
  eq(got.length, 5)
  throws(() => teacher.live.publish(-1, 'x'), TypeError)
  throws(() => teacher.live.publish(1000, 'x'), TypeError)
  throws(() => teacher.live.publish(0, ''), TypeError)
  throws(() => teacher.live.subscribe(null), TypeError)
})

test('destroy: 그 저장소로 듣던 것만 끊기고, 그 뒤의 쓰기는 거절된다. 내용은 남는다', async () => {
  const teacher = createMemoryStore({ role: 'teacher' })
  const student = teacher.as({ role: 'student', self: 'ann' })
  const calls = []
  student.layer(T).subscribe(() => calls.push('layer'))
  student.doc('live').subscribe(() => calls.push('doc'))
  student.props(T).subscribe(() => calls.push('props'))
  student.live.subscribe(() => calls.push('live'))
  const kept = []
  teacher.layer(T).subscribe((change) => kept.push(change))
  await tick()
  eq(calls, ['layer'])
  student.destroy()
  student.destroy()
  await teacher.apply([{ layer: teacher.layer(T), add: { a: '1' } }])
  teacher.doc('live').set('follow', false)
  teacher.props(T).set('rot', 180)
  teacher.live.publish(0, 'aa')
  eq(calls, ['layer'], '끊긴 쪽에는 아무것도 오지 않는다')
  eq(kept.length, 2, '다른 쪽은 그대로 듣는다')
  eq(typeof student.layer(T).subscribe(() => calls.push('late')), 'function')
  await tick()
  eq(calls.length, 1)
  await assert.rejects(student.apply([{ layer: student.layer(S('ann')), add: { b: '2' } }]), { code: 'destroyed' })
  await assert.rejects(student.doc('live').set('at', 'x'), { code: 'destroyed' })
  await assert.rejects(student.props(T).set('rot', 90), { code: 'destroyed' })
  student.live.publish(0, 'zz')
  student.live.clear()
  eq(student.layer(T).get('a'), '1', '내용은 읽을 수 있다')
  eq(teacher.layer(S('ann')).size, 0)
  checks += 3
})
