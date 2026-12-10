// 수업 설계(차시)와 설정: 교시 시각·수업 길이, 과목·단원 목록, 반의 과목·시간표, 차시 저장·지우기, [수업 입장], [수업 시작]
// (docs/board-design.md 18.2 ~ 18.5). 화면은 DB에 직접 쓰지 않고 이 함수들을 부른다.
// 여기서 쓰는 경로와 값은 보안 규칙(rules/build.mjs)과 짝이 맞아야 한다. 오류는 rooms.js와 같다: 우리말 message + code.
import { get, ref, serverTimestamp } from 'firebase/database'
import { CODE_CHARS, isClassId, isRoomCode, newCode } from './codes.js'
import { friendly, isDenied, lookupRoom, mustBeOnline, openLesson, problem, send, watchValue } from './rooms.js'
import { LEN_RANGE, formatBells, formatTimetable, kstDayStart, parseBells, parseTimetable } from './schedule.js'

/** 수업 길이를 정하지 않았을 때(분) */
export const DEFAULT_LEN = 50
/** 칸마다 최대 길이 (규칙과 같다) */
export const LIMITS = Object.freeze({ subjectName: 20, units: 30000, title: 100, topic: 200, notice: 1000, path: 300, mat: 2000, info: 2000 })

const SUBJECT_SHAPE = new RegExp(`^s[${CODE_CHARS}]{7}$`)
const LESSON_SHAPE = new RegExp(`^l[${CODE_CHARS}]{7}$`)
const MAT_SHAPE = /^m[0-9]{1,4}$/
const noop = () => {}
const NOT_TEACHER = '이 계정은 아직 선생님으로 등록되지 않았어요.'
const badInput = (message) => problem('bad-input', message)

/**
 * 과목 키 모양인가 ('s' + 7글자).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isSubjectId(text) {
  return typeof text === 'string' && SUBJECT_SHAPE.test(text)
}

/**
 * 차시 키 모양인가 ('l' + 7글자).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isLessonId(text) {
  return typeof text === 'string' && LESSON_SHAPE.test(text)
}

// 쓰기 한 번: 끊겨 있으면 시작하지 않고, 실패하면 보여 줄 수 있는 우리말 오류로 바꾼다
async function write(db, updates, fallback, denied) {
  await mustBeOnline(db)
  try {
    await send(db, updates)
  } catch (error) {
    throw friendly(error, fallback, denied)
  }
}

// 거절된 까닭이 "등록 안 된 교사"인가
async function notTeacher(db, uid) {
  const registered = await get(ref(db, `teachers/${uid}`)).then((snapshot) => snapshot.val() === true, () => true)
  return !registered
}

// ── 설정 (18.5 "설정") ──────────────────────────────────────────

const shapeLen = (value) => (Number.isInteger(value) && value >= LEN_RANGE.min && value <= LEN_RANGE.max ? value : DEFAULT_LEN)
const shapeSubjects = (value) =>
  Object.entries(value ?? {})
    .filter(([id, item]) => isSubjectId(id) && typeof item?.name === 'string')
    .map(([id, item]) => ({ id, name: item.name, units: typeof item.units === 'string' ? item.units : '' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko') || (a.id < b.id ? -1 : 1))

/**
 * 내 설정(교시 시각, 수업 길이, 과목들)을 계속 듣는다. 세 가지를 다 받은 뒤부터 알린다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {(settings: { bells: string[], len: number, subjects: Array<{ id: string, name: string, units: string }> }) => void} fn
 *   bells: 1교시부터의 시작 시각 'HH:MM'(없으면 []), len: 수업 길이(분. 정하지 않았으면 50), subjects: 이름순
 * @param {(error: Error) => void} [onError] 한 번만 부른다
 * @returns {() => void} 해제
 */
export function watchSettings(db, uid, fn, onError) {
  const got = {}
  let failed = false
  const fail = (error) => {
    if (failed) return
    failed = true
    onError?.(error)
  }
  const emit = () => {
    if ('bells' in got && 'len' in got && 'subjects' in got) fn({ bells: parseBells(got.bells), len: shapeLen(got.len), subjects: shapeSubjects(got.subjects) })
  }
  const stops = ['bells', 'len', 'subjects'].map((key) =>
    watchValue(db, `mine/${uid}/${key}`, (value) => value, (value) => {
      got[key] = value
      emit()
    }, fail),
  )
  return () => stops.forEach((stop) => stop())
}

