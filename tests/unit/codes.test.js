// 코드·학생 키·새벽 4시 계산 시험 (docs/board-design.md 17.2). src/lib/codes.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRules } from '../../rules/build.mjs'
import {
  CODE_CHARS,
  MAX_SPENT,
  MAX_TRIES,
  PIN_SHAPE,
  dayStart,
  guestWho,
  isClassId,
  isJoinCode,
  isRoomCode,
  isSid,
  newCode,
  newGuestKey,
  sidOf,
  studentNoOf,
} from '../../src/lib/codes.js'

const eq = assert.deepStrictEqual

test('코드: 앞 글자 + 7글자, 헷갈리는 글자 없음. 게스트 열쇠는 12글자', () => {
  eq([CODE_CHARS.length, /[ilo01]/.test(CODE_CHARS)], [31, false])
  const codes = new Set(Array.from({ length: 300 }, () => newCode('c')))
  eq(codes.size, 300)
  for (const code of codes) assert.match(code, /^c[abcdefghjkmnpqrstuvwxyz23456789]{7}$/)
  eq([isClassId(newCode('c')), isJoinCode(newCode('j')), isRoomCode(newCode('r'))], [true, true, true])
  eq([isClassId(newCode('j')), isJoinCode(newCode('r')), isRoomCode(newCode('c'))], [false, false, false])
  eq([isClassId('cabcdefi'), isClassId('cabc'), isClassId('CABCDEFG'), isClassId(null), isJoinCode(123), isRoomCode('rabcdefg ')], [false, false, false, false, false, false])
  assert.match(newGuestKey(), /^[abcdefghjkmnpqrstuvwxyz23456789]{12}$/)
  assert.notEqual(newGuestKey(), newGuestKey())
})

test('코드: crypto가 없는 곳에서도 만들어진다', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true })
  try {
    assert.ok(isRoomCode(newCode('r')))
    eq(newGuestKey().length, 12)
  } finally {
    Object.defineProperty(globalThis, 'crypto', saved)
  }
})

test('학생 키: u + 학번. 반의 앞자리 + 번호 두 자리, 앞자리가 없으면 번호가 학번 전체', () => {
  eq([sidOf('108', 5), sidOf('108', '05'), sidOf('108', ' 12 '), sidOf('3', 7), sidOf('', '10805'), sidOf('', 30123)], ['u10805', 'u10805', 'u10812', 'u307', 'u10805', 'u30123'])
  eq([sidOf('108', 0), sidOf('108', 100), sidOf('108', 'a'), sidOf('108', ''), sidOf('108', -1), sidOf('', '12'), sidOf('', '123456789'), sidOf('1234567', 1)], [null, null, null, null, null, null, null, null])
  eq([sidOf(undefined, '108'), sidOf('108')], ['u108', null])
  eq([isSid('u108'), isSid('u10805'), isSid('u12345678'), isSid('u12'), isSid('u123456789'), isSid('x10805'), isSid('u1080a'), isSid(10805)], [true, true, true, false, false, false, false, false])
  eq([studentNoOf('u10805'), studentNoOf('u00123'), studentNoOf('10805'), studentNoOf(null)], ['10805', '00123', '', ''])
  eq(guestWho('abc123'), 'gabc123')
})

test('핀과 한도', () => {
  eq(['0000', '1234', '123', '12345', '12a4', ' 1234', ''].map((pin) => PIN_SHAPE.test(pin)), [true, true, false, false, false, false, false])
  eq([MAX_TRIES, MAX_SPENT], [10, 20])
})

test('오늘 새벽 4시(한국 시각): 바로 앞과 뒤, 그리고 규칙의 식과 같은 셈', () => {
  const four = Date.UTC(2026, 11, 1, 19, 0, 0) // 한국 시각 2026-12-02 04:00
  const DAY = 86400000
  eq([dayStart(four), dayStart(four + 1), dayStart(four + DAY - 1)], [four, four, four])
  eq([dayStart(four - 1), dayStart(four + DAY)], [four - DAY, four + DAY])
  eq(new Date(dayStart(Date.UTC(2026, 11, 2, 0, 30))).toISOString(), '2026-12-01T19:00:00.000Z', '한국 시각 12월 2일 09:30 → 그날 04:00')
  eq(new Date(dayStart(Date.UTC(2026, 11, 2, 18, 30))).toISOString(), '2026-12-01T19:00:00.000Z', '한국 시각 12월 3일 03:30 → 전날 04:00')

  // 규칙에 적힌 식을 그대로 꺼내 같은 값이 나오는지 본다
  const text = JSON.stringify(buildRules())
  const found = text.match(/\.val\(\) > now - \(\(now \+ (\d+)\) % (\d+)\)/)
  assert.ok(found, '규칙에 새벽 4시 식이 있어야 한다')
  const [shift, day] = [Number(found[1]), Number(found[2])]
  for (const now of [four - 1, four, four + 1, four + 12345678, Date.UTC(2027, 2, 2, 3, 4, 5), 1764650000000]) {
    eq(dayStart(now), now - ((now + shift) % day), String(now))
  }
})
