// 실시간 저장소 시험 (docs/board-design.md 16.5, 16.8). 에뮬레이터에 접속 여러 개(교사·학생들)로 붙는다.
// 메모리 저장소와 함께 지키는 약속은 tests/shared/storeContract.js에 있고, 여기서는 서버가 있어야 생기는 일을 본다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { goOffline, goOnline, onValue, ref } from 'firebase/database'
import { createRtdbStore } from '../../src/board/store/rtdbStore.js'
import { CDATA, CID, storeContract } from '../shared/storeContract.js'
import { guestWho } from '../../src/lib/codes.js'
import { groupScope } from '../../src/lib/groups.js'
import { admin, client, closeAll, requireEmulator, seedClass, seedGuest, seedLesson, seedStudent, tick, uidOf, until } from './kit.js'

await requireEmulator()
after(closeAll)

const eq = assert.deepStrictEqual
const T1 = { material: 'm1', page: 'p001', kind: 't' }
const mine = (owner) => ({ material: 'm1', page: 'p001', kind: 's', owner })

// 반 하나의 열린 수업(방)과, 그 방에 붙는 저장소들. 저장소마다 접속(브라우저)이 따로다.
// 학생은 그 반에 들어와 있는 학생(표 + 자리)이고 내 층의 키(self)는 학생 키다. 게스트의 self는 'g' + uid (17.8)
async function makeRoom() {
  const T = uidOf('t')
  const cls = await seedClass(T)
  const room = await seedLesson(T, cls)
  let number = 0
  const make = (role, uid, self) => {
    const db = client(uid)
    return { db, uid, self, store: createRtdbStore({ db, room, role, self }) }
  }
  return {
    room,
    teacher: () => make('teacher', T, T),
    async student() {
      const uid = uidOf('s')
      const sid = `u108${String(++number).padStart(2, '0')}`
      await seedStudent(cls, uid, sid)
      return make('student', uid, sid)
    },
    async guest() {
      const uid = uidOf('g')
      await seedGuest(room, uid)
      return make('student', uid, guestWho(uid))
    },
  }
}

function watchLayer(layer) {
  const calls = []
  const stop = layer.subscribe((change, info) => calls.push({ change, info }))
  return { calls, stop }
}

storeContract('실시간 저장소', async () => {
  const r = await makeRoom()
  const student = await r.student()
  return { teacher: r.teacher().store, student: student.store, self: student.self }
})

test('처음 묶음: 서버에 있던 선 전부가 ID순으로 한 번. 남의 쓰기는 층마다 한 묶음으로 온다', async () => {
  const r = await makeRoom()
  await admin('PUT', `ink/${r.room}/t/m1/p001`, { [CID(2)]: CDATA(2), [CID(1)]: CDATA(1), [CID(3)]: CDATA(3) })
  const { store } = await r.student()
  const layer = store.layer(T1)
  eq(layer.size, 0)
  const seen = watchLayer(layer)
  await until(() => seen.calls.length === 1, '처음 묶음')
  eq(seen.calls[0], { change: { add: { [CID(1)]: CDATA(1), [CID(2)]: CDATA(2), [CID(3)]: CDATA(3) }, remove: {} }, info: { initial: true } })
  eq(Object.keys(seen.calls[0].change.add), [CID(1), CID(2), CID(3)])
  eq(layer.entries().map(([id]) => id), [CID(1), CID(2), CID(3)])
  assert.ok(Object.isFrozen(seen.calls[0].change.add))

  // 이미 다 불러온 층을 또 들으면: subscribe()가 돌아온 뒤에(마이크로태스크) 처음 묶음
  const second = watchLayer(layer)
  eq(second.calls.length, 0)
  await Promise.resolve()
  eq(second.calls.length, 1)
  eq(second.calls[0].info, { initial: true })
  eq(second.calls[0].change, seen.calls[0].change)

  // 남의 쓰기 한 번(더하기·지우기·바꾸기)이 알림 한 번으로 온다
  await admin('PATCH', `ink/${r.room}/t/m1/p001`, { [CID(4)]: CDATA(4), [CID(1)]: null, [CID(2)]: CDATA(9) })
  await until(() => seen.calls.length === 2, '남의 쓰기')
  eq(seen.calls[1], {
    change: { add: { [CID(2)]: CDATA(9), [CID(4)]: CDATA(4) }, remove: { [CID(1)]: CDATA(1), [CID(2)]: CDATA(2) } },
    info: { initial: false },
  })
  eq(second.calls[1], seen.calls[1])
  await tick()
  eq([seen.calls.length, second.calls.length, layer.size], [2, 2, 3])
})

