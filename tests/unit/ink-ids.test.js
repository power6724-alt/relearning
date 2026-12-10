// 선 ID 시험 (docs/board-design.md 4.3).
// 무작위 값이 필요한 곳은 씨앗이 정해진 난수를 끼워 넣어서, 돌릴 때마다 같은 ID가 나오게 한다.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createIdSource, successor, idTime } from '../../src/board/ink/ids.js'
import { ALPHABET } from '../../src/board/ink/codec.js'

// ── 도구 ───────────────────────────────────────────────────────────────────

let checks = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  checks++
}
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
const throws = (fn, expected, msg) => {
  assert.throws(fn, expected, msg)
  checks++
}
after(() => console.log(`ink-ids: 확인 ${checks}건`))

/** 씨앗이 같으면 늘 같은 수열을 주는 난수 (mulberry32) */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** 씨앗이 정해진 randomBytes */
function seededBytes(seed) {
  const rand = rng(seed)
  return (n) => Uint8Array.from({ length: n }, () => Math.floor(rand() * 256))
}
/** 늘 같은 글자만 나오게 하는 randomBytes (글자값 0~63) */
const constantBytes = (digit) => (n) => new Uint8Array(n).fill(digit)

const ID_SHAPE = /^[-0-9A-Z_a-z]{20}$/
const NOW = Date.parse('2026-12-01T09:00:00.000+09:00') // 시험용으로 멈춰 둔 시각

// Firebase SDK(@firebase/database)가 "정수처럼 보이는 키"를 가려내는 방법 그대로.
// 이런 키는 다른 키보다 앞에 놓이고, 촘촘하면 val()이 배열로 바꿔 버린다.
function sdkIntegerKey(str) {
  if (/^-?(0*)\d{1,10}$/.test(str)) {
    const value = Number(str)
    if (value >= -2147483648 && value <= 2147483647) return value
  }
  return null
}

/** 글자열을 64진수로 읽은 값 (successor가 "바로 다음"인지 보는 데 쓴다) */
function base64Value(str) {
  let value = 0n
  for (const ch of str) value = value * 64n + BigInt(ALPHABET.indexOf(ch))
  return value
}

// ── 모양 ───────────────────────────────────────────────────────────────────

test('ID는 20글자이고 64글자만 쓴다 (기본 난수, 지금 시각)', () => {
  const source = createIdSource()
  const startedAt = Date.now()
  const ids = Array.from({ length: 1000 }, () => source.next())
  for (const id of ids) {
    eq(typeof id, 'string')
    eq(id.length, 20, '길이는 늘 20')
    ok(ID_SHAPE.test(id), id)
    eq(sdkIntegerKey(id), null, 'RTDB가 정수로 보지 않는다')
  }
  for (let i = 1; i < ids.length; i++) ok(ids[i - 1] < ids[i], '만든 순서 = 글자순')
  eq(new Set(ids).size, ids.length, '겹치는 ID가 없다')
  // 앞 8글자는 만든 시각 (넉넉하게 1분 안. 시험 도중에 컴퓨터 시계가 조금 고쳐져도 흔들리지 않게)
  ok(Math.abs(idTime(ids[0]) - startedAt) < 60000, `첫 ID의 시각 ${idTime(ids[0])}`)
  ok(Math.abs(idTime(ids[999]) - startedAt) < 60000, `마지막 ID의 시각 ${idTime(ids[999])}`)
  // 지금(2026년)의 ID는 Firebase push ID처럼 '-'로 시작하고 둘째 글자는 글자다
  eq(ids[0][0], '-')
  ok(/[A-Z_a-z]/.test(ids[0][1]), `둘째 글자 ${ids[0][1]}`)
})

