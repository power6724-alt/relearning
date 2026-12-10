// render/inkSurface.js: 가짜 캔버스(픽셀마다 "칠한 선의 ID 목록"을 적는다)로 순서와 결과를 확인한다.
// 형광펜이 두 번 칠해지면 같은 ID가 두 번 적히므로, "깨끗하게 한 번 그린 것"과 견주면 드러난다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { RENDER } from '../../src/board/config.js'
import { createInkSurface } from '../../src/board/render/inkSurface.js'

const SIZE = 48
const GEOM = { width: SIZE, height: SIZE, k: 1, ox: 0, oy: 0 }

function fakeCanvas() {
  let cells = []
  let clip = null // [{ x, y, w, h }] 또는 null
  let pending = []
  const stack = []
  const inClip = (x, y) => !clip || clip.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    setTransform() {},
    save: () => stack.push(clip),
    restore: () => {
      clip = stack.pop()
    },
    beginPath: () => {
      pending = []
    },
    rect: (x, y, w, h) => pending.push({ x, y, w, h }),
    clip: () => {
      clip = pending
    },
    clearRect(x, y, w, h) {
      for (let j = y; j < y + h; j += 1) for (let i = x; i < x + w; i += 1) if (inClip(i, j)) cells[j * canvas.width + i] = ''
    },
    fill(stroke) {
      const [x0, y0, x1, y1] = stroke.bounds
      for (let j = Math.max(0, y0); j < Math.min(canvas.height, y1); j += 1) {
        for (let i = Math.max(0, x0); i < Math.min(canvas.width, x1); i += 1) {
          if (inClip(i, j)) cells[j * canvas.width + i] += `${stroke.id},`
        }
      }
    },
  }
  let width = 0
  const canvas = {
    height: 0,
    get width() {
      return width
    },
    set width(value) {
      width = value
      cells = new Array(value * canvas.height).fill('') // 크기를 바꾸면 지워진다
    },
    getContext: () => ctx,
    picture: () => cells.join('|'),
  }
  // height를 width 뒤에 넣으므로, 그때 다시 채운다
  let height = 0
  Object.defineProperty(canvas, 'height', {
    get: () => height,
    set: (value) => {
      height = value
      cells = new Array(width * value).fill('')
    },
  })
  return canvas
}

function setup() {
  const made = []
  const surface = createInkSurface({
    createCanvas: () => {
      const canvas = fakeCanvas()
      made.push(canvas)
      return canvas
    },
    getPath: (stroke) => stroke,
  })
  return { surface, made }
}

// 씨앗이 있는 가짜 난수
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const idOf = (n) => `s${String(n).padStart(5, '0')}`
function makeStroke(n, rand, kind = rand() < 0.3 ? 'h' : 'p') {
  const x = Math.floor(rand() * (SIZE - 10))
  const y = Math.floor(rand() * (SIZE - 10))
  return { id: idOf(n), kind, color: 0x123456, n: 10, bounds: [x, y, x + 2 + Math.floor(rand() * 8), y + 2 + Math.floor(rand() * 8)] }
}
const sorted = (list) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1))

/** 같은 목록을 깨끗하게 한 번 그린 그림 */
function cleanPicture(strokes) {
  const { surface } = setup()
  surface.configure(GEOM)
  surface.beginRebuild(sorted(strokes))
  assert.equal(surface.step(Infinity).done, true)
  return surface.canvas.picture()
}

test('나눠 그리기: 다 그릴 때까지 옛 그림을 보여 주고, 바꿔 끼우면 옛 캔버스를 비운다', () => {
  const rand = rng(1)
  const strokes = Array.from({ length: 12 }, (_, i) => makeStroke(i, rand))
  const { surface, made } = setup()
  assert.equal(surface.beginRebuild(strokes), false) // configure 전
  surface.configure(GEOM)
  assert.equal(surface.canvas, null)
  assert.equal(surface.ready, false)
  surface.beginRebuild(strokes)
  assert.equal(surface.rebuilding, true)
  let steps = 0
  let total = 0
  for (;;) {
    const r = surface.step(25) // 선 하나가 조절점 10개 → 한 번에 3개
    steps += 1
    total += r.points
    if (r.done) break
    assert.equal(surface.canvas, null)
  }
  assert.equal(steps, 4)
  assert.equal(total, 120)
  assert.ok(surface.ready && !surface.rebuilding)
  assert.deepEqual(surface.transform, GEOM)
  assert.equal(surface.canvas.picture(), cleanPicture(strokes))
  assert.deepEqual(surface.step(100), { done: false, points: 0 }) // 그릴 것이 없다

  // 모양을 바꾼다: 옛 그림은 새 그림이 끝날 때까지 남는다
  const first = surface.canvas
  const next = { ...GEOM, ox: -3 }
  surface.configure(next)
  assert.equal(surface.canvas, first)
  assert.equal(surface.ready, false)
  assert.deepEqual(surface.shownTransform, GEOM)
  surface.beginRebuild(strokes)
  surface.step(Infinity)
  assert.ok(surface.ready && surface.canvas !== first)
  assert.equal(first.width, 0)
  assert.equal(first.height, 0)
  assert.equal(made.length, 2)

  // 그리다 그만두면 그리던 캔버스를 비우고, 원하는 모양은 보이는 그림의 것으로 돌아간다
  surface.configure(GEOM)
  surface.beginRebuild(strokes)
  surface.step(25)
  surface.cancelRebuild()
  assert.equal(made[2].width, 0)
  assert.ok(!surface.rebuilding && surface.ready)
  assert.deepEqual(surface.config, next)
  // 다른 모양으로 configure하면 그리던 것은 버린다
  surface.configure(GEOM)
  surface.beginRebuild(strokes)
  surface.configure({ ...GEOM, oy: 2 })
  assert.equal(surface.rebuilding, false)
  assert.equal(made[3].width, 0)
  surface.release()
  assert.equal(surface.canvas, null)
  assert.equal(surface.config, null)
  assert.ok(made.every((canvas) => canvas.width === 0))
})

