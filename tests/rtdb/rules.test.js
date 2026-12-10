// 보안 규칙 시험 (docs/board-design.md 17.4, 17.11). 에뮬레이터에 진짜 SDK로 붙어 허용/거절을 하나씩 확인한다.
// 등장인물: 교사(T), 다른 교사(T2), 같은 반 학생 둘(A1 = u10801, A2 = u10802), 다른 반 학생(B), 게스트(G), 낯선 사람(X), 로그인 안 한 접속(anon).
// 규칙의 원본은 rules/build.mjs다. 고친 뒤에는 npm run rules로 database.rules.json을 다시 만들고 이 시험을 돌린다.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, increment, onValue, ref, remove, serverTimestamp, set, setWithPriority, update } from 'firebase/database'
import { dayStart } from '../../src/lib/codes.js'
import {
  ID,
  STROKE,
  WHITEBOARD,
  admin,
  adminPatch,
  classCode,
  client,
  closeAll,
  joinCode,
  requireEmulator,
  roomCode,
  seedClass,
  seedGuest,
  seedLesson,
  seedRoom,
  seedStudent,
  uidOf,
  until,
} from './kit.js'

await requireEmulator()

const id = { T: uidOf('teacher'), T2: uidOf('teacher2'), X: uidOf('stranger'), A1: uidOf('a1'), A2: uidOf('a2'), B: uidOf('b'), G: uidOf('guest') }
const who = {}
let checks = 0
// 늘 있는 세상: T의 반(cls)과 열린 수업(room), T2의 반(cls2)과 열린 수업(room2). 상태를 바꾸는 시험은 world()로 따로 만든다
let cls, room, cls2, room2

const PINS = { u10801: '1111', u10802: '2222' } // u10803은 0000(아직 핀을 정하지 않은 학생)

async function world(owner = id.T) {
  const c = await seedClass(owner, { pins: PINS })
  return { c, r: await seedLesson(owner, c) }
}

before(async () => {
  await adminPatch({ [`teachers/${id.T}`]: true, [`teachers/${id.T2}`]: true })
  for (const [name, uid] of Object.entries(id)) who[name] = client(uid)
  who.anon = client(null)
  ;({ c: cls, r: room } = await world())
  ;({ c: cls2, r: room2 } = await world(id.T2))
  await seedStudent(cls, id.A1, 'u10801')
  await seedStudent(cls, id.A2, 'u10802')
  await seedStudent(cls2, id.B, 'u10801')
  await seedGuest(room, id.G)
})
after(async () => {
  await closeAll()
  console.log(`rules: 확인 ${checks}건`)
})

const allow = async (promise, what) => {
  await assert.doesNotReject(promise, `허용되어야 함: ${what}`)
  checks++
}
const deny = async (promise, what) => {
  await assert.rejects(promise, /permission.denied/i, `거절되어야 함: ${what}`)
  checks++
}
const at = (name, path) => ref(who[name], path)
const stamp = serverTimestamp
// 17.2의 1번(시도 적기)과 2번(표 얻기). 화면이 하는 쓰기와 같다
const attempt = (name, c, sid, pin) =>
  update(at(name, '/'), { [`tries/${c}/${sid}`]: increment(1), [`guess/${c}/${sid}/${id[name]}`]: { p: pin, at: stamp() }, [`spent/${c}/${id[name]}/n`]: increment(1), [`spent/${c}/${id[name]}/s`]: sid })
const claim = (name, c, sid, d = false) =>
  update(at(name, '/'), { [`members/${c}/${id[name]}`]: { sid, at: stamp(), d }, [`holder/${c}/${sid}`]: id[name], [`tries/${c}/${sid}`]: null, [`guess/${c}/${sid}/${id[name]}`]: null })
// 듣개를 달고, 값과 "끊겼는가"를 모은다
function listen(name, path) {
  const seen = { values: [], cancelled: false }
  onValue(at(name, path), (snapshot) => seen.values.push(snapshot.val()), () => (seen.cancelled = true))
  return seen
}

test('teachers: 본인만 읽고, 앱에서는 아무도 쓰지 못한다', async () => {
  assert.equal((await get(at('T', `teachers/${id.T}`))).val(), true)
  await allow(get(at('X', `teachers/${id.X}`)), '등록 안 된 사람이 자기 칸 읽기(없음)')
  await deny(get(at('X', `teachers/${id.T}`)), '남의 등록 읽기')
  await deny(get(at('T', 'teachers')), '등록 목록 읽기')
  await deny(get(at('anon', `teachers/${id.T}`)), '로그인 없이 읽기')
  await deny(set(at('X', `teachers/${id.X}`), true), '스스로 교사 등록')
  await deny(set(at('T', `teachers/${id.X}`), true), '교사가 남을 등록')
})

test('mine: 등록된 교사 본인만. 값은 자기 것(코드·반·방)만 넣을 수 있다', async () => {
  const code = joinCode()
  const theirs = joinCode()
  await admin('PUT', `join/${theirs}`, { owner: id.T2 })
  await deny(set(at('X', `mine/${id.X}/join`), code), '등록 안 된 사람이 mine 쓰기')
  await deny(set(at('X', `mine/${id.X}/junk`), 'x'.repeat(1000)), '등록 안 된 사람이 아무 값 쓰기')
  await deny(set(at('T', `mine/${id.T}/join`), code), '없는 입장 코드')
  await allow(update(at('T', '/'), { [`join/${code}/owner`]: id.T, [`mine/${id.T}/join`]: code }), '입장 코드와 mine을 한 번에')
  await deny(set(at('T', `mine/${id.T}/join`), theirs), '남의 입장 코드')
  await deny(set(at('T', `mine/${id.T}/classes/${cls2}`), true), '남의 반')
  await deny(set(at('T', `mine/${id.T}/classes/${cls}`), 'yes'), '반 값이 true가 아님')
  await allow(set(at('T', `mine/${id.T}/classes/${cls}`), true), '내 반')
  await deny(set(at('T', `mine/${id.T}/rooms/${room2}`), { class: cls2, created: 1 }), '남의 방')
  await deny(set(at('T', `mine/${id.T}/rooms/${room}`), { class: cls, created: 1, extra: 1 }), '방에 모르는 칸')
  await deny(set(at('T', `mine/${id.T}/rooms/${room}`), { class: cls }), 'created 없음')
  await allow(set(at('T', `mine/${id.T}/rooms/${room}`), { class: cls, created: 1 }), '내 방')
  await deny(set(at('T', `mine/${id.T}/other`), 1), '모르는 칸')
  await deny(set(at('T', `mine/${id.T2}/join`), code), '남의 mine 쓰기')
  await deny(get(at('T2', `mine/${id.T}`)), '남의 mine 읽기')
  await deny(get(at('anon', `mine/${id.T}`)), '로그인 없이 읽기')
  assert.equal((await get(at('T', `mine/${id.T}/join`))).val(), code)
  await allow(remove(at('T', `mine/${id.T}/rooms/${room}`)), '목록에서 방 빼기')
  await admin('PUT', `mine/${id.T}/rooms/${room}`, { class: cls, created: 1 })
})

test('classes: 등록된 교사가 자기 이름으로 만들고, 주인만 고치고 지운다. 찌꺼기가 있는 ID로는 못 만든다', async () => {
  const c = classCode()
  const make = (owner, extra = {}) => ({ owner, name: '1학년 9반', p: '109', o: 9, ...extra })
  await deny(set(at('X', `classes/${c}`), make(id.X)), '등록 안 된 사람')
  await deny(set(at('T', `classes/${c}`), make(id.T2)), '남의 이름으로')
  await deny(set(at('T', 'classes/c123'), make(id.T)), '반 ID 모양')
  await deny(set(at('T', `classes/${c}`), make(id.T, { name: '' })), '빈 이름')
  await deny(set(at('T', `classes/${c}`), make(id.T, { name: '가'.repeat(21) })), '이름 21자')
  await deny(set(at('T', `classes/${c}`), make(id.T, { p: '10a' })), '앞자리에 글자')
  await deny(set(at('T', `classes/${c}`), make(id.T, { p: '1234567' })), '앞자리 7자리')
  await deny(set(at('T', `classes/${c}`), make(id.T, { o: '9' })), '순서가 글자열')
  await deny(set(at('T', `classes/${c}`), make(id.T, { extra: 1 })), '모르는 칸')
  await deny(set(at('T', `classes/${c}`), { owner: id.T, name: '가' }), '빠진 칸')
  await deny(setWithPriority(at('T', `classes/${c}`), make(id.T), 'x'.repeat(100)), '우선순위')
  for (const tree of ['rosters', 'pins', 'tries', 'guess', 'spent', 'members', 'holder', 'now']) {
    await admin('PUT', `${tree}/${c}/u10801`, { left: 'over' })
    await deny(set(at('T', `classes/${c}`), make(id.T)), `${tree}에 찌꺼기가 있는 ID`)
    await admin('DELETE', `${tree}/${c}`)
  }
  await allow(set(at('T', `classes/${c}`), make(id.T, { p: '' })), '반 만들기(앞자리 없음)')
  await deny(set(at('T2', `classes/${c}`), make(id.T2)), '다른 교사가 덮어쓰기')
  await deny(set(at('T2', `classes/${c}/name`), '바꿈'), '다른 교사가 이름 고치기')
  await allow(set(at('T', `classes/${c}/name`), '1학년 10반'), '주인이 이름 고치기')
  await deny(set(at('T', `classes/${c}/owner`), id.T2), '주인 바꾸기')
  await allow(get(at('X', `classes/${c}`)), '로그인한 누구나 읽기')
  await deny(get(at('anon', `classes/${c}`)), '로그인 없이 읽기')
  await deny(get(at('T', 'classes')), '반 목록 읽기')
  await deny(remove(at('T2', `classes/${c}`)), '다른 교사가 지우기')
  await allow(remove(at('T', `classes/${c}`)), '주인이 지우기')
})

