// 학생 입장 시험 (docs/board-design.md 17.2). 진짜 규칙이 걸린 에뮬레이터에서 src/lib/entry.js가 하는 쓰기를 그대로 확인한다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { goOffline, goOnline, onValue, ref } from 'firebase/database'
import { unlock } from '../../src/lib/classes.js'
import { dayStart } from '../../src/lib/codes.js'
import { ENTRY_MESSAGES, changePin, enter, entryMessage, leave, readJoin, readName, readTicket, watchDoor } from '../../src/lib/entry.js'
import { admin, adminPatch, client, closeAll, joinCode, requireEmulator, seedClass, seedLesson, uidOf, until } from './kit.js'

await requireEmulator()
after(closeAll)

const eq = assert.deepStrictEqual

// 교사 한 명, 반 하나(u10801 핀 1111, u10802 핀 2222, u10803 핀 0000), 열린 수업 하나
async function world() {
  const T = uidOf('t')
  await admin('PUT', `teachers/${T}`, true)
  const cls = await seedClass(T, { pins: { u10801: '1111', u10802: '2222' } })
  const room = await seedLesson(T, cls)
  const person = (name) => {
    const uid = uidOf(name)
    return { uid, db: client(uid) }
  }
  return { T, teacher: client(T), cls, room, person }
}

function listen(db, path) {
  const seen = { values: [], cancelled: false }
  onValue(ref(db, path), (snapshot) => seen.values.push(snapshot.val()), () => (seen.cancelled = true))
  return seen
}

test('들어가기: 틀린 핀은 남은 횟수와 함께, 맞는 핀은 표와 자리를 얻는다. 없는 번호. 수업이 없어도 들어온다(20.2)', async () => {
  const w = await world()
  const a = w.person('a')
  eq(await readTicket(a.db, w.cls, a.uid), null)
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '9999'), { ok: false, why: 'wrong', left: 9 })
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '0000'), { ok: false, why: 'wrong', left: 8 })
  eq(await enter(a.db, w.cls, a.uid, 'u10899', '0000'), { ok: false, why: 'unknown' })
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '12'), { ok: false, why: 'shape' })
  eq(await enter(a.db, w.cls, a.uid, 'not-a-sid', '1111'), { ok: false, why: 'unknown' })
  eq(await readTicket(a.db, w.cls, a.uid), null, '틀린 동안에는 표가 없다')
  eq(await readName(a.db, w.cls, 'u10801'), null, '표가 없으면 이름을 읽지 못한다')

  eq(await enter(a.db, w.cls, a.uid, 'u10801', '1111'), { ok: true, d: false })
  const ticket = await readTicket(a.db, w.cls, a.uid)
  eq([ticket.sid, ticket.d, ticket.alive, ticket.holding], ['u10801', false, true, true])
  assert.ok(Math.abs(ticket.at - Date.now()) < 5000)
  // 핀을 정한 그 반의 학생은 친구 이름도 읽는다(20.3 "누구의 필기")
  eq([await readName(a.db, w.cls, 'u10801'), await readName(a.db, w.cls, 'u10802')], ['학생01', '학생02'])
  // 들어가면 틀린 횟수와 답, 이 기기가 쓴 시도 수(20.2: 맞게 들어오면 되돌린다)가 지워진다
  eq([await admin('GET', `tries/${w.cls}/u10801`), await admin('GET', `guess/${w.cls}`), await admin('GET', `spent/${w.cls}/${a.uid}`)], [null, null, null])
  eq(await admin('GET', `holder/${w.cls}/u10801`), a.uid)
  eq((await listenOnce(a.db, `live/${w.room}/follow`)), true, '들어온 학생은 수업을 읽는다')

  // 어제 받은 표는 힘이 없다
  await admin('PUT', `members/${w.cls}/${a.uid}/at`, dayStart(Date.now()) - 1000)
  eq((await readTicket(a.db, w.cls, a.uid)).alive, false)

  await admin('DELETE', `now/${w.cls}`)
  const b = w.person('b')
  eq(await enter(b.db, w.cls, b.uid, 'u10802', '9999'), { ok: false, why: 'idleWrong', left: 9 }, '수업이 없어도 틀린 횟수는 는다')
  eq(await enter(b.db, w.cls, b.uid, 'u10802', '2222'), { ok: true, d: false }, '수업이 없어도 들어온다')
  eq((await readTicket(b.db, w.cls, b.uid)).holding, true)
})

async function listenOnce(db, path) {
  const seen = listen(db, path)
  await until(() => seen.values.length > 0 || seen.cancelled, `${path} 읽기`)
  return seen.cancelled ? 'denied' : seen.values[0]
}