test('앞 8글자 = 밀리초 시각을 64진수로, 큰 자리 먼저 (Firebase push ID와 같다)', () => {
  const at = (ms) => createIdSource({ now: () => ms, randomBytes: constantBytes(5) }).next()
  // 손으로 계산한 값
  eq(at(0).slice(0, 8), '--------')
  eq(at(1).slice(0, 8), '-------0')
  eq(at(63).slice(0, 8), '-------z')
  eq(at(64).slice(0, 8), '------0-')
  eq(at(64 * 64 + 11).slice(0, 8), '-----0-A')
  eq(at(2 ** 48 - 1).slice(0, 8), 'zzzzzzzz')
  eq(at(0).slice(8), '444444444444', '뒤 12글자는 무작위 바이트의 아래 6비트')
  // 조사 때 실제 Firebase SDK가 만든 ID와 그 시각 (R\rtdb-format\out-b6.txt)
  const sdkId = '-P7fxlVpp2VOkZSVRdrs'
  const sdkTime = Date.parse('2026-11-30T10:19:03.605Z')
  eq(idTime(sdkId), sdkTime, 'SDK가 만든 ID의 시각을 똑같이 읽는다')
  eq(at(sdkTime).slice(0, 8), sdkId.slice(0, 8), '같은 시각이면 SDK와 같은 앞 8글자를 쓴다')
  // 아무 시각이나 넣었다 빼도 같다
  const rand = rng(8)
  for (let i = 0; i < 2000; i++) {
    const ms = Math.floor(rand() * 2 ** 48)
    const id = at(ms)
    eq(idTime(id), ms)
    ok(ID_SHAPE.test(id))
  }
  // 시각이 클수록 글자순으로도 뒤
  const times = [0, 1, 63, 64, 4095, 4096, 1e9, NOW - 1, NOW, NOW + 1, 4e12, 2 ** 48 - 1]
  const prefixes = times.map((ms) => at(ms).slice(0, 8))
  eq([...prefixes].sort(), prefixes)
  // 소수로 된 시각(performance.timeOrigin + performance.now() 같은 것)은 내림한다
  eq(at(NOW + 0.75).slice(0, 8), at(NOW).slice(0, 8))
})

// ── 순서 ───────────────────────────────────────────────────────────────────

test('시계가 멈춰 있어도 ID 1만 개가 모두 다르고 만든 순서대로 커진다', () => {
  const source = createIdSource({ now: () => NOW, randomBytes: seededBytes(1) })
  let previous = ''
  const seen = new Set()
  for (let i = 0; i < 10000; i++) {
    const id = source.next()
    assert.ok(id > previous, `${i}번째 ${id} > ${previous}`)
    assert.ok(ID_SHAPE.test(id), id)
    assert.equal(sdkIntegerKey(id), null)
    seen.add(id)
    previous = id
  }
  checks += 30000
  eq(seen.size, 10000)
  // 같은 밀리초에 만든 것이므로 앞 8글자는 거의 다 같다(무작위 12글자가 올림으로 넘칠 때만 달라진다)
  eq(idTime(previous), NOW)
})

test('같은 밀리초에 무작위 값까지 같으면 앞 ID의 바로 다음 값을 쓴다', () => {
  const source = createIdSource({ now: () => NOW, randomBytes: constantBytes(20) })
  const first = source.next()
  eq(first.slice(8), 'JJJJJJJJJJJJ')
  let previous = first
  for (let i = 0; i < 200; i++) {
    const id = source.next()
    eq(id, successor(previous))
    eq(base64Value(id), base64Value(previous) + 1n)
    previous = id
  }
  eq(previous.slice(0, 17), first.slice(0, 17), '200번은 마지막 세 글자 안에서 끝난다')
  // 무작위 12글자가 모두 'z'이면 올림이 시각 글자로 넘어간다 (길이는 그대로 20)
  const full = createIdSource({ now: () => NOW, randomBytes: constantBytes(63) })
  const a = full.next()
  const b = full.next()
  eq(a.slice(8), 'zzzzzzzzzzzz')
  eq(b.slice(8), '------------')
  eq(b.length, 20)
  eq(idTime(b), NOW + 1, '앞 8글자가 1 늘었다 (그래서 정확한 시각이 아니다)')
  ok(b > a)
})

