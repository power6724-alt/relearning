// 코드와 키 만들기·모양 검사 (docs/board-design.md 17.2). Firebase도 화면도 모르는 순수 모듈이다.
// 여기의 모양은 보안 규칙(rules/build.mjs)과 짝이 맞아야 한다.

/** 코드에 쓰는 글자. 헷갈리는 글자(i, l, o, 0, 1)는 뺐다 */
export const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'
/** 핀은 숫자 4자리뿐이다 */
export const PIN_SHAPE = /^[0-9]{4}$/
/** 한 학생의 핀을 이만큼 틀리면 잠긴다(교사가 푼다) */
export const MAX_TRIES = 10
/** 한 기기가 한 수업에서 쓸 수 있는 시도 수 */
export const MAX_SPENT = 20

const CODE_BODY = '[a-hjkmnp-z2-9]{7}'
const CLASS_SHAPE = new RegExp(`^c${CODE_BODY}$`)
const JOIN_SHAPE = new RegExp(`^j${CODE_BODY}$`)
const ROOM_SHAPE = new RegExp(`^r${CODE_BODY}$`)
const SID_SHAPE = /^u[0-9]{3,8}$/
const DAY = 86400000
const KST_4AM_SHIFT = 18000000 // 한국 새벽 4시 = 세계 표준시 19시. 5시간을 더하면 하루의 0시가 된다

// 글자 n개를 고르게 뽑는다
function pick(n) {
  let out = ''
  const random = globalThis.crypto?.getRandomValues ? globalThis.crypto : null
  const bytes = new Uint8Array(16)
  while (out.length < n) {
    if (random) random.getRandomValues(bytes)
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
    for (const byte of bytes) {
      // 248 이상은 버린다 (31글자가 고르게 나오게)
      if (byte < 248 && out.length < n) out += CODE_CHARS[byte % CODE_CHARS.length]
    }
  }
  return out
}

/**
 * 새 코드를 만든다: 앞 글자 + 7글자. 반은 'c', 입장 코드는 'j', 방은 'r'.
 * @param {string} prefix 앞 글자
 * @returns {string}
 */
export function newCode(prefix) {
  return `${prefix}${pick(7)}`
}

/**
 * 게스트 열쇠를 만든다 (12글자).
 * @returns {string}
 */
export function newGuestKey() {
  return pick(12)
}

/**
 * 반 ID 모양인가 ('c' + 7글자).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isClassId(text) {
  return typeof text === 'string' && CLASS_SHAPE.test(text)
}

/**
 * 입장 코드 모양인가 ('j' + 7글자).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isJoinCode(text) {
  return typeof text === 'string' && JOIN_SHAPE.test(text)
}

/**
 * 방 코드 모양인가 ('r' + 7글자).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isRoomCode(text) {
  return typeof text === 'string' && ROOM_SHAPE.test(text)
}

/**
 * 학생 키 모양인가 ('u' + 학번 숫자 3~8자리).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isSid(text) {
  return typeof text === 'string' && SID_SHAPE.test(text)
}

/**
 * 반의 앞자리와 번호로 학생 키를 만든다. 예: ('108', 5) → 'u10805'. 앞자리가 비어 있으면 번호가 학번 전체다.
 * @param {string} p 반의 앞자리 (예: '108'. 없으면 '')
 * @param {number | string} number 번호(1~99) 또는 학번 전체
 * @returns {string | null} 학생 키. 만들 수 없는 입력이면 null
 */
export function sidOf(p, number) {
  const digits = String(number ?? '').trim()
  if (!/^[0-9]+$/.test(digits)) return null
  const prefix = String(p ?? '')
  let sid
  if (prefix === '') sid = `u${digits}`
  else {
    const n = Number(digits)
    if (n < 1 || n > 99) return null
    sid = `u${prefix}${String(n).padStart(2, '0')}`
  }
  return isSid(sid) ? sid : null
}

/**
 * 학생 키에서 학번을 꺼낸다. 예: 'u10805' → '10805'.
 * @param {string} sid
 * @returns {string} 학번. 학생 키가 아니면 ''
 */
export function studentNoOf(sid) {
  return isSid(sid) ? sid.slice(1) : ''
}

/**
 * 게스트의 "누구" 키 ('g' + 그 게스트의 번호). 필기 층과 접속 현황에서 쓴다.
 * @param {string} uid
 * @returns {string}
 */
export function guestWho(uid) {
  return `g${uid}`
}

/**
 * 가장 최근의 새벽 4시(한국 시각). 표는 이 시각 뒤에 받은 것만 힘이 있다(규칙과 같은 셈).
 * @param {number} nowMs 지금 (ms)
 * @returns {number} ms
 */
export function dayStart(nowMs) {
  return nowMs - ((nowMs + KST_4AM_SHIFT) % DAY)
}
