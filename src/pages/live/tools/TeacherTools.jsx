import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { playBell, primeSound } from '../../../lib/chime.js'
import { guestWho } from '../../../lib/codes.js'
import { db } from '../../../lib/firebase.js'
import { isDenied } from '../../../lib/rooms.js'
import { MAX_CARDS, draw, formatOpen, formatPick, parseOpen, parsePick, parseTimer, parseWatch, poolOf, shuffled, writeTools } from '../../../lib/tools.js'
import liveStyles from '../live.module.css'
import { BellWindow, TimerWindow, WatchWindow } from './ClockWindows.jsx'
import PickSetup from './PickSetup.jsx'
import PickStage from './PickStage.jsx'
import { useServerNow, useTool } from './hooks.js'
import styles from './tools.module.css'

// 선생님의 수업 도구 (docs/board-design.md 23장): 위 막대의 ⋯ 단추와 메뉴, 타이머·초시계·집중벨 창, 뽑기·섞기.
// 창의 모습은 DB의 값(live/{방}/timer·watch·bell·pick)으로 정한다: 새로고침하거나 다른 기기가 이어 받아도 가던 시계가 그대로 보인다.
// 창은 모두 body에 바로 붙인다(판서 화면의 단추 스타일을 받지 않고, 위 막대에 잘리지 않게).

const MSG_RULES = '수업 도구를 쓰려면 보안 규칙을 새로 게시해야 해요.'
const MSG_FAILED = '수업 도구를 켜지 못했어요. 잠시 뒤 다시 시도해 주세요.'
const MENU = [
  [
    ['timer', '타이머'],
    ['watch', '초시계'],
    ['bell', '집중벨'],
  ],
  [
    ['pick', '학생 뽑기'],
    ['mix', '학생 섞기'],
  ],
]
const START = { off: [], count: 1, repeat: false, used: [] }
const keyList = (value) => (Array.isArray(value) ? value.filter((x) => typeof x === 'string').slice(-400) : [])

/** 뽑기 설정과 뽑은 기록: 이 탭에 방마다 남긴다(새로고침해도 이어진다). 이름은 넣지 않고 키(번호)만 */
function usePickMemory(room) {
  const key = `relearning:pick:${room}`
  const [memory, setMemory] = useState(() => {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(key) ?? 'null')
      if (!saved || typeof saved !== 'object') return START
      const count = Number.isInteger(saved.count) && saved.count >= 1 && saved.count <= MAX_CARDS ? saved.count : 1
      return { off: keyList(saved.off), count, repeat: saved.repeat === true, used: keyList(saved.used) }
    } catch {
      return START
    }
  })
  useEffect(() => {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(memory))
    } catch {
      // 저장할 수 없는 브라우저에서는 이 화면이 떠 있는 동안만 기억한다
    }
  }, [key, memory])
  return [memory, setMemory]
}

/** 뽑을 수 있는 사람: 명단의 학생(번호순)과 지금 접속한 게스트 */
function usePeople(data) {
  const { students, guests } = data
  return useMemo(
    () => [
      ...students.map((s) => ({ key: s.sid, label: `${s.no ? `${s.no}번` : s.studentNo} ${s.name}`, online: s.state !== 'off' })),
      ...guests.filter((g) => g.state !== 'off').map((g) => ({ key: guestWho(g.uid), label: g.name, online: true })),
    ],
    [students, guests],
  )
}

/**
 * @param {{ room: string, data: object, onError: (message: string) => void }} props data: useLessonData의 값(명단·접속)
 */