test('join: 등록된 교사가 만들고, 자기 반만 넣는다', async () => {
  const code = joinCode()
  await deny(set(at('X', `join/${code}`), { owner: id.X }), '등록 안 된 사람')
  await deny(set(at('T', `join/${code}`), { owner: id.T2 }), '남의 이름으로')
  await deny(set(at('T', 'join/jabc'), { owner: id.T }), '코드 모양')
  await deny(set(at('T', `join/${code}`), { owner: id.T, classes: { [cls2]: true } }), '만들면서 남의 반 넣기')
  await allow(set(at('T', `join/${code}`), { owner: id.T, classes: { [cls]: true } }), '만들면서 내 반 넣기')
  await deny(set(at('T2', `join/${code}/classes/${cls2}`), true), '남의 코드에 자기 반 넣기')
  await deny(set(at('T', `join/${code}/classes/${cls2}`), true), '내 코드에 남의 반 넣기')
  await deny(set(at('T', `join/${code}/classes/${cls}`), 'yes'), 'true가 아닌 값')
  await deny(set(at('T', `join/${code}/owner`), id.T2), '주인 바꾸기')
  await deny(set(at('T', `join/${code}/other`), 1), '모르는 칸')
  await allow(remove(at('T', `join/${code}/classes/${cls}`)), '반 빼기')
  assert.equal((await get(at('X', `join/${code}/owner`))).val(), id.T)
  await deny(get(at('anon', `join/${code}`)), '로그인 없이 읽기')
  await deny(get(at('T', 'join')), '코드 목록 읽기')
})

test('명단과 핀(교사): 늘 같이 쓴다. 교사는 0000으로만. 핀·답은 교사도 읽지 못한다', async () => {
  const { c } = await world()
  const path = (tree, sid) => `${tree}/${c}/${sid}`
  await allow(update(at('T', '/'), { [path('rosters', 'u10809')]: '학생09', [path('pins', 'u10809')]: '0000' }), '학생 더하기(명단 + 핀)')
  await deny(set(at('T', path('rosters', 'u10810')), '학생10'), '명단만 쓰기(핀 없음)')
  await deny(set(at('T', path('pins', 'u10810')), '0000'), '핀만 쓰기(명단에 없음)')
  await deny(set(at('T', path('pins', 'u10801')), '1234'), '교사가 0000이 아닌 핀 쓰기')
  await allow(set(at('T', path('pins', 'u10801')), '0000'), '교사가 0000으로 되돌리기')
  await deny(set(at('T', path('rosters', 'u10801')), ''), '빈 이름')
  await deny(set(at('T', path('rosters', 'u10801')), '가'.repeat(41)), '이름 41자')
  await deny(update(at('T', '/'), { [path('rosters', 'x1')]: '가', [path('pins', 'x1')]: '0000' }), '학생 키 모양')
  await deny(setWithPriority(at('T', path('rosters', 'u10801')), '가나다', 'x'.repeat(100)), '우선순위')
  await deny(set(at('T', `rosters/${c}`), { u10801: '가' }), '명단 통째로 쓰기')
  await deny(set(at('T2', path('rosters', 'u10801')), '가'), '다른 교사가 명단 쓰기')
  await deny(set(at('T2', path('pins', 'u10801')), '0000'), '다른 교사가 핀 쓰기')
  await deny(remove(at('T2', `pins/${c}`)), '다른 교사가 핀 통째로 지우기')
  assert.equal(Object.keys((await get(at('T', `rosters/${c}`))).val()).length, 4)
  await deny(get(at('T2', `rosters/${c}`)), '다른 교사가 명단 읽기')
  await deny(get(at('T', `pins/${c}`)), '교사가 핀 목록 읽기')
  await deny(get(at('T', path('pins', 'u10801'))), '교사가 핀 하나 읽기')
  await deny(get(at('T', `guess/${c}`)), '교사가 답 읽기')
  await deny(get(at('X', path('pins', 'u10801'))), '낯선 사람이 핀 읽기')
  const gone = Object.fromEntries(['rosters', 'pins', 'tries', 'guess', 'holder'].map((tree) => [path(tree, 'u10809'), null]))
  await deny(update(at('T2', '/'), gone), '다른 교사가 학생 빼기')
  await allow(update(at('T', '/'), gone), '학생 빼기(다섯 자리 한 번에)')
  // 학생: 핀을 정한 그 반의 학생은 반 명단 전체를 읽는다(20.3 "누구의 필기"). 늘 있는 세상의 A1 = u10801
  assert.equal((await get(at('A1', `rosters/${cls}/u10801`))).val(), '학생01')
  await allow(get(at('A1', `rosters/${cls}/u10802`)), '친구 이름 읽기(20.3)')
  await allow(get(at('A1', `rosters/${cls}`)), '학생이 명단 통째로 읽기(20.3)')
  await deny(get(at('B', `rosters/${cls}`)), '다른 반 학생이 명단 읽기')
  await deny(get(at('X', `rosters/${cls}/u10801`)), '낯선 사람이 이름 읽기')
})

test('핀 대조: 시도를 적고(1번) 답이 맞아야 표를 얻는다(2번)', async () => {
  const { c } = await world()
  const ticket = (name, sid = 'u10801', d = false) => set(at(name, `members/${c}/${id[name]}`), { sid, at: stamp(), d })
  // 시도 없이는 아무것도 안 된다
  await deny(ticket('X'), '시도 없이 표 쓰기')
  await deny(set(at('X', `guess/${c}/u10801/${id.X}`), { p: '1111', at: stamp() }), '시도 없이 답만 쓰기')
  await deny(set(at('X', `tries/${c}/u10801`), increment(1)), '답·기기 한도 없이 틀린 횟수만 늘리기')
  await deny(update(at('X', '/'), { [`tries/${c}/u10801`]: increment(1), [`guess/${c}/u10801/${id.X}`]: { p: '1111', at: stamp() } }), '기기 한도 없이 시도')
  await deny(update(at('X', '/'), { [`tries/${c}/u10801`]: 2, [`guess/${c}/u10801/${id.X}`]: { p: '1111', at: stamp() }, [`spent/${c}/${id.X}/n`]: increment(1), [`spent/${c}/${id.X}/s`]: 'u10801' }), '틀린 횟수를 2씩')
  await deny(update(at('X', '/'), { [`tries/${c}/u10801`]: increment(1), [`guess/${c}/u10801/${id.A2}`]: { p: '1111', at: stamp() }, [`spent/${c}/${id.X}/n`]: increment(1), [`spent/${c}/${id.X}/s`]: 'u10801' }), '남의 이름으로 답 쓰기')
  await deny(update(at('X', '/'), { [`tries/${c}/u10801`]: increment(1), [`guess/${c}/u10801/${id.X}`]: { p: '1111', at: 5 }, [`spent/${c}/${id.X}/n`]: increment(1), [`spent/${c}/${id.X}/s`]: 'u10801' }), '답의 시각이 지금이 아님')
  await deny(attempt('X', c, 'u10801', '11111'), '5자리 핀')
  await deny(attempt('X', c, 'u10899', '0000'), '명단에 없는 번호')
  await deny(update(at('X', '/'), { [`members/${c}/${id.X}`]: { sid: 'u10801', at: stamp(), d: false }, [`tries/${c}/u10801`]: increment(1), [`guess/${c}/u10801/${id.X}`]: { p: '1111', at: stamp() }, [`spent/${c}/${id.X}/n`]: increment(1), [`spent/${c}/${id.X}/s`]: 'u10801' }), '시도와 표를 한 번에(규칙은 쓰기 전의 답을 본다)')
  // 틀림
  await allow(attempt('X', c, 'u10801', '9999'), '틀린 핀으로 시도 적기')
  await deny(claim('X', c, 'u10801'), '틀린 답으로 표 얻기')
  assert.deepEqual([await admin('GET', `tries/${c}/u10801`), await admin('GET', `spent/${c}/${id.X}`)], [1, { n: 1, s: 'u10801' }])
  assert.equal((await get(at('A2', `tries/${c}/u10801`))).val(), 1, '틀린 횟수는 로그인한 누구나 읽는다')
  await deny(get(at('anon', `tries/${c}/u10801`)), '로그인 없이 틀린 횟수 읽기')
  await deny(get(at('X', `tries/${c}`)), '틀린 횟수 목록 읽기')
  await deny(get(at('X', `guess/${c}/u10801/${id.X}`)), '내 답도 읽지 못한다')
  await deny(set(at('X', `guess/${c}/u10801/${id.X}/p`), '1111'), '시도 없이 답 바꾸기')
  await deny(remove(at('X', `tries/${c}/u10801`)), '틀린 횟수 스스로 지우기')
  await deny(set(at('X', `spent/${c}/${id.X}/n`), 0), '기기 한도 되돌리기')
  await deny(set(at('X', `spent/${c}/${id.X}`), { n: 2, s: 'u10801' }), '시도 없이 기기 한도만 쓰기')
  await deny(remove(at('X', `spent/${c}/${id.X}`)), '기기 한도 지우기')
  // 남이 남긴 맞는 답으로는 표를 얻지 못한다
  await adminPatch({ [`guess/${c}/u10801/${id.A2}`]: { p: '1111', at: Date.now() } })
  await deny(claim('X', c, 'u10801'), '남이 남긴 맞는 답으로 표 얻기')
  // 맞음. d는 규칙이 정한다(핀이 0000이 아니면 false)
  await allow(attempt('X', c, 'u10801', '1111'), '맞는 핀으로 시도 적기')
  await deny(set(at('X', `members/${c}/${id.A2}`), { sid: 'u10801', at: stamp(), d: false }), '남의 uid로 표 쓰기')
  await deny(ticket('X', 'u10801', true), '표의 d가 규칙과 다름')
  await deny(set(at('X', `members/${c}/${id.X}`), { sid: 'u10801', at: 5, d: false }), '표의 시각이 지금이 아님')
  await deny(set(at('X', `members/${c}/${id.X}`), { sid: 'u10801', at: stamp(), d: false, extra: 1 }), '표에 모르는 칸')
  await deny(ticket('X', 'u10802'), '다른 학생의 표 (그 학생의 답을 적지 않았다)')
  await deny(set(at('X', `holder/${c}/u10801`), id.X), '표 없이 자리만 쓰기')
  await allow(claim('X', c, 'u10801'), '맞는 답으로 표 얻기(표 + 자리 + 틀린 횟수·답 지우기)')
  assert.deepEqual([await admin('GET', `holder/${c}/u10801`), await admin('GET', `tries/${c}/u10801`), await admin('GET', `guess/${c}/u10801/${id.X}`)], [id.X, null, null])
  assert.equal((await get(at('X', `rosters/${c}/u10801`))).val(), '학생01', '표를 얻으면 자기 이름을 읽는다')
  await deny(set(at('X', `members/${c}/${id.X}/d`), true), '표의 칸 하나만 고치기')
  await deny(set(at('X', `holder/${c}/u10802`), id.X), '표를 가진 사람이 남의 자리 쓰기')
  // 0000으로 들어오면 d는 true여야 한다
  await allow(attempt('A2', c, 'u10803', '0000'), '0000으로 시도')
  await deny(claim('A2', c, 'u10803', false), '0000인데 d: false')
  await allow(claim('A2', c, 'u10803', true), '0000이면 d: true')
  // 1분 지난 답, 핀이 없는 학생
  await adminPatch({ [`guess/${c}/u10802/${id.B}`]: { p: '2222', at: Date.now() - 61000 }, [`rosters/${c}/u10804`]: '학생04', [`guess/${c}/u10804/${id.B}`]: { p: '0000', at: Date.now() } })
  await deny(claim('B', c, 'u10802'), '1분 지난 답으로 표 얻기')
  await deny(attempt('B', c, 'u10804', '0000'), '명단에만 있고 핀이 없는 학생으로 시도')
  await deny(claim('B', c, 'u10804', true), '핀이 없는 학생의 표 얻기')
  await deny(set(at('B', `members/${c}/${id.B}`), { sid: 'u10804', at: stamp(), d: false }), '핀이 없는 학생의 표 얻기(d: false)')
})

