import { useEffect, useRef, useState } from 'react'
import { isTeacherRegistered } from '../../lib/classes.js'
import { db, usingEmulator } from '../../lib/firebase.js'
import { signInWithGoogle, signOutTeacher, watchUser } from '../../lib/firebaseAuth.js'
import { copyText } from '../board/clipboard.js'
import LiveShell from '../live/LiveShell.jsx'
import styles from './teacher.module.css'

// 선생님 화면의 문 (docs/board-design.md 17.7 "교사 /t").
//   로그인 전(로그인이 없거나 익명) → [구글로 로그인]
//   등록되지 않은 계정 → "이 계정의 교사 번호"와 등록 방법, [로그아웃]
//   등록된 선생님 → 안쪽 화면(children)
// 여기서는 익명 로그인을 만들지 않는다(ensureSignedIn을 부르지 않는다).

/** 로그인 전 화면 */
function SignIn() {
  const [temporary, setTemporary] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const lock = useRef(false)
  const onSignIn = async () => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setMessage('')
    try {
      await signInWithGoogle({ temporary }) // 로그인되면 watchUser가 알려 다음 화면으로 넘어간다
    } catch (error) {
      setMessage(error.message)
    }
    lock.current = false
    setBusy(false)
  }
  return (
    <section className={styles.panel} data-sign-in-gate="">
      <h1 className={styles.heading}>선생님 로그인</h1>
      <p>수업을 열고 명단을 관리하려면 선생님의 구글 계정으로 로그인해 주세요.</p>
      <div className={styles.row}>
        <button type="button" className={styles.primary} disabled={busy} data-sign-in="" onClick={onSignIn}>
          {busy ? '로그인하는 중…' : '구글로 로그인'}
        </button>
      </div>
      <label className={styles.checkLine}>
        <input type="checkbox" checked={temporary} disabled={busy} data-temporary="" onChange={(e) => setTemporary(e.target.checked)} />
        <span>내 기기가 아니에요 (창을 닫으면 로그아웃)</span>
      </label>
      {message && (
        <p className={styles.error} role="alert" data-sign-in-error="">
          {message}
        </p>
      )}
      <p className={`${styles.muted} ${styles.small}`}>학생은 로그인하지 않아요. 교실의 QR 코드로 들어와요.</p>
    </section>
  )
}

/** 등록되지 않은 계정: 교사 번호와 등록하는 법 */
function NotRegistered({ user, checking, onCheck }) {
  const [copied, setCopied] = useState(null) // true: 복사함, false: 복사가 안 되는 곳
  const [leaving, setLeaving] = useState(false)
  return (
    <section className={styles.panel} data-not-registered="">
      <h1 className={styles.heading}>이 계정은 아직 선생님으로 등록되지 않았어요</h1>
      <p>
        {user.email ? `${user.email} 계정으로 로그인했어요. ` : ''}
        수업은 등록된 선생님 계정으로만 열 수 있어요. 아래 번호를 한 번만 등록하면 어느 기기에서 로그인해도 됩니다.
      </p>
      <div className={styles.uidRow}>
        <span>이 계정의 교사 번호</span>
        <code className={styles.uid} data-teacher-uid="">
          {user.uid}
        </code>
        <button type="button" className={`${styles.plain} ${styles.mini}`} onClick={async () => setCopied(await copyText(user.uid))}>
          {copied ? '복사했어요' : '번호 복사'}
        </button>
        {copied === false && <span className={styles.muted}>여기서는 복사가 안 돼요. 번호를 길게 눌러 복사해 주세요.</span>}
      </div>
      <ol className={styles.steps}>
        <li>
          PC에서 Firebase 콘솔의 내 프로젝트 → <b>Realtime Database</b> → <b>데이터</b> 탭을 엽니다.
        </li>
        <li>
          <code>teachers</code> 아래에 키는 <b>위의 교사 번호</b>, 값은 <code>true</code>로 한 줄을 더합니다.
        </li>
        <li>
          이 화면에서 <b>다시 확인</b>을 누릅니다.
        </li>
      </ol>
      <p className={`${styles.muted} ${styles.small}`}>자세한 설명: 설치 안내서(docs/install.md)의 "내 계정을 선생님으로 등록하기"</p>
      <div className={styles.row}>
        <button type="button" className={styles.primary} disabled={checking || leaving} data-recheck="" onClick={onCheck}>
          {checking ? '확인하는 중…' : '다시 확인'}
        </button>
        <button
          type="button"
          className={styles.plain}
          disabled={leaving}
          data-sign-out=""
          onClick={() => {
            setLeaving(true)
            signOutTeacher({ forget: true })
          }}
        >
          {leaving ? '로그아웃하는 중…' : '로그아웃'}
        </button>
      </div>
      <p className={`${styles.muted} ${styles.small}`}>
        로그아웃하면 이 계정의 로그인 기록을 지워서 위 번호가 없어져요. 등록하려는 선생님은 로그아웃하지 말고, 번호를 등록한 뒤 [다시 확인]을 눌러 주세요.
      </p>
    </section>
  )
}

