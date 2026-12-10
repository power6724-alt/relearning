// 교사: 내 것 목록(mine), 반 만들기·지우기, 명단 고치기, 핀 되돌리기, 잠금 풀기 (docs/board-design.md 17.7 "교사가 하는 쓰기").
// 교사가 하는 쓰기는 모두 update 한 번이다(명단과 핀처럼 같이 있어야 하는 것이 따로 놀지 않게).
// 여기서 쓰는 경로와 값은 보안 규칙(rules/build.mjs)과 짝이 맞아야 한다.
import { get, ref, remove } from 'firebase/database'
import { isClassId, isJoinCode, isRoomCode, isSid, newCode } from './codes.js'
import { deleteRoom, friendly, isDenied, mustBeOnline, problem, send, watchValue } from './rooms.js'

const noop = () => {}
const NOT_TEACHER = '이 계정은 아직 선생님으로 등록되지 않았어요.'
const noClass = () => problem('bad-code', '반을 찾을 수 없어요.')
const noStudent = (sid) => problem('bad-input', `학번이 올바르지 않아요. (${String(sid).slice(0, 12)})`)

/**
 * 이 번호(uid)가 교사로 등록되어 있는가. 등록은 Firebase 콘솔에서만 한다(teachers/{uid}: true).
 * @param {import('firebase/database').Database} db
 * @param {string} uid
 * @returns {Promise<boolean>}
 */
export async function isTeacherRegistered(db, uid) {
  try {
    const snapshot = await get(ref(db, `teachers/${uid}`))
    return snapshot.val() === true
  } catch (error) {
    throw friendly(error, '선생님 등록을 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.', '선생님 등록을 확인하지 못했어요. 로그인이 되었는지 확인해 주세요.')
  }
}

/**
 * 내 것(입장 코드, 반, 수업 목록)을 계속 듣는다. 기기를 바꿔도 같은 목록이 보인다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {(mine: { join: string | null, classes: string[], old: { [classId: string]: number }, rooms: Array<{ room: string, class: string | null, created: number }> }) => void} fn
 *   classes: 지금 쓰는 반 ID들(글자순). old: 보관한 반 → 학년도(24장). rooms: 새로 만든 수업이 앞에 온다
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchMine(db, uid, fn, onError) {
  const shape = (value) => ({
    join: isJoinCode(value?.join) ? value.join : null,
    classes: Object.keys(value?.classes ?? {})
      .filter(isClassId)
      .sort(),
    old: Object.fromEntries(Object.entries(value?.old ?? {}).filter(([id, year]) => isClassId(id) && Number.isInteger(year))),
    rooms: Object.entries(value?.rooms ?? {})
      .filter(([room, info]) => isRoomCode(room) && info)
      .map(([room, info]) => ({ room, class: isClassId(info.class) ? info.class : null, created: Number(info.created) || 0 }))
      .sort((a, b) => b.created - a.created || (a.room < b.room ? -1 : 1)),
  })
  return watchValue(db, `mine/${uid}`, shape, fn, onError)
}

/**
 * 반을 늘어놓는 순서: 학년(학번 앞자리의 첫 숫자) → 반 번호 → 이름. 여러 학년을 맡으면 학년끼리 모인다.
 * @param {{ name: string, p: string, o: number }} a
 * @param {{ name: string, p: string, o: number }} b
 * @returns {number}
 */
export const compareClasses = (a, b) => (Number(a.p?.[0]) || 0) - (Number(b.p?.[0]) || 0) || a.o - b.o || a.name.localeCompare(b.name, 'ko')

/**
 * 반 하나를 읽는다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @returns {Promise<{ id: string, owner: string, name: string, p: string, o: number, subject: string | null, tt: string | null, arc: number | null } | null>}
 *   p: 학번 앞자리(예 '108'), o: 순서, subject: 반의 과목 키(없으면 null), tt: 반 시간표 글자열(schedule.js의 parseTimetable로 읽는다. 없으면 null), arc: 보관한 반이면 그 학년도(24장).
 *   없는 반이면 null
 */
