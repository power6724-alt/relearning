// 선생님 화면들이 같이 쓰는 훅: 내 것 목록 듣기, 반 읽기, 수업 열림·명단 듣기, 한 번에 하나만 실행하기, 확인 창, 수업 열기·끝내기.
// DB에 쓰는 일은 모두 src/lib의 함수가 한다. 여기서는 부르기만 한다.
import { useCallback, useEffect, useRef, useState } from 'react'
import { watchBooks, watchStore } from '../../lib/bookStore.js'
import { readClass, watchHolders, watchMine, watchRoster, watchTries } from '../../lib/classes.js'
import { watchDoor } from '../../lib/entry.js'
import { db } from '../../lib/firebase.js'
import { enterLesson, watchLessons, watchSettings } from '../../lib/lessons.js'
import { endLesson, openLesson } from '../../lib/rooms.js'

const RETRY_MS = 3000

/**
 * 내 설정(교시 시각, 수업 길이, 과목들)을 듣는다.
 * @param {string} uid
 * @returns {{ settings: { bells: string[], len: number, subjects: Array<{ id: string, name: string, units: string }> } | null, failed: boolean }}
 *   settings가 null이면 아직 받는 중
 */
export function useSettings(uid) {
  const [settings, setSettings] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => watchSettings(db, uid, setSettings, () => setFailed(true)), [uid])
  return { settings, failed }
}

/**
 * 내 수업 설계(차시)들을 듣는다.
 * @param {string} uid
 * @returns {{ lessons: Array<object> | null, failed: boolean }} lessons: watchLessons의 목록(차시 번호순). null이면 아직 받는 중
 */
export function useLessons(uid) {
  const [lessons, setLessons] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => watchLessons(db, uid, setLessons, () => setFailed(true)), [uid])
  return { lessons, failed }
}

/**
 * 내 교재 저장소 설정을 듣는다 (docs/board-design.md 19.5).
 * @param {string | null} uid 내 번호
 * @returns {{ key: string, url: string | null } | null | undefined} undefined: 받는 중, null: 열쇠가 아직 없음(또는 읽지 못함), url이 있으면 연결된 것
 */
export function useStore(uid) {
  const [store, setStore] = useState(undefined)
  useEffect(() => {
    if (!uid) return undefined
    return watchStore(db, uid, setStore, () => setStore(null))
  }, [uid])
  return uid ? store : undefined
}

/**
 * 내 교재 목록을 듣는다. uid가 없으면 듣지 않는다(라이브러리 창이 열려 있을 때만 듣게).
 * @param {string | null} uid 내 번호
 * @returns {{ books: Array<object> | null, failed: boolean }} books: watchBooks의 목록(새것부터). null이면 받는 중
 */
export function useBooks(uid) {
  // 누구의 목록인지 함께 적어 둔다: 창을 닫았다 다시 열면 옛 목록 대신 "받는 중"부터
  const [data, setData] = useState({ turn: null, books: null, failed: false })
  const [turn, setTurn] = useState(null)
  if (uid && turn?.uid !== uid) setTurn({ uid })
  if (!uid && turn) setTurn(null)
  useEffect(() => {
    if (!turn) return undefined
    return watchBooks(
      db,
      turn.uid,
      (books) => setData({ turn, books, failed: false }),
      () => setData({ turn, books: null, failed: true }),
    )
  }, [turn])
  const mine = turn && data.turn === turn
  return { books: mine ? data.books : null, failed: Boolean(mine && data.failed) }
}

/**
 * 지금 시각. 상태 표시("예정 · 지남")가 저절로 바뀌도록 가끔 새로 잰다.
 * @param {number} [everyMs] 다시 재는 간격
 * @returns {number} ms
 */
export function useNow(everyMs = 30000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}

/**
 * 한 번에 하나만 실행한다(두 번 눌러도 한 번만). 실행 중에는 busy에 이름이 들어 있어 버튼을 잠글 수 있다.
 * 실패하면 message에 보여 줄 말이 들어간다.
 * @returns {{ busy: string | null, message: string, setMessage: (text: string) => void, run: (key: string, fn: () => Promise<void>) => Promise<void> }}
 */