test('시계가 90초 뒤로 가도 순서가 유지된다', () => {
  // 조사 b6: 서버 시각 보정값을 받는 순간 시계가 뒤로 갈 수 있다 (기기 시계가 90초 빠른 태블릿)
  let clock = NOW
  const source = createIdSource({ now: () => clock, randomBytes: seededBytes(2) })
  const ids = []
  for (let i = 0; i < 50; i++) {
    ids.push(source.next())
    clock += 7
  }
  const beforeJump = ids[ids.length - 1]
  clock -= 90000
  const jumpedAt = clock
  for (let i = 0; i < 500; i++) {
    ids.push(source.next())
    clock += 7
  }
  for (let i = 1; i < ids.length; i++) assert.ok(ids[i - 1] < ids[i], `${i}번째`)
  checks += ids.length - 1
  eq(new Set(ids).size, ids.length)
  // 뒤로 간 동안에는 앞 ID의 다음 값이 이어진다: 앞 8글자의 시각은 옛 시각 그대로다
  eq(ids[50], successor(beforeJump))
  eq(idTime(ids[50]), idTime(beforeJump))
  ok(idTime(ids[50]) - jumpedAt > 89000, '실제 시각과 90초쯤 다르다 → idTime은 순서 확인용일 뿐')
  // 보통 Firebase push ID라면 여기서 순서가 뒤집힌다
  const plain = createIdSource({ now: () => jumpedAt, randomBytes: seededBytes(3) }).next()
  ok(plain < beforeJump, '지킴이가 없으면 나중에 만든 ID가 더 작다')

  // 시계가 다시 앞 ID의 시각을 넘어서면 새 시각을 쓴다
  clock = NOW + 100000
  const later = source.next()
  eq(idTime(later), NOW + 100000)
  ok(later > ids[ids.length - 1])
})

test('시계가 한 번에 크게 뒤로 가거나(한 달) 앞뒤로 흔들려도 늘 커진다', () => {
  const rand = rng(4)
  let clock = NOW
  const source = createIdSource({ now: () => clock, randomBytes: seededBytes(5) })
  let previous = source.next()
  for (let i = 0; i < 5000; i++) {
    const r = rand()
    if (r < 0.01) clock -= 30 * 24 * 3600 * 1000
    else if (r < 0.3) clock -= Math.floor(rand() * 2000)
    else clock += Math.floor(rand() * 50)
    const id = source.next()
    assert.ok(id > previous, `${i}번째`)
    assert.ok(ID_SHAPE.test(id))
    previous = id
  }
  checks += 10000
})

test('두 곳에서 같은 시계로 만들어도 ID가 겹치지 않는다', () => {
  // 교사 기기와 학생 기기가 같은 밀리초에 선을 시작해도 무작위 12글자(72비트)가 다르다
  const a = createIdSource({ now: () => NOW })
  const b = createIdSource({ now: () => NOW })
  const idsA = Array.from({ length: 2000 }, () => a.next())
  const idsB = Array.from({ length: 2000 }, () => b.next())
  const all = new Set([...idsA, ...idsB])
  eq(all.size, 4000)
  eq(idsA[0].slice(0, 8), idsB[0].slice(0, 8), '앞 8글자(시각)는 같다')
  ok(idsA[0].slice(8) !== idsB[0].slice(8), '뒤 12글자가 다르다')
  // 한 곳의 순서 지킴이는 다른 곳과 상관없다
  const c = createIdSource({ now: () => NOW, randomBytes: constantBytes(9) })
  const d = createIdSource({ now: () => NOW, randomBytes: constantBytes(9) })
  const c1 = c.next()
  const c2 = c.next()
  eq(d.next(), c1, '같은 시계·같은 난수면 첫 ID는 같다 (그래서 기본 난수는 crypto를 쓴다)')
  eq(c2, successor(c1))
})

// ── 정수처럼 보이는 키 ─────────────────────────────────────────────────────

