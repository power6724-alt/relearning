import { onValue, ref, serverTimestamp, set } from 'firebase/database'
import { useEffect, useRef, useState } from 'react'
import { randomId, thisDevice } from '../../lib/device.js'
import { databaseURL, db, firebaseInitError, missingConfig } from '../../lib/firebase.js'
import { formatAgo, seconds } from '../../lib/format.js'
import CheckCard from './CheckCard.jsx'
import StatusPill from './StatusPill.jsx'
import styles from './check.module.css'

// 실시간 서버(Firebase Realtime Database) 점검.
// - 연결 상태: 특수 주소 '.info/connected' (보안 규칙과 상관없이 누구나 읽을 수 있음)
// - 신호 보내기: 'diagnostics/signal' 한 곳에 짧은 기록을 쓰고, 서버가 받았다고 답할 때까지 걸린 시간(왕복)을 잰다.
//   다른 기기에서 같은 페이지를 열어 두면 그 신호가 바로 도착하는지 볼 수 있다.
// - 신호 자리는 로그인한 사람만 읽고 쓸 수 있다(공개 주소가 되면서 닫았다). 그래서 먼저 익명으로 로그인한다.
// - 주의: '.info/serverTimeOffset'으로 한쪽 방향 지연(서버 → 이 기기)을 재면 연결 순간의 지연이 빠져서
//   늘 0에 가깝게 나온다. 그래서 받는 쪽은 '방금 도착'만 보여 주고, 시간은 보내는 쪽의 왕복 시간으로 판단한다.

const TITLE = '실시간 서버 (Firebase)'
const SIGNAL_PATH = 'diagnostics/signal'
const CONNECT_WAIT_MS = 8000 // 이만큼 기다려도 연결이 안 되면 '연결 안 됨'으로 표시
const SLOW_SEND_MS = 6000 // 신호가 이만큼 지나도 서버에 닿지 않으면 안내
const LIVE_MS = 5000 // 보낸 지 이 시간 안에 도착한 신호만 '방금 도착'으로 본다

export default function RealtimeCheck() {
  if (missingConfig.length > 0) {
    return (
      <CheckCard title={TITLE} status={<StatusPill>설정 전</StatusPill>}>
        <div className={styles.notice}>
          <p>
            <strong>Firebase 설정이 아직 없어요.</strong>
          </p>
          <p>
            설치 안내서(<code className={styles.code}>docs/install.md</code>) 순서대로 Firebase 프로젝트를 만들고 설정값 일곱 개를 넣은 뒤 다시 올려 주세요. (내 PC에서 켠 것이면{' '}
            <code className={styles.code}>.env.local</code> 파일을 채우고 개발 서버를 다시 켭니다.)
          </p>
        </div>
        <p className={styles.hint}>비어 있는 값: {missingConfig.join(', ')}</p>
      </CheckCard>
    )
  }

  if (!db) {
    return (
      <CheckCard title={TITLE} status={<StatusPill tone="bad">설정 오류</StatusPill>}>
        <div className={`${styles.notice} ${styles.noticeBad}`}>
          <p>
            <strong>Firebase에 연결할 준비를 하지 못했어요.</strong>
          </p>
          <p>
            <code className={styles.code}>.env.local</code>의 값, 특히{' '}
            <code className={styles.code}>VITE_FIREBASE_DATABASE_URL</code>이 콘솔의{' '}
            <code className={styles.code}>databaseURL</code> 값과 같은지 확인해 주세요.
          </p>
        </div>
        <p className={styles.mono}>{String(firebaseInitError?.message ?? firebaseInitError)}</p>
      </CheckCard>
    )
  }

  return <RealtimePanel />
}

