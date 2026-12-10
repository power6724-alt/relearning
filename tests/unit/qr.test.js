// QR 그림 시험 (docs/board-design.md 17.7).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import qrcode from 'qrcode-generator'
import { qrPath } from '../../src/lib/qr.js'

const eq = assert.deepStrictEqual
const SHORT = 'https://my-relearning.example/j/jABCDEFG' // 40글자: 학생 입장 주소
const LONG = `https://my-relearning.example/g/rABCDEFG?k=${'k'.repeat(40)}` // 83글자: 게스트 주소

/** path를 다시 칸의 표로 (참 = 검은 칸). path 전체가 약속한 모양인지도 본다 */
function matrixOf({ size, d }) {
  const m = Array.from({ length: size }, () => new Array(size).fill(false))
  let used = 0
  for (const [all, x, y, w, back] of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
    used += all.length
    eq(w, back)
    for (let i = 0; i < Number(w); i++) {
      assert.equal(m[Number(y)][Number(x) + i], false, '겹치는 조각이 없다')
      m[Number(y)][Number(x) + i] = true
    }
  }
  eq(used, d.length, 'path에 다른 글자가 없다')
  return m
}

const FINDER = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']
const hasFinder = (m, x, y) => FINDER.every((line, dy) => [...line].every((bit, dx) => m[y + dy][x + dx] === (bit === '1')))

test('크기: 짧은 주소와 긴 주소, 여백', () => {
  // 오류 복구 M에서 3판(29칸)은 42바이트, 5판(37칸)은 84바이트까지 담는다
  eq(qrPath(SHORT).size, 29 + 4)
  eq(qrPath(LONG).size, 37 + 4)
  eq(qrPath(LONG + 'xx').size, 41 + 4, '85바이트는 6판')
  eq(qrPath('a').size, 21 + 4)
  eq(qrPath(SHORT, { margin: 0 }).size, 29)
  eq(qrPath(SHORT, { margin: 4 }).size, 29 + 8)
  eq(qrPath(SHORT, {}).size, 33)
  // 한글은 UTF-8(글자당 3바이트)로 담는다: 10글자 = 30바이트 → 3판
  eq(qrPath('가나다라마바사아자차').size, 29 + 4)
  // 너무 긴 글은 쉬운 말로 거절한다
  assert.throws(() => qrPath('x'.repeat(3000)), (error) => error instanceof Error && /너무 길어서/.test(error.message))
})

test('path의 칸이 부품이 정한 칸과 같고, 세 귀퉁이에 위치 무늬가 있다', () => {
  for (const [text, margin] of [[SHORT, 2], [LONG, 2], [SHORT, 0], [LONG, 5]]) {
    const result = qrPath(text, { margin })
    const m = matrixOf(result)
    const count = result.size - margin * 2
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    eq(qr.getModuleCount(), count)
    for (let y = 0; y < result.size; y++) {
      for (let x = 0; x < result.size; x++) {
        const inside = x >= margin && y >= margin && x < margin + count && y < margin + count
        assert.equal(m[y][x], inside && qr.isDark(y - margin, x - margin), `${x},${y}`)
      }
    }
    const far = margin + count - 7
    assert.ok(hasFinder(m, margin, margin), '왼쪽 위')
    assert.ok(hasFinder(m, far, margin), '오른쪽 위')
    assert.ok(hasFinder(m, margin, far), '왼쪽 아래')
    assert.ok(!hasFinder(m, far, far), '오른쪽 아래에는 없다')
    // 위치 무늬 바로 옆 한 줄은 흰 칸이다
    for (let i = 0; i < 8; i++) assert.equal(m[margin + 7][margin + i] || m[margin + i][margin + 7], false)
  }
})

test('같은 글이면 같은 그림, 다른 글이면 다른 그림', () => {
  eq(qrPath(SHORT), qrPath(SHORT))
  eq(qrPath(LONG, { margin: 3 }), qrPath(LONG, { margin: 3 }))
  assert.notEqual(qrPath(SHORT).d, qrPath(SHORT.replace('jABCDEFG', 'jABCDEFH')).d)
  assert.match(qrPath(SHORT).d, /^M\d+ \d+h\d+v1h-\d+z/)
})
