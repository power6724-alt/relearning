// 선생님 화면에서 쓰는 작은 계산들: 시각 글자, 수업 상태, 반 순서, 명단 순서.
import { compareClasses } from '../../lib/classes.js'
import { dayStart, studentNoOf } from '../../lib/codes.js'

const two = (n) => String(n).padStart(2, '0')
const DAYS = ['일', '월', '화', '수', '목', '금', '토']

/**
 * 시:분 (24시간).
 * @param {number} ms
 * @returns {string} 예: '09:10'
 */
export function clockText(ms) {
  const at = new Date(ms)
  return `${two(at.getHours())}:${two(at.getMinutes())}`
}

/**
 * 지난 수업 목록에 쓰는 날짜와 시각. 올해가 아니면 연도를 붙인다.
 * @param {number} ms
 * @param {number} [nowMs]
 * @returns {string} 예: '12월 2일 (수) 09:10'
 */
export function whenText(ms, nowMs = Date.now()) {
  if (!ms) return '날짜를 알 수 없는 수업'
  const at = new Date(ms)
  const year = at.getFullYear() === new Date(nowMs).getFullYear() ? '' : `${at.getFullYear()}년 `
  return `${year}${at.getMonth() + 1}월 ${at.getDate()}일 (${DAYS[at.getDay()]}) ${clockText(ms)}`
}

/**
 * 반의 수업 상태를 화면의 말로 바꾼다 (docs/board-design.md 17.7 "내 반").
 * @param {{ room: string, at: number } | null | undefined} door now/{반}의 값. undefined: 아직 모름
 * @param {number} [nowMs]
 * @returns {{ kind: 'loading' | 'closed' | 'open' | 'stale', text: string }}
 *   stale: 오늘 새벽 4시 전에 연 수업이 그대로 열려 있다(끝내는 것을 잊었다)
 */
export function lessonState(door, nowMs = Date.now()) {
  if (door === undefined) return { kind: 'loading', text: '확인하는 중…' }
  if (!door) return { kind: 'closed', text: '열린 수업이 없어요' }
  if (door.at && door.at < dayStart(nowMs)) {
    const at = new Date(door.at)
    return { kind: 'stale', text: `${at.getMonth() + 1}월 ${at.getDate()}일에 연 수업이 아직 열려 있어요` }
  }
  return { kind: 'open', text: door.at ? `수업 중 · ${clockText(door.at)}에 엶` : '수업 중' }
}

/** 차시 배정의 상태(lessons.js lessonStatus) → 화면의 말 (18.4 "상태") */
export const STATUS_TEXT = Object.freeze({ live: '진행', done: '종료', late: '예정 · 지남', planned: '예정' })

/**
 * 차시 한 줄의 이름: '6차시 한국사2. 대한민국 임시 정부'.
 * @param {{ no: number, title: string }} lesson
 * @returns {string}
 */
export function lessonName(lesson) {
  return `${lesson.no}차시 ${lesson.title}`
}

/**
 * 반을 학년 → 반 번호 → 이름순으로 늘어놓는다.
 * @param {string[]} ids
 * @param {{ [id: string]: { id: string, name: string, p: string, o: number } | null }} infos
 * @returns {Array<{ id: string, name: string, p: string, o: number }>} 아직 읽지 못했거나 없는 반은 빠진다
 */
export function sortClasses(ids, infos) {
  return ids
    .map((id) => infos[id])
    .filter(Boolean)
    .sort(compareClasses)
}

/**
 * 명단을 학번 순으로 늘어놓는다.
 * @param {{ [sid: string]: string } | null | undefined} roster
 * @param {string} p 반의 학번 앞자리
 * @returns {Array<{ sid: string, name: string, studentNo: string, no: string }>} no: 번호(앞자리를 뗀 것. 뗄 수 없으면 '')
 */
export function sortRoster(roster, p) {
  return Object.entries(roster ?? {})
    .map(([sid, name]) => {
      const studentNo = studentNoOf(sid)
      const rest = p && studentNo.startsWith(p) ? studentNo.slice(p.length) : ''
      return { sid, name: String(name), studentNo, no: /^[0-9]{1,2}$/.test(rest) ? String(Number(rest)) : '' }
    })
    .sort((a, b) => a.sid.length - b.sid.length || (a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0))
}

/**
 * 반을 되돌리기 전에 묻는다. 지금 쓰는 반에 같은 이름이나 같은 학번 앞자리의 반이 있으면 함께 알려 준다
 * (학생 화면에 같은 이름이 둘 보이고, 명단 올리기가 학번 앞자리로 반을 찾으므로 엉뚱한 반의 명단을 고칠 수 있다).
 * @param {{ name: string, p: string }} info
 * @param {Array<{ name: string, p: string }>} current 지금 쓰는 반
 */
export const restoreQuestion = (info, current) => ({
  message: `${info.name}을 되돌릴까요?`,
  detail: `다시 내 반과 학생 입장 화면에 나오고, 이 반 학생들이 쓰던 핀번호로 들어올 수 있게 돼요.${current.some((c) => c.name === info.name || (info.p !== '' && c.p === info.p)) ? ` 지금 쓰는 반에도 ${info.name}이 있어서 학생 화면에 같은 이름이 두 개 보여요. 명단을 올릴 때도 두 반이 헷갈릴 수 있으니, 잠깐 볼 일이면 되돌리지 말고 [지난 학년도]에서 보세요.` : ''}`,
  okLabel: '되돌리기',
})
