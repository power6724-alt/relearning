import { useState } from 'react'
import { Link } from 'react-router'
import { lessonStatus } from '../../lib/lessons.js'
import { formatWhen } from '../../lib/schedule.js'
import TeacherGate from './TeacherGate.jsx'
import { useClassInfos, useDoors, useLessons, useMine, useNow, useSettings } from './hooks.js'
import { STATUS_TEXT, sortClasses } from './text.js'
import styles from './teacher.module.css'

// 수업 목록 /t/lessons (docs/board-design.md 18.5): 차시 번호순(같으면 만든 순), 줄마다 번호·수업명·배정된 반과 날짜·상태, [고치기].
// 위에 [새 수업 설계], 과목으로 거르기.

const NONE = []
const ALL = '*'
const NO_SUBJECT = '-'

function List({ user }) {
  const { mine } = useMine(user.uid)
  const ids = mine?.classes ?? NONE
  const classes = sortClasses(ids, useClassInfos(ids))
  const doors = useDoors(ids)
  const { settings } = useSettings(user.uid)
  const { lessons, failed } = useLessons(user.uid)
  const now = useNow()
  const [filter, setFilter] = useState(ALL)
  const subjects = settings?.subjects ?? NONE
  const shown = (lessons ?? NONE).filter((lesson) => filter === ALL || (filter === NO_SUBJECT ? !lesson.s : lesson.s === filter))
  const subjectName = (id) => subjects.find((s) => s.id === id)?.name ?? ''

  return (
    <section className={styles.section} data-lessons-page="">
      <Link to="/t" className={styles.linkBtn} data-back="">
        ← 내 반
      </Link>
      <div className={styles.topRow}>
        <h1 className={styles.heading}>수업 목록</h1>
        <Link to="/t/lesson/new" className={styles.primary} data-new-lesson="">
          새 수업 설계
        </Link>
      </div>
      {subjects.length > 0 && (
        <label className={styles.field}>
          <span>과목</span>
          <select className={styles.select} value={filter} data-subject-filter="" onChange={(e) => setFilter(e.target.value)}>
            <option value={ALL}>모든 과목</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value={NO_SUBJECT}>과목 없음</option>
          </select>
        </label>
      )}
      {failed && (
        <p className={styles.error} role="alert">
          수업 목록을 불러오지 못했어요. 새로고침해 주세요.
        </p>
      )}
      {!lessons && !failed ? (
        <p className={styles.muted} role="status">
          불러오는 중…
        </p>
      ) : lessons && lessons.length === 0 ? (
        <div className={styles.panel} data-no-lessons="">
          <p>아직 수업 설계가 없어요. [새 수업 설계]로 첫 차시를 만들어 보세요.</p>
        </div>
      ) : (
        <ul className={`${styles.list} ${styles.panel}`}>
          {shown.length === 0 && <li className={styles.muted}>이 과목의 수업 설계가 없어요.</li>}
          {shown.map((lesson) => {
            const assigned = classes.filter((c) => lesson.classes[c.id])
            return (
              <li key={lesson.id} className={styles.planRow} data-lesson-item={lesson.id}>
                <span className={styles.planNo}>{lesson.no}차시</span>
                <span className={styles.planMain}>
                  <span className={styles.planTitle} data-lesson-title="">
                    {lesson.title}
                  </span>
                  {lesson.s && <span className={`${styles.muted} ${styles.small}`}>{subjectName(lesson.s)}</span>}
                  {assigned.length === 0 ? (
                    <span className={`${styles.muted} ${styles.small}`}>배정한 반이 없어요</span>
                  ) : (
                    <span className={styles.assignedList}>
                      {assigned.map((c) => {
                        const entry = lesson.classes[c.id]
                        const status = lessonStatus(entry, doors[c.id]?.room ?? null, now)
                        return (
                          <span key={c.id} className={styles.small} data-assigned={c.id} data-plan-status={status}>
                            {c.name} {formatWhen(entry.at, settings?.bells)} · <span className={styles[`status_${status}`]}>{STATUS_TEXT[status]}</span>
                          </span>
                        )
                      })}
                    </span>
                  )}
                </span>
                <Link to={`/t/lesson/${lesson.id}`} className={`${styles.plain} ${styles.mini}`} data-edit-lesson="">
                  고치기
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** 수업 목록 (/t/lessons) */
export default function LessonsPage() {
  return <TeacherGate>{(user) => <List user={user} />}</TeacherGate>
}
