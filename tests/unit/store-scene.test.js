// 화면에 보이는 선 모음 시험 (docs/board-design.md 4.5).
// 여러 층을 ID순으로 합치고, 읽지 못하는 글자열은 건너뛰고, 그리는 쪽이 붙잡아 둔 배열은 바꾸지 않는다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createScene } from '../../src/board/store/scene.js'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'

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
after(() => console.log(`store-scene: 확인 ${checks}건`))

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
const microtasks = () => new Promise((resolve) => setImmediate(resolve))

// 가짜 복호기: '1'로 시작하는 글자열만 읽는다. 'boom'은 오류를 던진다 (진짜는 ink/stroke.js의 strokeFromData)
let decodeCalls = 0
function decode(id, data) {
  decodeCalls += 1
  if (data === 'boom') throw new Error('읽다가 오류')
  return data.startsWith('1') ? { id, data } : null
}
const T = { material: 'm1', page: 'p001', kind: 't' }
const S = { material: 'm1', page: 'p001', kind: 's', owner: 'u1' }
const F = { material: 'm1', page: 'p001', kind: 'f', owner: 'u1' }
const ids = (strokes) => strokes.map((stroke) => stroke.id)

/** 저장소 + 층 + 선 모음 + 받은 알림 기록 */
function setup() {
  const store = createMemoryStore()
  const scene = createScene({ decode })
  const events = []
  scene.subscribe((event) => events.push({ ...event, ready: scene.ready, count: scene.strokes().length }))
  return { store, scene, events, teacher: store.layer(T), student: store.layer(S), feedback: store.layer(F) }
}

test('만들 때: decode 함수가 꼭 있어야 한다', () => {
  throws(() => createScene(), TypeError)
  throws(() => createScene({}), TypeError)
  throws(() => createScene({ decode: 'strokeFromData' }), TypeError)
  const scene = createScene({ decode })
  // 층을 정하기 전: 비어 있고, 기다릴 층이 없으므로 준비된 상태
  eq(scene.strokes(), [])
  eq(scene.ready, true)
  eq(scene.skipped, 0)
  eq(scene.get('a'), undefined)
  eq(scene.layerOf('a'), undefined)
})

