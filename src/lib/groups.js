// 모둠 수업 (docs/board-design.md 22장): 편성 만들기(랜덤·이름순·저장한 구성 불러오기: 순수 함수), 모둠 수업 만들기·고치기,
// 시작·종료·이어하기·공유, 쓰기 멈춤, 선생님 따라보기, 듣기(watchActivity), 저장한 구성(teams).
// 여기서 쓰는 경로와 값은 보안 규칙(rules/build.mjs의 group·gink·gcur·teams)과 짝이 맞아야 한다. 화면은 DB에 직접 쓰지 않고 이 함수들을 부른다.
// 쓰기는 모두 update 한 번이다(22.5). 옛 보안 규칙에서는 거절된다 → 선생님 화면에 "보안 규칙을 새로 게시해야 해요"를 띄운다.
import { get, onChildAdded, onChildChanged, onChildRemoved, onDisconnect, ref, remove, serverTimestamp, set } from 'firebase/database'
import { isClassId, isRoomCode, isSid, newCode } from './codes.js'
import { friendly, mustBeOnline, problem, send, serverNow, watchValue } from './rooms.js'

/** 한 수업에서 만들 수 있는 모둠 수의 끝 (모둠 키 g01 ~ g40) */
export const MAX_GROUPS = 40

// 시작·이어하기·공유 때 "학생 쓰기 마감"을 이만큼 뒤로 (규칙은 하루까지 받는다)
const GROUP_HOURS = 12
const RULES_MESSAGE = '모둠 수업을 쓰려면 보안 규칙을 새로 게시해야 해요.'
// 학생·게스트가 부르는 쓰기가 거절됐을 때 (학생 화면에는 "규칙" 같은 말을 띄우지 않는다)
const STUDENT_DENIED = '지금은 모둠 판에 쓸 수 없어요. 선생님께 알려 주세요.'
const MAT_SHAPE = /^m[0-9]{1,4}$/
const GROUP_SHAPE = /^g[0-9]{2}$/
const GUEST_SHAPE = /^g[-0-9A-Za-z_]{1,128}$/
const AUTHOR_SHAPE = /^(u[0-9]{3,8}|g[-0-9A-Za-z_]{1,128}|t)$/
const TEAM_SHAPE = /^k[a-hjkmnp-z2-9]{7}$/
const MODES = ['random', 'name', 'manual']
const BOOK_MODES = ['one', 'each']
/** 모둠 판의 [+ 화이트보드]가 mats/{g}/m2에 쓰는 줄. 규칙(rules/build.mjs)은 꼭 이 값만 받는다 */
export const EXTRA_BOARD = '{"k":"w","t":"화이트보드 2","o":2}'
const TOPIC_MAX = 100
const TEAM_NAME_MAX = 30
const NICK_MAX = 20
const MAT_MAX = 2000

const badInput = (message) => problem('bad-input', message)
const noActivity = () => problem('bad-code', '모둠 수업을 찾을 수 없어요.')

// ── 순수 함수: 키, 편성, 설정 글자열 ─────────────────────────────────────

/**
 * 모둠 번호를 모둠 키로 바꾼다.
 * @param {number} n 1 ~ MAX_GROUPS
 * @returns {string | null} 3 → 'g03'. 범위 밖이거나 정수가 아니면 null
 */
export function groupKey(n) {
  return Number.isInteger(n) && n >= 1 && n <= MAX_GROUPS ? `g${String(n).padStart(2, '0')}` : null
}

/**
 * 모둠 키를 모둠 번호로 바꾼다.
 * @param {unknown} key
 * @returns {number | null} 'g03' → 3. 모둠 키가 아니면(g00, g41 포함) null
 */
export function groupNo(key) {
  if (typeof key !== 'string' || !GROUP_SHAPE.test(key)) return null
  const n = Number(key.slice(1))
  return n >= 1 && n <= MAX_GROUPS ? n : null
}

// 모둠 수를 확인한다. 사람보다 모둠이 많아도 된다(남는 모둠은 비어 있다. 늦게 온 게스트를 넣을 수 있다)
function checkCount(n) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_GROUPS) throw badInput(`모둠 수는 1~${MAX_GROUPS} 사이로 정해 주세요.`)
}

// 사람 목록에서 "누구" 키만 꺼낸다 (같은 사람이 두 번 있으면 한 번만)
function whoList(people) {
  if (!Array.isArray(people)) throw new TypeError('편성: people은 [{ who }] 배열이어야 합니다')
  const seen = new Set()
  const out = []
  for (const person of people) {
    const who = person?.who
    if (typeof who !== 'string' || who === '' || seen.has(who)) continue
    seen.add(who)
    out.push(person)
  }
  return out
}

