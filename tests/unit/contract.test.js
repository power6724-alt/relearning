// 모듈 사이의 약속 시험 (docs/board-design.md 11장).
// 모듈마다의 시험은 따로 있다. 여기서는 "서로 다른 사람이 만든 모듈을 이어 붙였을 때"만 본다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { StreamSimplifier } from '../../src/board/ink/simplify.js'
import { StrokeEncoder, encodeStroke, decodeStroke, STROKE_PATTERN } from '../../src/board/ink/codec.js'
import {
  createStroke,
  strokeFromData,
  buildStrokePath,
  quantizePoint,
  quantizePressure,
  simplifyTolerance,
  widthToGu,
} from '../../src/board/ink/stroke.js'
import { createIdSource } from '../../src/board/ink/ids.js'
import { strokeHitBySegment } from '../../src/board/ink/hit.js'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'
import { createScene } from '../../src/board/store/scene.js'
import { History, invertEntry, entryToOps } from '../../src/board/store/history.js'
import { layoutPage, contentBounds } from '../../src/board/view/layout.js'
import { fitRect, fitPadding, minScale, clampView, toBoard, toCss } from '../../src/board/view/viewport.js'
import { GRID, INK, MAX_STROKE_CHARS } from '../../src/board/config.js'

/** 캔버스 경로 대신 쓰는 가짜: 부른 명령을 글자로 적어 둔다 */
function recordingPath() {
  const log = []
  const f = (v) => (Math.round(v * 1000) / 1000).toString()
  return {
    log,
    moveTo: (x, y) => log.push(`M${f(x)},${f(y)}`),
    lineTo: (x, y) => log.push(`L${f(x)},${f(y)}`),
    quadraticCurveTo: (cx, cy, x, y) => log.push(`Q${f(cx)},${f(cy)},${f(x)},${f(y)}`),
    arc: (x, y, r, a0, a1, ccw) => log.push(`A${f(x)},${f(y)},${f(r)},${f(a0)},${f(a1)},${ccw ? 1 : 0}`),
    closePath: () => log.push('Z'),
  }
}

/** 화면에서 받은 점(CSS px)처럼 생긴 ㄴ자 + 곡선 획을 만든다. 엔진이 하는 순서 그대로: 격자에 맞추고 → 줄인다 */
function writeStroke({ widthBu = 1.5, viewScale = 1, pressure = true } = {}) {
  const width = widthToGu(widthBu)
  const simplifier = new StreamSimplifier(simplifyTolerance(width, viewScale), width * INK.storeThinning, INK.simplifierWindow)
  const raw = []
  // 아래로 내려가다가(ㄴ의 세로획) 꺾어서 오른쪽으로, 끝에서 살짝 휘어 올라간다
  for (let i = 0; i <= 60; i++) raw.push([400, 300 + i * 2, 0.2 + 0.4 * Math.sin((i / 60) * Math.PI)])
  for (let i = 1; i <= 70; i++) raw.push([400 + i * 2.3, 420, 0.45])
  for (let i = 1; i <= 30; i++) raw.push([561 + i * 1.5, 420 - i * i * 0.05, 0.45 - i * 0.012])
  for (const [xBu, yBu, p] of raw) {
    const [x, y] = quantizePoint(xBu, yBu)
    simplifier.add(x, y, quantizePressure(p, pressure))
  }
  return { simplifier, width, pressure }
}

const penStyle = (width, pressure, dash = 0) => ({ kind: 'p', color: 0x2e3542, width, dash, pressure })

test('1. 줄인 점 → 선 만들기 → 글자열 → 다시 읽기: 점·개수·사각형이 하나도 달라지지 않는다 (꺾인 모서리 포함)', () => {
  const { simplifier, width, pressure } = writeStroke()
  const { pts, n } = simplifier.finish()
  // 이 획에는 꺾인 모서리가 있어서 같은 점이 두 번 이어진 곳이 있어야 한다 (부호기가 이것을 빼면 모서리가 뭉개진다)
  let doubled = 0
  for (let i = 1; i < n; i++) if (pts[i * 3] === pts[i * 3 - 3] && pts[i * 3 + 1] === pts[i * 3 - 2]) doubled++
  assert.ok(doubled >= 1, '시험 획에 꺾인 모서리(같은 점 두 번)가 있어야 한다')

  const stroke = createStroke('-test0000000000000001', penStyle(width, pressure), pts, n)
  assert.match(stroke.data, STROKE_PATTERN)
  assert.ok(stroke.data.length <= MAX_STROKE_CHARS)

  const back = strokeFromData(stroke.id, stroke.data)
  assert.equal(back.n, n)
  assert.deepEqual(Array.from(back.pts), Array.from(pts).slice(0, n * 3))
  assert.deepEqual(Array.from(back.bounds), Array.from(stroke.bounds))
  assert.equal(back.data, stroke.data)
  for (const key of ['kind', 'color', 'width', 'dash', 'pressure']) assert.equal(back[key], stroke[key], key)
})

