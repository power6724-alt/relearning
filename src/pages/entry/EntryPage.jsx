import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router'
import { readClass } from '../../lib/classes.js'
import { PIN_SHAPE, dayStart, isClassId, sidOf, studentNoOf } from '../../lib/codes.js'
import { changePin, enter, entryMessage, leave, readName, readTicket, watchDoor } from '../../lib/entry.js'
import { db } from '../../lib/firebase.js'
import { serverNow, waitConnected, watchValue } from '../../lib/rooms.js'
import LiveShell from '../live/LiveShell.jsx'
import { preloadRoom, useSleepWhenHidden, useUid } from './hooks.js'
import StudentBoard from './StudentBoard.jsx'
import styles from './entry.module.css'

// 학생 입장 /c/{반} (docs/board-design.md 17.7, 수업이 없을 때는 20.4).
// 이 화면은 "무슨 오류가 났는가"가 아니라 **DB에 지금 무엇이 있는가**를 보고 정해진다:
//   내 표 없음                 → 입장(번호·핀). 수업이 없으면 위에 "지금은 수업이 없어요…" 한 줄
//   표의 d가 참                → 핀 정하기
//   표가 살아 있고 자리가 내 것 → 열린 수업(now/{반})이 있으면 수업(그 방의 학생 판서 화면을 이 자리에 띄운다. 주소는 그대로),
//                                없으면 우리 반 클래스보드(지난 수업 보기)
//   표는 있는데 자리가 남의 것 → "…이 기기는 나갔어요"와 함께 입장
// 클래스보드를 보는 중에 선생님이 수업을 열면 표가 지워진다 → "수업이 열렸어요. 다시 들어와 주세요"와 함께 입장.
// 수업 화면이 "거절됐다"고 알려 오거나, 화면이 다시 보이거나, 다시 연결되면 표를 다시 읽어 위 표대로 간다.

// 수업 화면(판서 화면)은 덩치가 커서 따로 내려받는다. 기다리는 화면이 뜨면 미리 받아 둔다(preloadRoom)
const LiveRoom = lazy(() => import('../live/LiveRoom.jsx'))

const LAST_CLASS = 'relearning:lastClass'
const RETRY_MS = 3000
const ENDED_MS = 2500 // "수업이 끝났어요"를 보여 주는 시간
const DAY_MS = 86400000
const EXPIRY_SLACK_MS = 5000 // 새벽 4시가 지나고 이만큼 뒤에 표를 다시 읽는다 (기기와 서버의 시계 차이)
const EXPIRY_RETRY_MS = 30000
// 밀려난 까닭은 DB만 봐서는 가릴 수 없다(다른 기기가 들어왔다 / 선생님이 핀을 되돌렸다 / 명단에서 뺐다). 어느 쪽이어도 맞는 말로 적는다
const PUSHED_OUT = '다른 기기에서 들어왔거나 선생님이 핀번호를 되돌려서 이 기기는 나갔어요. 다시 들어와 주세요.'
const OPENED = '수업이 열렸어요. 다시 들어와 주세요.'
const IDLE_LINE = '지금은 수업이 없어요. 들어오면 지난 수업을 볼 수 있어요.'

const digits = (text, max) => text.replace(/\D/g, '').slice(0, max)

/** 마지막에 들어간 반을 기기에 적어 둔다. 다른 반에 들어갔으면 앞 반의 표·자리를 지운다 (17.2 "나가기") */
function rememberClass(classId, uid) {
  try {
    const before = window.localStorage.getItem(LAST_CLASS)
    if (before && before !== classId && isClassId(before)) leave(db, before, uid)
    window.localStorage.setItem(LAST_CLASS, classId)
  } catch {
    // 적어 둘 수 없는 브라우저에서는 넘어간다 (앞 반의 표는 그 반의 수업이 끝나거나 새벽 4시에 힘을 잃는다)
  }
}

/** 입장 화면들의 틀 */
function Card({ screen, children }) {
  return (
    <LiveShell>
      <section className={styles.card} data-entry-screen={screen}>
        {children}
      </section>
    </LiveShell>
  )
}