test('두 층을 ID순으로 합친다', async () => {
  const { store, scene, teacher, student } = setup()
  await store.apply([
    { layer: teacher, add: { b: '1t-b', e: '1t-e', a: '1t-a' } },
    { layer: student, add: { d: '1s-d', c: '1s-c', f: '1s-f' } },
  ])
  scene.setLayers([teacher, student])
  eq(scene.strokes(), [], '처음 묶음은 나중에 온다')
  await microtasks()
  eq(ids(scene.strokes()), ['a', 'b', 'c', 'd', 'e', 'f'])
  eq(scene.strokes().map((stroke) => stroke.data), ['1t-a', '1t-b', '1s-c', '1s-d', '1t-e', '1s-f'])
  // get과 layerOf
  eq(scene.get('c'), { id: 'c', data: '1s-c' })
  ok(scene.get('c') === scene.strokes()[2], '같은 Stroke 객체')
  ok(scene.layerOf('c') === student)
  ok(scene.layerOf('e') === teacher)
  eq(scene.get('zz'), undefined)
  eq(scene.layerOf('zz'), undefined)
  // 뒤에 오는 선도 층과 상관없이 ID순
  store.apply([{ layer: student, add: { g: '1s-g' } }])
  store.apply([{ layer: teacher, add: { h: '1t-h' } }])
  eq(ids(scene.strokes()), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  ok(scene.layerOf('g') === student && scene.layerOf('h') === teacher)
})

test('더 작은 ID로 온 선은 제자리에 끼워 넣는다', async () => {
  const { store, scene, events, teacher, student } = setup()
  scene.setLayers([teacher, student])
  await microtasks()
  store.apply([{ layer: teacher, add: { m10: '1x', m30: '1x', m50: '1x' } }])
  events.length = 0
  // 다른 층에서 늦게 도착한, 이미 있는 선들 사이의 ID
  store.apply([{ layer: student, add: { m20: '1y' } }])
  eq(ids(scene.strokes()), ['m10', 'm20', 'm30', 'm50'])
  eq(events.length, 1)
  eq(ids(events[0].added), ['m20'])
  eq(events[0].removed, [])
  eq(events[0].reset, false)
  // 맨 앞, 사이사이 여러 개, 맨 뒤를 한 번에
  store.apply([{ layer: student, add: { m60: '1y', m05: '1y', m40: '1y', m25: '1y' } }])
  eq(ids(scene.strokes()), ['m05', 'm10', 'm20', 'm25', 'm30', 'm40', 'm50', 'm60'])
  eq(ids(events[1].added), ['m05', 'm25', 'm40', 'm60'], '알림의 added도 ID순')
  // 되돌리기로 같은 ID가 돌아오면 같은 자리로
  store.apply([{ layer: teacher, remove: { m30: '1x' } }])
  eq(ids(scene.strokes()), ['m05', 'm10', 'm20', 'm25', 'm40', 'm50', 'm60'])
  store.apply([{ layer: teacher, add: { m30: '1x' } }])
  eq(ids(scene.strokes()), ['m05', 'm10', 'm20', 'm25', 'm30', 'm40', 'm50', 'm60'])
})

test('한꺼번에 많이 와도(17개 이상) 제자리에 끼우고 뺀다', async () => {
  const { store, scene, events, teacher, student } = setup()
  const id = (n) => `k${String(n).padStart(3, '0')}`
  // 교사 층에는 짝수 40개, 학생 층에는 홀수 40개: 두 층의 선이 하나씩 번갈아 놓여야 한다
  const even = {}
  const odd = {}
  for (let n = 0; n < 80; n += 2) even[id(n)] = '1t'
  for (let n = 79; n > 0; n -= 2) odd[id(n)] = '1s' // 거꾸로 넣어도 순서는 ID순
  await store.apply([{ layer: teacher, add: even }, { layer: student, add: odd }])
  scene.setLayers([teacher, student])
  await microtasks()
  eq(ids(scene.strokes()), Array.from({ length: 80 }, (_, n) => id(n)))
  eq(scene.strokes().map((stroke) => stroke.data), Array.from({ length: 80 }, (_, n) => (n % 2 === 0 ? '1t' : '1s')))
  // 한 번의 쓰기로 20개를 지우고 사이사이에 25개를 더한다 (모두 지우기의 되돌리기 같은 큰 묶음)
  const before = scene.strokes()
  const remove = {}
  const add = {}
  for (let n = 1; n < 40; n += 2) remove[id(n)] = '1s'
  for (let n = 0; n < 25; n++) add[`k${String(n * 3).padStart(3, '0')}x`] = '1new' // k000x는 k000과 k001 사이
  events.length = 0
  store.apply([{ layer: student, remove, add }])
  const expected = [
    ...Array.from({ length: 80 }, (_, n) => id(n)).filter((key) => !(key in remove)),
    ...Object.keys(add),
  ].sort()
  eq(ids(scene.strokes()), expected)
  eq(scene.strokes().length, 80 - 20 + 25)
  eq(events.length, 1)
  eq(ids(events[0].removed), Object.keys(remove).sort())
  eq(ids(events[0].added), Object.keys(add).sort())
  eq(ids(before).length, 80, '붙잡아 둔 옛 배열은 그대로')
  // 그 되돌리기: 25개를 빼고 20개를 제자리에 다시
  store.apply([{ layer: student, remove: add, add: remove }])
  eq(ids(scene.strokes()), Array.from({ length: 80 }, (_, n) => id(n)))
  // 큰 묶음이 모두 맨 뒤에 오는 경우
  const tail = {}
  for (let n = 100; n < 130; n++) tail[id(n)] = '1t'
  store.apply([{ layer: teacher, add: tail }])
  eq(ids(scene.strokes()).slice(80), Object.keys(tail))
  eq(scene.strokes().length, 110)
})

test('읽지 못하는 글자열은 건너뛰고 센다', async () => {
  const { store, scene, events, teacher } = setup()
  await store.apply([{ layer: teacher, add: { a: '1ok', b: '2-new-version', c: 'boom', d: '1ok', e: 'x' } }])
  scene.setLayers([teacher])
  await microtasks()
  eq(ids(scene.strokes()), ['a', 'd'])
  eq(scene.skipped, 3)
  eq(scene.get('b'), undefined, '건너뛴 것은 찾을 수 없다 (지우개에 걸리지 않는다)')
  eq(scene.layerOf('c'), undefined)
  eq(teacher.size, 5, '저장소에는 그대로 있다')
  // 건너뛴 것만 들어온 알림: 목록은 그대로(같은 배열), 알림은 온다
  const before = scene.strokes()
  events.length = 0
  store.apply([{ layer: teacher, add: { f: 'not-a-stroke' } }])
  ok(scene.strokes() === before)
  eq(scene.skipped, 4)
  eq(events.length, 1)
  eq([events[0].added, events[0].removed, events[0].reset], [[], [], false])
  // All 지우기처럼 건너뛴 것까지 지우면 수가 줄어든다
  store.apply([{ layer: teacher, remove: { b: 'x', c: 'x', a: 'x' } }])
  eq(scene.skipped, 2)
  eq(ids(scene.strokes()), ['d'])
  eq(ids(events[1].removed), ['a'], '건너뛰었던 것은 removed에 없다')
  // 읽지 못하던 ID가 읽을 수 있는 값으로 바뀌면 보인다
  store.apply([{ layer: teacher, add: { e: '1now-ok' } }])
  eq(ids(scene.strokes()), ['d', 'e'])
  eq(scene.skipped, 1)
  // 층을 바꾸면 처음부터 다시 센다
  scene.setLayers([])
  eq(scene.skipped, 0)
})

test('decode가 이상한 것을 돌려줘도 목록의 순서를 지킨다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const odd = {
    a: () => undefined, // "이 모음이 다루는 종류가 아님" (15장 물건): 건너뛰되 skipped에 세지 않는다
    b: () => 'stroke',
    c: () => 42,
    d: (id) => ({ id: `${id}-other` }), // ID가 다른 선
    e: () => ({}), // ID가 없는 선
    f: (id) => ({ id }),
  }
  const scene = createScene({ decode: (id) => odd[id](id) })
  await store.apply([{ layer, add: { a: '1', b: '1', c: '1', d: '1', e: '1', f: '1' } }])
  scene.setLayers([layer])
  await microtasks()
  eq(ids(scene.strokes()), ['f'])
  eq(scene.skipped, 4)
})

