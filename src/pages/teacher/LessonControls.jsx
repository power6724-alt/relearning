import { Link } from 'react-router'
import { lessonState } from './text.js'
import styles from './teacher.module.css'

const STATE_CLASS = { open: 'stateOpen', stale: 'stateStale' }

/**
 * 한 반의 수업 상태 한 줄과 버튼: 닫혀 있으면 [빈 수업 열기], 열려 있으면 [수업으로 가기] [수업 끝내기].
 * 내 반 카드와 반 화면이 같이 쓴다. lead는 닫혀 있을 때 [빈 수업 열기] 앞에(반 카드의 [수업 입장]), children은 버튼 줄 끝에 붙는다.
 * @param {{
 *   classId: string, door: { room: string, at: number } | null | undefined,
 *   lessons: { open: (classId: string, room?: string) => void, end: (classId: string) => void },
 *   busy: string | null, lead?: import('react').ReactNode, children?: import('react').ReactNode,
 * }} props door: now/{반}의 값(undefined: 아직 모름). busy: 실행 중인 일의 이름(있으면 버튼을 모두 잠근다)
 */
export default function LessonControls({ classId, door, lessons, busy, lead, children }) {
  const state = lessonState(door)
  const locked = busy !== null
  return (
    <>
      <p className={`${styles.state} ${styles[STATE_CLASS[state.kind]] ?? ''}`} data-lesson-state={state.kind}>
        {state.text}
      </p>
      <div className={styles.row}>
        {door ? (
          <>
            <Link to={`/t/${door.room}`} className={styles.primary} data-go-lesson="">
              수업으로 가기
            </Link>
            <button type="button" className={styles.danger} disabled={locked} data-end-lesson="" onClick={() => lessons.end(classId)}>
              {busy === `end:${classId}` ? '끝내는 중…' : '수업 끝내기'}
            </button>
          </>
        ) : (
          <>
            {lead}
            {/* 차시 수업([수업 입장])이 있으면 빈 수업은 보통 버튼으로 낮춘다 */}
            <button type="button" className={lead ? styles.plain : styles.primary} disabled={locked || door === undefined} data-open-lesson="" onClick={() => lessons.open(classId)}>
              {busy === `open:${classId}` ? '여는 중…' : '빈 수업 열기'}
            </button>
          </>
        )}
        {children}
      </div>
    </>
  )
}
