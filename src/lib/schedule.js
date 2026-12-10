// 교시 시각(bells)·반 시간표(tt) 읽기/쓰기, 다음 수업 시각, 날짜 글자 (docs/board-design.md 18.2, 18.6).
// Firebase도 화면도 모르는 순수 모듈이다. 모든 계산은 한국 시각(UTC+9)으로 한다: 기기의 시간대 설정에 기대지 않는다.
// 여기의 모양은 보안 규칙(rules/build.mjs의 BELLS, TIMETABLE)과 짝이 맞아야 한다.

/** 교시는 최대 10개 */
export const MAX_PERIODS = 10
/** 수업 길이(분)의 범위 */
export const LEN_RANGE = Object.freeze({ min: 10, max: 240 })
/** 반 시간표 글자열의 최대 길이 */
export const MAX_TT_CHARS = 80

const MINUTE = 60000
const HOUR = 3600000
const DAY = 86400000
const KST = 9 * HOUR // 한국 시각 = 세계 표준시 + 9시간 (서머타임 없음)
const WEEKDAYS = ['', '월', '화', '수', '목', '금', '토', '일']
const SEARCH_DAYS = 15 // 다음 수업 시각은 2주 남짓 안에서 찾는다 (시간표가 있으면 1주 안에 반드시 있다)

// 화면에 보여 줄 수 있는 우리말 오류 (rooms.js의 problem과 같은 모양: message + code)
const bad = (message) => Object.assign(new Error(message), { code: 'bad-input' })

/**
 * 'H:MM' 또는 'HH:MM'을 'HH:MM'으로 고친다.
 * @param {unknown} text
 * @returns {string | null} 올바른 시각이 아니면 null (00:00 ~ 23:59)
 */
export function cleanTime(text) {
  const m = /^\s*([0-9]{1,2}):([0-9]{2})\s*$/.exec(String(text ?? ''))
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) return null
  return `${String(hour).padStart(2, '0')}:${m[2]}`
}

const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))

/**
 * 교시 시작 시각 글자열을 읽는다. 예: '09:00,09:55' → ['09:00', '09:55'].
 * @param {unknown} text DB의 mine/{uid}/bells
 * @returns {string[]} 1교시부터. 읽을 수 없는 칸을 만나면 거기서 멈춘다. 없으면 []
 */
export function parseBells(text) {
  if (typeof text !== 'string' || text === '') return []
  const out = []
  for (const piece of text.split(',').slice(0, MAX_PERIODS)) {
    const time = cleanTime(piece)
    if (!time) break
    out.push(time)
  }
  return out
}

/**
 * 교시 시작 시각들을 DB에 넣을 글자열로 만든다. 끝의 빈 칸은 버린다(그 교시 없음).
 * @param {Array<string | null | undefined>} bells 1교시부터의 시각 ('9:00'도 받는다)
 * @returns {string | null} 하나도 없으면 null
 * @throws {Error & { code: 'bad-input' }} 시각 모양이 틀렸거나, 중간에 빈 칸이 있거나, 앞 교시보다 이르거나, 10개를 넘을 때
 */
export function formatBells(bells) {
  const list = Array.isArray(bells) ? bells.map((item) => String(item ?? '').trim()) : []
  while (list.length > 0 && list.at(-1) === '') list.pop()
  if (list.length > MAX_PERIODS) throw bad(`교시는 ${MAX_PERIODS}교시까지 적을 수 있어요.`)
  const out = []
  for (const [index, item] of list.entries()) {
    if (item === '') throw bad(`${index + 1}교시 시각이 비어 있어요. 1교시부터 빈 칸 없이 적어 주세요.`)
    const time = cleanTime(item)
    if (!time) throw bad(`${index + 1}교시 시각을 '09:00'처럼 적어 주세요.`)
    if (out.length > 0 && minutesOf(time) <= minutesOf(out.at(-1))) throw bad(`${index + 1}교시 시각이 앞 교시보다 늦어야 해요.`)
    out.push(time)
  }
  return out.length > 0 ? out.join(',') : null
}