test('reset: 층을 바꿀 때와 처음 묶음이 올 때', async () => {
  const { store, scene, events, teacher, student } = setup()
  await store.apply([
    { layer: teacher, add: { a: '1', c: '1' } },
    { layer: student, add: { b: '1' } },
  ])
  scene.setLayers([teacher, student])
  // 1) setLayers 안에서 바로: 비어 있는 reset
  eq(events.length, 1)
  eq(events[0], { added: [], removed: [], reset: true, ready: false, count: 0 })
  eq(scene.ready, false)
  await microtasks()
  // 2) 층마다 처음 묶음이 올 때 reset. added는 그때 보이는 전부(ID순), removed는 비어 있다
  eq(events.length, 3)
  eq([ids(events[1].added), events[1].removed, events[1].reset, events[1].ready], [['a', 'c'], [], true, false])
  eq([ids(events[2].added), events[2].removed, events[2].reset, events[2].ready], [['a', 'b', 'c'], [], true, true])
  ok(events[2].added === scene.strokes(), 'reset의 added는 지금 목록 그대로')
  eq(scene.ready, true)
  // 3) 그 뒤의 변화는 reset이 아니다
  store.apply([{ layer: teacher, add: { d: '1' }, remove: { a: '1' } }])
  eq(events.length, 4)
  eq([ids(events[3].added), ids(events[3].removed), events[3].reset], [['d'], ['a'], false])
  // 4) 페이지를 넘기듯 층을 바꾸면 다시 비우고 reset
  const next = store.layer({ material: 'm1', page: 'p002', kind: 't' })
  scene.setLayers([next])
  eq(events.length, 5)
  eq(events[4], { added: [], removed: [], reset: true, ready: false, count: 0 })
  eq(scene.strokes(), [])
  await microtasks()
  eq(events.length, 6)
  eq(events[5], { added: [], removed: [], reset: true, ready: true, count: 0 }) // 빈 층도 처음 묶음이 온다
})

test('ready: 모든 층의 처음 묶음을 받아야 true', async () => {
  const { store, scene, teacher, student, feedback } = setup()
  // 처음 묶음을 직접 흘려보낼 수 있는 가짜 층 (RTDB처럼 늦게 올 수 있다)
  const slow = { listeners: [], subscribe(fn) { this.listeners.push(fn); return () => {} } }
  await store.apply([{ layer: teacher, add: { a: '1' } }])
  scene.setLayers([teacher, student, feedback, slow])
  eq(scene.ready, false)
  await microtasks()
  eq(scene.ready, false, '하나라도 못 받았으면 아직이다')
  eq(ids(scene.strokes()), ['a'], '먼저 온 층의 선은 이미 보인다')
  // 처음 묶음 전에 보통 알림이 먼저 와도 준비된 것으로 치지 않는다
  slow.listeners[0]({ add: { b: '1' }, remove: {} }, { initial: false })
  eq(scene.ready, false)
  slow.listeners[0]({ add: { b: '1', c: '1' }, remove: {} }, { initial: true })
  eq(scene.ready, true)
  eq(ids(scene.strokes()), ['a', 'b', 'c'])
  // 층이 없으면 기다릴 것이 없다
  scene.setLayers([])
  eq(scene.ready, true)
})