export async function readClass(db, classId) {
  if (!isClassId(classId)) return null
  try {
    const value = (await get(ref(db, `classes/${classId}`))).val()
    if (!value || typeof value.owner !== 'string') return null
    return {
      id: classId,
      owner: value.owner,
      name: String(value.name ?? ''),
      p: String(value.p ?? ''),
      o: Number(value.o) || 0,
      subject: typeof value.subject === 'string' ? value.subject : null,
      tt: typeof value.tt === 'string' ? value.tt : null,
      arc: Number.isInteger(value.arc) ? value.arc : null,
    }
  } catch (error) {
    throw friendly(error, '반을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  }
}

/**
 * 내 입장 코드(QR에 들어가는 것). 없으면 한 번 만든다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @returns {Promise<string>} 'j' + 7글자
 */
export async function ensureJoin(db, uid) {
  await mustBeOnline(db)
  try {
    const have = (await get(ref(db, `mine/${uid}/join`))).val()
    if (isJoinCode(have)) return have
    // 남이 쓰는 코드는 규칙이 거절한다. 그때는 다른 코드로 다시 한다
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = newCode('j')
      try {
        await send(db, { [`join/${code}/owner`]: uid, [`mine/${uid}/join`]: code })
        return code
      } catch (error) {
        if (!isDenied(error)) throw error
        if (!(await isTeacherRegistered(db, uid))) throw problem('not-teacher', NOT_TEACHER)
      }
    }
    throw problem('denied', '입장 주소를 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  } catch (error) {
    throw friendly(error, '입장 주소를 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  }
}

/**
 * 반을 만든다. 한 번의 쓰기로 반 + 내 반 목록 + 입장 코드의 반 목록에 넣는다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {{ name: string, p: string, o: number }} info name: 반 이름(1~20자, 예 '1학년 8반'), p: 학번 앞자리(숫자 0~6자리, 예 '108'), o: 순서(반 번호)
 * @returns {Promise<string>} 반 ID ('c' + 7글자)
 */
export async function createClass(db, uid, { name, p, o } = {}) {
  const info = { name: String(name ?? '').trim(), p: String(p ?? ''), o: Number(o) }
  if (info.name.length < 1 || info.name.length > 20) throw problem('bad-input', '반 이름은 1~20자로 적어 주세요.')
  if (!/^[0-9]{0,6}$/.test(info.p)) throw problem('bad-input', '학번 앞자리는 숫자 6자리까지예요.')
  if (!Number.isFinite(info.o)) throw problem('bad-input', '반 순서는 숫자여야 해요.')
  const code = await ensureJoin(db, uid)
  // 이미 있는 ID(또는 옛 자료가 남은 ID)는 규칙이 거절한다. 그때는 다른 ID로 다시 한다
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = newCode('c')
    try {
      await send(db, {
        [`classes/${id}`]: { owner: uid, ...info },
        [`mine/${uid}/classes/${id}`]: true,
        [`join/${code}/classes/${id}`]: true,
      })
      return id
    } catch (error) {
      if (!isDenied(error)) throw friendly(error, '반을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.')
      // 서버는 받았는데 답이 끊겨 SDK가 다시 보낸 경우: 주인이 나면 만들어진 것이다
      const made = await readClass(db, id).catch(() => null)
      if (made && made.owner === uid) return id
    }
  }
  throw problem('denied', '반을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 반을 지운다. 그 반의 수업(방)들을 하나씩 지운 뒤, 반·명단·핀·표·자리·열린 수업·지난 수업 목록·저장한 모둠 구성과 내 차시들의 그 반 배정을 한 번에 지운다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} classId
 * @param {(done: number, total: number) => void} [onRoom] 수업(방)을 하나 지울 때마다 (지운 수, 모두)
 * @returns {Promise<void>} 이미 지워진 반이면 목록에서만 빼고 조용히 끝난다
 */
export async function deleteClass(db, uid, classId, onRoom) {
  if (!isClassId(classId)) throw noClass()
  await mustBeOnline(db)
  let join = null
  try {
    const mine = (await get(ref(db, `mine/${uid}`))).val() ?? {}
    if (isJoinCode(mine.join)) join = mine.join
    const rooms = Object.entries(mine.rooms ?? {}).filter(([room, info]) => isRoomCode(room) && info?.class === classId)
    onRoom?.(0, rooms.length)
    for (const [index, [room]] of rooms.entries()) {
      await deleteRoom(db, uid, room)
      onRoom?.(index + 1, rooms.length)
    }
    const updates = { [`classes/${classId}`]: null, [`mine/${uid}/classes/${classId}`]: null, [`mine/${uid}/old/${classId}`]: null }
    if (join) updates[`join/${join}/classes/${classId}`] = null
    for (const tree of ['rosters', 'pins', 'tries', 'guess', 'spent', 'members', 'holder', 'now', 'past']) updates[`${tree}/${classId}`] = null
    // 저장한 모둠 구성(22.3)도 지운다. 읽기가 "허락되지 않음"으로 거절될 때만 옛 보안 규칙(그 자리를 모른다)으로 보고 뺀다.
    // 끊김 같은 다른 실패는 그대로 던진다(구성을 남긴 채 반만 지우지 않게)
    const teamsKnown = await get(ref(db, `teams/${classId}`)).then(
      () => true,
      (error) => {
        if (isDenied(error)) return false
        throw error
      },
    )
    if (teamsKnown) updates[`teams/${classId}`] = null
    // 내 차시 가운데 이 반을 배정한 것 (지워진 차시가 목록에 남아 있으면 읽기가 거절된다: 그것은 건너뛴다)
    const lessons = Object.keys(mine.lessons ?? {})
    // 거절(지워진 차시)만 "배정 없음"으로 본다. 다른 실패(끊김)면 반을 지우지 않는다: 배정이 남으면 그 차시를 다시는 저장할 수 없게 된다
    const assigned = await Promise.all(
      lessons.map((id) =>
        get(ref(db, `lessons/${id}/classes/${classId}`)).then(
          (snapshot) => snapshot.exists(),
          (error) => {
            if (isDenied(error)) return false
            throw error
          },
        ),
      ),
    )
    lessons.forEach((id, index) => {
      if (assigned[index]) updates[`lessons/${id}/classes/${classId}`] = null
    })
    await send(db, updates)
  } catch (error) {
    // 이미 지워진 반(다른 기기에서 지웠다)도 규칙은 거절한다. 그때는 목록에서만 뺀다
    const gone = isDenied(error) && (await readClass(db, classId).then((found) => found === null, () => false))
    if (!gone) throw friendly(error, '반을 지우지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 반만 지울 수 있어요.')
    await remove(ref(db, `mine/${uid}/classes/${classId}`)).catch(noop)
    await remove(ref(db, `mine/${uid}/old/${classId}`)).catch(noop)
    if (join) await remove(ref(db, `join/${join}/classes/${classId}`)).catch(noop)
  }
}

// 글자열·숫자 값만 골라 담는다
const pickValues = (type) => (value) => {
  const out = {}
  for (const [key, item] of Object.entries(value ?? {})) if (typeof item === type) out[key] = item
  return out
}

/**
 * 명단을 계속 듣는다. 반의 주인만 읽을 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {(roster: { [sid: string]: string }) => void} fn 학생 키 → 이름
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchRoster(db, classId, fn, onError) {
  return watchValue(db, `rosters/${classId}`, pickValues('string'), fn, onError)
}

/**
 * 틀린 횟수를 계속 듣는다(10이면 잠긴 학생). 반의 주인만 읽을 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {(tries: { [sid: string]: number }) => void} fn 학생 키 → 틀린 횟수
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchTries(db, classId, fn, onError) {
  return watchValue(db, `tries/${classId}`, pickValues('number'), fn, onError)
}

/**
 * 자리(누가 들어와 있나)를 계속 듣는다. 반의 주인만 읽을 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {(holders: { [sid: string]: string }) => void} fn 학생 키 → 그 학생으로 들어와 있는 브라우저의 번호(uid)
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchHolders(db, classId, fn, onError) {
  return watchValue(db, `holder/${classId}`, pickValues('string'), fn, onError)
}

const cleanName = (sid, name) => {
  if (!isSid(sid)) throw noStudent(sid)
  const text = String(name ?? '').trim()
  if (text.length < 1 || text.length > 40) throw problem('bad-input', '이름은 1~40자로 적어 주세요.')
  return text
}

// 학생 한 명을 처음 상태로: 틀린 횟수, 적어 낸 답, 자리를 지운다(들어와 있던 기기는 그 순간 나가진다)
function kick(updates, classId, sid) {
  for (const tree of ['tries', 'guess', 'holder']) updates[`${tree}/${classId}/${sid}`] = null
}

async function write(db, updates, fallback, denied) {
  if (Object.keys(updates).length === 0) return
  await mustBeOnline(db)
  try {
    await send(db, updates)
  } catch (error) {
    throw friendly(error, fallback, denied)
  }
}

/**
 * 명단의 달라진 것을 한 번에 적용한다 (17.9 "적용").
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {object} changes
 * @param {Array<{ sid: string, name: string }>} [changes.add] 더할 학생: 이름 + 핀 0000
 * @param {string[]} [changes.remove] 뺄 학생: 이름·핀·틀린 횟수·답·자리를 지운다
 * @param {Array<{ sid: string, name: string }>} [changes.rename] 이름이 바뀐 번호 = 새 학생: 이름을 고치고 핀을 0000으로, 틀린 횟수·답·자리를 지운다
 * @returns {Promise<void>} 그대로인 학생은 건드리지 않는다(핀이 유지된다)
 */
export async function applyRoster(db, classId, { add = [], remove: gone = [], rename = [] } = {}) {
  if (!isClassId(classId)) throw noClass()
  const updates = {}
  for (const sid of gone) {
    if (!isSid(sid)) throw noStudent(sid)
    updates[`rosters/${classId}/${sid}`] = null
    updates[`pins/${classId}/${sid}`] = null
    kick(updates, classId, sid)
  }
  for (const { sid, name } of rename) {
    updates[`rosters/${classId}/${sid}`] = cleanName(sid, name)
    updates[`pins/${classId}/${sid}`] = '0000'
    kick(updates, classId, sid)
  }
  for (const { sid, name } of add) {
    updates[`rosters/${classId}/${sid}`] = cleanName(sid, name)
    updates[`pins/${classId}/${sid}`] = '0000'
  }
  await write(db, updates, '명단을 고치지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 반의 명단만 고칠 수 있어요.')
}

/**
 * 학생 한 명을 더한다 (이름 + 핀 0000).
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} sid 학생 키 (codes.js의 sidOf로 만든다)
 * @param {string} name 이름 (1~40자)
 * @returns {Promise<void>}
 */
export function addStudent(db, classId, sid, name) {
  return applyRoster(db, classId, { add: [{ sid, name }] })
}

/**
 * 학생 한 명을 뺀다. 들어와 있던 기기는 그 순간 나가진다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} sid
 * @returns {Promise<void>}
 */
export function removeStudent(db, classId, sid) {
  return applyRoster(db, classId, { remove: [sid] })
}

/**
 * 핀을 0000으로 되돌린다. 틀린 횟수·답·자리도 지워, 들어와 있던 기기는 그 순간 나가진다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} sid
 * @returns {Promise<void>}
 */
export async function resetPin(db, classId, sid) {
  if (!isClassId(classId)) throw noClass()
  if (!isSid(sid)) throw noStudent(sid)
  const updates = { [`pins/${classId}/${sid}`]: '0000' }
  kick(updates, classId, sid)
  await write(db, updates, '핀번호를 되돌리지 못했어요. 잠시 뒤 다시 시도해 주세요.', '핀번호를 되돌리지 못했어요. 내 반의 명단에 있는 학생인지 확인해 주세요.')
}

/**
 * 한 학생의 잠금을 푼다(틀린 횟수를 지운다).
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} sid
 * @returns {Promise<void>}
 */
export async function unlock(db, classId, sid) {
  if (!isClassId(classId)) throw noClass()
  if (!isSid(sid)) throw noStudent(sid)
  await write(db, { [`tries/${classId}/${sid}`]: null }, '잠금을 풀지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 반 학생의 잠금만 풀 수 있어요.')
}

/**
 * 반의 모든 잠금을 푼다(틀린 횟수와 기기별 시도 수를 모두 지운다).
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @returns {Promise<void>}
 */
export async function unlockAll(db, classId) {
  if (!isClassId(classId)) throw noClass()
  await write(db, { [`tries/${classId}`]: null, [`spent/${classId}`]: null }, '잠금을 풀지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 반의 잠금만 풀 수 있어요.')
}
