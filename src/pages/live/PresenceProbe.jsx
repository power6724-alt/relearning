import { useEffect, useState } from 'react'
import { isSplitWindow, watchAway } from '../../lib/away.js'
import { db } from '../../lib/firebase.js'
import { watchValue } from '../../lib/rooms.js'

// 학생 수업 화면의 점검 표시 (주소 끝에 ?debug=1). 2026-12-03 화면 나눔에서 빨간 점이 켜지지 않아 실제 화면에서 재려고 넣었다.
// 보이는 것: 지금 브라우저가 알려 주는 상태(보임/숨김, 포커스, 창·기기 크기), 앱의 "화면 벗어남" 판정, 서버에 적힌 내 접속 기록(벗어남, 몇 초 전에 적었나),
// 그리고 이 값들이 바뀐 때의 기록. 다른 사람에게는 보이지 않는다(그 기기에서만).

const pad = (n) => String(n).padStart(2, '0')
const clock = (ms) => {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** @param {{ room: string, who: string, uid: string }} props */
export default function PresenceProbe({ room, who, uid }) {
  const [now, setNow] = useState(() => Date.now())
  const [verdict, setVerdict] = useState(false)
  const [entry, setEntry] = useState(undefined)
  const [offset, setOffset] = useState(0)
  const [log, setLog] = useState([])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    const away = watchAway((out) => {
      setVerdict(out)
      setLog((old) => [`${clock(Date.now())} 판정 → ${out ? '벗어남' : '돌아옴'}`, ...old].slice(0, 12))
    })
    const stopOffset = watchValue(db, '.info/serverTimeOffset', (v) => Number(v) || 0, setOffset, () => {})
    let lastText = ''
    const describe = (v) => (v === null ? '없음(미접속)' : `벗어남=${v?.away ? '예' : '아니요'}`)
    const stopEntry = watchValue(
      db,
      `presence/${room}/${who}/${uid}`,
      (v) => v,
      (v) => {
        setEntry(v)
        // 4초마다 시각만 새로 적히므로, 벗어남 값이 바뀔 때만 기록에 남긴다
        const text = describe(v)
        if (text === lastText) return
        lastText = text
        setLog((old) => [`${clock(Date.now())} 서버 기록 → ${text}`, ...old].slice(0, 12))
      },
      () => setEntry('읽기 거절'),
    )
    const onEvent = (e) => setLog((old) => [`${clock(Date.now())} ${e.type} → ${document.hidden ? '숨김' : '보임'}·${document.hasFocus() ? '포커스' : '포커스 없음'}`, ...old].slice(0, 12))
    const docEvents = ['visibilitychange', 'freeze', 'resume']
    const winEvents = ['blur', 'focus', 'pagehide', 'pageshow']
    // 누른 곳도 적는다 (유튜브 쪽을 누르면 이 화면에는 아무것도 오지 않는지 보려고)
    const onTouch = () => setLog((old) => [`${clock(Date.now())} 이 화면을 누름`, ...old].slice(0, 12))
    window.addEventListener('pointerdown', onTouch, true)
    for (const type of docEvents) document.addEventListener(type, onEvent)
    for (const type of winEvents) window.addEventListener(type, onEvent)
    return () => {
      clearInterval(timer)
      away.stop()
      stopOffset()
      stopEntry()
      for (const type of docEvents) document.removeEventListener(type, onEvent)
      for (const type of winEvents) window.removeEventListener(type, onEvent)
      window.removeEventListener('pointerdown', onTouch, true)
    }
  }, [room, who, uid])

  const entryText = entry === undefined ? '읽는 중' : entry === null ? '없음(미접속)' : typeof entry === 'string' ? entry : `벗어남=${entry.away ? '예' : '아니요'}`

  const age = entry && typeof entry === 'object' && Number(entry.at) ? Math.round((now + offset - Number(entry.at)) / 1000) : null
  const s = window.screen || {}
  // 판정의 재료 (2026-12-07 아이패드 사파리: 들어온 지 몇 초 만에 빨간불이 된다고 해서 까닭을 가리려고)
  const split = isSplitWindow(window, document)
  const focusTag = document.activeElement?.tagName ?? '없음'
  return (
    <div
      data-presence-probe=""
      style={{ position: 'fixed', left: 8, bottom: 8, zIndex: 50, maxWidth: 340, padding: '8px 10px', borderRadius: 8, background: 'rgba(17,24,39,0.88)', color: '#fff', font: '12px/1.45 monospace', pointerEvents: 'none', whiteSpace: 'pre-wrap' }}
    >
      {`점검 ${clock(now)}
화면 ${document.hidden ? '숨김' : '보임'} · ${document.hasFocus() ? '포커스' : '포커스 없음'}
창 ${window.innerWidth}×${window.innerHeight} / 기기 ${s.width ?? '?'}×${s.height ?? '?'} (${s.availWidth ?? '?'}×${s.availHeight ?? '?'})
방향 ${s.orientation?.type ?? '모름'} · 화면 나눔 ${split ? '예' : '아니요'} · 선택된 칸 ${focusTag}
앱 판정 ${verdict ? '벗어남(빨강)' : '보는 중(초록)'}
서버 기록 ${entryText}${age !== null ? ` · ${age}초 전` : ''}
—
${log.join('\n')}`}
    </div>
  )
}
