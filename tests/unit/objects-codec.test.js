// 물건(텍스트·메모) 글자열 시험 (docs/board-design.md 15.2), 그리고 선 모음이 물건 글자열을 조용히 건너뛰는지.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { encodeObject, objectFromData, isObjectData, cleanObjectText } from '../../src/board/objects/objectCodec.js'
import { createScene } from '../../src/board/store/scene.js'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'
import { strokeFromData } from '../../src/board/ink/stroke.js'
import { MAX_OBJECT_CHARS } from '../../src/board/config.js'

const TEXT = { type: 'text', x: 100, y: 200, w: 600, color: '#2e3542', size: 40, text: '안녕 "세상"\n둘째 줄' }
const MEMO = { type: 'memo', x: 10, y: 20, w: 300, h: 300, color: '#FFF4B8', text: '' }

test('텍스트·메모: 정해진 키 순서로 쓰고 그대로 읽는다', () => {
  const t = encodeObject({ ...TEXT, x: 100.4, y: 199.6 })
  assert.equal(t, 'O1{"k":"t","x":100,"y":200,"w":600,"c":"#2E3542","s":40,"t":"안녕 \\"세상\\"\\n둘째 줄"}')
  const obj = objectFromData('a1', t)
  assert.deepEqual({ ...obj }, { id: 'a1', type: 'text', x: 100, y: 200, w: 600, color: '#2E3542', size: 40, text: TEXT.text, data: t })
  assert.ok(Object.isFrozen(obj))
  assert.equal('h' in obj, false)
  const m = encodeObject(MEMO)
  assert.equal(m, 'O1{"k":"m","x":10,"y":20,"w":300,"h":300,"c":"#FFF4B8","t":""}')
  const memo = objectFromData('b', m)
  assert.deepEqual([memo.type, memo.h, memo.text, 'size' in memo], ['memo', 300, '', false])
  assert.equal(isObjectData(t), true)
  assert.equal(isObjectData('1abc'), false)
  assert.equal(isObjectData(null), false)
})

test('모르는 키는 무시하고, 아는 키의 값이 틀리면 읽지 못한다', () => {
  const ok = (body) => objectFromData('x', 'O1' + JSON.stringify(body))
  const base = { k: 't', x: 1, y: 2, w: 80, c: '#000000', s: 40, t: 'a' }
  assert.equal(ok({ ...base, z: [1, 2], future: { a: 1 } }).text, 'a')
  for (const bad of [
    { k: 'q' },
    { x: 1.5 },
    { x: -1 },
    { y: 1081 },
    { w: 0 },
    { w: 1921 },
    { c: '#abcdef' },
    { c: 'red' },
    { s: 9 },
    { s: 401 },
    { t: '' },
    { t: 5 },
    { t: 'a'.repeat(1001) },
  ]) {
    assert.equal(ok({ ...base, ...bad }), null, JSON.stringify(bad))
  }
  assert.equal(ok({ k: 'm', x: 0, y: 0, w: 120, c: '#FFFFFF', t: '' }), null, '메모에 h가 없음')
  assert.equal(ok({ k: 'm', x: 0, y: 0, w: 120, h: 120, c: '#FFFFFF', t: '' }).type, 'memo')
  for (const data of ['O2{}', 'O1', 'O1[1]', 'O1null', 'O1{bad', '1abc', 5, 'O1' + JSON.stringify({ ...base, pad: 'x'.repeat(MAX_OBJECT_CHARS) })]) {
    assert.equal(objectFromData('x', data), null, String(data).slice(0, 20))
  }
  assert.equal(objectFromData('', encodeObject(TEXT)), null, '빈 ID')
  assert.throws(() => encodeObject({ ...TEXT, text: '' }), RangeError)
  assert.throws(() => encodeObject({ ...TEXT, x: 5000 }), RangeError)
  assert.throws(() => encodeObject({ type: 'circle' }), RangeError)
})

test('cleanObjectText: 줄바꿈을 맞추고 제어 문자를 빼고 상한에서 자르며, 가장 나쁜 글도 4000자를 넘지 않는다', () => {
  assert.equal(cleanObjectText('a\r\nb\rc\u0001\u007F\td'), 'a\nb\nc d')
  assert.equal(cleanObjectText('x\uD800y'), 'x�y')
  assert.equal(cleanObjectText('ab😀', 3), 'ab', '이모지 가운데에서 자르지 않는다')
  assert.equal(cleanObjectText(null), '')
  const worst = cleanObjectText('"\\\n'.repeat(500))
  assert.equal(worst.length, 1000)
  assert.ok(encodeObject({ ...MEMO, text: worst }).length <= MAX_OBJECT_CHARS)
})

test('scene: decode가 undefined를 주면 조용히 건너뛰고(skipped 아님), null이면 읽지 못한 것으로 센다', async () => {
  const store = createMemoryStore()
  const layer = store.layer({ material: 'm1', page: 'p001', kind: 't' })
  const strokes = createScene({ decode: (id, data) => (isObjectData(data) ? undefined : strokeFromData(id, data)) })
  const objects = createScene({ decode: (id, data) => (isObjectData(data) ? objectFromData(id, data) : undefined) })
  strokes.setLayers([layer])
  objects.setLayers([layer])
  await new Promise((r) => setImmediate(r))
  await store.apply([{ layer, add: { a: encodeObject(TEXT), b: 'O9{}', c: 'garbage' } }])
  assert.deepEqual([strokes.strokes().length, strokes.skipped], [0, 1], '선 모음: 물건 글자열 a·b는 세지 않고 c만 못 읽음')
  assert.deepEqual([objects.strokes().map((o) => o.id), objects.skipped], [['a'], 1], '물건 모음: 모르는 버전 b만 못 읽음')
  // 같은 ID에 새 값: 물건 모음에서 바뀐다
  const events = []
  objects.subscribe((e) => events.push(e))
  await store.apply([{ layer, add: { a: encodeObject({ ...TEXT, x: 5 }) }, remove: { a: encodeObject(TEXT) } }])
  assert.equal(objects.get('a').x, 5)
  assert.deepEqual([events.length, events[0].added.length, events[0].removed.length], [1, 1, 1])
  await store.apply([{ layer, remove: { a: '', b: '', c: '' } }])
  assert.deepEqual([strokes.skipped, objects.skipped, objects.strokes().length], [0, 0, 0])
})
