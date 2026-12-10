// 수업(방): 만들기, 열기·끝내기·지우기, 진행하는 교사 화면(host), 게스트 (docs/board-design.md 17.5, 차시 수업은 18.4).
// 방 하나 = 수업 한 번. 방은 수업이 끝나도 남는다(교사가 지울 때까지).
// 여기서 쓰는 경로와 값은 보안 규칙(rules/build.mjs)과 짝이 맞아야 한다. 화면은 DB에 직접 쓰지 않고 이 함수들을 부른다.
import { get, onDisconnect, onValue, ref, remove, runTransaction, serverTimestamp, set, update } from 'firebase/database'
import { CODE_CHARS, guestWho, isClassId, isRoomCode, newCode, newGuestKey } from './codes.js'
import { endedPastLine, pastLine, roomPastLine } from './past.js'
import { toolsCleared } from './tools.js'

export { isRoomCode }

// 차시 키 모양 ('l' + 7글자, 18.2). lessons.js의 isLessonId와 같다(그 파일이 이 파일을 가져다 쓰므로 여기에 따로 둔다)
const LESSON_SHAPE = new RegExp(`^l[${CODE_CHARS}]{7}$`)
const isLessonKey = (text) => typeof text === 'string' && LESSON_SHAPE.test(text)

// 방에 들어갈 때마다 "학생이 쓸 수 있는 마지막 시각"을 이만큼 뒤로 새로 쓴다 (규칙은 하루까지 받는다)
const ROOM_HOURS = 12
const WHITEBOARD_MAT = '{"k":"w","t":"화이트보드","o":1}'
const OFFLINE_MESSAGE = '인터넷에 연결되어 있지 않아요. 연결을 확인하고 다시 시도해 주세요.'
const noop = () => {}

/**
 * 새 방 코드를 만든다: 'r' + 7글자.
 * @returns {string}
 */
export function newRoomCode() {
  return newCode('r')
}

// ── 이 폴더의 모듈들이 같이 쓰는 도구 (classes.js, entry.js, presence.js) ──────────────

/**
 * 서버가 "허락되지 않음"으로 거절한 오류인가.
 * @param {unknown} error
 * @returns {boolean}
 */
export const isDenied = (error) => /permission.denied/i.test(`${error?.code ?? ''} ${error?.message ?? ''}`)

/**
 * 화면에 그대로 보여 줄 수 있는 우리말 오류를 만든다.
 * @param {string} code 'denied' | 'offline' | 'failed' | 'not-teacher' | 'bad-code' | 'bad-input'
 * @param {string} message
 * @param {unknown} [cause]
 * @returns {Error & { code: string }}
 */
export function problem(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code })
}

/**
 * SDK의 오류를 보여 줄 수 있는 우리말 오류로 바꾼다.
 * @param {unknown} error
 * @param {string} fallback 까닭을 모를 때의 말
 * @param {string} [deniedMessage] 거절됐을 때의 말
 * @returns {Error & { code: string }} code: 'denied' | 'offline' | 'failed' (이미 우리 오류면 그대로)
 */
export function friendly(error, fallback, deniedMessage) {
  if (error && typeof error.code === 'string' && /^(denied|offline|failed|not-teacher|bad-code|bad-input)$/.test(error.code)) return error
  if (isDenied(error)) return problem('denied', deniedMessage ?? fallback, error)
  if (/offline|network|disconnect|timeout/i.test(`${error?.code ?? ''} ${error?.message ?? ''}`)) return problem('offline', OFFLINE_MESSAGE, error)
  return problem('failed', fallback, error)
}

/**
 * 서버 시각에 맞춘 지금. 기기 시계가 많이 틀리면 until이 규칙(지금 + 하루 이하)에 걸리고, 표의 날짜 계산도 틀어진다.
 * 서버와의 차이는 연결된 뒤에야 알 수 있어서, 잠깐 기다려도 모르면 기기 시각을 쓴다.
 * @param {import('firebase/database').Database} db
 * @returns {Promise<number>} ms
 */
export function serverNow(db) {
  return new Promise((resolve) => {
    let done = false
    let stop = null
    const finish = (offset) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (stop) stop()
      resolve(Date.now() + offset)
    }
    const timer = setTimeout(() => finish(0), 1500)
    stop = onValue(
      ref(db, '.info/serverTimeOffset'),
      (snapshot) => finish(Number(snapshot.val()) || 0),
      () => finish(0),
    )
    if (done) stop()
  })
}

/**
 * 서버에 연결되어 있는가. 방금 연 화면은 연결이 맺어질 때까지 잠깐 기다려 준다.
 * @param {import('firebase/database').Database} db
 * @param {number} [ms] 기다리는 시간
 * @returns {Promise<boolean>}
 */
export function waitConnected(db, ms = 3000) {
  return new Promise((resolve) => {
    let done = false
    let stop = null
    const finish = (connected) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (stop) stop()
      resolve(connected)
    }
    const timer = setTimeout(() => finish(false), ms)
    stop = onValue(
      ref(db, '.info/connected'),
      (snapshot) => {
        if (snapshot.val() === true) finish(true)
      },
      () => finish(false),
    )
    if (done) stop()
  })
}

