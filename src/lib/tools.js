// 수업 도구(docs/board-design.md 23장): 타이머·초시계·집중벨·학생 뽑기·학생 섞기.
// live/{방}의 timer·watch·bell·pick·open 칸을 읽고 쓴다. 쓰기는 방 주인(선생님)만 된다(보안 규칙).
// 시각은 모두 서버 시각(ms). 시간은 초마다 쓰지 않고, 시작·멈춤 때의 값으로 화면마다 계산한다.
import { ref, serverTimestamp, update } from 'firebase/database'

export const TOOL_KEYS = ['timer', 'watch', 'bell', 'pick', 'open']
export const MAX_TIMER_MS = (99 * 60 + 59) * 1000
export const MAX_CARDS = 60 // 한 번에 놓는 카드 수
export const SHUFFLE_MS = 1600 // 카드를 섞는 움직임
const NAME_LEN = 40 // 긴 외국 이름도 자르지 않는다 (글자 크기는 카드에 맞춰 줄인다)
const NAME_SHORT = 20 // 모두 합쳐 너무 길 때만
const PICK_LEN = 4000

const isMs = (n) => Number.isSafeInteger(n) && n >= 0

// ── 타이머 ─────────────────────────────────────────────

/**
 * @param {unknown} value live/{방}/timer
 * @returns {{ run: boolean, total: number, end: number, left: number } | null} run이면 end(끝나는 서버 시각), 아니면 left(남은 ms)
 */
export function parseTimer(value) {
  const m = typeof value === 'string' ? /^([rp]) (\d{1,8}) (\d{1,15})$/.exec(value) : null
  if (!m) return null
  const total = Number(m[2])
  const n = Number(m[3])
  return m[1] === 'r' ? { run: true, total, end: n, left: 0 } : { run: false, total, end: 0, left: Math.min(n, total) }
}

export const timerRunning = (total, end) => `r ${Math.round(total)} ${Math.round(end)}`
export const timerPaused = (total, left) => `p ${Math.round(total)} ${Math.round(left)}`

/** 남은 ms (끝났으면 0) */
export function timerLeft(timer, now) {
  if (!timer) return 0
  return timer.run ? Math.max(0, Math.min(timer.total, timer.end - now)) : timer.left
}

