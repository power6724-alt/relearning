import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import Credit from '../../components/Credit.jsx'
import { resetPin, unlock } from '../../lib/classes.js'
import { db } from '../../lib/firebase.js'
import { startLesson, watchWaiting } from '../../lib/lessons.js'
import { qrPath } from '../../lib/qr.js'
import { kickGuest, watchValue } from '../../lib/rooms.js'
import { countdown, formatWhen } from '../../lib/schedule.js'
import Confirm from '../teacher/Confirm.jsx'
import { useBusy, useClassInfos, useConfirm, useMine } from '../teacher/hooks.js'
import JoinQr from '../teacher/JoinQr.jsx'
import { useLessonData } from './lessonData.js'
import PresencePanel from './PresencePanel.jsx'
import { usePrefetchBooks } from './usePrefetchBooks.js'
import styles from './Waiting.module.css'

// 수업 시작 전 대기 화면 (docs/board-design.md 18.4, 캡처 03-01). live/{방}/started가 false인 동안 판서 화면 대신 보인다.
// 판서 엔진은 아직 만들지 않는다. 선생님이 [수업 시작]을 누르면 LiveRoom이 판서 화면으로 바꾼다(학생은 저절로).
// 보이는 정보는 meta/{방}/info 하나에서 읽는다(학생·게스트는 수업 설계를 읽지 못한다).
// TV 화면(21.2, role 'tv')은 같은 정보와 학생 입장 QR을 크게 보여 준다. [수업 시작]과 학생 이름은 없다(이름이 TV에 뜨지 않게).

const NONE = []

