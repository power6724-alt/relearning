// 교사의 반·명단 시험 (docs/board-design.md 17.7 "교사가 하는 쓰기"). 진짜 규칙이 걸린 에뮬레이터에서 src/lib/classes.js를 확인한다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { onValue, ref } from 'firebase/database'
import {
  addStudent,
  applyRoster,
  createClass,
  deleteClass,
  ensureJoin,
  isTeacherRegistered,
  readClass,
  removeStudent,
  resetPin,
  unlock,
  unlockAll,
  watchHolders,
  watchMine,
  watchRoster,
  watchTries,
} from '../../src/lib/classes.js'
import { isClassId, isJoinCode } from '../../src/lib/codes.js'
import { changePin, enter, readJoin } from '../../src/lib/entry.js'
import { createRoom, openLesson } from '../../src/lib/rooms.js'
import { ID, STROKE, admin, adminPatch, client, closeAll, requireEmulator, uidOf, until } from './kit.js'

await requireEmulator()
after(closeAll)

const eq = assert.deepStrictEqual
const CLASS_TREES = ['classes', 'rosters', 'pins', 'tries', 'guess', 'spent', 'members', 'holder', 'now']
const ROOM_TREES = ['rooms', 'ink', 'meta', 'live', 'wet', 'presence', 'guests', 'guestkey']

async function teacher(name) {
  const uid = uidOf(name)
  await admin('PUT', `teachers/${uid}`, true)
  return { uid, db: client(uid) }
}
const person = (name) => {
  const uid = uidOf(name)
  return { uid, db: client(uid) }
}
// 값이 올 때마다 모은다
function collect(watch, ...args) {
  const seen = []
  watch(...args, (value) => seen.push(value))
  return seen
}
function listen(db, path) {
  const seen = { values: [], cancelled: false }
  onValue(ref(db, path), (snapshot) => seen.values.push(snapshot.val()), () => (seen.cancelled = true))
  return seen
}

test('반 만들기와 입장 코드: 한 번의 쓰기로 반 + 내 목록 + 입장 코드에 들어간다. 등록 안 된 사람은 못 만든다', async () => {
  const t = await teacher('t')
  const x = person('x')
  eq([await isTeacherRegistered(t.db, t.uid), await isTeacherRegistered(x.db, x.uid)], [true, false])
  await assert.rejects(createClass(x.db, x.uid, { name: '가짜 반', p: '', o: 1 }), { code: 'not-teacher' })
  await assert.rejects(ensureJoin(x.db, x.uid), { code: 'not-teacher' })
  await assert.rejects(createClass(t.db, t.uid, { name: '', p: '108', o: 8 }), { code: 'bad-input' })
  await assert.rejects(createClass(t.db, t.uid, { name: '1학년 8반', p: '10a', o: 8 }), { code: 'bad-input' })
  eq(await admin('GET', `mine/${t.uid}`), null, '거절된 입력은 서버에 닿지 않는다')

  const mine = collect(watchMine, t.db, t.uid)
  await until(() => mine.length === 1, '내 것 목록')
  eq(mine[0], { join: null, classes: [], old: {}, rooms: [] })
  const c9 = await createClass(t.db, t.uid, { name: '1학년 9반', p: '109', o: 9 })
  const c8 = await createClass(t.db, t.uid, { name: ' 1학년 8반 ', p: '108', o: 8 })
  const code = await ensureJoin(t.db, t.uid)
  assert.ok(isClassId(c8) && isClassId(c9) && isJoinCode(code))
  eq(await ensureJoin(t.db, t.uid), code, '입장 코드는 한 번만 만든다')
  eq(await readClass(x.db, c8), { id: c8, owner: t.uid, name: '1학년 8반', p: '108', o: 8, subject: null, tt: null, arc: null })
  eq([await readClass(x.db, 'cnothere'), await readClass(x.db, 'bad id')], [null, null])
  eq(await readJoin(x.db, code), {
    owner: t.uid,
    classes: [
      { id: c8, name: '1학년 8반', p: '108', o: 8 },
      { id: c9, name: '1학년 9반', p: '109', o: 9 },
    ],
  })
  const room = await createRoom(t.db, t.uid, c8)
  await until(() => mine.at(-1).rooms.length === 1, '내 수업 목록')
  eq([mine.at(-1).join, mine.at(-1).classes, mine.at(-1).rooms[0].room, mine.at(-1).rooms[0].class], [code, [c8, c9].sort(), room, c8])
  assert.ok(Math.abs(mine.at(-1).rooms[0].created - Date.now()) < 5000)
  const later = await createRoom(t.db, t.uid, c9)
  await until(() => mine.at(-1).rooms.length === 2, '수업 두 개')
  eq(mine.at(-1).rooms.map((item) => item.room), [later, room], '새로 만든 수업이 앞에 온다')
})