test('2. 쓰는 동안 조각으로 부호화한 것을 이어 붙이면 한 번에 부호화한 것과 같다', () => {
  const { simplifier, width, pressure } = writeStroke()
  const { pts, n } = simplifier.finish()
  const style = penStyle(width, pressure)
  const whole = encodeStroke(style, pts, n)

  const encoder = new StrokeEncoder(style)
  let joined = ''
  for (let i = 0; i < n; i++) {
    encoder.add(pts[i * 3], pts[i * 3 + 1], Math.round(pts[i * 3 + 2] * 63))
    if (i % 3 === 0) joined += encoder.take()
  }
  joined += encoder.take()
  assert.equal(joined, whole)
  assert.equal(decodeStroke(joined).n, n)
})

test('3. 쓰는 중의 선 [확정된 점…, 펜 위치]와 펜을 뗀 뒤의 선은 윤곽 명령이 같다', () => {
  for (const dash of [0, 1, 2]) {
    const { simplifier, width, pressure } = writeStroke({ widthBu: 6 })
    const head = simplifier.head()
    const livePts = [...Array.from(simplifier.out).slice(0, simplifier.n * 3), ...(head || [])]
    const liveShape = { ...penStyle(width, pressure, dash), pts: livePts, n: livePts.length / 3 }
    const live = buildStrokePath(liveShape, recordingPath()).log

    const { pts, n } = simplifier.finish()
    const stroke = createStroke('-test0000000000000002', penStyle(width, pressure, dash), pts, n)
    const committed = buildStrokePath(stroke, recordingPath()).log
    assert.ok(committed.length > 10)
    assert.deepEqual(live, committed, `선 모양 ${dash}`)

    // 글자열에서 되살린 선도 같은 윤곽을 낸다 (다른 기기의 화면)
    const remote = buildStrokePath(strokeFromData(stroke.id, stroke.data), recordingPath()).log
    assert.deepEqual(remote, committed, `선 모양 ${dash}: 되살린 선`)
  }
})

test('4. 저장소에 넣고 → 그 반대를 넣으면 처음과 같다. 되돌린 선은 같은 ID로 돌아온다', async () => {
  const store = createMemoryStore()
  const ref = { material: 'm1', page: 'p001', kind: 't' }
  const layer = store.layer(ref)
  const ids = createIdSource()
  const strokes = [0, 1, 2].map(() => {
    const { simplifier, width, pressure } = writeStroke()
    const { pts, n } = simplifier.finish()
    return createStroke(ids.next(), penStyle(width, pressure), pts, n)
  })
  const history = new History()

  // 선 세 개를 하나씩 쓴다
  for (const s of strokes) {
    const entry = { type: 'ink', ops: [{ layer: ref, add: { [s.id]: s.data }, remove: {} }] }
    store.apply(entryToOps(entry, store))
    history.push(entry)
  }
  const before = layer.entries().map(([id, data]) => `${id}=${data}`)
  assert.equal(before.length, 3)

  // 지우개로 두 개를 한 번에 지운다
  const erase = { type: 'ink', ops: [{ layer: ref, add: {}, remove: { [strokes[0].id]: strokes[0].data, [strokes[2].id]: strokes[2].data } }] }
  store.apply(entryToOps(erase, store))
  history.push(erase)
  assert.equal(layer.size, 1)

  // 되돌리기: 넣은 그대로 돌려받아 반대로 적용한다
  const undone = history.undo()
  assert.equal(undone, erase)
  await store.apply(entryToOps(invertEntry(undone), store))
  assert.deepEqual(layer.entries().map(([id, data]) => `${id}=${data}`), before)

  // 다시하기: 그대로 적용한다
  const redone = history.redo()
  store.apply(entryToOps(redone, store))
  assert.equal(layer.size, 1)
  assert.equal(layer.has(strokes[1].id), true)
})

