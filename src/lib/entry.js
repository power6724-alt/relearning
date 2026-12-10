// 학생: 수업 열림 보기, 내 표·자리 읽기, 들어가기(시도 → 표), 핀 바꾸기, 나가기 (docs/board-design.md 17.2).
// 20.2부터 수업이 열려 있지 않아도 들어온다(집에서 지난 수업 보기). 들어온 뒤 어디로 갈지는 화면이 now를 보고 정한다.
// 서버 프로그램 없이 보안 규칙이 핀을 대조한다. 규칙은 "쓰기 전의 값"만 볼 수 있어 두 번에 나눠 쓴다:
//   1. 시도 적기(틀린 횟수 +1, 내 답, 내 기기의 시도 수 +1)  2. 표 얻기(답이 핀과 같을 때만 통과한다)
// 여기서 쓰는 경로와 값은 보안 규칙(rules/build.mjs)과 짝이 맞아야 한다.
import { get, increment, ref, serverTimestamp, set, update } from 'firebase/database'
import { compareClasses } from './classes.js'
import { MAX_SPENT, MAX_TRIES, PIN_SHAPE, dayStart, isClassId, isJoinCode, isSid } from './codes.js'
import { friendly, inTime, isDenied, serverNow, waitConnected, watchValue } from './rooms.js'

/** 들어가기·핀 바꾸기가 안 됐을 때 학생에게 보여 주는 말. {left}에는 남은 횟수가 들어간다 (entryMessage가 채운다) */
export const ENTRY_MESSAGES = Object.freeze({
  wrong: '핀번호가 맞지 않아요. (남은 횟수 {left}번)',
  // 수업이 없을 때 틀렸다: 핀을 아직 정하지 않은 학생(0000)은 수업 중에만 들어오므로, 틀린 것과 구별할 수 없다 (20.2)
  idleWrong: '핀번호가 맞지 않아요. (남은 횟수 {left}번) 아직 핀번호를 정하지 않았다면, 처음에는 수업 시간에 교실에서 0000으로 들어와 핀번호를 정해요.',
  locked: '10번 틀려서 잠겼어요. 선생님께 풀어 달라고 하세요.',
  device: '이 기기에서 너무 많이 틀렸어요. 선생님께 말씀드리세요.',
  // 20.2부터 들어가기는 수업과 상관없이 된다. 이 말은 더 이상 들어가기의 까닭으로 쓰지 않는다(다른 화면이 가져다 쓸 수 있게 남겨 둔다)
  closed: '아직 수업이 열리지 않았어요.',
  unknown: '명단에 없는 번호예요. 반과 번호를 확인하세요.',
  offline: '연결이 고르지 않아요. 다시 입력해 주세요.',
  shape: '핀번호는 숫자 4자리예요. 새 핀번호는 0000이 아닌 것으로 정해 주세요.',
  already: '핀번호가 이미 정해져 있어요. 새 핀번호로 다시 들어오세요.',
  lost: '다른 기기에서 들어와서 이 기기는 나갔어요. 다시 들어와 주세요.',
})

/**
 * 까닭(why)을 학생에게 보여 줄 말로 바꾼다.
 * @param {string} why enter·changePin이 돌려준 까닭
 * @param {number} [left] 남은 횟수 (why가 'wrong'·'idleWrong'일 때)
 * @returns {string}
 */
export function entryMessage(why, left) {
  if (why === 'wrong' || why === 'idleWrong') {
    const text = ENTRY_MESSAGES[why]
    return Number.isFinite(left) ? text.replace('{left}', String(left)) : text.replace(' (남은 횟수 {left}번)', '')
  }
  return ENTRY_MESSAGES[why] ?? '들어가지 못했어요. 잠시 뒤 다시 시도해 주세요.'
}

const noop = () => {}
// 한 번 읽는다. 읽지 못하면(끊김·거절) undefined
const read = (db, path) => inTime(get(ref(db, path)), 8000).then((snapshot) => snapshot.val(), () => undefined)