test('거절된 쓰기: 반대 알림 → 저장 대기 0 → Promise 거절 순서로 온다', async () => {
  const r = await makeRoom()
  const { store, self } = await r.student()
  const own = store.layer(mine(self))
  const log = []
  own.subscribe((change, info) => log.push(info.initial ? 'initial' : `+${Object.keys(change.add)} -${Object.keys(change.remove)}`))
  await until(() => log.length === 1, '처음 묶음')
  await store.apply([{ layer: own, add: { [CID(1)]: CDATA(1) } }])
  await admin('PUT', `live/${r.room}/allowInk`, false) // 교사가 필기를 잠갔다
  store.pending.subscribe((count) => log.push(`pending ${count}`))
  log.length = 0

  const promise = store.apply([{ layer: own, remove: { [CID(1)]: CDATA(1) }, add: { [CID(2)]: CDATA(2) } }])
  eq(log, [`+${CID(2)} -${CID(1)}`, 'pending 1'])
  eq(own.entries(), [[CID(2), CDATA(2)]])
  await assert.rejects(
    promise.catch((error) => {
      log.push('rejected')
      throw error
    }),
    { code: 'PERMISSION_DENIED' },
  )
  eq(log, [`+${CID(2)} -${CID(1)}`, 'pending 1', `+${CID(1)} -${CID(2)}`, 'pending 0', 'rejected'])
  eq(own.entries(), [[CID(1), CDATA(1)]])
  eq(store.pending.count, 0)
})

test('남의 변화 알림(live.at) 안에서 apply를 불러도 그 쓰기의 알림은 apply 안에서 온다', async () => {
  // 학생 엔진이 하는 일이다: 교사가 쪽을 넘기면 그 알림 안에서 쓰던 선을 확정한다
  const r = await makeRoom()
  const teacherLive = r.teacher().store.doc('live')
  const { store, self } = await r.student()
  const own = store.layer(mine(self))
  const seen = watchLayer(own)
  const live = store.doc('live')
  await Promise.all([live.whenReady(), teacherLive.whenReady()])
  await until(() => seen.calls.length === 1, '처음 묶음')
  let inside = null
  live.subscribe((key) => {
    if (key !== 'at' || inside !== null) return
    const before = seen.calls.length
    store.apply([{ layer: own, add: { [CID(1)]: CDATA(1) } }])
    inside = seen.calls.length - before
  })
  await tick()
  teacherLive.set('at', 'm1/p002 0,0,1,1')
  await until(() => inside !== null, '학생 쪽 at 알림')
  eq(inside, 1)
  eq(seen.calls[1], { change: { add: { [CID(1)]: CDATA(1) }, remove: {} }, info: { initial: false } })
  await tick()
  eq(seen.calls.length, 2)
})

test('처음 묶음 전의 쓰기(끊긴 동안): 보통 알림으로 바로 가고, 연결되면 처음 묶음에 전부가 담긴다', async () => {
  const r = await makeRoom()
  await admin('PUT', `ink/${r.room}/t/m1/p001/${CID(1)}`, CDATA(1))
  const { store, db } = r.teacher()
  goOffline(db)
  const live = store.doc('live')
  eq(live.ready, false)
  assert.throws(() => live.set('follow', false), /처음 값/, '처음 값을 받기 전의 set은 오류')
  const layer = store.layer(T1)
  const seen = watchLayer(layer)
  await tick()
  eq(seen.calls.length, 0, '끊겨 있으면 처음 묶음이 오지 않는다')

  let settled = false
  const promise = store.apply([{ layer, add: { [CID(2)]: CDATA(2) } }]).then(() => {
    settled = true
  })
  eq(seen.calls, [{ change: { add: { [CID(2)]: CDATA(2) }, remove: {} }, info: { initial: false } }])
  eq([layer.get(CID(2)), store.pending.count, store.connection.connected], [CDATA(2), 1, false])
  await tick()
  eq(settled, false)

  goOnline(db)
  await promise
  await until(() => seen.calls.length === 2, '처음 묶음')
  eq(seen.calls[1], { change: { add: { [CID(1)]: CDATA(1), [CID(2)]: CDATA(2) }, remove: {} }, info: { initial: true } })
  eq([store.pending.count, store.connection.everConnected], [0, true])
  await live.whenReady()
  eq(live.get('follow'), true)
  await tick()
  eq(seen.calls.length, 2)
})