test('5. 저장소 → 선 모음(scene): 글자열이 Stroke가 되어 ID순으로 나오고, 지우개 판정에 바로 쓸 수 있다', async () => {
  const store = createMemoryStore()
  const layer = store.layer({ material: 'm1', page: 'p001', kind: 't' })
  const scene = createScene({ decode: strokeFromData })
  const events = []
  scene.subscribe((e) => events.push(e))
  scene.setLayers([layer])
  await Promise.resolve() // 처음 묶음은 subscribe가 돌아온 뒤에 온다
  await Promise.resolve()
  assert.equal(scene.ready, true)

  const ids = createIdSource()
  const { simplifier, width, pressure } = writeStroke()
  const { pts, n } = simplifier.finish()
  const stroke = createStroke(ids.next(), penStyle(width, pressure), pts, n)
  store.apply([{ layer, add: { [stroke.id]: stroke.data, [ids.next()]: 'not-a-stroke' } }])

  // 알림은 apply 안에서 바로 온다. 읽지 못하는 글자열은 건너뛰고 센다
  const list = scene.strokes()
  assert.equal(list.length, 1)
  assert.equal(scene.skipped, 1)
  assert.equal(list[0].id, stroke.id)
  assert.deepEqual(Array.from(list[0].pts), Array.from(stroke.pts))
  assert.equal(scene.layerOf(stroke.id), layer)
  const last = events[events.length - 1]
  assert.equal(last.added.length, 1)

  // ㄴ자의 세로획을 가로지르는 지우개 (bu 400, 340 부근)
  const [ax, ay] = quantizePoint(380, 340)
  const [bx, by] = quantizePoint(420, 340)
  assert.equal(strokeHitBySegment(list[0], ax, ay, bx, by), true)
  // 획에서 멀리 떨어진 곳
  const [cx, cy] = quantizePoint(900, 900)
  assert.equal(strokeHitBySegment(list[0], cx, cy, cx + 100, cy), false)
  scene.destroy()
})

test('6. 고정 숫자: 16:9 페이지를 1620 × 790 화면에 맞추기 (툴바 오른쪽)', () => {
  const layout = layoutPage(16 / 9)
  assert.deepEqual(layout.card, { x: 420, y: 207, w: 1080, h: 666.75 })
  assert.deepEqual(layout.image, { x: 442, y: 229, w: 1036, h: 582.75 })
  assert.deepEqual(layout.footer, { x: 442, y: 827.75, w: 1036, h: 24 })

  const stage = { w: 1620, h: 790 }
  assert.equal(minScale(stage), 790 / 2160)
  const view = fitRect(stage, contentBounds(layout, []), fitPadding('right'))
  assert.ok(Math.abs(view.s - 734 / 666.75) < 1e-12) // 위 56은 도구 바로가기 막대 자리
  // 카드가 여백(왼쪽 25, 오른쪽 105, 위 56) 안에서 가운데에 온다
  const left = toCss(view, layout.card.x, layout.card.y)
  const right = toCss(view, layout.card.x + layout.card.w, layout.card.y + layout.card.h)
  assert.ok(Math.abs(left.x - 25 - (1620 - 105 - right.x)) < 1e-9)
  assert.ok(Math.abs(left.y - 56) < 1e-9 && Math.abs(right.y - 790) < 1e-9)
  // 맞춘 보기는 이동 한계를 그대로 통과한다
  const clamped = clampView(view, stage)
  assert.ok(Math.abs(clamped.s - view.s) < 1e-12 && Math.abs(clamped.tx - view.tx) < 1e-9 && Math.abs(clamped.ty - view.ty) < 1e-9)
  // 화면 좌표 ↔ 판 좌표
  const b = toBoard(view, 810, 395)
  const c = toCss(view, b.x, b.y)
  assert.ok(Math.abs(c.x - 810) < 1e-9 && Math.abs(c.y - 395) < 1e-9)
})

test('7. 판 밖의 필기도 화면에 맞춤에 들어간다 (선의 사각형은 gu, 판은 bu)', () => {
  const layout = layoutPage(16 / 9)
  const width = widthToGu(6)
  // 카드 왼쪽 바깥(판 x 100~300 bu)에 쓴 선
  const pts = [100 * GRID, 500 * GRID, 0.5, 300 * GRID, 520 * GRID, 0.5]
  const stroke = createStroke('-test0000000000000003', { kind: 'p', color: 0, width, dash: 0, pressure: false }, pts, 2)
  const bounds = contentBounds(layout, [stroke])
  assert.ok(bounds.x < 100 && bounds.x > 90, `왼쪽 끝 ${bounds.x}`)
  assert.equal(bounds.x + bounds.w, layout.card.x + layout.card.w)
  // 화이트보드는 필기와 상관없이 판 전체
  assert.deepEqual(contentBounds(null, [stroke]), { x: 0, y: 0, w: 1920, h: 1080 })
})