/**
 * 반 시간표 글자열을 읽는다. 예: '1:3,5;3:2' → { 1: [3, 5], 3: [2] }.
 * @param {unknown} tt DB의 classes/{반}/tt
 * @returns {{ [weekday: number]: number[] }} 요일(1=월 … 7=일) → 교시들(작은 것부터). 읽을 수 없으면 {}
 */
export function parseTimetable(tt) {
  const out = {}
  if (typeof tt !== 'string') return out
  for (const part of tt.split(';')) {
    const m = /^([1-7]):([0-9,]+)$/.exec(part.trim())
    if (!m) continue
    const periods = m[2]
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= MAX_PERIODS)
    if (periods.length === 0) continue
    out[m[1]] = [...new Set([...(out[m[1]] ?? []), ...periods])].sort((a, b) => a - b)
  }
  return out
}

/**
 * 반 시간표를 DB에 넣을 글자열로 만든다. 요일·교시는 작은 것부터 늘어놓는다.
 * @param {{ [weekday: string]: number[] } | null | undefined} tt 요일(1=월 … 7=일) → 교시들(1~10)
 * @returns {string | null} 수업이 하나도 없으면 null
 * @throws {Error & { code: 'bad-input' }} 요일·교시가 범위를 벗어나거나 80자를 넘을 때
 */
export function formatTimetable(tt) {
  const parts = []
  const days = Object.keys(tt ?? {}).sort((a, b) => Number(a) - Number(b))
  for (const day of days) {
    if (!/^[1-7]$/.test(day)) throw bad('시간표의 요일이 올바르지 않아요.')
    const list = tt[day] ?? []
    if (!Array.isArray(list)) throw bad('시간표의 교시가 올바르지 않아요.')
    for (const n of list) if (!Number.isInteger(n) || n < 1 || n > MAX_PERIODS) throw bad(`시간표의 교시는 1~${MAX_PERIODS}교시예요.`)
    const periods = [...new Set(list)].sort((a, b) => a - b)
    if (periods.length > 0) parts.push(`${day}:${periods.join(',')}`)
  }
  const text = parts.join(';')
  if (text.length > MAX_TT_CHARS) throw bad('시간표에 수업이 너무 많아요. 한 반의 수업을 줄여 주세요.')
  return text === '' ? null : text
}

/**
 * 한국 시각으로 나눈 날짜·시각.
 * @param {number} ms
 * @returns {{ year: number, month: number, day: number, weekday: number, hour: number, minute: number, second: number }} month 1~12, weekday 1=월 … 7=일
 */
export function kstParts(ms) {
  const d = new Date(ms + KST)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: ((d.getUTCDay() + 6) % 7) + 1,
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  }
}

/**
 * 한국 시각의 날짜와 시각으로 ms를 만든다 (날짜 칸·시각 칸의 값을 배정 시각으로).
 * @param {string} date 'YYYY-MM-DD'
 * @param {string} time 'HH:MM' ('9:00'도 받는다)
 * @returns {number | null} 읽을 수 없으면 null
 */
export function kstMs(date, time) {
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(String(date ?? ''))
  const clean = cleanTime(time)
  if (!m || !clean) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + minutesOf(clean) * MINUTE - KST
  return kstDate(ms) === `${m[1]}-${m[2]}-${m[3]}` ? ms : null // 2월 30일 같은 날은 받지 않는다
}

/**
 * 한국 시각의 날짜 'YYYY-MM-DD' (날짜 칸에 넣는 값).
 * @param {number} ms
 * @returns {string}
 */