test('ID는 RTDB가 정수로 볼 수 있는 키가 되지 않는다', () => {
  // SDK의 규칙은 "빼기 기호(없어도 됨) + 0 여러 개 + 숫자 1~10개"다. 20글자여도 0이 많으면 정수다.
  eq(sdkIntegerKey('-0000000000000000000'), -0, '20글자인데 정수 0으로 읽히는 키')
  eq(sdkIntegerKey('00000000000000000123'), 123)
  eq(sdkIntegerKey('-P7fxlVpp2VOkZSVRdrs'), null)

  // 그런 키가 나올 수 있는 경우: 기기 시계가 1972-03-18의 어느 한 밀리초를 가리키고 무작위 글자가 모두 숫자일 때
  const cursed = (64 ** 7 - 1) / 63 // 앞 8글자가 '-0000000'이 되는 시각
  eq(new Date(cursed).getUTCFullYear(), 1972)
  const source = createIdSource({ now: () => cursed, randomBytes: constantBytes(1) })
  const first = source.next()
  eq(first, '-000000000000000000A', "마지막 글자를 'A'로 바꿔서 정수가 아니게 한다")
  eq(sdkIntegerKey(first), null)
  let previous = first
  for (let i = 0; i < 300; i++) {
    const id = source.next()
    assert.ok(id > previous)
    assert.equal(sdkIntegerKey(id), null, id)
    assert.ok(ID_SHAPE.test(id))
    previous = id
  }
  checks += 900

  // 숫자 글자만 나오는 난수 + 숫자 글자만 나오는 시각들(1972~1992년): 그래도 정수처럼 보이는 ID는 없다
  const rand = rng(6)
  const digitBytes = (n) => Uint8Array.from({ length: n }, () => 1 + Math.floor(rand() * 10))
  const clocks = []
  for (let i = 0; i < 3000; i++) {
    // 앞 8글자가 '-' + 숫자 7개가 되는 시각. 셋 중 하나는 위의 그 밀리초
    let ms = 0
    for (let k = 0; k < 7; k++) ms = ms * 64 + 1 + Math.floor(rand() * (i % 3 === 0 ? 1 : 10))
    clocks.push(ms)
  }
  clocks.sort((a, b) => a - b) // 시계가 앞으로 가는 보통의 경우
  let clock = 0
  const digits = createIdSource({ now: () => clock, randomBytes: digitBytes })
  previous = ''
  let fixed = 0
  for (let i = 0; i < clocks.length; i++) {
    clock = clocks[i]
    const id = digits.next()
    assert.ok(id > previous, `${i}번째 ${id} > ${previous}`)
    assert.ok(!/^-?[0-9]+$/.test(id), id)
    assert.equal(sdkIntegerKey(id), null)
    assert.equal(id.length, 20)
    assert.ok(/^-[0-9]{7}$/.test(id.slice(0, 8)), '앞 8글자는 빼기 기호와 숫자뿐')
    if (/^-[0-9]{18}A$/.test(id)) fixed++
    previous = id
  }
  checks += 15000
  ok(fixed > 1500, `마지막 글자를 바꾼 ID ${fixed}개`)

  // 시각이 0이어도(기기 시계가 1970년) 정수가 아니다: '-'가 여덟 개 이어진다
  const zero = createIdSource({ now: () => 0, randomBytes: constantBytes(1) }).next()
  eq(zero, '--------000000000000')
  eq(sdkIntegerKey(zero), null)
})

// ── successor ──────────────────────────────────────────────────────────────

test('successor: 같은 길이에서 바로 다음 글자열', () => {
  eq(successor('-'), '0')
  eq(successor('9'), 'A')
  eq(successor('Z'), '_')
  eq(successor('_'), 'a')
  eq(successor('y'), 'z')
  eq(successor('a'), 'b')
  eq(successor('ab'), 'ac')
  eq(successor('az'), 'b-', "'z'는 올림")
  eq(successor('azz'), 'b--')
  eq(successor('-zzz'), '0---')
  eq(successor('zzy'), 'zzz')
  eq(successor('-P7fxlVpp2VOkZSVRdrs'), '-P7fxlVpp2VOkZSVRdrt', '조사 때의 값')
  eq(successor('-P7fxlVpp2VOkZSVRdrz'), '-P7fxlVpp2VOkZSVRds-')
  // 글자 64개를 차례로
  let ch = '-'
  for (let i = 1; i < 64; i++) {
    ch = successor(ch)
    eq(ch, ALPHABET[i])
  }
  // 모든 글자가 'z'이면 같은 길이로는 더 큰 글자열이 없어서 한 글자 길어진다
  eq(successor('z'), 'z-')
  eq(successor('zz'), 'zz-')
  eq(successor('z'.repeat(20)), 'z'.repeat(20) + '-')
  eq(successor(''), '-')
  for (const all of ['z', 'zz', 'z'.repeat(20)]) ok(successor(all) > all, '한 글자 길어진 글자열이 글자순으로도 뒤')

  // 아무 글자열: 길이가 같고, 64진수 값이 정확히 1 크다 (= 사이에 다른 글자열이 없다)
  const rand = rng(12)
  for (let i = 0; i < 3000; i++) {
    const len = 1 + Math.floor(rand() * 24)
    let s = ''
    for (let k = 0; k < len; k++) s += rand() < 0.4 ? 'z' : ALPHABET[Math.floor(rand() * 64)]
    const next = successor(s)
    ok(next > s, `${next} > ${s}`)
    if (/^z+$/.test(s)) {
      eq(next, s + '-')
    } else {
      eq(next.length, s.length)
      eq(base64Value(next), base64Value(s) + 1n)
    }
  }
})

