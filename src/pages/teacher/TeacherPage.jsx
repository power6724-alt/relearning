import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import ClassCreate from './ClassCreate.jsx'
import Confirm from './Confirm.jsx'
import JoinQr from './JoinQr.jsx'
import Library from './Library.jsx'
import LessonControls from './LessonControls.jsx'
import RosterImport from './RosterImport.jsx'
import TeacherGate from './TeacherGate.jsx'
import UpdateNotice from './UpdateNotice.jsx'
import { nextLesson } from '../../lib/lessons.js'
import { formatWhen } from '../../lib/schedule.js'
import { overdueYears } from '../../lib/years.js'
import { useBooks, useBusy, useClassInfos, useConfirm, useDoors, useLessonActions, useLessons, useMine, useNow, useRosters, useSettings, useStore } from './hooks.js'
import { lessonName, sortClasses } from './text.js'
import styles from './teacher.module.css'

// 선생님 첫 화면 /t (docs/board-design.md 17.7, 18.5, 19.8): 위에 [수업 설계] [수업 목록] [교재 라이브러리] [설정] [명단 올리기] [반 만들기],
// 내 반 카드(과목, 다음 수업과 [수업 입장], [빈 수업 열기], [명단·차시]), 학생 입장 QR.

const NONE = []
const NO_OLD = {}

/** 반 카드: 이름, 과목, 학생 수, 다음 수업, 수업 상태, [수업 입장] [빈 수업 열기] 또는 [수업으로 가기] [수업 끝내기] [TV로 보기], [명단·차시] [클래스보드] */
function ClassCard({ info, subject, count, door, next, bells, lessons, busy }) {
  const enterKey = next ? `enter:${next.lesson.id}:${info.id}` : ''
  return (
    <article className={`${styles.card} ${door ? styles.cardOpen : ''}`} data-class-card={info.id} data-class-name={info.name}>
      <div className={styles.cardHead}>
        <h3 className={styles.cardName}>{info.name}</h3>
        <span className={styles.muted} data-class-count={count ?? ''}>
          {subject && <span data-class-subject="">{subject} · </span>}
          {count === undefined ? '…' : `학생 ${count}명`}
        </span>
      </div>
      {next !== undefined && (
        <p className={styles.nextLine} data-next-lesson={next ? next.lesson.id : ''}>
          <span className={styles.nextLabel}>다음 수업</span>{' '}
          {next ? (
            <>
              <span data-next-when="">{formatWhen(next.entry.at, bells)}</span> · <span data-next-name="">{lessonName(next.lesson)}</span>
            </>
          ) : (
            <span className={styles.muted}>배정된 수업이 없어요</span>
          )}
        </p>
      )}
      <LessonControls
        classId={info.id}
        door={door}
        lessons={lessons}
        busy={busy}
        lead={
          next && (
            <button type="button" className={styles.primary} disabled={busy !== null || door === undefined} data-enter-next="" onClick={() => lessons.enter(next.lesson.id, info.id)}>
              {busy === enterKey ? '들어가는 중…' : '수업 입장'}
            </button>
          )
        }
      >
        {/* 열린 수업을 이 기기(TV에 연결한 노트북)에서 크게 따라 본다 (21.2) */}
        {door && (
          <Link to={`/t/${door.room}/tv`} className={styles.plain} data-tv-open="">
            TV로 보기
          </Link>
        )}
        <Link to={`/t/class/${info.id}`} className={styles.plain} data-class-link="">
          명단·차시
        </Link>
        <Link to={`/t/class/${info.id}/board`} className={styles.plain} data-open-classboard="">
          클래스보드
        </Link>
      </LessonControls>
    </article>
  )
}

