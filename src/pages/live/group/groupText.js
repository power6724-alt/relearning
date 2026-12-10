// 모둠 수업 화면들이 같이 쓰는 작은 글자 도구 (이름, 상태 말, 오류 말).
import { guestWho, isSid } from '../../../lib/codes.js'
import { numberLabel } from './useActivity.js'

export const RULES_MESSAGE = '모둠 수업을 쓰려면 보안 규칙을 새로 게시해야 해요.'
const STATE_TEXT = { ready: '준비 중', run: '진행 중', done: '종료됨' }

/**
 * 모둠 수업 상태를 화면에 보일 말로.
 * @param {'ready' | 'run' | 'done'} state
 * @returns {string} 준비 중 / 진행 중 / 종료됨
 */
export const stateText = (state) => STATE_TEXT[state] ?? ''

/**
 * 오류를 선생님 화면에 보일 말로 (lib의 오류는 우리말이다. 거절은 보안 규칙 안내).
 * @param {Error | null} error
 * @returns {string}
 */
export function errorText(error) {
  if (!error) return ''
  if (error.code === 'denied' || /permission/i.test(String(error.message))) return RULES_MESSAGE
  return /[가-힣]/.test(error.message ?? '') ? error.message : '잠시 뒤 다시 시도해 주세요.'
}

/**
 * 사람 키 → 보일 이름과 접속 상태 (선생님 화면: 명단과 접속 현황에서 읽는다).
 * @param {object} data useLessonData의 값 (students, guests)
 * @param {{ [who: string]: string }} [nick] 모둠 수업에 적힌 게스트 이름
 * @returns {(who: string) => { name: string, online: boolean }}
 */
export function makeLookup(data, nick = {}) {
  const map = new Map()
  for (const s of data?.students ?? []) map.set(s.sid, { name: s.name, online: s.state !== 'off' })
  for (const g of data?.guests ?? []) map.set(guestWho(g.uid), { name: g.name, online: g.state !== 'off' })
  return (who) => map.get(who) ?? { name: personName(who, {}, nick), online: false }
}

/**
 * 모둠원 한 사람의 보일 이름: 게스트는 nick, 학생은 명단(명단을 못 읽는 게스트 화면에서는 "8번").
 * @param {string} person 학생 키 또는 게스트 키
 * @param {{ [sid: string]: string }} roster
 * @param {{ [who: string]: string }} nick
 * @returns {string}
 */
export function personName(person, roster, nick) {
  if (isSid(person)) return roster?.[person] ?? numberLabel(person)
  return nick?.[person] ?? '게스트'
}