test('기기 한도는 학생 한 명의 시도에만 걸린다: 한 번의 쓰기로 여러 학생을 시도하거나, 한도 칸만 따로 쓸 수 없다', async () => {
  const { c } = await world()
  const guess = (sid) => ({ [`tries/${c}/${sid}`]: increment(1), [`guess/${c}/${sid}/${id.X}`]: { p: '9999', at: stamp() } })
  const spend = (sid) => ({ [`spent/${c}/${id.X}/n`]: increment(1), [`spent/${c}/${id.X}/s`]: sid })
  // 검토에서 찾은 공격: 한도 +1 하나로 반 전체의 틀린 횟수를 한꺼번에 올린다
  await deny(update(at('X', '/'), { ...guess('u10801'), ...guess('u10802'), ...guess('u10803'), ...spend('u10801') }), '한 번의 쓰기로 세 학생을 시도')
  await deny(update(at('X', '/'), { ...guess('u10801'), ...spend('u10802') }), '한도 칸이 다른 학생을 가리킴')
  await deny(update(at('X', '/'), { ...guess('u10801'), [`spent/${c}/${id.X}`]: increment(1) }), '옛 모양(숫자 하나)의 한도')
  await deny(update(at('X', '/'), { ...guess('u10801'), [`spent/${c}/${id.X}/n`]: 2, [`spent/${c}/${id.X}/s`]: 'u10801' }), '한도를 2씩')
  await deny(update(at('X', '/'), { ...guess('u10801'), [`spent/${c}/${id.A2}/n`]: increment(1), [`spent/${c}/${id.A2}/s`]: 'u10801' }), '남의 한도로 시도')
  assert.deepEqual([await admin('GET', `tries/${c}`), await admin('GET', `spent/${c}`)], [null, null], '거절된 시도는 아무것도 남기지 않는다')
  await allow(update(at('X', '/'), { ...guess('u10801'), ...spend('u10801') }), '학생 한 명의 시도')
  await allow(update(at('X', '/'), { ...guess('u10802'), ...spend('u10802') }), '다음 시도는 다른 학생이어도 된다(한도는 2)')
  assert.deepEqual(await admin('GET', `spent/${c}/${id.X}`), { n: 2, s: 'u10802' })
  // 한도 칸은 혼자서는 쓸 수 없다 (아무 이름으로 채워 저장 공간을 바닥내는 것을 막는다)
  await deny(update(at('X', '/'), spend('u10801')), '시도 없이 한도만 올리기')
  await deny(set(at('X', `spent/whatever-not-a-class/${id.X}`), { n: 1, s: 'u10801' }), '반이 아닌 이름 아래에 쓰기')
  await deny(set(at('X', `spent/whatever-not-a-class/${id.X}`), 1), '반이 아닌 이름 아래에 숫자 쓰기')
  await deny(set(at('X', `spent/${'k'.repeat(300)}/${id.X}`), 1), '긴 이름 아래에 쓰기')
  await deny(set(at('X', `spent/${c}/${id.X}/extra`), 1), '한도에 모르는 칸')
  await deny(get(at('A2', `spent/${c}/${id.X}`)), '남의 한도 읽기')
  assert.equal((await get(at('X', `spent/${c}/${id.X}/n`))).val(), 2, '내 한도는 읽는다')
})

test('핀 대조: 10번 틀리면 잠기고, 한 기기는 20번까지만 시도한다. 수업이 닫혀 있어도 시도하고 표를 얻는다(20.2)', async () => {
  const { c } = await world()
  await admin('PUT', `tries/${c}/u10801`, 9)
  await allow(attempt('X', c, 'u10801', '9999'), '10번째 시도')
  await deny(attempt('X', c, 'u10801', '1111'), '잠긴 뒤의 시도(맞는 핀이어도)')
  await deny(attempt('A2', c, 'u10801', '1111'), '잠긴 학생에게 다른 기기가 시도')
  await deny(remove(at('T2', `tries/${c}/u10801`)), '다른 교사가 잠금 풀기')
  await allow(remove(at('T', `tries/${c}/u10801`)), '교사가 잠금 풀기')
  await allow(attempt('X', c, 'u10801', '9999'), '풀린 뒤의 시도')
  await admin('PUT', `spent/${c}/${id.X}`, { n: 20, s: 'u10801' })
  await deny(attempt('X', c, 'u10802', '2222'), '기기 한도 20을 넘는 시도')
  await allow(attempt('A2', c, 'u10802', '9999'), '다른 기기는 시도할 수 있다')
  await deny(remove(at('T2', `spent/${c}`)), '다른 교사가 기기 한도 지우기')
  await allow(update(at('T', '/'), { [`tries/${c}`]: null, [`spent/${c}`]: null }), '모든 잠금 풀기')
  await allow(attempt('X', c, 'u10802', '9999'), '한도를 지운 뒤의 시도')
  await admin('DELETE', `now/${c}`)
  await allow(attempt('A2', c, 'u10802', '2222'), '수업이 닫혀 있을 때 시도(20.2)')
  await allow(claim('A2', c, 'u10802'), '수업이 닫혀 있을 때 표 얻기(20.2)')
})

test('핀 바꾸기: 그 자리를 쥐고 있고 지금 핀이 0000일 때만, 0000이 아닌 4자리로', async () => {
  const { c } = await world()
  const U = uidOf('u')
  who.U = client(U)
  id.U = U
  await seedStudent(c, U, 'u10803', { d: true }) // 0000으로 들어온 학생
  await seedStudent(c, id.A1, 'u10801')
  const pin = (name, sid) => at(name, `pins/${c}/${sid}`)
  await deny(set(pin('U', 'u10803'), '0000'), '0000으로 바꾸기')
  await deny(set(pin('U', 'u10803'), '123'), '3자리')
  await deny(set(pin('U', 'u10803'), '12a4'), '숫자가 아님')
  await deny(set(pin('U', 'u10803'), 1234), '글자열이 아님')
  await deny(remove(pin('U', 'u10803')), '학생이 핀 지우기')
  await deny(set(pin('U', 'u10802'), '4321'), '쥐고 있지 않은 학생의 핀')
  await deny(set(pin('X', 'u10803'), '4321'), '표가 없는 사람')
  await deny(set(pin('A1', 'u10801'), '4321'), '이미 정한 핀(0000이 아님) 바꾸기')
  await deny(get(pin('U', 'u10803')), '자기 핀 읽기')
  assert.equal((await get(at('U', `rosters/${c}/u10803`))).val(), '학생03', 'd: true인 표로 자기 이름은 읽는다')
  await allow(set(pin('U', 'u10803'), '4321'), '0000일 때 한 번 정하기')
  await deny(set(pin('U', 'u10803'), '5678'), '한 번 정한 핀을 다시 바꾸기')
  assert.equal(await admin('GET', `pins/${c}/u10803`), '4321')
  // 자리를 뺏긴 표로는 바꾸지 못한다
  await adminPatch({ [`pins/${c}/u10803`]: '0000', [`holder/${c}/u10803`]: id.X })
  await deny(set(pin('U', 'u10803'), '4321'), '자리가 남의 것일 때')
})