test('잠금: 10번 틀리면 맞는 핀도 거절되고, 교사가 풀면 다시 된다. 한 기기는 20번까지만 시도한다', async () => {
  const w = await world()
  const a = w.person('a')
  await admin('PUT', `tries/${w.cls}/u10801`, 8)
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '9999'), { ok: false, why: 'wrong', left: 1 })
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '9999'), { ok: false, why: 'locked' }, '10번째로 틀리면 바로 잠김을 알린다')
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '1111'), { ok: false, why: 'locked' })
  const b = w.person('b')
  eq(await enter(b.db, w.cls, b.uid, 'u10801', '1111'), { ok: false, why: 'locked' }, '다른 기기에서도 잠겨 있다')
  await unlock(w.teacher, w.cls, 'u10801')
  eq(await enter(b.db, w.cls, b.uid, 'u10801', '1111'), { ok: true, d: false })

  await admin('PUT', `spent/${w.cls}/${a.uid}`, { n: 20, s: 'u10801' })
  eq(await enter(a.db, w.cls, a.uid, 'u10802', '2222'), { ok: false, why: 'device' })
  eq(await admin('GET', `tries/${w.cls}/u10802`), null, '한도를 넘은 기기는 남의 틀린 횟수를 늘리지 못한다')
})

test('핀 정하기: 0000으로 들어온 학생만 한 번. 그 뒤 새 핀으로 받은 표는 d가 false다', async () => {
  const w = await world()
  const a = w.person('a')
  eq(await enter(a.db, w.cls, a.uid, 'u10803', '0000'), { ok: true, d: true })
  eq((await readTicket(a.db, w.cls, a.uid)).d, true)
  eq(await readName(a.db, w.cls, 'u10803'), '학생03', '핀 정하기 화면에 보여 줄 이름')
  eq(await listenOnce(a.db, `live/${w.room}/follow`), 'denied', '핀을 정하기 전에는 수업을 읽지 못한다')
  eq(await changePin(a.db, w.cls, a.uid, 'u10803', '0000'), { ok: false, why: 'shape' })
  eq(await changePin(a.db, w.cls, a.uid, 'u10803', '12345'), { ok: false, why: 'shape' })
  eq(await changePin(a.db, w.cls, a.uid, 'u10802', '4321'), { ok: false, why: 'lost' }, '쥐고 있지 않은 학생')
  eq(await changePin(a.db, w.cls, a.uid, 'u10803', '4321'), { ok: true })
  const ticket = await readTicket(a.db, w.cls, a.uid)
  eq([ticket.sid, ticket.d, ticket.holding], ['u10803', false, true])
  eq([await admin('GET', `pins/${w.cls}/u10803`), await admin('GET', `tries/${w.cls}/u10803`)], ['4321', null])
  eq(await listenOnce(a.db, `live/${w.room}/follow`), true)
  eq(await changePin(a.db, w.cls, a.uid, 'u10803', '5678'), { ok: false, why: 'already' }, '한 번 정한 핀은 학생이 못 바꾼다')

  // 0000이 아닌 핀으로 들어온 학생도 바꾸지 못한다. 표가 없는 사람은 lost
  const b = w.person('b')
  eq(await enter(b.db, w.cls, b.uid, 'u10801', '1111'), { ok: true, d: false })
  eq(await changePin(b.db, w.cls, b.uid, 'u10801', '5678'), { ok: false, why: 'already' })
  const c = w.person('c')
  eq(await changePin(c.db, w.cls, c.uid, 'u10802', '5678'), { ok: false, why: 'lost' })
  // 다른 기기에서 새 핀으로 들어온다
  eq(await enter(c.db, w.cls, c.uid, 'u10803', '0000'), { ok: false, why: 'wrong', left: 9 })
  eq(await enter(c.db, w.cls, c.uid, 'u10803', '4321'), { ok: true, d: false })
  // 0000으로는 수업 중에만 들어온다(20.2). 수업 중에 받은 표로는 수업이 닫혀도 핀을 정하고, 정한 핀으로 다시 들어온다
  const d = w.person('d')
  await adminPatch({ [`rosters/${w.cls}/u10804`]: '학생04', [`pins/${w.cls}/u10804`]: '0000', [`rosters/${w.cls}/u10805`]: '학생05', [`pins/${w.cls}/u10805`]: '0000' })
  eq(await enter(d.db, w.cls, d.uid, 'u10804', '0000'), { ok: true, d: true })
  await admin('DELETE', `now/${w.cls}`)
  eq(await changePin(b.db, w.cls, b.uid, 'u10801', '5678'), { ok: false, why: 'already' })
  eq(await enter(c.db, w.cls, c.uid, 'u10805', '0000'), { ok: false, why: 'idleWrong' }, '수업이 없으면 0000으로 못 들어온다')
  eq(await changePin(d.db, w.cls, d.uid, 'u10804', '2468'), { ok: true })
  eq((await readTicket(d.db, w.cls, d.uid)).d, false)
})

