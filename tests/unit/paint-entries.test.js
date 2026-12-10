// render/paintEntries.js: 가짜 캔버스(불린 명령을 적어 둔다)로 순서·색·자리 맞춤·건너뛰기를 확인한다.
// 화면(Path2D)이 없으므로 명령을 적어 두는 가짜 Path2D를 끼운다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeStroke } from '../../src/board/ink/codec.js'

globalThis.Path2D ??= class {
  constructor() {
    this.ops = []
  }
  moveTo(...a) {
    this.ops.push(['M', ...a])
  }
  lineTo(...a) {
    this.ops.push(['L', ...a])
  }
  arc(...a) {
    this.ops.push(['A', ...a])
  }
  closePath() {
    this.ops.push(['Z'])
  }
}
const { paintEntries, paintItems, createEntryDecoder } = await import('../../src/board/render/paintEntries.js')
const { encodeObject } = await import('../../src/board/objects/objectCodec.js')
const { strokeFromData } = await import('../../src/board/ink/stroke.js')

function fakeCtx() {
  const log = []
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    font: '',
    save: () => log.push(['save']),
    restore: () => log.push(['restore']),
    setTransform: (...a) => log.push(['transform', ...a]),
    fill: (path) => log.push(['fill', ctx.fillStyle, ctx.globalAlpha, Boolean(path?.ops?.length)]),
    measureText: (text) => ({ width: String(text).length * 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
  }
  for (const name of ['beginPath', 'rect', 'clip', 'closePath', 'moveTo', 'arcTo', 'stroke', 'fillText']) ctx[name] ??= (...a) => log.push([name, ...a])
  return { ctx, log }
}

const line = (color, kind = 'p') => encodeStroke({ kind, color, width: 96, dash: 0, pressure: false }, [3200, 3200, 0, 6400, 3200, 0], 2)
const ID = (n) => `-PaintTest${String(n).padStart(10, '0')}`

test('선을 그 색으로 칠하고, 그린 수를 돌려준다. 읽지 못하는 글자열은 건너뛴다', () => {
  const { ctx, log } = fakeCtx()
  const entries = [
    [ID(1), line(0xff0000)],
    [ID(2), 'garbage'],
    [ID(3), line(0x0000ff, 'h')],
  ]
  const count = paintEntries(ctx, entries, { x: 100, y: 50, w: 400, h: 300 }, 0.5, 200, 150)
  assert.equal(count, 2)
  const fills = log.filter((op) => op[0] === 'fill')
  assert.deepEqual(fills.map((op) => op[1]), ['#ff0000', '#0000ff'])
  assert.ok(fills.every((op) => op[3]), '윤곽이 있는 도형을 칠한다')
  assert.ok(fills[1][2] < 1, '형광펜은 반투명')
  // 판 좌표(gu) → 그림 px: k = S / 32, 원점은 region의 왼쪽 위
  const transform = log.find((op) => op[0] === 'transform')
  assert.deepEqual(transform, ['transform', 0.5 / 32, 0, 0, 0.5 / 32, -50, -25])
  assert.equal(log.at(-1)[0], 'restore', '그린 뒤 캔버스 상태를 되돌린다')
})

test('빈 목록이면 아무것도 칠하지 않고 0', () => {
  const { ctx, log } = fakeCtx()
  assert.equal(paintEntries(ctx, [], { x: 0, y: 0, w: 1920, h: 1080 }, 0.1, 192, 108), 0)
  assert.equal(log.filter((op) => op[0] === 'fill').length, 0)
})

test('읽은 것을 기억하는 곳: 바뀌지 않은 글자열은 다시 읽지 않고 같은 선 객체를 준다 (선 윤곽 기억이 맞게)', () => {
  let calls = 0
  const decoder = createEntryDecoder({ decodeStroke: (id, data) => (calls++, strokeFromData(id, data)) })
  const entries = [[ID(1), line(0xff0000)], [ID(2), line(0x00ff00)]]
  const first = decoder.decode(entries)
  assert.equal(calls, 2)
  const again = decoder.decode([...entries]) // 같은 내용의 새 배열
  assert.equal(calls, 2, '다시 읽지 않는다')
  assert.ok(first.strokes.every((s, i) => s === again.strokes[i]), '같은 선 객체')
  assert.equal(decoder.decode(entries).strokes.length, 2)
  const changed = decoder.decode([entries[0], [ID(2), line(0x0000ff)], [ID(3), line(0x123456)]])
  assert.equal(calls, 4, '바뀐 것과 새 것만 읽는다')
  assert.equal(changed.strokes[0], first.strokes[0])
  // 두 번째 그리기도 선을 다시 읽지 않는다
  const { ctx } = fakeCtx()
  const layer = decoder.decode([entries[0]])
  paintItems(ctx, [layer], { x: 0, y: 0, w: 1920, h: 1080 }, 0.1, 192, 108)
  paintItems(ctx, [decoder.decode([entries[0]])], { x: 0, y: 0, w: 1920, h: 1080 }, 0.1, 192, 108)
  assert.equal(calls, 4)
})

test('여러 층은 화면 순서로 한 번에: 모든 층의 물건(아래 층부터) 다음에 모든 층의 선(아래 층부터)', () => {
  const { ctx, log } = fakeCtx()
  const memo = (color) => encodeObject({ type: 'memo', x: 100, y: 100, w: 200, h: 200, color, text: '' })
  const decoder = () => createEntryDecoder()
  const layers = [
    decoder().decode([[ID(1), line(0xff0000)], ['m_a', memo('#FFF59D')]]),
    decoder().decode([[ID(2), line(0x0000ff)], ['m_b', memo('#C8E6C9')]]),
  ]
  paintItems(ctx, layers, { x: 0, y: 0, w: 1920, h: 1080 }, 0.1, 192, 108)
  const fills = log.filter((op) => op[0] === 'fill').map((op) => op[1].toLowerCase())
  const at = (color) => fills.indexOf(color)
  assert.ok(at('#fff59d') >= 0 && at('#c8e6c9') > at('#fff59d'), `물건: 아래 층부터 ${fills}`)
  assert.ok(at('#ff0000') > at('#c8e6c9') && at('#0000ff') > at('#ff0000'), `선은 모든 물건 위에 ${fills}`)
})
