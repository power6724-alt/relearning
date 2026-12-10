// 수업(방) 시험 (docs/board-design.md 17.5, 17.6): 만들기·열기·끝내기·지우기, 진행하는 교사 화면, 게스트, 접속 현황.
// 진짜 규칙이 걸린 에뮬레이터에서 src/lib/rooms.js와 presence.js를 확인한다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, goOffline, goOnline, onValue, ref, set } from 'firebase/database'
import { guestWho } from '../../src/lib/codes.js'
import { startPresence, watchPresence } from '../../src/lib/presence.js'
import {
  claimHost,
  closeGuestDoor,
  createRoom,
  deleteRoom,
  endLesson,
  enterAsGuest,
  enterAsTeacher,
  holdHost,
  isRoomCode,
  kickGuest,
  leaveAsGuest,
  lookupRoom,
  newRoomCode,
  openGuestDoor,
  openLesson,
  refreshUntil,
  rotateGuestKey,
  watchGuestKey,
  watchGuests,
  watchHost,
} from '../../src/lib/rooms.js'
import { ID, STROKE, WHITEBOARD, admin, adminPatch, client, closeAll, requireEmulator, seedClass, seedGuest, seedLesson, seedStudent, uidOf, until } from './kit.js'

await requireEmulator()
after(closeAll)

const eq = assert.deepStrictEqual
const ROOM_TREES = ['rooms', 'ink', 'meta', 'live', 'wet', 'presence', 'guests', 'guestkey']
const LESSON_TREES = ['now', 'members', 'holder', 'guess', 'spent']