test('setLayers([]): 비우고 reset을 알리고 준비된 상태', async () => {
  const { store, scene, events, teacher } = setup()
  await store.apply([{ layer: teacher, add: { a: '1', b: '1' } }])
  scene.setLayers([teacher])
  await microtasks()
  eq(scene.strokes().length, 2)
  events.length = 0
  scene.setLayers([])
  eq(events, [{ added: [], removed: [], reset: true, ready: true, count: 0 }])
  eq(scene.strokes(), [])
  eq(scene.ready, true)
  eq(scene.get('a'), undefined)
  eq(scene.layerOf('a'), undefined)
  // 보여 주지 않는 층의 변화는 오지 않는다
  store.apply([{ layer: teacher, add: { c: '1' } }])
  await microtasks()
  eq(events.length, 1)
  eq(scene.strokes(), [])
})

test('setLayers: 앞의 층은 듣기를 그만둔다 (늦게 온 처음 묶음도 버린다)', async () => {
  const { store, scene, events, teacher, student } = setup()
  await store.apply([
    { layer: teacher, add: { a: '1' } },
    { layer: student, add: { b: '1' } },
  ])
  scene.setLayers([teacher])
  scene.setLayers([student]) // 처음 묶음이 오기 전에 층을 바꾼다
  await microtasks()
  eq(ids(scene.strokes()), ['b'])
  eq(events.length, 3) // reset(비움) 두 번 + student의 처음 묶음 한 번
  store.apply([{ layer: teacher, add: { c: '1' } }])
  eq(ids(scene.strokes()), ['b'])
  eq(events.length, 3)
  // 같은 층을 다시 넣으면 처음부터 다시 모은다
  scene.setLayers([student])
  eq(scene.strokes(), [])
  eq(scene.ready, false)
  await microtasks()
  eq(ids(scene.strokes()), ['b'])
  eq(scene.ready, true)
  // 같은 층이 두 번 들어 있어도 한 번만 듣는다
  scene.setLayers([teacher, teacher, student])
  await microtasks()
  eq(ids(scene.strokes()), ['a', 'b', 'c'])
  eq(scene.skipped, 0)
  // 층이 아닌 것은 받지 않고, 그때 선 모음은 그대로다
  throws(() => scene.setLayers(teacher), TypeError)
  throws(() => scene.setLayers([teacher, null]), TypeError)
  throws(() => scene.setLayers([T]), TypeError)
  eq(ids(scene.strokes()), ['a', 'b', 'c'])
})

test('strokes(): 내용이 바뀌면 새 배열, 아니면 같은 배열', async () => {
  const { store, scene, teacher, student } = setup()
  const empty = scene.strokes()
  ok(scene.strokes() === empty)
  scene.setLayers([teacher, student])
  ok(scene.strokes() === empty, '비어 있던 것을 비워도 같은 배열')
  await microtasks()
  ok(scene.strokes() === empty, '빈 층의 처음 묶음으로는 달라지지 않는다')
  store.apply([{ layer: teacher, add: { a: '1' } }])
  const one = scene.strokes()
  ok(one !== empty)
  eq(ids(one), ['a'])
  ok(scene.strokes() === one, '바뀌기 전에는 부를 때마다 같은 배열')
  // 그리는 쪽이 붙잡아 둔 배열은 그 뒤에도 그대로다
  store.apply([{ layer: student, add: { b: '1' } }])
  const two = scene.strokes()
  ok(two !== one)
  eq(ids(one), ['a'])
  eq(ids(two), ['a', 'b'])
  ok(two[0] === one[0], 'Stroke 객체는 그대로 쓴다')
  store.apply([{ layer: teacher, remove: { a: '1' } }])
  const three = scene.strokes()
  ok(three !== two)
  eq(ids(two), ['a', 'b'])
  eq(ids(three), ['b'])
  // 바뀐 것이 없는 쓰기: 같은 배열
  store.apply([{ layer: teacher, remove: { nope: '1' } }])
  store.apply([{ layer: student, add: { b: '1' } }])
  store.apply([{ layer: teacher, add: { junk: 'zzz' } }])
  ok(scene.strokes() === three)
  // 층을 바꿔 비우면 새 배열
  scene.setLayers([])
  const cleared = scene.strokes()
  ok(cleared !== three && cleared !== empty)
  eq(cleared, [])
  eq(ids(three), ['b'])
  // 내준 배열들은 모두 서로 다른 객체이고, 그때 내용 그대로 남아 있다
  eq(new Set([empty, one, two, three, cleared]).size, 5)
  eq([empty, one, two, three, cleared].map(ids), [[], ['a'], ['a', 'b'], ['b'], []])
  // 목록은 보통 배열이다 (얼린 배열은 훑는 속도가 3~5배 느려서 얼리지 않는다. 받은 쪽이 바꾸지 않기로 약속한다)
  ok(Array.isArray(two) && !Object.isFrozen(two))
})

