import { useEffect, useState } from 'react'
import { watchDoor } from '../../lib/entry.js'
import { db } from '../../lib/firebase.js'
import { backfillPast, watchPast } from '../../lib/past.js'
import { badgeText, cardDate } from './people.js'
import styles from './board.module.css'

// 반의 클래스보드 (docs/board-design.md 20.4, 캡처 05-02): 그 반의 지난 수업 카드(새것부터).
// 선생님과 학생이 같이 쓴다. 선생님은 열 때 한 번 "이 기능 전에 연 방"의 줄을 채우고(backfillPast),
// 지금 열린 수업의 카드는 배지를 분홍으로 강조해 누르면 수업으로 간다.

// 줄 채우기는 이 페이지를 연 동안 반마다 한 번만 한다(내 수업 목록 전체를 읽으므로. StrictMode의 두 번 붙이기도 한 번)
const backfilled = new Set()

/**
 * 반의 클래스보드.
 * @param {{ classId: string, className: string, role: 'teacher' | 'student', uid?: string,
 *   onOpenLesson: (room: string) => void, onOpenLive?: (room: string) => void, onRefused?: (error: Error) => void }} props
 *   uid: 선생님의 번호(줄 채우기에 쓴다), onOpenLive: 열린 수업 카드를 눌렀을 때(선생님), onRefused: 목록 읽기가 거절됐을 때
 * @returns {import('react').ReactElement}
 */
export default function ClassBoard({ classId, className, role, uid, onOpenLesson, onOpenLive, onRefused }) {
  const [list, setList] = useState(null) // null: 받는 중
  const [failed, setFailed] = useState(false)
  const [door, setDoor] = useState(null)
  const teacher = role === 'teacher'

  useEffect(
    () =>
      watchPast(db, classId, setList, (error) => {
        setFailed(true)
        onRefused?.(error)
      }),
    [classId, onRefused],
  )
  // 선생님: 이 기능 전에 연 방의 줄을 조용히 채운다(목록은 저절로 늘어난다)
  useEffect(() => {
    const key = `${uid}/${classId}`
    if (!teacher || !uid || backfilled.has(key)) return
    backfilled.add(key)
    backfillPast(db, uid, classId).catch(() => backfilled.delete(key))
  }, [teacher, uid, classId])
  useEffect(() => (teacher ? watchDoor(db, classId, setDoor, () => setDoor(null)) : undefined), [teacher, classId])

  return (
    <section className={styles.boardPage} data-class-board={classId}>
      <h1 className={styles.boardTitle}>{className} 클래스보드</h1>
      {failed ? (
        <p className={styles.error} role="alert">
          지난 수업을 불러오지 못했어요. 새로고침해 주세요.
        </p>
      ) : list === null ? (
        <p className={styles.muted} role="status">
          불러오는 중…
        </p>
      ) : list.length === 0 ? (
        <p className={styles.empty} data-board-empty="">
          아직 지난 수업이 없어요. 수업을 열고 끝내면 여기에 쌓여요.
        </p>
      ) : (
        <ul className={styles.grid} data-board-list="">
          {list.map((item) => {
            const live = teacher && door?.room === item.room
            return (
              <li key={item.room}>
                <button
                  type="button"
                  className={styles.lessonCard}
                  data-past-room={item.room}
                  data-live={live ? '' : undefined}
                  onClick={() => (live && onOpenLive ? onOpenLive(item.room) : onOpenLesson(item.room))}
                >
                  <span className={`${styles.badge} ${live ? styles.badgeLive : ''}`} data-past-badge="">
                    {live && <span className={styles.dot} aria-hidden="true" />}
                    {badgeText(item.no)}
                    {live && <span className={styles.srOnly}> (지금 수업 중)</span>}
                  </span>
                  <span className={styles.lessonTitle}>{item.title}</span>
                  <span className={styles.lessonDate} data-past-date="">
                    {cardDate(item.at)}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
