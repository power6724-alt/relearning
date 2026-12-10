// 물건 글자 배치 시험 (docs/board-design.md 15.3). 글자 폭은 가짜: 한 글자 = 글자 크기 × 0.5 (bu).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  wrapText,
  layoutObject,
  objectRect,
  hitObject,
  clampObjectToBoard,
  createLayoutCache,
} from '../../src/board/objects/objectLayout.js'
import { OBJECTS } from '../../src/board/config.js'

let measured = 0
const measure = (text, fontPx) => {
  measured++
  return text.length * fontPx * 0.5
}
// 크기 20이면 한 글자 10 bu → 폭 100에 10글자
const wrap = (text, w = 100) => wrapText(text, w, 20, measure)

test('줄 바꾸기: 사용자 줄바꿈, 넘기 직전의 띄어쓰기, 띄어쓰기가 없으면 글자 사이', () => {
  assert.deepEqual(wrap('짧은 글'), ['짧은 글'])
  assert.deepEqual(wrap('가\n\n나\n'), ['가', '', '나', ''])
  assert.deepEqual(wrap(''), [''])
  assert.deepEqual(wrap('aaaa bbbb cccc'), ['aaaa bbbb', 'cccc'], '넘치는 첫 글자가 띄어쓰기')
  assert.deepEqual(wrap('aaa bbbbbbbb'), ['aaa', 'bbbbbbbb'])
  assert.deepEqual(wrap('가나다라마바사아자차카타파하'), ['가나다라마바사아자차', '카타파하'])
  assert.deepEqual(wrap('abcdefghij'), ['abcdefghij'], '딱 맞으면 그대로')
  assert.deepEqual(wrap('abc', 5), ['a', 'b', 'c'], '한 글자도 안 들어가도 한 글자씩')
  assert.deepEqual(wrap('aaaaaaaaa😀b'), ['aaaaaaaaa', '😀b'], '두 칸짜리 글자를 가르지 않는다')
  // 검토에서 찾은 것: 띄어쓰기 여럿, 띄어쓰기로 시작하는 문단, 이모지 묶음
  assert.deepEqual(wrap('aaaa  bbbb', 45), ['aaaa', 'bbbb'], '띄어쓰기 두 칸이어도 낱말을 가르지 않는다')
  assert.deepEqual(wrap(`${' '.repeat(12)}x`, 40), [' '.repeat(12), 'x'], '띄어쓰기만으로 넘치면 그 줄을 두고 다음 줄로')
  assert.deepEqual(wrap('aaaaaaa👍🏽b'), ['aaaaaaa', '👍🏽b'], '이모지와 피부색을 가르지 않는다')
  assert.deepEqual(wrap('a\tb'), ['a\tb'], '탭은 저장할 때 띄어쓰기로 바뀐다 (여기서는 그대로)')
})

test('layoutObject: 텍스트 높이 = 줄 수 × 줄 높이, 메모는 여백을 빼고 줄을 바꾸며 h보다 작아지지 않는다', () => {
  const t = layoutObject({ type: 'text', w: 100, size: 20, text: 'aaaa bbbb cccc' }, measure)
  assert.deepEqual(t, { lines: ['aaaa bbbb', 'cccc'], width: 100, height: 2 * 20 * OBJECTS.lineHeight, fontPx: 20, lineHeightPx: 26, padding: 0 })
  const { memoFontSize: f, memoPadding: p } = OBJECTS
  const short = layoutObject({ type: 'memo', w: 300, h: 300, text: '메모' }, measure)
  assert.deepEqual([short.fontPx, short.padding, short.height, short.lines], [f, p, 300, ['메모']])
  const perLine = Math.floor((300 - 2 * p) / (f * 0.5))
  const long = layoutObject({ type: 'memo', w: 300, h: 120, text: 'x'.repeat(perLine * 5) }, measure)
  assert.equal(long.lines.length, 5)
  assert.equal(long.height, 2 * p + 5 * f * OBJECTS.lineHeight, '글이 넘치면 메모가 아래로 늘어난다')
  assert.deepEqual(objectRect({ x: 7, y: 8 }, long), { x: 7, y: 8, w: 300, h: long.height })
})

test('hitObject: 맨 위(ID가 가장 큰) 물건, 여유 거리; clampObjectToBoard: 판 안으로', () => {
  const a = { id: 'a', x: 0, y: 0, w: 100, h: 100 }
  const b = { id: 'b', x: 50, y: 50, w: 100, h: 100 }
  const rectOf = (o) => o
  assert.equal(hitObject([b, a], 60, 60, rectOf), b, '순서와 상관없이 ID가 큰 것')
  assert.equal(hitObject([a, b], 10, 10, rectOf), a)
  assert.equal(hitObject([a, b], 155, 60, rectOf), null)
  assert.equal(hitObject([a, b], 155, 60, rectOf, 6), b)
  const layout = { width: 300, height: 200 }
  const inside = { x: 10, y: 10 }
  assert.equal(clampObjectToBoard(inside, layout), inside, '안에 있으면 같은 객체')
  assert.deepEqual(clampObjectToBoard({ id: 'q', x: 1800.6, y: -5 }, layout), { id: 'q', x: 1620, y: 0 })
  assert.deepEqual(clampObjectToBoard({ x: 10, y: 1000 }, { width: 100, height: 2000 }), { x: 10, y: 0 }, '판보다 높으면 위에 붙인다')
})

test('createLayoutCache: 자리만 다르면 다시 재지 않고, 상한을 넘으면 오래된 것부터 버린다', () => {
  const cache = createLayoutCache(measure, 2)
  const t = { type: 'text', x: 0, y: 0, w: 100, size: 20, text: 'aaaa bbbb cccc' }
  measured = 0
  const l1 = cache.get(t)
  const n = measured
  assert.ok(n > 0)
  assert.equal(cache.get({ ...t, x: 500, y: 9 }), l1)
  assert.equal(measured, n, '옮기기만 했으면 재지 않는다')
  assert.ok(Object.isFrozen(l1) && Object.isFrozen(l1.lines))
  cache.get({ ...t, w: 200 })
  cache.get({ ...t, w: 300 })
  assert.equal(cache.size, 2)
  assert.notEqual(cache.get(t), l1, '버려진 뒤에는 새로 계산')
})