export function useBusy() {
  // 화면이 다시 그려지기 전에 잇달아 눌린 것도 막으려고 state가 아닌 ref로 잠근다
  const lock = useRef(false)
  const [busy, setBusy] = useState(null)
  const [message, setMessage] = useState('')
  const run = useCallback(async (key, fn) => {
    if (lock.current) return
    lock.current = true
    setBusy(key)
    setMessage('')
    try {
      await fn()
    } catch (error) {
      // src/lib와 화면이 던지는 오류는 우리말이라 그대로 보여 준다. 그 밖의 오류(영어)는 보여 주지 않고 콘솔에만 남긴다
      const plain = /[가-힣]/.test(error?.message ?? '')
      if (!plain) console.warn('[선생님 화면]', error)
      setMessage(plain ? error.message : '하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
    }
    lock.current = false
    setBusy(null)
  }, [])
  return { busy, message, setMessage, run }
}

/**
 * 확인 창을 띄우고 답을 기다린다. 화면에는 {confirm.props && <Confirm {...confirm.props} />}를 둔다.
 * @returns {{ ask: (options: { message: string, detail?: string, okLabel?: string, cancelLabel?: string, danger?: boolean, mustType?: string }) => Promise<boolean>, props: object | null }}
 */
export function useConfirm() {
  const [props, setProps] = useState(null)
  const ask = useCallback(
    (options) =>
      new Promise((resolve) => {
        const answer = (yes) => {
          setProps(null)
          resolve(yes)
        }
        setProps({ ...options, onOk: () => answer(true), onCancel: () => answer(false) })
      }),
    [],
  )
  return { ask, props }
}

/**
 * 내 것(입장 코드, 반 ID들, 수업 목록)을 듣는다.
 * @param {string} uid
 * @returns {{ mine: { join: string | null, classes: string[], rooms: Array<{ room: string, class: string | null, created: number }> } | null, failed: boolean }}
 *   mine이 null이면 아직 받는 중
 */
export function useMine(uid) {
  const [mine, setMine] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => watchMine(db, uid, setMine, () => setFailed(true)), [uid])
  return { mine, failed }
}

/**
 * 반들의 이름·앞자리·순서를 읽는다(반 이름은 바뀌지 않으므로 한 번만 읽는다. 실패하면 조금 뒤 다시 읽는다).
 * @param {string[]} ids 반 ID들
 * @returns {{ [id: string]: { id: string, owner: string, name: string, p: string, o: number } | null }} 아직 못 읽은 반은 들어 있지 않다
 */
export function useClassInfos(ids) {
  const key = ids.join(',')
  const [infos, setInfos] = useState({})
  useEffect(() => {
    let cancelled = false
    const timers = []
    const load = (id) =>
      readClass(db, id).then(
        (info) => {
          if (!cancelled) setInfos((old) => ({ ...old, [id]: info }))
        },
        () => {
          if (!cancelled) timers.push(setTimeout(() => load(id), RETRY_MS))
        },
      )
    for (const id of key ? key.split(',') : []) load(id)
    return () => {
      cancelled = true
      timers.forEach(clearTimeout)
    }
  }, [key])
  return infos
}

// 여러 반의 같은 자리를 한꺼번에 듣는다. 돌려주는 값: { [반]: 값 } (아직 못 받은 반은 들어 있지 않다)
function useWatchMap(ids, watch) {
  const key = ids.join(',')
  const [map, setMap] = useState({})
  useEffect(() => {
    const stops = (key ? key.split(',') : []).map((id) =>
      watch(
        db,
        id,
        (value) => setMap((old) => ({ ...old, [id]: value })),
        () => {}, // 반이 지워지면 듣기가 끊긴다. 목록에서 곧 사라지므로 알리지 않는다
      ),
    )
    return () => stops.forEach((stop) => stop())
  }, [key, watch])
  return map
}

/**
 * 반마다 열려 있는 수업을 듣는다.
 * @param {string[]} ids 반 ID들
 * @returns {{ [classId: string]: { room: string, at: number } | null }} 아직 못 받은 반은 들어 있지 않다(undefined)
 */
export const useDoors = (ids) => useWatchMap(ids, watchDoor)
/**
 * 반마다 명단을 듣는다.
 * @param {string[]} ids 반 ID들
 * @returns {{ [classId: string]: { [sid: string]: string } }} 이름들
 */
export const useRosters = (ids) => useWatchMap(ids, watchRoster)
/**
 * 반마다 틀린 횟수를 듣는다.
 * @param {string[]} ids 반 ID들
 * @returns {{ [classId: string]: { [sid: string]: number } }} 10이면 잠김
 */
