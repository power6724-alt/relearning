// 이미지 넣기 (docs/board-design.md 25장): 저장 글자열, 크기 조절, 받아 두는 곳, 엔진 명령
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeKit, flush } from './engine-kit.js'
import { BOARD_H, BOARD_W } from '../../src/board/config.js'
import { dragObject } from '../../src/board/engine/objectSession.js'
import { encodeObject, objectFromData } from '../../src/board/objects/objectCodec.js'
import { layoutObject } from '../../src/board/objects/objectLayout.js'
import { createImageCache, sniffImageType } from '../../src/board/render/imageCache.js'

const eq = (a, b, msg) => assert.deepStrictEqual(a, b, msg)
const FILE = `${'A'.repeat(40)}/${'b'.repeat(33)}`
const IMG = { type: 'image', x: 100, y: 200, w: 400, h: 300, rot: 0, file: FILE, bytes: 1234 }
const layoutOf = (obj) => layoutObject(obj, () => 0)
const imagesOf = (layer) => layer.entries().flatMap(([id, data]) => objectFromData(id, data) ?? []).filter((o) => o.type === 'image')

test('저장 글자열: 쓴 그대로 읽고, 첫머리가 정해진 모양이 아니면(보안 규칙이 못 알아보는 순서) 그림으로 보지 않는다', () => {
  const data = encodeObject(IMG)
  assert.ok(data.startsWith('O1{"k":"i",'))
  const { id, data: kept, ...back } = objectFromData('x', data)
  eq([id, kept, back], ['x', data, IMG])
  eq(objectFromData('x', encodeObject({ ...IMG, rot: 270 })).rot, 270)
  const raw = { k: 'i', x: 1, y: 1, w: 10, h: 10, f: FILE, b: 5 }
  const say = (v) => `O1${JSON.stringify(v)}`
  assert.ok(objectFromData('x', say(raw)))
  for (const [why, text] of [
    ['키 순서가 다름', say({ x: 1, k: 'i', y: 1, w: 10, h: 10, f: FILE, b: 5 })],
    ['같은 키를 두 번', say(raw).replace('{"k":"i"', '{"k":"t","k":"i"')],
    ['빈칸', say(raw).replace('{"k"', '{ "k"')],
    ['회전', say({ ...raw, r: 45 })],
    ['파일 자리', say({ ...raw, f: 'https://example.com/a.png' })],
    ['파일 자리 없음', say({ ...raw, f: undefined })],
    ['너무 큰 파일', say({ ...raw, b: 50e6 })],
    ['판 밖', say({ ...raw, x: -1 })],
    ['높이 없음', say({ ...raw, h: undefined })],
  ]) eq(objectFromData('x', text), null, why)
  assert.throws(() => encodeObject({ ...IMG, file: 'x' }), RangeError)
})

test('크기 조절: 가로세로비를 지키고, 많이 끈 쪽을 따르고, 판 밖으로 나가지 않고, 너무 작아지지 않는다', () => {
  const drag = (dx, dy) => dragObject('resize', { ...IMG, id: 'x' }, dx, dy, layoutOf)
  eq([drag(200, 0).w, drag(200, 0).h], [600, 450])
  eq([drag(0, 150).w, drag(0, 150).h], [600, 450])
  eq([drag(10, -150).w, drag(10, -150).h], [200, 150])
  const big = drag(5000, 5000)
  assert.ok(big.x + big.w <= BOARD_W && big.y + big.h <= BOARD_H && Math.abs(big.w / big.h - 4 / 3) < 0.01, JSON.stringify(big))
  const small = drag(-5000, 0)
  assert.ok(small.h >= 39 && small.h <= 41, JSON.stringify(small))
  eq([dragObject('move', { ...IMG, id: 'x' }, -999, 50, layoutOf).x, dragObject('move', { ...IMG, id: 'x' }, -999, 50, layoutOf).y], [0, 250])
})