// 차례대로 늘어선 사람들을 앞 모둠부터 채운다: 모둠마다 인원이 많아야 1명 차이 (앞 모둠들이 1명씩 더 많다)
function fillInOrder(list, n) {
  const out = {}
  const base = Math.floor(list.length / n)
  const extra = list.length % n
  let at = 0
  for (let g = 1; g <= n; g++) {
    const size = base + (g <= extra ? 1 : 0)
    for (let i = 0; i < size; i++) out[list[at++].who] = groupKey(g)
  }
  return out
}

/**
 * 랜덤 편성. 모둠마다 인원은 많아야 1명 차이다. 사람보다 모둠이 많으면 뒤 모둠들은 비어 있다.
 * @param {Array<{ who: string }>} people 명단 전체(접속하지 않은 학생 포함) + 들어와 있는 게스트
 * @param {number} n 모둠 수 (1 ~ MAX_GROUPS. 사람 수보다 커도 된다)
 * @param {() => number} [random] 0 이상 1 미만의 난수 (시험용)
 * @returns {{ [who: string]: string }} 사람 → 모둠 키
 */
export function composeRandom(people, n, random = Math.random) {
  checkCount(n)
  const list = whoList(people)
  // 피셔-예이츠 섞기
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return fillInOrder(list, n)
}

/**
 * 이름순 편성: 이름(가나다순)으로 늘어세워 1모둠부터 채운다. 모둠마다 인원은 많아야 1명 차이다.
 * @param {Array<{ who: string, name: string }>} people
 * @param {number} n 모둠 수 (1 ~ MAX_GROUPS)
 * @returns {{ [who: string]: string }}
 */
export function composeByName(people, n) {
  checkCount(n)
  const list = whoList(people).sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), 'ko') || compareWho(a.who, b.who))
  return fillInOrder(list, n)
}

// 학생은 번호순, 그 뒤에 게스트 (게스트끼리는 키 순)
function compareWho(a, b) {
  const sa = isSid(a)
  const sb = isSid(b)
  if (sa && sb) return Number(a.slice(1)) - Number(b.slice(1)) || (a < b ? -1 : a > b ? 1 : 0)
  if (sa !== sb) return sa ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * 저장해 둔 구성을 오늘의 사람들에게 입힌다. 구성에 있는 사람은 그 모둠에, 구성에 없는 사람(전학 온 학생, 게스트)은
 * 그때 인원이 가장 적은 모둠(같으면 번호가 작은 모둠)에 넣는다. 오늘 명단에 없는 사람(전학 간 학생)은 빠진다.
 * @param {Array<{ who: string }>} people
 * @param {{ n: number, who: { [sid: string]: string } }} team 저장한 구성
 * @returns {{ [who: string]: string }}
 */
export function applyTeam(people, team) {
  const n = Number(team?.n)
  checkCount(n)
  const saved = team?.who && typeof team.who === 'object' ? team.who : {}
  const list = whoList(people)
  const out = {}
  const sizes = new Array(n + 1).fill(0)
  const unknown = []
  for (const { who } of list) {
    const g = groupNo(saved[who])
    if (g !== null && g <= n) {
      out[who] = groupKey(g)
      sizes[g] += 1
    } else unknown.push(who)
  }
  unknown.sort(compareWho)
  for (const who of unknown) {
    let best = 1
    for (let g = 2; g <= n; g++) if (sizes[g] < sizes[best]) best = g
    out[who] = groupKey(best)
    sizes[best] += 1
  }
  return out
}

/**
 * 편성을 모둠별 사람 목록으로 바꾼다. 사람이 있는 모둠만 들어 있다.
 * @param {{ [who: string]: string }} assignment 사람 → 모둠 키
 * @returns {{ [group: string]: string[] }} 모둠 키 → 사람들 (학생은 번호순, 그 뒤에 게스트)
 */
export function membersOf(assignment) {
  const out = {}
  for (const [who, g] of Object.entries(assignment ?? {})) {
    if (groupNo(g) === null) continue
    ;(out[g] ??= []).push(who)
  }
  for (const list of Object.values(out)) list.sort(compareWho)
  return Object.fromEntries(Object.keys(out).sort().map((g) => [g, out[g]]))
}

/**
 * 모둠 수업의 설정(cfg 칸)을 글자열로 만든다.
 * @param {{ topic: string, n: number, mode: 'random' | 'name' | 'manual', bookMode: 'one' | 'each' }} cfg topic: 주제(앞뒤 빈칸을 떼고 100자까지)
 * @returns {string} '{"t":주제,"n":모둠 수,"mode":…,"bm":…}'. 값이 틀리면 code 'bad-input'인 오류를 던진다
 */
export function formatCfg({ topic, n, mode, bookMode } = {}) {
  checkCount(n)
  if (!MODES.includes(mode)) throw badInput('구성 방법을 골라 주세요.')
  if (!BOOK_MODES.includes(bookMode)) throw badInput('교재 등록 방법을 골라 주세요.')
  return JSON.stringify({ t: String(topic ?? '').trim().slice(0, TOPIC_MAX), n, mode, bm: bookMode })
}

/**
 * cfg 글자열을 읽는다.
 * @param {unknown} text
 * @returns {{ topic: string, n: number, mode: 'random' | 'name' | 'manual', bookMode: 'one' | 'each' } | null} 읽을 수 없으면 null
 */
export function parseCfg(text) {
  if (typeof text !== 'string') return null
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || typeof raw.t !== 'string') return null
  if (!Number.isInteger(raw.n) || raw.n < 1 || raw.n > MAX_GROUPS) return null
  if (!MODES.includes(raw.mode) || !BOOK_MODES.includes(raw.bm)) return null
  return { topic: raw.t, n: raw.n, mode: raw.mode, bookMode: raw.bm }
}

