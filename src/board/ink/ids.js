// 선 ID 만들기 (docs/board-design.md 4.3).
//
// Firebase push ID와 같은 모양이다: 시각 8글자(밀리초, 큰 자리 먼저) + 무작위 12글자 = 20글자.
// 글자순이 곧 만든 순서이고, 만든 순서가 곧 겹치는 순서다.
//
// Firebase SDK를 쓰지 않고 직접 만든다. SDK는 처음 부르는 순간 서버에 연결해서
// 동시 접속 100개 중 하나를 쓰기 때문이다(2번의 판서 화면은 Firebase에 연결하지 않는다).
import { ALPHABET } from './codec.js'

const TIME_CHARS = 8
const RANDOM_CHARS = 12
const MAX_TIME = 64 ** TIME_CHARS - 1 // 8글자에 담기는 가장 큰 시각 (2^48 - 1 밀리초, 서기 10889년)
const FIRST_CHAR = ALPHABET[0] // '-'
const LAST_CHAR = ALPHABET[63] // 'z'
const ID_CHARS_ONLY = /^[-0-9A-Z_a-z]*$/
// RTDB는 "빼기 기호 + 숫자"로만 된 키를 정수로 보고 다른 키보다 앞에 놓는다(앞에 0이 아무리 많아도).
// 그런 ID는 겹치는 순서가 뒤집히므로 만들지 않는다.
const LOOKS_LIKE_INTEGER = /^-?[0-9]+$/
const FIRST_LETTER = 'A' // 숫자 글자('0'~'9')보다 큰 첫 글자

// 브라우저(http 주소 포함)와 Node 모두에 있는 난수. Math.random은 쓰지 않는다(겹칠 수 있다).
function cryptoRandomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n))
}

function timeChars(ms) {
  let t = Math.floor(ms)
  // 시계가 숫자가 아닌 값을 주면(3번에서 서버 시각 보정값이 아직 없을 때 등) 기기 시계로 버틴다.
  // 여기서 오류를 내면 펜을 대도 선이 시작되지 않는다.
  if (!(t >= 0 && t < Infinity)) t = Math.max(0, Math.floor(Date.now()))
  if (t > MAX_TIME) t = MAX_TIME
  let chars = ''
  for (let i = 0; i < TIME_CHARS; i++) {
    const d = t % 64
    chars = ALPHABET[d] + chars
    t = (t - d) / 64
  }
  return chars
}

function randomChars(randomBytes) {
  const bytes = randomBytes(RANDOM_CHARS)
  if (bytes === null || typeof bytes !== 'object' || !(bytes.length >= RANDOM_CHARS)) {
    throw new TypeError(`선 ID: randomBytes(${RANDOM_CHARS})는 바이트 ${RANDOM_CHARS}개를 돌려줘야 합니다`)
  }
  let chars = ''
  // 바이트의 아래 6비트만 쓴다(256은 64의 배수라 치우치지 않는다)
  for (let i = 0; i < RANDOM_CHARS; i++) chars += ALPHABET[bytes[i] & 63]
  return chars
}

/**
 * 선 ID를 만드는 곳. 한 기기(한 화면)에서 하나만 만들어 계속 쓴다.
 * 같은 곳에서 나온 ID는 시계가 뒤로 가도 언제나 앞의 것보다 크다.
 * @param {Object} [options]
 * @param {() => number} [options.now] 밀리초 시계 (기본 Date.now. 3번에서는 서버 시각 보정값을 더한 시계)
 * @param {(n: number) => ArrayLike<number>} [options.randomBytes] 0..255인 수 n개 (기본 crypto.getRandomValues)
 * @returns {{ next: () => string }} next()는 20글자 ID
 */
export function createIdSource({ now, randomBytes = cryptoRandomBytes } = {}) {
  if (now !== undefined && typeof now !== 'function') throw new TypeError('선 ID: now는 함수여야 합니다')
  if (typeof randomBytes !== 'function') throw new TypeError('선 ID: randomBytes는 함수여야 합니다')
  // 기본 시계는 부를 때마다 Date.now를 찾는다(시험에서 시계를 나중에 바꿔 끼워도 따라가게)
  const clock = now ?? (() => Date.now())
  let last = ''
  return {
    next() {
      let id = timeChars(clock()) + randomChars(randomBytes)
      // 같은 밀리초이거나 시계가 뒤로 갔으면 앞 ID의 바로 다음 값을 쓴다(순서 유지)
      if (id <= last) id = successor(last)
      // 정수처럼 보이는 ID는 마지막 글자를 글자로 바꾼다. 숫자 글자보다 큰 글자라서 순서는 그대로다.
      // (시계가 1972~1992년이나 2109년 뒤를 가리키고 무작위 12글자가 모두 숫자일 때만 생기는, 사실상 없는 일이다.)
      if (LOOKS_LIKE_INTEGER.test(id)) id = id.slice(0, -1) + FIRST_LETTER
      last = id
      return id
    },
  }
}

/**
 * 같은 길이의 글자열 가운데 id 바로 다음 것 (마지막 글자를 하나 올리고, 'z'였으면 앞자리로 올림).
 * 모든 글자가 'z'이면 더 큰 같은 길이의 글자열이 없으므로 한 글자 길어진다('zz' → 'zz-').
 * 20글자 ID에서는 서기 10889년의 시각에 무작위 12글자가 모두 'z'일 때만 생기는 일이다.
 * @param {string} id 64글자(ALPHABET)로만 된 글자열
 * @returns {string} id보다 큰 글자열 가운데 가장 작은 것 (길이가 같은 것 중에서. 모두 'z'일 때만 한 글자 길다)
 * @throws {TypeError} 글자열이 아닐 때
 * @throws {RangeError} 64글자 밖의 글자가 있을 때
 */
export function successor(id) {
  if (typeof id !== 'string') throw new TypeError('선 ID: successor에는 글자열을 넣어야 합니다')
  if (!ID_CHARS_ONLY.test(id)) throw new RangeError(`선 ID: ${JSON.stringify(id)}에 쓸 수 없는 글자가 있습니다`)
  // 끝에서부터 가장 큰 글자('z')가 아닌 첫 글자를 하나 올리고, 그 뒤는 가장 작은 글자('-')로 채운다
  let i = id.length - 1
  while (i >= 0 && id[i] === LAST_CHAR) i--
  if (i < 0) return id + FIRST_CHAR
  return id.slice(0, i) + ALPHABET[ALPHABET.indexOf(id[i]) + 1] + FIRST_CHAR.repeat(id.length - 1 - i)
}

/**
 * ID의 앞 8글자에 담긴 시각(밀리초). 순서 확인과 점검용이다.
 * 정확한 시각이 아니다: 시계가 뒤로 갔을 때는 앞 ID의 다음 값을 쓰므로 옛 시각이 남는다.
 * @param {string} id
 * @returns {number} 밀리초. 읽을 수 없으면(8글자보다 짧거나 64글자 밖의 글자) NaN
 */
export function idTime(id) {
  if (typeof id !== 'string' || id.length < TIME_CHARS) return NaN
  let t = 0
  for (let i = 0; i < TIME_CHARS; i++) {
    const d = ALPHABET.indexOf(id[i])
    if (d < 0) return NaN
    t = t * 64 + d
  }
  return t
}