/**
 * 입장 코드(QR)로 그 선생님의 반 목록을 읽는다.
 * @param {import('firebase/database').Database} db
 * @param {string} code 입장 코드 ('j' + 7글자)
 * @returns {Promise<{ owner: string, classes: Array<{ id: string, name: string, p: string, o: number }> } | null>} 반은 학년 → 반 번호 순서. 보관한 반(24장)은 빠진다. 없는 코드면 null
 */
export async function readJoin(db, code) {
  if (!isJoinCode(code)) return null
  try {
    const value = (await get(ref(db, `join/${code}`))).val()
    if (!value || typeof value.owner !== 'string') return null
    const ids = Object.keys(value.classes ?? {}).filter(isClassId)
    const found = await Promise.all(ids.map((id) => get(ref(db, `classes/${id}`)).then((snapshot) => snapshot.val())))
    const classes = []
    found.forEach((item, index) => {
      if (item && item.owner === value.owner && item.arc === undefined) classes.push({ id: ids[index], name: String(item.name ?? ''), p: String(item.p ?? ''), o: Number(item.o) || 0 })
    })
    classes.sort(compareClasses)
    return { owner: value.owner, classes }
  } catch (error) {
    throw friendly(error, '반 목록을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  }
}

/**
 * 그 반에 열려 있는 수업을 계속 듣는다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {(door: { room: string, at: number } | null) => void} fn 닫혀 있으면 null. at: 연 시각(ms)
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchDoor(db, classId, fn, onError) {
  const shape = (value) => (value && typeof value.room === 'string' ? { room: value.room, at: Number(value.at) || 0 } : null)
  return watchValue(db, `now/${classId}`, shape, fn, onError)
}

/**
 * 이 브라우저의 표를 읽는다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} uid 내 번호
 * @returns {Promise<{ sid: string, at: number, d: boolean, alive: boolean, holding: boolean } | null>} 표가 없으면 null.
 *   d: 핀을 바꿔야 하는 표(0000으로 들어왔다). alive: 오늘 새벽 4시 뒤에 받은 표인가(서버 시각 기준). holding: 자리가 내 것인가(아니면 다른 기기가 들어왔다)
 */
export async function readTicket(db, classId, uid) {
  if (!isClassId(classId)) return null
  try {
    const ticket = (await get(ref(db, `members/${classId}/${uid}`))).val()
    if (!ticket || !isSid(ticket.sid) || typeof ticket.at !== 'number') return null
    const [now, holder] = await Promise.all([serverNow(db), read(db, `holder/${classId}/${ticket.sid}`)])
    return { sid: ticket.sid, at: ticket.at, d: ticket.d !== false, alive: ticket.at > dayStart(now), holding: holder === uid }
  } catch (error) {
    throw friendly(error, '입장 상태를 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  }
}

// 1번(시도 적기)이 거절된 까닭을 찾는다 (17.2 "화면이 까닭을 아는 법". 20.2부터 수업이 닫혀 있는 것은 까닭이 아니다)
async function whyRefused(db, classId, uid, sid) {
  const [tries, spent] = await Promise.all([read(db, `tries/${classId}/${sid}`), read(db, `spent/${classId}/${uid}/n`)])
  if (tries === undefined) return 'offline' // 틀린 횟수는 로그인한 누구나 읽는다: 못 읽으면 끊긴 것이다
  if (Number(tries) >= MAX_TRIES) return 'locked'
  if (Number(spent) >= MAX_SPENT) return 'device'
  return 'unknown'
}

/**
 * 학번과 핀으로 들어간다. 성공하면 표(members)와 자리(holder)가 내 것이 된다. 같은 학생으로 들어와 있던 다른 기기는 그 순간 나가진다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} uid 내 번호
 * @param {string} sid 학생 키 (codes.js의 sidOf로 만든다)
 * @param {string} pin 핀 (숫자 4자리)
 * 수업이 열려 있지 않아도 된다(20.2: 집에서 지난 수업을 본다).
 * @returns {Promise<{ ok: true, d: boolean } | { ok: false, why: 'wrong' | 'idleWrong' | 'locked' | 'device' | 'unknown' | 'offline' | 'shape', left?: number }>}
 *   d가 true면 0000으로 들어온 것이라 핀을 바꿔야 한다(changePin).
 *   wrong: 핀이 틀렸다(left = 남은 횟수. 그 사이 선생님이 수업을 열거나 끝내 틀린 횟수가 지워졌으면 left 없이). locked: 10번 틀려 잠겼다. device: 이 기기의 시도 한도(20)를 다 썼다.
 *   idleWrong: 수업이 없을 때 틀렸다(핀을 아직 정하지 않은 학생은 0000으로 수업 중에만 들어온다. 0000은 수업이 없으면 시도하지 않는다).
 *   unknown: 명단에 없는 번호. offline: 끊겨 있거나 답이 오지 않았다(다시 연결되면 readTicket으로 확인한다). shape: 핀이 숫자 4자리가 아니다
 */
export async function enter(db, classId, uid, sid, pin) {
  if (!isClassId(classId) || !isSid(sid)) return { ok: false, why: 'unknown' }
  if (typeof pin !== 'string' || !PIN_SHAPE.test(pin)) return { ok: false, why: 'shape' }
  // 끊긴 채 쓰면 SDK가 붙잡고 있다가 한참 뒤에 보낸다. 연결되어 있을 때만 시작한다
  if (!(await waitConnected(db))) return { ok: false, why: 'offline' }
  // 0000(핀을 아직 정하지 않은 학생)으로는 수업 중에만 들어온다(규칙). 수업이 없으면 시도하지 않는다: 어차피 안 되는데 틀린 횟수만 는다
  if (pin === '0000') {
    const door = await read(db, `now/${classId}`)
    if (door === undefined) return { ok: false, why: 'offline' }
    if (door === null) return { ok: false, why: 'idleWrong' }
  }

  // 1. 시도 적기. increment는 서버가 "앞의 값 + 1"로 계산하므로 읽지 않고도 쓸 수 있다
  try {
    await inTime(
      update(ref(db), {
        [`tries/${classId}/${sid}`]: increment(1),
        [`guess/${classId}/${sid}/${uid}`]: { p: pin, at: serverTimestamp() },
        // 이 기기의 시도 수(n)와 "이번 시도는 누구에 대한 것인가"(s). 규칙이 s와 위의 학생이 같은지 본다:
        // 한 번의 쓰기로 여러 학생의 틀린 횟수를 한꺼번에 올리지 못하게 하려는 것이다
        [`spent/${classId}/${uid}/n`]: increment(1),
        [`spent/${classId}/${uid}/s`]: sid,
      }),
    )
  } catch (error) {
    if (!isDenied(error)) return { ok: false, why: 'offline' }
    return { ok: false, why: await whyRefused(db, classId, uid, sid) }
  }

  // 2. 표 얻기. 답이 핀과 다르면 규칙이 통째로 거절한다(틀린 횟수는 1번에서 이미 늘었다)
  const d = pin === '0000'
  try {
    await inTime(
      update(ref(db), {
        [`members/${classId}/${uid}`]: { sid, at: serverTimestamp(), d },
        [`holder/${classId}/${sid}`]: uid,
        [`tries/${classId}/${sid}`]: null,
        [`guess/${classId}/${sid}/${uid}`]: null,
        // 맞게 들어왔으면 이 기기의 시도 수를 되돌린다(집에서 매일 들어와도 20번 한도에 막히지 않게)
        [`spent/${classId}/${uid}`]: null,
      }),
    )
    return { ok: true, d }
  } catch (error) {
    if (!isDenied(error)) return { ok: false, why: 'offline' }
    const [tries, door] = await Promise.all([read(db, `tries/${classId}/${sid}`), read(db, `now/${classId}`)])
    if (tries === undefined || door === undefined) return { ok: false, why: 'offline' }
    // 수업이 없으면 "틀렸다"와 "핀을 아직 정하지 않았다(0000은 수업 중에만)"를 가릴 수 없다
    const why = door === null ? 'idleWrong' : 'wrong'
    if (typeof tries !== 'number') return { ok: false, why }
    if (tries >= MAX_TRIES) return { ok: false, why: 'locked' }
    return { ok: false, why, left: MAX_TRIES - tries }
  }
}

/**
 * 처음 들어온 학생이 핀을 정한다: 핀을 쓰고(지금 핀이 0000일 때만 된다), 새 핀으로 다시 들어가 "핀을 바꾼 표"를 받는다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} uid 내 번호
 * @param {string} sid 내 학생 키
 * @param {string} newPin 새 핀 (숫자 4자리, 0000 제외)
 * 수업이 열려 있지 않아도 된다(20.2).
 * @returns {Promise<{ ok: true } | { ok: false, why: 'already' | 'lost' | 'shape' | 'offline' | 'locked' | 'device' | 'wrong' | 'idleWrong' | 'unknown', left?: number }>}
 *   already: 핀이 이미 정해져 있다(화면은 leave로 표를 지우고 "새 핀번호로 다시 들어오세요").
 *   lost: 표가 없거나 자리가 다른 기기로 넘어갔다. shape: 숫자 4자리가 아니거나 0000이다.
 *   그 밖은 핀을 쓴 뒤 다시 들어가는 enter가 돌려준 까닭이다(이때 핀은 이미 바뀌었다 → 다시 부르면 already)
 */
export async function changePin(db, classId, uid, sid, newPin) {
  if (!isClassId(classId) || !isSid(sid)) return { ok: false, why: 'unknown' }
  if (typeof newPin !== 'string' || !PIN_SHAPE.test(newPin) || newPin === '0000') return { ok: false, why: 'shape' }
  if (!(await waitConnected(db))) return { ok: false, why: 'offline' }
  try {
    await inTime(set(ref(db, `pins/${classId}/${sid}`), newPin))
  } catch (error) {
    if (!isDenied(error)) return { ok: false, why: 'offline' }
    // 핀은 아무도 읽지 못한다. 내 표를 보고 까닭을 가린다 (선생님이 수업을 열거나 끝내 표가 지워졌으면 lost)
    const ticket = await readTicket(db, classId, uid).catch(() => undefined)
    if (ticket === undefined) return { ok: false, why: 'offline' }
    if (!ticket || !ticket.alive || !ticket.holding || ticket.sid !== sid) return { ok: false, why: 'lost' }
    return { ok: false, why: 'already' }
  }
  const entered = await enter(db, classId, uid, sid, newPin)
  return entered.ok ? { ok: true } : entered
}

/**
 * 내 이름을 읽는다. 그 학생의 자리를 쥐고 있을 때만 읽을 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} sid
 * @returns {Promise<string | null>} 읽을 수 없으면 null
 */
export async function readName(db, classId, sid) {
  if (!isClassId(classId) || !isSid(sid)) return null
  const name = await read(db, `rosters/${classId}/${sid}`)
  return typeof name === 'string' ? name : null
}

/**
 * 나간다(로그아웃, [내가 아니에요], 다른 반으로 갈 때): 자리(내 것일 때만)와 표를 지운다.
 * 접속 현황은 이것을 부르기 전에 먼저 지운다(presence.js의 stop).
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} uid 내 번호
 * @returns {Promise<void>} 이미 없어도, 끊겨 있어도 오류 없이 끝난다
 */
export async function leave(db, classId, uid) {
  if (!isClassId(classId)) return
  const mine = `members/${classId}/${uid}`
  const ticket = await read(db, mine)
  if (!ticket) return
  const seat = isSid(ticket.sid) ? `holder/${classId}/${ticket.sid}` : null
  const mineToo = seat !== null && (await read(db, seat)) === uid
  try {
    await inTime(update(ref(db), mineToo ? { [seat]: null, [mine]: null } : { [mine]: null }), 5000)
  } catch {
    // 읽고 쓰는 사이에 자리가 넘어갔으면 통째로 거절된다. 표만이라도 지운다
    if (mineToo) await inTime(set(ref(db, mine), null), 5000).catch(noop)
  }
}
