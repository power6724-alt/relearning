import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { parsePasted } from '../../lib/classForm.js'
import { addStudent, applyRoster, deleteClass, readClass, removeStudent, resetPin, unlock, unlockAll } from '../../lib/classes.js'
import { MAX_TRIES, sidOf } from '../../lib/codes.js'
import { db } from '../../lib/firebase.js'
import { lessonStatus, lessonsOfClass } from '../../lib/lessons.js'
import { deleteRoom } from '../../lib/rooms.js'
import { formatWhen } from '../../lib/schedule.js'
import Confirm from './Confirm.jsx'
import LessonControls from './LessonControls.jsx'
import OldClass from './OldClass.jsx'
import TeacherGate from './TeacherGate.jsx'
import { useBusy, useClassInfos, useConfirm, useDoors, useHolders, useLessonActions, useLessons, useMine, useNow, useRosters, useSettings, useTries } from './hooks.js'
import { STATUS_TEXT, sortClasses, sortRoster, whenText } from './text.js'
import styles from './teacher.module.css'

// 반 화면 /t/class/{반} (docs/board-design.md 17.7, 18.5): 맨 위에 차시 목록(시작 시각순, 상태, [수업 입장]/[들어가기]/[이어서 열기]),
// 명단(핀 0000으로·잠금 풀기·빼기·학생 더하기·여러 명 붙여 넣기), 지난 수업(차시 없는 빈 수업만), 반 지우기. 보관한 반이면 보기 전용 화면(OldClass.jsx, 24장).

const NONE = []

