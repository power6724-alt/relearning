// 모둠 판 커서 글자열 (docs/board-design.md 22.3 gcur, 22.6): "m1-p003 812,440" (+ 선생님 이름)
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatCursor, parseCursor } from '../../src/lib/groups.js'

const eq = assert.deepStrictEqual

test('커서 글자열 만들기: 판 단위 정수, 쪽은 세 자리, 이름은 60자 안에서 붙인다', () => {
  eq(formatCursor({ material: 'm1', pageIndex: 2, x: 812.4, y: 439.6 }), 'm1-p003 812,440')
  eq(formatCursor({ material: 'm12', pageIndex: 0, x: -3.2, y: 1e9 }), 'm12-p001 -3,99999')
  eq(formatCursor({ material: 'm1', pageIndex: 0, x: 1, y: 2 }, '  가나 다  '), 'm1-p001 1,2 가나 다')
  const long = formatCursor({ material: 'm1234', pageIndex: 998, x: -99999, y: -99999 }, '가'.repeat(80))
  assert.ok(long.length <= 60 && long.startsWith('m1234-p999 -99999,-99999 가'), long)
  for (const bad of [null, { material: 'x1', pageIndex: 0, x: 0, y: 0 }, { material: 'm1', pageIndex: -1, x: 0, y: 0 }, { material: 'm1', pageIndex: 999, x: 0, y: 0 }, { material: 'm1', pageIndex: 0, x: NaN, y: 0 }]) {
    eq(formatCursor(bad), null)
  }
})

test('커서 글자열 읽기: 만든 것을 되돌리고, 모양이 틀리면 null', () => {
  eq(parseCursor('m1-p003 812,440'), { material: 'm1', pageIndex: 2, x: 812, y: 440, name: '' })
  eq(parseCursor('m2-p001 -5,7 가나다'), { material: 'm2', pageIndex: 0, x: -5, y: 7, name: '가나다' })
  const at = { material: 'm7', pageIndex: 41, x: 1919, y: 1079 }
  eq(parseCursor(formatCursor(at, '선생')), { ...at, name: '선생' })
  for (const bad of [null, 5, '', 'm1-p000 1,2', 'm1-p1 1,2', 'm1-p001 1.5,2', 'm1-p001 1,2,3', 'x1-p001 1,2', `m1-p001 1,2 ${'가'.repeat(60)}`]) eq(parseCursor(bad), null)
})