/** 서버 시각에 맞춘 지금 (1초마다 다시 그린다). 기기 시계가 틀려도 남은 시간이 TV·다른 태블릿과 같게. 남은 시간을 셀 시각이 없으면 멈춰 있다 */
function useNow(active) {
  const [offset, setOffset] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => watchValue(db, '.info/serverTimeOffset', (value) => Number(value) || 0, setOffset, () => {}), [])
  useEffect(() => {
    if (!active) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now + offset
}

/** 수업 정보: 남은 시간, 날짜, 수업명, 학습 주제, 공지 (선생님·학생 같은 모양) */
function LessonInfo({ info, fallbackTitle, student }) {
  const at = info?.at ?? null
  const now = useNow(at !== null)
  const left = at === null ? null : countdown(at, now)
  const title = info?.title || fallbackTitle
  return (
    <section className={styles.info} aria-label="수업 정보">
      {at !== null && (
        <div className={styles.countBox} data-countdown={left ?? 'due'} role="timer" aria-live="off">
          {left ? (
            <>
              <span className={styles.countLabel}>수업 시작까지</span>
              <strong className={styles.countValue}>{left}</strong>
            </>
          ) : (
            <strong className={styles.countDue}>수업 시간이 되었어요</strong>
          )}
        </div>
      )}
      <h2 className={styles.title} data-wait-title="">
        {info?.no ? <span className={styles.no}>{info.no}차시</span> : null}
        {info?.no ? ' ' : null}
        {title}
      </h2>
      {at !== null && <p className={styles.when}>{formatWhen(at)}</p>}
      <h3 className={styles.sub}>학습 주제</h3>
      <p className={info?.topic ? styles.text : styles.empty} data-wait-topic="">
        {info?.topic || '학습 주제가 없어요.'}
      </p>
      <h3 className={styles.sub}>수업 공지</h3>
      <p className={info?.notice ? styles.text : styles.empty} data-wait-notice="">
        {info?.notice || '오늘의 수업 공지가 없어요.'}
      </p>
      {student && (
        <p className={styles.lead} role="status" data-wait-lead="">
          선생님이 수업을 시작하면 바로 시작돼요.
        </p>
      )}
    </section>
  )
}

/** 선생님 쪽 오른편: 접속 현황(4번의 패널 그대로)과 학생 입장 QR */
function TeacherSide({ room, classId, uid, p, work, ask }) {
  const data = useLessonData(room, classId, p)
  const { mine } = useMine(uid)
  const [panelOpen, setPanelOpen] = useState(true)
  const who = (student) => `${student.name}(${student.studentNo})`
  const onUnlock = (student) => work.run(`unlock:${student.sid}`, () => unlock(db, classId, student.sid))
  const onResetPin = (student) =>
    work.run(`pin:${student.sid}`, async () => {
      const question = { message: `${who(student)} 학생의 핀번호를 0000으로 되돌릴까요?`, detail: '0000으로 들어와서 새 핀번호를 다시 정하게 돼요. 틀린 횟수도 지워져요.', okLabel: '0000으로 되돌리기' }
      if (await ask(question)) await resetPin(db, classId, student.sid)
    })
  const onKick = (guest) => work.run(`kick:${guest.uid}`, () => kickGuest(db, room, guest.uid))
  return (
    <aside className={styles.side}>
      {panelOpen ? (
        <div className={styles.peopleCard}>
          <PresencePanel students={data.students} guests={data.guests} hasClass={Boolean(classId)} busy={work.busy !== null} onClose={() => setPanelOpen(false)} onUnlock={onUnlock} onResetPin={onResetPin} onKick={onKick} />
        </div>
      ) : (
        <button type="button" className={styles.plainBtn} data-open-panel="" onClick={() => setPanelOpen(true)}>
          학생 접속 현황 보기 ({data.online} / {data.total})
        </button>
      )}
      {mine?.join && <JoinQr code={mine.join} />}
    </aside>
  )
}

/**
 * 학생 입장 QR을 크게(선생님 대기 화면의 QR과 같은 주소). 수업 중 TV의 [입장 QR]도 이것을 띄운다 (2026-12-06 사용자 요청)
 * @param {{ uid: string | null }} props 선생님(=TV 화면의 계정) 번호
 */
export function TvJoinQr({ uid }) {
  const { mine } = useMine(uid)
  const address = mine?.join ? `${window.location.origin}/j/${mine.join}` : ''
  const qr = useMemo(() => {
    if (!address) return null
    try {
      return qrPath(address)
    } catch {
      return null
    }
  }, [address])
  return (
    <div className={styles.tvSide} data-tv-join-qr="">
      <p className={styles.tvQrTitle}>QR 코드를 찍고 들어오세요</p>
      {qr && (
        <svg className={styles.tvQr} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="학생 입장 QR 코드" shapeRendering="crispEdges">
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.d} fill="#000" />
        </svg>
      )}
      {address ? <p className={styles.tvAddress}>{address}</p> : <p className={styles.tvAddress}>입장 주소를 불러오는 중…</p>}
    </div>
  )
}

/** TV 쪽 오른편: 학생 입장 QR을 크게(선생님 대기 화면의 QR과 같은 주소), 그 아래 접속 인원 수만 */
function TvSide({ room, classId, uid, p }) {
  const data = useLessonData(room, classId, p)
  const { mine } = useMine(uid)
  const address = mine?.join ? `${window.location.origin}/j/${mine.join}` : ''
  const qr = useMemo(() => {
    if (!address) return null
    try {
      return qrPath(address)
    } catch {
      return null // 주소가 너무 길면 그림 없이 주소만
    }
  }, [address])
  return (
    <aside className={styles.tvSide} data-tv-qr="">
      <p className={styles.tvQrTitle}>QR 코드를 찍고 들어오세요</p>
      {qr && (
        <svg className={styles.tvQr} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="학생 입장 QR 코드" shapeRendering="crispEdges">
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.d} fill="#000" />
        </svg>
      )}
      {address && <p className={styles.tvAddress}>{address}</p>}
      {classId && (
        <p className={styles.tvCount} data-tv-count="">
          접속 {data.online} / {data.total}
        </p>
      )}
    </aside>
  )
}

