// 되돌리기 / 다시하기 기록 시험 (docs/board-design.md 4.6).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { History, invertEntry, entryToOps } from '../../src/board/store/history.js'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'
import { HISTORY_LIMIT } from '../../src/board/config.js'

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
after(() => console.log(`store-history: 확인 ${checks}건`))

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
const deepFreeze = (value) => {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

const T = { material: 'm1', page: 'p001', kind: 't' }
const S = { material: 'm1', page: 'p001', kind: 's', owner: 'u1' }
const PAGE = { material: 'm1', page: 'p001' }
// 선 하나를 쓴 칸, 선들을 지운 칸, 회전한 칸
const draw = (id, data = `1p-${id}`) => ({ type: 'ink', ops: [{ layer: T, add: { [id]: data }, remove: {} }] })
const erase = (...list) => ({ type: 'ink', ops: [{ layer: T, add: {}, remove: Object.fromEntries(list.map((id) => [id, `1p-${id}`])) }] })
const rotate = (from, to) => ({ type: 'rotate', page: PAGE, from, to })

// ── History ────────────────────────────────────────────────────────────────

test('처음에는 되돌릴 것도 다시 할 것도 없다', () => {
  const history = new History()
  eq(history.canUndo, false)
  eq(history.canRedo, false)
  eq(history.undo(), null)
  eq(history.redo(), null)
  eq(HISTORY_LIMIT, 1000)
})

test('undo와 redo는 넣었던 바로 그 객체를 돌려준다', () => {
  const history = new History()
  const a = draw('a')
  const b = erase('a')
  const c = rotate(0, 90)
  eq(history.push(a), true)
  eq(history.push(b), true)
  eq(history.push(c), true)
  eq(history.canUndo, true)
  eq(history.canRedo, false)
  // 최근 것부터 꺼낸다. 뒤집지도 복사하지도 않은 그 객체다
  ok(history.undo() === c)
  ok(history.undo() === b)
  eq(history.canUndo, true)
  eq(history.canRedo, true)
  ok(history.redo() === b, '가장 최근에 되돌린 것부터 다시 한다')
  ok(history.redo() === c)
  eq(history.redo(), null)
  eq(history.canRedo, false)
  ok(history.undo() === c)
  ok(history.undo() === b)
  ok(history.undo() === a)
  eq(history.undo(), null)
  eq(history.canUndo, false)
  eq(history.canRedo, true)
  ok(history.redo() === a)
})

test('넣은 칸의 내용을 절대 바꾸지 않는다', () => {
  const history = new History({ limit: 3 })
  const entries = [draw('a'), erase('a', 'b'), rotate(90, 180), draw('c')].map(deepFreeze)
  const copies = structuredClone(entries)
  // 얼린 객체를 바꾸려 하면 오류가 나므로, 오류 없이 끝나면 바꾸지 않은 것이다
  for (const entry of entries) history.push(entry)
  history.undo()
  history.undo()
  history.redo()
  history.drop(entries[2])
  for (const entry of entries) invertEntry(entry)
  history.clear()
  eq(entries, copies)
})

test('push: 새로 한 일을 넣으면 다시하기 목록을 비운다', () => {
  const history = new History()
  history.push(draw('a'))
  history.push(draw('b'))
  history.undo()
  eq(history.canRedo, true)
  const c = draw('c')
  history.push(c)
  eq(history.canRedo, false)
  eq(history.redo(), null)
  ok(history.undo() === c)
  eq(history.undo().ops[0].add, { a: '1p-a' }) // b는 사라졌고 그 앞의 a가 나온다
  eq(history.undo(), null)
})

test('push: 빈 칸은 넣지 않고 false, 다시하기 목록도 그대로 둔다', () => {
  const history = new History()
  const empties = [
    { type: 'ink', ops: [] },
    { type: 'ink', ops: [{ layer: T, add: {}, remove: {} }] },
    { type: 'ink', ops: [{ layer: T }] },
    { type: 'ink', ops: [{ layer: T, add: null, remove: undefined }] },
    { type: 'ink', ops: [{ layer: T, add: {}, remove: {} }, { layer: S, add: {}, remove: {} }] },
    rotate(90, 90), // 돌리지 않은 회전
  ]
  for (const entry of empties) eq(history.push(entry), false, JSON.stringify(entry))
  eq(history.canUndo, false)
  // 지우개를 끌었지만 아무 선도 안 걸린 경우: 다시하기가 사라지면 안 된다
  const a = draw('a')
  history.push(a)
  history.undo()
  eq(history.push({ type: 'ink', ops: [{ layer: T, add: {}, remove: {} }] }), false)
  eq(history.canRedo, true)
  ok(history.redo() === a)
  // 여러 칸 가운데 하나라도 내용이 있으면 넣는다
  eq(history.push({ type: 'ink', ops: [{ layer: T, add: {}, remove: {} }, { layer: S, add: {}, remove: { x: '1p' } }] }), true)
  eq(history.push({ type: 'ink', ops: [{ layer: T, add: { y: '1p' } }] }), true)
  eq(history.push(rotate(0, 270)), true)
})

test('push: 모양이 틀린 칸은 넣을 때 바로 오류', () => {
  const history = new History()
  const bad = [
    undefined,
    null,
    'ink',
    42,
    {},
    { type: 'move' },
    { type: 'INK', ops: [] },
    { type: 'ink' },
    { type: 'ink', ops: {} },
    { type: 'ink', ops: [null] },
    { type: 'ink', ops: [{ add: { a: '1p' } }] }, // 층이 없음
    { type: 'ink', ops: [{ layer: 'm1/p001/t', add: { a: '1p' } }] },
    { type: 'ink', ops: [{ layer: T, add: ['a'] }] },
    { type: 'ink', ops: [{ layer: T, remove: 'a' }] },
    { type: 'rotate', from: 0, to: 90 }, // 페이지가 없음
  ]
  for (const entry of bad) throws(() => history.push(entry), Error, JSON.stringify(entry))
  throws(() => history.push({ type: 'move' }), /모르는 기록 종류/)
  eq(history.canUndo, false)
  eq(history.canRedo, false)
})

test('limit: 넘치면 가장 오래된 칸부터 버린다', () => {
  const history = new History({ limit: 3 })
  const entries = ['a', 'b', 'c', 'd', 'e'].map((id) => draw(id))
  for (const entry of entries) history.push(entry)
  ok(history.undo() === entries[4])
  ok(history.undo() === entries[3])
  ok(history.undo() === entries[2])
  eq(history.undo(), null, '3칸까지만 되돌릴 수 있다')
  // 되돌린 것을 다시 해도 3칸을 넘지 않는다
  ok(history.redo() === entries[2])
  ok(history.redo() === entries[3])
  ok(history.redo() === entries[4])
  eq(history.redo(), null)
  history.push(draw('f'))
  let count = 0
  while (history.undo()) count++
  eq(count, 3)
})

test('limit: 기본은 1000칸', () => {
  const history = new History()
  const entries = Array.from({ length: 1005 }, (_, i) => draw(`s${String(i).padStart(4, '0')}`))
  for (const entry of entries) history.push(entry)
  let count = 0
  let last = null
  for (let entry = history.undo(); entry; entry = history.undo()) {
    count++
    last = entry
  }
  eq(count, 1000)
  ok(last === entries[5], '가장 오래된 5칸이 버려졌다')
  // limit 1도 된다
  const one = new History({ limit: 1 })
  one.push(entries[0])
  one.push(entries[1])
  ok(one.undo() === entries[1])
  eq(one.undo(), null)
  for (const limit of [0, -1, 1.5, NaN, Infinity, '10', null]) throws(() => new History({ limit }), RangeError, String(limit))
  ok(new History({}) instanceof History)
  ok(new History({ limit: undefined }).push(entries[0]))
})

test('drop: 그 칸을 두 목록에서 뺀다 (서버가 거절한 쓰기)', () => {
  const history = new History()
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => draw(id))
  for (const entry of [a, b, c, d]) history.push(entry)
  history.undo() // d는 다시하기 목록에
  // 되돌리기 목록 가운데에서
  eq(history.drop(b), true)
  // 다시하기 목록에서
  eq(history.drop(d), true)
  eq(history.canRedo, false)
  eq(history.drop(d), false, '이미 없는 칸')
  eq(history.drop(draw('a')), false, '내용이 같아도 다른 객체는 빼지 않는다')
  eq(history.drop(undefined), false)
  ok(history.undo() === c)
  ok(history.undo() === a)
  eq(history.undo(), null)
  // 순서는 그대로다
  ok(history.redo() === a)
  ok(history.redo() === c)
  // 같은 객체가 두 번 들어 있었으면 둘 다 뺀다
  history.push(d)
  history.push(d)
  history.undo()
  eq(history.drop(d), true)
  ok(history.undo() === c)
  eq(history.canRedo, true) // 방금 되돌린 c만 남았다
  ok(history.redo() === c)
  eq(history.redo(), null)
})