test('자리: 두 번째 기기가 들어오면 첫 기기는 그 순간 나가진다. 교사가 자리를 지워도 같다. d: true인 표로는 수업에 못 들어간다', async () => {
  const { c, r } = await world()
  const first = uidOf('first')
  who.first = client(first)
  id.first = first
  await seedStudent(c, first, 'u10801')
  const layer = `ink/${r}/s/m1/p001/u10801`
  const live = listen('first', `live/${r}`)
  const own = listen('first', layer)
  await until(() => live.values.length === 1 && own.values.length === 1, '첫 기기의 듣개')
  await allow(set(at('first', `${layer}/${ID(1)}`), STROKE()), '첫 기기가 쓰기')
  // 두 번째 기기(X)가 같은 학생으로 들어온다
  await allow(attempt('X', c, 'u10801', '1111'), '두 번째 기기의 시도')
  await allow(claim('X', c, 'u10801'), '두 번째 기기가 자리를 가져감')
  await until(() => live.cancelled && own.cancelled, '첫 기기의 듣개가 끊김')
  checks += 2
  await deny(set(at('first', `${layer}/${ID(2)}`), STROKE()), '밀려난 기기의 쓰기')
  await deny(get(at('first', `live/${r}`)), '밀려난 기기의 읽기')
  assert.equal((await get(at('first', `holder/${c}/u10801`))).val(), id.X, '밀려난 기기는 자리의 주인을 읽어 까닭을 안다')
  await deny(get(at('A2', `holder/${c}/u10801`)), '남의 자리 읽기')
  await deny(get(at('X', `holder/${c}`)), '학생이 자리 목록 읽기')
  await deny(set(at('first', `holder/${c}/u10801`), first), '밀려난 기기가 자리를 도로 쓰기')
  await deny(remove(at('first', `holder/${c}/u10801`)), '남이 쥔 자리 지우기')
  await allow(set(at('X', `${layer}/${ID(3)}`), STROKE()), '두 번째 기기가 쓰기')
  // 교사가 자리를 지우면(핀 되돌리기·빼기) 그 기기도 나가진다
  const second = listen('X', `live/${r}`)
  await until(() => second.values.length === 1, '두 번째 기기의 듣개')
  await allow(remove(at('T', `holder/${c}/u10801`)), '교사가 자리 지우기')
  await until(() => second.cancelled, '교사가 자리를 지우면 듣개가 끊김')
  checks++
  await deny(set(at('X', `${layer}/${ID(4)}`), STROKE()), '자리가 지워진 뒤의 쓰기')
  await allow(remove(at('X', `members/${c}/${id.X}`)), '자기 표 지우기')
  await deny(remove(at('X', `members/${c}/${first}`)), '남의 표 지우기')
  await allow(remove(at('T', `members/${c}/${first}`)), '교사가 표 지우기')
  await deny(get(at('X', `members/${c}`)), '학생이 표 목록 읽기')
  assert.equal(Object.keys((await get(at('T', `holder/${cls}`))).val()).length, 2, '교사는 자리 목록을 읽는다')
  // 0000으로 들어와 아직 핀을 바꾸지 않은 표
  await seedStudent(c, id.A2, 'u10803', { d: true })
  await deny(get(at('A2', `live/${r}`)), 'd: true인 표로 수업 읽기')
  await deny(set(at('A2', `ink/${r}/s/m1/p001/u10803/${ID(5)}`), STROKE()), 'd: true인 표로 필기')
  await deny(set(at('A2', `presence/${r}/u10803/${id.A2}`), { at: stamp(), away: false }), 'd: true인 표로 접속 현황 쓰기')
  await allow(remove(at('A2', `holder/${c}/u10803`)), '자기 자리 지우기([내가 아니에요])')
})

test('날짜: 오늘 새벽 4시(한국 시각) 전에 받은 표는 힘이 없다', async () => {
  const { c, r } = await world()
  const start = dayStart(Date.now())
  await seedStudent(c, id.A1, 'u10801', { at: start - 1000 })
  await deny(get(at('A1', `live/${r}`)), '어제 표로 수업 읽기')
  await deny(set(at('A1', `ink/${r}/s/m1/p001/u10801/${ID(1)}`), STROKE()), '어제 표로 필기')
  await deny(get(at('A1', `rosters/${c}/u10801`)), '어제 표로 이름 읽기')
  await seedStudent(c, id.A1, 'u10801', { at: start + 1 })
  await allow(get(at('A1', `live/${r}`)), '오늘 새벽 4시 뒤의 표로 수업 읽기')
  await seedStudent(c, id.A1, 'u10801', { at: 'soon' })
  await deny(get(at('A1', `live/${r}`)), '표의 시각이 숫자가 아님')
})

test('방에 들어온 사람만 읽는다: 방 주인, 그 반의 학생, 게스트. 다른 반 학생·낯선 사람은 못 읽는다', async () => {
  await adminPatch({ [`ink/${room}/t/m1/p001/${ID(1)}`]: STROKE(), [`ink/${room}/pr/m1/p001/rot`]: 90, [`wet/${room}/t/c000`]: 'AA' })
  const shared = [`live/${room}`, `meta/${room}/mats`, `ink/${room}/t`, `ink/${room}/pr`, `wet/${room}`]
  for (const path of shared) {
    await allow(get(at('G', path)), `게스트가 ${path} 읽기`)
    await allow(get(at('T', path)), `반 학생이 아닌 방 주인이 ${path} 읽기`)
    await allow(get(at('A1', path)), `반 학생이 ${path} 읽기`)
    await deny(get(at('B', path)), `다른 반 학생이 ${path} 읽기`)
    await deny(get(at('X', path)), `낯선 사람이 ${path} 읽기`)
    await deny(get(at('T2', path)), `다른 교사가 ${path} 읽기`)
    await deny(get(at('anon', path)), `로그인 없이 ${path} 읽기`)
  }
  await allow(get(at('X', `rooms/${room}`)), '방 자체는 로그인한 누구나 읽는다')
  await allow(get(at('X', `now/${cls}`)), '열린 수업은 로그인한 누구나 읽는다')
  await deny(get(at('anon', `now/${cls}`)), '로그인 없이 열린 수업 읽기')
  await deny(get(at('anon', `rooms/${room}`)), '로그인 없이 방 읽기')
  await deny(get(at('T', 'rooms')), '방 목록 읽기')
  // 반이 없는 방(3번 때의 방)은 주인만 읽는다
  const old = await seedRoom(id.T)
  await allow(get(at('T', `live/${old}`)), '옛 방을 주인이 읽기')
  await deny(get(at('A1', `live/${old}`)), '옛 방을 학생이 읽기')
  await deny(get(at('G', `live/${old}`)), '옛 방을 게스트가 읽기')
})

test('학생·게스트 층: 자기 층에만, 아는 자료에, 필기 허용이고 until 전이고 열려 있는 수업일 때만', async () => {
  const { c, r } = await world()
  await seedStudent(c, id.A1, 'u10801')
  await seedStudent(c, id.A2, 'u10802')
  const mine = `ink/${r}/s/m1/p001/u10801`
  const a = ID(1)
  await allow(set(at('A1', `${mine}/${a}`), STROKE()), '내 층에 쓰기')
  await allow(set(at('A1', `${mine}/${ID(2)}`), `O1{${'가'.repeat(3997)}`), '4000자')
  await deny(set(at('A1', `${mine}/${ID(3)}`), `O1{${'가'.repeat(3998)}`), '4001자')
  await deny(set(at('A1', `${mine}/${ID(3)}`), `1p------0-${'A'.repeat(3995)}`), '4005자 선')
  await deny(setWithPriority(at('A1', `${mine}/${ID(3)}`), STROKE(), 'x'.repeat(100000)), '우선순위')
  await deny(set(at('A1', `${mine}/${ID(3)}`), 'junk'), '모양이 틀린 글자열')
  await deny(set(at('A1', `${mine}/short`), STROKE()), 'ID 모양')
  await deny(set(at('A1', `ink/${r}/s/m9/p001/u10801/${ID(3)}`), STROKE()), '목록에 없는 자료')
  await deny(set(at('A1', `ink/${r}/s/m1/page1/u10801/${ID(3)}`), STROKE()), '페이지 키 모양')
  await deny(set(at('A1', `ink/${r}/s/m1/p001/u10802/${ID(3)}`), STROKE()), '다른 학생 층에 쓰기')
  await deny(set(at('A1', `ink/${r}/s/m1/p001/${id.A1}/${ID(3)}`), STROKE()), 'uid를 키로 한 층에 쓰기(3번 방식)')
  await deny(set(at('A1', `ink/${r}/s/m1/p001/g${id.A1}/${ID(3)}`), STROKE()), '학생이 게스트 키 층에 쓰기')
  await deny(set(at('A1', mine), { [ID(3)]: STROKE() }), '층 전체 set')
  await deny(remove(at('A1', mine)), '층 전체 지우기')
  await deny(set(at('A1', `ink/${r}/t/m1/p001/${ID(3)}`), STROKE()), '교사 층에 쓰기')
  await deny(set(at('A1', `ink/${room2}/s/m1/p001/u10801/${ID(3)}`), STROKE()), '다른 반의 방에 쓰기')
  await deny(set(at('B', `${mine}/${ID(3)}`), STROKE()), '다른 반의 같은 번호 학생이 쓰기')
  await deny(set(at('T', `${mine}/${ID(3)}`), STROKE()), '교사가 학생 층에 쓰기')
  await deny(set(at('X', `${mine}/${ID(3)}`), STROKE()), '낯선 사람이 쓰기')
  await deny(set(at('anon', `${mine}/${ID(3)}`), STROKE()), '로그인 없이 쓰기')
  // 읽기: 본인은 자기 층, 주인은 페이지의 학생 층 전체, 다른 학생은 못 본다
  assert.equal(Object.keys((await get(at('A1', mine))).val()).length, 2)
  await deny(get(at('A2', mine)), '다른 학생 층 읽기')
  await deny(get(at('A2', `${mine}/${a}`)), '다른 학생의 선 하나 읽기')
  await deny(get(at('A1', `ink/${r}/s/m1/p001`)), '학생이 페이지의 학생 층 전체 읽기')
  await deny(get(at('A1', `ink/${r}/s`)), '학생이 s 부모 읽기')
  await allow(get(at('T', `ink/${r}/s/m1/p001`)), '주인의 모니터링 읽기')
  await deny(get(at('T2', `ink/${r}/s/m1/p001`)), '다른 교사의 모니터링 읽기')
  // 게스트: 자기 층('g' + uid)에 쓰고, 남의 층은 못 읽는다
  await seedGuest(r, id.G)
  const guest = `ink/${r}/s/m1/p001/g${id.G}`
  await allow(set(at('G', `${guest}/${ID(4)}`), STROKE()), '게스트가 자기 층에 쓰기')
  await allow(get(at('G', guest)), '게스트가 자기 층 읽기')
  await deny(get(at('G', mine)), '게스트가 학생 층 읽기')
  await deny(set(at('G', `${mine}/${ID(5)}`), STROKE()), '게스트가 학생 층에 쓰기')
  await deny(set(at('G', `ink/${r}/s/m1/p001/${id.G}/${ID(5)}`), STROKE()), "게스트가 'g' 없는 키 층에 쓰기")
  await deny(get(at('A1', guest)), '학생이 게스트 층 읽기')
  await deny(set(at('X', `ink/${r}/s/m1/p001/g${id.X}/${ID(5)}`), STROKE()), '게스트가 아닌 사람이 게스트 키로 쓰기')
  await deny(get(at('G', `rosters/${c}`)), '게스트가 명단 읽기')
  // 필기 허용을 끄면 더하기도 지우기도 막힌다
  await allow(set(at('T', `live/${r}/allowInk`), false), '필기 허용 끄기')
  await deny(set(at('A1', `${mine}/${ID(6)}`), STROKE()), '잠긴 뒤 쓰기')
  await deny(remove(at('A1', `${mine}/${a}`)), '잠긴 뒤 지우기')
  await deny(set(at('G', `${guest}/${ID(6)}`), STROKE()), '잠긴 뒤 게스트 쓰기')
  await allow(set(at('T', `live/${r}/allowInk`), true), '필기 허용 켜기')
  await allow(remove(at('A1', `${mine}/${a}`)), '다시 열린 뒤 지우기')
  // until이 지나면 막힌다. until이 없어도(비어 있는 값과의 비교) 막힌다
  await allow(set(at('T', `live/${r}/until`), Date.now() - 1000), 'until을 지난 시각으로')
  await deny(set(at('A1', `${mine}/${ID(7)}`), STROKE()), 'until이 지난 뒤 쓰기')
  await admin('DELETE', `live/${r}/until`)
  await deny(set(at('A1', `${mine}/${ID(7)}`), STROKE()), 'until이 없을 때 쓰기')
  await deny(set(at('G', `${guest}/${ID(7)}`), STROKE()), 'until이 없을 때 게스트 쓰기')
  await admin('PUT', `live/${r}/until`, Date.now() + 3600e3)
  // 끝난 수업: 읽을 수는 있지만(표가 남아 있다면) 쓰지 못한다. now가 다른 방을 가리켜도 같다
  const next = await seedLesson(id.T, c, { open: false })
  await admin('PUT', `now/${c}`, { room: next, at: Date.now() })
  await deny(set(at('A1', `${mine}/${ID(8)}`), STROKE()), '끝난 수업(now가 다른 방)에 쓰기')
  await allow(set(at('A1', `ink/${next}/s/m1/p001/u10801/${ID(8)}`), STROKE()), '지금 열린 방에는 쓴다')
  await admin('DELETE', `now/${c}`)
  await deny(set(at('A1', `ink/${next}/s/m1/p001/u10801/${ID(9)}`), STROKE()), '닫힌 수업에 쓰기')
})