/**
 * 교시 시작 시각과 수업 길이를 한 번에 저장한다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {Array<string | null>} bells 1교시부터의 시각 ('09:00' 또는 '9:00'. 끝의 빈 칸은 버린다. 모두 비우면 시각을 지운다)
 * @param {number} len 수업 길이(분, 10~240의 정수)
 * @returns {Promise<void>} 입력이 틀리면 code 'bad-input'
 */
export async function saveBells(db, uid, bells, len) {
  const text = formatBells(bells)
  const minutes = Number(len)
  if (!Number.isInteger(minutes) || minutes < LEN_RANGE.min || minutes > LEN_RANGE.max) throw badInput(`수업 길이는 ${LEN_RANGE.min}~${LEN_RANGE.max}분으로 적어 주세요.`)
  await write(db, { [`mine/${uid}/bells`]: text, [`mine/${uid}/len`]: minutes }, '설정을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.', NOT_TEACHER)
}

/**
 * 과목 하나를 만들거나 고친다 (이름과 단원 목록).
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {{ id?: string, name: string, units?: string }} subject id가 없으면 새로 만든다. name: 1~20자, units: 단원 목록 글자열(30000자 이하)
 * @returns {Promise<string>} 과목 키 ('s' + 7글자)
 */
export async function saveSubject(db, uid, { id, name, units = '' } = {}) {
  if (id !== undefined && id !== null && !isSubjectId(id)) throw problem('bad-code', '과목을 찾을 수 없어요.')
  const clean = String(name ?? '').trim()
  if (clean.length < 1 || clean.length > LIMITS.subjectName) throw badInput(`과목 이름은 1~${LIMITS.subjectName}자로 적어 주세요.`)
  const text = String(units ?? '').replace(/\r\n?/g, '\n')
  if (text.length > LIMITS.units) throw badInput(`단원 목록이 너무 길어요. ${LIMITS.units}자까지 적을 수 있어요.`)
  const key = id ?? newCode('s')
  await write(db, { [`mine/${uid}/subjects/${key}`]: { name: clean, units: text } }, '과목을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.', NOT_TEACHER)
  return key
}

/**
 * 과목을 지운다. 그 과목을 고른 내 반들의 과목도 같은 쓰기에서 지운다(차시에 적힌 과목은 그대로 둔다: 수업명은 이미 만들어져 있다).
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} id 과목 키
 * @returns {Promise<void>}
 */
export async function deleteSubject(db, uid, id) {
  if (!isSubjectId(id)) throw problem('bad-code', '과목을 찾을 수 없어요.')
  await mustBeOnline(db)
  const updates = { [`mine/${uid}/subjects/${id}`]: null }
  try {
    const classes = Object.keys((await get(ref(db, `mine/${uid}/classes`))).val() ?? {}).filter(isClassId)
    const subjects = await Promise.all(classes.map((c) => get(ref(db, `classes/${c}/subject`)).then((snapshot) => snapshot.val(), () => null)))
    classes.forEach((c, index) => {
      if (subjects[index] === id) updates[`classes/${c}/subject`] = null
    })
  } catch (error) {
    throw friendly(error, '과목을 지우지 못했어요. 잠시 뒤 다시 시도해 주세요.', NOT_TEACHER)
  }
  await write(db, updates, '과목을 지우지 못했어요. 잠시 뒤 다시 시도해 주세요.', NOT_TEACHER)
}

/**
 * 반의 과목을 정한다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string | null} subjectId 과목 키. null이면 과목 없음
 * @returns {Promise<void>}
 */
export async function setClassSubject(db, classId, subjectId) {
  if (!isClassId(classId)) throw problem('bad-code', '반을 찾을 수 없어요.')
  if (subjectId !== null && subjectId !== undefined && !isSubjectId(subjectId)) throw problem('bad-code', '과목을 찾을 수 없어요.')
  await write(db, { [`classes/${classId}/subject`]: subjectId ?? null }, '반의 과목을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 반만 고칠 수 있어요.')
}

/**
 * 반 시간표를 저장한다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {{ [weekday: string]: number[] } | string | null} tt 요일(1=월 … 7=일) → 교시들(1~10). 글자열('1:3,5;3:2')도 받는다. 비었으면 시간표를 지운다
 * @returns {Promise<void>} 입력이 틀리면 code 'bad-input'
 */