test('clear: 두 목록을 모두 비운다', () => {
  const history = new History()
  history.push(draw('a'))
  history.push(draw('b'))
  history.undo()
  eq([history.canUndo, history.canRedo], [true, true])
  history.clear()
  eq([history.canUndo, history.canRedo], [false, false])
  eq(history.undo(), null)
  eq(history.redo(), null)
  eq(history.push(draw('c')), true)
  eq(history.canUndo, true)
})

test('아무렇게나 눌러도 기준(배열 두 개)과 똑같이 움직인다', () => {
  const rand = rng(4242)
  const limit = 7
  const history = new History({ limit })
  let undoRef = []
  let redoRef = []
  const made = []
  for (let step = 0; step < 5000; step++) {
    const r = rand()
    if (r < 0.4) {
      const entry = rand() < 0.1 ? erase() : draw(`s${step}`) // 열에 하나는 빈 칸
      made.push(entry)
      const pushed = history.push(entry)
      const empty = Object.keys(entry.ops[0].add).length + Object.keys(entry.ops[0].remove).length === 0
      assert.equal(pushed, !empty)
      if (pushed) {
        redoRef = []
        undoRef.push(entry)
        if (undoRef.length > limit) undoRef.shift()
      }
    } else if (r < 0.65) {
      const expected = undoRef.length ? undoRef.pop() : null
      if (expected) redoRef.push(expected)
      assert.ok(history.undo() === expected)
    } else if (r < 0.9) {
      const expected = redoRef.length ? redoRef.pop() : null
      if (expected) undoRef.push(expected)
      assert.ok(history.redo() === expected)
    } else if (r < 0.98 && made.length > 0) {
      const target = made[Math.floor(rand() * made.length)]
      const had = undoRef.includes(target) || redoRef.includes(target)
      undoRef = undoRef.filter((entry) => entry !== target)
      redoRef = redoRef.filter((entry) => entry !== target)
      assert.equal(history.drop(target), had)
    } else {
      history.clear()
      undoRef = []
      redoRef = []
    }
    assert.equal(history.canUndo, undoRef.length > 0)
    assert.equal(history.canRedo, redoRef.length > 0)
    assert.ok(undoRef.length <= limit)
  }
  checks += 5000
})