/**
 * 끊겨 있으면 쓰기를 시작하지 않는다. (끊긴 채 쓰면 SDK가 끝없이 기다렸다가, 한참 뒤 다시 연결됐을 때 보낸다.)
 * @param {import('firebase/database').Database} db
 * @returns {Promise<void>} 끊겨 있으면 code 'offline'인 오류로 거절한다
 */
export async function mustBeOnline(db) {
  if (!(await waitConnected(db))) throw problem('offline', OFFLINE_MESSAGE)
}

/**
 * 답이 오지 않는 약속을 끝없이 기다리지 않게 한다.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} [ms]
 * @returns {Promise<T>} 시간이 지나면 code 'timeout'인 오류로 거절한다
 */
export function inTime(promise, ms = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'timeout' })), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

const STUCK_MESSAGE = '연결이 끊겨서 마쳤는지 알 수 없어요. 연결을 확인한 뒤 이 화면을 새로고침해 주세요.'

/**
 * 교사의 쓰기 한 번(여러 자리를 한꺼번에). 답이 오래 오지 않으면 기다리기를 그만두고 알린다.
 * 연결을 확인한 직후에 끊기면 SDK가 이 쓰기를 붙잡고 있다가 한참 뒤 다시 연결됐을 때 보낸다(그 사이 다른 기기에서 한 일을 덮을 수 있다).
 * 붙잡힌 쓰기를 버리는 길은 화면을 새로 여는 것뿐이라, 그렇게 하라고 알린다.
 * @param {import('firebase/database').Database} db
 * @param {{ [path: string]: unknown }} updates
 * @param {number} [ms]
 * @returns {Promise<void>} 시간이 지나면 code 'offline'인 오류로 거절한다
 */
export function send(db, updates, ms = 15000) {
  return inTime(update(ref(db), updates), ms).catch((error) => {
    throw error?.code === 'timeout' ? problem('offline', STUCK_MESSAGE, error) : error
  })
}

/**
 * 한 자리의 값을 계속 듣는다.
 * @param {import('firebase/database').Database} db
 * @param {string} path
 * @param {(value: any) => any} shape 받은 값을 알릴 모양으로 바꾼다
 * @param {(value: any) => void} fn
 * @param {(error: Error) => void} [onError] 듣기가 거절되거나 끊겼을 때(권한이 사라졌을 때도 온다). 그 뒤로는 알림이 없다
 * @returns {() => void} 해제
 */
export function watchValue(db, path, shape, fn, onError) {
  return onValue(
    ref(db, path),
    (snapshot) => fn(shape(snapshot.val())),
    (error) => onError?.(error),
  )
}

const badCode = (room) => problem('bad-code', `수업 주소가 올바르지 않아요. (${String(room).slice(0, 20)})`)

// ── 방 ────────────────────────────────────────────────────

/**
 * 방을 찾는다. 들어가기 전에 한 번 부른다.
 * @param {import('firebase/database').Database} db
 * @param {string} room 방 코드
 * @returns {Promise<{ exists: boolean, owner: string | null, class: string | null }>} owner: 방을 만든 교사의 번호, class: 그 방의 반
 */
export async function lookupRoom(db, room) {
  // 모양이 틀린 코드는 서버에 묻지 않는다 (경로에 쓸 수 없는 글자가 섞여 있을 수 있다)
  if (!isRoomCode(room)) return { exists: false, owner: null, class: null }
  try {
    const snapshot = await get(ref(db, `rooms/${room}`))
    const value = snapshot.val()
    return {
      exists: snapshot.exists(),
      owner: typeof value?.owner === 'string' ? value.owner : null,
      class: typeof value?.class === 'string' ? value.class : null,
    }
  } catch (error) {
    throw friendly(error, '수업을 찾지 못했어요. 잠시 뒤 다시 시도해 주세요.', '수업을 찾을 수 없어요. 로그인이 되었는지 확인해 주세요.')
  }
}

// 방 만들기가 거절된 까닭을 찾는다 (등록 안 된 계정, 남의 반). 까닭이 없으면(코드가 겹쳤을 뿐이면) null
async function whyNotMine(db, uid, classId) {
  const [teacher, owner] = await Promise.all([
    get(ref(db, `teachers/${uid}`)).then((snapshot) => snapshot.val() === true, () => false),
    get(ref(db, `classes/${classId}/owner`)).then((snapshot) => snapshot.val(), () => null),
  ])
  if (!teacher) return problem('not-teacher', '이 계정은 아직 선생님으로 등록되지 않았어요.')
  if (owner !== uid) return problem('denied', '내 반이 아니어서 수업을 만들 수 없어요.')
  return null
}

/**
 * 새 방(수업)을 만든다. 등록된 교사가 자기 반으로만 만들 수 있다. 내 수업 목록(mine)에도 같이 넣는다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} classId 반
 * @param {string} [lesson] 이 방이 어느 차시의 수업인가 (18.2 rooms/{방}/lesson. 방은 고칠 수 없어서 만들 때만 넣을 수 있다)
 * @returns {Promise<string>} 방 코드. 실패하면 보여 줄 수 있는 우리말 message와 code를 가진 Error로 거절한다
 */