function RealtimePanel() {
  const [connected, setConnected] = useState(false)
  const [everConnected, setEverConnected] = useState(false)
  const [waitedLong, setWaitedLong] = useState(false)
  const [offsetMs, setOffsetMs] = useState(0)
  const offsetRef = useRef(0)
  const connectedRef = useRef(false)
  const connectionEpochRef = useRef(0) // 연결 상태가 바뀔 때마다 1씩 오른다 (보내는 사이에 끊겼는지 알기 위해)
  const [sending, setSending] = useState(null) // 보내는 중: { done, total, slow }
  const [result, setResult] = useState(null) // { kind: 'ok', stats } | { kind: 'error', message }
  const [received, setReceived] = useState(null)
  const [readError, setReadError] = useState(null)
  const [signedIn, setSignedIn] = useState(null) // null: 로그인하는 중 / true / { message }: 로그인하지 못함

  // 신호를 읽고 쓰기 전에 로그인한다(이미 로그인해 있으면 그대로 쓴다).
  // 로그인 부품은 덩치가 있어서 이 카드가 뜰 때에만 불러온다(첫 화면이 무거워지지 않게)
  useEffect(() => {
    let cancelled = false
    import('../../lib/firebaseAuth.js')
      .then((auth) => auth.ensureSignedIn())
      .then(
        () => !cancelled && setSignedIn(true),
        (error) => !cancelled && setSignedIn({ message: explainSignIn(error) }),
      )
    return () => {
      cancelled = true
    }
  }, [])

  // 연결 상태와 서버 시계 차이
  useEffect(() => {
    const stopConnected = onValue(ref(db, '.info/connected'), (snap) => {
      const isOn = snap.val() === true
      if (isOn !== connectedRef.current) connectionEpochRef.current += 1
      connectedRef.current = isOn
      setConnected(isOn)
      if (isOn) setEverConnected(true)
    })
    const stopOffset = onValue(ref(db, '.info/serverTimeOffset'), (snap) => {
      offsetRef.current = Number(snap.val()) || 0
      setOffsetMs(offsetRef.current)
    })
    const timer = setTimeout(() => setWaitedLong(true), CONNECT_WAIT_MS)
    return () => {
      stopConnected()
      stopOffset()
      clearTimeout(timer)
    }
  }, [])

  // 다른 기기가 보낸 신호 받기 (로그인한 뒤에)
  useEffect(() => {
    if (signedIn !== true) return undefined
    let isFirstValue = true // 페이지를 연 순간 이미 저장돼 있던 신호는 '이전 신호'로 표시
    let lastNonce = null
    const stop = onValue(
      ref(db, SIGNAL_PATH),
      (snap) => {
        const signal = snap.val()
        const wasFirst = isFirstValue
        isFirstValue = false
        if (!signal || typeof signal.sentAt !== 'number' || signal.nonce === lastNonce) return
        lastNonce = signal.nonce
        if (signal.id === thisDevice.id) return // 이 페이지가 보낸 신호
        const ageMs = Date.now() + offsetRef.current - signal.sentAt
        let kind = 'old' // 페이지를 열기 전에 온 신호
        if (!wasFirst) kind = ageMs < LIVE_MS ? 'live' : 'late' // late: 연결이 끊긴 동안 와 있던 신호
        setReceived({ from: String(signal.from ?? '알 수 없는 기기'), ageMs, kind, receivedAt: Date.now() })
      },
      (error) => setReadError(explainError(error)),
    )
    return stop
  }, [signedIn])

  async function sendSignals(total) {
    setResult(null)
    setSending({ done: 0, total, slow: false })
    const slowTimer = setTimeout(() => setSending((s) => (s ? { ...s, slow: true } : s)), SLOW_SEND_MS)
    const roundTrips = []
    try {
      for (let i = 0; i < total; i += 1) {
        const epoch = connectionEpochRef.current
        const startedAt = performance.now()
        await set(ref(db, SIGNAL_PATH), {
          id: thisDevice.id,
          from: thisDevice.label,
          sentAt: serverTimestamp(),
          nonce: randomId(6),
        })
        // 보내는 사이에 연결이 끊겼다 이어졌다면 그 시간은 왕복 시간이 아니므로 빼고 잰다
        if (connectedRef.current && connectionEpochRef.current === epoch) {
          roundTrips.push(performance.now() - startedAt)
        }
        setSending((s) => (s ? { ...s, done: i + 1 } : s))
      }
      setResult(
        roundTrips.length > 0
          ? { kind: 'ok', stats: summarize(roundTrips) }
          : { kind: 'error', message: '보내는 동안 연결이 끊겨서 시간을 재지 못했어요. ‘연결됨’이 된 뒤 다시 눌러 주세요.' },
      )
    } catch (error) {
      setResult({ kind: 'error', message: explainError(error) })
    } finally {
      clearTimeout(slowTimer)
      setSending(null)
    }
  }

  let status
  if (connected) status = <StatusPill tone="ok">연결됨</StatusPill>
  else if (everConnected) status = <StatusPill tone="bad">끊김 · 다시 연결 중</StatusPill>
  else if (!waitedLong) status = <StatusPill tone="wait">연결하는 중…</StatusPill>
  else status = <StatusPill tone="bad">연결 안 됨</StatusPill>

  const canSend = connected && signedIn === true
  const region = describeRegion(databaseURL)
  const verdict = result?.kind === 'ok' ? judgeRoundTrip(result.stats.median) : null
  let verdictClass = styles.notice
  if (verdict?.tone === 'bad') verdictClass += ` ${styles.noticeBad}`
  else if (verdict?.tone === 'wait') verdictClass += ` ${styles.noticeWarn}`

  return (
    <CheckCard title={TITLE} status={status}>
      {!connected && !everConnected && waitedLong && (
        <div className={`${styles.notice} ${styles.noticeBad}`}>
          <p>
            <strong>{CONNECT_WAIT_MS / 1000}초가 지나도 연결되지 않아요.</strong> 다음을 확인해 주세요.
          </p>
          <ol className={styles.steps}>
            <li>인터넷이 연결돼 있나요?</li>
            <li>
              <code className={styles.code}>.env.local</code>의{' '}
              <code className={styles.code}>VITE_FIREBASE_DATABASE_URL</code> 값이 콘솔과 같나요? (줄 끝 쉼표도 확인)
            </li>
            <li>학교 와이파이가 막는 경우일 수 있어요. 휴대폰 데이터(핫스팟)로 바꿔서 비교해 보세요.</li>
          </ol>
        </div>
      )}

      <dl className={styles.rows}>
        <dt>서버 위치</dt>
        <dd>
          {region.label}
          {region.recommended && <span className={styles.good}> · 권장 위치</span>}
          {!region.recommended && region.known && (
            <span className={styles.bad}> · 싱가포르(asia-southeast1)가 더 빨라요</span>
          )}
          {!region.known && <span className={styles.bad}> · 주소를 확인해 주세요</span>}
        </dd>
        <dt>서버 시계와 차이</dt>
        <dd>{connected || everConnected ? `${(offsetMs / 1000).toFixed(1)}초` : '-'}</dd>
        <dt>이 기기 이름</dt>
        <dd>{thisDevice.label}</dd>
      </dl>

      <div className={styles.buttons}>
        <button
          type="button"
          className={`${styles.button} ${styles.buttonPrimary}`}
          onClick={() => sendSignals(1)}
          disabled={sending !== null || !canSend}
        >
          신호 보내기
        </button>
        <button
          type="button"
          className={styles.button}
          onClick={() => sendSignals(5)}
          disabled={sending !== null || !canSend}
        >
          5번 보내서 속도 재기
        </button>
      </div>
      {!connected && !sending && <p className={styles.hint}>‘연결됨’이 되면 누를 수 있어요.</p>}
      {signedIn !== null && signedIn !== true && (
        <div className={`${styles.notice} ${styles.noticeBad}`} data-check-sign-in-error="">
          <p>{signedIn.message}</p>
        </div>
      )}

      {sending && (
        <p className={styles.hint} role="status">
          보내는 중… ({sending.done}/{sending.total})
          {sending.slow && ' 서버 응답이 늦어요. 위쪽 연결 상태를 확인해 주세요.'}
        </p>
      )}

      {result?.kind === 'ok' && (
        <div className={verdictClass}>
          <p>
            <strong>
              왕복 시간 {seconds(result.stats.median)} — {verdict.text}
            </strong>
          </p>
          {result.stats.count > 1 && (
            <p className={styles.hint}>
              {result.stats.count}번 중 가장 빠름 {seconds(result.stats.min)} · 가장 느림 {seconds(result.stats.max)}
            </p>
          )}
        </div>
      )}
      {result?.kind === 'error' && (
        <div className={`${styles.notice} ${styles.noticeBad}`}>
          <p>{result.message}</p>
        </div>
      )}

      <div className={styles.subsection}>
        <h3 className={styles.subTitle}>다른 기기에서 온 신호</h3>
        {readError ? (
          <p className={styles.bad}>{readError}</p>
        ) : received ? (
          <p
            key={received.receivedAt}
            className={received.kind === 'live' ? `${styles.received} ${styles.flash}` : styles.received}
          >
            {received.kind === 'live' ? (
              <strong>방금 도착! </strong>
            ) : (
              <span className={styles.hint}>
                {received.kind === 'late' ? '연결이 끊긴 동안 온 신호 · ' : '이전 신호 · '}
              </span>
            )}
            {received.from}
            {received.kind !== 'live' && (
              <span className={styles.hint}>{` · ${formatAgo(received.ageMs)}에 보냄`}</span>
            )}
          </p>
        ) : (
          <p className={styles.hint}>
            아직 없어요. 다른 기기에서 이 페이지를 열고 ‘신호 보내기’를 누르면 여기에 바로 나타나요.
          </p>
        )}
      </div>
    </CheckCard>
  )
}