export const useTries = (ids) => useWatchMap(ids, watchTries)
/**
 * 반마다 들어와 있는 학생(자리)을 듣는다.
 * @param {string[]} ids 반 ID들
 * @returns {{ [classId: string]: { [sid: string]: string } }} 그 학생으로 들어와 있는 브라우저의 번호
 */
export const useHolders = (ids) => useWatchMap(ids, watchHolders)

/**
 * 수업 열기·이어서 열기·끝내기 (docs/board-design.md 17.5). 내 반 화면과 반 화면이 같이 쓴다.
 * @param {{
 *   uid: string, classes: Array<{ id: string, name: string }>, doors: { [id: string]: { room: string, at: number } | null },
 *   work: ReturnType<typeof useBusy>, ask: ReturnType<typeof useConfirm>['ask'], navigate: (to: string) => void,
 * }} options
 * @returns {{ open: (classId: string, room?: string) => Promise<void>, end: (classId: string) => Promise<void>, enter: (lessonId: string, classId: string) => Promise<void> }}
 *   open: 다른 수업이 열려 있으면 먼저 묻고, 끝낸 뒤 연다. 열리면 그 수업의 선생님 화면(/t/{방})으로 간다.
 *   enter: [수업 입장](18.4) — 차시 수업을 연다(처음이면 대기 화면, 지난 방이 있으면 이어서). 묻는 것은 open과 같다
 */
export function useLessonActions({ uid, classes, doors, work, ask, navigate }) {
  // 내 다른 반에 열린 수업이 있으면 묻고 끝낸다. 계속해도 되면 true
  const closeOthers = async (classId) => {
    const target = classes.find((c) => c.id === classId)?.name ?? '이 반'
    const others = classes.filter((c) => doors[c.id] && c.id !== classId)
    if (others.length === 0) return true
    const names = others.map((c) => c.name).join(', ')
    if (!(await ask({ message: `${names} 수업이 열려 있어요.`, detail: `끝내고 ${target} 수업을 열까요? 끝내면 그 반 학생들은 모두 나가집니다. 필기는 남아요.`, okLabel: '끝내고 열기' }))) return false
    for (const other of others) await endLesson(db, other.id, doors[other.id].room)
    return true
  }
  const open = (classId, room) =>
    work.run(`open:${room ?? classId}`, async () => {
      // 한 번에 한 수업만 연다: 내 다른 반의 열린 수업, 그리고 (이어서 열 때) 이 반의 다른 열린 수업
      const others = classes.some((c) => doors[c.id] && c.id !== classId)
      const mineOpen = room && doors[classId] && doors[classId].room !== room ? doors[classId] : null
      if (others) {
        if (!(await closeOthers(classId))) return
      } else if (mineOpen) {
        if (!(await ask({ message: '이 반에 열려 있는 수업이 있어요.', detail: '그 수업을 끝내고 이 수업을 이어서 열까요? 학생들은 다시 들어와야 해요.', okLabel: '끝내고 열기' }))) return
      }
      if (mineOpen) await endLesson(db, classId, mineOpen.room)
      const result = await openLesson(db, uid, classId, room)
      navigate(`/t/${result.room}`)
    })
  const enter = (lessonId, classId) =>
    work.run(`enter:${lessonId}:${classId}`, async () => {
      if (!(await closeOthers(classId))) return
      let result = await enterLesson(db, uid, lessonId, classId)
      if (!result.opened) {
        // 이 반에 다른 수업(빈 수업이나 다른 차시)이 열려 있다: 묻고, 끝낸 뒤 다시 연다
        if (!(await ask({ message: '이 반에 열려 있는 수업이 있어요.', detail: '그 수업을 끝내고 이 차시 수업을 열까요? 학생들은 다시 들어와야 해요.', okLabel: '끝내고 열기' }))) return
        await endLesson(db, classId, result.room)
        result = await enterLesson(db, uid, lessonId, classId)
        if (!result.opened) throw new Error('수업을 열지 못했어요. 잠시 뒤 다시 시도해 주세요.')
      }
      navigate(`/t/${result.room}`)
    })
  const end = (classId) =>
    work.run(`end:${classId}`, async () => {
      if (!(await ask({ message: '수업을 끝낼까요?', detail: '학생들이 모두 나가집니다. 필기는 남아요.', okLabel: '수업 끝내기', danger: true }))) return
      await endLesson(db, classId, doors[classId]?.room)
    })
  return { open, end, enter }
}