export default function TeacherTools({ room, data, onError }) {
  const timer = useTool(room, 'timer', parseTimer)
  const watch = useTool(room, 'watch', parseWatch)
  const bell = useTool(room, 'bell')
  const show = useTool(room, 'pick', parsePick)
  const openText = useTool(room, 'open')
  const now = useServerNow()
  const people = usePeople(data)
  const [memory, setMemory] = usePickMemory(room)
  const [menu, setMenu] = useState(null) // 메뉴 자리 { right, top }
  const [windows, setWindows] = useState({ timer: false, watch: false, bell: false })
  const [setup, setSetup] = useState(null) // 'pick' | 'mix'
  const [busy, setBusy] = useState(false)
  const buttonRef = useRef(null)

  const write = useCallback(
    (values) =>
      writeTools(db, room, values).catch((error) => {
        onError(isDenied(error) ? MSG_RULES : MSG_FAILED)
        throw error
      }),
    [room, onError],
  )
  const send = useCallback((values) => void write(values).catch(() => {}), [write])

  // ── ⋯ 메뉴 ──
  const toggleMenu = () => {
    if (menu) {
      setMenu(null)
      return
    }
    const box = buttonRef.current.getBoundingClientRect()
    setMenu({ right: Math.max(8, window.innerWidth - box.right), top: box.bottom + 6 })
  }
  const menuOpen = Boolean(menu)
  useEffect(() => {
    if (!menuOpen) return undefined
    const close = () => setMenu(null)
    const onDown = (e) => {
      if (!e.target.closest?.('[data-tools-menu], [data-tools-button]')) close()
    }
    const onKey = (e) => e.key === 'Escape' && close()
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
    }
  }, [menuOpen])
  const choose = (id) => {
    setMenu(null)
    if (id === 'pick' || id === 'mix') setSetup(id)
    else setWindows((old) => ({ ...old, [id]: true }))
  }
  // 리셋하면 값은 사라지지만 창은 남는다 (새로고침 뒤 DB의 값으로 뜬 창도)
  const writeClock = (id, value) => {
    setWindows((old) => ({ ...old, [id]: true }))
    send({ [id]: value })
  }
  const closeWindow = (id, value) => {
    setWindows((old) => ({ ...old, [id]: false }))
    if (value !== null) send({ [id]: null })
  }

  // ── 뽑기·섞기 ──
  const label = useMemo(() => {
    const map = new Map(people.map((p) => [p.key, p.label]))
    return (key) => map.get(key) ?? '나간 사람'
  }, [people])
  const chosen = useMemo(() => {
    const off = new Set(memory.off)
    return people.filter((p) => !off.has(p.key)).map((p) => p.key)
  }, [people, memory.off])
  const pool = useMemo(() => poolOf(chosen, memory.used, memory.repeat), [chosen, memory.used, memory.repeat])
  const countNow = memory.repeat ? memory.count : Math.min(memory.count, pool.length)

  // 설정의 [시작하기]: 뽑기는 물음표 카드부터 함께 보고(그다음 [시작하기]에서 뽑는다), 섞기는 바로 섞는다
  const openPick = () => {
    if (pool.length === 0) return
    send({ pick: formatPick({ kind: 'pick', count: countNow, of: pool.length, before: memory.used.map(label) }), open: null })
  }
  const runPick = async () => {
    if (busy || pool.length === 0) return
    const keys = draw(pool, countNow, memory.repeat)
    const before = memory.used
    setBusy(true)
    setTimeout(() => setBusy(false), 600) // 두 번 눌러 두 번 뽑히지 않게
    setMemory((old) => ({ ...old, used: [...before, ...keys] }))
    try {
      await write({ pick: formatPick({ kind: 'pick', count: keys.length, of: pool.length, before: before.map(label), names: keys.map(label), at: now() }), open: null })
    } catch {
      setMemory((old) => ({ ...old, used: before })) // 보여 주지 못한 뽑기는 기록하지 않는다
    }
  }
  const runMix = () => {
    const names = shuffled(chosen).slice(0, MAX_CARDS).map(label)
    if (names.length > 0) send({ pick: formatPick({ kind: 'mix', names, at: now() }), open: formatOpen(names.map(() => false)) })
  }
  const flags = useMemo(() => (show ? parseOpen(openText, show.count) : []), [openText, show])
  // 잇달아 여러 장을 지나가도 빠지지 않게, 이번 섞기에서 연 카드를 따로 모은다
  const opened = useRef({ show: null, set: new Set() })
  const openCard = (index) => {
    if (opened.current.show !== show) opened.current = { show, set: new Set(flags.flatMap((on, i) => (on ? [i] : []))) }
    const { set } = opened.current
    if (set.has(index)) return
    set.add(index)
    send({ open: formatOpen(flags.map((on, i) => on || set.has(i))) })
  }
  const hideStage = (next) => {
    setSetup(next)
    send({ pick: null, open: null })
  }
  const controls = show && {
    busy,
    left: show.kind === 'pick' && !memory.repeat ? pool.length : null,
    onStart: runPick,
    onAgain: show.kind === 'mix' ? runMix : runPick,
    onSetup: () => hideStage(show.kind),
    onClose: () => hideStage(null),
    onOpen: openCard,
    onOpenAll: () => send({ open: formatOpen(flags.map(() => true)) }),
  }

  const bellOn = typeof bell === 'number'
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`${liveStyles.barBtn} ${menuOpen || timer || watch || bellOn ? liveStyles.barOn : ''}`}
        aria-label="수업 도구"
        title="수업 도구 (타이머, 초시계, 집중벨, 학생 뽑기·섞기)"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-tools-button=""
        onClick={toggleMenu}
      >
        <svg className={liveStyles.barIcon} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="13.5" r="7.5" />
          <path d="M12 9.5v4l2.5 2M9.5 2.5h5" />
        </svg>
        <span className={liveStyles.barLabel}>수업 도구</span>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {createPortal(
        <>
          {menu && (
            <div className={styles.menu} style={menu} role="menu" aria-label="수업 도구" data-popup="" data-tools-menu="">
              <p className={styles.menuTitle}>수업 도구</p>
              {MENU.map((group) => (
                <div key={group[0][0]} className={styles.menuGroup}>
                  {group.map(([id, text]) => (
                    <button key={id} type="button" role="menuitem" className={styles.menuItem} data-tool={id} onClick={() => choose(id)}>
                      <ToolIcon id={id} />
                      {text}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
          {(windows.timer || timer) && <TimerWindow timer={timer} now={now} onWrite={(value) => writeClock('timer', value)} onClose={() => closeWindow('timer', timer)} />}
          {(windows.watch || watch) && <WatchWindow watch={watch} now={now} onWrite={(value) => writeClock('watch', value)} onClose={() => closeWindow('watch', watch)} />}
          {(windows.bell || bellOn) && (
            <BellWindow
              on={bellOn}
              onRing={() => {
                primeSound()
                playBell()
                send({ bell: true })
              }}
              onStop={() => closeWindow('bell', bell)}
              onClose={() => closeWindow('bell', null)}
            />
          )}
          {setup && !show && (
            <PickSetup
              kind={setup}
              onKind={setSetup}
              people={people}
              memory={memory}
              setMemory={setMemory}
              pool={pool}
              chosen={chosen.length}
              label={label}
              onStart={setup === 'pick' ? openPick : runMix}
              onClose={() => setSetup(null)}
            />
          )}
          {show && <PickStage show={show} open={flags} now={now} controls={controls} layer="teacher" />}
        </>,
        document.body,
      )}
    </>
  )
}

const ICONS = {
  timer: 'M7 3h10M7 21h10M8 3c0 5 8 5 8 9s-8 4-8 9M16 3c0 5-8 5-8 9s8 4 8 9',
  watch: 'M12 21a8 8 0 100-16 8 8 0 000 16zM12 9v4l2.5 2M9.5 2.5h5M12 2.5V5',
  bell: 'M6 16v-5a6 6 0 0112 0v5l1.5 2h-15zM10 21h4M12 3v2',
  pick: 'M4 11h16v9H4zM8 11V4h8v7M10.5 7.5l1.2 1.2 2-2.2',
  mix: 'M3 7h3c5 0 7 10 12 10h3M3 17h3c2 0 3.5-1.6 4.700-3.5M13.3 10.5C14.5 8.600 16 7 18 7h3M18.5 4.5L21 7l-2.5 2.5M18.5 14.5L21 17l-2.5 2.5',
}

function ToolIcon({ id }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[id]} />
    </svg>
  )
}