/**
 * 수업 자료 목록(meta/{방}/mats)에 넣는 모둠 수업 자료의 줄.
 * @param {{ title: string, order: number }} line title: 주제, order: 목록에서의 순서
 * @returns {string} '{"k":"g","t":주제,"o":순서}'
 */
export function groupLine({ title, order } = {}) {
  return JSON.stringify({ k: 'g', t: String(title ?? '').trim().slice(0, TOPIC_MAX), o: Number.isFinite(order) ? order : 0 })
}

/**
 * 모둠 판 하나를 여는 저장소(createRtdbStore의 scope)가 읽고 쓰는 자리.
 * @param {string} room
 * @param {string} act 모둠 수업 자료의 키 (m5)
 * @param {string} g 모둠 키 (g03)
 * @returns {{ ink: string, mats: string, live: string, wet: null, props: null }} wet·props가 null: 쓰는 중인 선·쪽 회전이 없다
 */
export function groupScope(room, act, g) {
  return { ink: `gink/${room}/${act}/${g}`, mats: `group/${room}/${act}/mats/${g}`, live: `group/${room}/${act}/live/${g}`, wet: null, props: null }
}

// ── DB ────────────────────────────────────────────────────────────

function checkWhere(room, act) {
  if (!isRoomCode(room)) throw problem('bad-code', '수업을 찾을 수 없어요.')
  if (typeof act !== 'string' || !MAT_SHAPE.test(act)) throw noActivity()
}

function checkGroup(g) {
  if (groupNo(g) === null) throw problem('bad-code', '모둠을 찾을 수 없어요.')
}

const base = (room, act) => `group/${room}/${act}`

async function write(db, updates, fallback, denied = RULES_MESSAGE) {
  await mustBeOnline(db)
  try {
    await send(db, updates)
  } catch (error) {
    throw friendly(error, fallback, denied)
  }
}

async function readActivity(db, room, act) {
  try {
    return (await get(ref(db, base(room, act)))).val()
  } catch (error) {
    throw friendly(error, '모둠 수업을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.', RULES_MESSAGE)
  }
}

// cfg의 모둠 키들 (g01 ~ gNN)
function groupsOf(value) {
  const cfg = parseCfg(value?.cfg)
  if (!cfg) return []
  return Array.from({ length: cfg.n }, (_, i) => groupKey(i + 1))
}

// 받은 값을 알릴 모양으로: 모양이 틀린 칸은 버린다
function shapeActivity(value) {
  if (!value || typeof value !== 'object') return null
  const who = {}
  for (const [person, g] of Object.entries(value.who ?? {})) if (groupNo(g) !== null && (isSid(person) || GUEST_SHAPE.test(person))) who[person] = g
  const nick = {}
  for (const [person, name] of Object.entries(value.nick ?? {})) if (typeof name === 'string' && GUEST_SHAPE.test(person)) nick[person] = name
  const mats = {}
  for (const [g, list] of Object.entries(value.mats ?? {})) {
    if (groupNo(g) === null || !list || typeof list !== 'object') continue
    for (const [mat, text] of Object.entries(list)) if (MAT_SHAPE.test(mat) && typeof text === 'string') (mats[g] ??= {})[mat] = text
  }
  const live = {}
  for (const [g, item] of Object.entries(value.live ?? {})) {
    if (groupNo(g) === null || !item || typeof item !== 'object') continue
    live[g] = {
      at: typeof item.at === 'string' ? item.at : null,
      follow: item.follow === true,
      allowInk: item.allowInk !== false,
      until: typeof item.until === 'number' ? item.until : null,
    }
  }
  const authors = {}
  for (const [g, list] of Object.entries(value.authors ?? {})) {
    if (groupNo(g) === null || !list || typeof list !== 'object') continue
    const keys = Object.keys(list).filter((who) => list[who] === true && AUTHOR_SHAPE.test(who))
    if (keys.length) authors[g] = keys.sort()
  }
  return {
    cfg: parseCfg(value.cfg),
    state: value.state === 'run' || value.state === 'done' ? value.state : 'ready',
    t0: typeof value.t0 === 'number' ? value.t0 : null,
    who,
    nick,
    mats,
    live,
    authors,
    share: groupNo(value.share) !== null ? value.share : null,
    shareInk: value.shareInk === true,
  }
}