test('게스트: 교사가 켠 열쇠가 있어야 들어온다. 열쇠를 바꾸거나 내보내면 그 순간 끊긴다', async () => {
  const { r } = await world()
  const enter = (name, k, extra = {}) => set(at(name, `guests/${r}/${id[name]}`), { name: '손님', k, ...extra })
  await deny(enter('G', 'anykey12'), '게스트 입장이 꺼져 있을 때')
  await deny(set(at('G', `guests/${r}/${id.G}`), { name: '손님' }), '꺼져 있을 때 열쇠 없이(없는 것끼리 같지 않다)')
  await deny(set(at('X', `guestkey/${r}`), 'mykey123'), '낯선 사람이 열쇠 쓰기')
  await deny(set(at('T2', `guestkey/${r}`), 'mykey123'), '다른 교사가 열쇠 쓰기')
  await deny(set(at('T', `guestkey/${r}`), 'short'), '8자보다 짧은 열쇠')
  await deny(set(at('T', `guestkey/${r}`), 'k'.repeat(41)), '40자보다 긴 열쇠')
  await allow(set(at('T', `guestkey/${r}`), 'firstkey2345'), '교사가 게스트 입장 켜기')
  await deny(get(at('G', `guestkey/${r}`)), '게스트가 열쇠 읽기')
  await deny(enter('G', 'wrongkey2345'), '틀린 열쇠')
  await deny(enter('G', 'firstkey2345', { name: '' }), '빈 이름')
  await deny(enter('G', 'firstkey2345', { name: '가'.repeat(21) }), '이름 21자')
  await deny(enter('G', 'firstkey2345', { extra: 1 }), '모르는 칸')
  await deny(set(at('G', `guests/${r}/${id.X}`), { name: '손님', k: 'firstkey2345' }), '남의 uid로 들어가기')
  await allow(enter('G', 'firstkey2345'), '맞는 열쇠로 들어가기')
  await allow(get(at('G', `guests/${r}/${id.G}`)), '자기 게스트 칸 읽기')
  await deny(get(at('G', `guests/${r}`)), '게스트가 게스트 목록 읽기')
  await allow(get(at('T', `guests/${r}`)), '교사가 게스트 목록 읽기')
  const live = listen('G', `live/${r}`)
  await until(() => live.values.length === 1, '게스트의 듣개')
  await allow(set(at('G', `presence/${r}/g${id.G}/${id.G}`), { at: stamp(), away: false }), '게스트의 접속 현황')
  await deny(set(at('G', `presence/${r}/u10801/${id.G}`), { at: stamp(), away: false }), '게스트가 학생 키로 접속 현황 쓰기')
  await allow(set(at('T', `guestkey/${r}`), 'secondkey234'), '열쇠 바꾸기')
  await until(() => live.cancelled, '열쇠를 바꾸면 게스트의 듣개가 끊김')
  checks++
  await deny(set(at('G', `ink/${r}/s/m1/p001/g${id.G}/${ID(1)}`), STROKE()), '옛 열쇠의 게스트가 쓰기')
  await allow(enter('G', 'secondkey234'), '새 열쇠로 다시 들어가기')
  await allow(get(at('G', `live/${r}`)), '다시 들어온 게스트가 읽기')
  await deny(remove(at('X', `guests/${r}/${id.G}`)), '낯선 사람이 게스트 내보내기')
  await allow(remove(at('T', `guests/${r}/${id.G}`)), '교사가 게스트 내보내기')
  await deny(get(at('G', `live/${r}`)), '내보내진 게스트가 읽기')
  await allow(enter('G', 'secondkey234'), '열쇠가 그대로면 다시 들어올 수 있다')
  await allow(remove(at('G', `guests/${r}/${id.G}`)), '게스트가 스스로 나가기')
  await allow(update(at('T', '/'), { [`guestkey/${r}`]: null, [`guests/${r}`]: null }), '게스트 입장 끄기')
  await deny(enter('G', 'secondkey234'), '꺼진 뒤 들어가기')
})

test('접속 현황: 자기 키 자리에만 쓴다. 지우기는 표가 없어도 본인이 할 수 있다', async () => {
  const { c, r } = await world()
  await seedStudent(c, id.A1, 'u10801')
  const mine = `presence/${r}/u10801/${id.A1}`
  await allow(set(at('A1', mine), { at: stamp(), away: false }), '내 접속 현황 쓰기')
  await allow(set(at('A1', mine), { at: stamp(), away: true }), '화면 벗어남')
  await deny(set(at('A1', mine), { at: 5, away: false }), '시각이 지금이 아님')
  await deny(set(at('A1', mine), { at: stamp(), away: 'no' }), 'away가 참/거짓이 아님')
  await deny(set(at('A1', mine), { at: stamp(), away: false, extra: 1 }), '모르는 칸')
  await deny(set(at('A1', `presence/${r}/u10802/${id.A1}`), { at: stamp(), away: false }), '남의 학생 키로 쓰기')
  await deny(set(at('A1', `presence/${r}/u10801/${id.X}`), { at: stamp(), away: false }), '남의 uid로 쓰기')
  await deny(set(at('A1', `presence/${room2}/u10801/${id.A1}`), { at: stamp(), away: false }), '다른 반의 방에 쓰기')
  await deny(set(at('X', `presence/${r}/u10801/${id.X}`), { at: stamp(), away: false }), '표 없는 사람이 쓰기')
  await deny(get(at('A1', `presence/${r}`)), '학생이 접속 현황 읽기')
  await deny(get(at('T2', `presence/${r}`)), '다른 교사가 접속 현황 읽기')
  assert.equal((await get(at('T', `presence/${r}`))).val().u10801[id.A1].away, true)
  await deny(remove(at('A2', mine)), '남의 접속 현황 지우기')
  // 표가 지워진 뒤에도(로그아웃, 수업 끝) 내 것은 지울 수 있다. 끊길 때 서버가 지우는 것도 이 규칙을 탄다
  await adminPatch({ [`members/${c}/${id.A1}`]: null, [`holder/${c}/u10801`]: null })
  await deny(set(at('A1', mine), { at: stamp(), away: false }), '표가 없어진 뒤 쓰기')
  await allow(remove(at('A1', mine)), '표가 없어진 뒤 내 것 지우기')
  await admin('PUT', mine, { at: 1, away: false })
  await allow(remove(at('T', mine)), '방 주인이 하나 지우기')
  await admin('PUT', mine, { at: 1, away: false })
  await deny(remove(at('T2', `presence/${r}`)), '다른 교사가 통째로 지우기')
  await allow(remove(at('T', `presence/${r}`)), '방 주인이 통째로 지우기')
})