/** 입장: 반의 앞자리는 고정해 보여 주고 번호와 핀을 받는다. 앞자리가 없는 반은 학번을 통째로 받는다 */
function EntryForm({ info, uid, notice, idle, onEntered }) {
  const [number, setNumber] = useState('')
  const [pin, setPin] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const lock = useRef(false) // 화면이 다시 그려지기 전에 두 번 눌러도 한 번만
  const pinRef = useRef(null)
  const [refocus, setRefocus] = useState(0) // 핀이 틀리면 올린다: 칸이 다시 풀린 뒤에(잠겨 있는 칸에는 커서가 가지 않는다) 핀 칸으로 커서를 보낸다
  const whole = info.p === ''
  useEffect(() => {
    preloadRoom()
  }, [])
  useEffect(() => {
    if (refocus > 0) pinRef.current?.focus()
  }, [refocus])

  const onSubmit = async (e) => {
    e.preventDefault()
    if (lock.current) return
    const sid = sidOf(info.p, number)
    if (!sid) {
      setMessage(whole ? '학번을 숫자로 적어 주세요.' : '번호는 1부터 99까지의 숫자로 적어 주세요.')
      return
    }
    if (!PIN_SHAPE.test(pin)) {
      setMessage('핀번호는 숫자 4자리예요.')
      pinRef.current?.focus()
      return
    }
    lock.current = true
    setBusy(true)
    setMessage('')
    const result = await enter(db, info.id, uid, sid, pin)
    if (result.ok) {
      await onEntered() // 표를 다시 읽어 다음 화면(핀 정하기 또는 수업)으로 간다
    } else {
      setMessage(entryMessage(result.why, result.left))
      if (result.why === 'wrong' || result.why === 'idleWrong' || result.why === 'locked') {
        setPin('')
        setRefocus((n) => n + 1)
      }
    }
    lock.current = false
    setBusy(false)
  }

  return (
    <Card screen="entry">
      <p className={styles.className}>{info.name}</p>
      {idle && (
        <p className={styles.idleLine} data-entry-idle="">
          {IDLE_LINE}
        </p>
      )}
      <h1 className={styles.title}>{whole ? '학번과 핀번호를 입력하세요' : '번호와 핀번호를 입력하세요'}</h1>
      {notice && !message && (
        <p className={styles.noticeLine} role="status" data-entry-notice="">
          {notice}
        </p>
      )}
      <form className={styles.form} onSubmit={onSubmit} autoComplete="off">
        <label className={styles.field}>
          <span className={styles.label}>{whole ? '학번' : '번호'}</span>
          <span className={styles.numberRow}>
            {!whole && (
              <span className={styles.prefix} aria-label={`학번 앞자리 ${info.p}`} data-entry-prefix="">
                {info.p}
              </span>
            )}
            <input
              className={`${styles.input} ${whole ? '' : styles.inputNo}`}
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              autoFocus
              enterKeyHint="next"
              maxLength={whole ? 8 : 2}
              placeholder={whole ? '학번' : '번호'}
              value={number}
              disabled={busy}
              data-entry-number=""
              onChange={(e) => setNumber(digits(e.target.value, whole ? 8 : 2))}
            />
          </span>
        </label>
        <label className={styles.field}>
          <span className={styles.label}>핀번호 (숫자 4자리)</span>
          {/* 비밀번호 칸(type="password")으로 하지 않는다: 여럿이 돌려 쓰는 태블릿에서 브라우저가 핀을 "저장"해 다음 학생에게 채워 주지 않게.
              숫자 자판이 뜨는 보통 칸에 글자만 점으로 가린다 */}
          <input
            ref={pinRef}
            className={`${styles.input} ${styles.pin}`}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            enterKeyHint="go"
            maxLength={4}
            placeholder="••••"
            value={pin}
            disabled={busy}
            data-entry-pin=""
            onChange={(e) => setPin(digits(e.target.value, 4))}
          />
        </label>
        {message && (
          <p className={styles.error} role="alert" data-entry-message="">
            {message}
          </p>
        )}
        <button type="submit" className={styles.submit} disabled={busy} data-entry-submit="">
          {busy ? '확인하는 중…' : '들어가기'}
        </button>
      </form>
      <p className={styles.hint}>처음 들어온다면 핀번호는 0000이에요. 들어와서 나만 아는 핀번호를 정해요.</p>
    </Card>
  )
}

