// 지난 수업 목록 (docs/board-design.md 20.3). 학생은 lessons·mine을 읽지 못하므로 반마다 작은 목록을 둔다:
//   past/{반}/{방} = JSON 글자열 2000자 이하 {"t":수업명,"no":차시(없을 수 있다),"at":연 시각(ms),"end":끝낸 시각?,"topic":학습주제?}
// 수업 열기·끝내기·방 지우기·반 지우기(rooms.js, classes.js)가 같은 쓰기 안에서 이 줄을 쓰고 지운다.
// 이 기능 전에 연 방은 선생님이 클래스보드를 열 때 backfillPast로 채운다.
// 여기서 쓰는 경로와 값은 보안 규칙(rules/build.mjs의 past)과 짝이 맞아야 한다.
import { get, onValue, ref, runTransaction } from 'firebase/database'
import { isClassId, isRoomCode } from './codes.js'
import { parseInfo } from './lessons.js'

/** 한 줄의 최대 길이 (규칙과 같다) */
const MAX_LINE = 2000
/** 빈 수업(차시 없이 연 수업)의 이름 */
const BLANK_TITLE = '수업'

const isTime = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0
const str = (value) => (typeof value === 'string' ? value : '')

/**
 * 지난 수업 한 줄을 만든다. 2000자를 넘으면 학습주제, 그다음 수업명의 끝을 줄인다.
 * @param {{ title: string, no?: number | null, at: number, end?: number | null, topic?: string }} line
 *   title: 수업명(비어 있으면 '수업'), no: 차시 번호(1~999, 없으면 null), at: 연 시각(ms), end: 끝낸 시각(ms, 없으면 null), topic: 학습주제
 * @returns {string} JSON 글자열
 */
export function formatPast({ title, no = null, at, end = null, topic = '' } = {}) {
  if (typeof title !== 'string') throw new TypeError('수업명이 올바르지 않아요.')
  if (!isTime(at)) throw new TypeError('수업 시각이 올바르지 않아요.')
  if (no !== null && no !== undefined && !(Number.isInteger(no) && no >= 1 && no <= 999)) throw new TypeError('차시 번호가 올바르지 않아요.')
  if (end !== null && end !== undefined && !isTime(end)) throw new TypeError('끝낸 시각이 올바르지 않아요.')
  if (topic !== null && topic !== undefined && typeof topic !== 'string') throw new TypeError('학습주제가 올바르지 않아요.')
  let name = title.trim() || BLANK_TITLE
  let about = str(topic).trim()
  const make = () =>
    JSON.stringify({
      t: name,
      ...(Number.isInteger(no) ? { no } : {}),
      at,
      ...(isTime(end) ? { end } : {}),
      ...(about ? { topic: about } : {}),
    })
  let text = make()
  // 글자 하나가 JSON에서 여러 자(따옴표 2자, 제어 문자 6자)가 될 수 있다: 넘친 만큼의 1/6씩(적어도 한 자) 줄여 가며 맞춘다.
  // 넘친 만큼 한꺼번에 자르면 너무 많이 잘린다
  const cut = () => Math.max(1, Math.ceil((text.length - MAX_LINE) / 6))
  while (text.length > MAX_LINE && about.length > 0) {
    about = about.slice(0, Math.max(0, about.length - cut()))
    text = make()
  }
  while (text.length > MAX_LINE && name.length > 1) {
    name = name.slice(0, Math.max(1, name.length - cut()))
    text = make()
  }
  return text
}

/**
 * 지난 수업 한 줄을 읽는다.
 * @param {unknown} text past/{반}/{방}의 값
 * @returns {{ title: string, no: number | null, at: number, end: number | null, topic: string } | null} 읽을 수 없으면 null
 */
export function parsePast(text) {
  if (typeof text !== 'string') return null
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || !isTime(raw.at)) return null
  return {
    title: str(raw.t) || BLANK_TITLE,
    no: Number.isInteger(raw.no) && raw.no >= 1 ? raw.no : null,
    at: raw.at,
    end: isTime(raw.end) ? raw.end : null,
    topic: str(raw.topic),
  }
}

/**
 * 수업 정보(meta/{방}/info)로 지난 수업 한 줄을 만든다. 수업 열기가 쓴다.
 * @param {string | { title?: string, no?: number, topic?: string } | null | undefined} info info 글자열 또는 parseInfo의 결과. 없으면 빈 수업('수업')
 * @param {number} at 연 시각(ms)
 * @returns {string}
 */
export function pastLine(info, at) {
  const value = typeof info === 'string' ? parseInfo(info) : info
  const no = Number.isInteger(value?.no) && value.no >= 1 && value.no <= 999 ? value.no : null
  return formatPast({ title: str(value?.title), no, at, topic: str(value?.topic) })
}

