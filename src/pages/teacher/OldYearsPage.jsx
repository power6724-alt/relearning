import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { db } from '../../lib/firebase.js'
import { deleteYear, groupByYear, overdueYears, restoreClass } from '../../lib/years.js'
import Confirm from './Confirm.jsx'
import TeacherGate from './TeacherGate.jsx'
import { useBusy, useClassInfos, useConfirm, useMine, useNow } from './hooks.js'
import { restoreQuestion, sortClasses } from './text.js'
import styles from './teacher.module.css'

// 지난 학년도 /t/old (docs/board-design.md 24.3): 보관한 반을 학년도별로. 클래스보드·명단·차시 보기, 되돌리기, 학년도 지우기.

const NONE = []
const EMPTY = {}

function OldYears({ user }) {
  const { mine, failed } = useMine(user.uid)
  const old = mine?.old ?? EMPTY
  const infos = useClassInfos(Object.keys(old).sort())
  const ids = mine?.classes ?? NONE
  const current = sortClasses(ids, useClassInfos(ids))
  const now = useNow()
  const work = useBusy()
  const confirm = useConfirm()
  const [progress, setProgress] = useState(null) // 지우는 중: { year, done, total, rooms, allRooms }
  const locked = work.busy !== null
  const years = groupByYear(old)
  const late = overdueYears(old, now)

  // 지우는 동안 창을 닫거나 새로고침하면 브라우저가 묻는다 (끊겨도 다시 누르면 이어서 지운다)
  const deleting = progress !== null
  useEffect(() => {
    if (!deleting) return undefined
    const onBeforeUnload = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [deleting])

  const restore = (info) =>
    work.run(`restore:${info.id}`, async () => {
      if (await confirm.ask(restoreQuestion(info, current))) await restoreClass(db, user.uid, info.id)
    })
  const remove = (group) =>
    work.run(`year:${group.year}`, async () => {
      const rooms = (mine?.rooms ?? NONE).filter((r) => group.ids.includes(r.class)).length
      const ok = await confirm.ask({
        message: `${group.year}학년도 자료를 모두 지울까요?`,
        detail: `반 ${group.ids.length}개와 수업 ${rooms}개의 학생 이름, 학번, 필기가 모두 지워져요. 되돌릴 수 없어요. 수업 설계와 교재는 남아요. 지우려면 아래에 ${group.year}을(를) 적어 주세요.`,
        okLabel: '모두 지우기',
        danger: true,
        mustType: String(group.year),
      })
      if (!ok) return
      setProgress({ year: group.year, done: 0, total: group.ids.length, rooms: 0, allRooms: 0 })
      try {
        await deleteYear(db, user.uid, group.year, (p) => setProgress({ year: group.year, ...p }))
      } finally {
        setProgress(null)
      }
    })

  return (
    <>
      <section className={styles.section} data-old-years="">
        <Link to="/t" className={styles.linkBtn} data-back="">
          ← 내 반
        </Link>
        <h1 className={styles.heading}>지난 학년도</h1>
        <p className={styles.muted}>보관한 반이에요. 학생은 들어올 수 없고 선생님만 볼 수 있어요. 학생이 지난 필기를 찾으면 그 반의 [클래스보드]에서 수업을 열고 학생을 골라 PDF로 받아 주세요.</p>
        {failed && (
          <p className={styles.error} role="alert">
            목록을 불러오지 못했어요. 새로고침해 주세요.
          </p>
        )}
        {work.message && (
          <p className={styles.error} role="alert" data-teacher-error="">
            {work.message}
          </p>
        )}
        {!mine && !failed && (
          <p className={styles.muted} role="status">
            불러오는 중…
          </p>
        )}
        {mine && years.length === 0 && (
          <p className={styles.muted} data-no-old="">
            보관한 반이 없어요. 새 학년도가 되면 설정의 [새 학년도 시작]으로 지난 반을 보관하세요.
          </p>
        )}
      </section>
      {years.map((group) => (
        <section key={group.year} className={styles.panel} data-old-year={group.year}>
          <div className={styles.topRow}>
            <h2 className={styles.subheading}>{group.year}학년도</h2>
            <button type="button" className={`${styles.danger} ${styles.mini}`} disabled={locked} data-delete-year="" onClick={() => remove(group)}>
              {progress?.year === group.year ? '지우는 중…' : '이 학년도 지우기'}
            </button>
          </div>
          {late.includes(group.year) && (
            <p className={styles.yearLate} data-year-late="">
              보관한 지 1년이 넘었어요. 더 필요 없으면 지워 주세요.
            </p>
          )}
          {progress?.year === group.year && (
            <p role="status" data-delete-progress="">
              지우는 중… 반 {Math.min(progress.done + 1, progress.total)} / {progress.total} · 이 반의 수업 {progress.rooms} / {progress.allRooms}. 끝날 때까지 이 화면을 닫지 마세요.
            </p>
          )}
          <ul className={styles.list}>
            {sortClasses(group.ids, infos).map((info) => (
              <li key={info.id} className={styles.listRow} data-old-class={info.id}>
                <strong>{info.name}</strong>
                <div className={styles.row}>
                  <Link to={`/t/class/${info.id}/board`} className={`${styles.plain} ${styles.mini}`} data-old-board="">
                    클래스보드
                  </Link>
                  <Link to={`/t/class/${info.id}`} className={`${styles.plain} ${styles.mini}`} data-old-open="">
                    명단·차시
                  </Link>
                  <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={locked} data-restore="" onClick={() => restore(info)}>
                    {work.busy === `restore:${info.id}` ? '되돌리는 중…' : '되돌리기'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {confirm.props && <Confirm {...confirm.props} />}
    </>
  )
}

/** 지난 학년도 (/t/old) */
export default function OldYearsPage() {
  return <TeacherGate>{(user) => <OldYears user={user} />}</TeacherGate>
}