test('알림: 층의 알림 하나에 한 번, 그 자리에서 바로', async () => {
  const { store, scene, events, teacher, student } = setup()
  scene.setLayers([teacher, student])
  await microtasks()
  events.length = 0
  // 두 층에 걸친 한 번의 쓰기 → 층마다 한 번씩
  store.apply([
    { layer: teacher, add: { a: '1', c: '1' } },
    { layer: student, add: { b: '1' } },
  ])
  eq(events.length, 2, 'apply가 돌아오기 전에 이미 왔다')
  eq(events.map((event) => ids(event.added)), [['a', 'c'], ['b']])
  eq(events.map((event) => event.count), [2, 3], '알림을 받을 때 strokes()는 이미 새 목록')
  // 지우기: removed에는 목록에 있던 바로 그 Stroke 객체가 ID순으로
  const [a, b, c] = scene.strokes()
  store.apply([{ layer: teacher, remove: { c: '1', a: '1' } }])
  eq(events.length, 3)
  ok(events[2].removed[0] === a && events[2].removed[1] === c)
  eq(events[2].added, [])
  eq(scene.strokes(), [b])
  // 바꾸기: 옛 선은 removed, 새 선은 added
  store.apply([{ layer: student, add: { b: '1new' } }])
  eq(events.length, 4)
  ok(events[3].removed[0] === b)
  eq(events[3].added, [{ id: 'b', data: '1new' }])
  ok(scene.get('b') === events[3].added[0])
})

test('알림: 듣기를 그만두면 오지 않고, 듣는 쪽이 여럿이면 모두 받는다', async () => {
  const { store, scene, teacher } = setup()
  const first = []
  const second = []
  const off1 = scene.subscribe((event) => first.push(event))
  scene.subscribe((event) => second.push(event))
  scene.setLayers([teacher])
  await microtasks()
  eq([first.length, second.length], [2, 2])
  off1()
  off1()
  store.apply([{ layer: teacher, add: { a: '1' } }])
  eq([first.length, second.length], [2, 3])
  throws(() => scene.subscribe(), TypeError)
})

test('같은 ID가 두 층에 있으면 먼저 온 것을 남기고 나중 것은 건너뛴 것으로 센다', async () => {
  const { store, scene, events, teacher, student } = setup()
  scene.setLayers([teacher, student])
  await microtasks()
  store.apply([{ layer: teacher, add: { dup: '1teacher', a: '1' } }])
  events.length = 0
  store.apply([{ layer: student, add: { dup: '1student', b: '1' } }])
  eq(ids(scene.strokes()), ['a', 'b', 'dup'])
  eq(scene.get('dup').data, '1teacher')
  ok(scene.layerOf('dup') === teacher)
  eq(scene.skipped, 1)
  eq(ids(events[0].added), ['b'])
  // 건너뛴 쪽이 지워져도 남긴 선은 그대로다
  store.apply([{ layer: student, remove: { dup: '1student' } }])
  eq(ids(scene.strokes()), ['a', 'b', 'dup'])
  eq(scene.skipped, 0)
  eq(events[1].removed, [])
  // 남긴 쪽이 지워지면 사라진다
  store.apply([{ layer: teacher, remove: { dup: '1teacher' } }])
  eq(ids(scene.strokes()), ['a', 'b'])
  eq(scene.layerOf('dup'), undefined)
})

test('듣는 쪽이 알림 안에서 저장소에 또 써도 알림 순서가 뒤바뀌지 않는다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const scene = createScene({ decode })
  const log = []
  scene.subscribe((event) => {
    if (event.reset) return
    log.push(`A +${ids(event.added)} -${ids(event.removed)}`)
    // 새 선 x가 오면 그 자리에서 지워 버린다
    if (ids(event.added).includes('x')) store.apply([{ layer, remove: { x: '1' } }])
  })
  const mirror = new Map() // B는 알림만으로 목록의 사본을 만든다
  scene.subscribe((event) => {
    if (event.reset) mirror.clear()
    else log.push(`B +${ids(event.added)} -${ids(event.removed)}`)
    for (const stroke of event.removed) {
      assert.ok(mirror.has(stroke.id), '사본에 없는 선을 지우라는 알림')
      mirror.delete(stroke.id)
    }
    for (const stroke of event.added) mirror.set(stroke.id, stroke)
  })
  scene.setLayers([layer])
  await microtasks()
  store.apply([{ layer, add: { x: '1', y: '1' } }])
  eq(log, ['A +x,y -', 'B +x,y -', 'A + -x', 'B + -x'])
  eq([...mirror.keys()].sort(), ids(scene.strokes()))
  eq(ids(scene.strokes()), ['y'])
})