export function kstDate(ms) {
  const p = kstParts(ms)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/**
 * 한국 시각의 시각 'HH:MM'.
 * @param {number} ms
 * @returns {string}
 */
export function kstTime(ms) {
  const p = kstParts(ms)
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

const asBells = (bells) => (Array.isArray(bells) ? bells.map(cleanTime).filter(Boolean) : parseBells(bells))
const asTimetable = (tt) => (typeof tt === 'string' ? parseTimetable(tt) : (tt ?? {}))

/**
 * 그 반의 다음 수업 시각: 시간표(요일·교시)와 교시 시작 시각으로, after보다 늦게 시작하는 첫 수업 (한국 시각).
 * 18.6의 "max(지금, 그 반의 가장 늦은 배정 시각 + 1분) 뒤"는 after = 지금, taken = 그 반의 배정 시각들로 부르면 된다.
 * @param {{ tt: string | { [weekday: string]: number[] } | null, bells: string | string[] | null, after: number, taken?: number[] }} input
 *   tt: 반 시간표(글자열 또는 parseTimetable의 모양), bells: 교시 시각(글자열 또는 배열), after: 이 시각보다 늦게(ms),
 *   taken: 이미 배정된 시각들. 주면 그 가운데 가장 늦은 것보다도 늦게 찾는다
 * @returns {number | null} 시작 시각(ms). 시간표나 교시 시각이 없으면 null (날짜·시각을 직접 넣는다)
 */
export function nextSlot({ tt, bells, after, taken = [] }) {
  const times = asBells(bells)
  const table = asTimetable(tt)
  let from = Number(after)
  if (!Number.isFinite(from)) return null
  for (const t of taken) if (Number.isFinite(t) && t > from) from = t
  let best = null
  const firstDay = Math.floor((from + KST) / DAY)
  for (let day = firstDay; day <= firstDay + SEARCH_DAYS && best === null; day++) {
    const weekday = ((day + 3) % 7) + 1 // 1970-01-01(0번째 날)은 목요일
    for (const period of table[weekday] ?? []) {
      const time = times[period - 1]
      if (!time) continue // 그 교시의 시각을 모른다
      const start = day * DAY + minutesOf(time) * MINUTE - KST
      if (start > from && (best === null || start < best)) best = start
    }
  }
  return best
}

/**
 * 그 시각에 시작하는 교시 (한국 시각, 분까지 같아야 한다).
 * @param {{ bells: string | string[] | null, at: number }} input
 * @returns {number | null} 교시(1부터). 어느 교시의 시작 시각도 아니면 null
 */
export function periodOf({ bells, at }) {
  if (!Number.isFinite(at)) return null
  const index = asBells(bells).indexOf(kstTime(at))
  return index < 0 ? null : index + 1
}

/**
 * 배정 시각을 사람이 읽는 글자로: '12월 3일(수) 3교시'. 교시 시작 시각이 아니면 '12월 3일(수) 10:30'.
 * @param {number} ms
 * @param {string | string[] | null} [bells] 교시 시각
 * @returns {string} ms가 숫자가 아니면 ''
 */
export function formatWhen(ms, bells) {
  if (!Number.isFinite(ms)) return ''
  const p = kstParts(ms)
  const period = periodOf({ bells, at: ms })
  return `${p.month}월 ${p.day}일(${WEEKDAYS[p.weekday]}) ${period ? `${period}교시` : kstTime(ms)}`
}

/**
 * 시작까지 남은 시간: 1시간 안이면 '12:03'(분:초), 하루 안이면 '1시간 5분', 그보다 멀면 '2일 3시간'.
 * @param {number} ms 시작 시각
 * @param {number} now 지금
 * @returns {string | null} 시작 시각이 지났거나 숫자가 아니면 null (화면은 "수업 시간이 되었어요"를 보여 준다)
 */
export function countdown(ms, now) {
  const left = ms - now
  if (!Number.isFinite(left) || left <= 0) return null
  if (left < HOUR) {
    const seconds = Math.ceil(left / 1000)
    return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
  }
  if (left < DAY) return `${Math.floor(left / HOUR)}시간 ${Math.floor((left % HOUR) / MINUTE)}분`
  return `${Math.floor(left / DAY)}일 ${Math.floor((left % DAY) / HOUR)}시간`
}

/**
 * 한국 시각으로 그날 0시.
 * @param {number} ms
 * @returns {number} ms
 */
export function kstDayStart(ms) {
  return Math.floor((ms + KST) / DAY) * DAY - KST
}
