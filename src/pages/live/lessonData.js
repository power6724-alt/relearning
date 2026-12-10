// 선생님 수업 화면의 위 막대(접속 인원)와 접속 현황 패널이 같이 쓰는 자료 (docs/board-design.md 17.6).
// 읽는 것: 명단, 자리(누가 들어왔나), 접속 기록, 틀린 횟수(잠김), 게스트, 게스트 열쇠, 열려 있는 수업.
import { useEffect, useMemo, useState } from 'react'
import { MAX_TRIES, guestWho } from '../../lib/codes.js'
import { db } from '../../lib/firebase.js'
import { STALE_MS, parseView, watchPresence } from '../../lib/presence.js'
import { watchGuestKey, watchGuests, watchValue } from '../../lib/rooms.js'
import { useDoors, useHolders, useRosters, useTries } from '../teacher/hooks.js'
import { sortRoster } from '../teacher/text.js'

const NONE = []
const noop = () => {}
// 소식이 STALE_MS 넘게 끊긴 기록도 "화면 벗어남"이다(학생 탭이 얼었다). now: 서버 시각에 맞춘 지금(모르면 기록만 본다)
const stateOf = (entry, now) => (!entry ? 'off' : entry.away || (now > 0 && entry.at > 0 && now - entry.at > STALE_MS) ? 'away' : 'on')
// 보는 곳(21.3). 기록이 없거나 옛 화면(v 없음)이면 null
const viewOf = (entry) => (entry ? parseView(entry.v) : null)

/**
 * 읽은 자료를 패널의 줄과 위 막대의 숫자로 바꾼다.
 * @param {object} data
 * @param {{ [sid: string]: string } | undefined} data.roster 명단 (이름)
 * @param {{ [sid: string]: string } | undefined} data.holders 자리: 그 학생으로 들어와 있는 브라우저의 번호
 * @param {{ [who: string]: { [uid: string]: { at: number, away: boolean, v?: string } } }} data.presence 접속 기록
 * @param {{ [sid: string]: number } | undefined} data.tries 틀린 횟수 (10이면 잠김)
 * @param {{ [uid: string]: string }} data.guests 게스트 (이름)
 * @param {string} data.p 반의 학번 앞자리
 * @param {number} [data.now] 서버 시각에 맞춘 지금(ms). 주면 소식이 끊긴 기록을 화면 벗어남으로 본다
 * @returns {{
 *   students: Array<{ sid: string, name: string, studentNo: string, no: string, state: 'on' | 'away' | 'off', locked: boolean, view: { material: string, pageIndex: number } | null }>,
 *   guests: Array<{ uid: string, name: string, state: 'on' | 'away' | 'off', view: { material: string, pageIndex: number } | null }>,
 *   online: number, total: number, guestsOnline: number,
 * }} students: 번호순. state: 접속 / 화면 벗어남 / 미접속. view: 그 학생이 보는 자료·쪽(모르면 null). online: 접속 중인 명단 학생 수(화면을 벗어난 학생도 접속 중이다)
 */
export function summarize({ roster, holders, presence, tries, guests, p, now = 0 }) {
  const students = sortRoster(roster, p).map((student) => {
    // 자리를 쥔 브라우저의 접속 기록만 친다. 밀려난 기기나 지워지지 못한 기록은 무시한다
    const holder = holders?.[student.sid]
    const entry = holder ? presence?.[student.sid]?.[holder] : null
    return { ...student, state: stateOf(entry, now), locked: (tries?.[student.sid] ?? 0) >= MAX_TRIES, view: viewOf(entry) }
  })
  const guestRows = Object.entries(guests ?? {})
    .map(([uid, name]) => {
      const entry = presence?.[guestWho(uid)]?.[uid]
      return { uid, name, state: stateOf(entry, now), view: viewOf(entry) }
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'ko') || (a.uid < b.uid ? -1 : 1))
  return {
    students,
    guests: guestRows,
    online: students.filter((student) => student.state !== 'off').length,
    total: students.length,
    guestsOnline: guestRows.filter((guest) => guest.state !== 'off').length,
  }
}

/**
 * 수업 하나의 접속 현황 자료를 듣는다. 방의 주인(선생님)만 읽을 수 있다.
 * @param {string} room 방
 * @param {string | null} classId 그 방의 반 (없으면 반과 관련된 것은 비어 있다)
 * @param {string} p 반의 학번 앞자리
 * @returns {ReturnType<typeof summarize> & { door: { room: string, at: number } | null | undefined, guestKey: string | null | undefined }}
 *   door: 그 반에 열려 있는 수업(undefined: 아직 모름). guestKey: 게스트 열쇠(null: 꺼짐, undefined: 아직 모름)
 */
export function useLessonData(room, classId, p) {
  const ids = useMemo(() => (classId ? [classId] : NONE), [classId])
  const door = useDoors(ids)[classId]
  const roster = useRosters(ids)[classId]
  const tries = useTries(ids)[classId]
  const holders = useHolders(ids)[classId]
  const [presence, setPresence] = useState({})
  const [guests, setGuests] = useState({})
  const [guestKey, setGuestKey] = useState(undefined)
  useEffect(() => watchPresence(db, room, setPresence, noop), [room])
  useEffect(() => watchGuests(db, room, setGuests, noop), [room])
  useEffect(() => watchGuestKey(db, room, setGuestKey, noop), [room])
  // 서버 시각에 맞춘 지금을 2초마다 새로 잰다(학생의 소식이 끊겼는지 보려고)
  const [now, setNow] = useState(0)
  useEffect(() => {
    let offset = 0
    const stop = watchValue(db, '.info/serverTimeOffset', (value) => Number(value) || 0, (value) => (offset = value), noop)
    const tick = () => setNow(Date.now() + offset)
    tick()
    const timer = setInterval(tick, 2000)
    return () => {
      stop()
      clearInterval(timer)
    }
  }, [])
  const summary = useMemo(() => summarize({ roster, holders, presence, tries, guests, p, now }), [roster, holders, presence, tries, guests, p, now])
  return { ...summary, door: classId ? door : null, guestKey }
}