/**
 * 선생님 화면의 문. 등록된 선생님으로 로그인해 있을 때만 children(user)을 그린다.
 * @param {{ children: (user: { uid: string, anonymous: boolean, name: string, email: string }) => import('react').ReactNode }} props
 */
export default function TeacherGate({ children }) {
  const [user, setUser] = useState(undefined) // undefined: 아직 모름
  useEffect(() => watchUser(setUser), [])
  const uid = user && !user.anonymous ? user.uid : null

  // 등록된 선생님인가. [다시 확인]을 누르면 seq가 올라 다시 읽는다
  const [seq, setSeq] = useState(0)
  const [answer, setAnswer] = useState(null) // { key, registered } | { key, message }
  const key = `${uid}/${seq}`
  useEffect(() => {
    if (!uid) return undefined
    let cancelled = false
    isTeacherRegistered(db, uid).then(
      (registered) => !cancelled && setAnswer({ key, registered }),
      (error) => !cancelled && setAnswer({ key, message: error.message }),
    )
    return () => {
      cancelled = true
    }
  }, [uid, key])
  const checking = !answer || answer.key !== key
  const last = answer && answer.key.startsWith(`${uid}/`) ? answer : null // 다시 확인하는 동안에는 앞의 답을 그대로 보여 준다

  let body
  if (user === undefined) {
    body = (
      <p className={styles.muted} role="status">
        준비하는 중…
      </p>
    )
  } else if (!uid) {
    body = <SignIn />
  } else if (!last) {
    body = (
      <p className={styles.muted} role="status">
        선생님 계정을 확인하는 중…
      </p>
    )
  } else if (last.message) {
    body = (
      <section className={styles.panel} data-gate-error="">
        <h1 className={styles.heading}>준비하지 못했어요</h1>
        <p>{last.message}</p>
        <div className={styles.row}>
          <button type="button" className={styles.primary} disabled={checking} onClick={() => setSeq((n) => n + 1)}>
            다시 시도
          </button>
          <button type="button" className={styles.plain} onClick={() => signOutTeacher()}>
            로그아웃
          </button>
        </div>
      </section>
    )
  } else if (!last.registered) {
    body = <NotRegistered user={user} checking={checking} onCheck={() => setSeq((n) => n + 1)} />
  } else {
    body = (
      <>
        <div className={styles.account}>
          {user.email && <span data-account="">{user.email}</span>}
          <button type="button" className={styles.linkBtn} data-sign-out="" onClick={() => signOutTeacher()}>
            로그아웃
          </button>
        </div>
        {children(user)}
      </>
    )
  }
  return (
    <LiveShell>
      {usingEmulator && <p className={styles.tag}>이 PC 안의 시험 서버(에뮬레이터)에 연결되어 있어요</p>}
      {body}
    </LiveShell>
  )
}
