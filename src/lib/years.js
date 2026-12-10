// 학년도 교체 (docs/board-design.md 24장): 반 보관·되돌리기, 지난 학년도 지우기, 학년도 계산.
// 보관한 반: classes/{반}/arc = 학년도, mine/{uid}/old/{반} = 학년도. 자료는 하나도 지우지 않는다. 학생 쪽은 보안 규칙이 닫는다(표를 못 얻는다).
import { get, ref } from 'firebase/database'
import { deleteClass, readClass } from './classes.js'
import { isClassId, isJoinCode, isRoomCode } from './codes.js'
import { friendly, isDenied, mustBeOnline, problem, send } from './rooms.js'

const KST = 9 * 3600e3
export const YEAR_RANGE = { min: 2000, max: 2100 }
const RULES = '보관하려면 보안 규칙을 새로 게시해야 해요.'
const notMine = () => problem('bad-code', '반을 찾을 수 없어요.')
export const isYear = (year) => Number.isInteger(year) && year >= YEAR_RANGE.min && year <= YEAR_RANGE.max

/**
 * 그 시각의 학년도 (3월 1일 ~ 다음 해 2월 말, 한국 시각).
 * @param {number} ms
 * @returns {number} 예: 2027년 2월 → 2026
 */
export function schoolYearOf(ms) {
  const day = new Date(ms + KST)
  return day.getUTCMonth() >= 2 ? day.getUTCFullYear() : day.getUTCFullYear() - 1
}

/**
 * 보관할 때 적을 학년도의 처음 값: 그 반들의 가장 최근 수업의 학년도 (3월에 눌러도 지난 학년도가 나온다). 수업이 없으면 지금의 학년도.
 * @param {string[]} classIds
 * @param {Array<{ class: string | null, created: number }>} rooms 내 수업 목록
 * @param {number} now
 * @returns {number}
 */
export function archiveYearFor(classIds, rooms, now) {
  const last = rooms.filter((room) => classIds.includes(room.class)).reduce((max, room) => Math.max(max, room.created), 0)
  return schoolYearOf(last > 0 ? Math.min(last, now) : now)
}

/**
 * 보관한 반을 학년도별로 묶는다(새 학년도가 앞).
 * @param {{ [classId: string]: number }} old
 * @returns {Array<{ year: number, ids: string[] }>}
 */
export function groupByYear(old) {
  const years = new Map()
  for (const [id, year] of Object.entries(old ?? {})) years.set(year, [...(years.get(year) ?? []), id])
  return [...years].map(([year, ids]) => ({ year, ids: ids.sort() })).sort((a, b) => b.year - a.year)
}

/**
 * 지울 때가 된 학년도: 보관한 채로 한 학년도가 다 지났다 (2026학년도 → 2028년 3월부터).
 * @param {{ [classId: string]: number }} old
 * @param {number} now
 * @returns {number[]} 오래된 것부터
 */
export function overdueYears(old, now) {
  const year = schoolYearOf(now)
  return groupByYear(old)
    .map((group) => group.year)
    .filter((y) => year >= y + 2)
    .reverse()
}

/**
 * 반 하나를 보관한다. 한 번의 쓰기로: 보관 표시, 내 반 목록 → 보관한 반 목록, 학생의 반 고르기에서 빼기, 들어와 있던 학생·게스트 내보내기.
 * 명단·핀·수업·필기·차시 배정은 그대로 둔다. 이미 보관한 반에 다시 해도 된다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} classId
 * @param {number} year 학년도
 * @returns {Promise<void>} 수업이 열려 있으면 code 'bad-input'
 */