/**
 * 모둠 수업 하나를 계속 듣는다 (방에 들어온 사람이면 읽는다).
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act 모둠 수업 자료의 키
 * @param {(activity: {
 *   cfg: { topic: string, n: number, mode: string, bookMode: string } | null,
 *   state: 'ready' | 'run' | 'done', t0: number | null,
 *   who: { [who: string]: string }, nick: { [guestWho: string]: string },
 *   mats: { [group: string]: { [mat: string]: string } },
 *   live: { [group: string]: { at: string | null, follow: boolean, allowInk: boolean, until: number | null } },
 *   authors: { [group: string]: string[] }, share: string | null, shareInk: boolean } | null) => void} fn 없으면 null
 * @param {(error: Error) => void} [onError] 듣기가 거절됐을 때(옛 보안 규칙 포함). 그 뒤로는 알림이 없다
 * @returns {() => void} 해제
 */
export function watchActivity(db, room, act, fn, onError) {
  checkWhere(room, act)
  return watchValue(db, base(room, act), shapeActivity, fn, onError)
}

// 편성 값을 검사해 깨끗한 새 객체로
function cleanWho(who, n) {
  const out = {}
  for (const [person, g] of Object.entries(who ?? {})) {
    const no = groupNo(g)
    if (!(isSid(person) || GUEST_SHAPE.test(person))) throw badInput('편성에 알 수 없는 사람이 있어요.')
    if (no === null || no > n) throw badInput('편성에 없는 모둠이 있어요.')
    out[person] = g
  }
  return out
}

/**
 * 모둠 수업을 만들거나 고친다 (설정·편성·게스트 이름·모둠별 자료). 처음 만들면 state는 'ready'다.
 * 진행 중('run')에는 편성에 아직 없는 사람을 넣는 것만 된다(옮기기·빼기·모둠 수 바꾸기는 시작 전·종료 뒤에).
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act 모둠 수업 자료의 키
 * @param {{ cfg: string | { topic: string, n: number, mode: string, bookMode: string }, who: { [who: string]: string },
 *   nick?: { [guestWho: string]: string }, mats?: { [group: string]: { [mat: string]: string } } }} activity
 *   nick: 게스트의 이름(1~20자). mats: 모둠별 자료 줄(예 { g01: { m1: 교재 줄 } }). 준 칸만 쓴다(학생이 더한 m2는 남는다)
 * @returns {Promise<void>} 입력이 틀리면 code 'bad-input', 옛 보안 규칙이면 code 'denied'
 */
