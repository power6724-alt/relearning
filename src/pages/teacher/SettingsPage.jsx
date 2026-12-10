import { useState } from 'react'
import { Link } from 'react-router'
import { DEFAULT_UNITS } from '../../config/defaultUnits.js'
import { db } from '../../lib/firebase.js'
import { DEFAULT_LEN, LIMITS, deleteSubject, saveBells, saveSubject, setClassSubject, setTimetable } from '../../lib/lessons.js'
import { LEN_RANGE, MAX_PERIODS, parseTimetable } from '../../lib/schedule.js'
import { countUnits, parseUnits } from '../../lib/units.js'
import Confirm from './Confirm.jsx'
import StoreSetup from './StoreSetup.jsx'
import TeacherGate from './TeacherGate.jsx'
import YearStart from './YearStart.jsx'
import { useBusy, useClassInfos, useConfirm, useDoors, useMine, useNow, useSettings } from './hooks.js'
import { sortClasses } from './text.js'
import styles from './teacher.module.css'

// 설정 /t/settings (docs/board-design.md 18.5 "설정"): 교시 시작 시각·수업 길이, 반별 시간표와 반의 과목, 과목과 단원 목록, 학년도(24장: 새 학년도 시작).
// DB에 쓰는 일은 src/lib/lessons.js가 한다.

const NONE = []
const DAYS = ['월', '화', '수', '목', '금'] // 시간표는 월~금 (토·일 칸은 화면에 없지만 들어 있으면 그대로 둔다)
const fill = (list) => Array.from({ length: MAX_PERIODS }, (_, i) => list[i] ?? '')

/** 교시 시작 시각(1~10교시)과 수업 길이 */
function BellsForm({ uid, settings }) {
  const [bells, setBells] = useState(() => fill(settings.bells))
  const [len, setLen] = useState(() => String(settings.len ?? DEFAULT_LEN))
  const [saved, setSaved] = useState(false)
  const work = useBusy()
  const onSubmit = (e) => {
    e.preventDefault()
    work.run('bells', async () => {
      setSaved(false)
      await saveBells(db, uid, bells, Number(len))
      setSaved(true)
    })
  }
  const change = (index, value) => {
    setSaved(false)
    setBells((old) => old.map((item, i) => (i === index ? value : item)))
  }
  return (
    <form className={styles.panel} data-bells-form="" onSubmit={onSubmit}>
      <h2 className={styles.subheading}>교시 시작 시각과 수업 길이</h2>
      <p className={`${styles.muted} ${styles.small}`}>1교시부터 빈 칸 없이, 앞 교시보다 늦은 시각으로 적어 주세요. 뒤쪽 칸만 비워 둘 수 있어요(그 교시는 없음).</p>
      <div className={styles.bellGrid}>
        {bells.map((value, index) => (
          <label key={index} className={styles.field}>
            <span>{index + 1}교시</span>
            <input type="time" step={60} className={styles.input} value={value} data-bell={index + 1} onChange={(e) => change(index, e.target.value)} />
          </label>
        ))}
      </div>
      <div className={styles.fields}>
        <label className={styles.field}>
          <span>
            수업 길이(분, {LEN_RANGE.min}~{LEN_RANGE.max})
          </span>
          <input
            type="number"
            inputMode="numeric"
            min={LEN_RANGE.min}
            max={LEN_RANGE.max}
            className={`${styles.input} ${styles.inputNo}`}
            value={len}
            data-len=""
            onChange={(e) => {
              setSaved(false)
              setLen(e.target.value)
            }}
          />
        </label>
        <button type="submit" className={styles.primary} disabled={work.busy !== null} data-save-bells="">
          {work.busy ? '저장하는 중…' : '시각 저장'}
        </button>
      </div>
      {work.message && (
        <p className={styles.error} role="alert" data-bells-error="">
          {work.message}
        </p>
      )}
      {saved && !work.message && (
        <p className={styles.done} role="status" data-bells-saved="">
          저장했어요.
        </p>
      )}
    </form>
  )
}