test('수업 열기·끝내기: now는 반 주인이, 없을 때만, 그 반의 자기 방으로. 한 번의 update가 통째로 통과한다', async () => {
  const c = await seedClass(id.T, { pins: PINS })
  const r = await seedLesson(id.T, c, { open: false })
  const other = await seedLesson(id.T, cls, { open: false }) // 내 방이지만 다른 반의 방
  const open = (name, value) => set(at(name, `now/${c}`), value)
  await deny(open('T2', { room: r, at: stamp() }), '다른 교사가 열기')
  await deny(open('X', { room: r, at: stamp() }), '낯선 사람이 열기')
  await deny(open('T', { room: room2, at: stamp() }), '남의 방으로 열기')
  await deny(open('T', { room: other, at: stamp() }), '다른 반의 방으로 열기')
  await deny(open('T', { room: roomCode(), at: stamp() }), '없는 방으로 열기')
  await deny(open('T', { room: r, at: 5 }), '연 시각이 지금이 아님')
  await deny(open('T', { room: r, at: stamp(), extra: 1 }), '모르는 칸')
  await deny(open('T', { room: r }), 'at 없음')
  // 동시에 두 번 열면 하나만 된다 (같은 계정의 두 기기)
  const twin = client(id.T)
  const results = await Promise.allSettled([open('T', { room: r, at: stamp() }), set(ref(twin, `now/${c}`), { room: r, at: stamp() })])
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected'], 'now 두 번 만들기 중 하나만')
  checks++
  await deny(open('T', { room: r, at: stamp() }), '열려 있는 수업을 다시 열기')
  await deny(set(at('T', `now/${c}/room`), other), '열려 있는 수업의 방 바꾸기')
  await deny(remove(at('T2', `now/${c}`)), '다른 교사가 끝내기')
  // 끝내기: 여덟 자리를 한 번에
  await seedStudent(c, id.A1, 'u10801')
  await seedGuest(r, id.G)
  await adminPatch({ [`presence/${r}/u10801/${id.A1}`]: { at: 1, away: false }, [`guess/${c}/u10802/${id.X}`]: { p: '1', at: 1 }, [`spent/${c}/${id.X}`]: { n: 3, s: "u10802" } })
  const end = { [`now/${c}`]: null, [`members/${c}`]: null, [`holder/${c}`]: null, [`guess/${c}`]: null, [`spent/${c}`]: null, [`guestkey/${r}`]: null, [`guests/${r}`]: null, [`presence/${r}`]: null }
  await deny(update(at('T2', '/'), end), '다른 교사가 수업 끝내기')
  await deny(update(at('A1', '/'), end), '학생이 수업 끝내기')
  await allow(update(at('T', '/'), end), '수업 끝내기')
  for (const path of Object.keys(end)) assert.equal(await admin('GET', path), null, path)
  await deny(get(at('A1', `live/${r}`)), '수업이 끝난 뒤 학생이 읽기')
  await deny(get(at('G', `live/${r}`)), '수업이 끝난 뒤 게스트가 읽기')
  // 열기(이어서 열기): now + until + 앞 수업의 표·자리·틀린 횟수 지우기를 한 번에
  await seedStudent(c, id.A1, 'u10801')
  await adminPatch({ [`tries/${c}/u10802`]: 10, [`spent/${c}/${id.X}`]: { n: 20, s: "u10802" } })
  const reopen = { [`now/${c}`]: { room: r, at: stamp() }, [`live/${r}/until`]: Date.now() + 12 * 3600e3 }
  for (const tree of ['members', 'holder', 'tries', 'guess', 'spent']) reopen[`${tree}/${c}`] = null
  await deny(update(at('T2', '/'), reopen), '다른 교사가 수업 열기')
  await allow(update(at('T', '/'), reopen), '수업 열기')
  for (const tree of ['members', 'holder', 'tries', 'guess', 'spent']) assert.equal(await admin('GET', `${tree}/${c}`), null, tree)
  // 통째로 쓰기는 지우기뿐이다
  await deny(set(at('T', `members/${c}`), { [id.T]: { sid: 'u10801', at: 1, d: false } }), '교사가 표를 통째로 쓰기')
  await deny(set(at('T', `holder/${c}`), { u10801: id.T }), '교사가 자리를 통째로 쓰기')
  await deny(set(at('T', `tries/${c}`), { u10801: 3 }), '교사가 틀린 횟수를 통째로 쓰기')
  await deny(set(at('T', `pins/${c}`), { u10801: '1234' }), '교사가 핀을 통째로 쓰기')
})

test('rooms: 등록된 교사가 자기 반으로, 한 번만 만든다. 방 지우기·반 지우기는 한 번의 update로', async () => {
  const c = await seedClass(id.T, { pins: PINS })
  const r = roomCode()
  const make = (owner, extra = {}) => ({ owner, created: stamp(), class: c, ...extra })
  await deny(set(at('X', `rooms/${r}`), make(id.X)), '등록 안 된 사람의 방 만들기')
  await deny(set(at('anon', `rooms/${r}`), make('nobody')), '로그인 없이 방 만들기')
  await deny(set(at('T', `rooms/${r}`), make(id.X)), '남의 이름으로 방 만들기')
  await deny(set(at('T2', `rooms/${r}`), make(id.T2)), '남의 반으로 방 만들기')
  await deny(set(at('T', `rooms/${r}`), make(id.T, { class: classCode() })), '없는 반으로 방 만들기')
  await deny(set(at('T', `rooms/${r}`), { owner: id.T, created: stamp() }), '반 없이 방 만들기(3번 방식)')
  await deny(set(at('T', `rooms/${r}`), make(id.T, { created: 123 })), '만든 시각이 서버 시각이 아님')
  await deny(set(at('T', `rooms/${r}`), make(id.T, { extra: 1 })), '모르는 칸')
  await deny(set(at('T', 'rooms/rabc'), make(id.T)), '방 코드 모양이 다름')
  await deny(set(at('T', 'rooms/rabcdefi'), make(id.T)), '방 코드에 쓰지 않는 글자(i)')
  await deny(setWithPriority(at('T', `rooms/${r}`), make(id.T), 'p'), '우선순위를 붙인 방')
  await deny(update(at('T', '/'), { [`rooms/${r}`]: make(id.T), [`live/${r}/follow`]: true }), '방과 live를 한 번에(주인은 쓰기 전의 값으로 본다)')
  for (const tree of ['ink', 'meta', 'live', 'wet', 'presence', 'guests', 'guestkey']) {
    await admin('PUT', `${tree}/${r}`, tree === 'guestkey' ? 'leftover1' : { left: { over: 1 } })
    await deny(set(at('T', `rooms/${r}`), make(id.T)), `${tree}에 찌꺼기가 있는 코드`)
    await admin('DELETE', `${tree}/${r}`)
  }
  await allow(update(at('T', '/'), { [`rooms/${r}`]: make(id.T), [`mine/${id.T}/rooms/${r}`]: { class: c, created: stamp() } }), '방 만들기(방 + 내 수업 목록)')
  await deny(set(at('T', `rooms/${r}`), make(id.T)), '있는 방을 다시 만들기')
  await deny(set(at('T2', `rooms/${r}/owner`), id.T2), '주인 바꾸기(다른 교사)')
  await deny(set(at('T', `rooms/${r}/class`), cls), '방의 반 바꾸기')
  await deny(remove(at('T', `rooms/${r}/created`)), '칸 하나만 지우기')
  await deny(remove(at('A1', `rooms/${r}`)), '학생이 방 지우기')
  await deny(remove(at('T2', `rooms/${r}`)), '다른 교사가 방 지우기')
  // 방 지우기: 열려 있는 수업이면 끝내기와 같은 것도 함께
  await adminPatch({ [`now/${c}`]: { room: r, at: Date.now() }, [`live/${r}`]: { follow: true, allowInk: true, until: Date.now() + 3600e3 }, [`meta/${r}/mats/m1`]: WHITEBOARD })
  await seedStudent(c, id.A1, 'u10801')
  await seedGuest(r, id.G)
  await set(at('T', `ink/${r}/t/m1/p001/${ID(1)}`), STROKE())
  await set(at('A1', `ink/${r}/s/m1/p001/u10801/${ID(2)}`), STROKE())
  await set(at('A1', `presence/${r}/u10801/${id.A1}`), { at: stamp(), away: false })
  await set(at('T', `wet/${r}/t/c000`), 'AA')
  const wipe = { [`mine/${id.T}/rooms/${r}`]: null }
  for (const tree of ['ink', 'meta', 'live', 'wet', 'rooms', 'presence', 'guests', 'guestkey']) wipe[`${tree}/${r}`] = null
  for (const tree of ['now', 'members', 'holder', 'guess', 'spent']) wipe[`${tree}/${c}`] = null
  await deny(update(at('A1', '/'), wipe), '학생이 방 지우기(한 번에)')
  await deny(update(at('T2', '/'), wipe), '다른 교사가 방 지우기(한 번에)')
  await deny(remove(at('A1', `ink/${r}`)), '학생이 필기 전체 지우기')
  await deny(set(at('T', `ink/${r}`), { t: { m1: { p001: { [ID(3)]: STROKE() } } } }), '필기 전체 set')
  await deny(set(at('T', `meta/${r}`), { mats: { m1: WHITEBOARD } }), 'meta 통째로 쓰기')
  await allow(update(at('T', '/'), wipe), '주인이 방 지우기')
  for (const path of Object.keys(wipe)) assert.equal(await admin('GET', path), null, path)
  // 반 지우기: 열한 자리를 한 번에. 남는 것이 없다
  const code = joinCode()
  await adminPatch({ [`join/${code}`]: { owner: id.T, classes: { [c]: true } }, [`tries/${c}/u10801`]: 2, [`spent/${c}/${id.X}`]: { n: 1, s: "u10801" }, [`guess/${c}/u10801/${id.X}`]: { p: '1', at: 1 }, [`now/${c}`]: { room: r, at: 1 } })
  await seedStudent(c, id.A1, 'u10801')
  const drop = { [`classes/${c}`]: null, [`mine/${id.T}/classes/${c}`]: null, [`join/${code}/classes/${c}`]: null }
  const trees = ['rosters', 'pins', 'tries', 'guess', 'spent', 'members', 'holder', 'now']
  for (const tree of trees) drop[`${tree}/${c}`] = null
  await deny(update(at('T2', '/'), Object.fromEntries(trees.map((tree) => [`${tree}/${c}`, null]))), '다른 교사가 반의 것을 한 번에 지우기')
  await deny(remove(at('T2', `classes/${c}`)), '다른 교사가 반 지우기')
  await deny(remove(at('T2', `rosters/${c}`)), '다른 교사가 명단 통째로 지우기')
  await allow(update(at('T', '/'), drop), '주인이 반 지우기')
  for (const path of Object.keys(drop)) assert.equal(await admin('GET', path), null, path)
  await deny(get(at('T', `rosters/${c}`)), '지워진 반의 명단 읽기(주인이 없다)')
})