test('더하기·지우기를 섞어도 깨끗하게 한 번 그린 것과 같다 (맨 위 덧칠 + 부분 다시 그리기)', () => {
  const rand = rng(7)
  const { surface } = setup()
  surface.configure(GEOM)
  let list = Array.from({ length: 10 }, (_, i) => makeStroke(i * 2, rand))
  surface.beginRebuild(list)
  surface.step(Infinity)
  let next = 100
  for (let round = 0; round < 60; round += 1) {
    const changes = 1 + Math.floor(rand() * 3)
    for (let c = 0; c < changes; c += 1) {
      const roll = rand()
      if (roll < 0.45) {
        const stroke = makeStroke((next += 1), rand) // 맨 위
        list = [...list, stroke]
        surface.add(stroke, true)
        assert.ok(surface.has(stroke)) // 바로 칠해졌다
      } else if (roll < 0.7 && list.length) {
        const stroke = list[Math.floor(rand() * list.length)]
        list = list.filter((s) => s !== stroke)
        surface.remove(stroke)
        assert.ok(!surface.has(stroke))
      } else {
        const stroke = makeStroke(Math.floor(rand() * 20) * 2 + 1, rand) // 사이에 끼는 ID (되돌리기)
        if (list.some((s) => s.id === stroke.id)) continue
        list = sorted([...list, stroke])
        surface.add(stroke, false)
        assert.ok(!surface.has(stroke)) // flush 전에는 아직 칠해지지 않았다
      }
    }
    surface.flush(list)
    assert.equal(surface.canvas.picture(), cleanPicture(list), `${round}번째 뒤`)
    assert.ok(list.every((s) => surface.has(s)))
  }
  assert.equal(surface.stats().rebuildStarts, 1)
  assert.ok(surface.stats().dirtyRepaints > 10)
})

test('다시 그리는 도중의 더하기·지우기: 보이는 그림에는 바로, 새 그림에는 바꿔 끼우기 전에 반영된다', () => {
  const rand = rng(21)
  const { surface } = setup()
  surface.configure(GEOM)
  let list = Array.from({ length: 30 }, (_, i) => makeStroke(i * 2, rand))
  surface.beginRebuild(list)
  surface.step(Infinity)
  const old = surface.canvas
  surface.beginRebuild(list) // 다시 그리기 시작
  let next = 200
  let done = false
  let guard = 0
  while (!done) {
    // 형광펜 더하기, 펜 선 지우기, 펜 선 더하기, 사이에 끼는 선 더하기
    const highlighter = makeStroke((next += 1), rand, 'h')
    const victim = list[Math.floor(rand() * list.length)]
    const pen = makeStroke((next += 1), rand, 'p')
    const between = makeStroke(guard * 2 + 1, rand)
    list = sorted([...list.filter((s) => s !== victim), highlighter, pen, between])
    surface.add(highlighter, true)
    surface.remove(victim)
    surface.add(pen, true)
    surface.add(between, false)
    surface.flush(list)
    if (surface.canvas === old) assert.equal(old.picture(), cleanPicture(list)) // 옛 그림도 늘 맞다
    done = surface.step(40).done
    guard += 1
    assert.ok(guard < 50)
  }
  assert.ok(guard > 3, '여러 번에 나눠 그렸다')
  assert.notEqual(surface.canvas, old)
  assert.equal(old.width, 0)
  assert.equal(surface.canvas.picture(), cleanPicture(list))
  assert.ok(list.every((s) => surface.has(s)))
  assert.equal(surface.stats().restarts, 0)
})