/** 한 반의 과목과 시간표(요일 × 교시 격자). 누르는 대로 바로 저장한다 */
function ClassTimetable({ info, periods, subjects }) {
  const [table, setTable] = useState(() => parseTimetable(info.tt))
  const [subject, setSubject] = useState(info.subject ?? '')
  const work = useBusy()
  const toggle = (day, period) => {
    const list = table[day] ?? []
    const next = { ...table, [day]: list.includes(period) ? list.filter((p) => p !== period) : [...list, period].sort((a, b) => a - b) }
    if (next[day].length === 0) delete next[day]
    const before = table
    setTable(next)
    work.run(`tt:${day}:${period}`, async () => {
      try {
        await setTimetable(db, info.id, next)
      } catch (error) {
        setTable(before) // 저장하지 못했으면 화면도 되돌린다
        throw error
      }
    })
  }
  const pickSubject = (value) => {
    const before = subject
    setSubject(value)
    work.run('subject', async () => {
      try {
        await setClassSubject(db, info.id, value || null)
      } catch (error) {
        setSubject(before)
        throw error
      }
    })
  }
  return (
    <div className={styles.ttClass} data-tt-class={info.id}>
      <div className={styles.topRow}>
        <h3 className={styles.cardName}>{info.name}</h3>
        <label className={styles.inlineField}>
          <span>과목</span>
          <select className={styles.select} value={subject} disabled={work.busy !== null} data-class-subject={info.id} onChange={(e) => pickSubject(e.target.value)}>
            <option value="">과목 없음</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {periods.length > 0 && (
        <div className={styles.ttScroll}>
          <table className={styles.ttGrid}>
            <thead>
              <tr>
                <th aria-label="교시" />
                {DAYS.map((d) => (
                  <th key={d}>{d}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {periods.map(({ n, time }) => (
                <tr key={n}>
                  <th>
                    {n}교시 <span className={styles.ttTime}>{time}</span>
                  </th>
                  {DAYS.map((d, i) => {
                    const day = String(i + 1)
                    const on = (table[day] ?? []).includes(n)
                    return (
                      <td key={d}>
                        <input type="checkbox" checked={on} disabled={work.busy !== null} aria-label={`${d}요일 ${n}교시`} data-tt={`${day}:${n}`} onChange={() => toggle(day, n)} />
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {work.message && (
        <p className={styles.error} role="alert">
          {work.message}
        </p>
      )}
    </div>
  )
}

/** 과목 하나: 이름, 단원 목록 글자 칸, [처음 목록 넣기], 미리보기(대·중·소 개수), [저장], [과목 지우기] */
function SubjectEditor({ uid, subject, ask }) {
  const [name, setName] = useState(subject.name)
  const [units, setUnits] = useState(subject.units)
  const [preset, setPreset] = useState(DEFAULT_UNITS[subject.name] ? subject.name : Object.keys(DEFAULT_UNITS)[0])
  const [saved, setSaved] = useState(false)
  const work = useBusy()
  const count = countUnits(parseUnits(units))
  const dirty = name !== subject.name || units !== subject.units
  const fillPreset = () =>
    work.run('preset', async () => {
      if (units.trim() && !(await ask({ message: `${preset} 처음 목록으로 바꿀까요?`, detail: '지금 단원 목록 칸에 적힌 글은 지워져요. [저장]을 눌러야 저장돼요.', okLabel: '바꾸기' }))) return
      setSaved(false)
      setUnits(DEFAULT_UNITS[preset])
    })
  const save = () =>
    work.run('save', async () => {
      setSaved(false)
      await saveSubject(db, uid, { id: subject.id, name, units })
      setSaved(true)
    })
  const remove = () =>
    work.run('delete', async () => {
      if (!(await ask({ message: `${subject.name} 과목을 지울까요?`, detail: '단원 목록도 함께 지워지고, 이 과목을 고른 반은 "과목 없음"이 돼요. 이미 만든 수업 설계는 그대로 남아요.', okLabel: '과목 지우기', danger: true }))) return
      await deleteSubject(db, uid, subject.id)
    })
  return (
    <div className={styles.subjectBox} data-subject={subject.id} data-subject-name={subject.name}>
      <div className={styles.fields}>
        <label className={`${styles.field} ${styles.grow}`}>
          <span>과목 이름</span>
          <input
            className={styles.input}
            maxLength={LIMITS.subjectName}
            value={name}
            data-subject-name-input=""
            onChange={(e) => {
              setSaved(false)
              setName(e.target.value)
            }}
          />
        </label>
      </div>
      <label className={styles.field}>
        <span>단원 목록</span>
        {/* 긴 줄을 접지 않는다(wrap off): 접으면 들여쓰기(단계)가 흐트러져 보인다 */}
        <textarea
          className={styles.textarea}
          rows={10}
          maxLength={LIMITS.units}
          value={units}
          spellCheck={false}
          wrap="off"
          data-units=""
          onChange={(e) => {
            setSaved(false)
            setUnits(e.target.value)
          }}
        />
      </label>
      <p className={`${styles.muted} ${styles.small}`}>한 줄에 단원 하나. 앞에 빈칸 2개(또는 탭)를 넣을 때마다 한 단계 아래예요: 대단원 → 중단원 → 소단원. 앞의 번호(Ⅰ. 1. (1))는 수업명을 만들 때 떼어 내요.</p>
      <p className={styles.small} data-units-count={`${count.big},${count.mid},${count.small}`}>
        미리보기: 대단원 {count.big}개 · 중단원 {count.mid}개 · 소단원 {count.small}개
      </p>
      <div className={styles.row}>
        <select className={styles.select} value={preset} aria-label="처음 목록" data-preset="" onChange={(e) => setPreset(e.target.value)}>
          {Object.keys(DEFAULT_UNITS).map((key) => (
            <option key={key} value={key}>
              {key}
            </option>
          ))}
        </select>
        <button type="button" className={styles.plain} disabled={work.busy !== null} data-fill-preset="" onClick={fillPreset}>
          처음 목록 넣기
        </button>
      </div>
      <div className={styles.row}>
        <button type="button" className={styles.primary} disabled={work.busy !== null || !dirty} data-save-subject="" onClick={save}>
          {work.busy === 'save' ? '저장하는 중…' : dirty ? '저장' : '저장됨'}
        </button>
        <button type="button" className={styles.danger} disabled={work.busy !== null} data-delete-subject="" onClick={remove}>
          {work.busy === 'delete' ? '지우는 중…' : '과목 지우기'}
        </button>
      </div>
      {work.message && (
        <p className={styles.error} role="alert" data-subject-error="">
          {work.message}
        </p>
      )}
      {saved && !dirty && !work.message && (
        <p className={styles.done} role="status" data-subject-saved="">
          저장했어요.
        </p>
      )}
    </div>
  )
}

/** [과목 더하기]: 이름만 받아 빈 단원 목록으로 만든다 */
function AddSubject({ uid }) {
  const [name, setName] = useState('')
  const work = useBusy()
  const onSubmit = (e) => {
    e.preventDefault()
    work.run('add', async () => {
      await saveSubject(db, uid, { name, units: '' })
      setName('')
    })
  }
  return (
    <form className={styles.fields} data-add-subject="" onSubmit={onSubmit}>
      <label className={`${styles.field} ${styles.grow}`}>
        <span>새 과목 이름 (예: 한국사2)</span>
        <input className={styles.input} maxLength={LIMITS.subjectName} value={name} data-new-subject="" onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="submit" className={styles.primary} disabled={work.busy !== null} data-add-subject-submit="">
        {work.busy ? '더하는 중…' : '과목 더하기'}
      </button>
      {work.message && (
        <p className={styles.error} role="alert">
          {work.message}
        </p>
      )}
    </form>
  )
}

/** 학년도 (24.3): [새 학년도 시작]과 지난 학년도로 가기 */
function YearSection({ uid, mine, classes }) {
  const [open, setOpen] = useState(false)
  const doors = useDoors(mine.classes)
  const now = useNow()
  if (open) return <YearStart uid={uid} classes={classes} doors={doors} rooms={mine.rooms} now={now} onClose={() => setOpen(false)} />
  return (
    <section className={styles.panel} data-year-section="">
      <h2 className={styles.subheading}>학년도</h2>
      <p className={`${styles.muted} ${styles.small}`}>새 학년도가 되면 지난 반을 한 번에 보관하고 새 명단으로 시작해요. 자료는 지워지지 않아요.</p>
      <div className={styles.row}>
        <button type="button" className={styles.plain} disabled={classes.length === 0} data-year-open-start="" onClick={() => setOpen(true)}>
          새 학년도 시작
        </button>
        {Object.keys(mine.old).length > 0 && (
          <Link to="/t/old" className={styles.plain} data-old-link="">
            지난 학년도 보기
          </Link>
        )}
      </div>
    </section>
  )
}

function Settings({ user }) {
  const { settings, failed } = useSettings(user.uid)
  const { mine } = useMine(user.uid)
  const ids = mine?.classes ?? NONE
  const infos = useClassInfos(ids)
  const classes = sortClasses(ids, infos)
  const confirm = useConfirm()
  const classesReady = mine !== null && classes.length >= ids.filter((id) => infos[id] !== null).length
  const periods = (settings?.bells ?? NONE).map((time, i) => ({ n: i + 1, time }))

  return (
    <>
      <section className={styles.section} data-settings-page="">
        <Link to="/t" className={styles.linkBtn} data-back="">
          ← 내 반
        </Link>
        <h1 className={styles.heading}>설정</h1>
        {failed && (
          <p className={styles.error} role="alert">
            설정을 불러오지 못했어요. 새로고침해 주세요.
          </p>
        )}
        {!settings && !failed && (
          <p className={styles.muted} role="status">
            불러오는 중…
          </p>
        )}
      </section>
      {settings && (
        <>
          <BellsForm uid={user.uid} settings={settings} />

          <section className={styles.panel} data-timetables="">
            <h2 className={styles.subheading}>반별 시간표와 과목</h2>
            <p className={`${styles.muted} ${styles.small}`}>그 반의 수업이 있는 칸을 누르세요. 바로 저장돼요. 수업 설계에서 반을 고르면 이 시간표로 다음 수업 시각이 채워져요.</p>
            {periods.length === 0 && <p className={styles.muted}>교시 시작 시각을 먼저 저장하면 시간표를 넣을 수 있어요.</p>}
            {!classesReady ? (
              <p className={styles.muted} role="status">
                불러오는 중…
              </p>
            ) : classes.length === 0 ? (
              <p className={styles.muted}>아직 반이 없어요. 내 반 화면에서 명단을 올리면 반이 만들어져요.</p>
            ) : (
              classes.map((info) => <ClassTimetable key={info.id} info={info} periods={periods} subjects={settings.subjects} />)
            )}
          </section>

          <section className={styles.panel} data-subjects="">
            <h2 className={styles.subheading}>과목과 단원 목록</h2>
            {settings.subjects.length === 0 && <p className={styles.muted}>아직 과목이 없어요. 과목을 더한 뒤 [처음 목록 넣기]로 단원 목록을 채울 수 있어요.</p>}
            {settings.subjects.map((subject) => (
              <SubjectEditor key={subject.id} uid={user.uid} subject={subject} ask={confirm.ask} />
            ))}
            <AddSubject uid={user.uid} />
          </section>
        </>
      )}
      <StoreSetup uid={user.uid} />
      {classesReady && <YearSection uid={user.uid} mine={mine} classes={classes} />}
      {confirm.props && <Confirm {...confirm.props} />}
    </>
  )
}

/** 설정 (/t/settings) */
export default function SettingsPage() {
  return <TeacherGate>{(user) => <Settings user={user} />}</TeacherGate>
}
