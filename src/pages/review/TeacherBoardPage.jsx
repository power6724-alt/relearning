import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { readClass } from '../../lib/classes.js'
import { db } from '../../lib/firebase.js'
import TeacherGate from '../teacher/TeacherGate.jsx'
import ClassBoard from './ClassBoard.jsx'
import LessonBoard from './LessonBoard.jsx'
import styles from './board.module.css'

// 선생님의 클래스보드 주소 둘 (docs/board-design.md 20.4):
//   /t/class/{반}/board        → 반의 클래스보드 (열린 수업 카드 → /t/{방}, 그 밖 → 수업 보드)
//   /t/class/{반}/board/{방}   → 수업 하나의 보드 (뒤로 → 클래스보드)
// 내 반이 아니거나 없는 반이면 "반을 찾을 수 없어요".

function Boards({ user, classId, room }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [info, setInfo] = useState(undefined) // undefined: 읽는 중 / null: 없음(또는 남의 반) / { message }: 읽지 못함 / 반
  useEffect(() => {
    let cancelled = false
    readClass(db, classId).then(
      (value) => !cancelled && setInfo(value && value.owner === user.uid ? value : null),
      (error) => !cancelled && setInfo({ message: error.message }),
    )
    return () => {
      cancelled = true
    }
  }, [classId, user.uid])

  if (info === undefined) {
    return (
      <p className={styles.muted} role="status">
        반을 불러오는 중…
      </p>
    )
  }
  if (!info || info.message) {
    return (
      <section className={styles.notFound} data-no-such-class="">
        <h1 className={styles.boardTitle}>{info ? '반을 불러오지 못했어요' : '반을 찾을 수 없어요'}</h1>
        <p>{info ? info.message : '지워진 반이거나, 다른 선생님 계정의 반이에요.'}</p>
        <Link to="/t" className={styles.plainBtn}>
          내 반으로
        </Link>
      </section>
    )
  }
  const boardPath = `/t/class/${classId}/board`
  if (room) {
    // 이 탭에서 클래스보드의 카드를 눌러 왔으면 기록을 물리고(뒤로 가기와 같다), 주소로 바로 왔으면 클래스보드로 바꿔 간다: 뒤로 가기가 돌고 돌지 않게
    const cameFromBoard = location.key !== 'default' && location.state?.fromBoard === true
    const back = () => (cameFromBoard ? navigate(-1) : navigate(boardPath, { replace: true }))
    return <LessonBoard key={room} classId={classId} room={room} role="teacher" uid={user.uid} onBack={back} />
  }
  return (
    <>
      <Link to={`/t/class/${classId}`} className={styles.leaveBtn} data-back="">
        ← {info.name}
      </Link>
      <ClassBoard
        classId={classId}
        className={info.name}
        role="teacher"
        uid={user.uid}
        onOpenLesson={(next) => navigate(`${boardPath}/${next}`, { state: { fromBoard: true } })}
        onOpenLive={(next) => navigate(`/t/${next}`)}
      />
    </>
  )
}

/** 선생님의 클래스보드 화면 (/t/class/:classId/board, /t/class/:classId/board/:room) */
export default function TeacherBoardPage() {
  const { classId = '', room = '' } = useParams()
  return <TeacherGate>{(user) => <Boards key={classId} user={user} classId={classId} room={room} />}</TeacherGate>
}