/**
 * 그 반의 지난 수업 목록을 계속 듣는다. 선생님(반 주인)과 그 반의 학생이 읽을 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {(list: Array<{ room: string, title: string, no: number | null, at: number, end: number | null, topic: string }>) => void} fn 새것(at)부터
 * @param {(error: Error) => void} [onError] 읽기가 거절되거나 끊겼을 때(학생의 표가 지워졌을 때도 온다). 그 뒤로는 알림이 없다
 * @returns {() => void} 해제
 */
export function watchPast(db, classId, fn, onError) {
  if (!isClassId(classId)) {
    fn([])
    return () => {}
  }
  return onValue(
    ref(db, `past/${classId}`),
    (snapshot) => {
      const list = []
      for (const [room, text] of Object.entries(snapshot.val() ?? {})) {
        const line = isRoomCode(room) ? parsePast(text) : null
        if (line) list.push({ room, ...line })
      }
      list.sort((a, b) => b.at - a.at || (a.room < b.room ? -1 : a.room > b.room ? 1 : 0))
      fn(list)
    },
    (error) => onError?.(error),
  )
}

// 한 번 읽는다. 없거나 읽지 못하면 null
const read = (db, path) => get(ref(db, path)).then((snapshot) => snapshot.val(), () => null)

/**
 * 방에 남은 것(meta/{방}/info, rooms/{방}/created)으로 한 줄을 만든다. 이 기능 전에 연 방에 쓴다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {{ at?: number, end?: number | null }} [more] at: 방의 created를 읽지 못했을 때 쓸 시각, end: 끝낸 시각
 * @returns {Promise<string | null>} 시각을 알 수 없으면 null
 */
export async function roomPastLine(db, room, { at, end = null } = {}) {
  if (!isRoomCode(room)) return null
  const [info, created] = await Promise.all([read(db, `meta/${room}/info`), read(db, `rooms/${room}/created`)])
  const parsed = parseInfo(info)
  const when = isTime(created) ? created : isTime(at) ? at : parsed?.at
  if (!isTime(when)) return null
  const no = Number.isInteger(parsed?.no) && parsed.no >= 1 && parsed.no <= 999 ? parsed.no : null
  return formatPast({ title: str(parsed?.title), no, at: when, end: isTime(end) ? end : null, topic: str(parsed?.topic) })
}

/**
 * 수업을 끝낼 때 쓸 줄: 있는 줄에 끝낸 시각을 넣는다. 줄이 없으면(이 기능 전에 연 방) 방에 남은 것으로 만든다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} room
 * @param {number} end 끝낸 시각(ms)
 * @returns {Promise<string | null>} 만들 수 없으면 null
 */
export async function endedPastLine(db, classId, room, end) {
  const line = parsePast(await read(db, `past/${classId}/${room}`))
  if (line) return formatPast({ ...line, end })
  return roomPastLine(db, room, { end })
}

/**
 * 선생님이 클래스보드를 열 때: 내 수업(mine/{uid}/rooms) 가운데 이 반의 방이고 목록에 줄이 없으면 한 줄씩 쓴다.
 * 방 하나가 안 되면(지워졌거나 읽지 못했다) 건너뛴다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} classId
 * @returns {Promise<number>} 새로 쓴 줄 수
 */
export async function backfillPast(db, uid, classId) {
  if (!isClassId(classId)) return 0
  // 목록을 읽지 못했으면 아무것도 쓰지 않는다(있는 줄의 끝낸 시각을 덮어쓰지 않게)
  const both = await Promise.all([get(ref(db, `mine/${uid}/rooms`)), get(ref(db, `past/${classId}`))]).catch(() => null)
  if (!both) return 0
  const rooms = both[0].val()
  const have = both[1].val() ?? {}
  let written = 0
  for (const [room, entry] of Object.entries(rooms ?? {})) {
    if (!isRoomCode(room) || entry?.class !== classId || typeof have[room] === 'string') continue
    try {
      const line = await roomPastLine(db, room, { at: entry.created })
      if (!line) continue
      // 그 줄이 아직 없을 때만 쓴다(한 곳의 트랜잭션): 그사이 수업 끝내기(endLesson)가 쓴 줄(end)을 덮어쓰지 않게
      const result = await runTransaction(ref(db, `past/${classId}/${room}`), (current) => (current === null ? line : undefined), { applyLocally: false })
      if (result.committed) written++
    } catch {
      // 이 방은 건너뛴다(지워졌거나 남의 방이거나 끊겼다). 다음에 클래스보드를 열 때 다시 해 본다
    }
  }
  return written
}