test('듣기 범위: 듣는 층 + keepWarm + 최근 8개만 듣개를 남긴다. 뗀 층은 비우고, 다시 들으면 다시 받는다', async () => {
  const r = await makeRoom()
  const { store } = r.teacher()
  const page = (n) => store.layer({ material: 'm1', page: `p${String(n).padStart(3, '0')}`, kind: 't' })
  const sizes = (...pages) => pages.map((n) => page(n).size)
  for (let n = 1; n <= 10; n++) await store.apply([{ layer: page(n), add: { [CID(n)]: CDATA(n) } }])
  eq(sizes(1, 2, 3, 4, 5, 6, 7, 8, 9, 10), [0, 0, 1, 1, 1, 1, 1, 1, 1, 1])

  const seen = watchLayer(page(1))
  await until(() => seen.calls.length === 1, '다시 듣기')
  eq(seen.calls[0], { change: { add: { [CID(1)]: CDATA(1) }, remove: {} }, info: { initial: true } })
  store.keepWarm([page(2).ref])
  await until(() => page(2).size === 1, '미리 듣기')
  eq(sizes(1, 2, 3, 10), [1, 1, 1, 1])

  seen.stop() // 1쪽은 "최근 8개"로 내려가고, 가장 오래된 3쪽이 떨어진다
  eq(sizes(1, 2, 3, 4), [1, 1, 0, 1])
  store.keepWarm([]) // 2쪽도 내려가고, 4쪽이 떨어진다
  eq(sizes(1, 2, 4, 5), [1, 1, 0, 1])
})

test('듣기가 거절되면 onError로 알리고 처음 묶음은 오지 않는다. 다음 subscribe 때 다시 단다', async () => {
  const r = await makeRoom()
  const { store } = await r.student()
  const errors = []
  store.onError((error) => errors.push(error))
  const other = store.layer(mine('u10899')) // 같은 반 다른 학생의 층
  const seen = watchLayer(other)
  await until(() => errors.length === 1, '거절 알림')
  eq([errors[0].code, errors[0].where, errors[0].ref], ['denied', 'layer', other.ref])
  await tick()
  eq([seen.calls.length, errors.length], [0, 1])
  watchLayer(other)
  await until(() => errors.length === 2, '다시 달았다가 또 거절')

  // 로그인하지 않은 접속: 자료 목록도 회전도 읽지 못한다. 기다리던 쪽은 거절로 안다
  const anon = createRtdbStore({ db: client(null), room: r.room, role: 'student', self: 'nobody' })
  const where = []
  anon.onError((error) => where.push(`${error.code} ${error.where}`))
  await assert.rejects(anon.doc('mats').whenReady(), /permission.denied/i)
  await assert.rejects(anon.props(T1).whenReady(), /permission.denied/i)
  eq(where.sort(), ['denied doc:mats', 'denied props'])
})

test('doc(live): 끊긴 동안의 쓰기는 칸마다 마지막 값만 기억했다가, 다시 연결되면 한 번 쓴다', async () => {
  const r = await makeRoom()
  const { store, db } = r.teacher()
  const live = store.doc('live')
  await live.whenReady()
  const atSeen = [] // 다른 접속이 본 at의 변화
  onValue(ref((await r.student()).db, `live/${r.room}/at`), (snapshot) => atSeen.push(snapshot.val()))
  await live.set('at', 'm1/p001 0,0,1,1')
  await until(() => atSeen.at(-1) === 'm1/p001 0,0,1,1', '보는 쪽의 at')

  goOffline(db)
  await until(() => !store.connection.connected, '끊김')
  const calls = []
  live.subscribe((key, value) => calls.push([key, value]))
  await tick()
  calls.length = 0
  const writes = []
  for (let i = 1; i <= 20; i++) writes.push(live.set('at', `m1/p001 ${i},0,1,1`))
  writes.push(live.set('follow', false))
  eq(calls.length, 21, '내 듣는 쪽에는 하나하나 바로 알린다')
  eq([live.get('at'), live.get('follow'), store.pending.count], ['m1/p001 20,0,1,1', false, 1])
  const before = atSeen.length

  goOnline(db)
  await Promise.all(writes)
  eq(store.pending.count, 0)
  await until(() => atSeen.at(-1) === 'm1/p001 20,0,1,1', '마지막 값')
  await tick()
  eq(atSeen.slice(before), ['m1/p001 20,0,1,1'], '보는 쪽에는 마지막 값 하나만 간다')
  eq(await admin('GET', `live/${r.room}/follow`), false)
  eq(live.all().at, 'm1/p001 20,0,1,1')
})

