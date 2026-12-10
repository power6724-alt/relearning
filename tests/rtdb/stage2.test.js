// 수업 관리(2단계) 규칙 시험 (docs/board-design.md 21.3, 21.4). 진짜 규칙이 걸린 에뮬레이터에서
// 접속 기록의 "보는 곳"(v)과 첨삭 층(ink/{방}/f)의 쓰기·읽기를 확인한다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, ref, serverTimestamp, set, setWithPriority } from 'firebase/database'
import { ID, STROKE, admin, adminPatch, client, closeAll, requireEmulator, seedClass, seedGuest, seedLesson, seedStudent, uidOf } from './kit.js'

await requireEmulator()
let checks = 0
after(async () => {
  await closeAll()
  console.log(`stage2: 확인 ${checks}건`)
})

const allow = async (promise, what) => {
  await assert.doesNotReject(promise, `허용되어야 함: ${what}`)
  checks++
}
const deny = async (promise, what) => {
  await assert.rejects(promise, /permission.denied/i, `거절되어야 함: ${what}`)
  checks++
}

// 교사 T(반 c: 학생 u10801 A1, u10802 A2), 다른 교사 T2. 열린 수업 r, 게스트 G
async function world({ open = true } = {}) {
  const T = uidOf('t')
  const T2 = uidOf('t2')
  await adminPatch({ [`teachers/${T}`]: true, [`teachers/${T2}`]: true })
  const c = await seedClass(T)
  const r = await seedLesson(T, c, { open })
  const person = (name) => {
    const uid = uidOf(name)
    return { uid, db: client(uid) }
  }
  const A1 = person('a1')
  const A2 = person('a2')
  const G = person('g')
  await seedStudent(c, A1.uid, 'u10801')
  await seedStudent(c, A2.uid, 'u10802')
  await seedGuest(r, G.uid)
  return { T, T2, c, r, t: client(T), t2: client(T2), A1, A2, G, person }
}

const beat = (extra = {}) => ({ at: serverTimestamp(), away: false, ...extra })

test('접속 기록의 v: 모양이 맞으면 받고 틀리면 거절. v 없이도 된다. 남의 접속 기록은 못 쓴다', async () => {
  const w = await world()
  const mine = (p) => ref(p.db, `presence/${w.r}/u10801/${p.uid}`)
  await allow(set(mine(w.A1), beat({ v: 'm2-p003' })), 'v = m2-p003')
  await allow(set(mine(w.A1), beat({ v: 'm1234-p999' })), 'v = m1234-p999')
  assert.equal((await admin('GET', `presence/${w.r}/u10801/${w.A1.uid}`)).v, 'm1234-p999')
  await allow(set(mine(w.A1), beat()), 'v 없이 (옛 화면)')
  for (const bad of ['m2-p03', 'm12345-p001', 'm2p003', 'm2/p003', 'x', '', 'm2-p003 ']) await deny(set(mine(w.A1), beat({ v: bad })), `v = "${bad}"`)
  await deny(set(mine(w.A1), beat({ v: 2 })), 'v가 숫자')
  // v만 따로 쓰기: 기록이 있으면 at·away가 남아 있어 된다(away만 쓰는 것과 같다). 기록이 없으면 거절
  await allow(set(ref(w.A1.db, `presence/${w.r}/u10801/${w.A1.uid}/v`), 'm2-p004'), '기록이 있을 때 v만 따로')
  await admin('DELETE', `presence/${w.r}/u10801/${w.A1.uid}`)
  await deny(set(ref(w.A1.db, `presence/${w.r}/u10801/${w.A1.uid}/v`), 'm2-p003'), '기록이 없을 때 v만 따로 (at·away 없이)')
  await deny(setWithPriority(ref(w.A1.db, `presence/${w.r}/u10801/${w.A1.uid}/v`), 'm2-p003', 'x'.repeat(100)), 'v에 우선순위')
  await deny(set(mine(w.A1), { away: false, v: 'm2-p003' }), 'at 없이')
  await deny(set(mine(w.A1), { at: serverTimestamp(), v: 'm2-p003' }), 'away 없이')
  await deny(set(ref(w.A1.db, `presence/${w.r}/u10802/${w.A1.uid}`), beat({ v: 'm1-p001' })), '남의 학생 키로')
  await deny(set(ref(w.A1.db, `presence/${w.r}/u10801/${w.A2.uid}`), beat({ v: 'm1-p001' })), '남의 번호 칸에')
  // 게스트도 v를 쓴다
  await allow(set(ref(w.G.db, `presence/${w.r}/g${w.G.uid}/${w.G.uid}`), beat({ v: 'm1-p001' })), '게스트의 v')
  // 선생님이 읽는다
  const all = (await get(ref(w.t, `presence/${w.r}`))).val()
  assert.equal(all[`g${w.G.uid}`][w.G.uid].v, 'm1-p001')
  checks++
})

