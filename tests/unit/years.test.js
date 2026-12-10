// 학년도 계산과 반 순서 (docs/board-design.md 24장)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareClasses } from '../../src/lib/classes.js'
import { archiveYearFor, groupByYear, isYear, overdueYears, schoolYearOf } from '../../src/lib/years.js'

const at = (text) => Date.parse(`${text}+09:00`)

test('학년도: 3월 1일 0시(한국 시각)에 바뀐다', () => {
  assert.equal(schoolYearOf(at('2026-12-07T10:00')), 2026)
  assert.equal(schoolYearOf(at('2027-02-28T23:59')), 2026)
  assert.equal(schoolYearOf(at('2027-03-01T00:00')), 2027)
  assert.equal(schoolYearOf(at('2028-02-29T12:00')), 2027)
})

test('보관할 학년도의 처음 값: 3월에 눌러도 마지막 수업의 학년도. 고른 반의 수업만 본다', () => {
  const rooms = [{ class: 'ca', created: at('2027-02-10T09:00') }, { class: 'cb', created: at('2027-03-03T09:00') }, { class: null, created: at('2027-03-04T09:00') }]
  const now = at('2027-03-05T09:00')
  assert.equal(archiveYearFor(['ca'], rooms, now), 2026)
  assert.equal(archiveYearFor(['ca', 'cb'], rooms, now), 2027)
  assert.equal(archiveYearFor(['cx'], rooms, now), 2027)
})

test('지난 학년도 묶기(새것이 앞), 지울 때가 된 학년도는 한 해를 다 보관한 뒤부터', () => {
  const old = { cb: 2026, ca: 2026, cc: 2027 }
  assert.deepEqual(groupByYear(old), [{ year: 2027, ids: ['cc'] }, { year: 2026, ids: ['ca', 'cb'] }])
  assert.deepEqual(groupByYear(undefined), [])
  assert.deepEqual(overdueYears(old, at('2028-02-28T12:00')), [])
  assert.deepEqual(overdueYears(old, at('2028-03-01T00:00')), [2026])
  assert.deepEqual(overdueYears(old, at('2029-03-02T00:00')), [2026, 2027])
  assert.ok(isYear(2026) && !isYear(1999) && !isYear(2026.5) && !isYear('2026'))
})

test('반 순서: 학년끼리 모이고, 그 안에서 반 번호 순', () => {
  const c = (name, p, o) => ({ name, p, o })
  const list = [c('2학년 3반', '203', 3), c('1학년 10반', '110', 10), c('1학년 3반', '103', 3), c('2학년 1반', '201', 1), c('동아리', '', 5)]
  assert.deepEqual([...list].sort(compareClasses).map((x) => x.name), ['동아리', '1학년 3반', '1학년 10반', '2학년 1반', '2학년 3반'])
})
