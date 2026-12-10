// 클래스보드 복습 시험 (docs/board-design.md 20.2, 20.3). 진짜 규칙이 걸린 에뮬레이터에서
// 수업이 없을 때 들어오기, 지난 수업 목록(past) 쓰기·읽기, 반 친구 필기·명단 읽기, 열기·끝내기·지우기의 past 정리를 확인한다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, increment, ref, remove, serverTimestamp, set, setWithPriority, update } from 'firebase/database'
import { createClass, deleteClass } from '../../src/lib/classes.js'
import { enter, readTicket } from '../../src/lib/entry.js'
import { formatInfo } from '../../src/lib/lessons.js'
import { backfillPast, formatPast, parsePast, watchPast } from '../../src/lib/past.js'
import { deleteRoom, endLesson, openLesson } from '../../src/lib/rooms.js'
import { ID, STROKE, admin, adminPatch, classCode, client, closeAll, requireEmulator, roomCode, seedClass, seedGuest, seedLesson, seedStudent, uidOf, until } from './kit.js'

await requireEmulator()
let checks = 0
after(async () => {
  await closeAll()
  console.log(`review: 확인 ${checks}건`)
})

const eq = assert.deepStrictEqual
const allow = async (promise, what) => {
  await assert.doesNotReject(promise, `허용되어야 함: ${what}`)
  checks++
}
const deny = async (promise, what) => {
  await assert.rejects(promise, /permission.denied/i, `거절되어야 함: ${what}`)
  checks++
}
const LINE = formatPast({ title: '수업', at: Date.now() })

// 교사 T(반 c: u10801 핀 1111, u10802 핀 2222, u10803 핀 0000), 다른 교사 T2(반 c2). 수업은 열려 있지 않다
async function world() {
  const T = uidOf('t')
  const T2 = uidOf('t2')
  await adminPatch({ [`teachers/${T}`]: true, [`teachers/${T2}`]: true })
  const c = await seedClass(T, { pins: { u10801: '1111', u10802: '2222' } })
  const c2 = await seedClass(T2, { o: 9, p: '109', students: { u10901: '학생91' } })
  const person = (name) => {
    const uid = uidOf(name)
    return { uid, db: client(uid) }
  }
  return { T, T2, c, c2, t: client(T), t2: client(T2), person }
}

test('수업이 없어도 핀으로 표를 얻는다. 틀린 횟수(10번 잠김)와 기기 한도(20번)는 그대로', async () => {
  const w = await world()
  const a = w.person('a')
  eq(await admin('GET', `now/${w.c}`), null)
  eq(await enter(a.db, w.c, a.uid, 'u10801', '9999'), { ok: false, why: 'idleWrong', left: 9 }, '수업이 없을 때 틀리면 "핀을 정하지 않았다면…"')
  eq(await enter(a.db, w.c, a.uid, 'u10801', '1111'), { ok: true, d: false })
  const ticket = await readTicket(a.db, w.c, a.uid)
  eq([ticket.sid, ticket.d, ticket.alive, ticket.holding], ['u10801', false, true, true])
  checks += 2

  await admin('PUT', `tries/${w.c}/u10802`, 9)
  const b = w.person('b')
  eq(await enter(b.db, w.c, b.uid, 'u10802', '1234'), { ok: false, why: 'locked' }, '10번째로 틀리면 잠긴다')
  eq(await enter(b.db, w.c, b.uid, 'u10802', '2222'), { ok: false, why: 'locked' }, '잠긴 뒤에는 맞는 핀도')
  eq(await admin('GET', `tries/${w.c}/u10802`), 10)
  await admin('PUT', `spent/${w.c}/${b.uid}`, { n: 20, s: 'u10802' })
  eq(await enter(b.db, w.c, b.uid, 'u10801', '5555'), { ok: false, why: 'device' }, '기기 한도 20')
  eq(await admin('GET', `tries/${w.c}/u10801`), null)
  checks += 4
})

// 17.2의 1번(시도 적기)과 2번(표 얻기)을 규칙에 그대로 보낸다
const attempt = (db, uid, c, sid, pin) =>
  update(ref(db), { [`tries/${c}/${sid}`]: increment(1), [`guess/${c}/${sid}/${uid}`]: { p: pin, at: serverTimestamp() }, [`spent/${c}/${uid}/n`]: increment(1), [`spent/${c}/${uid}/s`]: sid })
const claim = (db, uid, c, sid, d, extra = {}) =>
  update(ref(db), { [`members/${c}/${uid}`]: { sid, at: serverTimestamp(), d }, [`holder/${c}/${sid}`]: uid, [`tries/${c}/${sid}`]: null, [`guess/${c}/${sid}/${uid}`]: null, ...extra })

