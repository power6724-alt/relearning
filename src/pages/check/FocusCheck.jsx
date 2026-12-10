import { useEffect, useState } from 'react'
import { clockTime } from '../../lib/format.js'
import CheckCard from './CheckCard.jsx'
import StatusPill from './StatusPill.jsx'
import styles from './check.module.css'

// 화면 이탈 감지 점검.
// 학생이 수업 창을 맨 앞에 두지 않으면 접속 현황에 빨간불을 켠다.
// 브라우저가 알려 주는 두 가지 신호가 갤럭시탭에서 어떻게 오는지 미리 확인한다.
//  - 화면 숨김(visibilitychange): 다른 앱이나 홈 화면으로 나갔을 때
//  - 포커스 잃음(blur): 분할 화면에서 옆 앱을 눌렀을 때처럼, 보이긴 하지만 다른 곳을 쓰고 있을 때

const MAX_LOG = 16

// ── 1초마다 기록 ──────────────────────────────────────────────────────────
// 알림(visibilitychange·blur)만으로는 삼성 인터넷이 뒤로 간 탭을 어떻게 다루는지 알 수 없었다(2026-12-02).
// 그래서 알림과 상관없이 1초마다 네 가지를 적는다: 보임/숨김, 포커스, 타이머가 돈 횟수, 화면을 그린 횟수.
//  - 타이머 기록이 비면: 그 동안 탭이 멈춰 있었다(얼었다)
//  - 타이머는 도는데 그리기가 0이면: 탭은 돌고 있지만 화면에 그려지지 않는다(뒤에 있다)
//  - 둘 다 그대로면: 브라우저가 뒤로 간 탭을 앞에 있는 것처럼 다룬다
const TICK_MS = 250
const KEEP_SECONDS = 240
const SHOW_ROWS = 14

const pad2 = (n) => String(n).padStart(2, '0')
const clock = (s) => {
  const d = new Date(s * 1000)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}
const frameBucket = (n) => (n === 0 ? 0 : n <= 20 ? 1 : 2)

/** 초 단위 기록을 같은 상태끼리 묶는다. 기록이 빈 구간은 "멈춤" 줄로 넣는다 */
function mergeSeconds(seconds) {
  const rows = []
  let prev = null
  for (const item of seconds) {
    if (prev && item.s > prev.to + 1) {
      rows.push({ from: prev.to + 1, to: item.s - 1, gap: true })
      prev = null
    }
    const key = `${item.visible}|${item.focus}|${frameBucket(item.frames)}|${item.ticks >= 3}`
    if (prev && !prev.gap && prev.key === key) {
      prev.to = item.s
      prev.ticks += item.ticks
      prev.frames += item.frames
    } else {
      prev = { from: item.s, to: item.s, key, visible: item.visible, focus: item.focus, ticks: item.ticks, frames: item.frames }
      rows.push(prev)
    }
  }
  return rows
}

