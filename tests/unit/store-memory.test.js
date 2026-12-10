// 필기 층 저장소(메모리) 시험 (docs/board-design.md 4.4).
// 3번에서 RTDB 저장소로 바꿔 끼워도 판서 화면이 그대로 돌게 하는 약속들이다:
// 알림은 apply 안에서 바로, 처음 묶음은 subscribe()가 돌아온 뒤에, 한 번의 쓰기는 통째로.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'
import { invertEntry, entryToOps } from '../../src/board/store/history.js'

let checks = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  checks++
}
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
const throws = (fn, expected, msg) => {
  assert.throws(fn, expected, msg)
  checks++
}
after(() => console.log(`store-memory: 확인 ${checks}건`))

/** 씨앗이 같으면 늘 같은 수열을 주는 난수 (mulberry32) */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
// 밀려 있는 마이크로태스크가 모두 돌 때까지 기다린다
const microtasks = () => new Promise((resolve) => setImmediate(resolve))

const T = { material: 'm1', page: 'p001', kind: 't' }
// 선 ID처럼 생긴 20글자 (앞 19글자가 같고 마지막 글자만 다르다)
const ID = (last) => `-OabcdefghijklmnopQ${last}`
// 선 글자열처럼 생긴 값 (저장소는 내용을 보지 않는다)
const DATA = (n) => `1p7G4W-P0stroke${n}`

/** 층에 듣는 쪽을 달고, 받은 알림을 차례로 적는다 */
function listen(layer) {
  const calls = []
  const off = layer.subscribe((change, info) => calls.push({ change, info }))
  return { calls, off }
}

// ── 층 ─────────────────────────────────────────────────────────────────────

