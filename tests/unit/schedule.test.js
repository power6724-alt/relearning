// 교시 시각·시간표·다음 수업 시각 시험 (docs/board-design.md 18.2, 18.6). src/lib/schedule.js
// 기기 시간대가 한국이 아니어도 같은 답이 나와야 하므로 이 시험은 뉴욕 시간대로 돈다.
process.env.TZ = 'America/New_York'
const { test } = await import('node:test')
const { default: assert } = await import('node:assert/strict')
const {
  countdown,
  formatBells,
  formatTimetable,
  formatWhen,
  kstDate,
  kstDayStart,
  kstMs,
  kstParts,
  kstTime,
  nextSlot,
  parseBells,
  parseTimetable,
  periodOf,
} = await import('../../src/lib/schedule.js')

const eq = assert.deepStrictEqual
const BELLS = '09:00,09:55,10:50,11:45,13:35,14:30,15:25'
const at = (date, time) => kstMs(date, time)
const badInput = { code: 'bad-input' }

test('한국 시각: 기기 시간대와 상관없이 UTC+9로 나누고 만든다', () => {
  eq(new Date(0).getTimezoneOffset() !== 0, true, '이 시험은 한국도 세계 표준시도 아닌 시간대에서 돈다')
  eq(at('2026-12-02', '09:00'), Date.UTC(2026, 11, 2, 0, 0))
  eq(at('2026-12-03', '00:30'), Date.UTC(2026, 11, 2, 15, 30), '한국 0시 30분 = 전날 세계 표준시 15시 30분')
  eq(kstParts(Date.UTC(2026, 11, 2, 15, 30)), { year: 2026, month: 12, day: 3, weekday: 4, hour: 0, minute: 30, second: 0 })
  eq([kstDate(Date.UTC(2026, 11, 2, 15, 30)), kstTime(Date.UTC(2026, 11, 2, 15, 30))], ['2026-12-03', '00:30'])
  eq(kstDayStart(at('2026-12-03', '13:35')), at('2026-12-03', '00:00'))
  eq([at('2026-02-30', '09:00'), at('2026-12-02', '24:00'), at('어제', '09:00'), at('2026-12-02', '9:05')], [null, null, null, at('2026-12-02', '09:05')])
})