test('0000(핀을 정하지 않은 학생)으로는 수업 중에만 표를 얻는다. 핀을 정한 학생은 언제든', async () => {
  const w = await world()
  const n = w.person('night')
  // 수업이 없을 때: 시도는 되지만 0000 표(d: true)는 거절. 이름도 읽지 못한다
  await allow(attempt(n.db, n.uid, w.c, 'u10803', '0000'), '수업이 없을 때 0000 시도')
  await deny(claim(n.db, n.uid, w.c, 'u10803', true), '수업이 없을 때 0000 표 얻기')
  await deny(claim(n.db, n.uid, w.c, 'u10803', false), '수업이 없을 때 0000을 d: false로 속여 표 얻기')
  await deny(get(ref(n.db, `rosters/${w.c}/u10803`)), '수업이 없을 때 0000 학생의 이름 읽기')
  await deny(set(ref(n.db, `pins/${w.c}/u10803`), '4321'), '수업이 없을 때 남의 핀 정하기')
  eq(await admin('GET', `members/${w.c}`), null)
  // 화면(enter): 수업이 없으면 0000은 시도조차 하지 않는다(틀린 횟수가 늘지 않는다)
  const tries = await admin('GET', `tries/${w.c}/u10803`)
  eq(await enter(n.db, w.c, n.uid, 'u10803', '0000'), { ok: false, why: 'idleWrong' })
  eq(await admin('GET', `tries/${w.c}/u10803`), tries)
  // 핀을 정한 학생은 수업이 없어도
  await allow(attempt(n.db, n.uid, w.c, 'u10801', '1111'), '핀을 정한 학생의 시도')
  await allow(claim(n.db, n.uid, w.c, 'u10801', false), '핀을 정한 학생은 수업이 없어도 표를 얻는다')
  // 수업이 열려 있으면 0000으로 들어와 이름을 읽고 핀을 정한다
  await seedLesson(w.T, w.c)
  const m = w.person('class')
  eq(await enter(m.db, w.c, m.uid, 'u10803', '0000'), { ok: true, d: true })
  await allow(get(ref(m.db, `rosters/${w.c}/u10803`)), '수업 중 0000 학생의 이름 읽기')
  checks += 5
})

test('기기 한도: 맞게 들어오면 한도가 되돌아간다(25번 연달아 들어와도 된다). 틀린 시도 20번이면 그대로 막힌다. 표 없이 한도를 지우지 못한다', async () => {
  const w = await world()
  const a = w.person('home')
  for (let k = 1; k <= 25; k++) eq(await enter(a.db, w.c, a.uid, 'u10801', '1111'), { ok: true, d: false }, `${k}번째로 맞게 들어오기`)
  eq(await admin('GET', `spent/${w.c}/${a.uid}`), null, '맞게 들어오면 한도 칸이 지워진다')
  const b = w.person('guesser')
  const plan = [...Array(7).fill('u10801'), ...Array(7).fill('u10802'), ...Array(6).fill('u10803')]
  for (const sid of plan) eq((await enter(b.db, w.c, b.uid, sid, '1234')).ok, false)
  eq((await admin('GET', `spent/${w.c}/${b.uid}`)).n, 20)
  eq(await enter(b.db, w.c, b.uid, 'u10801', '1111'), { ok: false, why: 'device' }, '틀린 시도 20번 뒤에는 맞는 핀도 이 기기에서는 안 된다')
  await deny(remove(ref(b.db, `spent/${w.c}/${b.uid}`)), '표 없이 내 한도 지우기')
  await deny(update(ref(b.db), { [`spent/${w.c}/${b.uid}`]: null, [`members/${w.c}/${b.uid}`]: { sid: 'u10801', at: serverTimestamp(), d: false } }), '답 없이 표를 꾸며 한도 지우기')
  checks += 3
})