/** 차시 목록: 이 반에 배정된 수업 설계들 (시작 시각순) */
function PlanList({ classId, plans, failed, bells, door, actions, busy }) {
  const now = useNow()
  const locked = busy !== null
  if (failed) {
    return (
      <p className={styles.error} role="alert">
        차시 목록을 불러오지 못했어요. 새로고침해 주세요.
      </p>
    )
  }
  if (!plans) {
    return (
      <p className={styles.muted} role="status">
        불러오는 중…
      </p>
    )
  }
  const rows = lessonsOfClass(plans, classId)
  if (rows.length === 0) {
    return (
      <p className={styles.muted} data-no-plan="">
        이 반에 배정된 수업이 없어요. [수업 설계]에서 차시를 만들고 이 반을 고르면 여기에 보여요.
      </p>
    )
  }
  return (
    <ul className={styles.list}>
      {rows.map(({ lesson, entry }) => {
        const status = lessonStatus(entry, door?.room ?? null, now)
        const key = `enter:${lesson.id}:${classId}`
        return (
          <li key={lesson.id} className={styles.planRow} data-plan-row={lesson.id} data-plan-status={status}>
            <span className={styles.planNo}>{lesson.no}차시</span>
            <span className={styles.planMain}>
              <Link to={`/t/lesson/${lesson.id}`} className={styles.planTitle} data-plan-title="">
                {lesson.title}
              </Link>
              <span className={styles.muted}>
                {formatWhen(entry.at, bells)} · <span className={styles[`status_${status}`]} data-plan-state="">{STATUS_TEXT[status]}</span>
              </span>
            </span>
            <span className={styles.row}>
              {status === 'live' ? (
                <Link to={`/t/${entry.room}`} className={`${styles.primary} ${styles.mini}`} data-plan-go="">
                  들어가기
                </Link>
              ) : entry.room ? (
                <>
                  <Link to={`/t/${entry.room}`} className={`${styles.plain} ${styles.mini}`} data-plan-go="">
                    들어가기
                  </Link>
                  <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={locked || door === undefined} data-plan-resume="" onClick={() => actions.enter(lesson.id, classId)}>
                    {busy === key ? '여는 중…' : '이어서 열기'}
                  </button>
                </>
              ) : (
                <button type="button" className={`${styles.primary} ${styles.mini}`} disabled={locked || door === undefined} data-plan-enter="" onClick={() => actions.enter(lesson.id, classId)}>
                  {busy === key ? '들어가는 중…' : '수업 입장'}
                </button>
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

/** [학생 더하기]: 번호(1~99)와 이름(40자까지). 이미 명단에 있는 번호는 받지 않는다 */
function AddStudent({ info, roster, work }) {
  const [number, setNumber] = useState('')
  const [name, setName] = useState('')
  const whole = info.p === '' // 앞자리가 없는 반은 학번을 통째로 받는다
  const onSubmit = (e) => {
    e.preventDefault()
    work.run('add', async () => {
      const sid = sidOf(info.p, number.trim())
      const clean = name.replace(/\s+/g, ' ').trim()
      if (!sid) throw new Error(whole ? '학번은 숫자 3~8자리로 적어 주세요.' : '번호는 1부터 99까지의 숫자로 적어 주세요.')
      if (roster[sid] !== undefined) throw new Error('이미 명단에 있는 번호예요. 다른 번호로 적어 주세요.')
      if (clean.length < 1 || clean.length > 40) throw new Error('이름은 1~40자로 적어 주세요.')
      await addStudent(db, info.id, sid, clean)
      setNumber('')
      setName('')
    })
  }
  return (
    <form className={styles.fields} data-add-student="" onSubmit={onSubmit}>
      <label className={styles.field}>
        <span>{whole ? '학번' : '번호 (1~99)'}</span>
        <input className={`${styles.input} ${styles.inputNo}`} inputMode="numeric" maxLength={whole ? 8 : 2} value={number} data-add-number="" onChange={(e) => setNumber(e.target.value)} />
      </label>
      <label className={`${styles.field} ${styles.grow}`}>
        <span>이름</span>
        <input className={`${styles.input} ${styles.inputName}`} maxLength={40} value={name} data-add-name="" onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="submit" className={styles.primary} disabled={work.busy !== null} data-add-submit="">
        {work.busy === 'add' ? '더하는 중…' : '학생 더하기'}
      </button>
    </form>
  )
}

/**
 * [여러 명 붙여 넣기]: 한 줄에 한 명. 이름만(번호는 차례로), "번호 이름", 엑셀에서 번호·이름 두 칸을 복사한 것.
 * 학번 반(앞자리 없음)은 "학번 이름". 받지 못하는 줄이 하나라도 있으면 넣지 않고 까닭을 보여 준다
 */
function PasteStudents({ info, roster, work, onDone }) {
  const [text, setText] = useState('')
  const whole = info.p === ''
  const { add, problems } = parsePasted(text, info.p, roster)
  const onSubmit = (e) => {
    e.preventDefault()
    work.run('paste', async () => {
      // 누르는 사이 명단이 바뀌었을 수 있다: 지금 명단으로 다시 계산한다
      const now = parsePasted(text, info.p, roster)
      if (now.problems.length > 0) throw new Error('고칠 줄이 있어요. 아래 안내를 보고 고쳐 주세요.')
      if (now.add.length === 0) throw new Error(whole ? '학번과 이름을 한 줄에 한 명씩 붙여 넣어 주세요.' : '이름을 한 줄에 한 명씩 붙여 넣어 주세요.')
      await applyRoster(db, info.id, { add: now.add.map(({ sid, name }) => ({ sid, name })) })
      setText('')
      onDone(now.add.length)
    })
  }
  return (
    <form className={styles.pasteBox} data-paste-students="" onSubmit={onSubmit}>
      <label className={styles.field}>
        <span>{whole ? '한 줄에 한 명씩 "학번 이름" (예: 10805 홍길동)' : '한 줄에 한 명씩 이름만, 또는 "번호 이름"'}</span>
        <textarea
          className={styles.textarea}
          rows={8}
          value={text}
          disabled={work.busy !== null}
          placeholder={whole ? '10805 홍길동\n20311 김철수' : '홍길동\n김철수\n…'}
          data-paste-text=""
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <p className={`${styles.muted} ${styles.small}`}>
        {whole
          ? '엑셀에서 학번 칸과 이름 칸을 함께 복사해 붙여 넣어도 돼요.'
          : '엑셀에서 이름 칸만 복사하면 1번부터 차례로 번호가 붙어요(이미 학생이 있으면 그다음 번호부터). 번호 칸과 이름 칸을 함께 복사하면 적힌 번호대로 넣어요.'}
      </p>
      {problems.length > 0 && (
        <ul className={styles.problems} data-paste-problems={problems.length}>
          {problems.slice(0, 8).map((p) => (
            <li key={p}>{p}</li>
          ))}
          {problems.length > 8 && <li>…그 밖에 {problems.length - 8}줄</li>}
        </ul>
      )}
      <div className={styles.row}>
        <button type="submit" className={styles.primary} disabled={work.busy !== null || add.length === 0 || problems.length > 0} data-paste-submit="">
          {work.busy === 'paste' ? '넣는 중…' : add.length > 0 ? `${add.length}명 넣기` : '넣기'}
        </button>
        {add.length > 0 && problems.length === 0 && (
          <span className={styles.muted} data-paste-preview="">
            {add.length <= 10 ? add.map((s) => s.no).join(', ') : `${add[0].no} ~ ${add[add.length - 1].no}`}
            {whole ? '' : '번'}
          </span>
        )}
      </div>
    </form>
  )
}

function ClassBody({ user, info }) {
  const navigate = useNavigate()
  const classId = info.id
  const { mine } = useMine(user.uid)
  const ids = mine?.classes ?? NONE
  const classes = sortClasses(ids, useClassInfos(ids))
  const doors = useDoors(ids) // 내 다른 반에 열린 수업이 있는지도 알아야 한다(수업 열기 전에 묻는다)
  const only = [classId]
  const roster = useRosters(only)[classId]
  const tries = useTries(only)[classId] ?? {}
  const holders = useHolders(only)[classId] ?? {}
  const { settings } = useSettings(user.uid)
  const { lessons: plans, failed: plansFailed } = useLessons(user.uid)
  const work = useBusy()
  const confirm = useConfirm()
  const lessons = useLessonActions({ uid: user.uid, classes: classes.some((c) => c.id === classId) ? classes : [...classes, info], doors, work, ask: confirm.ask, navigate })
  const [adding, setAdding] = useState(false)
  const [pasting, setPasting] = useState(null) // 여러 명 붙여 넣기 상자: null이면 명단이 비었을 때만 연다
  const [pasted, setPasted] = useState('')
  const locked = work.busy !== null
  const pasteOpen = pasting ?? (roster !== undefined && roster !== null && Object.keys(roster).length === 0)
  const door = ids.includes(classId) ? doors[classId] : undefined
  const students = sortRoster(roster, info.p)
  // 차시 수업의 방은 차시 목록에 나오므로, 지난 수업에는 차시 없는 방(빈 수업)만 남긴다
  const planRooms = new Set((plans ?? NONE).map((lesson) => lesson.classes[classId]?.room).filter(Boolean))
  const rooms = (mine?.rooms ?? NONE).filter((r) => r.class === classId && !planRooms.has(r.room))

  // 물어본 뒤에 실행한다. 무슨 일이 일어나는지 쉬운 말로 한 번 묻는다
  const act = (key, question, fn) =>
    work.run(key, async () => {
      if (await confirm.ask(question)) await fn()
    })
  const who = (s) => `${s.name}(${s.studentNo})`

  return (
    <>
      <section className={styles.section} data-class-page={classId}>
        <Link to="/t" className={styles.linkBtn} data-back="">
          ← 내 반
        </Link>
        <div className={styles.topRow}>
          <h1 className={styles.heading}>{info.name}</h1>
          <span className={styles.muted} data-class-count={roster ? students.length : ''}>
            {roster ? `학생 ${students.length}명` : '…'}
          </span>
          <Link to={`/t/class/${classId}/board`} className={`${styles.plain} ${styles.mini}`} data-open-classboard="">
            클래스보드
          </Link>
        </div>
        <LessonControls classId={classId} door={door} lessons={lessons} busy={work.busy} />
        {work.message && (
          <p className={styles.error} role="alert" data-teacher-error="">
            {work.message}
          </p>
        )}
      </section>

      <section className={styles.panel} data-plans="">
        <div className={styles.topRow}>
          <h2 className={styles.subheading}>차시 목록</h2>
          <Link to="/t/lesson/new" className={`${styles.plain} ${styles.mini}`}>
            새 수업 설계
          </Link>
        </div>
        <PlanList classId={classId} plans={plans} failed={plansFailed} bells={settings?.bells} door={door} actions={lessons} busy={work.busy} />
      </section>

      <section className={styles.panel} data-roster="">
        <div className={styles.topRow}>
          <h2 className={styles.subheading}>명단</h2>
          <div className={styles.row}>
            <button type="button" className={`${styles.plain} ${styles.mini}`} data-toggle-add="" onClick={() => setAdding((on) => !on)}>
              {adding ? '더하기 닫기' : '학생 더하기'}
            </button>
            <button type="button" className={`${styles.plain} ${styles.mini}`} data-toggle-paste="" onClick={() => setPasting(!pasteOpen)}>
              {pasteOpen ? '붙여 넣기 닫기' : '여러 명 붙여 넣기'}
            </button>
            <button
              type="button"
              className={`${styles.plain} ${styles.mini}`}
              disabled={locked}
              data-unlock-all=""
              onClick={() =>
                // 기기마다 쓴 시도 수(20번 한도)는 선생님도 볼 수 없으므로, 잠긴 학생이 보이지 않아도 누를 수 있게 둔다
                act('unlock-all', { message: '이 반의 잠금을 모두 풀까요?', detail: '학생마다 틀린 횟수와, 기기마다 틀린 횟수가 모두 0으로 돌아가요. 핀번호는 그대로예요.', okLabel: '모두 풀기' }, () => unlockAll(db, classId))
              }
            >
              모든 잠금 풀기
            </button>
          </div>
        </div>
        {adding && roster && <AddStudent info={info} roster={roster} work={work} />}
        {pasteOpen && roster && (
          <PasteStudents
            info={info}
            roster={roster}
            work={work}
            onDone={(n) => {
              setPasted(`${n}명을 넣었어요. 처음 핀번호는 0000이에요.`)
              setPasting(false)
            }}
          />
        )}
        {pasted && (
          <p className={styles.done} role="status" data-paste-done="">
            {pasted}
          </p>
        )}
        {!roster ? (
          <p className={styles.muted} role="status">
            명단을 불러오는 중…
          </p>
        ) : students.length === 0 ? (
          <p className={styles.muted}>명단이 비어 있어요. 위 칸에 이름을 붙여 넣거나, 내 반 화면에서 명단 엑셀 파일을 올려 주세요.</p>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>번호</th>
                <th>학번</th>
                <th>이름</th>
                <th>상태</th>
                <th aria-label="할 일" />
              </tr>
            </thead>
            <tbody>
              {students.map((s) => {
                const wrong = Number(tries[s.sid]) || 0
                const isLocked = wrong >= MAX_TRIES
                const isIn = holders[s.sid] !== undefined
                return (
                  <tr key={s.sid} data-student={s.sid} data-student-state={isLocked ? 'locked' : isIn ? 'in' : ''}>
                    <td className={styles.cellNo}>{s.no}</td>
                    <td className={styles.cellSid}>{s.studentNo}</td>
                    <td className={styles.cellName} data-student-name="">
                      {s.name}
                    </td>
                    <td className={styles.cellState}>
                      {isLocked ? <span className={styles.locked}>잠김</span> : isIn ? <span className={styles.in}>들어와 있음</span> : ''}
                    </td>
                    <td className={styles.cellActions}>
                      <div className={styles.row}>
                        <button
                          type="button"
                          className={`${styles.plain} ${styles.mini}`}
                          disabled={locked}
                          data-reset-pin=""
                          onClick={() =>
                            act(
                              `pin:${s.sid}`,
                              { message: `${who(s)}의 핀번호를 0000으로 되돌릴까요?`, detail: '지금 들어와 있으면 그 기기는 나가져요. 다음에 0000으로 들어와 새 핀번호를 정해요.', okLabel: '0000으로' },
                              () => resetPin(db, classId, s.sid),
                            )
                          }
                        >
                          핀 0000으로
                        </button>
                        <button
                          type="button"
                          className={`${styles.plain} ${styles.mini}`}
                          disabled={locked || wrong === 0}
                          data-unlock=""
                          onClick={() => act(`unlock:${s.sid}`, { message: `${who(s)}의 잠금을 풀까요?`, detail: '틀린 횟수가 0으로 돌아가요. 핀번호는 그대로예요.', okLabel: '잠금 풀기' }, () => unlock(db, classId, s.sid))}
                        >
                          잠금 풀기
                        </button>
                        <button
                          type="button"
                          className={`${styles.plain} ${styles.mini}`}
                          disabled={locked}
                          data-remove-student=""
                          onClick={() =>
                            act(
                              `remove:${s.sid}`,
                              { message: `${who(s)} 학생을 명단에서 뺄까요?`, detail: '이 번호로는 들어올 수 없게 되고, 지금 들어와 있으면 그 기기는 나가져요. 지난 수업의 필기는 남아요.', okLabel: '빼기', danger: true },
                              () => removeStudent(db, classId, s.sid),
                            )
                          }
                        >
                          빼기
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className={styles.panel} data-past-lessons="">
        <h2 className={styles.subheading}>지난 수업 (빈 수업)</h2>
        {!mine || (!plans && !plansFailed) ? (
          <p className={styles.muted} role="status">
            불러오는 중…
          </p>
        ) : rooms.length === 0 ? (
          <p className={styles.muted}>아직 빈 수업이 없어요. [빈 수업 열기]를 누르면 여기에 쌓여요. 차시 수업은 위의 차시 목록에 있어요.</p>
        ) : (
          <ul className={styles.list}>
            {rooms.map((r) => {
              const isOpen = door?.room === r.room
              return (
                <li key={r.room} className={styles.listRow} data-lesson-row={r.room} data-lesson-open={isOpen ? '1' : ''}>
                  <span>
                    {whenText(r.created)}
                    {isOpen && <strong className={styles.stateOpen}> · 지금 열려 있어요</strong>}
                  </span>
                  <div className={styles.row}>
                    <Link to={`/t/${r.room}`} className={`${styles.plain} ${styles.mini}`} data-enter-lesson="">
                      들어가기
                    </Link>
                    {!isOpen && (
                      <>
                        <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={locked} data-resume-lesson="" onClick={() => lessons.open(classId, r.room)}>
                          {work.busy === `open:${r.room}` ? '여는 중…' : '이어서 열기'}
                        </button>
                        <button
                          type="button"
                          className={`${styles.plain} ${styles.mini}`}
                          disabled={locked}
                          data-delete-lesson=""
                          onClick={() =>
                            act(`delete:${r.room}`, { message: `${whenText(r.created)} 수업을 지울까요?`, detail: '이 수업의 판서와 학생 필기가 모두 지워져요. 되돌릴 수 없어요.', okLabel: '지우기', danger: true }, () =>
                              deleteRoom(db, user.uid, r.room),
                            )
                          }
                        >
                          {work.busy === `delete:${r.room}` ? '지우는 중…' : '지우기'}
                        </button>
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <p className={`${styles.muted} ${styles.small}`}>[들어가기]는 학생에게 열지 않고 선생님만 봅니다. 학생을 다시 받으려면 [이어서 열기]를 누르세요.</p>
      </section>

      <section className={styles.section}>
        <div className={styles.row}>
          <button
            type="button"
            className={styles.danger}
            disabled={locked}
            data-delete-class=""
            onClick={() =>
              act(
                'delete-class',
                {
                  message: `${info.name}을 지울까요?`,
                  detail: '이 반의 명단, 수업, 필기가 모두 지워져요. 되돌릴 수 없어요. 지우려면 아래에 반 이름을 그대로 적어 주세요.',
                  okLabel: '반 지우기',
                  danger: true,
                  mustType: info.name,
                },
                async () => {
                  await deleteClass(db, user.uid, classId)
                  navigate('/t', { replace: true })
                },
              )
            }
          >
            {work.busy === 'delete-class' ? '지우는 중…' : '반 지우기'}
          </button>
        </div>
      </section>
      {confirm.props && <Confirm {...confirm.props} />}
    </>
  )
}

/** 반을 읽어, 내 반이면 화면을 그린다 */
function ClassView({ user, classId }) {
  const [turn, setTurn] = useState(0) // 되돌린 뒤 반을 다시 읽는다
  const [found, setFound] = useState(undefined) // undefined: 읽는 중 / null: 없음(또는 남의 반) / { message }: 읽지 못함 / 반
  useEffect(() => {
    let cancelled = false
    readClass(db, classId).then(
      (info) => !cancelled && setFound(info && info.owner === user.uid ? info : null),
      (error) => !cancelled && setFound({ message: error.message }),
    )
    return () => {
      cancelled = true
    }
  }, [classId, user.uid, turn])
  if (found === undefined) {
    return (
      <p className={styles.muted} role="status">
        반을 불러오는 중…
      </p>
    )
  }
  if (!found || found.message) {
    return (
      <section className={styles.panel} data-no-such-class="">
        <h1 className={styles.heading}>{found ? '반을 불러오지 못했어요' : '반을 찾을 수 없어요'}</h1>
        <p>{found ? found.message : '지워진 반이거나, 다른 선생님 계정의 반이에요.'}</p>
        <div className={styles.row}>
          <Link to="/t" className={styles.primary}>
            내 반으로
          </Link>
        </div>
      </section>
    )
  }
  // 보관한 반(24장)은 보기만 한다
  if (found.arc !== null) return <OldClass user={user} info={found} onRestored={() => setTurn((n) => n + 1)} />
  return <ClassBody user={user} info={found} />
}

/** 반 화면 (/t/class/:classId) */
export default function ClassPage() {
  const { classId = '' } = useParams()
  return <TeacherGate>{(user) => <ClassView key={classId} user={user} classId={classId} />}</TeacherGate>
}