test('듣는 쪽이 알림 안에서 층을 바꾸면, 다른 듣는 쪽은 사라진 선의 알림을 뒤늦게 받지 않는다', async () => {
  const store = createMemoryStore()
  const first = store.layer(T)
  const second = store.layer({ material: 'm1', page: 'p002', kind: 't' })
  await store.apply([{ layer: second, add: { z: '1' } }])
  const scene = createScene({ decode })
  // A: 선 x가 오면 바로 다음 페이지의 층으로 바꾼다
  scene.subscribe((event) => {
    if (!event.reset && ids(event.added).includes('x')) scene.setLayers([second])
  })
  // B: 알림을 받을 때마다 알림 내용과 그때의 목록을 적는다
  const seen = []
  scene.subscribe((event) => seen.push(`${event.reset ? 'reset' : 'change'} +${ids(event.added)} | 목록 ${ids(scene.strokes())}`))
  scene.setLayers([first])
  await microtasks()
  seen.length = 0
  store.apply([{ layer: first, add: { x: '1' } }])
  // B는 "x가 더해짐"을 받지 않는다: 그 알림 차례가 오기 전에 목록이 통째로 바뀌었다
  eq(seen, ['reset + | 목록 '])
  await microtasks()
  eq(seen, ['reset + | 목록 ', 'reset +z | 목록 z'])
  eq(ids(scene.strokes()), ['z'])
})

test('듣는 쪽이 오류를 내도 선 모음과 다른 듣는 쪽은 멈추지 않는다', async () => {
  const storeErrors = []
  const sceneErrors = []
  const store = createMemoryStore({ onListenerError: (error) => storeErrors.push(error) })
  const layer = store.layer(T)
  const scene = createScene({ decode, onListenerError: (error) => sceneErrors.push(error) })
  const boom = new Error('그리는 쪽 오류')
  scene.subscribe((event) => {
    if (!event.reset) throw boom
  })
  const seen = []
  scene.subscribe((event) => seen.push(event))
  scene.setLayers([layer])
  await microtasks()
  store.apply([{ layer, add: { a: '1' } }])
  eq(ids(scene.strokes()), ['a'])
  eq(seen.length, 3, '뒤의 듣는 쪽도 받는다')
  eq(sceneErrors, [boom])
  eq(storeErrors, [], '선 모음이 받아 낸다 (저장소까지 올라가지 않는다)')
  // 다음 알림도 제대로 간다 (줄에 남은 것이 없다)
  store.apply([{ layer, add: { b: '1' } }])
  eq(seen.length, 4)
  eq(ids(seen[3].added), ['b'])
  eq(sceneErrors, [boom, boom])
})