test('layer: 같은 ref(값)에는 늘 같은 객체', () => {
  const store = createMemoryStore()
  const a = store.layer({ material: 'm1', page: 'p001', kind: 't' })
  ok(a === store.layer({ kind: 't', page: 'p001', material: 'm1' }), '칸의 순서와 상관없다')
  ok(a === store.layer({ material: 'm1', page: 'p001', kind: 't', owner: undefined }))
  ok(a === store.layer({ material: 'm1', page: 'p001', kind: 't', owner: null, extra: 1 }))
  ok(a === store.layer(a.ref), '층의 ref를 다시 넣어도 된다')
  ok(a !== store.layer({ material: 'm1', page: 'p002', kind: 't' }))
  ok(a !== store.layer({ material: 'm2', page: 'p001', kind: 't' }))
  ok(a !== store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u20301' }))
  const s1 = store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u20301' })
  ok(s1 === store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u20301' }))
  ok(s1 !== store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u20302' }))
  ok(s1 !== store.layer({ material: 'm1', page: 'p001', kind: 'f', owner: 'u20301' }))
  // 이름에 구분 글자가 들어 있어도 서로 다른 층이 섞이지 않는다
  ok(store.layer({ material: 'a/b', page: 'c', kind: 't' }) !== store.layer({ material: 'a', page: 'b/c', kind: 't' }))
  ok(store.layer({ material: 'a', page: 'b', kind: 'g', owner: 'c' }) !== store.layer({ material: 'a', page: 'b","g","c', kind: 'g' }))
  // 저장소가 다르면 층도 다르다
  ok(createMemoryStore().layer(T) !== a)
})

test('layer: 모양과 처음 값', () => {
  const store = createMemoryStore()
  const layer = store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u20301', extra: true })
  eq(layer.ref, { material: 'm1', page: 'p001', kind: 's', owner: 'u20301' })
  eq(store.layer(T).ref, { material: 'm1', page: 'p001', kind: 't' }) // owner가 없으면 칸도 없다
  eq(JSON.parse(JSON.stringify(layer.ref)), layer.ref) // 기록에 넣을 수 있는 평범한 자료
  eq(layer.writable, true)
  eq(layer.size, 0)
  eq(layer.entries(), [])
  eq(layer.has('x'), false)
  eq(layer.get('x'), undefined)
  // 밖에서 바꿀 수 없다
  throws(() => {
    layer.writable = false
  }, TypeError)
  throws(() => {
    layer.ref.page = 'p002'
  }, TypeError)
})

test('layer: 잘못된 ref는 TypeError', () => {
  const store = createMemoryStore()
  const bad = [
    undefined,
    null,
    'm1/p001/t',
    {},
    { material: 'm1', page: 'p001' },
    { material: 'm1', page: 'p001', kind: 'x' },
    { material: 'm1', page: 'p001', kind: 'T' },
    { material: 'm1', page: 'p001', kind: '' },
    { material: '', page: 'p001', kind: 't' },
    { material: 'm1', page: '', kind: 't' },
    { material: 1, page: 'p001', kind: 't' },
    { material: 'm1', page: 1, kind: 't' },
    { material: 'm1', kind: 't' },
    { material: 'm1', page: 'p001', kind: 's', owner: '' },
    { material: 'm1', page: 'p001', kind: 's', owner: 20301 },
  ]
  for (const ref of bad) throws(() => store.layer(ref), TypeError, JSON.stringify(ref))
  throws(() => store.layer(T, { writable: 'no' }), TypeError)
  for (const kind of ['t', 's', 'f', 'g']) ok(store.layer({ material: 'm1', page: 'p001', kind }))
})

// ── apply와 알림 ───────────────────────────────────────────────────────────

test('apply: 알림은 apply 안에서 바로 온다 (Promise를 기다리지 않아도)', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const { calls } = listen(layer)
  await microtasks()
  eq(calls.length, 1) // 처음 묶음
  const promise = store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  // apply가 돌아온 바로 이 줄에서 이미 알림이 와 있고, 층에도 들어 있다
  eq(calls.length, 2)
  eq(calls[1], { change: { add: { [ID('a')]: DATA(1) }, remove: {} }, info: { initial: false } })
  eq(layer.get(ID('a')), DATA(1))
  eq(layer.has(ID('a')), true)
  eq(layer.size, 1)
  ok(promise instanceof Promise)
  eq(await promise, undefined)
  eq(calls.length, 2)
})

test('apply: 층마다 한 번, 실제로 바뀐 것만 알린다', async () => {
  const store = createMemoryStore()
  const teacher = store.layer(T)
  const student = store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u1' })
  const other = store.layer({ material: 'm1', page: 'p002', kind: 't' })
  const a = listen(teacher)
  const b = listen(student)
  const c = listen(other)
  const a2 = listen(teacher) // 같은 층을 듣는 쪽이 둘이면 각각 한 번
  await microtasks()
  await store.apply([{ layer: teacher, add: { [ID('a')]: DATA(1), [ID('b')]: DATA(2), [ID('c')]: DATA(3) } }])
  eq(a.calls.length, 2)
  eq(a2.calls.length, 2)
  eq(b.calls.length, 1)
  eq(c.calls.length, 1)
  // 두 층에 걸친 한 번의 쓰기: 지우기 둘(하나는 없는 ID), 더하기 둘(하나는 이미 같은 값)
  store.apply([
    { layer: teacher, remove: { [ID('a')]: DATA(1), [ID('zz')]: 'none' }, add: { [ID('b')]: DATA(2), [ID('d')]: DATA(4) } },
    { layer: student, add: { [ID('s')]: DATA(9) } },
  ])
  eq(a.calls.length, 3)
  eq(a.calls[2], { change: { add: { [ID('d')]: DATA(4) }, remove: { [ID('a')]: DATA(1) } }, info: { initial: false } })
  eq(a2.calls[2], a.calls[2])
  ok(a2.calls[2].change === a.calls[2].change, '같은 알림 객체를 나눠 받는다')
  eq(b.calls.length, 2)
  eq(b.calls[1], { change: { add: { [ID('s')]: DATA(9) }, remove: {} }, info: { initial: false } })
  eq(c.calls.length, 1, '건드리지 않은 층에는 알리지 않는다')
  eq(teacher.entries(), [[ID('b'), DATA(2)], [ID('c'), DATA(3)], [ID('d'), DATA(4)]])
  eq(student.entries(), [[ID('s'), DATA(9)]])
})

test('apply: 없는 ID 지우기와 같은 값 더하기는 조용히 건너뛴다 (알림 없음)', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  await store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  const { calls } = listen(layer)
  await microtasks()
  eq(calls.length, 1)
  await store.apply([{ layer, remove: { [ID('nope')]: DATA(5) } }])
  await store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  await store.apply([{ layer, add: { [ID('a')]: DATA(1) }, remove: { [ID('nope')]: DATA(5) } }])
  await store.apply([{ layer, add: {}, remove: {} }])
  await store.apply([{ layer }])
  await store.apply([{ layer, add: null, remove: undefined }])
  await store.apply([])
  // 같은 ID를 지우고 같은 값으로 다시 더하면 달라진 것이 없다
  await store.apply([{ layer, remove: { [ID('a')]: DATA(1) }, add: { [ID('a')]: DATA(1) } }])
  eq(calls.length, 1, '바뀐 것이 없으면 알림도 없다')
  eq(layer.entries(), [[ID('a'), DATA(1)]])
})

test('apply: 바꾸기 — 있는 ID를 다른 값으로 더하면 지우기 + 더하기로 알린다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  await store.apply([{ layer, add: { [ID('a')]: DATA(1), [ID('b')]: DATA(2) } }])
  const { calls } = listen(layer)
  await microtasks()
  // remove 없이 다른 값으로 더하기
  store.apply([{ layer, add: { [ID('a')]: DATA(7) } }])
  eq(calls[1], { change: { add: { [ID('a')]: DATA(7) }, remove: { [ID('a')]: DATA(1) } }, info: { initial: false } })
  // 같은 ID를 remove와 add에 함께 (remove에 적힌 값은 읽지 않는다. 알림에는 실제로 있던 값이 온다)
  store.apply([{ layer, remove: { [ID('b')]: 'whatever' }, add: { [ID('b')]: DATA(8) } }])
  eq(calls[2], { change: { add: { [ID('b')]: DATA(8) }, remove: { [ID('b')]: DATA(2) } }, info: { initial: false } })
  eq(layer.entries(), [[ID('a'), DATA(7)], [ID('b'), DATA(8)]])
  eq(layer.size, 2)
  // remove의 값은 무엇이든 된다 (무엇이 있었는지 적어 두는 자리일 뿐)
  store.apply([{ layer, remove: { [ID('a')]: true, [ID('b')]: null } }])
  eq(calls[3], { change: { add: {}, remove: { [ID('a')]: DATA(7), [ID('b')]: DATA(8) } }, info: { initial: false } })
  eq(layer.size, 0)
})

test('apply: 한 층에 칸이 여럿이면 차례로 반영하고, 알림은 처음과 끝의 차이 한 번', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  await store.apply([{ layer, add: { [ID('k')]: DATA(0) } }])
  const { calls } = listen(layer)
  await microtasks()
  // a를 더했다가 지우고 b를 더한다 → 끝에 남는 것은 b뿐
  const entry = {
    type: 'ink',
    ops: [
      { layer: layer.ref, add: { [ID('a')]: DATA(1) }, remove: {} },
      { layer: layer.ref, add: { [ID('b')]: DATA(2) }, remove: { [ID('a')]: DATA(1) } },
    ],
  }
  store.apply(entryToOps(entry, store))
  eq(calls.length, 2)
  eq(calls[1].change, { add: { [ID('b')]: DATA(2) }, remove: {} })
  eq(layer.entries(), [[ID('b'), DATA(2)], [ID('k'), DATA(0)]])
  // 뒤집어 적용하면(칸 순서도 뒤집힌다) 처음으로 돌아간다
  store.apply(entryToOps(invertEntry(entry), store))
  eq(calls.length, 3)
  eq(calls[2].change, { add: {}, remove: { [ID('b')]: DATA(2) } })
  eq(layer.entries(), [[ID('k'), DATA(0)]])
  // 더했다가 같은 쓰기 안에서 지우면 아무 일도 없었던 것이다
  store.apply([
    { layer, add: { [ID('t')]: DATA(5) } },
    { layer, remove: { [ID('t')]: DATA(5) } },
  ])
  eq(calls.length, 3)
  eq(layer.has(ID('t')), false)
})