test('명단: 더하기·빼기·이름 바뀜을 한 번에. 이름이 바뀐 번호와 핀을 되돌린 학생은 그 순간 나가진다', async () => {
  const t = await teacher('t')
  const cls = await createClass(t.db, t.uid, { name: '1학년 8반', p: '108', o: 8 })
  const roster = collect(watchRoster, t.db, cls)
  const holders = collect(watchHolders, t.db, cls)
  const tries = collect(watchTries, t.db, cls)
  await applyRoster(t.db, cls, { add: [1, 2, 3].map((n) => ({ sid: `u1080${n}`, name: `학생0${n}` })) })
  await until(() => Object.keys(roster.at(-1) ?? {}).length === 3, '명단')
  eq(roster.at(-1), { u10801: '학생01', u10802: '학생02', u10803: '학생03' })
  eq(await admin('GET', `pins/${cls}`), { u10801: '0000', u10802: '0000', u10803: '0000' })
  await assert.rejects(applyRoster(t.db, cls, { add: [{ sid: 'u10804', name: '' }] }), { code: 'bad-input' })
  await assert.rejects(addStudent(t.db, cls, '10804', '학생04'), { code: 'bad-input' })
  await applyRoster(t.db, cls, {}) // 달라진 것이 없으면 아무 일도 하지 않는다

  // 학생 셋이 들어와 핀을 정한다
  const { room } = await openLesson(t.db, t.uid, cls)
  const [a, b, c] = [person('a'), person('b'), person('c')]
  const come = async (who, sid, pin) => {
    eq(await enter(who.db, cls, who.uid, sid, '0000'), { ok: true, d: true })
    eq(await changePin(who.db, cls, who.uid, sid, pin), { ok: true })
    const live = listen(who.db, `live/${room}`)
    await until(() => live.values.length === 1, `${sid}의 듣개`)
    return live
  }
  const [liveA, liveB, liveC] = [await come(a, 'u10801', '1111'), await come(b, 'u10802', '2222'), await come(c, 'u10803', '3333')]
  await until(() => Object.keys(holders.at(-1) ?? {}).length === 3, '자리 셋')
  eq(holders.at(-1), { u10801: a.uid, u10802: b.uid, u10803: c.uid })

  // 1번은 이름이 바뀌고(새 학생으로 본다), 2번은 빠지고, 4번이 더해진다. 3번은 그대로(핀이 유지된다)
  await applyRoster(t.db, cls, { rename: [{ sid: 'u10801', name: '가나다' }], remove: ['u10802'], add: [{ sid: 'u10804', name: '학생04' }] })
  await until(() => liveA.cancelled && liveB.cancelled, '이름이 바뀐 학생과 빠진 학생이 나가짐')
  eq(liveC.cancelled, false, '그대로인 학생은 남는다')
  eq(await admin('GET', `rosters/${cls}`), { u10801: '가나다', u10803: '학생03', u10804: '학생04' })
  eq(await admin('GET', `pins/${cls}`), { u10801: '0000', u10803: '3333', u10804: '0000' })
  eq(await admin('GET', `holder/${cls}`), { u10803: c.uid })
  eq(await enter(a.db, cls, a.uid, 'u10801', '1111'), { ok: false, why: 'wrong', left: 9 }, '옛 핀은 통하지 않는다')
  eq(await enter(b.db, cls, b.uid, 'u10802', '2222'), { ok: false, why: 'unknown' }, '빠진 학생')
  await until(() => tries.at(-1)?.u10801 === 1, '교사가 보는 틀린 횟수')

  // 핀 되돌리기: 핀 0000 + 틀린 횟수 지움 + 들어와 있던 기기는 나가짐
  await resetPin(t.db, cls, 'u10803')
  await until(() => liveC.cancelled, '핀을 되돌린 학생이 나가짐')
  eq([await admin('GET', `pins/${cls}/u10803`), await admin('GET', `holder/${cls}`)], ['0000', null])
  await resetPin(t.db, cls, 'u10801')
  eq(await admin('GET', `tries/${cls}`), null)
  await assert.rejects(resetPin(t.db, cls, 'u10899'), { code: 'denied' }, '명단에 없는 학생의 핀은 만들지 않는다')

  // 잠금 풀기 / 모든 잠금 풀기 / 한 명 더하기·빼기
  await adminPatch({ [`tries/${cls}`]: { u10801: 10, u10803: 10 }, [`spent/${cls}/${a.uid}`]: { n: 20, s: 'u10801' } })
  eq(await enter(c.db, cls, c.uid, 'u10803', '0000'), { ok: false, why: 'locked' })
  await unlock(t.db, cls, 'u10803')
  eq(await admin('GET', `tries/${cls}`), { u10801: 10 })
  await unlockAll(t.db, cls)
  eq([await admin('GET', `tries/${cls}`), await admin('GET', `spent/${cls}`)], [null, null])
  await addStudent(t.db, cls, 'u10805', '학생05')
  await removeStudent(t.db, cls, 'u10804')
  eq(Object.keys(await admin('GET', `rosters/${cls}`)), ['u10801', 'u10803', 'u10805'])
  eq(Object.keys(await admin('GET', `pins/${cls}`)), ['u10801', 'u10803', 'u10805'])
})