export async function archiveClass(db, uid, classId, year) {
  if (!isClassId(classId)) throw notMine()
  if (!isYear(year)) throw problem('bad-input', '학년도는 2026처럼 네 자리 숫자로 적어 주세요.')
  await mustBeOnline(db)
  const info = await readClass(db, classId)
  if (!info || info.owner !== uid) throw notMine()
  try {
    if ((await get(ref(db, `now/${classId}`))).exists()) throw problem('bad-input', `${info.name}의 수업이 열려 있어요. 수업을 먼저 끝내 주세요.`)
    const mine = (await get(ref(db, `mine/${uid}`))).val() ?? {}
    const updates = {
      [`classes/${classId}/arc`]: year,
      [`mine/${uid}/classes/${classId}`]: null,
      [`mine/${uid}/old/${classId}`]: year,
    }
    if (isJoinCode(mine.join)) updates[`join/${mine.join}/classes/${classId}`] = null
    for (const tree of ['members', 'holder', 'tries', 'guess', 'spent']) updates[`${tree}/${classId}`] = null
    // 지난 수업에 들어가 게스트 입장을 켜 둔 방이 있으면 함께 닫는다 (이미 지워진 방이 목록에 남아 있으면 읽기가 거절된다: 건너뛴다)
    const rooms = Object.entries(mine.rooms ?? {}).filter(([room, item]) => isRoomCode(room) && item?.class === classId)
    const keys = await Promise.all(
      rooms.map(([room]) =>
        get(ref(db, `guestkey/${room}`)).then(
          (snapshot) => snapshot.exists(),
          (error) => {
            if (isDenied(error)) return false
            throw error
          },
        ),
      ),
    )
    rooms.forEach(([room], index) => {
      if (!keys[index]) return
      updates[`guestkey/${room}`] = null
      updates[`guests/${room}`] = null
    })
    await send(db, updates)
  } catch (error) {
    throw friendly(error, `${info.name}을(를) 보관하지 못했어요. 잠시 뒤 다시 시도해 주세요.`, RULES)
  }
}

/**
 * 보관한 반을 되돌린다: 다시 내 반 목록과 학생의 반 고르기에 나온다. 핀이 남아 있어 학생은 쓰던 핀으로 들어온다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid
 * @param {string} classId
 * @returns {Promise<void>}
 */
export async function restoreClass(db, uid, classId) {
  if (!isClassId(classId)) throw notMine()
  await mustBeOnline(db)
  try {
    const join = (await get(ref(db, `mine/${uid}/join`))).val()
    const updates = { [`classes/${classId}/arc`]: null, [`mine/${uid}/old/${classId}`]: null, [`mine/${uid}/classes/${classId}`]: true }
    if (isJoinCode(join)) updates[`join/${join}/classes/${classId}`] = true
    await send(db, updates)
  } catch (error) {
    throw friendly(error, '반을 되돌리지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 반만 되돌릴 수 있어요.')
  }
}

/**
 * 지난 학년도를 완전히 지운다: 그 학년도로 보관한 반마다 수업·필기·명단·핀을 모두. 되돌릴 수 없다.
 * 도중에 끊기면 다시 불러 남은 것부터 이어서 지운다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid
 * @param {number} year
 * @param {(progress: { done: number, total: number, rooms: number, allRooms: number }) => void} [onProgress] done/total: 지운 반 / 모두. rooms/allRooms: 지금 지우는 반의 수업
 * @returns {Promise<void>}
 */
export async function deleteYear(db, uid, year, onProgress) {
  if (!isYear(year)) throw problem('bad-input', '학년도를 찾을 수 없어요.')
  await mustBeOnline(db)
  let ids
  try {
    const old = (await get(ref(db, `mine/${uid}/old`))).val() ?? {}
    ids = Object.keys(old).filter((id) => isClassId(id) && old[id] === year)
  } catch (error) {
    throw friendly(error, '지난 학년도를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  }
  for (const [index, id] of ids.entries()) {
    await deleteClass(db, uid, id, (rooms, allRooms) => onProgress?.({ done: index, total: ids.length, rooms, allRooms }))
  }
  onProgress?.({ done: ids.length, total: ids.length, rooms: 0, allRooms: 0 })
}