test('지난 방: 그 반의 학생은 친구 필기와 반 명단을 읽는다. 열린 수업의 친구 필기는 못 읽는다. 다른 반 학생·게스트·핀 안 정한 학생은 못 읽는다. 학생은 지난 방에 쓰지 못한다', async () => {
  const w = await world()
  const r = await seedLesson(w.T, w.c, { open: false })
  const r2 = await seedLesson(w.T, w.c, { open: false })
  const A1 = w.person('a1')
  const A2 = w.person('a2')
  const D = w.person('d')
  const B = w.person('b')
  const G = w.person('g')
  await seedStudent(w.c, A1.uid, 'u10801')
  await seedStudent(w.c, A2.uid, 'u10802')
  await seedStudent(w.c, D.uid, 'u10803', { d: true })
  await seedStudent(w.c2, B.uid, 'u10901')
  await seedGuest(r, G.uid)
  await adminPatch({ [`ink/${r}/s/m1/p001/u10802/${ID(1)}`]: STROKE(), [`ink/${r}/s/m1/p001/g${G.uid}/${ID(2)}`]: STROKE() })
  const page = `ink/${r}/s/m1/p001`

  // 반 친구의 필기는 층(who) 하나씩 읽는다. 쪽 전체(게스트 층이 섞인다)와 게스트 층은 못 읽는다
  await allow(get(ref(A1.db, `${page}/u10802`)), '수업이 없을 때 지난 방의 친구 층')
  eq(Object.keys((await get(ref(A1.db, `${page}/u10802`))).val()).length, 1)
  await deny(get(ref(A1.db, page)), '학생이 쪽의 층 전체 읽기')
  await deny(get(ref(A1.db, `${page}/g${G.uid}`)), '학생이 지난 방의 게스트 층 읽기')
  await allow(get(ref(A1.db, `rosters/${w.c}`)), '반 명단 전체')
  eq(Object.keys((await get(ref(A1.db, `rosters/${w.c}`))).val()).length, 3)
  await deny(get(ref(A1.db, `ink/${r}/s`)), '학생 층의 부모 전체(쪽 단위로만 읽는다)')

  // 다른 방이 열려 있어도 이 방은 지난 방이다. 이 방이 열린 수업이면 친구 필기는 못 본다(자기 층은 본다)
  await admin('PUT', `now/${w.c}`, { room: r2, at: Date.now() })
  await allow(get(ref(A1.db, `${page}/u10802`)), '다른 방이 열려 있을 때 지난 방의 친구 필기')
  await admin('PUT', `now/${w.c}`, { room: r, at: Date.now() })
  await deny(get(ref(A1.db, page)), '열린 수업의 학생 층 전체')
  await deny(get(ref(A1.db, `${page}/u10802`)), '열린 수업의 친구 층')
  await allow(get(ref(A2.db, `${page}/u10802`)), '열린 수업의 자기 층')
  await allow(get(ref(w.t, page)), '선생님은 열린 수업도 읽는다')
  await admin('DELETE', `now/${w.c}`)

  await deny(get(ref(B.db, `${page}/u10802`)), '다른 반 학생이 학생 층 읽기')
  await deny(get(ref(B.db, `rosters/${w.c}`)), '다른 반 학생이 명단 읽기')
  await deny(get(ref(G.db, `${page}/u10802`)), '게스트가 남의 층 읽기')
  await deny(get(ref(G.db, page)), '게스트가 학생 층 전체 읽기')
  await deny(get(ref(D.db, `${page}/u10802`)), '핀을 정하지 않은 학생(d: true)이 학생 층 읽기')
  await deny(get(ref(D.db, `rosters/${w.c}`)), '핀을 정하지 않은 학생이 명단 읽기')
  await deny(get(ref(w.t2, page)), '다른 선생님이 학생 층 읽기')
  await deny(get(ref(w.t2, `${page}/u10802`)), '다른 선생님이 학생 층 하나 읽기')

  // 보기만: 학생은 지난 방(열린 수업이 아닌 방)에 어떤 필기도 쓰지 못한다
  await deny(set(ref(A1.db, `${page}/u10801/${ID(3)}`), STROKE()), '지난 방의 자기 층에 쓰기')
  await deny(set(ref(A1.db, `${page}/u10802/${ID(3)}`), STROKE()), '지난 방의 친구 층에 쓰기')
  await deny(remove(ref(A1.db, `${page}/u10802/${ID(1)}`)), '친구 선 지우기')
  await deny(set(ref(A1.db, `ink/${r}/t/m1/p001/${ID(3)}`), STROKE()), '선생님 층에 쓰기')
})