export async function setTimetable(db, classId, tt) {
  if (!isClassId(classId)) throw problem('bad-code', '반을 찾을 수 없어요.')
  const text = formatTimetable(typeof tt === 'string' ? parseTimetable(tt) : tt)
  await write(db, { [`classes/${classId}/tt`]: text }, '시간표를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 반만 고칠 수 있어요.')
}

// ── 차시 (18.2 lessons/{차시}) ─────────────────────────────────────

const str = (value) => (typeof value === 'string' ? value : '')

/**
 * DB의 차시 값을 화면이 쓰는 모양으로 바꾼다.
 * @param {string} id
 * @param {any} value
 * @returns {object | null}
 */
function shapeLesson(id, value) {
  if (!value || typeof value !== 'object' || typeof value.owner !== 'string') return null
  const mats = {}
  for (const [key, text] of Object.entries(value.mats ?? {})) if (MAT_SHAPE.test(key) && typeof text === 'string') mats[key] = text
  const classes = {}
  for (const [key, entry] of Object.entries(value.classes ?? {})) {
    if (!isClassId(key) || !Number.isFinite(entry?.at)) continue
    classes[key] = { at: entry.at, ...(isRoomCode(entry.room) ? { room: entry.room } : {}), ...(entry.done === true ? { done: true } : {}) }
  }
  return {
    id,
    s: isSubjectId(value.s) ? value.s : null,
    no: Number(value.no) || 0,
    u: str(value.u),
    title: str(value.title),
    topic: str(value.topic),
    notice: str(value.notice),
    mats,
    classes,
    created: Number(value.created) || 0,
  }
}

const byNumber = (a, b) => a.no - b.no || a.created - b.created || (a.id < b.id ? -1 : 1)

/**
 * 내 차시들을 계속 듣는다. 기기를 바꿔도 같은 목록이 보인다(mine/{uid}/lessons 목록으로 찾는다).
 * 모든 차시를 한 번씩 받은 뒤부터 알린다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {(lessons: Array<{ id: string, s: string | null, no: number, u: string, title: string, topic: string, notice: string,
 *   mats: { [mat: string]: string }, classes: { [classId: string]: { at: number, room?: string, done?: true } }, created: number }>) => void} fn
 *   차시 번호순(같으면 만든 순). s: 과목 키(없으면 null), u: 단원 경로 'a|b|c', mats: 자료 키 → 자료 JSON 글자열,
 *   classes: 배정한 반 → { at: 시작 시각(ms), room: 입장한 뒤의 방, done: 끝낸 수업 }
 * @param {(error: Error) => void} [onError] 목록 듣기가 거절되거나 끊겼을 때
 * @returns {() => void} 해제
 */
export function watchLessons(db, uid, fn, onError) {
  const items = new Map() // 차시 키 → { stop, loaded, value }
  let stopped = false
  const emit = () => {
    if (stopped) return
    for (const item of items.values()) if (!item.loaded) return
    fn([...items.values()].map((item) => item.value).filter(Boolean).sort(byNumber))
  }
  const stopIndex = watchValue(
    db,
    `mine/${uid}/lessons`,
    (value) => Object.keys(value ?? {}).filter(isLessonId),
    (ids) => {
      const wanted = new Set(ids)
      for (const [id, item] of items) {
        if (wanted.has(id)) continue
        item.stop()
        items.delete(id)
      }
      for (const id of ids) {
        if (items.has(id)) continue
        const item = { stop: noop, loaded: false, value: null }
        items.set(id, item)
        item.stop = watchValue(
          db,
          `lessons/${id}`,
          (value) => shapeLesson(id, value),
          (value) => {
            item.loaded = true
            item.value = value
            emit()
          },
          () => {
            // 목록에만 남고 차시는 지워졌다(읽기가 거절된다). 없는 것으로 친다
            item.loaded = true
            item.value = null
            emit()
          },
        )
      }
      emit()
    },
    onError,
  )
  return () => {
    stopped = true
    stopIndex()
    for (const item of items.values()) item.stop()
    items.clear()
  }
}

/**
 * 차시 하나를 읽는다.
 * @param {import('firebase/database').Database} db
 * @param {string} id 차시 키
 * @returns {Promise<object | null>} watchLessons의 한 줄과 같은 모양. 없거나 내 것이 아니면 null
 */