test('props(회전): 자료마다 듣개 하나. ready 전에는 모름, 남의 변화, 거절되면 제자리로', async () => {
  const r = await makeRoom()
  await admin('PUT', `ink/${r.room}/pr/m1/p002/rot`, 180)
  const { store } = r.teacher()
  const p2 = store.props({ material: 'm1', page: 'p002' })
  eq([p2.ready, p2.get('rot')], [false, undefined])
  await p2.whenReady()
  eq([p2.ready, p2.get('rot'), store.props(T1).ready, store.props(T1).get('rot')], [true, 180, true, undefined])
  const calls = []
  p2.subscribe((key, value) => calls.push([key, value]))
  await tick()
  eq(calls, [['rot', 180]])
  await admin('PUT', `ink/${r.room}/pr/m1/p002/rot`, 270)
  await until(() => p2.get('rot') === 270, '남이 바꾼 회전')
  eq(calls.at(-1), ['rot', 270])

  const student = (await r.student()).store
  const theirs = student.props({ material: 'm1', page: 'p002' })
  await theirs.whenReady()
  const write = theirs.set('rot', 0)
  eq([theirs.get('rot'), student.pending.count], [0, 1])
  await assert.rejects(write, { code: 'PERMISSION_DENIED' })
  eq([theirs.get('rot'), student.pending.count], [270, 0])
})

test('쓰는 중인 선: 늦게 들어온 학생, 첫 조각이 없으면 무시, 끊기면 내지 않고 서버에서도 지워진다', async () => {
  const r = await makeRoom()
  const teacher = r.teacher()
  const pen = teacher.store.live
  const wet = () => admin('GET', `wet/${r.room}/t`)
  await until(() => teacher.store.connection.connected, '연결')
  const gotA = []
  const a = await r.student()
  a.store.live.subscribe((chunks) => gotA.push([...chunks]))
  pen.publish(0, 'head')
  pen.publish(1, 'b')
  pen.publish(2, 'c')
  await until(() => gotA.at(-1)?.length === 3, '조각 3개')

  const gotB = []
  ;(await r.student()).store.live.subscribe((chunks) => gotB.push([...chunks]))
  await until(() => gotB.length >= 1, '늦게 들어온 학생')
  eq(gotB, [['head', 'b', 'c']], '있던 조각을 한 번에 받는다')

  await admin('DELETE', `wet/${r.room}/t/c000`)
  await until(() => gotA.at(-1).length === 0, '첫 조각이 없으면 빈 목록')
  pen.publish(0, 'new') // 새 선의 첫 조각은 남아 있던 조각을 함께 지운다
  await until(() => gotA.at(-1).length === 1, '새 선')
  eq([gotA.at(-1), await wet()], [['new'], { c000: 'new' }])

  pen.publish(5, 'x') // 번호가 건너뛰면 그 선은 더 내지 않는다
  pen.publish(1, 'y')
  a.store.live.publish(0, 'hack') // 학생은 내지 않는다
  a.store.live.clear()
  await teacher.store.doc('live').whenReady()
  await teacher.store.doc('live').set('at', 'm1/p001 1,1,1,1') // 앞의 쓰기들이 서버에 닿을 때까지 기다리는 자리
  eq(await wet(), { c000: 'new' })

  goOffline(teacher.db)
  await until(() => gotA.at(-1).length === 0, '교사가 끊기면 서버가 조각을 지운다')
  await until(() => !teacher.store.connection.connected, '끊김')
  pen.publish(0, 'offline')
  goOnline(teacher.db)
  await until(() => teacher.store.connection.connected, '다시 연결')
  await teacher.store.doc('live').set('at', 'm1/p001 2,2,2,2')
  eq(await wet(), null, '끊긴 동안의 조각은 보내지 않는다')

  pen.publish(0, 'again')
  await until(() => gotA.at(-1).length === 1, '다시 연결된 뒤의 선')
  pen.clear()
  await until(() => gotA.at(-1).length === 0, '버린 선')
  eq(await wet(), null)
})

test('연결 상태와 서버 시각', async () => {
  const r = await makeRoom()
  const { store, db } = r.teacher()
  eq([store.connection.connected, store.connection.everConnected], [false, false])
  const log = []
  store.connection.subscribe((connected) => log.push(connected))
  await until(() => store.connection.connected, '연결')
  eq(log, [true])
  goOffline(db)
  await until(() => log.length === 2, '끊김')
  eq([log[1], store.connection.connected, store.connection.everConnected], [false, false, true])
  goOnline(db)
  await until(() => log.length === 3, '다시 연결')
  eq(log, [true, false, true])
  assert.ok(Math.abs(store.now() - Date.now()) < 5000)
  store.destroy()
  goOffline(db)
  await tick()
  eq(log.length, 3, 'destroy 뒤에는 알리지 않는다')
})

