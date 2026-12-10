// 모둠 수업 화면들이 같이 쓰는 듣기 (docs/board-design.md 22.3, 22.5).
// 학생 화면에도 들어가므로 작게 둔다: 모둠 수업 하나 듣기, 서버 시각, 지난 시간.
import { useEffect, useMemo, useState } from 'react'
import { watchActivity } from '../../../lib/groups.js'
import { db } from '../../../lib/firebase.js'
import { watchValue } from '../../../lib/rooms.js'

const NONE = []

/**
 * 모둠 수업 하나를 듣는다.
 * @param {string} room 방
 * @param {string | null} act 모둠 수업 자료의 키 (없으면 듣지 않는다)
 * @returns {{ activity: object | null | undefined, error: Error | null }} activity: undefined면 아직 모름, null이면 아직 만들지 않음.
 *   error: 듣기가 거절됐다(옛 보안 규칙 등)
 */
export function useActivity(room, act) {
  const [state, setState] = useState({ key: null, activity: undefined, error: null })
  const key = act ? `${room}/${act}` : null
  useEffect(() => {
    if (!act) return undefined
    let stop = () => {}
    try {
      stop = watchActivity(
        db,
        room,
        act,
        (activity) => setState({ key: `${room}/${act}`, activity, error: null }),
        (error) => setState({ key: `${room}/${act}`, activity: null, error }),
      )
    } catch (error) {
      queueMicrotask(() => setState({ key: `${room}/${act}`, activity: null, error }))
    }
    return () => stop()
  }, [room, act])
  // 듣는 자료가 바뀐 직후에는 앞 자료의 값을 보이지 않는다
  if (!key || state.key !== key) return { activity: undefined, error: null }
  return { activity: state.activity, error: state.error }
}

/**
 * 여러 모둠 수업의 모둠 수와 상태 (자료 목록의 카드에 쓴다).
 * @param {string} room
 * @param {string[]} acts 모둠 수업 자료의 키들
 * @returns {{ [act: string]: { n: number, state: 'ready' | 'run' | 'done' } }} 아직 모르거나 만들지 않은 자료는 없다
 */
export function useGroupInfos(room, acts) {
  const [infos, setInfos] = useState({})
  const joined = (acts ?? NONE).join(',')
  useEffect(() => {
    const list = joined ? joined.split(',') : []
    const stops = []
    for (const act of list) {
      try {
        stops.push(
          watchActivity(
            db,
            room,
            act,
            (activity) =>
              setInfos((old) => {
                const next = { ...old }
                if (activity?.cfg) next[act] = { n: activity.cfg.n, state: activity.state }
                else delete next[act]
                return next
              }),
            () => {}, // 옛 규칙이면 카드에 모둠 수만 빠진다
          ),
        )
      } catch {
        // 키 모양이 틀린 자료는 건너뛴다
      }
    }
    return () => {
      for (const stop of stops) stop()
    }
  }, [room, joined])
  return useMemo(() => {
    const out = {}
    for (const act of joined ? joined.split(',') : []) if (infos[act]) out[act] = infos[act]
    return out
  }, [infos, joined])
}

let offsetValue = 0
let offsetStop = null
let offsetUsers = 0
const offsetSubs = new Set()

/**
 * 서버 시각과 이 기기 시각의 차이(ms)를 듣는다. 여러 화면이 하나의 듣기를 같이 쓴다.
 * @returns {number}
 */
export function useServerOffset() {
  const [offset, setOffset] = useState(offsetValue)
  useEffect(() => {
    offsetSubs.add(setOffset)
    offsetUsers += 1
    if (!offsetStop) {
      offsetStop = watchValue(
        db,
        '.info/serverTimeOffset',
        (value) => Number(value) || 0,
        (value) => {
          offsetValue = value
          for (const fn of offsetSubs) fn(value)
        },
        () => {},
      )
    }
    return () => {
      offsetSubs.delete(setOffset)
      offsetUsers -= 1
      if (offsetUsers === 0 && offsetStop) {
        offsetStop()
        offsetStop = null
      }
    }
  }, [])
  return offset
}

/**
 * 시작한 뒤 지난 시간 "mm:ss" (1시간이 넘으면 "h:mm:ss"). 1초마다 바뀐다.
 * @param {number | null} t0 시작한 서버 시각 (없으면 '00:00')
 * @returns {string}
 */
export function useElapsed(t0) {
  const offset = useServerOffset()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (typeof t0 !== 'number') return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [t0])
  if (typeof t0 !== 'number') return '00:00'
  const total = Math.max(0, Math.floor((now + offset - t0) / 1000))
  const two = (v) => String(v).padStart(2, '0')
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`
}

/**
 * 학생 키에서 번호를 꺼낸다 ("u10808" → "8번"). 게스트가 명단을 읽지 못할 때 이름 대신 쓴다.
 * @param {string} sid
 * @returns {string}
 */
export function numberLabel(sid) {
  const no = Number(String(sid).slice(-2))
  return Number.isFinite(no) && no > 0 ? `${no}번` : '학생'
}
