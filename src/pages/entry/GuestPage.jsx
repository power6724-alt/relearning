import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router'
import { guestWho, isRoomCode } from '../../lib/codes.js'
import { db } from '../../lib/firebase.js'
import { enterAsGuest, leaveAsGuest } from '../../lib/rooms.js'
import LiveShell from '../live/LiveShell.jsx'
import { preloadRoom, useUid } from './hooks.js'
import styles from './entry.module.css'

// 게스트 입장 /g/{방}?k={열쇠} (docs/board-design.md 17.7).
// 이름만 적고 들어와 학생처럼 자기 필기 층에 쓴다(참관하는 분, 교실 TV). 선생님이 게스트 입장을 켜 두었을 때만 들어올 수 있다.
// 게스트는 열쇠가 맞는지 미리 읽어 볼 수 없다(열쇠는 선생님만 읽는다). 그래서 [수업 입장하기]를 눌렀을 때 서버가 받아 주는지로 안다.

const LiveRoom = lazy(() => import('../live/LiveRoom.jsx'))

const NAME_KEY = 'relearning:guestName' // 이름은 기기에 기억한다
const IN_KEY = 'relearning:guestIn' // 이 탭이 들어가 있던 방과 열쇠 (새로고침하면 묻지 않고 다시 들어간다)

const stored = (storage, key) => {
  try {
    return window[storage].getItem(key) ?? ''
  } catch {
    return ''
  }
}
const store = (storage, key, value) => {
  try {
    if (value) window[storage].setItem(key, value)
    else window[storage].removeItem(key)
  } catch {
    // 적어 둘 수 없는 브라우저에서는 넘어간다
  }
}

function Card({ screen, children }) {
  return (
    <LiveShell>
      <section className={styles.card} data-guest-screen={screen}>
        {children}
      </section>
    </LiveShell>
  )
}

function Guest({ room, guestKey }) {
  const usable = isRoomCode(room) && guestKey.length > 0
  const mark = `${room}/${guestKey}`
  const { uid, problem } = useUid()
  const [name, setName] = useState(() => stored('localStorage', NAME_KEY).slice(0, 20))
  // form: 이름 적기 · in: 수업 · closed: 게스트 입장이 닫혀 있다 · over: 들어와 있다가 나가졌다
  const [phase, setPhase] = useState(usable ? 'form' : 'closed')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    preloadRoom()
  }, [])

  const enterNow = useCallback(
    async (as) => {
      if (lock.current || !uid) return
      lock.current = true
      setBusy(true)
      setMessage('')
      const result = await enterAsGuest(db, room, uid, as, guestKey)
      lock.current = false
      setBusy(false)
      if (result.ok) {
        const clean = as.trim()
        setName(clean)
        store('localStorage', NAME_KEY, clean)
        store('sessionStorage', IN_KEY, mark)
        setPhase('in')
      } else if (result.why === 'closed') {
        store('sessionStorage', IN_KEY, '')
        setPhase('closed')
      } else {
        setMessage(result.why === 'name' ? '이름은 1~20자로 적어 주세요.' : '연결이 고르지 않아요. 잠시 뒤 다시 눌러 주세요.')
      }
    },
    [uid, room, guestKey, mark],
  )

  // 들어와 있던 탭을 새로고침했으면 묻지 않고 다시 들어간다
  const resumed = useRef(false)
  useEffect(() => {
    if (!uid || resumed.current || phase !== 'form') return undefined
    const saved = stored('localStorage', NAME_KEY)
    if (!saved || stored('sessionStorage', IN_KEY) !== mark) return undefined
    const timer = window.setTimeout(() => {
      resumed.current = true // 한 번만 (그 뒤에 이름 칸으로 돌아오면 다시 누를 때까지 기다린다)
      enterNow(saved)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [uid, phase, mark, enterNow])

  // 들어와 있다가 읽기가 거절됐다: 선생님이 내보냈거나, 게스트 입장을 끄거나 주소를 새로 만들었거나, 수업이 끝났다
  const onRefused = useCallback(() => {
    store('sessionStorage', IN_KEY, '')
    setPhase('over')
  }, [])
  const onLogout = useCallback(async () => {
    store('sessionStorage', IN_KEY, '')
    await leaveAsGuest(db, room, uid)
    setPhase('form')
  }, [room, uid])

  if (problem) {
    return (
      <Card screen="problem">
        <h1 className={styles.title}>들어갈 준비를 하지 못했어요</h1>
        <p>{problem}</p>
        <button type="button" className={styles.submit} onClick={() => window.location.reload()}>
          다시 시도
        </button>
      </Card>
    )
  }
  if (phase === 'in') {
    const label = (
      <>
        {name}
        <span className={styles.guestTag}>게스트</span>
      </>
    )
    const loading = (
      <Card screen="loading">
        <h1 className={styles.title} role="status">
          수업에 들어가는 중…
        </h1>
      </Card>
    )
    return (
      <Suspense fallback={loading}>
        <LiveRoom role="student" room={room} self={guestWho(uid)} uid={uid} exitTo="/" title="수업" label={label} onRefused={onRefused} onLogout={onLogout} />
      </Suspense>
    )
  }
  if (phase === 'closed') {
    return (
      <Card screen="closed">
        <h1 className={styles.title}>게스트 입장이 닫혀 있어요</h1>
        <p>선생님이 게스트 입장을 켜면 들어올 수 있어요. 주소가 바뀌었을 수도 있으니 선생님께 새 주소(QR 코드)를 받아 주세요.</p>
        {usable && (
          <button type="button" className={styles.linkBtn} data-guest-retry="" onClick={() => setPhase('form')}>
            다시 해 보기
          </button>
        )}
      </Card>
    )
  }
  if (phase === 'over') {
    return (
      <Card screen="over">
        <h1 className={styles.title}>게스트 입장이 끝났어요</h1>
        <p>수업이 끝났거나 선생님이 게스트 입장을 닫았어요.</p>
      </Card>
    )
  }
  return (
    <Card screen="form">
      <p className={styles.className}>게스트 입장</p>
      <h1 className={styles.title}>수업에서 쓸 이름을 적어 주세요</h1>
      <form
        className={styles.form}
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          enterNow(name)
        }}
      >
        <label className={styles.field}>
          <span className={styles.label}>이름 (20자까지)</span>
          <input className={styles.input} maxLength={20} autoComplete="off" enterKeyHint="go" placeholder="이름 입력" value={name} disabled={busy} data-guest-name="" onChange={(e) => setName(e.target.value)} />
        </label>
        {message && (
          <p className={styles.error} role="alert" data-guest-message="">
            {message}
          </p>
        )}
        <button type="submit" className={styles.submit} disabled={busy || !uid} data-guest-submit="">
          {busy ? '들어가는 중…' : '수업 입장하기'}
        </button>
      </form>
      <p className={styles.hint}>필기는 나와 선생님만 볼 수 있어요.</p>
    </Card>
  )
}

/** 게스트 입장 화면 (/g/{방}?k={열쇠}). 방이나 열쇠가 바뀌면 처음부터 다시 한다 */
export default function GuestPage() {
  const { room = '' } = useParams()
  const [search] = useSearchParams()
  const guestKey = search.get('k') ?? ''
  return <Guest key={`${room}/${guestKey}`} room={room} guestKey={guestKey} />
}