test('끊긴 동안 처음 연 페이지에 쓴 것은, 그 페이지를 떠났다 돌아와도 다시 알려 준다 (화면에서 사라지지 않는다)', async () => {
  const r = await makeRoom()
  const { store, db } = r.teacher()
  const first = watchLayer(store.layer(T1))
  await until(() => first.calls.length === 1, '1쪽의 처음 묶음')
  goOffline(db)
  await until(() => !store.connection.connected, '끊김')
  // 끊긴 채로 한 번도 불러온 적 없는 5쪽을 열고 쓴다
  const P5 = { material: 'm1', page: 'p005', kind: 't' }
  const layer = store.layer(P5)
  const there = watchLayer(layer)
  store.apply([{ layer, add: { [CID(1)]: CDATA(1) } }]).catch(() => {})
  eq(there.calls.length, 1)
  there.stop()
  // 다른 쪽에 다녀온다
  const other = watchLayer(store.layer({ material: 'm1', page: 'p006', kind: 't' }))
  await tick()
  other.stop()
  const back = watchLayer(layer)
  await tick()
  await tick()
  eq(back.calls, [{ change: { add: { [CID(1)]: CDATA(1) }, remove: {} }, info: { initial: false } }], '돌아온 듣는 쪽에게 내가 쓴 것을 알린다')
  goOnline(db)
  await until(() => back.calls.some((c) => c.info.initial), '다시 연결된 뒤의 처음 묶음')
  eq(back.calls.at(-1).change.add, { [CID(1)]: CDATA(1) })
  // 다시 연결되면 SDK는 듣기를 먼저 다시 걸고 그다음에 밀린 쓰기를 보낸다. 처음 묶음이 온 순간에는 쓰기가 아직 서버에 닿지 않았을 수 있어 잠깐 기다린다
  let onServer = null
  for (let i = 0; i < 100 && onServer !== CDATA(1); i++) {
    onServer = await admin('GET', `ink/${r.room}/t/m1/p005/${CID(1)}`)
    if (onServer !== CDATA(1)) await new Promise((resolve) => setTimeout(resolve, 30))
  }
  eq(onServer, CDATA(1), '끊긴 동안 쓴 선이 서버에 저장된다')
})

test('끊긴 동안 바꾼 수업 값(필기 허용)은 저장소를 없앤 뒤에도, 다시 연결되면 서버에 간다', async () => {
  const r = await makeRoom()
  const { store, db } = r.teacher()
  const live = store.doc('live')
  await live.whenReady()
  goOffline(db)
  await until(() => !store.connection.connected, '끊김')
  const done = live.set('allowInk', false)
  store.destroy() // 교사가 끊긴 채로 방 화면을 나갔다
  goOnline(db)
  await done // 약속이 끝없이 남지 않는다
  let onServer = true
  for (let i = 0; i < 100 && onServer !== false; i++) {
    onServer = await admin('GET', `live/${r.room}/allowInk`)
    if (onServer !== false) await new Promise((resolve) => setTimeout(resolve, 30))
  }
  eq(onServer, false, '서버의 allowInk')
})

test('게스트: 학생과 같은 저장소로 자기 층(g + uid)에 쓰고 교사 층을 본다. 학생 층은 읽지 못한다. live의 모르는 칸(host)은 그냥 지나간다', async () => {
  const r = await makeRoom()
  const guest = await r.guest()
  const own = guest.store.layer(mine(guest.self))
  eq([own.writable, guest.store.layer(T1).writable], [true, false])
  await guest.store.apply([{ layer: own, add: { [CID(1)]: CDATA(1) } }])
  eq(await admin('GET', `ink/${r.room}/s/m1/p001/${guest.self}/${CID(1)}`), CDATA(1))
  await admin('PUT', `ink/${r.room}/t/m1/p001/${CID(2)}`, CDATA(2))
  const seen = watchLayer(guest.store.layer(T1))
  await until(() => seen.calls.length === 1, '게스트가 보는 교사 층')
  eq(seen.calls[0].change.add, { [CID(2)]: CDATA(2) })

  const student = await r.student()
  const errors = []
  guest.store.onError((error) => errors.push(`${error.code} ${error.where}`))
  watchLayer(guest.store.layer(mine(student.self)))
  await until(() => errors.length === 1, '학생 층 듣기 거절')
  eq(errors, ['denied layer'])

  // 진행하는 교사 화면의 번호(host)는 화면과 rooms.js가 다룬다. 저장소는 보통 칸처럼 들고 있을 뿐, 다른 칸에 영향이 없다
  const live = guest.store.doc('live')
  await live.whenReady()
  const calls = []
  live.subscribe((key, value) => calls.push([key, value]))
  await tick()
  calls.length = 0
  await admin('PUT', `live/${r.room}/host`, 'tab-1234')
  await until(() => calls.length === 1, 'host 알림')
  eq([calls[0], live.get('follow'), live.get('allowInk')], [['host', 'tab-1234'], true, true])
})