/** 남은 시간을 "05:00"으로. 5분을 맞추면 05:00부터 보이고, 정말 끝났을 때만 00:00이 되게 올림한다 */
export function clockText(ms) {
  const s = Math.ceil(ms / 1000)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

// ── 초시계 ─────────────────────────────────────────────

/**
 * @param {unknown} value live/{방}/watch
 * @returns {{ run: boolean, base: number, start: number } | null} base: 멈추기 전까지 쌓인 ms, start: 다시 간 서버 시각
 */
export function parseWatch(value) {
  if (typeof value !== 'string') return null
  const r = /^r (\d{1,12}) (\d{1,15})$/.exec(value)
  if (r) return { run: true, base: Number(r[1]), start: Number(r[2]) }
  const p = /^p (\d{1,12})$/.exec(value)
  return p ? { run: false, base: Number(p[1]), start: 0 } : null
}

export const watchRunning = (base, start) => `r ${Math.round(base)} ${Math.round(start)}`
export const watchPaused = (base) => `p ${Math.round(base)}`

/** 지난 ms */
export const watchElapsed = (watch, now) => (watch ? watch.base + (watch.run ? Math.max(0, now - watch.start) : 0) : 0)

/** 지난 시간을 "03:07.4"로 (한 시간이 넘으면 "1:02:03.4") */
export function elapsedText(ms) {
  const tenth = Math.floor(ms / 100)
  const s = Math.floor(tenth / 10)
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0')
  return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}.${tenth % 10}`
}

// ── 뽑기·섞기 ───────────────────────────────────────────

/** 0 이상 n 미만의 고른 난수 (나머지 쏠림이 없게 범위를 넘는 값은 버린다) */
export function randomBelow(n, random32 = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0]) {
  if (!(n > 1)) return 0
  const limit = Math.floor(0x1_0000_0000 / n) * n
  for (;;) {
    const x = random32()
    if (x < limit) return x % n
  }
}

/**
 * 고르게 섞은 새 배열.
 * @template T
 * @param {T[]} list
 * @param {(n: number) => number} [below]
 * @returns {T[]}
 */
export function shuffled(list, below = randomBelow) {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = below(i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * 지금 뽑을 수 있는 사람들.
 * @param {string[]} people 넣은 사람의 키
 * @param {string[]} used 앞서 뽑힌 사람(순서대로)
 * @param {boolean} repeat 중복 허용
 * @returns {string[]}
 */
export function poolOf(people, used, repeat) {
  if (repeat) return [...people]
  const gone = new Set(used)
  return people.filter((key) => !gone.has(key))
}

/**
 * 뽑는다. 돌려주는 순서가 뽑힌 순서다.
 * @param {string[]} pool 뽑을 수 있는 사람들
 * @param {number} count 몇 명
 * @param {boolean} repeat 중복 허용: 한 명 뽑을 때마다 모두를 다시 넣는다. 아니면 pool 인원까지만 뽑는다
 * @param {(n: number) => number} [below]
 * @returns {string[]}
 */
export function draw(pool, count, repeat, below = randomBelow) {
  if (pool.length === 0) return []
  if (repeat) return Array.from({ length: count }, () => pool[below(pool.length)])
  return shuffled(pool, below).slice(0, count)
}

const cutTo = (len) => (name) => [...String(name ?? '').trim()].slice(0, len).join('') || '이름 없음'
const names = (list) => (Array.isArray(list) && list.length <= MAX_CARDS && list.every((x) => typeof x === 'string') ? list : null)

/**
 * 함께 보는 뽑기·섞기 화면의 값을 글자열로.
 * @param {{ kind: 'pick' | 'mix', count?: number, of?: number, before?: string[], names?: string[] | null, at?: number | null }} show
 *   before: 앞서 뽑힌 이름(순서대로. 너무 길면 앞쪽부터 뺀다. 번호는 그대로 이어진다)
 * @returns {string}
 */
export function formatPick(show) {
  const text = pickText(show, cutTo(NAME_LEN))
  return text.length <= PICK_LEN ? text : pickText(show, cutTo(NAME_SHORT))
}

function pickText(show, cut) {
  const list = show.names ? show.names.slice(0, MAX_CARDS).map(cut) : null
  if (show.kind === 'mix') return JSON.stringify({ k: 's', n: list ?? [], at: Math.round(show.at ?? 0) })
  const before = (show.before ?? []).map(cut)
  const value = { k: 'p', c: show.count, of: show.of, b: before.length, h: before.slice(-MAX_CARDS), ...(list ? { n: list, at: Math.round(show.at ?? 0) } : null) }
  let text = JSON.stringify(value)
  while (text.length > PICK_LEN && value.h.length > 0) {
    value.h = value.h.slice(1)
    text = JSON.stringify(value)
  }
  return text
}

/**
 * @param {unknown} value live/{방}/pick
 * @returns {{ kind: 'pick' | 'mix', count: number, of: number, base: number, before: string[], names: string[] | null, at: number } | null}
 *   names가 null이면 아직 시작하지 않은 뽑기. base: 이번 뽑기 앞에 뽑힌 사람 수(순서 번호가 이어진다)
 */
export function parsePick(value) {
  if (typeof value !== 'string') return null
  let v
  try {
    v = JSON.parse(value)
  } catch {
    return null
  }
  if (!v || typeof v !== 'object') return null
  const list = names(v.n)
  const at = isMs(v.at) ? v.at : 0
  if (v.k === 's') return list && list.length > 0 ? { kind: 'mix', count: list.length, of: list.length, base: 0, before: [], names: list, at } : null
  if (v.k !== 'p' || !Number.isInteger(v.c) || v.c < 1 || v.c > MAX_CARDS) return null
  const before = names(v.h) ?? []
  return { kind: 'pick', count: list ? list.length : v.c, of: isMs(v.of) ? v.of : 0, base: isMs(v.b) ? v.b : before.length, before, names: list, at }
}

/** 카드 한 장이 열리고 다음 장이 열리기까지 (많이 뽑아도 9초 안에 다 열린다) */
export const revealGap = (count) => Math.min(900, 9000 / Math.max(1, count))

/**
 * 뽑기 화면이 지금 어디까지 왔나.
 * @param {number} elapsed 시작한 뒤 지난 ms
 * @param {number} count 카드 수
 * @returns {{ phase: 'shuffle' | 'reveal' | 'done', shown: number, next: number | null }} shown: 열린 카드 수, next: 다음 장면까지 남은 ms
 */
export function pickScene(elapsed, count) {
  if (elapsed < SHUFFLE_MS) return { phase: 'shuffle', shown: 0, next: SHUFFLE_MS - elapsed }
  const gap = revealGap(count)
  const shown = Math.min(count, Math.floor((elapsed - SHUFFLE_MS) / gap) + 1)
  if (shown >= count) return { phase: 'done', shown: count, next: null }
  return { phase: 'reveal', shown, next: SHUFFLE_MS + shown * gap - elapsed }
}

/** 섞기에서 열린 카드: 카드마다 참/거짓 */
export const parseOpen = (value, count) => Array.from({ length: count }, (_, i) => typeof value === 'string' && value[i] === '1')
export const formatOpen = (flags) => flags.map((on) => (on ? '1' : '0')).join('')

// ── 쓰기 ──────────────────────────────────────────────

/**
 * 수업 도구 칸을 쓴다(null이면 지운다). 끊겨 있어도 이 기기의 화면은 바로 바뀌고, 다시 연결되면 보낸다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {{ timer?: string | null, watch?: string | null, bell?: true | null, pick?: string | null, open?: string | null }} values bell: true면 서버 시각
 * @returns {Promise<void>}
 */
export function writeTools(db, room, values) {
  const updates = { ...values }
  if (updates.bell === true) updates.bell = serverTimestamp()
  return update(ref(db, `live/${room}`), updates)
}

/** 수업을 끝낼 때 함께 지울 칸들 (rooms.js의 endLesson과 같은 자리들) */
export const toolsCleared = (room) => Object.fromEntries(TOOL_KEYS.map((key) => [`live/${room}/${key}`, null]))
