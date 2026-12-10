import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { isSid } from '../../../lib/codes.js'
import { db } from '../../../lib/firebase.js'
import { watchValue } from '../../../lib/rooms.js'
import { useLeaveGuard } from '../../board/hooks.js'
import GroupBoard from './GroupBoard.jsx'
import { personName } from './groupText.js'
import { useActivity } from './useActivity.js'
import styles from './group.module.css'

// 학생·게스트의 모둠 화면 (docs/board-design.md 22.5 "진행 중"). live/{방}/group이 있는 동안 수업 판 대신 뜬다.
// 내 모둠이 정해져 있으면 위 막대 아래를 모둠 판(GroupBoard)이 채운다. 모둠이 없으면 안내 카드.
// 공유 중(share)에는 모둠과 상관없이 모두가 공유한 모둠의 판을 보고 선생님을 따라간다("학생 드로잉 허용"일 때만 쓴다).

const EMPTY = {}
// 판이 없는 안내 카드 동안의 나가기 보호: 저장할 필기가 없으니 묻지 않고 한 번에 나간다 (수업 판이 쌓아 둔 가드 칸을 이어 쓴다)
const IDLE_BOARD = Object.freeze({ getState: () => ({ unsaved: false }) })
const NEVER_ASK = () => false
const NO_CONFIRM = () => Promise.resolve(true)

/**
 * 반 명단(이름)을 듣는다. 학생만 읽을 수 있다(게스트는 읽지 않는다).
 * @param {string | null} classId
 * @returns {{ [sid: string]: string }}
 */
function useRosterNames(classId) {
  const [names, setNames] = useState(EMPTY)
  useEffect(() => {
    if (!classId) return undefined
    return watchValue(db, `rosters/${classId}`, (value) => (value && typeof value === 'object' ? value : EMPTY), setNames, () => {})
  }, [classId])
  return classId ? names : EMPTY
}

/**
 * 학생·게스트의 모둠 화면.
 * @param {{
 *   room: string, act: string, who: string, classId?: string | null,
 *   title?: string, label?: import('react').ReactNode,
 *   onLogout?: (() => void) | null, leaving?: boolean, leaveNote?: string, onView?: ((view: string) => void) | null, exitTo?: string,
 * }} props
 *   act: 모둠 활동 중인 자료의 키(live/{방}/group). who: 내 키(학생 'u10805', 게스트 'g' + uid).
 *   classId: 학생이면 그 반(명단에서 모둠원 이름을 읽는다). 게스트는 주지 않는다.
 *   title·label·onLogout·leaving·leaveNote: 수업 판의 위 막대와 같은 것(반 이름, 내 이름, [로그아웃])
 *   onView: 모둠 판에서 보는 자료·쪽("m1-p001")이 바뀔 때 (접속 기록의 v에 싣는다: 선생님 화면의 작은 화면이 읽는다)
 *   exitTo: 뒤로 가기로 나갈 곳 (수업 판의 exitTo와 같다)
 */
export default function GroupStudent({ room, act, who, classId = null, title = '수업', label = null, onLogout = null, leaving = false, leaveNote = '', onView = null, exitTo = '/' }) {
  const { activity, error } = useActivity(room, act)
  const roster = useRosterNames(isSid(who) ? classId : null)
  const mine = activity?.who?.[who] ?? null
  const nick = activity?.nick
  const names = useCallback((person) => ({ name: personName(person, roster, nick) }), [roster, nick])
  const shared = activity && !error && activity.state === 'done' ? activity.share : null
  // 내 모둠 판은 진행 중일 때만 (공유가 끝나는 순간 잠깐 내 판이 열렸다 닫히지 않게)
  const onBoard = Boolean(activity && !error && !shared && mine && activity.state === 'run')
  // 판이 없는 동안에도 뒤로 가기가 한 번에 나가게 한다 (판이 있으면 GroupBoard가 맡는다)
  const navigate = useNavigate()
  const leaveFallback = useCallback(() => navigate(exitTo, { replace: Boolean(window.history.state?.boardGuard) }), [navigate, exitTo])
  useLeaveGuard(shared || onBoard ? null : IDLE_BOARD, NO_CONFIRM, leaveFallback, NEVER_ASK)

  let body = null
  if (activity === undefined && !error) {
    body = (
      <p className={styles.studentNote} role="status">
        모둠 화면을 여는 중…
      </p>
    )
  } else if (error || !activity) {
    body = (
      <div className={styles.card} data-group-error="">
        <h2 className={styles.cardTitle}>모둠 화면을 열지 못했어요</h2>
        <p className={styles.cardNote}>잠시 기다려도 그대로면 선생님께 알려 주세요.</p>
      </div>
    )
  } else if (!mine && !shared && activity.state === 'run') {
    body = (
      <div className={styles.card} data-group-none="">
        <h2 className={styles.cardTitle}>모둠이 정해지지 않았어요. 선생님께 알려 주세요.</h2>
        <p className={styles.cardNote}>선생님이 모둠에 넣으면 저절로 들어가요.</p>
      </div>
    )
  } else if (!shared && !onBoard) {
    // 모둠 활동이 막 끝났거나 공유가 막 끝났다: 곧 수업 판으로 돌아간다
    body = (
      <p className={styles.studentNote} role="status">
        잠시만 기다려 주세요…
      </p>
    )
  }

  return (
    <div className={styles.studentRoot} data-group-student={act}>
      <header className={styles.studentTop}>
        <h1 className={styles.studentTitle}>{title}</h1>
        {activity?.cfg?.topic && <span className={styles.studentTopic}>{activity.cfg.topic}</span>}
        <span className={styles.grow} />
        {label && (
          <span className={styles.studentWho} data-who="">
            {label}
          </span>
        )}
        {onLogout && (
          <button type="button" className={styles.plainBtn} disabled={leaving} data-logout="" onClick={onLogout}>
            {leaving ? '나가는 중…' : '로그아웃'}
          </button>
        )}
      </header>
      {leaveNote && (
        <p className={styles.errorLine} role="alert" data-logout-note="">
          {leaveNote}
        </p>
      )}
      {shared ? (
        <main className={styles.boardBox} data-group-shared={shared}>
          <GroupBoard room={room} act={act} g={shared} role="student" self={who} activity={activity} names={names} onView={onView} exitTo={exitTo} share />
        </main>
      ) : onBoard ? (
        <main className={styles.boardBox} data-group-mine={mine}>
          <GroupBoard room={room} act={act} g={mine} role="student" self={who} activity={activity} names={names} onView={onView} exitTo={exitTo} />
        </main>
      ) : (
        <main className={styles.cardBox}>{body}</main>
      )}
    </div>
  )
}