test('successor: 글자열이 아니거나 64글자 밖의 글자가 있으면 오류', () => {
  for (const value of [undefined, null, 5, {}, ['a'], true]) throws(() => successor(value), TypeError)
  for (const value of ['a+b', 'a b', 'a/b', '가', 'abc.', 'ab\n', '=']) throws(() => successor(value), RangeError)
})

// ── idTime ─────────────────────────────────────────────────────────────────

test('idTime: 앞 8글자의 시각. 읽을 수 없으면 NaN', () => {
  eq(idTime('--------'), 0)
  eq(idTime('-------0'), 1)
  eq(idTime('------0-'), 64)
  eq(idTime('zzzzzzzz'), 2 ** 48 - 1)
  eq(idTime('-------0zzzzzzzzzzzzzzzzzzzz'), 1, '8글자 뒤는 보지 않는다')
  for (const value of ['', '-', '-------', '+-------', '-------+xxxxxxxxxxxx', '가나다라마바사아']) {
    ok(Number.isNaN(idTime(value)), JSON.stringify(value))
  }
  for (const value of [undefined, null, 12345678, {}, ['--------']]) ok(Number.isNaN(idTime(value)))
  // 점검용: 날짜로 바꿔 볼 수 있다
  const id = createIdSource({ now: () => NOW, randomBytes: seededBytes(7) }).next()
  eq(new Date(idTime(id)).toISOString(), '2026-12-01T00:00:00.000Z')
})

// ── 시계와 난수가 이상할 때 ────────────────────────────────────────────────

test('시계가 이상한 값을 줘도 ID는 만들어진다 (펜을 댔는데 선이 시작되지 않으면 안 된다)', () => {
  const realNow = Date.now()
  for (const bad of [NaN, undefined, null, 'soon', -1, -1e15, Infinity, -Infinity, {}]) {
    const source = createIdSource({ now: () => bad, randomBytes: seededBytes(9) })
    const a = source.next()
    const b = source.next()
    ok(ID_SHAPE.test(a) && ID_SHAPE.test(b), `${String(bad)} → ${a}`)
    ok(b > a)
    if (bad !== null) {
      // 숫자로 읽을 수 없거나 음수이면 기기 시계를 쓴다 (null은 0으로 읽힌다)
      ok(Math.abs(idTime(a) - realNow) < 60000, `${String(bad)} → 기기 시계`)
    }
  }
  // 8글자에 담을 수 없을 만큼 큰 시각은 가장 큰 값으로
  const far = createIdSource({ now: () => 2 ** 60, randomBytes: seededBytes(10) })
  const f1 = far.next()
  const f2 = far.next()
  eq(f1.slice(0, 8), 'zzzzzzzz')
  ok(f2 > f1 && f2.length === 20)
  // 시계가 오류를 내면 그 오류가 그대로 나온다 (삼키지 않는다)
  const broken = createIdSource({
    now: () => {
      throw new Error('시계 고장')
    },
  })
  throws(() => broken.next(), /시계 고장/)
})

test('기본 시계는 부를 때마다 Date.now를 찾는다', () => {
  const original = Date.now
  try {
    const source = createIdSource({ randomBytes: seededBytes(11) })
    Date.now = () => 1000000
    const a = source.next()
    Date.now = () => 2000000
    const b = source.next()
    eq(idTime(a), 1000000)
    eq(idTime(b), 2000000)
  } finally {
    Date.now = original
  }
})