function Timeline() {
  const [rows, setRows] = useState([])
  useEffect(() => {
    let frames = 0
    let ticks = 0
    let raf = 0
    const loop = () => {
      frames += 1
      raf = window.requestAnimationFrame(loop)
    }
    raf = window.requestAnimationFrame(loop)
    let second = Math.floor(Date.now() / 1000)
    const seconds = []
    const timer = window.setInterval(() => {
      const s = Math.floor(Date.now() / 1000)
      if (s !== second) {
        // 지난 1초를 닫는다. 이 줄이 실행됐다는 것은 타이머가 살아 있다는 뜻이다(멈춰 있었으면 그 구간은 통째로 빈다)
        seconds.push({ s: second, visible: document.visibilityState === 'visible', focus: document.hasFocus(), ticks, frames })
        if (seconds.length > KEEP_SECONDS) seconds.shift()
        second = s
        ticks = 0
        frames = 0
        setRows(mergeSeconds(seconds))
      }
      ticks += 1
    }, TICK_MS)
    return () => {
      window.clearInterval(timer)
      window.cancelAnimationFrame(raf)
    }
  }, [])

  const shown = rows.slice(-SHOW_ROWS).reverse()
  return (
    <div className={styles.subsection}>
      <h3 className={styles.subTitle}>1초마다 기록 (알림과 상관없이)</h3>
      {shown.length === 0 ? (
        <p className={styles.hint}>기록하는 중…</p>
      ) : (
        <ul className={styles.log} data-focus-timeline="">
          {shown.map((row) => {
            const length = row.to - row.from + 1
            return (
              <li key={row.from}>
                <span className={styles.logTime}>
                  {clock(row.from)}
                  {length > 1 ? `~${clock(row.to).slice(3)}` : ''}
                </span>{' '}
                ({length}초){' '}
                {row.gap
                  ? '멈춤: 기록 없음'
                  : `${row.visible ? '보임' : '숨김'} · ${row.focus ? '포커스' : '포커스 없음'} · 타이머 ${Math.round(row.ticks / length)}/초 · 그리기 ${Math.round(row.frames / length)}/초`}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default function FocusCheck() {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  const [focused, setFocused] = useState(() => document.hasFocus())
  const [counts, setCounts] = useState({ hidden: 0, blur: 0 })
  const [log, setLog] = useState([])

  useEffect(() => {
    let serial = 0
    const add = (text) => setLog((items) => [{ at: new Date(), text, n: ++serial }, ...items].slice(0, MAX_LOG))
    const now = () => `${document.visibilityState === 'visible' ? '보임' : '숨김'}·${document.hasFocus() ? '포커스' : '포커스 없음'}`
    // 삼성 인터넷(탭 막대가 있는 태블릿 화면)은 탭을 떠날 때도 알림은 보내는데 그 순간 상태가 "보임"이라고 답했다(2026-12-02).
    // 조금 뒤에 다시 물으면 바뀌어 있는지 보려고 0.3초·1.5초 뒤의 상태도 적는다
    const timers = []
    const onVisibility = () => {
      const isVisible = document.visibilityState === 'visible'
      setVisible(isVisible)
      if (!isVisible) setCounts((c) => ({ ...c, hidden: c.hidden + 1 }))
      add(`화면 알림 → ${now()}`)
      for (const ms of [300, 1500]) timers.push(window.setTimeout(() => {
        setVisible(document.visibilityState === 'visible')
        add(`  ${ms / 1000}초 뒤 → ${now()}`)
      }, ms))
    }
    const onPage = (event) => add(`${event.type} → ${now()}`)
    const pageEvents = ['pagehide', 'pageshow', 'freeze', 'resume']
    const onBlur = () => {
      setFocused(false)
      setCounts((c) => ({ ...c, blur: c.blur + 1 }))
      add(`포커스 잃음 → ${now()}`)
    }
    const onFocus = () => {
      setFocused(true)
      add(`포커스 돌아옴 → ${now()}`)
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    for (const type of pageEvents) (type === 'freeze' || type === 'resume' ? document : window).addEventListener(type, onPage)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      for (const type of pageEvents) (type === 'freeze' || type === 'resume' ? document : window).removeEventListener(type, onPage)
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [])

  const status =
    visible && focused ? (
      <StatusPill tone="ok">이 화면 사용 중</StatusPill>
    ) : (
      <StatusPill tone="bad">다른 곳 사용 중</StatusPill>
    )

  return (
    <CheckCard title="화면 이탈 감지" status={status}>
      <p className={styles.hint}>
        다른 앱으로 갔다가 돌아와 보세요. 분할 화면(멀티 윈도우)에서는 옆 앱을 눌러 보세요. 아래 숫자가
        올라가면 2단계의 ‘빨간불’ 기능을 정확하게 만들 수 있어요.
      </p>
      <dl className={styles.rows}>
        <dt>지금 상태</dt>
        <dd>
          {visible ? '화면 보임' : '화면 숨김'} · {focused ? '포커스 있음' : '포커스 없음'}
        </dd>
        <dt>화면 숨김</dt>
        <dd>{counts.hidden}번</dd>
        <dt>포커스 잃음</dt>
        <dd>{counts.blur}번</dd>
      </dl>
      <div className={styles.subsection}>
        <h3 className={styles.subTitle}>최근 기록</h3>
        {log.length === 0 ? (
          <p className={styles.hint}>아직 없어요.</p>
        ) : (
          <ul className={styles.log}>
            {log.map((item) => (
              <li key={item.n}>
                <span className={styles.logTime}>{clockTime(item.at)}</span> {item.text}
              </li>
            ))}
          </ul>
        )}
      </div>
      <Timeline />
    </CheckCard>
  )
}