test('교시 시각: 읽기·쓰기. 1교시부터 빈 칸 없이, 앞 교시보다 늦게, 10개까지', () => {
  eq(parseBells(BELLS).length, 7)
  eq([parseBells(null), parseBells(''), parseBells('09:00,xx,10:00')], [[], [], ['09:00']])
  eq(formatBells(['9:00', ' 09:55', '10:50', '', '']), '09:00,09:55,10:50')
  eq([formatBells([]), formatBells(['', '']), formatBells(null)], [null, null, null])
  assert.throws(() => formatBells(['09:00', '', '10:50']), { code: 'bad-input', message: /2교시 시각이 비어/ })
  assert.throws(() => formatBells(['09:00', '08:50']), { code: 'bad-input', message: /앞 교시보다/ })
  assert.throws(() => formatBells(['9시']), badInput)
  assert.throws(() => formatBells(['25:00']), badInput)
  assert.throws(() => formatBells(Array.from({ length: 11 }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`)), badInput)
  eq(formatBells(Array.from({ length: 10 }, (_, i) => `${8 + i}:00`)).split(',').length, 10)
})

test('반 시간표: 읽기·쓰기. 요일 1~7, 교시 1~10, 80자까지', () => {
  eq(parseTimetable('1:3,5;3:2;5:4'), { 1: [3, 5], 3: [2], 5: [4] })
  eq([parseTimetable(null), parseTimetable('엉망'), parseTimetable('8:1;1:0,2')], [{}, {}, { 1: [2] }])
  eq(formatTimetable({ 5: [4], 1: [5, 3, 3], 3: [2], 2: [] }), '1:3,5;3:2;5:4')
  eq([formatTimetable({}), formatTimetable(null), formatTimetable({ 1: [] })], [null, null, null])
  eq(formatTimetable(parseTimetable('1:3,5;3:2;5:4')), '1:3,5;3:2;5:4')
  assert.throws(() => formatTimetable({ 8: [1] }), badInput)
  assert.throws(() => formatTimetable({ 1: [11] }), badInput)
  assert.throws(() => formatTimetable({ 1: [1.5] }), badInput)
  assert.throws(() => formatTimetable({ 1: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 2: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 3: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }), badInput)
})

test('다음 수업 시각: 같은 날 늦은 교시, 주말 건너뛰기, 이미 배정된 시각 뒤, 시간표 없음', () => {
  const tt = '1:3;3:2,5' // 월 3교시, 수 2·5교시 (2026-12-02는 수요일)
  eq(kstParts(at('2026-12-02', '10:00')).weekday, 3)
  eq(nextSlot({ tt, bells: BELLS, after: at('2026-12-02', '08:00') }), at('2026-12-02', '09:55'))
  eq(nextSlot({ tt, bells: BELLS, after: at('2026-12-02', '10:00') }), at('2026-12-02', '13:35'), '같은 날 늦은 교시')
  eq(nextSlot({ tt, bells: BELLS, after: at('2026-12-02', '13:35') }), at('2026-12-07', '10:50'), '바로 그 시각은 지난 것으로 친다 → 다음 주 월요일')
  eq(nextSlot({ tt: '1:3;5:1', bells: BELLS, after: at('2026-12-04', '10:00') }), at('2026-12-07', '10:50'), '금요일 뒤에는 주말을 건너뛴다')
  eq(nextSlot({ tt, bells: BELLS, after: at('2026-12-02', '08:00'), taken: [at('2026-12-02', '13:35')] }), at('2026-12-07', '10:50'), '이미 배정된 시각 뒤')
  eq(nextSlot({ tt: parseTimetable(tt), bells: parseBells(BELLS), after: at('2026-12-02', '08:00') }), at('2026-12-02', '09:55'), '읽은 모양도 받는다')
  eq(nextSlot({ tt: '6:1', bells: BELLS, after: at('2026-12-02', '08:00') }), at('2026-12-05', '09:00'), '토요일 수업')
  eq(nextSlot({ tt: '3:9', bells: BELLS, after: at('2026-12-02', '08:00') }), null, '시각을 모르는 교시뿐')
  eq([nextSlot({ tt: null, bells: BELLS, after: 0 }), nextSlot({ tt, bells: null, after: 0 }), nextSlot({ tt, bells: BELLS, after: NaN })], [null, null, null])
  // 자정 가까이: 한국 수요일 23시 = 세계 표준시 수요일 14시. 다음 수업은 한국 목요일이 아니라(시간표 없음) 다음 주 월요일
  eq(nextSlot({ tt, bells: BELLS, after: at('2026-12-02', '23:00') }), at('2026-12-07', '10:50'))
})

test('교시 이름, 날짜 글자, 남은 시간', () => {
  eq([periodOf({ bells: BELLS, at: at('2026-12-02', '10:50') }), periodOf({ bells: BELLS, at: at('2026-12-02', '10:51') }), periodOf({ bells: null, at: 0 })], [3, null, null])
  eq(formatWhen(at('2026-12-03', '10:50'), BELLS), '12월 3일(목) 3교시')
  eq(formatWhen(at('2026-12-06', '10:30'), BELLS), '12월 6일(일) 10:30')
  eq([formatWhen(at('2026-12-07', '09:00')), formatWhen(NaN)], ['12월 7일(월) 09:00', ''])
  const start = at('2026-12-02', '13:35')
  eq(countdown(start, start - (12 * 60 + 3) * 1000), '12:03')
  eq(countdown(start, start - 400), '00:01')
  eq(countdown(start, start - (65 * 60 + 30) * 1000), '1시간 5분')
  eq(countdown(start, start - (2 * 86400 + 3 * 3600 + 59) * 1000), '2일 3시간')
  eq([countdown(start, start), countdown(start, start + 1), countdown(NaN, 0)], [null, null, null])
})