// ── invertEntry ────────────────────────────────────────────────────────────

test('invertEntry: ink — 칸마다 add ↔ remove, 칸 순서도 뒤집는다', () => {
  const entry = {
    type: 'ink',
    ops: [
      { layer: T, add: { a: '1p-a', b: '1p-b' }, remove: {} },
      { layer: S, add: { c: '1p-c' }, remove: { d: '1p-d', e: '1p-e' } },
    ],
  }
  const inverted = invertEntry(entry)
  eq(inverted, {
    type: 'ink',
    ops: [
      { layer: S, add: { d: '1p-d', e: '1p-e' }, remove: { c: '1p-c' } },
      { layer: T, add: {}, remove: { a: '1p-a', b: '1p-b' } },
    ],
  })
  // 새 객체다 (받은 칸과 아무것도 나눠 갖지 않는다. 층을 가리키는 값만 그대로 쓴다)
  ok(inverted !== entry && inverted.ops !== entry.ops)
  ok(inverted.ops[0] !== entry.ops[1] && inverted.ops[0].add !== entry.ops[1].remove && inverted.ops[0].remove !== entry.ops[1].add)
  ok(inverted.ops[0].layer === S && inverted.ops[1].layer === T)
  // 뒤집은 것을 고쳐도 원래 칸은 그대로다
  inverted.ops[0].add.zzz = '1p'
  eq(entry.ops[1].remove, { d: '1p-d', e: '1p-e' })
})

test('invertEntry: rotate — from ↔ to', () => {
  const entry = rotate(90, 180)
  const inverted = invertEntry(entry)
  eq(inverted, { type: 'rotate', page: PAGE, from: 180, to: 90 })
  ok(inverted !== entry)
  eq(entry, rotate(90, 180))
  eq(invertEntry(rotate(270, 0)), rotate(0, 270))
})