/** 핀 정하기: 0000으로 처음 들어온 학생이 자기 핀을 정한다. 학번과 이름을 크게 보여 줘서 남의 번호를 잘못 누른 것을 알아채게 한다 */
function PinSetup({ info, uid, sid, name, onDone, onNotMe, onAlready }) {
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(null) // 'save' | 'leave'
  const lock = useRef(false)
  const firstRef = useRef(null)

  const run = async (kind, job) => {
    if (lock.current) return
    lock.current = true
    setBusy(kind)
    setMessage('')
    await job()
    lock.current = false
    setBusy(null)
  }
  const onSubmit = (e) => {
    e.preventDefault()
    let problem = ''
    if (!PIN_SHAPE.test(first)) problem = '핀번호는 숫자 4자리예요.'
    else if (first === '0000') problem = '0000은 쓸 수 없어요. 다른 번호로 정해 주세요.'
    else if (first !== second) problem = '두 번 적은 핀번호가 서로 달라요. 다시 적어 주세요.'
    if (problem) {
      setMessage(problem)
      if (first !== second && PIN_SHAPE.test(first) && first !== '0000') setSecond('')
      else firstRef.current?.focus()
      return
    }
    run('save', async () => {
      const result = await changePin(db, info.id, uid, sid, first)
      if (result.ok || result.why === 'lost') await onDone() // lost: 표를 다시 읽으면 입장 화면으로 간다
      else if (result.why === 'already') await onAlready() // 핀을 바꾼 직후 화면이 닫혔던 경우: 표를 지우고 새 핀으로 다시 들어온다
      else setMessage(entryMessage(result.why, result.left))
    })
  }

  return (
    <Card screen="pin">
      <p className={styles.className}>{info.name}</p>
      <p className={styles.who} data-pin-who="">
        <span className={styles.whoNo}>{studentNoOf(sid)}</span>
        {name && <span className={styles.whoName}>{name}</span>}
      </p>
      <h1 className={styles.title}>나만 아는 핀번호를 정하세요</h1>
      <p>다음부터는 이 핀번호로 들어와요. 잊어버리면 선생님께 말씀드리세요.</p>
      <form className={styles.form} onSubmit={onSubmit} autoComplete="off">
        <label className={styles.field}>
          <span className={styles.label}>새 핀번호 (숫자 4자리, 0000은 안 돼요)</span>
          <input
            ref={firstRef}
            className={`${styles.input} ${styles.pin}`}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            autoFocus
            maxLength={4}
            placeholder="••••"
            value={first}
            disabled={busy !== null}
            data-new-pin=""
            onChange={(e) => setFirst(digits(e.target.value, 4))}
          />
        </label>
        <label className={styles.field}>
          <span className={styles.label}>한 번 더</span>
          <input
            className={`${styles.input} ${styles.pin}`}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            enterKeyHint="go"
            maxLength={4}
            placeholder="••••"
            value={second}
            disabled={busy !== null}
            data-new-pin2=""
            onChange={(e) => setSecond(digits(e.target.value, 4))}
          />
        </label>
        {message && (
          <p className={styles.error} role="alert" data-pin-message="">
            {message}
          </p>
        )}
        <button type="submit" className={styles.submit} disabled={busy !== null} data-pin-submit="">
          {busy === 'save' ? '정하는 중…' : '이 핀번호로 정하기'}
        </button>
      </form>
      <button type="button" className={styles.linkBtn} disabled={busy !== null} data-not-me="" onClick={() => run('leave', onNotMe)}>
        {busy === 'leave' ? '나가는 중…' : `내가 아니에요 (${studentNoOf(sid)}번이 아니에요)`}
      </button>
    </Card>
  )
}