test('끊긴 동안 들고 있던 수업 값은, 보내도 되는지 물어서(mayFlushHeld) 안 되면 버린다 (다른 기기가 수업을 이어 받았을 때)', async () => {
  const T = uidOf('t')
  const cls = await seedClass(T)
  const room = await seedLesson(T, cls)
  const db = client(T)
  let allowed = true
  const asked = []
  const store = createRtdbStore({ db, room, role: 'teacher', self: T, mayFlushHeld: () => (asked.push(allowed), allowed) })
  const live = store.doc('live')
  await live.whenReady()
  // 1) 보내도 될 때: 다시 연결되면 간다
  goOffline(db)
  await until(() => !store.connection.connected, '끊김')
  const first = live.set('at', 'm1/p002 0,0,1920,1080')
  goOnline(db)
  await first
  eq([asked, await admin('GET', `live/${room}/at`)], [[true], 'm1/p002 0,0,1920,1080'])
  // 2) 안 될 때: 버리고, 기다리던 쪽은 끝난다. 서버의 값은 다른 기기가 쓴 그대로다
  goOffline(db)
  await until(() => !store.connection.connected, '끊김')
  const second = live.set('at', 'm1/p003 0,0,1920,1080')
  await admin('PUT', `live/${room}/at`, 'm1/p009 0,0,1920,1080') // 그 사이 다른 기기가 수업을 진행했다
  allowed = false
  goOnline(db)
  await second
  await new Promise((resolve) => setTimeout(resolve, 200))
  eq([asked, await admin('GET', `live/${room}/at`), store.pending.count], [[true, false], 'm1/p009 0,0,1920,1080', 0])
  // 3) discardHeld: 진행을 잃은 화면이 없어지기 전에 부르면, destroy가 보내지 않는다
  goOffline(db)
  await until(() => !store.connection.connected, '끊김')
  live.set('follow', false).catch(() => {})
  store.discardHeld()
  store.destroy()
  goOnline(db)
  await new Promise((resolve) => setTimeout(resolve, 300))
  eq(await admin('GET', `live/${room}/follow`), true)
  // 4) 끊긴 채 없어지는 저장소(교사가 끊긴 채 화면을 나감)는 다시 연결될 때 묻고 보낸다
  const db2 = client(T)
  let allowed2 = false
  const store2 = createRtdbStore({ db: db2, room, role: 'teacher', self: T, mayFlushHeld: () => allowed2 })
  await store2.doc('live').whenReady()
  goOffline(db2)
  await until(() => !store2.connection.connected, '끊김')
  store2.doc('live').set('allowInk', false).catch(() => {})
  store2.destroy()
  goOnline(db2)
  await new Promise((resolve) => setTimeout(resolve, 400))
  eq(await admin('GET', `live/${room}/allowInk`), true, '보내면 안 될 때는 버린다')
  const db3 = client(T)
  allowed2 = true
  const store3 = createRtdbStore({ db: db3, room, role: 'teacher', self: T, mayFlushHeld: () => allowed2 })
  await store3.doc('live').whenReady()
  goOffline(db3)
  await until(() => !store3.connection.connected, '끊김')
  store3.doc('live').set('allowInk', false).catch(() => {})
  store3.destroy()
  goOnline(db3)
  let onServer = true
  for (let i = 0; i < 100 && onServer !== false; i++) {
    onServer = await admin('GET', `live/${room}/allowInk`)
    if (onServer !== false) await new Promise((resolve) => setTimeout(resolve, 30))
  }
  eq(onServer, false, '보내도 될 때는 간다')
})

// ── 첨삭 층(f) 듣기가 거절된 뒤 (옛 보안 규칙 → 수업 중에 새 규칙 게시. 21.4) ──
const F = (owner) => ({ material: 'm1', page: 'p001', kind: 'f', owner })