test('invertEntry: 두 번 뒤집으면 처음과 똑같다', () => {
  const rand = rng(77)
  const idMap = () => {
    const out = {}
    const n = Math.floor(rand() * 4)
    for (let i = 0; i < n; i++) out[`-P${Math.floor(rand() * 1e9)}`] = `1p${Math.floor(rand() * 1e6)}`
    return out
  }
  const entries = [draw('a'), erase('a', 'b', 'c'), rotate(0, 90), rotate(270, 0), { type: 'ink', ops: [] }]
  for (let i = 0; i < 300; i++) {
    const ops = []
    const n = 1 + Math.floor(rand() * 4)
    for (let k = 0; k < n; k++) {
      const op = { layer: rand() < 0.5 ? T : S }
      // add나 remove가 아예 없는 칸, null인 칸도 섞는다
      const shape = rand()
      if (shape < 0.7) {
        op.add = idMap()
        op.remove = idMap()
      } else if (shape < 0.8) op.add = idMap()
      else if (shape < 0.9) op.remove = idMap()
      else {
        op.add = null
        op.remove = idMap()
      }
      ops.push(op)
    }
    entries.push({ type: 'ink', ops })
  }
  // 칸에 다른 정보(예: 3번에서 붙일 표시)가 더 있어도 그대로 남는다
  entries.push({ type: 'ink', ops: [{ layer: T, add: { a: '1p' }, remove: {}, note: 'x' }], label: 'pen' })
  entries.push({ type: 'rotate', page: PAGE, from: 0, to: 90, label: 'rot' })
  for (const entry of entries) {
    const copy = structuredClone(entry)
    const twice = invertEntry(invertEntry(entry))
    assert.deepStrictEqual(twice, entry)
    assert.deepStrictEqual(entry, copy, '받은 칸이 바뀜')
    assert.ok(twice !== entry)
    // JSON으로 옮겨도 같다 (평범한 자료)
    assert.deepStrictEqual(JSON.parse(JSON.stringify(invertEntry(entry))), JSON.parse(JSON.stringify(invertEntry(copy))))
  }
  checks += entries.length * 4
  eq(invertEntry(entries[entries.length - 2]).label, 'pen')
  eq(invertEntry(entries[entries.length - 2]).ops[0].note, 'x')
})

test('invertEntry: 모르는 종류는 오류', () => {
  throws(() => invertEntry({ type: 'move', from: 1, to: 2 }), Error)
  throws(() => invertEntry({ type: 'move' }), /모르는 기록 종류/)
  throws(() => invertEntry({}), Error)
  throws(() => invertEntry(null), Error)
  throws(() => invertEntry(undefined), Error)
  throws(() => invertEntry({ type: 'ink' }), Error)
})

// ── entryToOps ─────────────────────────────────────────────────────────────

test('entryToOps: 층을 가리키는 값(ref)을 저장소의 층으로 바꾼다', () => {
  const store = createMemoryStore()
  const entry = {
    type: 'ink',
    ops: [
      { layer: T, add: { a: '1p-a' }, remove: {} },
      { layer: S, add: {}, remove: { b: '1p-b' } },
    ],
  }
  const ops = entryToOps(entry, store)
  eq(ops.length, 2)
  ok(ops[0].layer === store.layer(T) && ops[1].layer === store.layer(S))
  eq([ops[0].add, ops[0].remove], [{ a: '1p-a' }, {}])
  eq([ops[1].add, ops[1].remove], [{}, { b: '1p-b' }])
  eq(Object.keys(ops[0]).sort(), ['add', 'layer', 'remove'])
  // add나 remove가 없는 칸은 빈 묶음으로 채운다
  eq(entryToOps({ type: 'ink', ops: [{ layer: T, add: { a: '1p' } }] }, store)[0].remove, {})
  eq(entryToOps({ type: 'ink', ops: [{ layer: T, remove: { a: '1p' } }] }, store)[0].add, {})
  eq(entryToOps({ type: 'ink', ops: [] }, store), [])
  // 받은 칸은 그대로다
  eq(entry.ops[0].layer, T)
})

test('entryToOps: ink 칸이 아니거나 저장소가 없으면 오류', () => {
  const store = createMemoryStore()
  throws(() => entryToOps(rotate(0, 90), store), /ink 칸만/)
  throws(() => entryToOps({ type: 'move' }, store), Error)
  throws(() => entryToOps(null, store), Error)
  throws(() => entryToOps(draw('a')), TypeError)
  throws(() => entryToOps(draw('a'), {}), TypeError)
  // 층을 가리키는 값이 틀리면 저장소가 알려 준다
  throws(() => entryToOps({ type: 'ink', ops: [{ layer: { material: 'm1', page: 'p001', kind: 'x' }, add: {} }] }, store), TypeError)
})

// ── 저장소와 함께 ──────────────────────────────────────────────────────────

