import { Link, useNavigate } from 'react-router'
import { deleteClass } from '../../lib/classes.js'
import { db } from '../../lib/firebase.js'
import { lessonsOfClass } from '../../lib/lessons.js'
import { formatWhen } from '../../lib/schedule.js'
import { restoreClass } from '../../lib/years.js'
import Confirm from './Confirm.jsx'
import { useBusy, useClassInfos, useConfirm, useLessons, useMine, useRosters, useSettings } from './hooks.js'
import { restoreQuestion, sortClasses, sortRoster, whenText } from './text.js'
import styles from './teacher.module.css'

const NONE = []

/**
 * 보관한 반의 반 화면 (docs/board-design.md 24.3): 보기만 한다. 차시·지난 수업은 [보기](그 수업의 보드), 명단은 이름만, [되돌리기]와 [반 지우기].
 * @param {{ user: { uid: string }, info: { id: string, name: string, p: string, arc: number }, onRestored: () => void }} props
 */
export default function OldClass({ user, info, onRestored }) {
  const navigate = useNavigate()
  const { mine } = useMine(user.uid)
  const ids = mine?.classes ?? NONE
  const current = sortClasses(ids, useClassInfos(ids))
  const roster = useRosters([info.id])[info.id]
  const { settings } = useSettings(user.uid)
  const { lessons: plans, failed } = useLessons(user.uid)
  const work = useBusy()
  const confirm = useConfirm()
  const locked = work.busy !== null
  const students = sortRoster(roster, info.p)
  const rows = lessonsOfClass(plans, info.id).filter(({ entry }) => entry.room) // 하지 않은 차시는 볼 것이 없다
  const planRooms = new Set(rows.map(({ entry }) => entry.room))
  const rooms = (mine?.rooms ?? NONE).filter((r) => r.class === info.id && !planRooms.has(r.room))
  const view = (room) => (
    <Link to={`/t/class/${info.id}/board/${room}`} className={`${styles.plain} ${styles.mini}`} data-old-view={room}>
      보기
    </Link>
  )

  const restore = () =>
    work.run('restore', async () => {
      if (!(await confirm.ask(restoreQuestion(info, current)))) return
      await restoreClass(db, user.uid, info.id)
      onRestored()
    })
  const remove = () =>
    work.run('delete-class', async () => {
      const ok = await confirm.ask({
        message: `${info.arc}학년도 ${info.name}을 지울까요?`,
        detail: '이 반의 명단, 수업, 필기가 모두 지워져요. 되돌릴 수 없어요. 지우려면 아래에 반 이름을 그대로 적어 주세요.',
        okLabel: '반 지우기',
        danger: true,
        mustType: info.name,
      })
      if (!ok) return
      await deleteClass(db, user.uid, info.id)
      navigate('/t/old', { replace: true })
    })

  return (
    <>
      <section className={styles.section} data-class-page={info.id} data-archived={info.arc}>
        <Link to="/t/old" className={styles.linkBtn} data-back="">
          ← 지난 학년도
        </Link>
        <div className={styles.topRow}>
          <h1 className={styles.heading}>
            {info.name} ({info.arc}학년도)
          </h1>
          <span className={styles.muted}>{roster ? `학생 ${students.length}명` : '…'}</span>
          <Link to={`/t/class/${info.id}/board`} className={`${styles.plain} ${styles.mini}`} data-open-classboard="">
            클래스보드
          </Link>
        </div>
        <div className={`${styles.yearLate} ${styles.yearBand}`}>
          <p>보관한 반이에요. 학생은 들어올 수 없고 선생님만 볼 수 있어요.</p>
          <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={locked} data-restore="" onClick={restore}>
            {work.busy === 'restore' ? '되돌리는 중…' : '되돌리기'}
          </button>
        </div>
        {work.message && (
          <p className={styles.error} role="alert" data-teacher-error="">
            {work.message}
          </p>
        )}
      </section>

      <section className={styles.panel} data-plans="">
        <h2 className={styles.subheading}>수업</h2>
        {failed ? (
          <p className={styles.error} role="alert">
            수업 목록을 불러오지 못했어요. 새로고침해 주세요.
          </p>
        ) : !plans || !mine ? (
          <p className={styles.muted} role="status">
            불러오는 중…
          </p>
        ) : rows.length + rooms.length === 0 ? (
          <p className={styles.muted}>이 반에서 한 수업이 없어요.</p>
        ) : (
          <ul className={styles.list}>
            {rows.map(({ lesson, entry }) => (
              <li key={lesson.id} className={styles.planRow} data-plan-row={lesson.id}>
                <span className={styles.planNo}>{lesson.no}차시</span>
                <span className={styles.planMain}>
                  <span className={styles.planTitle}>{lesson.title}</span>
                  <span className={styles.muted}>{formatWhen(entry.at, settings?.bells)}</span>
                </span>
                {view(entry.room)}
              </li>
            ))}
            {rooms.map((r) => (
              <li key={r.room} className={styles.listRow} data-lesson-row={r.room}>
                <span>{whenText(r.created)} 빈 수업</span>
                {view(r.room)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={styles.panel} data-roster="">
        <h2 className={styles.subheading}>명단</h2>
        {!roster ? (
          <p className={styles.muted} role="status">
            명단을 불러오는 중…
          </p>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>번호</th>
                <th>학번</th>
                <th>이름</th>
              </tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.sid} data-student={s.sid}>
                  <td className={styles.cellNo}>{s.no}</td>
                  <td className={styles.cellSid}>{s.studentNo}</td>
                  <td className={styles.cellName}>{s.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className={styles.section}>
        <div className={styles.row}>
          <button type="button" className={styles.danger} disabled={locked} data-delete-class="" onClick={remove}>
            {work.busy === 'delete-class' ? '지우는 중…' : '반 지우기'}
          </button>
        </div>
      </section>
      {confirm.props && <Confirm {...confirm.props} />}
    </>
  )
}
