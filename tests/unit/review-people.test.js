// 클래스보드의 글자 만들기 시험 (docs/board-design.md 20.4): "누구의 필기" 목록, 배지, 날짜(한국 시각).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { badgeText, cardDate, peopleOf, timeRange } from '../../src/pages/review/people.js'

const eq = assert.deepStrictEqual
// 2026-11-30(월) 11:48 한국 시각 = 02:48 UTC
const AT = Date.UTC(2026, 10, 30, 2, 48)

test('사람 목록: 선생님이 맨 위, 다음 번호순 "N번 이름"', () => {
  const roster = { u10812: '다라마', u10801: '가나다', u10803: '나다라' }
  eq(peopleOf(roster, '108'), [
    { key: 't', label: '선생님' },
    { key: 'u10801', label: '1번 가나다' },
    { key: 'u10803', label: '3번 나다라' },
    { key: 'u10812', label: '12번 다라마' },
  ])
})

test('명단이 없으면 선생님만, 앞자리가 없는 반은 학번을 그대로', () => {
  eq(peopleOf(null, '108'), [{ key: 't', label: '선생님' }])
  eq(peopleOf({ u20105: '가나다', u301: '나다라' }, ''), [
    { key: 't', label: '선생님' },
    { key: 'u301', label: '301 나다라' },
    { key: 'u20105', label: '20105 가나다' },
  ])
})

test('배지와 카드 날짜', () => {
  eq([badgeText(31), badgeText(null), badgeText(0), badgeText(undefined)], ['31차시', '수업', '수업', '수업'])
  eq(cardDate(AT), '2026-11-30')
  eq(cardDate(Date.UTC(2026, 10, 30, 15, 30)), '2026-12-01') // 한국은 이미 다음 날 00:30
})

test('날짜·시간: 끝이 있으면 범위, 없으면 시작만, 날이 다르면 끝에도 날짜', () => {
  eq(timeRange(AT, AT + 50 * 60e3), '11월 30일(월) 11:48 ~ 12:38')
  eq(timeRange(AT, null), '11월 30일(월) 11:48')
  eq(timeRange(AT, AT + 24 * 3600e3), '11월 30일(월) 11:48 ~ 12월 1일(화) 11:48')
})