/**
 * 수업 시작 전 대기 화면 (design 18.4).
 * @param {{
 *   role: 'teacher' | 'student' | 'tv', room: string, classId?: string | null, uid?: string | null, title?: string,
 *   label?: import('react').ReactNode, onLogout?: (() => void) | null, leaving?: boolean, leaveNote?: string,
 * }} props
 *   role 'tv': TV 화면(21.2). 정보와 큰 입장 QR, 접속 인원 수만 (classId·uid를 함께 준다).
 *   classId·uid: 선생님·TV일 때 반과 내 번호(접속 현황·입장 QR). title: 정보가 없을 때의 제목(반 이름).
 *   label: 학생의 이름표("10801 이름"). onLogout: 학생의 [로그아웃] (없으면 버튼이 없다). leaving·leaveNote: 로그아웃하는 중, 못 한 까닭
 */
export default function Waiting({ role, room, classId = null, uid = null, title = '수업', label = null, onLogout = null, leaving = false, leaveNote = '' }) {
  const teacher = role === 'teacher'
  const tv = role === 'tv'
  const [info, setInfo] = useState(undefined) // undefined: 아직 받는 중, null: 정보 없음
  useEffect(() => watchWaiting(db, room, (waiting) => setInfo(waiting.info), () => setInfo(null)), [room])
  const classInfo = useClassInfos((teacher || tv) && classId ? [classId] : NONE)[classId]
  const work = useBusy()
  const confirm = useConfirm()
  const fallbackTitle = teacher || tv ? (classInfo?.name ?? '수업') : title
  const onStart = () => work.run('start', () => startLesson(db, room)) // 시작되면 LiveRoom이 판서 화면으로 바꾼다
  const prefetch = usePrefetchBooks(room, { role }) // 교재를 미리 받아 둔다 (19.7). 아무것도 막지 않는다

  return (
    <div className={styles.page} data-waiting={role}>
      <header className={styles.top}>
        <h1 className={styles.heading}>{info?.title || fallbackTitle}</h1>
        <div className={styles.topActions}>
          {tv ? null : teacher ? (
            <>
              <button type="button" className={styles.startBtn} disabled={work.busy === 'start'} data-start-lesson="" onClick={onStart}>
                {work.busy === 'start' ? '시작하는 중…' : '수업 시작'}
              </button>
              <Link to="/t" className={styles.plainBtn} data-wait-exit="">
                나가기
              </Link>
            </>
          ) : (
            <>
              {label && (
                <span className={styles.who} data-who="">
                  {label}
                </span>
              )}
              {onLogout && (
                <button type="button" className={styles.plainBtn} disabled={leaving} data-logout="" onClick={onLogout}>
                  {leaving ? '나가는 중…' : '로그아웃'}
                </button>
              )}
            </>
          )}
        </div>
      </header>
      {leaveNote && (
        <p className={styles.error} role="alert" data-logout-note="">
          {leaveNote}
        </p>
      )}
      {work.message && (
        <p className={styles.error} role="alert" data-lesson-error="">
          {work.message}
        </p>
      )}
      <div className={tv ? styles.tvBody : teacher ? styles.body : styles.bodyOne}>
        {info === undefined ? <p className={styles.empty}>수업 정보를 불러오는 중…</p> : <LessonInfo info={info} fallbackTitle={fallbackTitle} student={role === 'student'} />}
        {tv && <TvSide room={room} classId={classId} uid={uid} p={classInfo?.p ?? ''} />}
        {teacher && <TeacherSide room={room} classId={classId} uid={uid} p={classInfo?.p ?? ''} work={work} ask={confirm.ask} />}
      </div>
      {prefetch && (prefetch.done < prefetch.total || prefetch.ok === prefetch.total) && (
        <p className={styles.prefetch} data-prefetch="">
          {prefetch.done < prefetch.total ? `교재를 미리 받는 중… ${prefetch.done + 1}/${prefetch.total}` : '교재를 받아 두었어요'}
        </p>
      )}
      <footer className={styles.footer}>
        <Credit />
      </footer>
      {confirm.props && <Confirm {...confirm.props} />}
    </div>
  )
}