test('apply: 알림 객체는 얼려 있어서 듣는 쪽이 바꿀 수 없다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const { calls } = listen(layer)
  await microtasks()
  store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  for (const { change, info } of calls) {
    ok(Object.isFrozen(change) && Object.isFrozen(change.add) && Object.isFrozen(change.remove) && Object.isFrozen(info))
  }
  // 넘겨준 ops는 바꾸지 않는다 (얼린 것을 넣어도 된다)
  const frozen = Object.freeze([Object.freeze({ layer, add: Object.freeze({ [ID('b')]: DATA(2) }), remove: Object.freeze({ [ID('a')]: DATA(1) }) })])
  store.apply(frozen)
  eq(layer.entries(), [[ID('b'), DATA(2)]])
})

test('apply: 알림에 담긴 선 ID는 넣은 순서와 상관없이 ID순이다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const { calls } = listen(layer)
  await microtasks()
  store.apply([{ layer, add: { [ID('m')]: DATA(1), [ID('c')]: DATA(2), [ID('x')]: DATA(3), [ID('a')]: DATA(4) } }])
  eq(Object.keys(calls[1].change.add), [ID('a'), ID('c'), ID('m'), ID('x')])
  store.apply([
    { layer, remove: { [ID('x')]: DATA(3) } },
    { layer, remove: { [ID('c')]: DATA(2), [ID('a')]: DATA(4) }, add: { [ID('z')]: DATA(5), [ID('b')]: DATA(6) } },
  ])
  eq(Object.keys(calls[2].change.remove), [ID('a'), ID('c'), ID('x')])
  eq(Object.keys(calls[2].change.add), [ID('b'), ID('z')])
})

test('apply: 원자성 — 잘못된 칸이 하나라도 있으면 바로 오류를 내고 아무것도 바꾸지 않는다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const other = store.layer({ material: 'm1', page: 'p002', kind: 't' })
  await store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  const a = listen(layer)
  const b = listen(other)
  await microtasks()
  const good = { layer, add: { [ID('b')]: DATA(2) }, remove: { [ID('a')]: DATA(1) } }
  const foreign = createMemoryStore().layer(T)
  const badOps = [
    { layer: other, add: { [ID('x')]: '' } }, // 빈 글자열
    { layer: other, add: { [ID('x')]: 123 } }, // 글자열이 아님
    { layer: other, add: { [ID('x')]: null } },
    { layer: other, add: { [ID('x')]: undefined } },
    { layer: other, add: { [ID('x')]: { data: DATA(1) } } },
    { layer: other, add: { '': DATA(1) } }, // 빈 ID
    { layer: other, remove: { '': DATA(1) } },
    { layer: other, add: [DATA(1)] }, // 배열
    { layer: other, remove: [ID('a')] }, // ID 배열을 넣는 실수
    { layer: other, add: 'abc' },
    { layer: other, add: new Map([[ID('x'), DATA(1)]]) },
    { layer: other.ref, add: { [ID('x')]: DATA(1) } }, // 층이 아니라 ref
    { layer: foreign, add: { [ID('x')]: DATA(1) } }, // 다른 저장소의 층
    { layer: undefined, add: { [ID('x')]: DATA(1) } },
    { add: { [ID('x')]: DATA(1) } },
    null,
    undefined,
    'op',
  ]
  for (const badOp of badOps) {
    // 잘못된 칸이 앞에 있든 뒤에 있든
    throws(() => store.apply([good, badOp]), TypeError, `뒤: ${JSON.stringify(badOp)}`)
    throws(() => store.apply([badOp, good]), TypeError, `앞: ${JSON.stringify(badOp)}`)
  }
  for (const notArray of [undefined, null, {}, good, 'ops', 3]) throws(() => store.apply(notArray), TypeError)
  // 구멍 난 배열
  const sparse = [good]
  sparse.length = 3
  throws(() => store.apply(sparse), TypeError)
  // 아무것도 바뀌지 않았고 알림도 없었다
  eq(layer.entries(), [[ID('a'), DATA(1)]])
  eq(other.entries(), [])
  eq(a.calls.length, 1)
  eq(b.calls.length, 1)
  // 같은 칸을 제대로 넣으면 된다
  await store.apply([good])
  eq(layer.entries(), [[ID('b'), DATA(2)]])
  eq(a.calls.length, 2)
})

test('apply: 쓸 수 없는 층이 끼어 있으면 Promise가 거절되고 아무것도 바뀌지 않는다', async () => {
  const store = createMemoryStore()
  const mine = store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u1' })
  const teacher = store.layer(T, { writable: false })
  eq(teacher.writable, false)
  eq(mine.writable, true)
  ok(store.layer(T) === teacher, '옵션 없이 다시 얻어도 같은 층')
  ok(store.layer(T, { writable: false }) === teacher)
  // 나중에 반대로 말하면 어느 한쪽이 틀린 것이므로 오류
  throws(() => store.layer(T, { writable: true }), Error)
  throws(() => store.layer(mine.ref, { writable: false }), Error)
  eq(teacher.writable, false)

  const a = listen(mine)
  const b = listen(teacher)
  await microtasks()
  // 바로 던지지 않고(서버가 거절하는 것과 같은 모양) Promise가 거절된다
  const promise = store.apply([
    { layer: mine, add: { [ID('a')]: DATA(1) } },
    { layer: teacher, add: { [ID('b')]: DATA(2) } },
  ])
  ok(promise instanceof Promise)
  await assert.rejects(promise, (error) => error instanceof Error && error.code === 'PERMISSION_DENIED')
  checks++
  eq(mine.size, 0, '같은 쓰기에 들어 있던 내 층도 바뀌지 않는다')
  eq(teacher.size, 0)
  eq(a.calls.length, 1)
  eq(b.calls.length, 1)
  // 없는 ID를 지우려 해도 쓰려 한 것이므로 거절된다
  await assert.rejects(store.apply([{ layer: teacher, remove: { [ID('zz')]: DATA(1) } }]), { code: 'PERMISSION_DENIED' })
  checks++
  // 아무것도 쓰지 않는 칸은 괜찮다
  await store.apply([{ layer: teacher, add: {}, remove: {} }, { layer: mine, add: { [ID('a')]: DATA(1) } }])
  eq(mine.size, 1)
  // 모양이 틀린 것은 쓸 수 없는 층이어도 바로 던진다
  throws(() => store.apply([{ layer: teacher, add: { [ID('b')]: '' } }]), TypeError)
})

