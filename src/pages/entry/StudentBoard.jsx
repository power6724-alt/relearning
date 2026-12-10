import { useCallback, useEffect, useRef, useState } from 'react'
import { readClass, watchRoster } from '../../lib/classes.js'
import { studentNoOf } from '../../lib/codes.js'
import { db } from '../../lib/firebase.js'
import { watchPast } from '../../lib/past.js'
import LiveShell from '../live/LiveShell.jsx'
import ClassBoard from '../review/ClassBoard.jsx'
import LessonBoard from '../review/LessonBoard.jsx'
import { peopleOf } from '../review/people.js'
import reviewStyles from '../review/board.module.css'
import styles from './entry.module.css'

// 수업이 없을 때 들어온 학생의 "우리 반 클래스보드" (docs/board-design.md 20.4 "학생").
// 주소는 /c/{반} 그대로이고 화면만 바뀐다: 반의 클래스보드(카드) ↔ 수업 하나의 보드(열, 필기 열람).
// 수업 보드를 열 때 같은 주소의 기록을 하나 쌓아, 태블릿·브라우저의 뒤로 가기가 클래스보드로 돌아오게 한다.

const STATE_KEY = 'classBoardRoom' // history.state에 넣는 "지금 연 수업 보드의 방"

/** React Router가 쓰는 값만 (다른 화면의 칸 표시가 따라오지 않게) */
const routerState = (state) => (state ? { idx: state.idx, key: state.key, usr: state.usr } : {})

/** 지금 기록 칸이 가리키는 수업 보드의 방 (없으면 null) */
const roomInHistory = () => {
  const room = window.history.state?.[STATE_KEY]
  return typeof room === 'string' ? room : null
}

/**
 * 학생의 클래스보드.
 * @param {{ classId: string, className: string, sid: string, uid: string, onLeave: () => Promise<boolean>, onRefused?: () => void }} props
 *   onLeave: [나가기](표·자리 지우기). 나갔으면 true, 못 나갔으면(끊김) false, onRefused: 목록 읽기가 거절됐을 때(선생님이 수업을 열어 표가 지워졌거나 다른 기기에서 들어왔다)
 * @returns {import('react').ReactElement}
 */
export default function StudentBoard({ classId, className, sid, uid, onLeave, onRefused }) {
  const [room, setRoom] = useState(roomInHistory)
  const [leaving, setLeaving] = useState(false)
  const [leaveProblem, setLeaveProblem] = useState('')
  const [who, setWho] = useState('')

  // 자리를 잃은 것을 알아채는 귀: 수업 보드를 보는 중에도 듣는다(같은 곳을 듣는 ClassBoard와 연결은 하나로 합쳐진다)
  useEffect(() => watchPast(db, classId, () => {}, () => onRefused?.()), [classId, onRefused])

  // 위 줄의 "8번 가나다"
  useEffect(() => {
    let roster = null
    let prefix = null
    const show = () => {
      if (roster === null || prefix === null) return
      setWho(peopleOf(roster, prefix).find((person) => person.key === sid)?.label ?? '')
    }
    readClass(db, classId).then(
      (info) => {
        prefix = info?.p ?? ''
        show()
      },
      () => {},
    )
    const stop = watchRoster(
      db,
      classId,
      (value) => {
        roster = value
        show()
      },
      () => {},
    )
    return stop
  }, [classId, sid])

  // 뒤로 가기: 쌓아 둔 기록에서 내려오면 클래스보드로.
  // ←를 두 번 눌러도 기록은 한 칸만 물린다(popstate가 올 때까지 막는다). 카드를 두 번 눌러도 한 칸만 쌓는다.
  const backing = useRef(false)
  const roomRef = useRef(room)
  useEffect(() => {
    roomRef.current = room
  })
  useEffect(() => {
    const onPopState = () => {
      backing.current = false
      setRoom(roomInHistory())
    }
    window.addEventListener('popstate', onPopState)
    // StrictMode의 다시 붙이기: 떼면서 지운 칸 표시를 되살린다
    if (roomRef.current && !roomInHistory()) window.history.replaceState({ ...routerState(window.history.state), [STATE_KEY]: roomRef.current }, '')
    return () => {
      window.removeEventListener('popstate', onPopState)
      // 이 화면이 사라지면(수업이 열려 입장 화면으로 등) 칸 표시를 지운다: 다른 화면에 따라가지 않게
      if (roomInHistory()) window.history.replaceState(routerState(window.history.state), '')
    }
  }, [])
  const openLesson = useCallback((next) => {
    if (backing.current || roomInHistory()) return // 이미 수업 보드를 열었다(두 번 누름)
    window.history.pushState({ ...routerState(window.history.state), [STATE_KEY]: next }, '')
    setRoom(next)
  }, [])
  const closeLesson = useCallback(() => {
    if (backing.current) return
    setRoom(null)
    if (roomInHistory()) {
      backing.current = true
      window.history.back() // 쌓아 둔 칸을 물린다 (popstate가 막기를 푼다)
    }
  }, [])

  const leave = async () => {
    if (leaving) return
    setLeaving(true)
    setLeaveProblem('')
    const left = await Promise.resolve(onLeave()).catch(() => false)
    // 나갔으면 이 화면은 곧 사라진다. 못 나갔으면 버튼을 되살리고 알린다
    if (left !== true) {
      setLeaving(false)
      setLeaveProblem('나가지 못했어요. 인터넷 연결을 확인해 주세요.')
    }
  }

  return (
    <LiveShell>
      <section className={reviewStyles.boardPage} data-entry-screen="board">
        <div className={reviewStyles.studentTop}>
          <p className={styles.className}>{className}</p>
          <span className={reviewStyles.who} data-board-who="">
            {who || `학번 ${studentNoOf(sid)}`}
          </span>
          <button type="button" className={reviewStyles.leaveBtn} disabled={leaving} data-board-leave="" onClick={leave}>
            {leaving ? '나가는 중…' : '나가기'}
          </button>
        </div>
        {leaveProblem && (
          <p className={styles.error} role="alert" data-board-leave-problem="">
            {leaveProblem}
          </p>
        )}
        {room ? (
          <LessonBoard key={room} classId={classId} room={room} role="student" uid={uid} self={sid} onBack={closeLesson} />
        ) : (
          <ClassBoard classId={classId} className={className} role="student" onOpenLesson={openLesson} />
        )}
      </section>
    </LiveShell>
  )
}