test('거절된 첨삭 층: 30초 안에는 다시 듣지 않고, 30초 뒤의 subscribe에서 다시 들어 진짜 내용을 준다. onError는 없다', async () => {
  const r = await makeRoom()
  const a = await r.student()
  const b = await r.student()
  a.store.destroy()
  let now = 1e12
  const store = createRtdbStore({ db: a.db, room: r.room, role: 'student', self: a.self, clock: () => now })
  const errors = []
  store.onError((error) => errors.push(error))
  await admin('PUT', `ink/${r.room}/f/m1/p001/${b.self}/${CID(1)}`, CDATA(1))
  const layer = store.layer(F(b.self))
  // 수업 중에는 반 친구의 첨삭을 못 읽는다(= "읽을 수 없는 규칙"을 흉내 낸다): 빈 층을 처음 묶음으로 받는다
  const first = watchLayer(layer)
  await until(() => first.calls.some((c) => c.info?.initial), '거절된 층의 처음 묶음(빈 것)')
  eq(layer.size, 0)
  // "새 규칙 게시": 수업이 끝나 지난 방이 되면 반 친구의 첨삭을 읽을 수 있다
  const cls = await admin('GET', `rooms/${r.room}/class`)
  await admin('DELETE', `now/${cls}`)
  now += 10000
  const second = watchLayer(layer)
  await until(() => second.calls.some((c) => c.info?.initial), '10초 뒤의 subscribe')
  await new Promise((resolve) => setTimeout(resolve, 400))
  eq(layer.size, 0, '30초 안에는 다시 묻지 않는다')
  now += 21000
  const third = watchLayer(layer)
  await until(() => layer.size === 1, '30초 뒤에 다시 듣기')
  await until(() => third.calls.some((c) => c.info?.initial && c.change.add[CID(1)] === CDATA(1)), '진짜 처음 묶음')
  await until(() => first.calls.some((c) => c.info?.initial && c.change.add[CID(1)]), '먼저 듣던 쪽도 진짜 내용을 받는다')
  eq(errors, [])
  store.destroy()
})

test('거절된 첨삭 층(첨삭 화면): 옛 규칙에서는 쓰기도 거절. 새 규칙이 되면 다음 선은 30초를 기다리지 않고 남고, 되돌리기도 된다', async () => {
  const r = await makeRoom()
  const a = await r.student()
  const T2 = uidOf('t2')
  const store = createRtdbStore({ db: client(T2), room: r.room, role: 'coach', self: a.self, clock: () => 1e12 })
  const errors = []
  store.onError((error) => errors.push(error))
  const layer = store.layer(F(a.self))
  const seen = watchLayer(layer)
  await until(() => seen.calls.some((c) => c.info?.initial), '거절된 층의 처음 묶음(빈 것)')
  await assert.rejects(store.apply([{ layer, add: { [CID(1)]: CDATA(1) } }]), /permission.denied/i, '옛 규칙: 쓰기 거절')
  // "새 규칙 게시": 이 교사가 방 주인이 된다
  await admin('PUT', `rooms/${r.room}/owner`, T2)
  await store.apply([{ layer, add: { [CID(2)]: CDATA(2) } }])
  await until(() => layer.has(CID(2)), '받아들여진 선이 층에 남는다')
  await until(() => seen.calls.some((c) => c.change.add?.[CID(2)] === CDATA(2)), '듣는 쪽에도 온다')
  eq(await admin('GET', `ink/${r.room}/f/m1/p001/${a.self}/${CID(2)}`), CDATA(2))
  await store.apply([{ layer, remove: { [CID(2)]: CDATA(2) } }])
  eq(await admin('GET', `ink/${r.room}/f/m1/p001/${a.self}/${CID(2)}`), null, '되돌리기(지우기)가 서버에 닿는다')
  eq(layer.size, 0)
  // 층이 살아 있다: 남이 쓴 것도 온다
  await admin('PUT', `ink/${r.room}/f/m1/p001/${a.self}/${CID(3)}`, CDATA(3))
  await until(() => layer.has(CID(3)), '다시 산 층에 남의 쓰기가 온다')
  eq(errors, [])
  store.destroy()
})