test('past 규칙: 반 주인이 자기 반의 자기 방에만 쓴다. 지우기는 반 주인. 읽기는 반 주인과 그 반의 학생', async () => {
  const w = await world()
  const r = await seedLesson(w.T, w.c, { open: false })
  const mineOther = await seedLesson(w.T, await seedClass(w.T, { o: 3 }), { open: false }) // 내 방이지만 다른 반의 방
  const theirs = await seedLesson(w.T2, w.c2, { open: false })
  const A1 = w.person('a1')
  const B = w.person('b')
  const X = w.person('x')
  await seedStudent(w.c, A1.uid, 'u10801')
  await seedStudent(w.c2, B.uid, 'u10901')
  const line = `past/${w.c}/${r}`

  await allow(set(ref(w.t, line), LINE), '반 주인이 자기 방의 줄 쓰기')
  await deny(set(ref(w.t2, line), LINE), '다른 선생님이 내 반의 줄 쓰기')
  await deny(set(ref(w.t2, `past/${w.c2}/${r}`), LINE), '다른 선생님이 자기 반에 내 방의 줄 쓰기')
  await deny(set(ref(w.t, `past/${w.c}/${theirs}`), LINE), '내 반에 남의 방 줄 쓰기')
  await deny(set(ref(w.t, `past/${w.c}/${mineOther}`), LINE), '내 방이지만 다른 반의 방')
  await deny(set(ref(w.t, `past/${w.c}/${roomCode()}`), LINE), '없는 방')
  await deny(set(ref(A1.db, line), LINE), '학생이 쓰기')
  await deny(set(ref(X.db, line), LINE), '낯선 사람이 쓰기')
  await deny(set(ref(w.t, line), 'x'.repeat(2001)), '2001자')
  await deny(set(ref(w.t, line), ''), '빈 글자열')
  await deny(set(ref(w.t, line), 5), '숫자')
  await deny(setWithPriority(ref(w.t, line), LINE, 'x'.repeat(100)), '우선순위')
  await deny(set(ref(w.t, `past/${w.c}`), { [r]: LINE }), '부모 통째로 쓰기')
  await deny(set(ref(w.t, `past/${w.c}/not-a-room`), LINE), '방 코드 모양')

  await allow(get(ref(w.t, `past/${w.c}`)), '반 주인 읽기')
  await allow(get(ref(A1.db, `past/${w.c}`)), '그 반의 학생 읽기')
  await deny(get(ref(B.db, `past/${w.c}`)), '다른 반 학생 읽기')
  await deny(get(ref(w.t2, `past/${w.c}`)), '다른 선생님 읽기')
  await deny(get(ref(X.db, `past/${w.c}`)), '낯선 사람 읽기')

  await deny(remove(ref(w.t2, line)), '다른 선생님이 줄 지우기')
  await deny(remove(ref(A1.db, line)), '학생이 줄 지우기')
  await allow(remove(ref(w.t, line)), '반 주인이 줄 지우기')
  // 방이 이미 지워진 줄(남은 찌꺼기)도 반 주인은 지운다
  await adminPatch({ [`past/${w.c}/${roomCode()}`]: LINE, [line]: LINE })
  const orphan = Object.keys(await admin('GET', `past/${w.c}`)).find((key) => key !== r)
  await allow(remove(ref(w.t, `past/${w.c}/${orphan}`)), '방이 없는 줄 지우기')
  await deny(remove(ref(w.t2, `past/${w.c}`)), '다른 선생님이 통째로 지우기')
  await allow(remove(ref(w.t, `past/${w.c}`)), '반 주인이 통째로 지우기')
})