function Entry({ classId }) {
  const valid = isClassId(classId)
  const { uid, problem } = useUid()
  const [info, setInfo] = useState(undefined) // undefined: 받는 중, null: 없는 반
  const [door, setDoor] = useState(undefined) // undefined: 아직 모름, null: 닫힘
  const [ticket, setTicket] = useState(undefined) // undefined: 아직 모름(읽는 중), null: 표 없음
  const [named, setNamed] = useState(null) // { sid, name }
  const [notice, setNotice] = useState('')
  const [ended, setEnded] = useState(false)
  const [stuck, setStuck] = useState(false)
  const [roomKey, setRoomKey] = useState(0)
  const seq = useRef(0) // 표를 읽는 차례. 늦게 온 앞 차례의 답은 버린다
  const doorRef = useRef(undefined)
  const timers = useRef({ retry: 0, ended: 0 })
  const lesson = useRef({ on: false, leftAt: 0, dead: false, refusals: [] })
  const board = useRef({ on: false, leftAt: 0 }) // 클래스보드에 있는가(있었는가): 표가 지워졌을 때 "수업이 열렸어요"를 보여 줄지 정한다
  const refreshRef = useRef(null) // 조금 뒤 다시 읽을 때 부를 함수 (아래 refresh)
  useEffect(() => {
    const held = timers.current
    return () => {
      window.clearTimeout(held.retry)
      window.clearTimeout(held.ended)
    }
  }, [])

  // 반 이름과 학번 앞자리
  useEffect(() => {
    if (!uid || !valid) return undefined
    let cancelled = false
    let timer = 0
    const load = () =>
      readClass(db, classId).then(
        (value) => !cancelled && setInfo(value),
        () => {
          if (!cancelled) timer = window.setTimeout(load, RETRY_MS)
        },
      )
    load()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [uid, valid, classId])

  // 보관한 반(24장)인가를 듣는다: 선생님이 보관하면 그 순간 "닫혔어요"로 바뀌고, 되돌리면 다시 입장 화면이 된다
  const [archived, setArchived] = useState(undefined) // undefined: 아직 모름
  useEffect(() => {
    if (!uid || !valid) return undefined
    return watchValue(db, `classes/${classId}/arc`, (value) => typeof value === 'number', setArchived, () => setArchived(false))
  }, [uid, valid, classId])

  // 내 표를 다시 읽어 화면을 정한다. 돌려주는 값: 'in'(수업) | 'pin'(핀 정하기) | 'out'(표 없음) | 'unknown'(읽지 못했거나 더 새 차례가 있다)
  const refresh = useCallback(async () => {
    if (!uid) return 'unknown'
    seq.current += 1
    const turn = seq.current
    window.clearTimeout(timers.current.retry)
    const readOnce = () => readTicket(db, classId, uid).catch(() => undefined)
    let next = await readOnce()
    // "자리가 내 것이 아니다"는 자리를 읽지 못했을 때(순간 끊김)에도 나온다. 그대로 믿으면 멀쩡한 학생을 내보내게 되므로,
    // 연결되어 있는 것을 확인하고 한 번 더 읽어서 그래도 같을 때만 밀려난 것으로 친다
    if (next && next.alive && !next.holding) next = (await waitConnected(db, 2000)) ? await readOnce() : undefined
    if (turn !== seq.current) return 'unknown'
    if (next === undefined) {
      // 읽지 못했다(끊김). 다시 연결될 때도 읽지만, 조금 뒤에 한 번 더 해 본다
      timers.current.retry = window.setTimeout(() => doorRef.current !== undefined && refreshRef.current?.(), RETRY_MS)
      return 'unknown'
    }
    if (next && !(next.alive && next.holding)) {
      // 힘이 없는 표: 자리가 넘어갔거나(밀려남) 어제의 표다. 지우고 입장 화면으로 간다(지워야 새로고침할 때마다 같은 말이 나오지 않는다)
      if (next.alive) setNotice(PUSHED_OUT)
      await leave(db, classId, uid)
      if (turn !== seq.current) return 'unknown'
      next = null
    }
    const result = !next ? 'out' : next.d ? 'pin' : 'in'
    // 클래스보드를 보던 중에 표가 지워졌고 지금 수업이 열려 있다: 선생님이 수업을 열었다
    if (result === 'out' && doorRef.current && (board.current.on || Date.now() - board.current.leftAt < 4000)) setNotice(OPENED)
    const state = lesson.current
    if (result !== 'in') {
      state.dead = false
    } else if (state.dead) {
      // 표는 그대로인데 수업 화면이 읽기를 거절당했다(잠깐의 어긋남). 몇 번까지는 수업 화면을 새로 띄워 본다
      state.dead = false
      const now = Date.now()
      state.refusals = [...state.refusals.filter((at) => now - at < 20000), now]
      if (state.refusals.length >= 3) setStuck(true)
      else setRoomKey((key) => key + 1)
    }
    setTicket(next)
    return result
  }, [classId, uid])
  useEffect(() => {
    refreshRef.current = refresh
  }, [refresh])

  // 열린 수업을 듣는다. 열리거나 닫히거나 다른 수업으로 바뀌면 표를 처음부터 다시 본다
  useEffect(() => {
    if (!uid || !valid) return undefined
    let cancelled = false
    let stop = () => {}
    let timer = 0
    const onDoor = (next) => {
      const before = doorRef.current
      if (before !== undefined && (before?.room ?? null) === (next?.room ?? null) && (before?.at ?? 0) === (next?.at ?? 0)) return
      doorRef.current = next
      seq.current += 1 // 앞에 읽던 표의 답은 버린다
      lesson.current.dead = false
      setDoor(next)
      setTicket(undefined)
      setStuck(false)
      // 수업이 없어도 표를 읽는다(20.2: 들어오면 클래스보드)
      refresh()
      if (!next && (lesson.current.on || Date.now() - lesson.current.leftAt < 4000)) {
        // 수업 중에 닫혔다: 잠깐 알려 준 뒤 입장 화면으로 간다
        setEnded(true)
        window.clearTimeout(timers.current.ended)
        timers.current.ended = window.setTimeout(() => setEnded(false), ENDED_MS)
      }
    }
    const attach = () => {
      stop = watchDoor(db, classId, onDoor, () => {
        // 듣기가 끊기면 다시 건다
        if (!cancelled) timer = window.setTimeout(attach, RETRY_MS)
      })
    }
    attach()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      stop()
    }
  }, [uid, valid, classId, refresh])

  // 화면이 다시 보일 때와 다시 연결됐을 때 표를 다시 읽는다 (그 사이 밀려났거나, 끊긴 동안 보낸 입장이 뒤늦게 됐을 수 있다)
  useEffect(() => {
    if (!uid || !valid) return undefined
    let first = true
    const again = () => {
      if (doorRef.current !== undefined) refresh()
    }
    const stop = watchValue(
      db,
      '.info/connected',
      (value) => value === true,
      (connected) => {
        if (!connected) return
        if (first) first = false // 처음 연결됐을 때는 위의 듣개가 읽는다
        else again()
      },
    )
    const onVisible = () => {
      if (document.visibilityState === 'visible') again()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [uid, valid, refresh])

  // 내 이름 (자리를 쥐고 있을 때만 읽을 수 있다)
  const sid = ticket?.sid ?? null
  useEffect(() => {
    if (!sid) return undefined
    let cancelled = false
    readName(db, classId, sid).then((name) => !cancelled && setNamed({ sid, name }))
    return () => {
      cancelled = true
    }
  }, [classId, sid])
  const name = named && named.sid === sid ? named.name : null

  let screen
  if (problem) screen = 'problem'
  else if (!valid || info === null) screen = 'no-class'
  else if (!uid || info === undefined || door === undefined || archived === undefined) screen = 'loading'
  else if (archived) screen = 'archived'
  else if (ended) screen = 'ended'
  else if (ticket === undefined) screen = 'checking'
  else if (ticket === null) screen = 'entry'
  else if (ticket.d) screen = 'pin'
  else if (door === null) screen = 'board'
  else if (stuck) screen = 'stuck'
  else screen = 'lesson'

  // 수업 화면에 있는가(있었는가)를 적어 둔다: 수업이 닫힐 때 "수업이 끝났어요"를 보여 줄지 정하는 데 쓴다
  useEffect(() => {
    const state = lesson.current
    if (state.on && screen !== 'lesson') state.leftAt = Date.now()
    state.on = screen === 'lesson'
    if (board.current.on && screen !== 'board') board.current.leftAt = Date.now()
    board.current.on = screen === 'board'
  })
  // 입장 화면과 클래스보드는 오래 가려져 있으면 서버 연결을 끊는다. 수업 화면에서는 끊지 않는다
  useSleepWhenHidden(screen === 'entry' || screen === 'board' || screen === 'archived')

  // 표는 오늘 새벽 4시(한국 시각)에 힘을 잃는다. DB가 바뀌지 않아 아무 알림이 없으므로, 클래스보드·수업 화면에서는 그 시각이 지나면 표를 다시 읽는다
  // (힘을 잃었으면 refresh가 표를 지우고 입장 화면으로 보낸다)
  const holding = screen === 'board' || screen === 'lesson'
  useEffect(() => {
    if (!holding) return undefined
    let cancelled = false
    let timer = 0
    const check = async () => {
      const result = await refreshRef.current?.()
      // 아직 살아 있다(기기 시계가 서버보다 빠르다): 조금 뒤 다시
      if (!cancelled && result === 'in') timer = window.setTimeout(check, EXPIRY_RETRY_MS)
    }
    serverNow(db).then((now) => {
      if (!cancelled) timer = window.setTimeout(check, dayStart(now) + DAY_MS + EXPIRY_SLACK_MS - now)
    })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [holding])

  const onBoardRefused = useCallback(() => {
    refresh()
  }, [refresh])
  const onRefused = useCallback(() => {
    lesson.current.dead = true
    refresh()
  }, [refresh])
  // 나가고 화면을 다시 정한다. 돌려주는 값은 refresh의 것('out'이면 나갔다)
  const leaveAnd = useCallback(
    async (text) => {
      await leave(db, classId, uid)
      setNotice(text)
      return refresh()
    },
    [classId, uid, refresh],
  )
  const onLogout = useCallback(() => leaveAnd(''), [leaveAnd])
  // 클래스보드의 [나가기]: 나갔으면 true (끊겨서 표를 지우지 못했으면 false: 화면이 알린다)
  const onBoardLeave = useCallback(async () => (await leaveAnd('').catch(() => 'unknown')) === 'out', [leaveAnd])
  const onEntered = useCallback(async () => {
    rememberClass(classId, uid)
    setNotice('')
    await refresh()
  }, [classId, uid, refresh])

  switch (screen) {
    case 'problem':
      return (
        <Card screen="problem">
          <h1 className={styles.title}>들어갈 준비를 하지 못했어요</h1>
          <p>{problem}</p>
          <button type="button" className={styles.submit} onClick={() => window.location.reload()}>
            다시 시도
          </button>
        </Card>
      )
    case 'no-class':
      return (
        <Card screen="no-class">
          <h1 className={styles.title}>반을 찾을 수 없어요</h1>
          <p>주소가 바뀌었을 수 있어요. 교실의 QR 코드를 다시 찍어 주세요.</p>
        </Card>
      )
    case 'archived':
      return (
        <Card screen="archived">
          <p className={styles.className}>{info.name}</p>
          <h1 className={styles.title}>지난 학년도의 반이라 닫혔어요</h1>
          <p>새 반은 교실의 QR 코드를 다시 찍어 들어와 주세요.</p>
          <p>지난 수업의 필기가 필요하면 선생님께 말씀드리세요.</p>
        </Card>
      )
    case 'ended':
      return (
        <Card screen="ended">
          <p className={styles.className}>{info.name}</p>
          <h1 className={styles.title} role="status">
            수업이 끝났어요
          </h1>
          <p>오늘 쓴 필기는 남아 있어요.</p>
        </Card>
      )
    case 'entry':
      return <EntryForm info={info} uid={uid} notice={notice} idle={door === null} onEntered={onEntered} />
    case 'board':
      return <StudentBoard classId={classId} className={info.name} sid={ticket.sid} uid={uid} onLeave={onBoardLeave} onRefused={onBoardRefused} />
    case 'pin':
      return <PinSetup key={ticket.sid} info={info} uid={uid} sid={ticket.sid} name={name} onDone={refresh} onNotMe={() => leaveAnd('')} onAlready={() => leaveAnd(entryMessage('already'))} />
    case 'stuck':
      return (
        <Card screen="stuck">
          <h1 className={styles.title}>수업에 들어가지 못했어요</h1>
          <p>잠시 뒤 다시 시도해 주세요. 계속 안 되면 선생님께 알려 주세요.</p>
          <button
            type="button"
            className={styles.submit}
            onClick={() => {
              lesson.current.refusals = []
              setStuck(false)
              setRoomKey((key) => key + 1)
            }}
          >
            다시 시도
          </button>
        </Card>
      )
    case 'lesson': {
      const label = `${studentNoOf(ticket.sid)}${name ? ` ${name}` : ''}`
      const loading = (
        <Card screen="lesson-loading">
          <h1 className={styles.title} role="status">
            수업에 들어가는 중…
          </h1>
        </Card>
      )
      return (
        <Suspense fallback={loading}>
          <LiveRoom key={roomKey} role="student" room={door.room} self={ticket.sid} uid={uid} exitTo="/" title={info.name} label={label} onRefused={onRefused} onLogout={onLogout} />
        </Suspense>
      )
    }
    default:
      return (
        <Card screen={screen}>
          <h1 className={styles.title} role="status">
            {screen === 'checking' ? '확인하는 중…' : '준비하는 중…'}
          </h1>
        </Card>
      )
  }
}

/** 학생 입장 화면 (/c/{반}): 입장 · 핀 정하기 · 수업 · (수업이 없으면) 클래스보드. 반이 바뀌면 처음부터 다시 한다 */
export default function EntryPage() {
  const { classId = '' } = useParams()
  return <Entry key={classId} classId={classId} />
}