test('첨삭 층 쓰기: 방 주인만. 학생 본인·반 친구·게스트·다른 교사는 못 쓴다. 키와 값의 모양을 본다', async () => {
  const w = await world()
  const at = (db, who = 'u10801', id = ID(1), page = 'p001', mat = 'm1') => ref(db, `ink/${w.r}/f/${mat}/${page}/${who}/${id}`)
  await allow(set(at(w.t), STROKE()), '방 주인이 학생 층에 첨삭')
  await allow(set(at(w.t, `g${w.G.uid}`, ID(2)), STROKE()), '방 주인이 게스트에게 첨삭')
  await allow(set(at(w.t, 'u10801', ID(3)), 'O1{"t":"x"}'), '방 주인의 텍스트·메모')
  await allow(set(at(w.t, 'u10801', ID(1)), null), '방 주인이 지우기')
  await deny(set(at(w.A1.db, 'u10801', ID(4)), STROKE()), '학생 본인')
  await deny(set(at(w.A1.db, 'u10801', ID(3)), null), '학생 본인이 첨삭 지우기')
  await deny(set(at(w.A2.db, 'u10801', ID(5)), STROKE()), '반 친구')
  await deny(set(at(w.G.db, `g${w.G.uid}`, ID(6)), STROKE()), '게스트 본인')
  await deny(set(at(w.t2, 'u10801', ID(7)), STROKE()), '다른 교사')
  await deny(set(ref(w.t, `ink/${w.r}/f/m1/p001/u10801`), null), '학생 하나의 첨삭을 통째로 (부모에는 쓰기가 없다)')
  // 키와 값
  await deny(set(at(w.t, 'u10801', ID(8), 'p1'), STROKE()), '쪽 키 모양')
  await deny(set(at(w.t, 'u10801', ID(8), 'p001', 'x1'), STROKE()), '자료 키 모양')
  await deny(set(at(w.t, 'zz', ID(8)), STROKE()), 'who 모양')
  await deny(set(at(w.t, 'u12', ID(8)), STROKE()), 'who 학생 키가 너무 짧다')
  await deny(set(at(w.t, 'u10801', 'short'), STROKE()), 'ID 모양')
  await deny(set(at(w.t, 'u10801', ID(8)), 'hello'), '선 글자열이 아니다')
  await deny(set(at(w.t, 'u10801', ID(8)), 42), '숫자 값')
  await deny(set(at(w.t, 'u10801', ID(8)), `1p------0-${'A'.repeat(4000)}`), '4000자 넘는 값')
  await deny(setWithPriority(at(w.t, 'u10801', ID(8)), STROKE(), 'x'.repeat(100)), '우선순위')
  const left = await admin('GET', `ink/${w.r}/f/m1/p001`)
  assert.deepEqual(Object.keys(left).sort(), [`g${w.G.uid}`, 'u10801'].sort())
  checks++
})

test('첨삭 층 읽기: 수업 중에는 본인·주인만. 쪽 전체는 주인만. 지난 방에서는 반 친구가 학생 키 층만 읽는다', async () => {
  const w = await world()
  await adminPatch({ [`ink/${w.r}/f/m1/p001/u10801/${ID(1)}`]: STROKE(), [`ink/${w.r}/f/m1/p001/g${w.G.uid}/${ID(2)}`]: STROKE() })
  const layer = (db, who) => get(ref(db, `ink/${w.r}/f/m1/p001/${who}`))
  await allow(layer(w.A1.db, 'u10801'), '학생 본인이 수업 중에')
  assert.equal(Object.keys((await layer(w.A1.db, 'u10801')).val()).length, 1)
  await allow(layer(w.G.db, `g${w.G.uid}`), '게스트 본인')
  await allow(layer(w.t, 'u10801'), '방 주인이 학생 하나')
  await deny(layer(w.A2.db, 'u10801'), '반 친구가 수업 중에')
  await deny(layer(w.G.db, 'u10801'), '게스트가 학생의 첨삭')
  await deny(layer(w.A1.db, `g${w.G.uid}`), '학생이 게스트의 첨삭')
  await deny(layer(w.t2, 'u10801'), '다른 교사')
  // 쪽 전체(모니터링)는 주인만
  await allow(get(ref(w.t, `ink/${w.r}/f/m1/p001`)), '방 주인이 쪽 전체')
  await deny(get(ref(w.A1.db, `ink/${w.r}/f/m1/p001`)), '학생이 쪽 전체')
  await deny(get(ref(w.G.db, `ink/${w.r}/f/m1/p001`)), '게스트가 쪽 전체')
  await deny(get(ref(w.A1.db, `ink/${w.r}/f`)), '학생이 첨삭 층 전체')

  // 수업이 끝난 방(지난 방): 반 친구가 학생 키 층을 읽는다. 게스트 층과 쪽 전체는 못 읽는다
  await admin('DELETE', `now/${w.c}`)
  await allow(layer(w.A2.db, 'u10801'), '지난 방에서 반 친구의 첨삭')
  await deny(layer(w.A2.db, `g${w.G.uid}`), '지난 방에서 게스트의 첨삭')
  await deny(get(ref(w.A2.db, `ink/${w.r}/f/m1/p001`)), '지난 방에서 학생이 쪽 전체')
  // 다른 반 학생은 못 읽는다
  const c2 = await seedClass(w.T2, { o: 9, p: '109', students: { u10901: '학생91' } })
  const B = w.person('b')
  await seedStudent(c2, B.uid, 'u10901')
  await deny(layer(B.db, 'u10801'), '다른 반 학생')
})