/** 실시간 DB 주소로 서버 위치를 알아낸다 */
function describeRegion(url) {
  if (url.includes('asia-southeast1')) return { label: '싱가포르 (asia-southeast1)', known: true, recommended: true }
  if (url.includes('europe-west1')) return { label: '벨기에 (europe-west1)', known: true, recommended: false }
  if (url.includes('firebaseio.com')) return { label: '미국 (us-central1)', known: true, recommended: false }
  return { label: '알 수 없음', known: false, recommended: false }
}

/** 왕복 시간 판정: 판서가 다른 화면에 얼마나 빨리 보일지 가늠하는 기준 */
function judgeRoundTrip(ms) {
  if (ms < 150) return { tone: 'ok', text: '아주 좋아요' }
  if (ms < 400) return { tone: 'wait', text: '쓸 만해요' }
  return { tone: 'bad', text: '느려요. 판서가 늦게 보일 수 있어요' }
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  return { count: sorted.length, min: sorted[0], max: sorted[sorted.length - 1], median }
}

/** 로그인하지 못한 까닭. 이 화면은 선생님이 보는 점검 화면이라 고치는 곳까지 알려 준다 */
function explainSignIn(error) {
  const code = String(error?.code ?? '')
  if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation' || code === 'auth/configuration-not-found') {
    return "익명 로그인이 꺼져 있어서 신호를 보낼 수 없어요. Firebase 콘솔 → Authentication → 로그인 방법에서 '익명'을 켜 주세요. (설치 안내서(docs/install.md)의 '익명 로그인 켜기')"
  }
  return `로그인하지 못해서 신호를 보낼 수 없어요. ${error?.message ?? ''}`
}

function explainError(error) {
  const text = `${error?.code ?? ''} ${error?.message ?? ''}`.toLowerCase()
  if (text.includes('permission_denied') || text.includes('permission denied')) {
    return '서버가 막았어요. Firebase 콘솔 → Realtime Database → ‘규칙’ 탭에 database.rules.json 내용을 붙여 넣고 ‘게시’했는지 확인해 주세요. 게시한 뒤에는 이 페이지를 새로고침해 주세요.'
  }
  return `오류: ${error?.message ?? String(error)}`
}