test('적어 둔 변경이 64개를 넘으면 지금 목록으로 처음부터 다시 그린다', () => {
  const rand = rng(5)
  const { surface, made } = setup()
  surface.configure(GEOM)
  let list = Array.from({ length: 20 }, (_, i) => makeStroke(i, rand))
  surface.beginRebuild(list)
  surface.step(50)
  // 더하기 64개 + 지우기 1개 = 65개째에서 넘친다
  for (let i = 0; i < RENDER.rebuildLogMax; i += 1) {
    const stroke = makeStroke(1000 + i, rand)
    list = [...list, stroke]
    surface.add(stroke, true)
    if (i === 3) {
      surface.remove(list[0])
      list = list.slice(1)
    }
  }
  const s = surface.stats()
  assert.equal(s.restarts, 1)
  assert.equal(s.progress.index, 0)
  assert.equal(s.progress.log, 0)
  assert.equal(s.progress.total, list.length)
  assert.equal(made[0].width, 0) // 그리던 캔버스는 비웠다
  surface.step(Infinity)
  assert.equal(surface.canvas.picture(), cleanPicture(list))
})

test('부분 다시 그리기에서 다시 칠할 선이 40개를 넘으면 통째로 다시 그린다', () => {
  const rand = rng(9)
  const { surface } = setup()
  surface.configure(GEOM)
  const wide = (n) => ({ id: idOf(n), kind: 'p', color: 0, n: 5, bounds: [0, 0, SIZE, SIZE] })
  let list = Array.from({ length: RENDER.dirtyMaxStrokes + 5 }, (_, i) => wide(i * 2))
  surface.beginRebuild(list)
  surface.step(Infinity)
  const shown = surface.canvas
  const late = makeStroke(1, rand) // 작은 ID: 사이에 끼어야 한다
  list = sorted([...list, late])
  surface.add(late, false)
  assert.equal(surface.flush(list), false)
  assert.ok(surface.rebuilding)
  assert.ok(!surface.has(late)) // 아직 어디에도 칠해지지 않았다
  assert.equal(surface.canvas, shown)
  assert.equal(surface.stats().overflows, 1)
  surface.step(Infinity)
  assert.ok(surface.has(late))
  assert.equal(surface.canvas.picture(), cleanPicture(list))
  // 모두 지우면 겹치는 선이 없으니 그 자리에서 지운다
  for (const stroke of list) surface.remove(stroke)
  assert.equal(surface.flush([]), true)
  assert.equal(surface.canvas.picture(), cleanPicture([]))
  assert.equal(surface.stats().rebuildStarts, 2)
})

test('onPainted: 한 캔버스에 칠한 묶음이 끝날 때마다 그 캔버스를 알려 준다 (칠한 것이 없으면 부르지 않는다)', () => {
  const rand = rng(11)
  const told = []
  const surface = createInkSurface({ createCanvas: fakeCanvas, getPath: (stroke) => stroke, onPainted: (canvas) => told.push(canvas) })
  surface.configure(GEOM)
  const list = [makeStroke(1, rand), makeStroke(2, rand), makeStroke(3, rand)]
  surface.beginRebuild(list)
  surface.step(Infinity) // 통째로 다시 그리기의 한 몫
  assert.equal(told.length, 1)
  assert.equal(told[0], surface.canvas)
  const top = { id: idOf(9), kind: 'p', color: 0, n: 5, bounds: [0, 0, SIZE, SIZE] } // 모든 선을 덮는다
  surface.add(top, true) // 맨 위에 덧칠
  assert.equal(told.length, 2)
  surface.remove(top)
  assert.equal(told.length, 2) // 지우기만 해서는 아직 칠하지 않는다
  surface.flush(list) // 부분 다시 그리기
  assert.equal(told.length, 3)
  surface.flush(list) // 다시 그릴 것이 없다
  assert.equal(told.length, 3)
  assert.ok(told.every((canvas) => canvas === surface.canvas))
})

test('넘쳐서 다 칠하지 못한 그림은 "낡음"이다: 준비됨이 아니고, 다시 그리기를 그만둬도 그 모양으로 돌아가지 않는다', () => {
  const rand = rng(13)
  const { surface } = setup()
  surface.configure(GEOM)
  const wide = (n) => ({ id: idOf(n), kind: 'p', color: 0, n: 5, bounds: [0, 0, SIZE, SIZE] })
  let list = Array.from({ length: RENDER.dirtyMaxStrokes + 5 }, (_, i) => wide(i * 2))
  surface.beginRebuild(list)
  surface.step(Infinity)
  assert.equal(surface.stale, false)
  assert.equal(surface.ready, true)
  const late = makeStroke(1, rand)
  list = sorted([...list, late])
  surface.add(late, false)
  surface.flush(list) // 넘친다 → 통째로 다시 그리기 시작
  assert.equal(surface.stale, true)
  assert.equal(surface.ready, false)
  assert.equal(surface.stats().stale, true)
  // 보기가 바뀌어 그리던 것을 그만둔다: 낡은 그림의 모양을 "원하는 모양"으로 되돌리지 않는다 (되돌리면 다시 그리지 않게 된다)
  surface.cancelRebuild()
  assert.equal(surface.config, null)
  assert.equal(surface.ready, false)
  // 다시 같은 모양으로 그리면 새 그림은 낡지 않았다
  surface.configure(GEOM)
  surface.beginRebuild(list)
  surface.step(Infinity)
  assert.equal(surface.stale, false)
  assert.equal(surface.ready, true)
  assert.equal(surface.canvas.picture(), cleanPicture(list))
})