test('방을 지우면 첨삭 층도 함께 지워진다(ink/{방} 통째로)', async () => {
  const w = await world({ open: false })
  await adminPatch({ [`ink/${w.r}/f/m1/p001/u10801/${ID(1)}`]: STROKE() })
  await allow(set(ref(w.t, `ink/${w.r}`), null), '방 주인이 ink/{방} 통째로 지우기')
  assert.equal(await admin('GET', `ink/${w.r}`), null)
  await deny(set(ref(w.A1.db, `ink/${w.r}`), null), '학생이 ink/{방} 지우기')
})

test('학생·게스트는 자기 첨삭 층에 있는 ID로 자기 층에 쓰지 못한다(첨삭을 가리지 못하게). 새 ID와 지우기는 된다', async () => {
  const w = await world()
  const fid = ID(1)
  const gid = ID(2)
  await adminPatch({ [`ink/${w.r}/f/m1/p001/u10801/${fid}`]: STROKE(), [`ink/${w.r}/f/m1/p001/g${w.G.uid}/${gid}`]: STROKE() })
  const own = (p, who, id, page = 'p001') => ref(p.db, `ink/${w.r}/s/m1/${page}/${who}/${id}`)
  await deny(set(own(w.A1, 'u10801', fid), STROKE('BB')), '학생이 첨삭 선의 ID로 쓰기')
  await deny(set(own(w.G, `g${w.G.uid}`, gid), STROKE('BB')), '게스트가 첨삭 선의 ID로 쓰기')
  await allow(set(own(w.A1, 'u10801', ID(3)), STROKE()), '학생이 새 ID로 쓰기')
  await allow(set(own(w.G, `g${w.G.uid}`, ID(4)), STROKE()), '게스트가 새 ID로 쓰기')
  await allow(set(own(w.A2, 'u10802', fid), STROKE()), '다른 학생의 첨삭 ID는 상관없다 (내 첨삭 층에 없다)')
  await allow(set(own(w.A1, 'u10801', fid, 'p002'), STROKE()), '다른 쪽이면 상관없다')
  await allow(set(own(w.A1, 'u10801', ID(3)), null), '자기 선 지우기')
  // 첨삭보다 먼저 있던 같은 ID의 자기 선도 지울 수 있다
  await admin('PUT', `ink/${w.r}/s/m1/p001/u10801/${fid}`, STROKE())
  await allow(set(own(w.A1, 'u10801', fid), null), '같은 ID의 자기 선 지우기')
  assert.equal(await admin('GET', `ink/${w.r}/f/m1/p001/u10801/${fid}`), STROKE(), '첨삭은 그대로')
})

test('이미지(25장): 그림 물건은 선생님 층에만. 학생·게스트는 자기 층에 글은 써도 그림은 못 넣는다', async () => {
  const w = await world()
  const { encodeObject } = await import('../../src/board/objects/objectCodec.js')
  const image = encodeObject({ type: 'image', x: 1, y: 1, w: 10, h: 10, rot: 0, file: `${'A'.repeat(40)}/${'b'.repeat(33)}`, bytes: 10 })
  const memo = encodeObject({ type: 'memo', x: 1, y: 1, w: 200, h: 200, color: '#FFF4B8', text: '"k":"i"' })
  await allow(set(ref(w.t, `ink/${w.r}/t/m1/p001/${ID(61)}`), image), '선생님의 그림')
  for (const [name, db, who] of [['학생', w.A1.db, 'u10801'], ['게스트', w.G.db, `g${w.G.uid}`]]) {
    await allow(set(ref(db, `ink/${w.r}/s/m1/p001/${who}/${ID(62)}`), memo), `${name}의 메모 (글에 같은 글자가 있어도)`)
    await deny(set(ref(db, `ink/${w.r}/s/m1/p001/${who}/${ID(63)}`), image), `${name}의 그림`)
    await deny(set(ref(db, `ink/${w.r}/t/m1/p001/${ID(64)}`), image), `${name}이 선생님 층에 그림`)
  }
})