function Home({ user }) {
  const navigate = useNavigate()
  const { mine, failed } = useMine(user.uid)
  const ids = mine?.classes ?? NONE
  const infos = useClassInfos(ids)
  const doors = useDoors(ids)
  const rosters = useRosters(ids)
  const { settings } = useSettings(user.uid)
  const { lessons: plans } = useLessons(user.uid)
  const now = useNow()
  const classes = sortClasses(ids, infos)
  const work = useBusy()
  const confirm = useConfirm()
  const lessons = useLessonActions({ uid: user.uid, classes, doors, work, ask: confirm.ask, navigate })
  const [importing, setImporting] = useState(false)
  const [creating, setCreating] = useState(false) // [반 만들기] 상자
  const [libraryOpen, setLibraryOpen] = useState(false)
  const store = useStore(user.uid)
  const { books } = useBooks(libraryOpen && store?.url ? user.uid : null) // 교재 목록은 창을 열었을 때만 듣는다
  const late = overdueYears(mine?.old ?? NO_OLD, now) // 지울 때가 된 지난 학년도 (24.3)
  const loading = mine === null || classes.length < ids.filter((id) => infos[id] !== null).length

  return (
    <>
      <section className={styles.section} data-teacher-home="">
        <div className={styles.topRow}>
          <h1 className={styles.heading}>내 반</h1>
          <nav className={styles.row} data-home-nav="">
            <Link to="/t/lesson/new" className={styles.plain} data-new-lesson="">
              수업 설계
            </Link>
            <Link to="/t/lessons" className={styles.plain} data-lessons-link="">
              수업 목록
            </Link>
            <button type="button" className={styles.plain} data-open-library="" onClick={() => setLibraryOpen(true)}>
              교재 라이브러리
            </button>
            <Link to="/t/settings" className={styles.plain} data-settings-link="">
              설정
            </Link>
            {Object.keys(mine?.old ?? NO_OLD).length > 0 && (
              <Link to="/t/old" className={styles.plain} data-old-link="">
                지난 학년도
              </Link>
            )}
            {!importing && (
              <button type="button" className={styles.plain} data-open-import="" onClick={() => setImporting(true)}>
                명단 올리기
              </button>
            )}
            {!creating && (
              <button type="button" className={styles.plain} data-open-create="" onClick={() => setCreating(true)}>
                반 만들기
              </button>
            )}
          </nav>
        </div>
        <UpdateNotice />
        {late.length > 0 && (
          <p className={styles.yearLate} data-year-late="">
            {late.join(', ')}학년도 자료를 보관한 지 1년이 넘었어요. 더 필요 없으면 <Link to="/t/old">지난 학년도</Link>에서 지워 주세요.
          </p>
        )}
        {failed && (
          <p className={styles.error} role="alert">
            내 반 목록을 불러오지 못했어요. 새로고침해 주세요.
          </p>
        )}
        {work.message && (
          <p className={styles.error} role="alert" data-teacher-error="">
            {work.message}
          </p>
        )}
        {loading && !failed && (
          <p className={styles.muted} role="status">
            불러오는 중…
          </p>
        )}
        {mine && ids.length === 0 && !importing && !creating && (
          <div className={styles.panel} data-no-class="">
            <p>아직 반이 없어요. 명단 엑셀 파일(.xlsx)을 올리면 반이 한꺼번에 만들어져요. 엑셀이 없으면 [반 만들기]로 반을 하나씩 만들고 이름을 붙여 넣어요.</p>
            <div className={styles.row}>
              <button type="button" className={styles.primary} onClick={() => setImporting(true)}>
                명단 올리기
              </button>
              <button type="button" className={styles.plain} data-no-class-create="" onClick={() => setCreating(true)}>
                반 만들기
              </button>
            </div>
          </div>
        )}
        {classes.length > 0 && (
          <div className={styles.cards}>
            {classes.map((info) => (
              <ClassCard
                key={info.id}
                info={info}
                subject={settings?.subjects.find((s) => s.id === info.subject)?.name ?? ''}
                count={rosters[info.id] && Object.keys(rosters[info.id]).length}
                door={doors[info.id]}
                next={plans ? nextLesson(plans, info.id, now) : undefined}
                bells={settings?.bells}
                lessons={lessons}
                busy={work.busy}
              />
            ))}
          </div>
        )}
      </section>

      {creating && <ClassCreate uid={user.uid} classes={classes} ready={!loading} onClose={() => setCreating(false)} />}
      {importing && <RosterImport uid={user.uid} classes={classes} rosters={rosters} ready={!loading} onClose={() => setImporting(false)} />}
      {mine?.join && <JoinQr code={mine.join} />}
      {libraryOpen && <Library uid={user.uid} store={store} books={books} mode="manage" onClose={() => setLibraryOpen(false)} />}
      {confirm.props && <Confirm {...confirm.props} />}
    </>
  )
}

/** 선생님 첫 화면 (/t) */
export default function TeacherPage() {
  return <TeacherGate>{(user) => <Home user={user} />}</TeacherGate>
}