// ── 모둠 판 (22.2): scope로 읽고 쓰는 자리를 바꿔 끼운 저장소. 층 종류는 'a'(쓴 사람 층) ──
test('scope(모둠 판): 학생의 선이 같은 모둠의 다른 저장소에 가고, 교사가 학생 선을 지우고, 남의 층은 쓸 수 없고, live의 follow가 학생에게 간다', async () => {
  const T = uidOf('t')
  const cls = await seedClass(T)
  const room = await seedLesson(T, cls)
  const until12 = Date.now() + 12 * 3600e3
  await admin('PUT', `group/${room}/m5`, {
    cfg: JSON.stringify({ t: '주제', n: 1, mode: 'random', bm: 'one' }),
    state: 'run',
    who: { u10801: 'g01', u10802: 'g01' },
    mats: { g01: { m1: '{"k":"w","t":"화이트보드","o":1}' } },
    live: { g01: { follow: false, allowInk: true, until: until12 } },
  })
  const scope = groupScope(room, 'm5', 'g01')
  const make = async (role, sid) => {
    const uid = role === 'teacher' ? T : uidOf('s')
    if (sid) await seedStudent(cls, uid, sid)
    return createRtdbStore({ db: client(uid), room, role, self: sid ?? undefined, scope })
  }
  const teacher = await make('teacher')
  const s1 = await make('student', 'u10801')
  const s2 = await make('student', 'u10802')
  const A = (owner) => ({ material: 'm1', page: 'p001', kind: 'a', owner })
  // 쓸 수 있는 층
  eq([teacher.layer(A('u10801')).writable, teacher.layer(A('t')).writable], [true, true])
  eq([s1.layer(A('u10801')).writable, s1.layer(A('u10802')).writable, s1.layer(A('t')).writable], [true, false, false])
  assert.throws(() => s1.layer(mine('u10801')), TypeError, "scope가 있으면 's' 층은 없다")
  assert.throws(() => s1.layer({ material: 'm1', page: 'p001', kind: 'a' }), TypeError, 'owner가 없다')

  // 학생 1의 선 → 학생 2와 교사에게
  const seen2 = watchLayer(s2.layer(A('u10801')))
  const seenT = watchLayer(teacher.layer(A('u10801')))
  await until(() => seen2.calls.length === 1 && seenT.calls.length === 1, '처음 묶음')
  await s1.apply([{ layer: s1.layer(A('u10801')), add: { [CID(1)]: CDATA(1) } }])
  eq(await admin('GET', `gink/${room}/m5/g01/m1/p001/u10801/${CID(1)}`), CDATA(1))
  await until(() => seen2.calls.length === 2 && seenT.calls.length === 2, '남의 선이 온다')
  eq(seen2.calls[1].change.add, { [CID(1)]: CDATA(1) })

  // 교사가 학생 선을 지운다
  await teacher.apply([{ layer: teacher.layer(A('u10801')), remove: { [CID(1)]: CDATA(1) } }])
  eq(await admin('GET', `gink/${room}/m5/g01/m1/p001/u10801/${CID(1)}`), null)
  await until(() => seen2.calls.length === 3, '지운 것이 학생 2에게')
  eq(Object.keys(seen2.calls[2].change.remove), [CID(1)])

  // 학생 2가 학생 1의 층에 쓰려 하면 서버에 보내지 않고 그 자리에서 거절된다
  await assert.rejects(s2.apply([{ layer: s2.layer(A('u10801')), add: { [CID(2)]: CDATA(2) } }]), { code: 'PERMISSION_DENIED' })
  eq(await admin('GET', `gink/${room}/m5/g01/m1/p001/u10801/${CID(2)}`), null)

  // 자료 목록과 live는 모둠의 자리
  const mats = s1.doc('mats')
  await mats.whenReady()
  eq(mats.all(), { m1: '{"k":"w","t":"화이트보드","o":1}' })
  const tLive = teacher.doc('live')
  const sLive = s1.doc('live')
  await Promise.all([tLive.whenReady(), sLive.whenReady()])
  eq(sLive.get('follow'), false)
  await tLive.set('follow', true)
  eq(await admin('GET', `group/${room}/m5/live/g01/follow`), true)
  await until(() => sLive.get('follow') === true, '학생이 follow를 받는다')
  eq(await admin('GET', `live/${room}/follow`), true, '방의 live는 그대로')

  // 쪽 회전·쓰는 중인 선이 없다
  const props = s1.props({ material: 'm1', page: 'p001' })
  eq([props.ready, props.get('rot')], [true, undefined])
  await assert.rejects(teacher.props({ material: 'm1', page: 'p001' }).set('rot', 90), { code: 'PERMISSION_DENIED' })
  teacher.live.publish(0, 'x')
  const chunks = []
  s1.live.subscribe((list) => chunks.push(list))
  await tick()
  eq(chunks, [])
  eq(await admin('GET', `wet/${room}`), null)
  for (const store of [teacher, s1, s2]) store.destroy()
})