test('듣는 쪽 오류는 숨기지 않는다: 기본값은 나중에 다시 던지기', () => {
  const sceneUrl = new URL('../../src/board/store/scene.js', import.meta.url).href
  const storeUrl = new URL('../../src/board/store/memoryStore.js', import.meta.url).href
  const code = `
    import { createScene } from ${JSON.stringify(sceneUrl)}
    import { createMemoryStore } from ${JSON.stringify(storeUrl)}
    const store = createMemoryStore()
    const layer = store.layer({ material: 'm1', page: 'p001', kind: 't' })
    const scene = createScene({ decode: (id, data) => ({ id, data }) })
    scene.subscribe((event) => { if (!event.reset) throw new Error('scene-listener-boom') })
    scene.setLayers([layer])
    await new Promise((resolve) => setTimeout(resolve, 0))
    store.apply([{ layer, add: { a: 'x' } }])
    console.log('apply-returned count=' + scene.strokes().length)
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000 })
  ok(result.stdout.includes('apply-returned count=1'), `apply는 오류 없이 끝나야 한다: ${result.stdout} ${result.stderr}`)
  ok(result.stderr.includes('scene-listener-boom'), '오류가 콘솔에 드러나야 한다')
  ok(result.status !== 0, '잡지 않은 오류로 끝난다')
})

test('처음 묶음을 바로 주는 저장소, 묶음을 다시 보내는 저장소에서도 맞게 돈다', () => {
  // 약속과 다르게 subscribe() 안에서 바로 처음 묶음을 주는 가짜 층
  const eager = (content) => ({
    fn: null,
    off: 0,
    subscribe(fn) {
      this.fn = fn
      fn({ add: content, remove: {} }, { initial: true })
      return () => {
        this.off += 1
      }
    },
  })
  const scene = createScene({ decode })
  const events = []
  scene.subscribe((event) => events.push(event))
  const first = eager({ b: '1', a: '1' })
  const second = eager({ c: '1' })
  scene.setLayers([first, second])
  eq(ids(scene.strokes()), ['a', 'b', 'c'])
  eq(scene.ready, true)
  ok(events.every((event) => event.reset))
  ok(events[events.length - 1].added === scene.strokes())
  // 재접속 뒤 같은 층의 묶음이 통째로 다시 오면: 그 층의 것만 갈아 끼운다
  first.fn({ add: { a: '1', d: '1', junk: 'zzz' }, remove: {} }, { initial: true })
  eq(ids(scene.strokes()), ['a', 'c', 'd'])
  eq(scene.skipped, 1)
  eq(scene.ready, true)
  ok(events[events.length - 1].reset)
  // 층을 바꾸면 앞의 층은 풀린다
  scene.setLayers([])
  eq([first.off, second.off], [1, 1])
  // 풀린 뒤에 뒤늦게 온 알림은 버린다
  first.fn({ add: { z: '1' }, remove: {} }, { initial: false })
  eq(scene.strokes(), [])
})

test('처음 묶음을 받는 도중에 듣는 쪽이 층을 또 바꿔도 된다', () => {
  const eager = (content) => ({
    off: 0,
    subscribe(fn) {
      fn({ add: content, remove: {} }, { initial: true })
      return () => {
        this.off += 1
      }
    },
  })
  const scene = createScene({ decode })
  const first = eager({ a: '1' })
  const second = eager({ b: '1' })
  const third = eager({ c: '1' })
  let switched = false
  scene.subscribe(() => {
    if (!switched && scene.strokes().length > 0) {
      switched = true
      scene.setLayers([third])
    }
  })
  scene.setLayers([first, second])
  eq(ids(scene.strokes()), ['c'])
  eq(scene.ready, true)
  eq(first.off, 1, '바꾸는 순간 듣고 있던 층은 풀린다')
  eq(second.off, 0, '아직 듣기 전이던 층은 듣지 않는다')
})

test('destroy: 듣기를 모두 그만두고 비운다', async () => {
  const { store, scene, events, teacher } = setup()
  await store.apply([{ layer: teacher, add: { a: '1' } }])
  scene.setLayers([teacher])
  await microtasks()
  eq(ids(scene.strokes()), ['a'])
  events.length = 0
  scene.destroy()
  scene.destroy() // 여러 번 불러도 된다
  eq(scene.strokes(), [])
  eq(scene.ready, false)
  eq(scene.skipped, 0)
  eq(scene.get('a'), undefined)
  store.apply([{ layer: teacher, add: { b: '1' } }])
  scene.setLayers([teacher]) // 아무 일도 하지 않는다
  await microtasks()
  eq(events, [], 'destroy 뒤에는 아무 알림도 가지 않는다')
  eq(scene.strokes(), [])
  eq(typeof scene.subscribe(() => {}), 'function')
  // 처음 묶음이 오기 전에 destroy해도 된다
  const other = createScene({ decode })
  const seen = []
  other.subscribe((event) => seen.push(event))
  other.setLayers([teacher])
  other.destroy()
  await microtasks()
  eq(seen.length, 1) // setLayers 때의 reset 하나뿐
})

test('아무렇게나 쓰고 지워도: 목록 = 읽을 수 있는 선의 합집합(ID순), 알림만으로 만든 사본도 같다', async () => {
  const rand = rng(424242)
  const store = createMemoryStore()
  const layers = [store.layer(T), store.layer(S), store.layer(F)]
  const scene = createScene({ decode })
  const pool = Array.from({ length: 60 }, (_, i) => `-Q${String(Math.floor(rand() * 1e6)).padStart(6, '0')}${String(i).padStart(2, '0')}`)
  // 층마다 쓰는 ID가 겹치지 않게 나눈다 (실제로도 ID는 겹치지 않는다)
  const poolOf = (index) => pool.filter((_, i) => i % 3 === index)
  let mirror = []
  let resets = 0
  let snapshots = []
  scene.subscribe((event) => {
    if (event.reset) {
      resets += 1
      mirror = [...event.added]
    } else {
      const gone = new Set(event.removed)
      mirror = mirror.filter((stroke) => !gone.has(stroke))
      mirror.push(...event.added)
      mirror.sort((x, y) => (x.id < y.id ? -1 : 1))
    }
    assert.deepStrictEqual(mirror, [...scene.strokes()], '알림으로 만든 사본이 목록과 다름')
    snapshots.push([scene.strokes(), ids(scene.strokes()).join()])
  })
  const expected = () => {
    const all = []
    for (const layer of shown) for (const [id, data] of layer.entries()) if (data.startsWith('1')) all.push(id)
    return all.sort()
  }
  let shown = layers
  scene.setLayers(shown)
  for (let step = 0; step < 1500; step++) {
    const r = rand()
    if (r < 0.01) {
      // 가끔 보여 주는 층을 바꾼다
      shown = layers.filter(() => rand() < 0.7)
      scene.setLayers(shown)
    } else if (r < 0.1) await Promise.resolve()
    else {
      const index = Math.floor(rand() * layers.length)
      const own = poolOf(index)
      const add = {}
      const remove = {}
      const n = 1 + Math.floor(rand() * 5)
      for (let i = 0; i < n; i++) {
        const id = own[Math.floor(rand() * own.length)]
        if (rand() < 0.55) add[id] = rand() < 0.15 ? 'unreadable' : `1v${Math.floor(rand() * 3)}`
        else remove[id] = 'x'
      }
      store.apply([{ layer: layers[index], add, remove }])
    }
    if (step % 50 === 49) {
      await microtasks()
      assert.equal(scene.ready, true)
      assert.deepStrictEqual(ids(scene.strokes()), expected(), `걸음 ${step}`)
      for (const stroke of scene.strokes()) {
        assert.ok(scene.get(stroke.id) === stroke)
        assert.equal(scene.layerOf(stroke.id).get(stroke.id), stroke.data)
      }
      let unreadable = 0
      for (const layer of shown) for (const [, data] of layer.entries()) if (!data.startsWith('1')) unreadable += 1
      assert.equal(scene.skipped, unreadable)
      checks += 3
    }
  }
  await microtasks()
  eq(ids(scene.strokes()), expected())
  eq(ids(mirror), expected())
  ok(resets > 10, `reset ${resets}번`)
  // 한 번 내준 배열은 끝까지 그때 내용 그대로다 (붙잡아 둔 쪽을 위해)
  for (const [list, joined] of snapshots) assert.equal(ids(list).join(), joined)
  ok(snapshots.length > 1000, `알림 ${snapshots.length}번`)
  snapshots = []
})

test('선 1,000개가 있어도 하나를 더하는 데 금방 끝난다', async () => {
  const store = createMemoryStore()
  const layer = store.layer(T)
  const scene = createScene({ decode })
  scene.subscribe(() => {})
  const id = (i) => `-P${String(i).padStart(8, '0')}abcdefghij`
  const bulk = {}
  for (let i = 0; i < 5000; i += 2) bulk[id(i)] = '1x' // 짝수 2,500개
  await store.apply([{ layer, add: bulk }])
  const before = decodeCalls
  const t0 = performance.now()
  scene.setLayers([layer])
  await microtasks()
  eq(scene.strokes().length, 2500)
  eq(decodeCalls - before, 2500, '선마다 한 번만 푼다')
  // 하나씩 1,000개: 뒤에 붙이기와 사이에 끼우기
  for (let i = 5000; i < 5500; i++) store.apply([{ layer, add: { [id(i)]: '1x' } }])
  for (let i = 1; i < 1000; i += 2) store.apply([{ layer, add: { [id(i)]: '1x' } }])
  // 500개를 한 번에 지운다
  const gone = {}
  for (let i = 0; i < 1000; i += 2) gone[id(i)] = '1x'
  store.apply([{ layer, remove: gone }])
  const elapsed = performance.now() - t0
  eq(scene.strokes().length, 2500 + 500 + 500 - 500)
  eq(decodeCalls - before, 3500, '이미 푼 선은 다시 풀지 않는다')
  const list = ids(scene.strokes())
  ok(list.every((value, i) => i === 0 || list[i - 1] < value), 'ID순')
  console.log(`store-scene: 2,500개 불러오기 + 1,000개 하나씩 더하기 + 500개 지우기 ${elapsed.toFixed(1)}ms`)
  ok(elapsed < 2000, `${elapsed}ms`)
})