test('다른 교사는 남의 반을 건드리지 못한다', async () => {
  const t = await teacher('t')
  const other = await teacher('t2')
  const cls = await createClass(t.db, t.uid, { name: '1학년 8반', p: '108', o: 8 })
  await addStudent(t.db, cls, 'u10801', '학생01')
  const room = await createRoom(t.db, t.uid, cls)
  const denied = { code: 'denied' }
  await assert.rejects(addStudent(other.db, cls, 'u10802', '학생02'), denied)
  await assert.rejects(removeStudent(other.db, cls, 'u10801'), denied)
  await assert.rejects(applyRoster(other.db, cls, { rename: [{ sid: 'u10801', name: '바꿈' }] }), denied)
  await assert.rejects(resetPin(other.db, cls, 'u10801'), denied)
  await assert.rejects(unlock(other.db, cls, 'u10801'), denied)
  await assert.rejects(unlockAll(other.db, cls), denied)
  await assert.rejects(deleteClass(other.db, other.uid, cls), denied)
  await assert.rejects(createRoom(other.db, other.uid, cls), denied)
  await assert.rejects(openLesson(other.db, other.uid, cls, room), denied)
  const errors = []
  watchRoster(other.db, cls, () => errors.push('value'), (error) => errors.push(error.code))
  await until(() => errors.length === 1, '명단 듣기 거절')
  eq(errors, ['PERMISSION_DENIED'])
  eq([await admin('GET', `rosters/${cls}`), await admin('GET', `classes/${cls}/owner`), await admin('GET', `rooms/${room}/owner`)], [{ u10801: '학생01' }, t.uid, t.uid])
})

test('반 지우기: 그 반의 수업들과 반의 모든 것이 지워지고, 다른 반은 그대로다', async () => {
  const t = await teacher('t')
  const cls = await createClass(t.db, t.uid, { name: '1학년 8반', p: '108', o: 8 })
  const keep = await createClass(t.db, t.uid, { name: '1학년 9반', p: '109', o: 9 })
  const code = await ensureJoin(t.db, t.uid)
  await applyRoster(t.db, cls, { add: [{ sid: 'u10801', name: '학생01' }, { sid: 'u10802', name: '학생02' }] })
  await addStudent(t.db, keep, 'u10901', '학생01')
  const past = await createRoom(t.db, t.uid, cls) // 지난 수업
  const kept = await createRoom(t.db, t.uid, keep)
  const { room } = await openLesson(t.db, t.uid, cls) // 열려 있는 수업
  const a = person('a')
  eq(await enter(a.db, cls, a.uid, 'u10801', '0000'), { ok: true, d: true })
  eq(await changePin(a.db, cls, a.uid, 'u10801', '1111'), { ok: true })
  eq(await enter(a.db, cls, a.uid, 'u10802', '9999'), { ok: false, why: 'wrong', left: 9 })
  // 방마다 남을 만한 것을 채운다
  await adminPatch({
    [`ink/${room}/s/m1/p001/u10801/${ID(1)}`]: STROKE(),
    [`ink/${past}/t/m1/p001/${ID(2)}`]: STROKE(),
    [`wet/${room}/t/c000`]: 'AA',
    [`presence/${room}/u10801/${a.uid}`]: { at: 1, away: false },
    [`guestkey/${room}`]: 'guestkey2345',
    [`guests/${room}/${a.uid}`]: { name: '손님', k: 'guestkey2345' },
  })

  await deleteClass(t.db, t.uid, cls)
  for (const tree of CLASS_TREES) eq(await admin('GET', `${tree}/${cls}`), null, tree)
  for (const tree of ROOM_TREES) eq([await admin('GET', `${tree}/${room}`), await admin('GET', `${tree}/${past}`)], [null, null], tree)
  eq(await admin('GET', `mine/${t.uid}`), { join: code, classes: { [keep]: true }, rooms: { [kept]: (await admin('GET', `mine/${t.uid}/rooms/${kept}`)) } })
  eq(await admin('GET', `join/${code}`), { owner: t.uid, classes: { [keep]: true } })
  eq([await admin('GET', `rosters/${keep}`), await admin('GET', `rooms/${kept}/class`)], [{ u10901: '학생01' }, keep])
  await deleteClass(t.db, t.uid, cls) // 이미 지워진 반은 조용히 넘어간다
  await assert.rejects(deleteClass(t.db, t.uid, 'not a class'), { code: 'bad-code' })
})