test('되돌리기 → 다시하기를 저장소에 적용하면 처음과 끝이 맞는다', () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const history = new History()
  const apply = (entry) => store.apply(entryToOps(entry, store))
  const act = (entry) => {
    if (history.push(entry)) apply(entry)
  }
  const undo = () => {
    const entry = history.undo()
    if (entry) apply(invertEntry(entry))
    return entry
  }
  const redo = () => {
    const entry = history.redo()
    if (entry) apply(entry)
    return entry
  }
  const ids = () => layer.entries().map(([id]) => id)

  act(draw('s1'))
  act(draw('s2'))
  act(draw('s3'))
  eq(ids(), ['s1', 's2', 's3'])
  // 지우개로 한 번 끌어 두 개를 지운다 = 한 칸
  act({ type: 'ink', ops: [{ layer: layer.ref, add: {}, remove: { s1: layer.get('s1'), s3: layer.get('s3') } }] })
  eq(ids(), ['s2'])
  undo()
  eq(layer.entries(), [['s1', '1p-s1'], ['s2', '1p-s2'], ['s3', '1p-s3']], '되돌리기 한 번에 두 선이 같은 ID로 돌아온다')
  undo()
  eq(ids(), ['s1', 's2'])
  undo()
  eq(ids(), ['s1'])
  redo()
  eq(ids(), ['s1', 's2'], '다시 하면 같은 ID로, 제자리에')
  redo()
  redo()
  eq(ids(), ['s2'])
  eq(redo(), null)
  // 새로 쓰면 다시하기는 사라진다
  undo()
  act(draw('s4'))
  eq(history.canRedo, false)
  eq(ids(), ['s1', 's2', 's3', 's4'])
  // 끝까지 되돌리면 빈 층
  while (undo());
  eq(ids(), [])
  // 끝까지 다시 하면 마지막 모습
  while (redo());
  eq(ids(), ['s1', 's2', 's3', 's4'])
})

test('아무렇게나 쓰고 지우고 되돌려도: 끝까지 되돌리면 처음 모습, 끝까지 다시 하면 마지막 모습', () => {
  const rand = rng(31337)
  const store = createMemoryStore()
  const layers = [store.layer(T), store.layer(S)]
  const snapshot = () => layers.map((layer) => layer.entries())
  // 기록에 없는 "다른 사람이 쓴 선"을 미리 깔아 둔다
  store.apply([{ layer: layers[0], add: { other1: '1p-o1', other2: '1p-o2' } }])
  const start = snapshot()
  const history = new History({ limit: 10000 })
  let serial = 0
  for (let step = 0; step < 400; step++) {
    const r = rand()
    if (r < 0.5) {
      // 선 하나(가끔 둘: 400개에서 나뉜 선)를 쓴다
      const layer = layers[Math.floor(rand() * 2)]
      const add = {}
      const n = rand() < 0.2 ? 2 : 1
      for (let i = 0; i < n; i++) add[`mine${String(serial++).padStart(5, '0')}`] = `1p${serial}`
      const entry = { type: 'ink', ops: [{ layer: layer.ref, add, remove: {} }] }
      history.push(entry)
      store.apply(entryToOps(entry, store))
    } else if (r < 0.7) {
      // 지우개: 두 층에서 몇 개씩 한 번에 (다른 사람의 선도 지울 수 있다)
      const ops = layers.map((layer) => {
        const remove = {}
        for (const [id, data] of layer.entries()) if (rand() < 0.2) remove[id] = data
        return { layer: layer.ref, add: {}, remove }
      })
      const entry = { type: 'ink', ops }
      if (history.push(entry)) store.apply(entryToOps(entry, store))
    } else if (r < 0.88) {
      const entry = history.undo()
      if (entry) store.apply(entryToOps(invertEntry(entry), store))
    } else {
      const entry = history.redo()
      if (entry) store.apply(entryToOps(entry, store))
    }
  }
  // 다시하기를 끝까지 → 마지막 모습을 적어 둔다
  for (let entry = history.redo(); entry; entry = history.redo()) store.apply(entryToOps(entry, store))
  const end = snapshot()
  let undone = 0
  for (let entry = history.undo(); entry; entry = history.undo()) {
    store.apply(entryToOps(invertEntry(entry), store))
    undone++
  }
  ok(undone > 50, `되돌린 칸 ${undone}개`)
  eq(snapshot(), start, '끝까지 되돌리면 처음 모습 (다른 사람의 선도 그대로)')
  for (let entry = history.redo(); entry; entry = history.redo()) store.apply(entryToOps(entry, store))
  eq(snapshot(), end, '끝까지 다시 하면 마지막 모습')
})