test('live·meta: 주인만 쓰고 정해진 칸만 받는다', async () => {
  const { r } = await world()
  const now = Date.now()
  await allow(update(at('T', `live/${r}`), { follow: false, allowInk: true, until: now + 12 * 3600e3, at: 'm1/p001 0,0,1920,1080' }), '주인의 live 쓰기')
  await allow(set(at('T', `live/${r}/at`), 'm2/p003 -120,-40,960,540'), '음수 좌표')
  await allow(set(at('T', `live/${r}/host`), 'tab-1234abcd'), '진행하는 화면 번호')
  await deny(set(at('T', `live/${r}/host`), 'x'.repeat(21)), 'host가 20자를 넘음')
  await deny(set(at('T', `live/${r}/host`), 12), 'host가 글자열이 아님')
  await allow(remove(at('T', `live/${r}/host`)), 'host 지우기')
  await deny(set(at('T', `live/${r}/until`), now + 2 * 86400e3), 'until이 하루보다 멂')
  await deny(set(at('T', `live/${r}/until`), 'soon'), 'until이 숫자가 아님')
  await deny(set(at('T', `live/${r}/at`), 'x'.repeat(81)), 'at이 80자를 넘음')
  await deny(set(at('T', `live/${r}/follow`), 'yes'), 'follow가 참/거짓이 아님')
  await deny(set(at('T', `live/${r}/other`), 1), '모르는 칸')
  await deny(set(at('T', `live/${r}`), 'x'), 'live 전체를 값 하나로')
  await deny(setWithPriority(at('T', `live/${r}/follow`), true, 'x'.repeat(100)), '우선순위')
  await deny(set(at('A1', `live/${room}/allowInk`), true), '학생의 live 쓰기')
  await deny(set(at('A1', `live/${room}/host`), 'me'), '학생의 host 쓰기')
  await deny(set(at('G', `live/${room}/follow`), false), '게스트의 live 쓰기')
  await deny(set(at('T2', `live/${r}/follow`), true), '다른 교사의 live 쓰기')
  await deny(set(at('X', `live/${r}/follow`), true), '낯선 사람의 live 쓰기')
  await deny(get(at('A1', 'live')), 'live 목록 읽기')

  await allow(set(at('T', `meta/${r}/mats/m2`), '{"k":"p","t":"가","n":3,"o":2,"z":[595,842],"b":1000}'), '자료 더하기')
  await allow(set(at('T', `meta/${r}/mats/m1234`), WHITEBOARD), '자료 번호 4자리')
  await deny(set(at('T', `meta/${r}/mats/x1`), WHITEBOARD), '자료 키 모양')
  await deny(set(at('T', `meta/${r}/mats/m12345`), WHITEBOARD), '자료 번호 5자리')
  await deny(set(at('T', `meta/${r}/mats/m3`), 'x'.repeat(2001)), '2000자 초과')
  await deny(set(at('T', `meta/${r}/mats/m3`), { k: 'w' }), '글자열이 아님')
  await deny(set(at('T', `meta/${r}/other`), 1), '모르는 칸')
  await deny(set(at('A1', `meta/${room}/mats/m5`), WHITEBOARD), '학생이 자료 더하기')
  await deny(set(at('T2', `meta/${r}/mats/m5`), WHITEBOARD), '다른 교사가 자료 더하기')
  assert.deepEqual(Object.keys((await get(at('T', `meta/${r}/mats`))).val()), ['m1', 'm1234', 'm2'])
  await deny(get(at('T', `meta/${r}`)), 'meta 부모 읽기')
})

test('교사 층·회전·쓰는 중인 선 조각: 주인만 쓴다', async () => {
  const layer = `ink/${room}/t/m1/p001`
  const a = ID(1)
  await allow(set(at('T', `${layer}/${a}`), STROKE()), '선 쓰기')
  await allow(update(at('T', '/'), { [`${layer}/${ID(2)}`]: 'O1{"k":"t"}', [`ink/${room}/t/m1/p002/${ID(3)}`]: STROKE() }), '여러 경로 한 번에')
  await allow(set(at('T', `${layer}/${ID(4)}`), `O1{${'한'.repeat(3997)}`), '4000자 한글 물건')
  await deny(set(at('T', `${layer}/${ID(5)}`), 'hello'), '선도 물건도 아닌 글자열')
  await deny(set(at('T', `${layer}/${ID(5)}`), '2p------0-AA'), '모르는 버전')
  await deny(set(at('T', `${layer}/${ID(5)}`), '1p------9-AA'), '깃발 값이 범위 밖')
  await deny(set(at('T', `${layer}/${ID(5)}`), { x: STROKE() }), '객체')
  await deny(set(at('T', `${layer}/${ID(5)}`), 12), '숫자')
  await deny(set(at('T', `${layer}/${a.slice(0, 19)}`), STROKE()), 'ID가 19글자')
  await deny(set(at('T', `${layer}/${a.slice(0, 19)}!`), STROKE()), 'ID에 쓰지 않는 글자')
  await deny(set(at('T', `ink/${room}/t/m1/p1/${ID(6)}`), STROKE()), '페이지 키 모양')
  await deny(set(at('T', `ink/${room}/t/mat/p001/${ID(6)}`), STROKE()), '자료 키 모양')
  await deny(set(at('T', layer), { [ID(7)]: STROKE() }), '층 전체 set')
  await deny(remove(at('T', layer)), '층 전체 지우기')
  await deny(setWithPriority(at('T', `${layer}/${ID(8)}`), STROKE(), 'x'.repeat(5000)), '우선순위에 큰 값 숨기기')
  await deny(set(at('A1', `${layer}/${ID(9)}`), STROKE()), '학생이 교사 층에 쓰기')
  await deny(remove(at('A1', `${layer}/${a}`)), '학생이 교사 선 지우기')
  await deny(set(at('G', `${layer}/${ID(9)}`), STROKE()), '게스트가 교사 층에 쓰기')
  await deny(set(at('T2', `${layer}/${ID(9)}`), STROKE()), '다른 교사가 쓰기')
  await allow(remove(at('T', `${layer}/${a}`)), '선 지우기')
  await deny(get(at('T', `ink/${room}`)), '방의 필기 전체 읽기')
  await deny(get(at('T', 'ink')), 'ink 목록 읽기')

  const rot = `ink/${room}/pr/m1/p001/rot`
  for (const value of [0, 90, 180, 270]) await allow(set(at('T', rot), value), `회전 ${value}`)
  await deny(set(at('T', rot), 45), '회전 45')
  await deny(set(at('T', rot), '90'), '회전이 글자열')
  await deny(set(at('T', `ink/${room}/pr/m1/p001/other`), 1), '모르는 칸')
  await deny(set(at('T', `ink/${room}/pr/m1/p1/rot`), 90), '페이지 키 모양')
  await deny(set(at('A1', rot), 180), '학생이 회전')
  await deny(set(at('T2', rot), 180), '다른 교사가 회전')
  await allow(remove(at('T', rot)), '회전 지우기')

  const wet = `wet/${room}/t`
  await allow(set(at('T', `${wet}/c000`), `${ID(1)} m1/p001:${STROKE()}`), '조각 쓰기')
  await allow(set(at('T', `${wet}/c001`), 'A'.repeat(4200)), '4200자 조각')
  await deny(set(at('T', `${wet}/c002`), 'A'.repeat(4201)), '4201자 조각')
  await deny(set(at('T', `${wet}/x`), 'AA'), '조각 키 모양')
  await deny(set(at('T', `${wet}/c0000`), 'AA'), '조각 키 4자리')
  await deny(set(at('T', `${wet}/c002`), 5), '글자열이 아님')
  await deny(set(at('T', wet), 'AA'), 't를 값 하나로')
  await deny(set(at('T', `wet/${room}/s`), { c000: 'AA' }), 't가 아닌 칸')
  await deny(setWithPriority(at('T', `${wet}/c002`), 'AA', 'x'.repeat(100)), '우선순위')
  await deny(set(at('A1', `${wet}/c002`), 'AA'), '학생이 조각 쓰기')
  await deny(set(at('T2', `${wet}/c002`), 'AA'), '다른 교사가 조각 쓰기')
  assert.deepEqual(Object.keys((await get(at('A1', `wet/${room}`))).val().t), ['c000', 'c001'])
  // 완성된 선과 조각 지우기를 한 번에 (16.8)
  await allow(update(at('T', '/'), { [`ink/${room}/t/m1/p001/${ID(1)}`]: STROKE(), [wet]: null }), '선 넣기 + 조각 지우기')
  await allow(remove(at('T', `wet/${room}`)), '조각 전체 지우기')
})

test('기기 점검 신호: 로그인해야 읽고 쓴다. 칸마다 우선순위에 큰 값을 숨겨 넣을 수 없다', async () => {
  const signal = () => ({ id: 'abc', from: 'test', sentAt: serverTimestamp(), nonce: 'n1' })
  await deny(set(at('anon', 'diagnostics/signal'), signal()), '로그인 없이 신호 쓰기')
  await deny(get(at('anon', 'diagnostics/signal')), '로그인 없이 신호 읽기')
  await allow(set(at('X', 'diagnostics/signal'), signal()), '로그인한 사람의 신호')
  await allow(get(at('A1', 'diagnostics/signal')), '로그인한 사람이 신호 읽기')
  const big = 'x'.repeat(5000)
  for (const key of ['id', 'from', 'nonce']) {
    const hidden = { ...signal(), [key]: { '.value': 'a', '.priority': big } }
    await deny(set(at('X', 'diagnostics/signal'), hidden), `${key} 칸의 우선순위에 큰 값`)
  }
  await deny(set(at('X', 'diagnostics/signal'), { ...signal(), sentAt: { '.value': serverTimestamp(), '.priority': big } }), 'sentAt 칸의 우선순위에 큰 값')
  await deny(setWithPriority(at('X', 'diagnostics/signal/id'), 'a', big), '칸 하나에 직접 우선순위')
  await deny(remove(at('X', 'diagnostics/signal')), '신호 지우기')
})

// ── 18.3 수업 설계 ───────────────────────────────────────────
const lessonKey = () => roomCode().replace(/^r/, 'l')
const lessonOf = (owner, extra = {}) => ({ owner, no: 1, title: '한국사2. 가', created: stamp(), ...extra })