test('randomBytes: 바이트 12개를 받아 아래 6비트씩 쓴다. 모자라면 오류', () => {
  const calls = []
  const source = createIdSource({
    now: () => NOW,
    randomBytes: (n) => {
      calls.push(n)
      return [0, 1, 10, 11, 36, 37, 38, 63, 64, 127, 128, 255]
    },
  })
  const id = source.next()
  eq(calls, [12])
  eq(id.slice(8), '-09AZ_az-z-z', '0 1 10 11 36 37 38 63, 그리고 64 → 0, 127 → 63, 128 → 0, 255 → 63')
  // 바이트가 모자라거나 배열이 아니면 오류 (조용히 'undefined'를 써 넣지 않는다)
  for (const bad of [() => [1, 2, 3], () => null, () => undefined, () => 5, () => 'abcdefghijkl'.slice(0, 3)]) {
    throws(() => createIdSource({ now: () => NOW, randomBytes: bad }).next(), TypeError)
  }
  // 12개보다 많이 줘도 앞의 12개만 쓴다
  const long = createIdSource({ now: () => NOW, randomBytes: () => new Uint8Array(64).fill(2) }).next()
  eq(long.slice(8), '111111111111')
  // now와 randomBytes는 함수여야 한다
  throws(() => createIdSource({ now: 12345 }), TypeError)
  throws(() => createIdSource({ now: null }), TypeError)
  throws(() => createIdSource({ randomBytes: null }), TypeError)
  throws(() => createIdSource({ randomBytes: [1, 2, 3] }), TypeError)
  ok(ID_SHAPE.test(createIdSource().next()), '옵션 없이')
  ok(ID_SHAPE.test(createIdSource({}).next()), '빈 옵션')
  ok(ID_SHAPE.test(createIdSource({ now: undefined, randomBytes: undefined }).next()), 'undefined는 기본값')
})

test('기본 난수는 crypto.getRandomValues이고 Math.random은 쓰지 않는다. Firebase도 가져오지 않는다', () => {
  const webCrypto = globalThis.crypto
  const originalRandom = Math.random
  const originalGet = webCrypto.getRandomValues
  const hadOwn = Object.hasOwn(webCrypto, 'getRandomValues')
  let cryptoCalls = 0
  let mathCalls = 0
  try {
    Math.random = () => {
      mathCalls++
      return 0.5
    }
    webCrypto.getRandomValues = function (array) {
      cryptoCalls++
      return originalGet.call(this, array)
    }
    const source = createIdSource()
    for (let i = 0; i < 100; i++) source.next()
    createIdSource({ now: () => NOW }).next()
  } finally {
    Math.random = originalRandom
    if (hadOwn) webCrypto.getRandomValues = originalGet
    else delete webCrypto.getRandomValues
  }
  eq(webCrypto.getRandomValues, originalGet, '시험이 끝나면 원래대로')
  eq(mathCalls, 0)
  eq(cryptoCalls, 101)

  // 이 모듈이 가져오는 것은 codec.js 하나뿐이다 (Firebase SDK를 건드리면 서버에 연결된다)
  const source = readFileSync(new URL('../../src/board/ink/ids.js', import.meta.url), 'utf8')
  const imports = [...source.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1])
  eq(imports, ['./codec.js'])
  ok(!/\bimport\s*\(/.test(source), '늦게 불러오는 import()도 없다')
})

test('ID가 무작위 12글자를 고르게 쓴다 (글자 64개가 모두 나온다)', () => {
  const counts = new Array(64).fill(0)
  let total = 0
  let clock = NOW
  const spread = createIdSource({ now: () => clock, randomBytes: seededBytes(14) })
  for (let i = 0; i < 2000; i++) {
    clock += 1 // 밀리초마다 하나씩이면 늘 새 무작위 값이 쓰인다
    const id = spread.next()
    for (const ch of id.slice(8)) {
      counts[ALPHABET.indexOf(ch)]++
      total++
    }
  }
  eq(total, 24000)
  const expected = total / 64
  ok(counts.every((c) => c > expected * 0.7 && c < expected * 1.3), `가장 적은 글자 ${Math.min(...counts)}, 가장 많은 글자 ${Math.max(...counts)}`)
})