async function teacher(name) {
  const uid = uidOf(name)
  await admin('PUT', `teachers/${uid}`, true)
  return { uid, db: client(uid) }
}
const person = (name) => {
  const uid = uidOf(name)
  return { uid, db: client(uid) }
}
function listen(db, path) {
  const seen = { values: [], cancelled: false }
  onValue(ref(db, path), (snapshot) => seen.values.push(snapshot.val()), () => (seen.cancelled = true))
  return seen
}
// 서버의 값이 기대한 것이 될 때까지 기다린다 (끊김처럼 서버에서 일어나는 일)
async function onServer(path, expected, what) {
  let value
  for (let i = 0; i < 200; i++) {
    value = await admin('GET', path)
    try {
      eq(value, expected)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  eq(value, expected, what)
}

test('방 코드: r + 7글자, 헷갈리는 글자 없음', () => {
  const codes = new Set(Array.from({ length: 300 }, () => newRoomCode()))
  eq(codes.size, 300)
  for (const code of codes) assert.match(code, /^r[abcdefghjkmnpqrstuvwxyz23456789]{7}$/)
  eq([isRoomCode('rabcdefg'), isRoomCode('rabcdefi'), isRoomCode('rabc'), isRoomCode('RABCDEFG'), isRoomCode(null)], [true, false, false, false, false])
})

test('수업 열기: 새 방을 만들어 열고 앞 수업의 표·자리·틀린 횟수를 지운다. 두 번 열면 하나만 된다', async () => {
  const t = await teacher('t')
  const other = await teacher('t2')
  const x = person('x')
  const cls = await seedClass(t.uid)
  await assert.rejects(createRoom(x.db, x.uid, cls), { code: 'not-teacher' })
  await assert.rejects(createRoom(other.db, other.uid, cls), { code: 'denied' })
  await assert.rejects(createRoom(t.db, t.uid, 'not a class'), { code: 'bad-code' })

  const made = await createRoom(t.db, t.uid, cls)
  assert.ok(isRoomCode(made))
  eq(await lookupRoom(x.db, made), { exists: true, owner: t.uid, class: cls })
  eq(await lookupRoom(x.db, newRoomCode()), { exists: false, owner: null, class: null })
  eq(await lookupRoom(x.db, 'bad code!'), { exists: false, owner: null, class: null })
  eq((await admin('GET', `mine/${t.uid}/rooms/${made}`)).class, cls)

  // 앞 수업이 남긴 것
  await seedStudent(cls, x.uid, 'u10801')
  await adminPatch({ [`tries/${cls}/u10802`]: 10, [`spent/${cls}/${x.uid}`]: { n: 20, s: 'u10802' }, [`guess/${cls}/u10802/${x.uid}`]: { p: '9999', at: 1 } })
  const before = Date.now()
  const first = await openLesson(t.db, t.uid, cls)
  eq(first.opened, true)
  assert.notEqual(first.room, made)
  eq((await admin('GET', `now/${cls}`)).room, first.room)
  const live = await admin('GET', `live/${first.room}`)
  eq([live.follow, live.allowInk], [true, true])
  assert.ok(Math.abs(live.until - (before + 12 * 3600e3)) < 60e3, 'until은 12시간 뒤')
  eq(await admin('GET', `meta/${first.room}/mats`), { m1: WHITEBOARD })
  for (const tree of ['members', 'holder', 'tries', 'guess', 'spent']) eq(await admin('GET', `${tree}/${cls}`), null, tree)

  // 이미 열려 있으면 그 방을 알려 주고, 방금 만든 빈 방은 지운다
  const listed = () => admin('GET', `mine/${t.uid}/rooms`).then((rooms) => Object.keys(rooms).sort())
  const rooms = await listed()
  eq(await openLesson(t.db, t.uid, cls), { room: first.room, opened: false })
  eq(await openLesson(t.db, t.uid, cls, made), { room: first.room, opened: false }, '지난 방으로 열려 해도 열려 있는 방을 알려 준다')
  eq(await listed(), rooms, '남는 빈 방이 없다')

  // 같은 계정의 두 기기가 동시에 연다
  await endLesson(t.db, cls, first.room)
  const twin = client(t.uid)
  const [one, two] = await Promise.all([openLesson(t.db, t.uid, cls), openLesson(twin, t.uid, cls)])
  eq(one.room, two.room)
  eq([one.opened, two.opened].sort(), [false, true])
  eq((await listed()).length, rooms.length + 1)

  // 다른 반의 방, 남의 반으로는 열지 못한다
  await endLesson(t.db, cls)
  eq(await admin('GET', `now/${cls}`), null, '방을 주지 않아도 열린 수업을 찾아 끝낸다')
  const elsewhere = await seedLesson(t.uid, await seedClass(t.uid), { open: false })
  await assert.rejects(openLesson(t.db, t.uid, cls, elsewhere), { code: 'denied' })
  await assert.rejects(openLesson(other.db, other.uid, cls, made), { code: 'denied' })
  await assert.rejects(openLesson(other.db, other.uid, cls), { code: 'denied' })
  await assert.rejects(openLesson(t.db, t.uid, cls, 'nope'), { code: 'bad-code' })
  eq(await admin('GET', `now/${cls}`), null)
})

test('수업 끝내기 → 이어서 열기 → 방 지우기', async () => {
  const t = await teacher('t')
  const x = person('x')
  const cls = await seedClass(t.uid)
  const { room } = await openLesson(t.db, t.uid, cls)
  const a = person('a')
  const g = person('g')
  await seedStudent(cls, a.uid, 'u10801')
  await seedGuest(room, g.uid)
  const layer = `ink/${room}/s/m1/p001/u10801/${ID(1)}`
  await set(ref(a.db, layer), STROKE())
  await adminPatch({ [`presence/${room}/u10801/${a.uid}`]: { at: 1, away: false }, [`spent/${cls}/${x.uid}`]: { n: 2, s: 'u10802' }, [`tries/${cls}/u10802`]: 3 })
  const [liveA, liveG] = [listen(a.db, `live/${room}`), listen(g.db, `live/${room}`)]
  await until(() => liveA.values.length === 1 && liveG.values.length === 1, '학생과 게스트의 듣개')

  await assert.rejects(endLesson(x.db, cls, room), { code: 'denied' })
  await endLesson(t.db, cls, room)
  await until(() => liveA.cancelled && liveG.cancelled, '수업이 끝나면 학생과 게스트가 그 순간 나가짐')
  for (const tree of LESSON_TREES) eq(await admin('GET', `${tree}/${cls}`), null, tree)
  for (const tree of ['guestkey', 'guests', 'presence']) eq(await admin('GET', `${tree}/${room}`), null, tree)
  eq([await admin('GET', layer), await admin('GET', `tries/${cls}/u10802`)], [STROKE(), 3], '필기와 잠금 표시는 남는다')
  await endLesson(t.db, cls, room) // 이미 끝난 수업은 조용히 넘어간다

  // 이어서 열기: 같은 방, 학생 쓰기 마감을 새로
  await admin('PUT', `live/${room}/until`, 1000)
  eq(await openLesson(t.db, t.uid, cls, room), { room, opened: true })
  eq([(await admin('GET', `now/${cls}`)).room, (await admin('GET', `live/${room}/until`)) > Date.now() + 11 * 3600e3, await admin('GET', `tries/${cls}`)], [room, true, null])
  eq(await admin('GET', layer), STROKE())

  // 기본값이 빠진 방: 교사가 들어갈 때 채운다. 이미 정한 값(함께보기 꺼짐)은 건드리지 않는다
  await admin('PUT', `live/${room}`, { follow: false, until: 5 })
  await admin('DELETE', `meta/${room}/mats`)
  await enterAsTeacher(t.db, room)
  const fixed = await admin('GET', `live/${room}`)
  eq([fixed.follow, fixed.allowInk, fixed.until > Date.now() + 11 * 3600e3], [false, true, true])
  eq(await admin('GET', `meta/${room}/mats/m1`), WHITEBOARD)
  await admin('PUT', `live/${room}/until`, 1000)
  await refreshUntil(t.db, room)
  assert.ok((await admin('GET', `live/${room}/until`)) > Date.now() + 11 * 3600e3)
  await refreshUntil(t.db, 'not-a-room') // 모양이 틀린 코드는 조용히 넘어간다
  await assert.rejects(enterAsTeacher(x.db, room), (error) => error.code === 'denied' && /다른 선생님/.test(error.message))

  // 방 지우기: 열려 있는 수업이면 끝내기와 같은 것도 함께. 다른 방은 그대로
  const past = await seedLesson(t.uid, cls, { open: false })
  await seedStudent(cls, a.uid, 'u10801')
  await seedGuest(room, g.uid)
  await adminPatch({ [`presence/${room}/u10801/${a.uid}`]: { at: 1, away: false }, [`wet/${room}/t/c000`]: 'AA', [`ink/${room}/t/m1/p001/${ID(2)}`]: STROKE() })
  await assert.rejects(deleteRoom(x.db, x.uid, room), (error) => error.code === 'denied' && /내가 만든/.test(error.message))
  await assert.rejects(deleteRoom(t.db, t.uid, 'nope'), { code: 'bad-code' })
  await deleteRoom(t.db, t.uid, past)
  eq([(await admin('GET', `now/${cls}`)).room, await admin('GET', `holder/${cls}/u10801`)], [room, a.uid], '닫힌 방을 지워도 열린 수업은 그대로다')
  await deleteRoom(t.db, t.uid, room)
  for (const tree of ROOM_TREES) eq([await admin('GET', `${tree}/${room}`), await admin('GET', `${tree}/${past}`)], [null, null], tree)
  for (const tree of LESSON_TREES) eq(await admin('GET', `${tree}/${cls}`), null, tree)
  eq(await admin('GET', `mine/${t.uid}/rooms`), null)
  await admin('PUT', `mine/${t.uid}/rooms/${room}`, { class: cls, created: 1 })
  await deleteRoom(t.db, t.uid, room) // 이미 지워진 방은 목록에서만 뺀다
  eq(await admin('GET', `mine/${t.uid}/rooms`), null)
})

test('진행하는 교사 화면: 한 수업에 화면 하나. 넘겨받으면 앞 화면이 물러나고, 끊기면 비고, 돌아오면 비어 있을 때만 다시 가져간다', async () => {
  const t = await teacher('t')
  const cls = await seedClass(t.uid)
  const room = await seedLesson(t.uid, cls)
  const tablet = t.db
  const phone = client(t.uid) // 같은 계정의 다른 기기
  const host = () => admin('GET', `live/${room}/host`)
  const seen = []
  watchHost(tablet, room, (value) => seen.push(value))
  await until(() => seen.length === 1, 'host 듣기')
  eq(seen, [null])
  await assert.rejects(claimHost(person('x').db, room, 'tab-x'), { code: 'denied' })

  await claimHost(tablet, room, 'tab-a')
  let lostA = 0
  holdHost(tablet, room, 'tab-a', () => lostA++)
  eq(await host(), 'tab-a')
  // 휴대폰이 [여기서 이어 하기]
  await claimHost(phone, room, 'tab-b')
  let lostB = 0
  holdHost(phone, room, 'tab-b', () => lostB++)
  await until(() => lostA === 1, '태블릿이 물러남')
  eq([await host(), seen.at(-1)], ['tab-b', 'tab-b'])

  // 휴대폰이 끊기면 서버가 host를 비운다. 태블릿은 물러난 뒤라 가져가지 않는다
  goOffline(phone)
  await onServer(`live/${room}/host`, null, '끊기면 host가 빈다')
  // 그 사이 아무도 가져가지 않았으면, 돌아온 휴대폰이 다시 쓴다
  goOnline(phone)
  await onServer(`live/${room}/host`, 'tab-b', '돌아오면 다시 쓴다')
  // 끊긴 사이 태블릿이 가져갔으면, 돌아온 휴대폰은 물러난다
  goOffline(phone)
  await onServer(`live/${room}/host`, null, '다시 끊김')
  await claimHost(tablet, room, 'tab-a')
  const stopA = holdHost(tablet, room, 'tab-a', () => lostA++)
  goOnline(phone)
  await until(() => lostB === 1, '휴대폰이 물러남')
  eq([await host(), lostA], ['tab-a', 1])
  // 물러난 휴대폰이 끊겨도 태블릿의 번호는 지워지지 않는다
  goOffline(phone)
  await new Promise((resolve) => setTimeout(resolve, 300))
  eq(await host(), 'tab-a')
  goOnline(phone)
  // 그만두면(방에서 나가기) host를 비운다
  await stopA()
  eq(await host(), null)
  await stopA()
})

test('게스트: 교사가 켜야 들어오고, 자기 층에 쓴다. 주소를 새로 만들거나 내보내면 그 순간 나가진다', async () => {
  const t = await teacher('t')
  const cls = await seedClass(t.uid)
  const room = await seedLesson(t.uid, cls)
  const g = person('g')
  const who = guestWho(g.uid)
  const keys = []
  const names = []
  watchGuestKey(t.db, room, (key) => keys.push(key))
  watchGuests(t.db, room, (guests) => names.push(guests))
  await until(() => keys.length === 1 && names.length === 1, '교사의 듣개')
  eq([keys[0], names[0]], [null, {}])
  eq(await enterAsGuest(g.db, room, g.uid, '손님', 'anykey123456'), { ok: false, why: 'closed' })
  await assert.rejects(openGuestDoor(g.db, room), { code: 'denied' })

  const key = await openGuestDoor(t.db, room)
  eq([key.length, await openGuestDoor(t.db, room), keys.at(-1)], [12, key, key])
  eq(await enterAsGuest(g.db, room, g.uid, '   ', key), { ok: false, why: 'name' })
  eq(await enterAsGuest(g.db, room, g.uid, '가'.repeat(21), key), { ok: false, why: 'name' })
  eq(await enterAsGuest(g.db, room, g.uid, '손님', 'wrongkey2345'), { ok: false, why: 'closed' })
  eq(await enterAsGuest(g.db, room, g.uid, ' 손님 ', key), { ok: true })
  await until(() => names.at(-1)[g.uid] === '손님', '교사가 보는 게스트')
  const stroke = `ink/${room}/s/m1/p001/${who}/${ID(1)}`
  await set(ref(g.db, stroke), STROKE())
  eq(await admin('GET', stroke), STROKE(), '게스트가 자기 층에 쓴다')
  const presence = startPresence(g.db, { room, who, uid: g.uid })
  await onServer(`presence/${room}/${who}/${g.uid}/away`, false, '게스트의 접속 현황')

  // 새 주소: 들어와 있던 게스트와 그 접속 기록이 지워지고, 옛 열쇠로는 못 들어온다
  let live = listen(g.db, `live/${room}`)
  await until(() => live.values.length === 1, '게스트의 듣개')
  const next = await rotateGuestKey(t.db, room)
  assert.notEqual(next, key)
  await until(() => live.cancelled, '주소를 새로 만들면 게스트가 나가짐')
  eq([await admin('GET', `guests/${room}`), await admin('GET', `presence/${room}`), await admin('GET', `guestkey/${room}`)], [null, null, next])
  await presence.stop()
  eq(await enterAsGuest(g.db, room, g.uid, '손님', key), { ok: false, why: 'closed' })
  eq(await enterAsGuest(g.db, room, g.uid, '손님', next), { ok: true })

  // 한 명 내보내기
  live = listen(g.db, `live/${room}`)
  await until(() => live.values.length === 1, '다시 들어온 게스트의 듣개')
  await assert.rejects(kickGuest(g.db, room, uidOf('someone')), { code: 'denied' })
  await kickGuest(t.db, room, g.uid)
  await until(() => live.cancelled, '내보내면 게스트가 나가짐')
  eq(await admin('GET', `guests/${room}`), null)

  // 스스로 나가기, 끄기
  eq(await enterAsGuest(g.db, room, g.uid, '손님', next), { ok: true })
  await leaveAsGuest(g.db, room, g.uid)
  eq(await admin('GET', `guests/${room}`), null)
  await leaveAsGuest(g.db, room, g.uid) // 이미 나간 뒤에도 조용히 끝난다
  eq(await enterAsGuest(g.db, room, g.uid, '손님', next), { ok: true })
  await closeGuestDoor(t.db, room)
  eq([await admin('GET', `guestkey/${room}`), await admin('GET', `guests/${room}`)], [null, null])
  await until(() => keys.at(-1) === null, '교사가 보는 열쇠')
  eq(await enterAsGuest(g.db, room, g.uid, '손님', next), { ok: false, why: 'closed' })
  goOffline(g.db)
  eq(await enterAsGuest(g.db, room, g.uid, '손님', next), { ok: false, why: 'offline' })
})

test('접속 현황: 들어오면 쓰고, 끊기면 서버가 지우고, 돌아오면 다시 쓴다. 표가 없어진 뒤에도 지워진다', async () => {
  const t = await teacher('t')
  const cls = await seedClass(t.uid)
  const room = await seedLesson(t.uid, cls)
  const a = person('a')
  await seedStudent(cls, a.uid, 'u10801')
  const seen = []
  watchPresence(t.db, room, (value) => seen.push(value))
  await until(() => seen.length === 1, '교사의 듣개')
  eq(seen[0], {})
  const mine = () => seen.at(-1).u10801?.[a.uid]

  let presence = startPresence(a.db, { room, who: 'u10801', uid: a.uid })
  await until(() => mine()?.away === false, '들어옴')
  assert.ok(Math.abs(mine().at - Date.now()) < 5000)
  presence.setAway(true)
  await until(() => mine()?.away === true, '화면을 벗어남')
  goOffline(a.db)
  await until(() => mine() === undefined, '끊기면 서버가 지운다')
  presence.setAway(false) // 끊긴 동안 바뀐 것은 돌아올 때 쓴다
  goOnline(a.db)
  await until(() => mine()?.away === false, '돌아오면 다시 쓴다')
  await presence.stop()
  await until(() => mine() === undefined, '나가면 지운다')
  await presence.stop()
  eq(await get(ref(a.db, `presence/${room}`)).then(() => 'read', () => 'denied'), 'denied', '학생은 접속 현황을 읽지 못한다')

  // 표가 지워진 뒤(수업이 끝남, 로그아웃)에도 내 기록은 지울 수 있다: 스스로 지우기, 끊길 때 서버가 지우기
  presence = startPresence(a.db, { room, who: 'u10801', uid: a.uid })
  await until(() => mine() !== undefined, '다시 들어옴')
  await adminPatch({ [`members/${cls}/${a.uid}`]: null, [`holder/${cls}/u10801`]: null })
  await presence.stop()
  await onServer(`presence/${room}`, null, '표 없이 스스로 지우기')
  await seedStudent(cls, a.uid, 'u10801')
  presence = startPresence(a.db, { room, who: 'u10801', uid: a.uid })
  await until(() => mine() !== undefined, '또 들어옴')
  await adminPatch({ [`members/${cls}/${a.uid}`]: null, [`holder/${cls}/u10801`]: null })
  goOffline(a.db)
  await onServer(`presence/${room}`, null, '표가 없어진 뒤 끊겨도 서버가 지운다')
  goOnline(a.db)
  await presence.stop()

  // 표가 없는 사람은 쓰지 못한다(조용히 넘어간다)
  const x = person('x')
  const nobody = startPresence(x.db, { room, who: 'u10802', uid: x.uid })
  await new Promise((resolve) => setTimeout(resolve, 300))
  eq(await admin('GET', `presence/${room}`), null)
  await nobody.stop()
})

// ── 독립 검토(2026-12)에서 찾은 것들 ─────────────────────────────

test('열린 수업이 지워진 방을 가리켜도 끝낼 수 있고, 열려 있는 방은 "열린 수업" 표시와 함께여야만 지워진다', async () => {
  const t = await teacher('T')
  const cls = await seedClass(t.uid)
  const room = await seedLesson(t.uid, cls)
  // 규칙: 방만 지우는 쓰기는 거절된다(열린 수업이 없는 방을 가리키게 된다)
  const only = { [`mine/${t.uid}/rooms/${room}`]: null }
  for (const tree of ROOM_TREES) only[`${tree}/${room}`] = null
  const { update } = await import('firebase/database')
  await assert.rejects(update(ref(t.db), only), /permission.denied/i, '열린 수업의 방만 지우기')
  eq((await lookupRoom(t.db, room)).exists, true)
  // 화면이 쓰는 지우기는 표시를 함께 지운다
  await deleteRoom(t.db, t.uid, room)
  eq([(await lookupRoom(t.db, room)).exists, await admin('GET', `now/${cls}`)], [false, null])
  // 그래도 그런 상태가 생겼다면(옛 자료, 콘솔에서 지움): 끝내기가 반의 것만 지우고 끝난다
  const ghost = newRoomCode()
  await adminPatch({ [`now/${cls}`]: { room: ghost, at: 1 }, [`members/${cls}/someone`]: { sid: 'u10801', at: 1, d: false }, [`holder/${cls}/u10801`]: 'someone' })
  await endLesson(t.db, cls, ghost)
  for (const tree of LESSON_TREES) eq(await admin('GET', `${tree}/${cls}`), null, tree)
  await adminPatch({ [`now/${cls}`]: { room: ghost, at: 1 } })
  await endLesson(t.db, cls) // 방을 주지 않아도 같다
  eq(await admin('GET', `now/${cls}`), null)
  const again = await openLesson(t.db, t.uid, cls)
  eq(again.opened, true, '그 뒤에 새 수업을 열 수 있다')
})

test('이어서 열 때 빠진 기본값(함께보기·필기 허용·화이트보드)을 채운다', async () => {
  const t = await teacher('T')
  const cls = await seedClass(t.uid)
  const room = await createRoom(t.db, t.uid, cls) // 방만 만들어지고 화면이 닫혔다
  eq([await admin('GET', `live/${room}`), await admin('GET', `meta/${room}`)], [null, null])
  eq(await openLesson(t.db, t.uid, cls, room), { room, opened: true })
  const live = await admin('GET', `live/${room}`)
  eq([live.follow, live.allowInk, typeof live.until, await admin('GET', `meta/${room}/mats/m1`)], [true, true, 'number', WHITEBOARD])
  // 이미 있는 값은 건드리지 않는다
  await endLesson(t.db, cls, room)
  await adminPatch({ [`live/${room}/follow`]: false })
  await openLesson(t.db, t.uid, cls, room)
  eq(await admin('GET', `live/${room}/follow`), false)
})

test('넘겨받기는 연결되어 있을 때만 된다 (끊긴 채 누른 것이 한참 뒤에 닿아 수업하던 기기를 밀어내지 않는다)', async () => {
  const t = await teacher('T')
  const cls = await seedClass(t.uid)
  const room = await seedLesson(t.uid, cls)
  const phone = client(t.uid)
  await claimHost(t.db, room, 'tab-tablet')
  await get(ref(phone, `live/${room}/host`))
  goOffline(phone)
  await assert.rejects(claimHost(phone, room, 'tab-phone'), (error) => error.code === 'offline')
  goOnline(phone)
  await new Promise((resolve) => setTimeout(resolve, 400))
  eq(await admin('GET', `live/${room}/host`), 'tab-tablet', '다시 연결되어도 넘어가지 않는다')
})

test('접속 현황: 같은 브라우저의 두 탭이 한 칸을 써도, 보고 있는 탭의 상태가 남는다', async () => {
  const t = await teacher('T')
  const cls = await seedClass(t.uid)
  const room = await seedLesson(t.uid, cls)
  const uid = uidOf('A')
  await seedStudent(cls, uid, 'u10801')
  const front = client(uid)
  const back = client(uid) // 같은 번호의 다른 접속 = 같은 브라우저의 다른 탭
  const where = `presence/${room}/u10801/${uid}`
  const a = startPresence(front, { room, who: 'u10801', uid })
  const b = startPresence(back, { room, who: 'u10801', uid })
  await onServer(`${where}/away`, false, '둘 다 들어옴')
  // 뒤의 탭이 가려져 "벗어남"을 쓴다 → 보고 있는 탭이 다시 쓴다
  b.setAway(true)
  await new Promise((resolve) => setTimeout(resolve, 300))
  await onServer(`${where}/away`, false, '보고 있는 탭이 이긴다')
  // 뒤의 탭이 닫힌다(끊긴다) → 서버가 칸을 지운다 → 보고 있는 탭이 다시 쓴다
  goOffline(back)
  await new Promise((resolve) => setTimeout(resolve, 300))
  await onServer(`${where}/away`, false, '지워진 칸을 다시 쓴다')
  // 보고 있는 탭도 벗어나면 벗어남으로 남는다(뒤의 탭은 이미 벗어남)
  a.setAway(true)
  await onServer(`${where}/away`, true, '둘 다 벗어남')
  // 그만둔 탭(기다리는 화면으로 돌아간 탭)이 나중에 끊기며 기록을 지워도, 보고 있는 탭이 되살린다
  goOnline(back)
  await new Promise((resolve) => setTimeout(resolve, 300))
  await b.stop()
  a.setAway(false)
  await onServer(`${where}/away`, false, '앞 탭이 다시 씀')
  goOffline(back)
  await new Promise((resolve) => setTimeout(resolve, 300))
  await onServer(`${where}/away`, false, '그만둔 탭이 끊겨도 기록이 되살아난다')
  // 같은 접속에서 그만두고 곧바로 다시 시작해도(화면이 다시 그려질 때) "끊기면 지우기"가 살아 있다
  await a.stop()
  const a2 = startPresence(front, { room, who: 'u10801', uid })
  await onServer(`${where}/away`, false, '다시 시작')
  await new Promise((resolve) => setTimeout(resolve, 300))
  goOffline(front)
  await onServer(where, null, '창이 닫히면(끊기면) 서버가 지운다')
  goOnline(front)
  await onServer(`${where}/away`, false, '돌아오면 다시 쓴다')
  // 자리를 잃으면(다른 기기가 들어옴) 쓰기가 거절되고, 끝없이 다시 쓰지 않는다
  await adminPatch({ [`holder/${cls}/u10801`]: 'another-device', [where]: null })
  await new Promise((resolve) => setTimeout(resolve, 2000))
  eq(await admin('GET', where), null, '거절된 뒤에는 다시 쓰지 않는다')
  await a2.stop()
})

test('접속 현황의 심장 박동: 보고 있는 동안 4초마다 시각을 새로 쓰고, 벗어나 있으면 쓰지 않는다', async () => {
  const t = await teacher('T')
  const cls = await seedClass(t.uid)
  const room = await seedLesson(t.uid, cls)
  const uid = uidOf('A')
  await seedStudent(cls, uid, 'u10801')
  const db = client(uid)
  const where = `presence/${room}/u10801/${uid}`
  const me = startPresence(db, { room, who: 'u10801', uid })
  await onServer(`${where}/away`, false, '들어옴')
  const first = (await admin('GET', where)).at
  await new Promise((resolve) => setTimeout(resolve, 4600))
  const second = (await admin('GET', where)).at
  assert.ok(second > first, `박동으로 시각이 새로 써진다 (${second - first}ms)`)
  me.setAway(true)
  await onServer(`${where}/away`, true, '벗어남')
  const third = (await admin('GET', where)).at
  await new Promise((resolve) => setTimeout(resolve, 4600))
  eq((await admin('GET', where)).at, third, '벗어나 있는 동안은 박동이 없다')
  me.beat() // 돌아온 탭이 바로 한 번
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.ok((await admin('GET', where)).at > third, 'beat()는 바로 쓴다')
  await me.stop()
})