// ── 처음 묶음 ──────────────────────────────────────────────────────────────

test('처음 묶음: subscribe()가 돌아온 뒤에, 딱 한 번, 가진 것 전부가 ID순으로 온다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  await store.apply([{ layer, add: { [ID('c')]: DATA(3), [ID('a')]: DATA(1), [ID('b')]: DATA(2) } }])
  const calls = []
  let returned = false
  const off = layer.subscribe((change, info) => calls.push({ change, info, returned }))
  returned = true
  eq(calls.length, 0, 'subscribe() 안에서 바로 부르지 않는다')
  eq(typeof off, 'function')
  await Promise.resolve() // 마이크로태스크 한 번이면 온다
  eq(calls.length, 1)
  eq(calls[0].returned, true)
  eq(calls[0].info, { initial: true })
  eq(calls[0].change, { add: { [ID('a')]: DATA(1), [ID('b')]: DATA(2), [ID('c')]: DATA(3) }, remove: {} })
  eq(Object.keys(calls[0].change.add), [ID('a'), ID('b'), ID('c')])
  await microtasks()
  eq(calls.length, 1, '한 번만 온다')
  // 그 뒤의 변화는 보통 알림으로
  store.apply([{ layer, remove: { [ID('b')]: DATA(2) } }])
  eq(calls.length, 2)
  eq(calls[1].info, { initial: false })
})

test('처음 묶음: 빈 층도 알린다', async () => {
  const store = createMemoryStore()
  const { calls } = listen(store.layer(T))
  eq(calls.length, 0)
  await microtasks()
  eq(calls, [{ change: { add: {}, remove: {} }, info: { initial: true } }])
})

test('처음 묶음: subscribe와 묶음 사이에 apply가 끼어도 겹치거나 빠지지 않는다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  await store.apply([{ layer, add: { [ID('a')]: DATA(1), [ID('b')]: DATA(2) } }])
  const early = listen(layer) // 먼저 듣고 있던 쪽
  await microtasks()
  const late = listen(layer) // 새로 듣는 쪽
  // 처음 묶음이 오기 전에 쓰기가 두 번 일어난다
  store.apply([{ layer, add: { [ID('c')]: DATA(3) }, remove: { [ID('a')]: DATA(1) } }])
  store.apply([{ layer, add: { [ID('d')]: DATA(4) } }])
  eq(late.calls.length, 0, '아직 처음 묶음을 못 받은 쪽에는 따로 알리지 않는다')
  eq(early.calls.length, 3, '먼저 듣던 쪽은 바로 받는다')
  await microtasks()
  // 묶음은 "전하는 순간"의 내용이다: 그 사이의 변화가 이미 들어 있다
  eq(late.calls.length, 1)
  eq(late.calls[0], { change: { add: { [ID('b')]: DATA(2), [ID('c')]: DATA(3), [ID('d')]: DATA(4) }, remove: {} }, info: { initial: true } })
  // 이제부터는 둘 다 같은 알림을 받는다
  store.apply([{ layer, remove: { [ID('d')]: DATA(4) } }])
  eq(late.calls.length, 2)
  eq(early.calls.length, 4)
  ok(late.calls[1].change === early.calls[3].change)
})

test('처음 묶음: 오기 전에 듣기를 그만두면 아무것도 오지 않는다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  await store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  const { calls, off } = listen(layer)
  off()
  off() // 여러 번 불러도 된다
  store.apply([{ layer, add: { [ID('b')]: DATA(2) } }])
  await microtasks()
  eq(calls.length, 0)
  // 묶음을 받은 뒤에 그만두면 그 뒤로 오지 않는다
  const second = listen(layer)
  await microtasks()
  eq(second.calls.length, 1)
  second.off()
  store.apply([{ layer, add: { [ID('c')]: DATA(3) } }])
  await microtasks()
  eq(second.calls.length, 1)
  // 함수가 아닌 것은 걸 수 없다
  throws(() => layer.subscribe(), TypeError)
  throws(() => layer.subscribe('fn'), TypeError)
})

test('처음 묶음: 같은 함수를 두 번 걸면 각각 따로 받는다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const calls = []
  const fn = (change, info) => calls.push(info.initial)
  const off1 = layer.subscribe(fn)
  layer.subscribe(fn)
  await microtasks()
  eq(calls, [true, true])
  off1()
  store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  eq(calls, [true, true, false], '하나를 풀어도 다른 하나는 남는다')
})

// ── 알림 도중에 또 부르기 ──────────────────────────────────────────────────

test('겹쳐 부르기: 듣는 쪽이 알림 안에서 apply를 불러도 모두가 부른 순서대로 받는다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const log = []
  let sawInside = null
  layer.subscribe((change, info) => {
    if (info.initial) return
    log.push(`A ${Object.keys(change.add).join()}`)
    if (change.add[ID('1')]) {
      store.apply([{ layer, add: { [ID('2')]: DATA(2) } }])
      // 안쪽 apply가 돌아왔을 때 그 알림은 이미 모두에게 가 있다 (apply 안에서 바로)
      sawInside = [...log]
    }
  })
  const mirror = new Map() // B는 알림만으로 층의 사본을 만든다
  layer.subscribe((change, info) => {
    if (!info.initial) log.push(`B ${Object.keys(change.add).join()}`)
    for (const id of Object.keys(change.remove)) mirror.delete(id)
    for (const [id, data] of Object.entries(change.add)) mirror.set(id, data)
  })
  await microtasks()
  store.apply([{ layer, add: { [ID('1')]: DATA(1) } }])
  // B는 1을 먼저, 2를 나중에 받는다 (뒤바뀌면 "없는 것을 지우고 지운 것을 더하는" 사본이 된다)
  eq(log, [`A ${ID('1')}`, `B ${ID('1')}`, `A ${ID('2')}`, `B ${ID('2')}`])
  eq(sawInside, log)
  eq([...mirror].sort(), layer.entries())
})