export async function saveActivity(db, room, act, { cfg, who, nick = {}, mats = {} } = {}) {
  checkWhere(room, act)
  const cfgText = typeof cfg === 'string' ? cfg : formatCfg(cfg)
  const parsed = parseCfg(cfgText)
  if (!parsed) throw badInput('모둠 수업 설정이 올바르지 않아요.')
  const people = cleanWho(who, parsed.n)
  await mustBeOnline(db)
  const now = await readActivity(db, room, act)
  const path = base(room, act)
  const updates = { [`${path}/cfg`]: cfgText, [`${path}/who`]: people }
  if (!now) updates[`${path}/state`] = 'ready'
  else if (now.state === 'run') {
    const before = now.who ?? {}
    const was = parseCfg(now.cfg)
    if (was && was.n !== parsed.n) throw badInput('모둠 수업이 진행 중일 때는 모둠 수를 바꿀 수 없어요. [모둠 종료] 뒤에 고쳐 주세요.')
    for (const [person, g] of Object.entries(before)) {
      if (people[person] !== g) throw badInput('모둠 수업이 진행 중일 때는 모둠을 옮길 수 없어요. [모둠 종료] 뒤에 고쳐 주세요.')
    }
  }
  const names = {}
  for (const [person, name] of Object.entries(nick ?? {})) {
    const clean = String(name ?? '').trim().slice(0, NICK_MAX)
    if (GUEST_SHAPE.test(person) && clean && people[person]) names[person] = clean
  }
  updates[`${path}/nick`] = names
  for (const [g, list] of Object.entries(mats ?? {})) {
    checkGroup(g)
    for (const [mat, text] of Object.entries(list ?? {})) {
      if (!MAT_SHAPE.test(mat) || typeof text !== 'string' || text.length > MAT_MAX) throw badInput('모둠 자료가 올바르지 않아요.')
      updates[`${path}/mats/${g}/${mat}`] = text
    }
  }
  await write(db, updates, '모둠 수업을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 모둠 수업을 시작한다(시작 전·종료 → 진행 중, [이어하기]도 이것). 한 번의 쓰기로: state, t0(서버 시각), live/{방}/group(수업 전체를 잠근다),
 * 설정의 모든 모둠의 live/{g}(follow: false, allowInk: true, until: 지금 + 12시간), 공유(share·shareInk) 지우기.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @returns {Promise<void>} 이미 진행 중이면 모든 모둠의 until만 새로 쓴다 (다른 것은 바꾸지 않는다)
 */
export async function startActivity(db, room, act) {
  checkWhere(room, act)
  await mustBeOnline(db)
  const now = await readActivity(db, room, act)
  if (!now) throw noActivity()
  if (now.state === 'run') {
    await refreshUntil(db, room, act, now)
    return
  }
  const path = base(room, act)
  const until = (await serverNow(db)) + GROUP_HOURS * 3600e3
  const updates = {
    [`${path}/state`]: 'run',
    [`${path}/t0`]: serverTimestamp(),
    [`live/${room}/group`]: act,
    [`${path}/share`]: null,
    [`${path}/shareInk`]: null,
  }
  // 칸마다 쓴다: 선생님이 마지막으로 있던 자리(at)는 남긴다
  for (const g of groupsOf(now)) {
    updates[`${path}/live/${g}/follow`] = false
    updates[`${path}/live/${g}/allowInk`] = true
    updates[`${path}/live/${g}/until`] = until
  }
  await write(db, updates, '모둠 수업을 시작하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

// 학생 쓰기 마감(until)을 지금 + 12시간으로 새로 쓴다: 진행 중이면 모든 모둠, 공유 중이면 공유하는 모둠. 쓸 것이 없으면 false
async function refreshUntil(db, room, act, now) {
  const groups = new Set(now.state === 'run' ? groupsOf(now) : [])
  if (groupNo(now.share) !== null) groups.add(now.share)
  if (groups.size === 0) return false
  const path = base(room, act)
  const until = (await serverNow(db)) + GROUP_HOURS * 3600e3
  const updates = {}
  for (const g of groups) updates[`${path}/live/${g}/until`] = until
  await write(db, updates, '모둠 수업을 이어 가지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  return true
}

/**
 * 선생님이 모둠 활동이 살아 있는 방에 (다시) 들어올 때 부른다: 학생 쓰기 마감(live/{g}/until)을 지금 + 12시간으로 새로 쓴다.
 * 진행 중이면 설정의 모든 모둠, 공유 중이면 공유하는 모둠. 다른 칸은 바꾸지 않는다. 한 번의 쓰기.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act 모둠 수업 자료의 키 (live/{방}/group의 값)
 * @returns {Promise<boolean>} 새로 썼으면 true, 진행 중도 공유 중도 아니면(또는 모둠 수업이 없으면) false
 */
export async function refreshActivity(db, room, act) {
  checkWhere(room, act)
  await mustBeOnline(db)
  const now = await readActivity(db, room, act)
  if (!now) return false
  return refreshUntil(db, room, act, now)
}

/**
 * 모둠 수업을 끝낸다(진행 중 → 종료). 한 번의 쓰기로: state 'done', live/{방}/group 지우기(학생은 수업 판으로 돌아간다), 모든 모둠의 follow 끄기.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @returns {Promise<void>} 진행 중이 아니면 아무것도 하지 않는다
 */
export async function endActivity(db, room, act) {
  checkWhere(room, act)
  await mustBeOnline(db)
  const now = await readActivity(db, room, act)
  if (!now) throw noActivity()
  if (now.state !== 'run') return
  const path = base(room, act)
  const updates = { [`${path}/state`]: 'done', [`live/${room}/group`]: null }
  for (const g of groupsOf(now)) updates[`${path}/live/${g}/follow`] = false
  await write(db, updates, '모둠 수업을 끝내지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 끝난 모둠 수업에서 한 모둠의 판을 반 전체에 공유한다([공유하기]). 한 번의 쓰기로: share, live/{방}/group,
 * 그 모둠의 live(follow: true, allowInk: false, until: 지금 + 12시간), shareInk 지우기. 다른 모둠을 공유하던 중이면 그 모둠의 follow를 끈다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @param {string} g 모둠 키
 * @returns {Promise<void>} 종료 상태가 아니면 code 'bad-input'
 */
export async function shareGroup(db, room, act, g) {
  checkWhere(room, act)
  checkGroup(g)
  await mustBeOnline(db)
  const now = await readActivity(db, room, act)
  if (!now) throw noActivity()
  if (now.state !== 'done') throw badInput('모둠 수업을 끝낸 뒤에 공유할 수 있어요.')
  const path = base(room, act)
  const until = (await serverNow(db)) + GROUP_HOURS * 3600e3
  const updates = {
    [`${path}/share`]: g,
    [`${path}/shareInk`]: null,
    [`live/${room}/group`]: act,
    [`${path}/live/${g}/follow`]: true,
    [`${path}/live/${g}/allowInk`]: false,
    [`${path}/live/${g}/until`]: until,
  }
  if (groupNo(now.share) !== null && now.share !== g) updates[`${path}/live/${now.share}/follow`] = false
  await write(db, updates, '모둠 판을 공유하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 공유 중인 판에 "학생 드로잉 허용"을 켜고 끈다: shareInk와 그 모둠의 live/{g}/allowInk를 함께.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @param {string} g 공유 중인 모둠
 * @param {boolean} on
 * @returns {Promise<void>}
 */
export async function setShareInk(db, room, act, g, on) {
  checkWhere(room, act)
  checkGroup(g)
  const path = base(room, act)
  await write(db, { [`${path}/shareInk`]: Boolean(on), [`${path}/live/${g}/allowInk`]: Boolean(on) }, '학생 드로잉 허용을 바꾸지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 공유를 그만둔다([뒤로 가기]): share·shareInk 지우기, live/{방}/group 지우기, 공유하던 모둠의 follow 끄기.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @returns {Promise<void>}
 */
export async function stopShare(db, room, act) {
  checkWhere(room, act)
  await mustBeOnline(db)
  const now = await readActivity(db, room, act)
  if (!now) throw noActivity()
  const path = base(room, act)
  const updates = { [`${path}/share`]: null, [`${path}/shareInk`]: null, [`live/${room}/group`]: null }
  if (groupNo(now.share) !== null) updates[`${path}/live/${now.share}/follow`] = false
  await write(db, updates, '공유를 끝내지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 쓰기 멈춤을 켜고 끈다 (live/{g}/allowInk). g가 'all'이면 설정의 모든 모둠을 한 번의 쓰기로.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @param {string} g 모둠 키 또는 'all'
 * @param {boolean} paused true면 멈춘다
 * @returns {Promise<void>}
 */
export async function setPause(db, room, act, g, paused) {
  checkWhere(room, act)
  if (g !== 'all') checkGroup(g)
  const path = base(room, act)
  const groups = g === 'all' ? groupsOf(await readActivity(db, room, act)) : [g]
  if (groups.length === 0) throw noActivity()
  const updates = {}
  for (const key of groups) updates[`${path}/live/${key}/allowInk`] = !paused
  await write(db, updates, '쓰기 멈춤을 바꾸지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * [선생님 따라보기] 스위치 (live/{g}/follow). 켜 둔 동안은 연결이 끊기면 서버가 끄도록 맡겨 둔다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @param {string} g 모둠 키
 * @returns {{ set: (on: boolean) => Promise<void>, release: () => Promise<void> }}
 *   set(on): 켜고 끈다. release(): 켜져 있으면 끄고 끊김 맡김을 거둔다(모둠 판에서 나갈 때 부른다)
 */
export function leadControl(db, room, act, g) {
  checkWhere(room, act)
  checkGroup(g)
  const node = ref(db, `${base(room, act)}/live/${g}/follow`)
  const quiet = () => {}
  let on = false
  let stopWatch = null
  const fail = (error) => {
    throw friendly(error, '선생님 따라보기를 바꾸지 못했어요. 잠시 뒤 다시 시도해 주세요.', RULES_MESSAGE)
  }
  // 켜 둔 동안: 다시 연결될 때마다 "끊기면 끄기"를 다시 걸고(끊길 때 서버가 이미 껐다) 켜진 값을 다시 쓴다
  function watchReconnect() {
    if (stopWatch) return
    let first = true
    stopWatch = watchValue(
      db,
      '.info/connected',
      (value) => value === true,
      (connected) => {
        const again = !first
        first = false
        if (!connected || !on || !again) return
        onDisconnect(node)
          .set(false)
          .then(() => (on ? set(node, true) : undefined))
          .catch(quiet)
      },
      quiet,
    )
  }
  function stopReconnect() {
    if (stopWatch) stopWatch()
    stopWatch = null
  }
  async function turn(next) {
    on = next
    try {
      if (next) {
        await onDisconnect(node).set(false)
        await set(node, true)
        watchReconnect()
      } else {
        stopReconnect()
        // 먼저 끈 값을 쓰고, 그다음 맡김을 거둔다 (그 사이에 끊겨도 꺼진 채로 남는다)
        await set(node, false)
        await onDisconnect(node).cancel()
      }
    } catch (error) {
      fail(error)
    }
  }
  return {
    set: (next) => turn(Boolean(next)),
    release: () => (on ? turn(false) : Promise.resolve()),
  }
}

/**
 * 이 모둠 판에 쓰러 들어온 사람으로 나를 올린다 (authors/{g}/{who} = true). 여러 번 불러도 된다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @param {string} g 모둠 키
 * @param {string} who 내 키 (학생 키, 게스트 키, 선생님은 't')
 * @returns {Promise<void>}
 */
export async function markAuthor(db, room, act, g, who) {
  checkWhere(room, act)
  checkGroup(g)
  if (typeof who !== 'string' || !AUTHOR_SHAPE.test(who)) throw problem('bad-code', '누구인지 알 수 없어요.')
  try {
    await set(ref(db, `${base(room, act)}/authors/${g}/${who}`), true)
  } catch (error) {
    throw friendly(error, '모둠 판에 들어가지 못했어요. 잠시 뒤 다시 시도해 주세요.', who === 't' ? RULES_MESSAGE : STUDENT_DENIED)
  }
}

/**
 * 모둠 판에 화이트보드를 하나 더한다 (mats/{g}/m2, 한 번만). 모둠원(진행 중)과 선생님이 부른다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @param {string} g 모둠 키
 * @returns {Promise<boolean>} 더했으면 true, 이미 있으면 false
 */
export async function addExtraBoard(db, room, act, g) {
  checkWhere(room, act)
  checkGroup(g)
  await mustBeOnline(db)
  const node = ref(db, `${base(room, act)}/mats/${g}/m2`)
  const exists = () => get(node).then((snapshot) => snapshot.exists())
  try {
    if (await exists()) return false
    await set(node, EXTRA_BOARD)
    return true
  } catch (error) {
    // 같은 때에 다른 모둠원이 먼저 더했으면 규칙이 거절한다("아직 없을 때만"): 이미 있으면 false
    if (await exists().catch(() => false)) return false
    throw friendly(error, '화이트보드를 더하지 못했어요. 잠시 뒤 다시 시도해 주세요.', STUDENT_DENIED)
  }
}

// ── 커서 (gcur/{방}/{자료}/{모둠}/{사람}, 22.6) ───────────────────────────

const CURSOR_MAX = 60 // 규칙과 같다
const CURSOR_SHAPE = /^(m[0-9]{1,4})-p([0-9]{3}) (-?[0-9]{1,5}),(-?[0-9]{1,5})(?: (.+))?$/
const CURSOR_GAP_MS = 250 // 한 사람이 1초에 4번까지

/**
 * 커서 자리를 gcur 글자열로: "m1-p003 812,440" (판 단위 정수). 이름을 주면 뒤에 붙인다(선생님 이름: 학생 화면이 명단에서 찾을 수 없다).
 * @param {{ material: string, pageIndex: number, x: number, y: number }} at
 * @param {string} [name] 붙일 이름 (60자를 넘지 않게 자른다)
 * @returns {string | null} 모양이 틀리면 null
 */
export function formatCursor(at, name = '') {
  if (!at || typeof at.material !== 'string' || !MAT_SHAPE.test(at.material)) return null
  if (!Number.isInteger(at.pageIndex) || at.pageIndex < 0 || at.pageIndex > 998) return null
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return null
  const clamp = (v) => Math.max(-99999, Math.min(99999, Math.round(v)))
  const head = `${at.material}-p${String(at.pageIndex + 1).padStart(3, '0')} ${clamp(at.x)},${clamp(at.y)}`
  const tail = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, CURSOR_MAX - head.length - 1)
  return tail ? `${head} ${tail}` : head
}

/**
 * gcur 글자열을 커서 자리로 되돌린다.
 * @param {unknown} text
 * @returns {{ material: string, pageIndex: number, x: number, y: number, name: string } | null} 모양이 틀리면 null
 */
export function parseCursor(text) {
  if (typeof text !== 'string' || text.length > CURSOR_MAX) return null
  const found = CURSOR_SHAPE.exec(text)
  if (!found) return null
  const pageIndex = Number(found[2]) - 1
  if (pageIndex < 0) return null
  return { material: found[1], pageIndex, x: Number(found[3]), y: Number(found[4]), name: found[5]?.trim() ?? '' }
}

/**
 * 내 커서를 gcur에 쓰는 곳. 0.25초에 한 번까지, 바뀌었을 때만 쓴다. 연결될 때마다 "끊기면 지우기"를 걸고, 닫으면 지운다.
 * 쓰기가 거절돼도(공유가 끝났다 등) 조용히 넘어간다: 커서는 없어도 되는 것이다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @param {string} g 모둠 키
 * @param {string} who 내 키 (학생·게스트 키, 선생님 't')
 * @param {{ name?: string, gapMs?: number }} [options] name: 글자열 뒤에 붙일 이름(선생님)
 * @returns {{ move: (at: { material: string, pageIndex: number, x: number, y: number } | null) => void, close: () => void, stats: () => { sent: number } }}
 *   move(null): 판을 떠났다(커서를 지운다)
 */
export function writeCursor(db, room, act, g, who, { name = '', gapMs = CURSOR_GAP_MS } = {}) {
  checkWhere(room, act)
  checkGroup(g)
  if (typeof who !== 'string' || !AUTHOR_SHAPE.test(who)) throw problem('bad-code', '누구인지 알 수 없어요.')
  const node = ref(db, `gcur/${room}/${act}/${g}/${who}`)
  const quiet = () => {}
  let last = null // 마지막으로 보낸 글자열 (null = 지워져 있다)
  let pending // 보낼 글자열 (undefined = 보낼 것 없음)
  let lastAt = -Infinity
  let timer = 0
  let closed = false
  let sent = 0
  const stopConnected = watchValue(
    db,
    '.info/connected',
    (value) => value === true,
    (connected) => {
      if (connected && !closed) onDisconnect(node).remove().catch(quiet)
    },
    quiet,
  )
  function flush() {
    timer = 0
    if (closed || pending === undefined) return
    const text = pending
    pending = undefined
    if (text === last) return
    last = text
    lastAt = Date.now()
    sent += 1
    const op = text === null ? remove(node) : set(node, text)
    op.catch(quiet)
  }
  return {
    move(at) {
      if (closed) return
      const text = at ? formatCursor(at, name) : null
      if (at && text === null) return
      pending = text
      if (timer) return
      const wait = lastAt + gapMs - Date.now()
      if (wait <= 0) flush()
      else timer = setTimeout(flush, wait)
    },
    close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      stopConnected()
      if (last !== null) remove(node).catch(quiet)
      onDisconnect(node).cancel().catch(quiet)
    },
    stats: () => ({ sent }),
  }
}

/**
 * 한 모둠 판의 커서들을 듣는다 (모둠 판이 열려 있는 동안만).
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {string} act
 * @param {string} g 모둠 키
 * @param {(who: string, cursor: { material: string, pageIndex: number, x: number, y: number, name: string } | null) => void} fn 사라지면 null
 * @param {(error: Error) => void} [onError] 듣기가 거절됐을 때 한 번
 * @returns {() => void} 해제
 */
export function watchCursors(db, room, act, g, fn, onError) {
  checkWhere(room, act)
  checkGroup(g)
  const node = ref(db, `gcur/${room}/${act}/${g}`)
  let failed = false
  const fail = (error) => {
    if (failed) return
    failed = true
    onError?.(error)
  }
  const put = (snapshot) => fn(snapshot.key, parseCursor(snapshot.val()))
  const drop = (snapshot) => fn(snapshot.key, null)
  const offs = [onChildAdded(node, put, fail), onChildChanged(node, put, fail), onChildRemoved(node, drop, fail)]
  return () => {
    for (const off of offs) off()
  }
}

// ── 저장한 모둠 구성 (teams/{반}/{구성}) ───────────────────────────────

function checkClass(classId) {
  if (!isClassId(classId)) throw problem('bad-code', '반을 찾을 수 없어요.')
}

/**
 * 이 반에 저장한 모둠 구성들을 계속 듣는다 (반 주인만).
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {(teams: Array<{ id: string, name: string, n: number, who: { [sid: string]: string }, at: number }>) => void} fn 새로 저장한 것이 앞
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchTeams(db, classId, fn, onError) {
  checkClass(classId)
  const shape = (value) =>
    Object.entries(value ?? {})
      .filter(([id, team]) => TEAM_SHAPE.test(id) && team && typeof team.name === 'string')
      .map(([id, team]) => {
        const who = {}
        for (const [sid, g] of Object.entries(team.who ?? {})) if (isSid(sid) && groupNo(g) !== null) who[sid] = g
        return { id, name: team.name, n: Number(team.n) || 1, who, at: Number(team.at) || 0 }
      })
      .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1))
  return watchValue(db, `teams/${classId}`, shape, fn, onError)
}

/**
 * 모둠 구성을 이름 붙여 저장한다 ([구성 저장]). 학생만 담는다(게스트는 다음 수업에 없다).
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {{ name: string, n: number, who: { [who: string]: string } }} team name: 1~30자, n: 모둠 수, who: 편성(게스트는 빼고 저장한다)
 * @returns {Promise<string>} 구성 키 ('k' + 7글자)
 */
export async function saveTeam(db, classId, { name, n, who } = {}) {
  checkClass(classId)
  const clean = String(name ?? '').trim()
  if (clean.length < 1 || clean.length > TEAM_NAME_MAX) throw badInput(`구성 이름은 1~${TEAM_NAME_MAX}자로 적어 주세요.`)
  checkCount(n)
  const students = {}
  for (const [sid, g] of Object.entries(who ?? {})) {
    const no = groupNo(g)
    if (isSid(sid) && no !== null && no <= n) students[sid] = g
  }
  const id = newCode('k')
  await write(db, { [`teams/${classId}/${id}`]: { name: clean, n, who: students, at: serverTimestamp() } }, '구성을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  return id
}

/**
 * 저장한 모둠 구성을 지운다.
 * @param {import('firebase/database').Database} db
 * @param {string} classId
 * @param {string} id 구성 키
 * @returns {Promise<void>}
 */
export async function deleteTeam(db, classId, id) {
  checkClass(classId)
  if (typeof id !== 'string' || !TEAM_SHAPE.test(id)) throw problem('bad-code', '구성을 찾을 수 없어요.')
  await write(db, { [`teams/${classId}/${id}`]: null }, '구성을 지우지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