export async function createRoom(db, uid, classId, lesson) {
  if (!isClassId(classId)) throw problem('bad-code', '반을 찾을 수 없어요.')
  if (lesson !== undefined && lesson !== null && !isLessonKey(lesson)) throw problem('bad-code', '수업 설계를 찾을 수 없어요.')
  await mustBeOnline(db)
  // 이미 있는 코드(또는 옛 자료가 남은 코드)는 규칙이 거절한다. 그때는 다른 코드로 다시 한다
  for (let attempt = 0; attempt < 3; attempt++) {
    const room = newRoomCode()
    try {
      await send(db, {
        [`rooms/${room}`]: { owner: uid, created: serverTimestamp(), class: classId, ...(lesson ? { lesson } : {}) },
        [`mine/${uid}/rooms/${room}`]: { class: classId, created: serverTimestamp() },
      })
      return room
    } catch (error) {
      if (!isDenied(error)) throw friendly(error, '수업을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.')
      // 거절된 까닭이 "방금 내가 만든 방"일 수도 있다: 와이파이가 순간 끊기면 서버는 이미 받았는데
      // SDK가 같은 쓰기를 다시 보내고, 그 두 번째가 거절된다. 주인이 나면 만들어진 것으로 친다
      const made = await lookupRoom(db, room).catch(() => null)
      if (made && made.owner === uid) return room
      const why = await whyNotMine(db, uid, classId)
      if (why) throw why
    }
  }
  throw problem('denied', '수업을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 수업을 연다. room을 주지 않으면 새 방을 만들어 열고, 주면 지난 방을 이어서 연다.
 * 한 번의 쓰기로: 열린 수업 표시(now) + 방의 기본값 + 그 반의 앞 수업 표·자리·틀린 횟수 지우기 + 지난 수업 목록(past)의 줄(새 방, 또는 줄이 없는 지난 방).
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} classId 반
 * @param {string} [room] 이어서 열 지난 방
 * @param {{ lesson?: string, mats?: { [mat: string]: string }, info?: string, started?: boolean }} [options] 차시 수업(18.4)일 때. 새 방에만 쓴다:
 *   lesson: 차시 키(방에 적고, 같은 쓰기에서 lessons/{차시}/classes/{반}/room을 이 방으로 하고 done을 지운다),
 *   mats: 자료 목록(주면 화이트보드 m1 대신), info: 대기 화면 정보(meta/{방}/info), started: false면 대기 화면으로 연다.
 *   이어서 열 때는 쓰지 않는다: 방에 적힌 차시를 읽어 그 반 배정의 done만 지운다
 * @returns {Promise<{ room: string, opened: boolean }>} room: 지금 열려 있는 방.
 *   opened가 false면 다른 방이 이미 열려 있었다(다른 기기가 먼저 열었다). 그때 방금 만든 빈 방은 지운다
 */
export async function openLesson(db, uid, classId, room, options = {}) {
  if (!isClassId(classId)) throw problem('bad-code', '반을 찾을 수 없어요.')
  const fresh = room === undefined || room === null
  if (!fresh && !isRoomCode(room)) throw badCode(room)
  const { lesson = null, mats = null, info = null, started } = options ?? {}
  // 보관한 반(24장)에서는 수업을 열 수 없다(규칙도 막는다). 방을 만들기 전에 알려 준다
  const archived = await get(ref(db, `classes/${classId}/arc`)).then((snapshot) => snapshot.exists(), () => false)
  if (archived) throw problem('denied', '보관한 반에서는 수업을 열 수 없어요. 먼저 [지난 학년도]에서 되돌려 주세요.')
  const target = fresh ? await createRoom(db, uid, classId, lesson) : room
  if (!fresh) await mustBeOnline(db)
  const nowMs = await serverNow(db)
  const updates = {
    [`now/${classId}`]: { room: target, at: serverTimestamp() },
    [`live/${target}/until`]: nowMs + ROOM_HOURS * 3600e3,
    // 새 수업은 깨끗하게 시작한다: 앞 수업의 표, 자리, 잠금, 틀린 횟수가 남지 않는다
    [`members/${classId}`]: null,
    [`holder/${classId}`]: null,
    [`tries/${classId}`]: null,
    [`guess/${classId}`]: null,
    [`spent/${classId}`]: null,
  }
  // 새 방에는 기본값을 넣는다. 지난 방을 이어서 열 때도 빠진 것이 있으면 채운다
  // (방만 만들어지고 화면이 닫혔던 수업을 이어서 열면, 선생님 화면이 뜨기 전에 들어온 학생이 빈 방에서 기다리게 된다)
  const designed = mats && typeof mats === 'object' && Object.keys(mats).length > 0
  const missing = fresh ? { follow: true, allowInk: true, m1: !designed } : await missingDefaults(db, target).catch(() => ({}))
  if (missing.follow) updates[`live/${target}/follow`] = true
  if (missing.allowInk) updates[`live/${target}/allowInk`] = true
  if (missing.m1) updates[`meta/${target}/mats/m1`] = WHITEBOARD_MAT
  if (fresh) {
    if (designed) for (const [mat, text] of Object.entries(mats)) updates[`meta/${target}/mats/${mat}`] = text
    if (typeof info === 'string') updates[`meta/${target}/info`] = info
    if (typeof started === 'boolean') updates[`live/${target}/started`] = started
    // 지난 수업 목록(20.3)의 한 줄. 줄 안의 시각은 화면에 보여 주기만 하므로 서버에 맞춘 지금이면 된다
    updates[`past/${classId}/${target}`] = pastLine(typeof info === 'string' ? info : null, nowMs)
    if (lesson) {
      // 차시 목록이 "이 반의 수업은 이 방"을 알게 한다. 열기와 같은 쓰기라서 방만 있고 연결이 빠진 채로 남지 않는다
      updates[`lessons/${lesson}/classes/${classId}/room`] = target
      updates[`lessons/${lesson}/classes/${classId}/done`] = null
    }
  } else {
    // 끝난 차시 수업을 이어서 열면 "종료" 표시를 지운다
    const link = await lessonLink(db, target, classId).catch(() => null)
    if (link?.entry?.done === true) updates[`${link.path}/done`] = null
    // 이어서 열 때 지난 수업 목록의 줄은 그대로 둔다(처음 연 시각). 이 기능 전에 연 방이라 줄이 없을 때만 방에 남은 것으로 채운다
    const had = await get(ref(db, `past/${classId}/${target}`)).then((snapshot) => snapshot.exists(), () => true)
    const line = had ? null : await roomPastLine(db, target, { at: nowMs }).catch(() => null)
    if (line) updates[`past/${classId}/${target}`] = line
  }
  try {
    await send(db, updates)
    return { room: target, opened: true }
  } catch (error) {
    if (!isDenied(error)) {
      // 방금 만든 방이 지난 수업 목록에 빈 방으로 남지 않게 지운다(끊겨 있으면 지우지 못한다: 그때는 목록에서 지우면 된다)
      if (fresh) await deleteRoom(db, uid, target).catch(noop)
      throw friendly(error, '수업을 열지 못했어요. 잠시 뒤 다시 시도해 주세요.')
    }
    // 거절: 이미 열린 수업이 있다(두 번 눌렀거나 다른 기기가 먼저 열었다). 그 방으로 간다
    const open = await get(ref(db, `now/${classId}`)).then((snapshot) => snapshot.val(), () => null)
    if (open && open.room === target) return { room: target, opened: true }
    if (fresh) await deleteRoom(db, uid, target).catch(noop)
    if (open && isRoomCode(open.room)) return { room: open.room, opened: false }
    throw problem('denied', '이 수업은 이 반에서 열 수 없어요. 내 반의 수업인지 확인해 주세요.', error)
  }
}

/**
 * 수업을 끝낼 때 함께 쓸 것: 진행 중·공유 중인 모둠 활동(live/{방}/group)을 끝낸다 (groups.js의 endActivity·stopShare가 쓰는 것과 같다:
 * state 'done', live/{방}/group·share·shareInk 지우기, 모든 모둠의 follow 끄기, 커서 지우기). 모둠 활동이 없으면 빈 객체.
 * (groups.js가 이 파일을 가져다 쓰므로 여기에 따로 둔다)
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @returns {Promise<Object<string, unknown>>} update에 더할 칸들
 */
async function groupEnd(db, room) {
  const act = (await get(ref(db, `live/${room}/group`))).val()
  if (typeof act !== 'string' || !/^m[0-9]{1,4}$/.test(act)) return {}
  const path = `group/${room}/${act}`
  const updates = { [`live/${room}/group`]: null, [`${path}/share`]: null, [`${path}/shareInk`]: null, [`gcur/${room}`]: null }
  const value = (await get(ref(db, path))).val()
  if (value?.state === 'run') updates[`${path}/state`] = 'done'
  let n = 0
  try {
    n = JSON.parse(value?.cfg ?? 'null')?.n
  } catch {
    n = 0
  }
  for (let i = 1; Number.isInteger(n) && i <= Math.min(n, 40); i++) updates[`${path}/live/g${String(i).padStart(2, '0')}/follow`] = false
  return updates
}

/**
 * 수업을 끝낸다. 그 반 학생의 표·자리와 게스트가 모두 지워져, 학생·게스트 화면은 그 순간 나가진다. 필기는 남는다.
 * 차시 수업이면 같은 쓰기에서 그 차시의 이 반 배정에 done: true를 쓴다(차시 목록의 "종료"). 지난 수업 목록의 줄에는 끝낸 시각(end)을 넣는다.
 * 진행 중·공유 중인 모둠 활동도 같은 쓰기에서 끝낸다(옛 보안 규칙이라 거절되면 그것은 빼고 수업만 끝낸다). 수업 도구(23장: 타이머·집중벨 등)도 지운다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId 반
 * @param {string} [room] 열려 있던 방. 주지 않으면 지금 열린 방을 찾아 쓴다
 * @returns {Promise<void>} 이미 끝난 수업이면 조용히 끝난다
 */
export async function endLesson(db, classId, room) {
  if (!isClassId(classId)) throw problem('bad-code', '반을 찾을 수 없어요.')
  await mustBeOnline(db)
  try {
    const target = isRoomCode(room) ? room : (await get(ref(db, `now/${classId}/room`))).val()
    const ofClass = {
      [`now/${classId}`]: null,
      [`members/${classId}`]: null,
      [`holder/${classId}`]: null,
      [`guess/${classId}`]: null,
      [`spent/${classId}`]: null,
    }
    if (!isRoomCode(target)) {
      await send(db, ofClass)
      return
    }
    // 차시 수업이면 차시 목록에 "종료"를 같은 쓰기에서 남긴다 (차시를 읽지 못하면 남기지 않고 끝내기는 한다)
    const link = await lessonLink(db, target, classId).catch(() => null)
    const done = link ? { [`${link.path}/done`]: true } : {}
    // 지난 수업 목록의 줄에 끝낸 시각을 넣는다(줄이 없으면 방에 남은 것으로 만든다). 만들지 못해도 끝내기는 한다
    const line = await endedPastLine(db, classId, target, await serverNow(db)).catch(() => null)
    const past = line ? { [`past/${classId}/${target}`]: line } : {}
    // 진행 중·공유 중인 모둠 활동도 같은 쓰기에서 끝낸다 (읽지 못하면 넣지 않는다)
    const group = await groupEnd(db, target).catch(() => ({}))
    const finish = async (extra) => {
      try {
        await send(db, { ...ofClass, [`guestkey/${target}`]: null, [`guests/${target}`]: null, [`presence/${target}`]: null, ...toolsCleared(target), ...done, ...past, ...extra })
      } catch (error) {
        // 열린 수업이 이미 지워진 방을 가리키고 있으면 방의 자리들은 주인을 확인할 수 없어 통째로 거절된다.
        // 그대로 두면 이 반은 끝낼 수도 새로 열 수도 없게 되므로, 반의 것만 지운다
        const gone = isDenied(error) && (await lookupRoom(db, target).then((found) => !found.exists, () => false))
        if (!gone) throw error
        await send(db, ofClass)
      }
    }
    try {
      await finish(group)
    } catch (error) {
      // 옛 보안 규칙은 모둠 자리 쓰기를 거절한다: 모둠 활동은 빼고 수업은 끝낸다
      if (!isDenied(error) || Object.keys(group).length === 0) throw error
      await finish({})
    }
  } catch (error) {
    throw friendly(error, '수업을 끝내지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 반의 수업만 끝낼 수 있어요.')
  }
}

/**
 * 방과 그 안의 필기·자료·설정·접속 기록·게스트를 모두 지운다. 방의 주인만 할 수 있다. 내 수업 목록에서도 뺀다.
 * 그 방이 지금 열려 있는 수업이면 수업 끝내기와 같은 것도 함께 지운다. 지난 수업 목록(past)의 줄도 함께 지운다.
 * 차시 수업의 방이면 그 차시의 이 반 배정에서 room만 지운다(배정과 done은 남는다. 다시 [수업 입장]하면 새 방을 만든다).
 * 모둠 수업(22장)의 group·gink·gcur도 함께 지운다. group/{방} 읽기가 "허락되지 않음"으로 거절되면 옛 보안 규칙(그 자리를 모른다)이라 빼고 지운다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} room
 * @returns {Promise<void>} 이미 지워진 방이면 목록에서만 빼고 조용히 끝난다
 */
export async function deleteRoom(db, uid, room) {
  if (!isRoomCode(room)) throw badCode(room)
  await mustBeOnline(db)
  // 새 규칙인지 알아본다: 거절(허락되지 않음)만 옛 규칙으로 본다. 끊김 같은 다른 실패는 그대로 던진다(모둠 자리를 남긴 채 지우지 않게)
  const groups = await get(ref(db, `group/${room}`)).then(
    () => true,
    (error) => {
      if (isDenied(error)) return false
      throw friendly(error, '수업을 지우지 못했어요. 잠시 뒤 다시 시도해 주세요.')
    },
  )
  const wipe = async () => {
    const found = await lookupRoom(db, room)
    const updates = { [`mine/${uid}/rooms/${room}`]: null }
    for (const tree of ['ink', 'meta', 'live', 'wet', 'rooms', 'presence', 'guests', 'guestkey']) updates[`${tree}/${room}`] = null
    if (groups) for (const tree of ['group', 'gink', 'gcur']) updates[`${tree}/${room}`] = null
    if (isClassId(found.class)) {
      // 지난 수업 목록의 줄도 같은 쓰기에서 지운다(규칙은 쓰기 전의 방을 보므로 방 주인·방의 반을 확인할 수 있다)
      updates[`past/${found.class}/${room}`] = null
      const open = (await get(ref(db, `now/${found.class}/room`))).val()
      if (open === room) for (const tree of ['now', 'members', 'holder', 'guess', 'spent']) updates[`${tree}/${found.class}`] = null
      const link = await lessonLink(db, room, found.class).catch(() => null)
      if (link) updates[`${link.path}/room`] = null
    }
    await send(db, updates)
  }
  try {
    try {
      await wipe()
    } catch (error) {
      // 열린 수업이 이 방을 가리키면 그 표시를 함께 지워야 규칙이 받는다. 읽고 쓰는 사이 다른 기기가 이 방을 다시 열었을 수 있다:
      // 방이 아직 있으면 다시 읽어서 한 번 더 한다
      const still = isDenied(error) && (await lookupRoom(db, room).then((found) => found.exists && found.owner === uid, () => false))
      if (!still) throw error
      await wipe()
    }
  } catch (error) {
    // 이미 지워진 방(다른 데서 지웠다)도 규칙은 거절한다. 그때는 목록에서만 빼면 된다
    const gone = isDenied(error) && (await lookupRoom(db, room).then((found) => !found.exists, () => false))
    if (!gone) throw friendly(error, '수업을 지우지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내가 만든 수업만 지울 수 있어요.')
    await remove(ref(db, `mine/${uid}/rooms/${room}`)).catch(noop)
  }
}

// 방의 기본값 쓰기: 학생 쓰기 마감(until)과 빠진 값들
async function writeDefaults(db, room, missing) {
  const updates = { [`live/${room}/until`]: (await serverNow(db)) + ROOM_HOURS * 3600e3 }
  if (missing.follow) updates[`live/${room}/follow`] = true
  if (missing.allowInk) updates[`live/${room}/allowInk`] = true
  if (missing.m1) updates[`meta/${room}/mats/m1`] = WHITEBOARD_MAT
  await update(ref(db), updates)
}

// 방에 빠져 있는 기본값(함께보기, 필기 허용, 자료가 하나도 없으면 화이트보드 m1)을 찾는다.
// (차시 수업의 방은 자료 키가 m1부터가 아닐 수 있다: 설계에서 첫 자료를 지웠으면 m2부터다. 그래서 m1이 아니라 "자료가 있는가"를 본다)
async function missingDefaults(db, room) {
  const [live, mats] = await Promise.all([get(ref(db, `live/${room}`)), get(ref(db, `meta/${room}/mats`))])
  const now = live.val() ?? {}
  return { follow: typeof now.follow !== 'boolean', allowInk: typeof now.allowInk !== 'boolean', m1: !mats.exists() }
}

/**
 * 이 방이 차시 수업이면, 그 차시에서 이 반의 배정을 찾는다 (끝내기의 done, 방 지우기의 room 정리, 이어서 열기의 done 지우기).
 * 배정이 이 방을 가리킬 때만 돌려준다: 차시가 지워졌거나, 그 반을 배정에서 뺐거나, 배정이 다른 방으로 바뀌었으면 null.
 * (없는 배정에 done이나 room만 쓰면 모양 규칙(at 필수)에 걸려 쓰기 전체가 거절된다)
 * @returns {Promise<{ path: string, entry: { at: number, room?: string, done?: boolean } } | null>}
 */
async function lessonLink(db, room, classId) {
  const lesson = (await get(ref(db, `rooms/${room}/lesson`))).val()
  if (!isLessonKey(lesson) || !isClassId(classId)) return null
  const path = `lessons/${lesson}/classes/${classId}`
  const entry = (await get(ref(db, path))).val()
  return entry && entry.room === room ? { path, entry } : null
}

/**
 * 학생이 쓸 수 있는 시각(until)만 새로 쓴다. 교사가 방을 열어 둔 동안 화면이 가끔 부른다.
 * (방에 들어갈 때만 쓰면, 탭을 열어 둔 채 12시간이 지났을 때 학생 쓰기가 잠기는데 교사 화면에는 "필기 허용"이 켜져 있다.)
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @returns {Promise<void>} 실패해도 조용히 끝난다 (다음 차례에 다시 한다)
 */
export async function refreshUntil(db, room) {
  if (!isRoomCode(room)) return
  try {
    await writeDefaults(db, room, {})
  } catch {
    // 끊겼거나 방이 지워졌다. 방이 지워진 것은 화면이 따로 알아챈다
  }
}

/**
 * 교사가 방에 들어갈 때마다 부른다: 학생이 쓸 수 있는 시각(until)을 새로 쓰고, 빠진 기본값(함께보기, 필기 허용, 화이트보드 m1)을 채운다.
 * 방의 주인만 할 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @returns {Promise<void>}
 */
export async function enterAsTeacher(db, room) {
  if (!isRoomCode(room)) throw badCode(room)
  try {
    await writeDefaults(db, room, await missingDefaults(db, room))
  } catch (error) {
    throw friendly(error, '수업을 준비하지 못했어요. 잠시 뒤 다시 시도해 주세요.', '이 수업은 다른 선생님 계정으로 만들었어요. 수업을 만든 계정으로 로그인해 주세요.')
  }
}

// ── 진행하는 교사 화면 (live/{방}/host) ───────────────────────────────
// 같은 계정이 여러 기기·탭에서 같은 방을 열 수 있다. 교사 엔진 둘이 동시에 자리를 내보내면 학생 화면이 튀므로,
// 한 수업에 화면 하나만 "진행"한다. 화면(탭)마다 번호 하나를 정해 host에 적는다.

/**
 * 지금 진행하는 화면의 번호를 계속 듣는다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {(host: string | null) => void} fn 없으면 null (아무도 진행하지 않음)
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchHost(db, room, fn, onError) {
  return watchValue(db, `live/${room}/host`, (value) => (typeof value === 'string' ? value : null), fn, onError)
}

/**
 * 서버에 묻는다: 이 화면이 아직 진행하는 화면인가(host가 내 번호이거나 비어 있는가).
 * 끊겼다 돌아온 화면이 들고 있던 값을 보내도 되는지 정할 때 쓴다. 읽지 못하면 true(보낸다).
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} id 이 화면의 번호
 * @returns {Promise<boolean>}
 */
export function isHostOrFree(db, room, id) {
  return inTime(get(ref(db, `live/${room}/host`)), 5000).then(
    (snapshot) => snapshot.val() === null || snapshot.val() === id,
    () => true,
  )
}

/**
 * 이 화면이 진행을 가져간다 ([여기서 이어 하기]). 앞에서 진행하던 화면은 holdHost의 onLost로 물러난다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} id 이 화면의 번호 (1~20자)
 * @returns {Promise<void>}
 */
export async function claimHost(db, room, id) {
  if (!isRoomCode(room)) throw badCode(room)
  // 끊긴 채 누르면 SDK가 붙잡고 있다가 한참 뒤 다시 연결됐을 때 보낸다: 그사이 수업하던 기기가 느닷없이 밀려난다
  await mustBeOnline(db)
  try {
    await inTime(set(ref(db, `live/${room}/host`), id))
  } catch (error) {
    if (error?.code === 'timeout') throw problem('offline', STUCK_MESSAGE, error)
    throw friendly(error, '수업을 이어 받지 못했어요. 잠시 뒤 다시 시도해 주세요.', '이 수업은 다른 선생님 계정으로 만들었어요.')
  }
}

/**
 * 진행하는 동안 걸어 둔다. 연결될 때마다 "끊기면 host 지우기"를 서버에 걸고, host가 비어 있으면(끊겼다 돌아왔을 때 등) 내 번호를 다시 쓴다.
 * host가 남의 번호가 되면 물러난다: 더는 아무것도 쓰지 않고 onLost를 한 번 부른다(부를 때 host가 이미 남의 것이어도 같다).
 * 끊겨 있는 동안 이 화면의 watchHost는 null을 알린다(SDK가 "끊기면 지우기"를 미리 적용한다). 물러날지는 onLost만 보고 정한다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} id 이 화면의 번호
 * @param {() => void} [onLost] 다른 화면이 진행을 가져갔을 때
 * @returns {() => Promise<void>} 그만두기. host가 내 것이면 지운다(다른 기기가 묻지 않고 바로 들어올 수 있게)
 */
export function holdHost(db, room, id, onLost) {
  const hostRef = ref(db, `live/${room}/host`)
  let stopped = false
  let connected = false
  let seen // 마지막으로 본 host
  let taking = false
  let stopConnection = noop
  let stopHost = noop
  const halt = () => {
    stopped = true
    stopConnection()
    stopHost()
  }
  // 비어 있을 때만 내 번호를 쓴다. 서버가 "지금도 비어 있는가"를 확인해 주는 쓰기(트랜잭션)라서,
  // 내가 끊긴 사이 남이 가져갔으면 쓰이지 않고 듣개가 그 번호를 받아 물러나게 된다
  const takeIfEmpty = () => {
    if (taking || stopped || !connected) return
    taking = true
    runTransaction(hostRef, (current) => (current === null ? id : undefined), { applyLocally: false })
      .catch(noop)
      .then(() => (taking = false))
  }
  stopConnection = onValue(ref(db, '.info/connected'), (snapshot) => {
    connected = snapshot.val() === true
    if (!connected || stopped) return
    // 끊길 때마다 서버가 걸어 둔 것을 써 버리므로, 연결될 때마다 다시 건다
    onDisconnect(hostRef).remove().catch(noop)
    // 끊기는 순간 SDK는 "끊기면 지우기"를 내 쪽에도 미리 적용한다(내가 보는 host가 빈다). 돌아오면 서버에 확인하고 다시 쓴다
    if (seen === null) takeIfEmpty()
  })
  stopHost = onValue(
    hostRef,
    (snapshot) => {
      if (stopped) return
      const value = snapshot.val()
      seen = value
      if (value === id) return
      if (value === null) {
        takeIfEmpty()
        return
      }
      halt()
      onDisconnect(hostRef).cancel().catch(noop) // 내가 끊길 때 남의 번호를 지우지 않게
      onLost?.()
    },
    () => halt(), // 방이 지워졌다(읽을 수 없게 됐다). 화면이 따로 알아챈다
  )
  if (stopped) stopHost()
  return () => {
    if (stopped) return Promise.resolve()
    halt()
    const jobs = [onDisconnect(hostRef).cancel().catch(noop)]
    if (connected && seen === id) jobs.push(remove(hostRef).catch(noop))
    return Promise.all(jobs).then(noop)
  }
}

// ── 게스트 ──────────────────────────────────────────────────
// 게스트 입장은 교사가 켤 때만 열린다(열쇠가 있을 때). 주소는 /g/{방}?k={열쇠}.

/**
 * 게스트 열쇠를 계속 듣는다. 방의 주인만 읽을 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {(key: string | null) => void} fn 꺼져 있으면 null
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchGuestKey(db, room, fn, onError) {
  return watchValue(db, `guestkey/${room}`, (value) => (typeof value === 'string' ? value : null), fn, onError)
}

// 열쇠를 바꾸거나 없애면서, 들어와 있던 게스트와 그 접속 기록을 함께 지운다
async function resetGuests(db, room, key) {
  if (!isRoomCode(room)) throw badCode(room)
  await mustBeOnline(db)
  try {
    const guests = (await get(ref(db, `guests/${room}`))).val() ?? {}
    const updates = { [`guestkey/${room}`]: key, [`guests/${room}`]: null }
    for (const uid of Object.keys(guests)) updates[`presence/${room}/${guestWho(uid)}/${uid}`] = null
    await send(db, updates)
  } catch (error) {
    throw friendly(error, '게스트 입장을 바꾸지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내가 만든 수업에서만 게스트 입장을 바꿀 수 있어요.')
  }
}

/**
 * 게스트 입장을 켠다(열쇠를 만든다). 이미 켜져 있으면 지금의 열쇠를 돌려준다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @returns {Promise<string>} 열쇠
 */
export async function openGuestDoor(db, room) {
  if (!isRoomCode(room)) throw badCode(room)
  await mustBeOnline(db)
  try {
    const have = (await get(ref(db, `guestkey/${room}`))).val()
    if (typeof have === 'string') return have
    const key = newGuestKey()
    await set(ref(db, `guestkey/${room}`), key)
    return key
  } catch (error) {
    throw friendly(error, '게스트 입장을 켜지 못했어요. 잠시 뒤 다시 시도해 주세요.', '게스트 입장을 켤 수 없는 수업이에요. 내가 만든 수업이 아니거나, 보관한 반의 수업이에요.')
  }
}

/**
 * 게스트 입장을 끈다. 들어와 있던 게스트는 그 순간 나가진다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @returns {Promise<void>}
 */
export function closeGuestDoor(db, room) {
  return resetGuests(db, room, null)
}

/**
 * 게스트 주소를 새로 만든다(열쇠를 바꾼다). 들어와 있던 게스트는 그 순간 나가진다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @returns {Promise<string>} 새 열쇠
 */
export async function rotateGuestKey(db, room) {
  const key = newGuestKey()
  await resetGuests(db, room, key)
  return key
}

/**
 * 들어와 있는 게스트를 계속 듣는다. 방의 주인만 읽을 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {(guests: { [uid: string]: string }) => void} fn 번호 → 이름
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchGuests(db, room, fn, onError) {
  const names = (value) => {
    const out = {}
    for (const [uid, guest] of Object.entries(value ?? {})) if (typeof guest?.name === 'string') out[uid] = guest.name
    return out
  }
  return watchValue(db, `guests/${room}`, names, fn, onError)
}

const guestTurns = new Map() // '방/번호' → 마지막으로 들어가기를 누른 차례

/**
 * 게스트로 들어간다. 그 뒤 학생 판서 화면을 열고 내 층의 키는 guestWho(uid)를 쓴다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} uid 내 번호
 * @param {string} name 이름 (1~20자. 앞뒤 빈칸은 뗀다)
 * @param {string} key 주소로 받은 열쇠
 * @returns {Promise<{ ok: true } | { ok: false, why: 'closed' | 'offline' | 'name' }>}
 *   closed: 게스트 입장이 꺼져 있거나 열쇠가 다르다. name: 이름이 비었거나 20자를 넘는다
 */
export async function enterAsGuest(db, room, uid, name, key) {
  const clean = String(name ?? '').trim()
  if (clean.length < 1 || clean.length > 20) return { ok: false, why: 'name' }
  if (!isRoomCode(room) || typeof key !== 'string' || key.length < 1 || key.length > 40) return { ok: false, why: 'closed' }
  if (!(await waitConnected(db))) return { ok: false, why: 'offline' }
  const who = `${room}/${uid}`
  const turn = (guestTurns.get(who) ?? 0) + 1
  guestTurns.set(who, turn)
  const sent = set(ref(db, `guests/${room}/${uid}`), { name: clean, k: key })
  try {
    await inTime(sent)
    return { ok: true }
  } catch (error) {
    if (isDenied(error)) return { ok: false, why: 'closed' }
    // 답이 오지 않았다. 이 쓰기는 SDK가 붙잡고 있다가 다시 연결되면 보낸다. 그때까지 다시 누르지 않았으면(화면을 떠났으면)
    // 화면 없이 들어와 있는 게스트가 되므로 물린다. 다시 눌렀으면 그 시도가 알아서 한다
    sent.then(() => {
      if (guestTurns.get(who) === turn) leaveAsGuest(db, room, uid)
    }, noop)
    return { ok: false, why: 'offline' }
  }
}

/**
 * 게스트가 나간다: 접속 기록 → 게스트 칸 순서로 지운다. 이미 지워졌어도, 끊겨 있어도 오류 없이 끝난다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} uid 내 번호
 * @returns {Promise<void>}
 */
export async function leaveAsGuest(db, room, uid) {
  if (!isRoomCode(room)) return
  await inTime(remove(ref(db, `presence/${room}/${guestWho(uid)}/${uid}`)), 5000).catch(noop)
  await inTime(remove(ref(db, `guests/${room}/${uid}`)), 5000).catch(noop)
}

/**
 * 게스트 한 명을 내보낸다(방의 주인). 그 게스트의 화면은 그 순간 읽기·쓰기가 거절된다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} uid 내보낼 게스트의 번호
 * @returns {Promise<void>}
 */
export async function kickGuest(db, room, uid) {
  if (!isRoomCode(room)) throw badCode(room)
  await mustBeOnline(db)
  try {
    await send(db, { [`guests/${room}/${uid}`]: null, [`presence/${room}/${guestWho(uid)}/${uid}`]: null })
  } catch (error) {
    throw friendly(error, '게스트를 내보내지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내가 만든 수업에서만 게스트를 내보낼 수 있어요.')
  }
}
