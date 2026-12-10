import { kstDate, kstParts, kstTime } from '../../lib/schedule.js'
import { sortRoster } from '../teacher/text.js'

// 클래스보드에서 쓰는 순수한 글자 만들기: "누구의 필기" 목록(명단 → 사람들), 카드의 배지·날짜, 수업 보드의 날짜·시간.
// 날짜는 기기의 시간대가 아니라 늘 한국 시각으로 쓴다(외국 시간대로 맞춘 기기에서도 같은 날짜가 보이게).

const WEEK = ['월', '화', '수', '목', '금', '토', '일'] // kstParts의 weekday: 1=월 … 7=일

/**
 * 학생 한 명의 이름표 "8번 가나다". 번호를 뗄 수 없는 반(앞자리 없음)은 학번을 그대로 쓴다.
 * @param {{ name: string, studentNo: string, no: string }} row sortRoster의 한 줄
 * @returns {string}
 */
export function studentLabel(row) {
  return row.no ? `${row.no}번 ${row.name}` : `${row.studentNo} ${row.name}`
}

/**
 * "누구의 필기" 목록: 맨 위에 선생님, 다음 명단 번호순.
 * @param {{ [sid: string]: string } | null | undefined} roster 학생 키 → 이름
 * @param {string} p 반의 학번 앞자리 (예: '108')
 * @returns {Array<{ key: string, label: string }>} key: 't' 또는 학생 키(필기 층의 주인)
 */
export function peopleOf(roster, p) {
  return [{ key: 't', label: '선생님' }, ...sortRoster(roster, String(p ?? '')).map((row) => ({ key: row.sid, label: studentLabel(row) }))]
}

/**
 * 카드의 배지: 차시 번호가 있으면 "31차시", 빈 수업은 "수업".
 * @param {number | null | undefined} no
 * @returns {string}
 */
export function badgeText(no) {
  return Number.isInteger(no) && no > 0 ? `${no}차시` : '수업'
}

/**
 * 카드의 날짜 "2026-11-30" (한국 시각).
 * @param {number} ms
 * @returns {string}
 */
export function cardDate(ms) {
  return kstDate(ms)
}

/**
 * 수업 보드 위의 날짜·시간 "11월 30일(월) 11:48 ~ 12:38" (한국 시각). 끝낸 시각이 없으면 시작만, 날이 다르면 끝도 날짜와 함께.
 * @param {number} at 연 시각(ms)
 * @param {number | null | undefined} end 끝낸 시각(ms)
 * @returns {string}
 */
export function timeRange(at, end) {
  const day = (ms) => {
    const p = kstParts(ms)
    return `${p.month}월 ${p.day}일(${WEEK[p.weekday - 1]})`
  }
  const start = `${day(at)} ${kstTime(at)}`
  if (!Number.isFinite(end) || end <= 0) return start
  return `${start} ~ ${kstDate(end) === kstDate(at) ? '' : `${day(end)} `}${kstTime(end)}`
}