export async function readLesson(db, id) {
  if (!isLessonId(id)) return null
  try {
    return shapeLesson(id, (await get(ref(db, `lessons/${id}`))).val())
  } catch (error) {
    // 없는 차시도 "주인이 내가 아님"으로 거절된다
    if (isDenied(error)) return null
    throw friendly(error, '수업 설계를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  }
}

// 저장할 차시의 칸들을 검사하고 다듬는다
function cleanLesson(lesson) {
  const no = Number(lesson.no)
  if (!Number.isInteger(no) || no < 1 || no > 999) throw badInput('차시 번호는 1~999 사이의 숫자로 적어 주세요.')
  const title = String(lesson.title ?? '').trim()
  if (title.length < 1 || title.length > LIMITS.title) throw badInput(`수업명은 1~${LIMITS.title}자로 적어 주세요.`)
  const topic = String(lesson.topic ?? '').trim()
  if (topic.length > LIMITS.topic) throw badInput(`학습주제는 ${LIMITS.topic}자까지 적을 수 있어요.`)
  const notice = String(lesson.notice ?? '').replace(/\r\n?/g, '\n').trim()
  if (notice.length > LIMITS.notice) throw badInput(`공지는 ${LIMITS.notice}자까지 적을 수 있어요.`)
  const u = String(lesson.u ?? '')
  if (u.length > LIMITS.path) throw badInput('단원 이름이 너무 길어요. 단원 목록에서 짧게 고쳐 주세요.')
  const s = lesson.s === undefined || lesson.s === null || lesson.s === '' ? null : lesson.s
  if (s !== null && !isSubjectId(s)) throw badInput('과목을 찾을 수 없어요. 과목을 다시 골라 주세요.')
  const mats = {}
  for (const [key, text] of Object.entries(lesson.mats ?? {})) {
    if (!MAT_SHAPE.test(key)) throw badInput('자료 번호가 올바르지 않아요.')
    if (typeof text !== 'string' || text.length > LIMITS.mat) throw badInput('자료 하나의 정보가 너무 길어요. 제목을 줄여 주세요.')
    mats[key] = text
  }
  const classes = {}
  for (const [key, entry] of Object.entries(lesson.classes ?? {})) {
    if (!isClassId(key)) throw badInput('배정할 반을 찾을 수 없어요.')
    if (!Number.isFinite(entry?.at)) throw badInput('배정한 반의 날짜와 시간을 정해 주세요.')
    classes[key] = Math.round(entry.at)
  }
  return { no, title, topic, notice, u, s, mats, classes }
}

/** 새 차시의 키를 하나 만든다. 설계 화면이 처음 열릴 때 한 번 만들어 저장할 때마다 같은 키를 쓴다(느린 와이파이에서 두 번 눌러도 차시가 둘이 되지 않게) */
export const newLessonId = () => newCode('l')

/**
 * 차시를 저장한다. 한 번의 쓰기로 차시 + 내 차시 목록(mine/{uid}/lessons).
 * 새 차시는 통째로 쓴다. 있는 차시는 **칸마다** 쓴다: 배정한 반의 room·done은 쓰지 않으므로, 설계 화면을 연 사이(또는 저장하는 바로 그 순간)
 * 다른 기기에서 입장·끝내기·방 지우기를 해도 방 연결이 끊기지 않는다. 지금 내 반이 아닌 반(그 사이 지운 반)의 배정은 버린다.
 * 보관한 반(24장)의 배정은 쓰지도 지우지도 않는다: 지난해 설계를 고쳐 써도 보관한 반의 차시 ↔ 수업 연결이 그대로 남는다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {{ id?: string, s?: string | null, no: number, u?: string, title: string, topic?: string, notice?: string,
 *   mats?: { [mat: string]: string }, classes?: { [classId: string]: { at: number } } }} lesson
 *   id가 없거나 create가 참이면 새로 만든다(create: 설계 화면이 미리 만든 키로 처음 저장). id가 있는데 서버에 없으면(다른 기기에서 지웠다) code 'bad-code'. no: 1~999, title: 1~100자, topic: 200자, notice: 1000자, u: 단원 경로(units.js의 unitPath) 300자,
 *   mats: 자료 키(m1, m2 …) → 자료 JSON 글자열(2000자), classes: 배정할 반 → { at: 시작 시각(ms) }
 * @returns {Promise<string>} 차시 키 ('l' + 7글자). 입력이 틀리면 code 'bad-input', 남의 반을 배정했거나 남의 차시면 'denied'
 */
export async function saveLesson(db, uid, lesson = {}) {
  if (lesson.id !== undefined && lesson.id !== null && !isLessonId(lesson.id)) throw problem('bad-code', '수업 설계를 찾을 수 없어요.')
  const clean = cleanLesson(lesson)
  const id = lesson.id ?? newCode('l')
  await mustBeOnline(db)
  const before = lesson.id ? await readLesson(db, id) : null
  if (lesson.id && !before && !lesson.create) throw problem('bad-code', '수업 설계를 찾을 수 없어요. 다른 기기에서 지웠을 수 있어요.')
  // 지금 내 반만 배정한다 (편집하는 사이 다른 기기에서 지운 반이 남아 있으면 규칙이 저장을 통째로 거절한다)
  const myClasses = await get(ref(db, `mine/${uid}/classes`)).then((snapshot) => snapshot.val() ?? {}, () => null)
  const old = await get(ref(db, `mine/${uid}/old`)).then(
    (snapshot) => snapshot.val() ?? {},
    (error) => {
      throw friendly(error, '수업 설계를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
    },
  )
  const assigned = Object.entries(clean.classes).filter(([key]) => old[key] === undefined && (myClasses === null || myClasses[key] === true))
  // 버린 반 가운데 아직 있는 반(남의 반)이 있으면 조용히 버리지 않고 거절한다
  for (const [key] of Object.entries(clean.classes)) {
    if (old[key] !== undefined || assigned.some(([k]) => k === key)) continue
    const exists = await get(ref(db, `classes/${key}/owner`)).then((snapshot) => snapshot.exists(), () => true)
    if (exists) throw problem('denied', '수업 설계를 저장하지 못했어요. 내 반에만 배정할 수 있어요.')
  }
  const updates = { [`mine/${uid}/lessons/${id}`]: true }
  if (!before) {
    const value = { owner: uid, no: clean.no, title: clean.title, created: serverTimestamp() }
    if (clean.s) value.s = clean.s
    if (clean.u) value.u = clean.u
    if (clean.topic) value.topic = clean.topic
    if (clean.notice) value.notice = clean.notice
    if (Object.keys(clean.mats).length > 0) value.mats = clean.mats
    if (assigned.length > 0) value.classes = Object.fromEntries(assigned.map(([key, at]) => [key, { at }]))
    updates[`lessons/${id}`] = value
  } else {
    const at = (field) => `lessons/${id}/${field}`
    updates[at('owner')] = uid
    updates[at('no')] = clean.no
    updates[at('title')] = clean.title
    updates[at('s')] = clean.s || null
    updates[at('u')] = clean.u || null
    updates[at('topic')] = clean.topic || null
    updates[at('notice')] = clean.notice || null
    updates[at('mats')] = Object.keys(clean.mats).length > 0 ? clean.mats : null
    for (const [key, time] of assigned) updates[at(`classes/${key}/at`)] = time
    for (const key of Object.keys(before.classes)) if (old[key] === undefined && !assigned.some(([k]) => k === key)) updates[at(`classes/${key}`)] = null
  }
  try {
    await send(db, updates)
    return id
  } catch (error) {
    if (isDenied(error) && (await notTeacher(db, uid))) throw problem('not-teacher', NOT_TEACHER, error)
    throw friendly(error, '수업 설계를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.', '수업 설계를 저장하지 못했어요. 내 반에만 배정할 수 있어요.')
  }
}

/**
 * 차시를 지운다. 이미 수업한 반의 방과 필기는 남는다(방은 지난 수업으로 남는다).
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} id 차시 키
 * @returns {Promise<void>} 이미 지워진 차시면 목록에서만 빼고 조용히 끝난다
 */
export async function deleteLesson(db, uid, id) {
  if (!isLessonId(id)) throw problem('bad-code', '수업 설계를 찾을 수 없어요.')
  await write(db, { [`lessons/${id}`]: null, [`mine/${uid}/lessons/${id}`]: null }, '수업 설계를 지우지 못했어요. 잠시 뒤 다시 시도해 주세요.', '내 수업 설계만 지울 수 있어요.')
}

// ── 대기 화면 정보 (18.2 meta/{방}/info) ──────────────────────────────

/**
 * 대기 화면 정보를 JSON 글자열로 만든다: {"t":수업명,"no":차시,"topic":…,"notice":…,"at":시작 시각}.
 * 2000자를 넘으면(줄바꿈이 아주 많은 공지) 공지 끝을 줄인다.
 * @param {{ title: string, no: number, topic?: string, notice?: string, at: number }} info
 * @returns {string}
 */
export function formatInfo({ title, no, topic = '', notice = '', at }) {
  let rest = String(notice ?? '')
  const make = () => JSON.stringify({ t: String(title ?? ''), no: Number(no) || 0, topic: String(topic ?? ''), notice: rest, at: Number(at) || 0 })
  let text = make()
  while (text.length > LIMITS.info && rest.length > 0) {
    rest = rest.slice(0, Math.max(0, rest.length - (text.length - LIMITS.info) - 1))
    text = make()
  }
  return text
}

/**
 * 대기 화면 정보를 읽는다.
 * @param {unknown} text meta/{방}/info
 * @returns {{ title: string, no: number, topic: string, notice: string, at: number | null } | null} 읽을 수 없으면 null
 */
export function parseInfo(text) {
  if (typeof text !== 'string') return null
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  return { title: str(raw.t), no: Number.isInteger(raw.no) ? raw.no : 0, topic: str(raw.topic), notice: str(raw.notice), at: Number.isFinite(raw.at) && raw.at > 0 ? raw.at : null }
}

/**
 * 방의 대기 상태를 계속 듣는다 (교사·학생·게스트 모두 읽을 수 있다). 두 가지를 다 받은 뒤부터 알린다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {(waiting: { started: boolean, info: { title: string, no: number, topic: string, notice: string, at: number | null } | null }) => void} fn
 *   started: false면 대기 화면(값이 없으면 시작한 것으로 본다: 4번까지의 방과 빈 수업), info: 없으면 null
 * @param {(error: Error) => void} [onError] 한 번만 부른다 (수업이 끝나 표가 지워지면 학생에게 온다)
 * @returns {() => void} 해제
 */
export function watchWaiting(db, room, fn, onError) {
  const got = {}
  let failed = false
  const fail = (error) => {
    if (failed) return
    failed = true
    onError?.(error)
  }
  const emit = () => {
    if ('started' in got && 'info' in got) fn({ started: got.started, info: got.info })
  }
  const stops = [
    watchValue(db, `live/${room}/started`, (value) => value !== false, (value) => {
      got.started = value
      emit()
    }, fail),
    watchValue(db, `meta/${room}/info`, parseInfo, (value) => {
      got.info = value
      emit()
    }, fail),
  ]
  return () => stops.forEach((stop) => stop())
}

// ── [수업 입장], [수업 시작] (18.4) ─────────────────────────────────

/**
 * [수업 입장]: 그 반의 이 차시 수업을 연다. 배정에 방이 있고 방이 남아 있으면 이어서 열고(시작 여부는 그대로),
 * 없으면 새 방을 만들어 한 번의 쓰기로 연다: 열린 수업 표시 + live(시작 전: started false) + 설계의 자료 복사(없으면 화이트보드) + 대기 화면 정보
 * + 차시 배정의 room. 그 반에 다른 수업이 열려 있으면 아무것도 하지 않고 opened: false로 그 방을 알려 준다(화면이 묻고 끝낸 뒤 다시 부른다).
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} lessonId 차시 키
 * @param {string} classId 반
 * @returns {Promise<{ room: string, resumed: boolean, opened: boolean }>} room: 들어갈 방(/t/{방}). resumed: 지난 방을 이어서 열었다.
 *   opened가 false면 room은 그 반에 이미 열려 있는 다른 수업의 방이다
 */
export async function enterLesson(db, uid, lessonId, classId) {
  if (!isLessonId(lessonId)) throw problem('bad-code', '수업 설계를 찾을 수 없어요.')
  if (!isClassId(classId)) throw problem('bad-code', '반을 찾을 수 없어요.')
  await mustBeOnline(db)
  const lesson = await readLesson(db, lessonId)
  if (!lesson) throw problem('bad-code', '수업 설계를 찾을 수 없어요. 지워졌을 수 있어요.')
  const entry = lesson.classes[classId]
  if (!entry) throw badInput('이 반에 배정되지 않은 수업이에요. 수업 설계에서 반을 먼저 배정해 주세요.')
  let open = null
  try {
    open = (await get(ref(db, `now/${classId}/room`))).val()
  } catch (error) {
    throw friendly(error, '수업을 열지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  }
  if (isRoomCode(open) && open !== entry.room) return { room: open, resumed: false, opened: false }
  if (entry.room) {
    const found = await lookupRoom(db, entry.room)
    if (found.exists && found.owner === uid && found.class === classId) {
      const result = await openLesson(db, uid, classId, entry.room)
      return { ...result, resumed: result.opened && result.room === entry.room }
    }
  }
  const result = await openLesson(db, uid, classId, undefined, {
    lesson: lessonId,
    mats: Object.keys(lesson.mats).length > 0 ? lesson.mats : null,
    info: formatInfo({ title: lesson.title, no: lesson.no, topic: lesson.topic, notice: lesson.notice, at: entry.at }),
    started: false,
  })
  return { ...result, resumed: false }
}

/**
 * [수업 시작]: 대기 화면을 끝내고 판서로 바꾼다(학생 화면도 저절로 바뀐다).
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @returns {Promise<void>}
 */
export async function startLesson(db, room) {
  if (!isRoomCode(room)) throw problem('bad-code', '수업 주소가 올바르지 않아요.')
  await write(db, { [`live/${room}/started`]: true }, '수업을 시작하지 못했어요. 잠시 뒤 다시 시도해 주세요.', '이 수업은 다른 선생님 계정으로 만들었어요.')
}

// ── 차시 목록을 보여 줄 때 쓰는 셈 (순수) ───────────────────────────────

/**
 * 한 반 배정의 상태 (18.4 "상태").
 * @param {{ at: number, room?: string, done?: boolean } | null | undefined} entry 차시의 그 반 배정
 * @param {string | null} openRoom 그 반에 지금 열려 있는 방(now/{반}/room. 없으면 null)
 * @param {number} now 지금(ms)
 * @returns {'live' | 'done' | 'late' | 'planned' | null} 진행 / 종료 / 예정 · 지남 / 예정. 배정이 없으면 null
 */
export function lessonStatus(entry, openRoom, now) {
  if (!entry) return null
  if (entry.room && openRoom === entry.room) return 'live'
  if (entry.done) return 'done'
  return entry.at < now ? 'late' : 'planned'
}

/**
 * 반 카드의 "다음 수업": 그 반의 배정 가운데 끝나지 않았고(done 아님) 오늘(한국 시각 0시) 이후에 시작하는, 가장 이른 것.
 * (지난날에 입장하지 않은 배정은 다음 수업으로 보이지 않는다)
 * @param {Array<{ classes: object }>} lessons watchLessons가 준 목록
 * @param {string} classId
 * @param {number} now 지금(ms)
 * @returns {{ lesson: object, entry: { at: number, room?: string, done?: true } } | null}
 */
export function nextLesson(lessons, classId, now) {
  const from = kstDayStart(now)
  let best = null
  for (const lesson of lessons ?? []) {
    const entry = lesson.classes?.[classId]
    if (!entry || entry.done || entry.at < from) continue
    if (!best || entry.at < best.entry.at) best = { lesson, entry }
  }
  return best
}

/**
 * 새 차시의 번호: 같은 과목의 가장 큰 번호 + 1 (없으면 1).
 * @param {Array<{ s: string | null, no: number }>} lessons
 * @param {string | null} subjectId
 * @returns {number} 999를 넘지 않는다
 */
export function nextNumber(lessons, subjectId) {
  let max = 0
  for (const lesson of lessons ?? []) if ((lesson.s ?? null) === (subjectId ?? null) && lesson.no > max) max = lesson.no
  return Math.min(999, max + 1)
}

/**
 * 반에 배정된 차시들을 시작 시각순으로 (반 화면의 차시 목록).
 * @param {Array<{ classes: object }>} lessons
 * @param {string} classId
 * @returns {Array<{ lesson: object, entry: { at: number, room?: string, done?: true } }>}
 */
export function lessonsOfClass(lessons, classId) {
  return (lessons ?? [])
    .filter((lesson) => lesson.classes?.[classId])
    .map((lesson) => ({ lesson, entry: lesson.classes[classId] }))
    .sort((a, b) => a.entry.at - b.entry.at || byNumber(a.lesson, b.lesson))
}