test('겹쳐 부르기: 더하자마자 다른 듣는 쪽이 지워도 사본이 맞는다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  layer.subscribe((change, info) => {
    // 새 선이 오면 바로 지워 버리는 듣는 쪽
    if (!info.initial && Object.keys(change.add).length > 0) store.apply([{ layer, remove: change.add }])
  })
  const mirror = new Map()
  const seen = []
  layer.subscribe((change) => {
    seen.push([Object.keys(change.remove).length, Object.keys(change.add).length])
    for (const id of Object.keys(change.remove)) {
      assert.ok(mirror.has(id), '사본에 없는 것을 지우라는 알림이 왔다')
      mirror.delete(id)
    }
    for (const [id, data] of Object.entries(change.add)) mirror.set(id, data)
  })
  await microtasks()
  store.apply([{ layer, add: { [ID('a')]: DATA(1), [ID('b')]: DATA(2) } }])
  eq(seen, [[0, 0], [0, 2], [2, 0]]) // 처음 묶음, 더하기, 지우기 순서
  eq(mirror.size, 0)
  eq(layer.size, 0)
})

test('겹쳐 부르기: 알림 안에서 듣기를 그만두거나 새로 걸어도 된다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const log = []
  let offB = null
  let offA = null
  let late = null
  offA = layer.subscribe((change, info) => {
    if (info.initial) return
    log.push('A')
    offB() // 아직 이 알림을 받지 못한 B를 끊는다
    offA() // 자기 자신도 끊는다
    late = listen(layer) // 알림 도중에 새로 듣기 시작한다
  })
  offB = layer.subscribe((change, info) => {
    if (!info.initial) log.push('B')
  })
  const c = listen(layer)
  await microtasks()
  store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  eq(log, ['A'], '끊긴 B는 줄 서 있던 알림도 받지 않는다')
  eq(c.calls.length, 2, '다른 듣는 쪽은 그대로 받는다')
  eq(late.calls.length, 0, '새로 건 쪽은 진행 중인 알림을 받지 않는다')
  await microtasks()
  // 새로 건 쪽은 처음 묶음으로 지금 내용을 한 번에 받는다
  eq(late.calls, [{ change: { add: { [ID('a')]: DATA(1) }, remove: {} }, info: { initial: true } }])
  store.apply([{ layer, add: { [ID('b')]: DATA(2) } }])
  eq(log, ['A'])
  eq(late.calls.length, 2)
  eq(c.calls.length, 3)
})

test('겹쳐 부르기: 처음 묶음을 받는 도중에 apply를 불러도 그 변화까지 받는다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  await store.apply([{ layer, add: { [ID('a')]: DATA(1) } }])
  const calls = []
  layer.subscribe((change, info) => {
    calls.push({ change, info })
    if (info.initial) store.apply([{ layer, add: { [ID('b')]: DATA(2) } }])
  })
  await microtasks()
  eq(calls, [
    { change: { add: { [ID('a')]: DATA(1) }, remove: {} }, info: { initial: true } },
    { change: { add: { [ID('b')]: DATA(2) }, remove: {} }, info: { initial: false } },
  ])
})

test('듣는 쪽이 여럿이고 아무 때나 듣기 시작해도, 알림만으로 만든 사본이 층과 같다', async () => {
  const rand = rng(20261201)
  const store = createMemoryStore()
  const layers = [store.layer(T), store.layer({ material: 'm1', page: 'p001', kind: 's', owner: 'u1' })]
  const ids = Array.from({ length: 30 }, (_, i) => ID(String.fromCharCode(48 + i)))
  const mirrors = []
  let nested = 0
  const addMirror = (layer) => {
    const mirror = { layer, map: new Map(), initial: 0, problems: [] }
    mirror.off = layer.subscribe((change, info) => {
      if (info.initial) {
        mirror.initial += 1
        if (mirror.map.size > 0) mirror.problems.push('처음 묶음 전에 알림이 옴')
      } else if (mirror.initial !== 1) mirror.problems.push('처음 묶음 없이 알림이 옴')
      for (const [id, data] of Object.entries(change.remove)) {
        if (mirror.map.get(id) !== data) mirror.problems.push(`지우는 값이 다름: ${id}`)
        mirror.map.delete(id)
      }
      for (const [id, data] of Object.entries(change.add)) {
        if (mirror.map.has(id)) mirror.problems.push(`이미 있는 것을 더함: ${id}`)
        mirror.map.set(id, data)
      }
      // 가끔은 알림 안에서 또 쓴다
      if (!info.initial && rand() < 0.1 && nested < 200) {
        nested += 1
        store.apply([randomOp()])
      }
    })
    mirrors.push(mirror)
  }
  const randomOp = () => {
    const layer = layers[Math.floor(rand() * layers.length)]
    const add = {}
    const remove = {}
    const n = 1 + Math.floor(rand() * 4)
    for (let i = 0; i < n; i++) {
      const id = ids[Math.floor(rand() * ids.length)]
      if (rand() < 0.5) add[id] = DATA(Math.floor(rand() * 3))
      else remove[id] = 'x'
    }
    return { layer, add, remove }
  }
  for (let step = 0; step < 600; step++) {
    const r = rand()
    if (r < 0.08) addMirror(layers[Math.floor(rand() * layers.length)])
    else if (r < 0.1 && mirrors.length > 0) {
      // 듣기를 그만둔 사본은 견주지 않는다
      const [gone] = mirrors.splice(Math.floor(rand() * mirrors.length), 1)
      gone.off()
    } else if (r < 0.2) await Promise.resolve() // 가끔 마이크로태스크가 돌 틈을 준다
    else store.apply(rand() < 0.2 ? [randomOp(), randomOp()] : [randomOp()])
  }
  await microtasks()
  ok(mirrors.length > 20, `사본 ${mirrors.length}개`)
  ok(nested > 10, `알림 안에서 쓴 횟수 ${nested}`)
  for (const mirror of mirrors) {
    assert.deepStrictEqual(mirror.problems, [])
    assert.equal(mirror.initial, 1, '처음 묶음은 딱 한 번')
    assert.deepStrictEqual([...mirror.map].sort(), mirror.layer.entries())
  }
  checks += mirrors.length * 3
})