test('열기·끝내기·지우기가 past를 정리한다: 처음 열 때 at, 이어서 열면 그대로, 끝낼 때 end, 방·반을 지우면 함께', async () => {
  const w = await world()
  const A1 = w.person('a1')
  const near = (ms) => Math.abs(ms - Date.now()) < 10000
  const read = async (room) => parsePast(await admin('GET', `past/${w.c}/${room}`))

  // 빈 수업: 새 방을 열면 "수업" 한 줄
  const { room } = await openLesson(w.t, w.T, w.c)
  const opened = await read(room)
  eq([opened.title, opened.no, opened.end, opened.topic], ['수업', null, null, ''])
  assert.ok(near(opened.at))
  await endLesson(w.t, w.c, room)
  const ended = await read(room)
  eq(ended.at, opened.at)
  assert.ok(near(ended.end) && ended.end >= ended.at)
  // 이어서 열면 줄은 그대로(끝낸 시각도 남는다). 다시 끝내면 끝낸 시각만 바뀐다
  await openLesson(w.t, w.T, w.c, room)
  eq(await read(room), ended)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await endLesson(w.t, w.c, room)
  const again = await read(room)
  eq(again.at, opened.at)
  assert.ok(again.end > ended.end)
  checks += 6

  // 차시 수업: 수업 정보로 한 줄
  const info = formatInfo({ title: '조선의 건국', no: 31, topic: '건국 과정', notice: '', at: Date.now() + 3600e3 })
  const designed = (await openLesson(w.t, w.T, w.c, undefined, { info, started: false })).room
  eq(await read(designed).then(({ title, no, topic, end }) => ({ title, no, topic, end })), { title: '조선의 건국', no: 31, topic: '건국 과정', end: null })
  // 학생은 목록을 새것부터 받는다
  await seedStudent(w.c, A1.uid, 'u10801')
  const lists = []
  const stop = watchPast(A1.db, w.c, (list) => lists.push(list))
  await until(() => lists.length > 0, '학생의 지난 수업 목록')
  eq(lists.at(-1).map((item) => item.room), [designed, room])
  stop()
  await endLesson(w.t, w.c, designed)

  // 이 기능 전에 연 방: 이어서 열 때, 끝낼 때 방에 남은 것으로 채운다
  const old = await seedLesson(w.T, w.c, { open: false })
  await openLesson(w.t, w.T, w.c, old)
  eq((await read(old)).title, '수업')
  const oldOpen = await seedLesson(w.T, w.c, { open: false })
  await admin('PUT', `meta/${oldOpen}/info`, formatInfo({ title: '고려', no: 7, topic: '', notice: '', at: 1 }))
  await endLesson(w.t, w.c, old)
  await admin('PUT', `now/${w.c}`, { room: oldOpen, at: Date.now() })
  await endLesson(w.t, w.c, oldOpen)
  const filled = await read(oldOpen)
  eq([filled.title, filled.no], ['고려', 7])
  assert.ok(near(filled.end))
  checks += 4

  // 방 지우기: 열린 방도 닫힌 방도 줄을 함께 지운다
  await deleteRoom(w.t, w.T, room)
  eq(await admin('GET', `past/${w.c}/${room}`), null)
  await openLesson(w.t, w.T, w.c, designed)
  await deleteRoom(w.t, w.T, designed)
  eq([await admin('GET', `past/${w.c}/${designed}`), await admin('GET', `now/${w.c}`)], [null, null])
  // 반 지우기: past/{반} 통째로
  assert.ok(await admin('GET', `past/${w.c}`))
  await deleteClass(w.t, w.T, w.c)
  eq(await admin('GET', `past/${w.c}`), null)
  checks += 3
})

test('반 만들기의 찌꺼기 목록에 past가 있다', async () => {
  const w = await world()
  const made = await createClass(w.t, w.T, { name: '1학년 1반', p: '101', o: 1 })
  assert.ok(made)
  const id = classCode()
  await admin('PUT', `past/${id}/${roomCode()}`, LINE)
  await deny(set(ref(w.t, `classes/${id}`), { owner: w.T, name: '찌꺼기', p: '', o: 1 }), 'past가 남은 반 ID로 만들기')
  await admin('DELETE', `past/${id}`)
  await allow(set(ref(w.t, `classes/${id}`), { owner: w.T, name: '깨끗', p: '', o: 1 }), '찌꺼기가 없으면 만든다')
  await admin('DELETE', `classes/${id}`)
})

test('backfillPast: 이 기능 전에 연 방(차시 수업, 빈 수업)을 한 줄씩 채운다. 있는 줄과 다른 반의 방은 건드리지 않는다', async () => {
  const w = await world()
  const withInfo = await seedLesson(w.T, w.c, { open: false })
  const blank = await seedLesson(w.T, w.c, { open: false })
  const has = await seedLesson(w.T, w.c, { open: false })
  const elsewhere = await seedLesson(w.T, await seedClass(w.T, { o: 4 }), { open: false })
  const kept = formatPast({ title: '그대로', at: 5, end: 6 })
  await adminPatch({
    [`meta/${withInfo}/info`]: formatInfo({ title: '삼국의 성립', no: 3, topic: '고대 국가', notice: '', at: 1 }),
    [`past/${w.c}/${has}`]: kept,
    [`mine/${w.T}/rooms/${roomCode()}`]: { class: w.c, created: 1 }, // 방은 지워지고 목록만 남은 것: 건너뛴다
  })
  eq(await backfillPast(w.t, w.T, w.c), 2)
  const created = await admin('GET', `rooms/${withInfo}/created`)
  eq(parsePast(await admin('GET', `past/${w.c}/${withInfo}`)), { title: '삼국의 성립', no: 3, at: created, end: null, topic: '고대 국가' })
  eq(parsePast(await admin('GET', `past/${w.c}/${blank}`)).title, '수업')
  eq(await admin('GET', `past/${w.c}/${has}`), kept)
  eq(await admin('GET', `past/${w.c}/${elsewhere}`), null)
  eq(Object.keys(await admin('GET', `past/${w.c}`)).length, 3)
  eq(await backfillPast(w.t, w.T, w.c), 0, '두 번째에는 쓸 것이 없다')
  eq(await backfillPast(w.t2, w.T2, w.c), 0, '남의 반')
  checks += 7
})