test('받아 두는 곳: 한 번만 받고, 다 받으면 알리고, 못 받으면 20초 뒤 다시, 오래 안 쓴 것부터 버린다', async () => {
  let now = 0
  const timers = []
  const asked = []
  const closed = []
  let fail = false
  const cache = createImageCache({
    keep: 2,
    now: () => now,
    setTimer: (fn, ms) => timers.push([fn, ms]),
    load: async (file) => {
      asked.push(file)
      if (fail) throw new Error('끊김')
      return { file, close: () => closed.push(file) }
    },
  })
  let changes = 0
  const off = cache.onChange(() => (changes += 1))
  const o = (file) => ({ file, bytes: 1 })
  eq([cache.get(o('a')).state, cache.get(o('a')).state], ['loading', 'loading'])
  await cache.ensure([o('a')])
  eq([asked, cache.get(o('a')).image.file, changes], [['a'], 'a', 1])
  fail = true
  cache.get(o('bad'))
  await cache.ensure([o('bad')])
  eq([cache.get(o('bad')).state, timers[0][1]], ['failed', 20000])
  fail = false
  timers[0][0]()
  eq(cache.get(o('bad')).state, 'loading')
  await cache.ensure([o('bad')])
  eq(cache.get(o('bad')).state, 'ready')
  // 방금 쓴 것들은 넘쳐도 버리지 않는다. 시간이 지나면 오래된 것부터
  await cache.ensure([o('c')])
  eq(closed, [])
  now = 10000
  cache.get(o('a'))
  await cache.ensure([o('d')])
  eq(closed, ['bad', 'c'])
  off()
  cache.put('e', { close() {} })
  eq(cache.get(o('e')).state, 'ready')
  eq([sniffImageType([0x89, 0x50, 0x4e, 0x47]), sniffImageType([0xff, 0xd8]), sniffImageType([0x25, 0x50, 0x44, 0x46])], ['image/png', 'image/jpeg', null])
})

test('엔진: 자리를 정하고 넣으면 고른 상태가 되고, 옮기기·크기·회전·지우기·되돌리기가 물건처럼 된다', async () => {
  const kit = makeKit()
  await flush()
  const e = kit.engine
  const spot = e.imageSpot(1600, 800)
  assert.ok(spot && spot.material === 'm1' && spot.pageIndex === 0 && Math.abs(spot.w / spot.h - 2) < 0.02 && spot.x >= 0 && spot.y >= 0, JSON.stringify(spot))
  const tiny = e.imageSpot(100, 50)
  eq([tiny.w, tiny.h], [100, 50], '작은 그림은 늘리지 않는다')
  eq([e.imageSpot(0, 5), e.imageSpot(NaN, 5)], [null, null])
  assert.ok(e.addImage(spot, { file: FILE, bytes: 999 }))
  let [img] = imagesOf(kit.layer())
  eq([img.x, img.y, img.w, img.h, img.file, img.bytes], [spot.x, spot.y, spot.w, spot.h, FILE, 999])
  let s = e.getState()
  eq([s.tool, s.selection.id, s.selection.kind, s.canUndo], ['move', img.id, 'image', true])

  e.rotateSelection()
  ;[img] = imagesOf(kit.layer())
  eq([img.rot, img.w, img.h], [90, spot.h, spot.w])
  eq(e.getState().selection.rect, { x: img.x, y: img.y, w: img.w, h: img.h }, '고른 테두리도 따라온다')
  for (let i = 0; i < 3; i++) e.rotateSelection()
  eq([imagesOf(kit.layer())[0].rot, imagesOf(kit.layer())[0].w], [0, spot.w])
  for (let i = 0; i < 4; i++) e.undo()
  eq(imagesOf(kit.layer())[0].rot, 0)

  // 고른 그림을 또 눌러도 편집 창이 열리지 않는다
  ;[img] = imagesOf(kit.layer())
  kit.tap(img.x + 10, img.y + 10)
  kit.tap(img.x + 10, img.y + 10)
  e.editSelection()
  eq(e.getState().editing, null)
  // 텍스트 도구로 그림 위를 누르면 새 글을 쓴다
  e.setTool('text')
  kit.tap(img.x + 20, img.y + 20)
  eq(e.getState().editing, { id: null, kind: 'text' })
  kit.editor.type('설명')
  kit.editor.blur()
  eq(kit.layer().size, 2)
  e.undo()
  e.undo()
  eq(kit.layer().size, 0, '넣은 것까지 되돌린다')
  e.redo()
  eq(imagesOf(kit.layer()).length, 1)
})

test('엔진: 올리는 사이 쪽을 넘겼으면 원래 쪽에 들어가고 보던 쪽은 그대로다. 자료가 사라졌으면 넣지 않는다', async () => {
  const kit = makeKit()
  await flush()
  const e = kit.engine
  const spot = e.imageSpot(400, 400)
  e.addWhiteboard()
  await flush()
  const before = e.getState()
  assert.notEqual(before.materialId, 'm1')
  assert.ok(e.addImage(spot, { file: FILE, bytes: 9 }))
  const after = e.getState()
  eq([after.materialId, after.tool, after.selection, after.canUndo], [before.materialId, before.tool, null, false])
  e.selectMaterial('m1')
  await flush()
  eq([imagesOf(kit.layer('m1')).length, e.getState().canUndo], [1, true])
  eq(e.addImage({ ...spot, material: 'm99' }, { file: FILE, bytes: 9 }), false)
  eq(e.addImage({ ...spot, pageIndex: 5 }, { file: FILE, bytes: 9 }), false)
})