test('mine의 새 칸(18.3): 교시 시각·수업 길이·과목·차시 목록. 등록된 교사 본인만, 모양대로', async () => {
  const mine = `mine/${id.T}`
  await allow(set(at('T', `${mine}/bells`), '09:00,09:55,10:50'), '교시 시각')
  await deny(set(at('T', `${mine}/bells`), '9:00'), '시각이 두 자리가 아님')
  await deny(set(at('T', `${mine}/bells`), Array(11).fill('09:00').join(',')), '11교시')
  await deny(set(at('T', `${mine}/bells`), 900), '교시 시각이 글자열이 아님')
  await deny(set(at('X', `mine/${id.X}/bells`), '09:00'), '등록 안 된 사람')
  await deny(set(at('T2', `${mine}/bells`), '09:00'), '남의 설정 쓰기')
  await deny(get(at('T2', `${mine}/bells`)), '남의 설정 읽기')
  await allow(set(at('T', `${mine}/len`), 50), '수업 길이')
  for (const bad of [9, 241, 50.5, '50']) await deny(set(at('T', `${mine}/len`), bad), `수업 길이 ${bad}`)
  const s = `${mine}/subjects/sabcdefg`
  await allow(set(at('T', s), { name: '한국사2', units: 'Ⅰ. 가\n  1. 나' }), '과목')
  await allow(set(at('T', `${mine}/subjects/sabcdefh`), { name: '빈 과목', units: '' }), '단원 목록이 빈 과목')
  await allow(set(at('T', `${mine}/subjects/sabcdefj`), { name: '이름만' }), '단원 목록 없는 과목')
  await deny(set(at('T', s), { name: '', units: '' }), '과목 이름이 빔')
  await deny(set(at('T', s), { name: '가'.repeat(21) }), '과목 이름 21자')
  await deny(set(at('T', s), { name: '가', units: 'x'.repeat(30001) }), '단원 목록 30001자')
  await deny(set(at('T', s), { name: '가', extra: 1 }), '모르는 칸')
  await deny(set(at('T', `${mine}/subjects/sabc`), { name: '가' }), '과목 키 모양')
  await allow(remove(at('T', s)), '과목 지우기')
  // 차시 목록: 쓴 뒤에 그 차시의 주인이 나
  const mineL = lessonKey()
  const theirs = lessonKey()
  await admin('PUT', `lessons/${theirs}`, { owner: id.T2, no: 1, title: '가', created: 1 })
  await deny(set(at('T', `${mine}/lessons/${lessonKey()}`), true), '없는 차시')
  await deny(set(at('T', `${mine}/lessons/${theirs}`), true), '남의 차시')
  await allow(update(at('T', '/'), { [`lessons/${mineL}`]: lessonOf(id.T), [`${mine}/lessons/${mineL}`]: true }), '차시와 목록을 한 번에')
  await deny(set(at('T', `${mine}/lessons/${mineL}`), 'yes'), '목록 값이 true가 아님')
  await allow(update(at('T', '/'), { [`lessons/${mineL}`]: null, [`${mine}/lessons/${mineL}`]: null }), '차시와 목록을 한 번에 지우기')
})

test('lessons(18.3): 주인만 읽고 쓴다. 배정은 내 반에만, 칸마다 모양', async () => {
  const L = lessonKey()
  const path = `lessons/${L}`
  await deny(set(at('X', path), lessonOf(id.X)), '등록 안 된 사람이 만들기')
  await deny(set(at('T', path), lessonOf(id.T2)), '남의 이름으로 만들기')
  await deny(set(at('T', 'lessons/labc'), lessonOf(id.T)), '차시 키 모양')
  const bad = {
    '번호 0': { no: 0 },
    '번호 1000': { no: 1000 },
    '번호 1.5': { no: 1.5 },
    '수업명 빔': { title: '' },
    '수업명 101자': { title: '가'.repeat(101) },
    '학습주제 201자': { topic: '가'.repeat(201) },
    '공지 1001자': { notice: '가'.repeat(1001) },
    '단원 301자': { u: '가'.repeat(301) },
    '과목 키 모양': { s: 'xabcdefg' },
    '자료 키 모양': { mats: { x1: WHITEBOARD } },
    '자료 2001자': { mats: { m1: 'x'.repeat(2001) } },
    '모르는 칸': { extra: 1 },
    '만든 시각이 서버 시각이 아님': { created: 123 },
    '남의 반 배정': { classes: { [cls2]: { at: 1 } } },
    '없는 반 배정': { classes: { [classCode()]: { at: 1 } } },
    '배정에 시각 없음': { classes: { [cls]: { room } } },
    '배정의 방 모양': { classes: { [cls]: { at: 1, room: 'nope' } } },
    '배정의 done이 false': { classes: { [cls]: { at: 1, done: false } } },
    '배정에 모르는 칸': { classes: { [cls]: { at: 1, x: 1 } } },
  }
  for (const [what, extra] of Object.entries(bad)) await deny(set(at('T', path), lessonOf(id.T, extra)), what)
  await deny(setWithPriority(at('T', path), lessonOf(id.T), 'p'), '우선순위')
  const full = lessonOf(id.T, { s: 'sabcdefg', u: 'Ⅰ. 가|1. 나', topic: '주제', notice: '공지', mats: { m1: WHITEBOARD, m2: '{"k":"y"}' }, classes: { [cls]: { at: 1, room, done: true } } })
  await allow(set(at('T', path), full), '모든 칸을 채운 차시')
  await allow(get(at('T', path)), '주인이 읽기')
  for (const name of ['T2', 'A1', 'G', 'X', 'anon']) await deny(get(at(name, path)), `${name}가 읽기`)
  await deny(get(at('T', 'lessons')), '차시 목록 통째로 읽기')
  await deny(set(at('T2', `${path}/title`), '바꿈'), '다른 교사가 고치기')
  await deny(remove(at('T2', path)), '다른 교사가 지우기')
  await deny(set(at('T', `${path}/created`), 5), '만든 시각 바꾸기')
  await allow(update(at('T', path), { title: '고침', created: await admin('GET', `${path}/created`) }), '만든 시각은 그대로 두고 고치기')
  await allow(set(at('T', `${path}/classes/${cls}/done`), true), '종료 표시')
  await deny(set(at('T', `${path}/classes/${classCode()}/done`), true), '배정 없는 반에 종료 표시(at 없음)')
  await allow(remove(at('T', `${path}/classes/${cls}/room`)), '배정의 방만 지우기')
  await allow(remove(at('T', path)), '주인이 지우기')
})

test('classes의 과목·시간표, rooms.lesson, meta.info, live.started (18.3)', async () => {
  const c = await seedClass(id.T, { pins: PINS })
  await allow(set(at('T', `classes/${c}/subject`), 'sabcdefg'), '반의 과목')
  await deny(set(at('T', `classes/${c}/subject`), 'abc'), '과목 키 모양')
  await deny(set(at('T2', `classes/${c}/subject`), 'sabcdefg'), '다른 교사가 과목 정하기')
  await allow(remove(at('T', `classes/${c}/subject`)), '과목 지우기')
  await allow(set(at('T', `classes/${c}/tt`), '1:3,5;3:2;5:4'), '반 시간표')
  const ten = '1,2,3,4,5,6,7,8,9,10'
  for (const bad of ['8:1', '1:', '1:3;', '월:1', `1:${ten};2:${ten};3:${ten};4:${ten}`]) await deny(set(at('T', `classes/${c}/tt`), bad), `시간표 ${bad.slice(0, 12)}`)
  await deny(set(at('T2', `classes/${c}/tt`), '1:1'), '다른 교사가 시간표 쓰기')
  await allow(get(at('A1', `classes/${c}/tt`)), '로그인한 사람은 반을 읽는다(반의 읽기와 같다)')
  await allow(remove(at('T', `classes/${c}/tt`)), '시간표 지우기')

  // 방의 차시: 만들 때만, 쓴 뒤에 그 차시의 주인이 나
  const L = lessonKey()
  const theirs = lessonKey()
  await adminPatch({ [`lessons/${L}`]: { owner: id.T, no: 1, title: '가', created: 1 }, [`lessons/${theirs}`]: { owner: id.T2, no: 1, title: '나', created: 1 } })
  const make = (lesson) => {
    const r = roomCode()
    return { r, write: update(at('T', '/'), { [`rooms/${r}`]: { owner: id.T, created: stamp(), class: c, lesson }, [`mine/${id.T}/rooms/${r}`]: { class: c, created: stamp() } }) }
  }
  await deny(make(theirs).write, '남의 차시로 방 만들기')
  await deny(make(lessonKey()).write, '없는 차시로 방 만들기')
  await deny(make('lnope').write, '차시 키 모양')
  const made = make(L)
  await allow(made.write, '내 차시로 방 만들기')
  await deny(set(at('T', `rooms/${made.r}/lesson`), L), '만든 방에 차시 넣기(방은 고칠 수 없다)')
  assert.equal((await get(at('A1', `rooms/${made.r}/lesson`))).val(), L)

  // 대기 화면 정보와 시작 여부: 방에 들어온 사람이 읽고, 방 주인만 쓴다
  const info = '{"t":"가","no":1,"topic":"","notice":"","at":1}'
  await allow(set(at('T', `meta/${room}/info`), info), '대기 화면 정보')
  await deny(set(at('T', `meta/${room}/info`), 'x'.repeat(2001)), '정보 2001자')
  await deny(set(at('T', `meta/${room}/info`), { t: '가' }), '정보가 글자열이 아님')
  await deny(setWithPriority(at('T', `meta/${room}/info`), info, 'p'), '정보에 우선순위')
  await allow(set(at('T', `live/${room}/started`), false), '대기 화면으로')
  await deny(set(at('T', `live/${room}/started`), 'no'), 'started가 참/거짓이 아님')
  for (const name of ['A1', 'G']) {
    assert.equal((await get(at(name, `meta/${room}/info`))).val(), info)
    assert.equal((await get(at(name, `live/${room}/started`))).val(), false)
    checks += 2
    await deny(set(at(name, `meta/${room}/info`), '{}'), `${name}가 정보 쓰기`)
    await deny(set(at(name, `live/${room}/started`), true), `${name}가 수업 시작`)
  }
  for (const name of ['B', 'X']) {
    await deny(get(at(name, `meta/${room}/info`)), `${name}가 정보 읽기`)
    await deny(get(at(name, `live/${room}/started`)), `${name}가 시작 여부 읽기`)
  }
  await deny(set(at('T2', `meta/${room}/info`), info), '다른 교사가 정보 쓰기')
  await deny(set(at('T2', `live/${room}/started`), true), '다른 교사가 수업 시작')
  await allow(set(at('T', `live/${room}/started`), true), '수업 시작')
})