test('한 학생은 한 기기에서만: 두 번째 기기가 들어오면 첫 기기의 듣개가 끊기고, 표는 남아 까닭을 알 수 있다. 나가기', async () => {
  const w = await world()
  const a = w.person('a')
  const b = w.person('b')
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '1111'), { ok: true, d: false })
  const live = listen(a.db, `live/${w.room}`)
  await until(() => live.values.length === 1, '첫 기기의 듣개')
  eq(await enter(b.db, w.cls, b.uid, 'u10801', '1111'), { ok: true, d: false })
  await until(() => live.cancelled, '첫 기기의 듣개가 끊김')
  const pushed = await readTicket(a.db, w.cls, a.uid)
  eq([pushed.sid, pushed.alive, pushed.holding], ['u10801', true, false])
  eq((await readTicket(b.db, w.cls, b.uid)).holding, true)

  // 밀려난 기기가 나가도 자리는 그대로다. 자리의 주인이 나가면 자리도 지워진다
  await leave(a.db, w.cls, a.uid)
  eq([await admin('GET', `members/${w.cls}/${a.uid}`), await admin('GET', `holder/${w.cls}/u10801`)], [null, b.uid])
  await leave(b.db, w.cls, b.uid)
  eq([await admin('GET', `members/${w.cls}`), await admin('GET', `holder/${w.cls}`)], [null, null])
  await leave(b.db, w.cls, b.uid) // 이미 나간 뒤에도 조용히 끝난다
  await leave(b.db, 'not-a-class', b.uid)
  eq(await readTicket(b.db, w.cls, b.uid), null)
})

test('반 고르기와 닫힌 화면: 입장 코드로 반 목록(순서대로), 열린 수업 듣기', async () => {
  const w = await world()
  const second = await seedClass(w.T, { p: '102', o: 2 })
  const code = joinCode()
  await adminPatch({ [`join/${code}`]: { owner: w.T, classes: { [w.cls]: true, [second]: true, cgone234: true } } })
  const a = w.person('a')
  eq(await readJoin(a.db, code), {
    owner: w.T,
    classes: [
      { id: second, name: '1학년 2반', p: '102', o: 2 },
      { id: w.cls, name: '1학년 8반', p: '108', o: 8 },
    ],
  })
  eq([await readJoin(a.db, joinCode()), await readJoin(a.db, 'bad code')], [null, null])

  const doors = []
  const stop = watchDoor(a.db, w.cls, (door) => doors.push(door))
  await until(() => doors.length === 1, '열린 수업')
  eq(doors[0].room, w.room)
  assert.ok(doors[0].at > 0)
  await admin('DELETE', `now/${w.cls}`)
  await until(() => doors.length === 2, '수업이 닫힘')
  eq(doors[1], null)
  stop()
})

test('끊겨 있으면 시작하지 않는다. 까닭을 보여 줄 말', async () => {
  const w = await world()
  const a = w.person('a')
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '9999'), { ok: false, why: 'wrong', left: 9 })
  goOffline(a.db)
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '1111'), { ok: false, why: 'offline' })
  eq(await changePin(a.db, w.cls, a.uid, 'u10801', '4321'), { ok: false, why: 'offline' })
  goOnline(a.db)
  eq(await admin('GET', `tries/${w.cls}/u10801`), 1, '끊긴 동안의 시도는 서버에 가지 않았다')
  eq(await enter(a.db, w.cls, a.uid, 'u10801', '1111'), { ok: true, d: false })

  eq(entryMessage('wrong', 3), '핀번호가 맞지 않아요. (남은 횟수 3번)')
  eq(entryMessage('wrong'), '핀번호가 맞지 않아요.')
  eq(entryMessage('locked'), ENTRY_MESSAGES.locked)
  for (const why of ['locked', 'device', 'closed', 'unknown', 'offline', 'shape', 'already', 'lost']) {
    assert.ok(entryMessage(why).length > 5, why)
    assert.doesNotMatch(entryMessage(why), /Firebase|규칙|콘솔|undefined/)
  }
  assert.ok(entryMessage('something-new').length > 5)
})