test('듣는 쪽이 오류를 내도 저장소와 다른 듣는 쪽은 멈추지 않는다', async () => {
  const errors = []
  const store = createMemoryStore({ onListenerError: (error) => errors.push(error) })
  const layer = store.layer(T)
  const boom = new Error('듣는 쪽 오류')
  layer.subscribe((change, info) => {
    if (!info.initial) throw boom
  })
  const { calls } = listen(layer)
  await microtasks()
  const promise = store.apply([{ layer, add: { [ID('a')]: DATA(1) } }]) // 던지지 않는다
  eq(layer.get(ID('a')), DATA(1))
  eq(calls.length, 2, '뒤에 있는 듣는 쪽도 알림을 받는다')
  eq(errors, [boom])
  await promise
  // 처음 묶음을 받다가 낸 오류도 같은 곳으로 간다
  const boom2 = new Error('처음 묶음에서 낸 오류')
  layer.subscribe(() => {
    throw boom2
  })
  const late = listen(layer)
  await microtasks()
  eq(errors, [boom, boom2])
  eq(late.calls.length, 1, '뒤이어 건 듣는 쪽의 처음 묶음은 그대로 온다')
  // 오류를 받는 함수가 오류를 내도 저장소는 멈추지 않는다 (그 오류는 나중에 다시 던져진다 → 아래 시험)
  eq(layer.entries(), [[ID('a'), DATA(1)]])
})

test('듣는 쪽 오류는 숨기지 않는다: 기본값은 나중에 다시 던지기', () => {
  const url = new URL('../../src/board/store/memoryStore.js', import.meta.url).href
  const code = `
    import { createMemoryStore } from ${JSON.stringify(url)}
    const store = createMemoryStore()
    const layer = store.layer({ material: 'm1', page: 'p001', kind: 't' })
    layer.subscribe((change, info) => { if (!info.initial) throw new Error('listener-boom') })
    await new Promise((resolve) => setTimeout(resolve, 0))
    store.apply([{ layer, add: { a: 'x' } }])
    console.log('apply-returned size=' + layer.size)
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000 })
  ok(result.stdout.includes('apply-returned size=1'), `apply는 오류 없이 끝나야 한다: ${result.stdout} ${result.stderr}`)
  ok(result.stderr.includes('listener-boom'), '오류가 콘솔에 드러나야 한다')
  ok(result.status !== 0, '잡지 않은 오류로 끝난다')
})

// ── 순서 ───────────────────────────────────────────────────────────────────

test('entries: 마지막 글자만 다른 ID도 글자순(-, 숫자, 대문자, _, 소문자)으로', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  // 저장 형식의 64글자 순서. 이 순서가 곧 값의 순서이고 글자순이다
  const ALPHABET = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz'
  const lasts = ['z', 'a', '_', 'Z', 'A', '9', '0', '-', 'm', 'M', '5']
  const add = {}
  for (const last of lasts) add[ID(last)] = DATA(last)
  await store.apply([{ layer, add }])
  const expected = [...lasts].sort((x, y) => ALPHABET.indexOf(x) - ALPHABET.indexOf(y))
  eq(expected, ['-', '0', '5', '9', 'A', 'M', 'Z', '_', 'a', 'm', 'z'])
  eq(layer.entries().map(([id]) => id), expected.map(ID))
  eq(layer.entries().map(([, data]) => data), expected.map(DATA))
  // 한 글자 긴 ID(400개에서 나뉜 선 등)는 바로 뒤에 온다
  await store.apply([{ layer, add: { [`${ID('5')}-`]: DATA('x') } }])
  const order = layer.entries().map(([id]) => id)
  eq(order.indexOf(`${ID('5')}-`), order.indexOf(ID('5')) + 1)
  // 처음 묶음도 같은 순서
  const { calls } = listen(layer)
  await microtasks()
  eq(Object.keys(calls[0].change.add), order)
})

test('entries: 넣은 순서와 상관없이 ID순이고, 부를 때마다 새 배열이다', async () => {
  const rand = rng(7)
  const store = createMemoryStore()
  const layer = store.layer(T)
  const reference = new Map()
  const pool = Array.from({ length: 200 }, (_, i) => `id${String(Math.floor(rand() * 1e9)).padStart(9, '0')}${i}`)
  for (let step = 0; step < 2000; step++) {
    const id = pool[Math.floor(rand() * pool.length)]
    if (rand() < 0.6) {
      const data = DATA(step)
      reference.set(id, data)
      store.apply([{ layer, add: { [id]: data } }])
    } else {
      reference.delete(id)
      store.apply([{ layer, remove: { [id]: 'x' } }])
    }
    if (step % 97 === 0) {
      assert.deepStrictEqual(layer.entries(), [...reference].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
      assert.equal(layer.size, reference.size)
      checks += 2
    }
  }
  const a = layer.entries()
  const b = layer.entries()
  eq(a, b)
  ok(a !== b && a[0] !== b[0])
  a.length = 0 // 돌려받은 배열을 바꿔도 저장소는 그대로다
  eq(layer.entries(), b)
})

test("entries: '__proto__' 같은 ID도 보통 ID처럼 다룬다", async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const add = JSON.parse('{"__proto__":"1pX","constructor":"1pY","toString":"1pZ"}')
  const { calls } = listen(layer)
  await microtasks()
  await store.apply([{ layer, add }])
  eq(layer.size, 3)
  eq(layer.get('__proto__'), '1pX')
  eq(layer.entries(), [['__proto__', '1pX'], ['constructor', '1pY'], ['toString', '1pZ']])
  eq(Object.keys(calls[1].change.add), ['__proto__', 'constructor', 'toString'])
  eq(Object.entries(calls[1].change.add), layer.entries())
  eq(layer.has('hasOwnProperty'), false)
  const late = listen(layer)
  await microtasks()
  eq(Object.entries(late.calls[0].change.add), layer.entries())
  await store.apply([{ layer, remove: add }])
  eq(layer.size, 0)
})

test('entries: 선 1,000개, 10,000개에서도 금방 끝난다', async () => {
  const rand = rng(99)
  const store = createMemoryStore()
  const layer = store.layer(T)
  const N = 10000
  const ids = Array.from({ length: N }, (_, i) => `-P${String(i).padStart(8, '0')}${String(Math.floor(rand() * 1e9)).padStart(10, '0')}`)
  const t0 = performance.now()
  // 쓰는 순서대로 하나씩 (ID가 커지는 순서)
  for (let i = 0; i < 1000; i++) store.apply([{ layer, add: { [ids[i]]: DATA(i) } }])
  // 선 하나를 쓸 때마다 entries()를 불러도 된다 (1,000개 × 1,000번)
  for (let i = 0; i < 1000; i++) layer.entries()
  const tSmall = performance.now() - t0
  // 나머지 9,000개를 뒤섞인 순서로 한 번에 더하고, 절반을 한 번에 지운다
  const rest = ids.slice(1000)
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const swap = rest[i]
    rest[i] = rest[j]
    rest[j] = swap
  }
  const bulkAdd = Object.fromEntries(rest.map((id, i) => [id, DATA(i)]))
  const bulkRemove = Object.fromEntries(ids.filter((_, i) => i % 2 === 0).map((id) => [id, 'x']))
  const t1 = performance.now()
  store.apply([{ layer, add: bulkAdd }])
  const afterAdd = layer.entries()
  store.apply([{ layer, remove: bulkRemove }])
  const afterRemove = layer.entries()
  // 맨 뒤 선을 지우고(되돌리기) entries()를 부르기를 200번, 가운데 선을 지우고 부르기를 200번
  for (let i = N - 1; i > N - 400; i -= 2) {
    store.apply([{ layer, remove: { [ids[i]]: 'x' } }])
    layer.entries()
  }
  for (let i = 5001; i < 5401; i += 2) {
    store.apply([{ layer, remove: { [ids[i]]: 'x' } }])
    layer.entries()
  }
  const tLarge = performance.now() - t1
  eq(afterAdd.length, N)
  eq(afterAdd.map(([id]) => id), [...ids].sort())
  eq(afterRemove.map(([id]) => id), ids.filter((_, i) => i % 2 === 1).sort())
  eq(layer.size, N / 2 - 400)
  console.log(`store-memory: 선 1,000개 쓰기 + entries() 1,000번 ${tSmall.toFixed(1)}ms, 10,000개에서 한꺼번에 더하기·지우기 + 하나씩 지우며 entries() 400번 ${tLarge.toFixed(1)}ms`)
  // 시간은 컴퓨터마다 다르므로 넉넉한 한계만 둔다 (보통 각각 수십 ms)
  ok(tSmall < 3000, `1,000개: ${tSmall}ms`)
  ok(tLarge < 5000, `10,000개: ${tLarge}ms`)
})

// ── 되돌리기 ───────────────────────────────────────────────────────────────

test('되돌리기: 3개를 쓰고 2개를 한 번에 지운 뒤 뒤집어 적용하면 같은 ID로 돌아온다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const { calls } = listen(layer)
  await microtasks()
  const [s1, s2, s3] = [ID('1'), ID('2'), ID('3')]
  for (const [id, n] of [[s1, 1], [s2, 2], [s3, 3]]) store.apply([{ layer, add: { [id]: DATA(n) } }])
  const before = layer.entries()
  eq(before, [[s1, DATA(1)], [s2, DATA(2)], [s3, DATA(3)]])
  // 지우개로 한 번 끌어 s1과 s3을 지운다 = 기록 한 칸
  const erase = { type: 'ink', ops: [{ layer: layer.ref, add: {}, remove: { [s1]: layer.get(s1), [s3]: layer.get(s3) } }] }
  store.apply(entryToOps(erase, store))
  eq(layer.entries(), [[s2, DATA(2)]])
  // 되돌리기
  store.apply(entryToOps(invertEntry(erase), store))
  eq(layer.entries(), before, '같은 ID, 같은 값, 같은 순서')
  eq(calls[calls.length - 1], { change: { add: { [s1]: DATA(1), [s3]: DATA(3) }, remove: {} }, info: { initial: false } })
  // 다시하기는 칸을 그대로 적용, 또 되돌리면 또 돌아온다
  store.apply(entryToOps(erase, store))
  eq(layer.entries(), [[s2, DATA(2)]])
  store.apply(entryToOps(invertEntry(erase), store))
  eq(layer.entries(), before)
  // 쓴 것을 되돌리면 사라지고, 다시 하면 제자리(ID순)로 돌아온다
  const draw = { type: 'ink', ops: [{ layer: layer.ref, add: { [s2]: DATA(2) }, remove: {} }] }
  store.apply(entryToOps(invertEntry(draw), store))
  eq(layer.entries(), [[s1, DATA(1)], [s3, DATA(3)]])
  store.apply(entryToOps(draw, store))
  eq(layer.entries(), before)
})

test('되돌리기: 두 사람이 같은 선을 지우고 둘 다 되돌려도 선은 하나', async () => {
  // 조사(rtdb-format 16)에서 실제 SDK로 확인한 것과 같은 결과여야 한다
  const store = createMemoryStore()
  const layer = store.layer({ material: 'm1', page: 'p001', kind: 'g', owner: 'g3' })
  await store.apply([{ layer, add: { [ID('4')]: DATA(4) } }])
  const eraseA = { type: 'ink', ops: [{ layer: layer.ref, add: {}, remove: { [ID('4')]: DATA(4) } }] }
  const eraseB = structuredClone(eraseA)
  store.apply(entryToOps(eraseA, store))
  store.apply(entryToOps(eraseB, store)) // 이미 없는 것을 지움: 조용히 건너뛴다
  eq(layer.size, 0)
  store.apply(entryToOps(invertEntry(eraseA), store))
  store.apply(entryToOps(invertEntry(eraseB), store)) // 이미 같은 값으로 있음: 조용히 건너뛴다
  eq(layer.entries(), [[ID('4'), DATA(4)]])
})

// ── 페이지에 딸린 작은 값 ──────────────────────────────────────────────────

test('props: 같은 자료·페이지에는 같은 객체, 값 넣고 읽기', async () => {
  const store = createMemoryStore()
  const props = store.props({ material: 'm1', page: 'p001' })
  ok(props === store.props({ page: 'p001', material: 'm1' }))
  ok(props === store.props(store.layer(T).ref), '층의 ref를 넣어도 된다 (자료와 페이지만 본다)')
  ok(props !== store.props({ material: 'm1', page: 'p002' }))
  ok(props !== createMemoryStore().props({ material: 'm1', page: 'p001' }))
  eq(props.ref, { material: 'm1', page: 'p001' })
  eq(props.get('rot'), undefined)
  eq(props.all(), {})
  const promise = props.set('rot', 90)
  ok(promise instanceof Promise)
  eq(props.get('rot'), 90, '기다리지 않아도 바로 읽힌다')
  eq(await promise, undefined)
  await props.set('note', 'abc')
  await props.set('flag', false)
  await props.set('zero', 0)
  eq(props.all(), { flag: false, note: 'abc', rot: 90, zero: 0 })
  eq(Object.keys(props.all()), ['flag', 'note', 'rot', 'zero'])
  const copy = props.all()
  copy.rot = 180
  eq(props.get('rot'), 90, 'all()은 복사본')
  for (const ref of [undefined, null, {}, { material: 'm1' }, { material: '', page: 'p001' }, { material: 'm1', page: 7 }]) {
    throws(() => store.props(ref), TypeError, JSON.stringify(ref))
  }
})

test('props: 값이 달라졌을 때만 그 자리에서 알리고, undefined·null은 지운다', async () => {
  const store = createMemoryStore()
  const props = store.props({ material: 'm1', page: 'p001' })
  const calls = []
  props.subscribe((key, value) => calls.push([key, value]))
  await microtasks()
  eq(calls, [], '값이 없으면 다시 알려 줄 것도 없다')
  props.set('rot', 90)
  eq(calls, [['rot', 90]], 'set 안에서 바로')
  props.set('rot', 90)
  eq(calls.length, 1, '같은 값이면 알리지 않는다')
  props.set('rot', 180)
  eq(calls[1], ['rot', 180])
  props.set('rot', undefined)
  eq(calls[2], ['rot', undefined])
  eq(props.get('rot'), undefined)
  eq(props.all(), {})
  props.set('rot', null) // 없는 것을 지우기
  props.set('other', undefined)
  eq(calls.length, 3)
  props.set('rot', 0)
  props.set('rot', null)
  eq(calls.slice(3), [['rot', 0], ['rot', undefined]])
  // 다른 페이지의 값은 서로 상관없다
  store.props({ material: 'm1', page: 'p002' }).set('rot', 270)
  eq(calls.length, 5)
  eq(props.get('rot'), undefined)
})

test('props: subscribe는 지금 있는 값들을 subscribe()가 돌아온 뒤에 다시 알려 준다', async () => {
  const store = createMemoryStore()
  const props = store.props({ material: 'm1', page: 'p001' })
  await props.set('rot', 90)
  await props.set('a', 'x')
  const calls = []
  const off = props.subscribe((key, value) => calls.push([key, value]))
  eq(calls, [])
  props.set('rot', 180) // 다시 알려 주기 전에 바뀐 값: 따로 오지 않고 새 값으로 한 번만
  eq(calls, [])
  await microtasks()
  eq(calls, [['a', 'x'], ['rot', 180]])
  props.set('rot', 270)
  eq(calls.length, 3)
  off()
  props.set('rot', 0)
  eq(calls.length, 3)
  // 다시 알려 주기 전에 그만두면 아무것도 오지 않는다
  const never = []
  props.subscribe((key, value) => never.push([key, value]))()
  await microtasks()
  eq(never, [])
  throws(() => props.subscribe(null), TypeError)
})

test('props: 알림 안에서 또 set을 불러도 부른 순서대로 온다', async () => {
  const store = createMemoryStore()
  const props = store.props({ material: 'm1', page: 'p001' })
  const log = []
  props.subscribe((key, value) => {
    log.push(`A ${key}=${value}`)
    if (key === 'rot' && value === 90) props.set('rot', 180)
  })
  props.subscribe((key, value) => log.push(`B ${key}=${value}`))
  await microtasks()
  props.set('rot', 90)
  eq(log, ['A rot=90', 'B rot=90', 'A rot=180', 'B rot=180'])
  eq(props.get('rot'), 180)
})

test('props: 작은 값(글자열·숫자·참/거짓)만 받는다', () => {
  const store = createMemoryStore()
  const props = store.props({ material: 'm1', page: 'p001' })
  for (const bad of [{ rot: 90 }, [90], NaN, Infinity, () => 90, Symbol('x'), 10n]) throws(() => props.set('rot', bad), TypeError)
  for (const badKey of ['', undefined, null, 3, {}]) throws(() => props.set(badKey, 90), TypeError)
  eq(props.all(), {})
})
