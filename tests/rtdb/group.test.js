// 모둠 수업(3단계) 규칙과 src/lib/groups.js 시험 (docs/board-design.md 22.3 ~ 22.5). 진짜 규칙이 걸린 에뮬레이터에서
// group·gink·gcur·teams·live/{방}/group의 쓰기·읽기와, 시작·종료·공유·이어하기가 남기는 값을 확인한다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, goOffline, goOnline, onDisconnect, ref, serverTimestamp, set, setWithPriority, update } from 'firebase/database'
import { ID, STROKE, admin, adminPatch, client, closeAll, requireEmulator, seedClass, seedGuest, seedLesson, seedStudent, uidOf, until } from './kit.js'
import {
  EXTRA_BOARD,
  addExtraBoard,
  deleteTeam,
  endActivity,
  leadControl,
  markAuthor,
  refreshActivity,
  saveActivity,
  saveTeam,
  setPause,
  setShareInk,
  shareGroup,
  startActivity,
  stopShare,
  watchActivity,
  watchTeams,
} from '../../src/lib/groups.js'
import { deleteRoom, endLesson } from '../../src/lib/rooms.js'
import { deleteClass } from '../../src/lib/classes.js'

await requireEmulator()
let checks = 0
after(async () => {
  await closeAll()
  console.log(`group: 확인 ${checks}건`)
})

const allow = async (promise, what) => {
  await assert.doesNotReject(promise, `허용되어야 함: ${what}`)
  checks++
}
const deny = async (promise, what) => {
  await assert.rejects(promise, /permission.denied/i, `거절되어야 함: ${what}`)
  checks++
}

const CFG = JSON.stringify({ t: '주제', n: 2, mode: 'random', bm: 'one' })
const WB = '{"k":"w","t":"화이트보드","o":1}'

// 교사 T(반 c: u10801 A1·u10802 A2 → 1모둠, u10803 A3 → 2모둠), 게스트 G(1모둠), 다른 교사 T2와 그 반 학생 B.
// 열린 수업 r, 모둠 수업 m5가 진행 중(state: run)
async function world({ open = true, state = 'run', extra = {} } = {}) {
  const T = uidOf('t')
  const T2 = uidOf('t2')
  await adminPatch({ [`teachers/${T}`]: true, [`teachers/${T2}`]: true })
  const c = await seedClass(T, { students: { u10801: '학생01', u10802: '학생02', u10803: '학생03' } })
  const r = await seedLesson(T, c, { open })
  const person = (name) => {
    const uid = uidOf(name)
    return { uid, db: client(uid) }
  }
  const A1 = person('a1')
  const A2 = person('a2')
  const A3 = person('a3')
  const G = person('g')
  const B = person('b')
  await seedStudent(c, A1.uid, 'u10801')
  await seedStudent(c, A2.uid, 'u10802')
  await seedStudent(c, A3.uid, 'u10803')
  await seedGuest(r, G.uid)
  const c2 = await seedClass(T2, { o: 9, p: '109', students: { u10901: '학생91' } })
  await seedStudent(c2, B.uid, 'u10901')
  const gw = `g${G.uid}`
  const until12 = Date.now() + 12 * 3600e3
  await admin('PUT', `group/${r}/m5`, {
    cfg: CFG,
    state,
    who: { u10801: 'g01', u10802: 'g01', u10803: 'g02', [gw]: 'g01' },
    live: { g01: { follow: false, allowInk: true, until: until12 }, g02: { follow: false, allowInk: true, until: until12 } },
    mats: { g01: { m1: WB }, g02: { m1: WB } },
    ...extra,
  })
  return { T, T2, c, c2, r, t: client(T), t2: client(T2), A1, A2, A3, G, B, gw, person }
}

const ink = (db, w, g, who, id = ID(1), page = 'p001', mat = 'm1') => ref(db, `gink/${w.r}/m5/${g}/${mat}/${page}/${who}/${id}`)
const inkOf = (db, w, g) => get(ref(db, `gink/${w.r}/m5/${g}`))

test('모둠 판 필기: 모둠원은 자기 층에만 쓰고 지운다. 남의 층·다른 모둠은 못 쓰고 못 읽는다. 선생님은 누구의 층이든 쓴다', async () => {
  const w = await world()
  await allow(set(ink(w.A1.db, w, 'g01', 'u10801'), STROKE()), '모둠원이 자기 층에')
  await allow(set(ink(w.A1.db, w, 'g01', 'u10801', ID(2), 'p002'), 'O1{"t":"x"}'), '다른 쪽, 물건')
  await deny(set(ink(w.A1.db, w, 'g01', 'u10801', ID(20), 'p001', 'm9'), STROKE()), '그 모둠 판에 없는 자료')
  await allow(set(ink(w.t, w, 'g01', 't', ID(21), 'p001', 'm9'), STROKE()), '선생님은 자료 목록과 상관없다')
  await allow(set(ink(w.G.db, w, 'g01', w.gw, ID(3)), STROKE()), '게스트 모둠원이 자기 층에')
  await allow(inkOf(w.A2.db, w, 'g01'), '같은 모둠원이 모둠 판 전체를 읽는다')
  assert.deepEqual(Object.keys((await inkOf(w.A2.db, w, 'g01')).val().m1.p001).sort(), [w.gw, 'u10801'].sort())
  await allow(inkOf(w.G.db, w, 'g01'), '게스트 모둠원이 읽는다')
  await deny(set(ink(w.A2.db, w, 'g01', 'u10801', ID(4)), STROKE()), '남의 층에 쓰기')
  await deny(set(ink(w.A2.db, w, 'g01', 'u10801'), null), '남의 층에서 지우기')
  await deny(set(ink(w.A1.db, w, 'g01', w.gw, ID(3)), null), '학생이 게스트 층에서 지우기')
  await deny(set(ink(w.A3.db, w, 'g01', 'u10803'), STROKE()), '다른 모둠의 판에 자기 층으로')
  await deny(set(ink(w.A1.db, w, 'g02', 'u10801'), STROKE()), '내 모둠이 아닌 판에')
  await deny(inkOf(w.A3.db, w, 'g01'), '다른 모둠이 읽기')
  await deny(inkOf(w.B.db, w, 'g01'), '다른 반 학생이 읽기')
  await deny(inkOf(w.t2, w, 'g01'), '다른 교사가 읽기')
  await deny(get(ref(w.A1.db, `gink/${w.r}/m5`)), '학생이 모든 모둠을 한꺼번에')
  await allow(set(ink(w.A1.db, w, 'g01', 'u10801'), null), '모둠원이 자기 선 지우기')
  // 선생님: 학생 층에서 지우기, 학생 층에 쓰기, 선생님 층('t')
  await admin('PUT', `gink/${w.r}/m5/g02/m1/p001/u10803/${ID(5)}`, STROKE())
  await allow(set(ink(w.t, w, 'g02', 'u10803', ID(5)), null), '선생님이 학생 글씨를 지운다')
  await allow(set(ink(w.t, w, 'g01', 't', ID(6)), STROKE()), '선생님 층에 쓰기')
  await allow(set(ink(w.t, w, 'g02', 'u10803', ID(7)), STROKE()), '선생님이 학생 층에 쓰기(되돌리기)')
  for (const g of ['g01', 'g02']) await allow(inkOf(w.t, w, g), `선생님이 ${g}를 읽는다 (모니터링은 모둠마다 듣는다)`)
  await deny(set(ink(w.A1.db, w, 'g01', 't', ID(8)), STROKE()), '학생이 선생님 층에')
  await deny(set(ink(w.t2, w, 'g01', 't', ID(8)), STROKE()), '다른 교사')
  // 키와 값의 모양
  await deny(set(ink(w.t, w, 'g1', 't', ID(9)), STROKE()), '모둠 키 모양')
  await deny(set(ink(w.t, w, 'g01', 'zz', ID(9)), STROKE()), '사람 키 모양')
  await deny(set(ink(w.t, w, 'g01', 't', ID(9), 'p1'), STROKE()), '쪽 키 모양')
  await deny(set(ink(w.t, w, 'g01', 't', ID(9), 'p001', 'x1'), STROKE()), '판 자료 키 모양')
  await deny(set(ink(w.t, w, 'g01', 't', ID(9)), 'hello'), '선 글자열이 아니다')
  await deny(set(ink(w.t, w, 'g01', 't', 'short'), STROKE()), 'ID 모양')
  await deny(setWithPriority(ink(w.t, w, 'g01', 't', ID(9)), STROKE(), 'x'.repeat(50)), '우선순위')
  await deny(set(ref(w.t, `gink/${w.r}/x5/g01/m1/p001/t/${ID(9)}`), STROKE()), '모둠 수업 키 모양')
})

test('모둠 판 쓰기 조건: 진행 중이 아니면, 쓰기 멈춤이면, 끝난 수업이면 학생은 못 쓴다 (게스트는 열린 수업과 상관없다)', async () => {
  const w = await world({ state: 'ready' })
  await deny(set(ink(w.A1.db, w, 'g01', 'u10801'), STROKE()), '시작 전')
  await admin('PUT', `group/${w.r}/m5/state`, 'done')
  await deny(set(ink(w.A1.db, w, 'g01', 'u10801'), STROKE()), '종료 뒤')
  await admin('PUT', `group/${w.r}/m5/state`, 'run')
  await allow(set(ink(w.A1.db, w, 'g01', 'u10801'), STROKE()), '진행 중')
  await admin('PUT', `group/${w.r}/m5/live/g01/allowInk`, false)
  await deny(set(ink(w.A1.db, w, 'g01', 'u10801', ID(2)), STROKE()), '쓰기 멈춤')
  await deny(set(ink(w.A1.db, w, 'g01', 'u10801'), null), '쓰기 멈춤 중 지우기')
  await deny(set(ink(w.G.db, w, 'g01', w.gw, ID(2)), STROKE()), '쓰기 멈춤 중 게스트')
  await allow(set(ink(w.A3.db, w, 'g02', 'u10803'), STROKE()), '다른 모둠은 멈추지 않았다')
  await admin('PUT', `group/${w.r}/m5/live/g01/allowInk`, true)
  await admin('DELETE', `now/${w.c}`)
  await deny(set(ink(w.A1.db, w, 'g01', 'u10801', ID(3)), STROKE()), '끝난 수업(열린 수업이 아님)의 학생')
  await allow(set(ink(w.G.db, w, 'g01', w.gw, ID(3)), STROKE()), '게스트는 열린 수업 표시와 상관없다(s 층과 같다)')
  // 학생 쓰기 마감(until)이 지났거나 없으면 학생·게스트는 못 쓴다. 선생님은 상관없다
  await admin('PUT', `now/${w.c}`, { room: w.r, at: Date.now() })
  await admin('PUT', `group/${w.r}/m5/live/g01/until`, Date.now() - 1000)
  await deny(set(ink(w.A1.db, w, 'g01', 'u10801', ID(4)), STROKE()), 'until이 지난 학생')
  await deny(set(ink(w.G.db, w, 'g01', w.gw, ID(4)), STROKE()), 'until이 지난 게스트')
  await allow(set(ink(w.t, w, 'g01', 'u10801', ID(4)), STROKE()), 'until이 지나도 선생님')
  await admin('DELETE', `group/${w.r}/m5/live/g01/until`)
  await deny(set(ink(w.A1.db, w, 'g01', 'u10801', ID(5)), STROKE()), 'until이 없는 학생')
  await admin('PUT', `group/${w.r}/m5/live/g01/until`, Date.now() + 3600e3)
  await allow(set(ink(w.A1.db, w, 'g01', 'u10801', ID(5)), STROKE()), 'until 전의 학생')
})

test('공유 중: 방에 들어온 사람 모두가 그 모둠 판을 읽고, 학생 드로잉 허용일 때만 자기 층에 쓴다', async () => {
  const w = await world({ state: 'done', extra: { share: 'g01' } })
  await allow(inkOf(w.A3.db, w, 'g01'), '다른 모둠 학생이 공유된 판을 읽는다')
  await allow(inkOf(w.G.db, w, 'g01'), '게스트')
  await deny(inkOf(w.A1.db, w, 'g02'), '공유하지 않은 모둠은 그대로 (모둠원 아님)')
  await deny(inkOf(w.B.db, w, 'g01'), '다른 반 학생')
  await deny(set(ink(w.A3.db, w, 'g01', 'u10803'), STROKE()), '학생 드로잉 허용 전')
  await admin('PUT', `group/${w.r}/m5/shareInk`, true)
  await allow(set(ink(w.A3.db, w, 'g01', 'u10803'), STROKE()), '학생 드로잉 허용: 다른 모둠 학생이 자기 층에')
  await allow(set(ink(w.A1.db, w, 'g01', 'u10801'), STROKE()), '학생 드로잉 허용: 모둠원')
  await deny(set(ink(w.A3.db, w, 'g01', 'u10801', ID(2)), STROKE()), '학생 드로잉 허용이어도 남의 층은 안 된다')
  await deny(set(ink(w.A3.db, w, 'g02', 'u10803', ID(2)), STROKE()), '공유하지 않은 자기 모둠 판(종료 상태)')
  await allow(get(ref(w.A3.db, `gcur/${w.r}/m5/g01`)), '공유 중에는 커서도 읽는다')
})

test('authors: 본인이 자기 모둠에(또는 공유 중인 모둠에) true로만 올린다. 남·다른 모둠·지우기는 안 된다', async () => {
  const w = await world()
  const at = (db, g, who) => ref(db, `group/${w.r}/m5/authors/${g}/${who}`)
  await allow(set(at(w.A1.db, 'g01', 'u10801'), true), '모둠원 본인')
  await allow(set(at(w.A1.db, 'g01', 'u10801'), true), '두 번째도 된다')
  await allow(set(at(w.G.db, 'g01', w.gw), true), '게스트 본인')
  await deny(set(at(w.A1.db, 'g01', 'u10802'), true), '남을 올리기')
  await deny(set(at(w.A1.db, 'g02', 'u10801'), true), '다른 모둠에')
  await deny(set(at(w.A1.db, 'g01', 'u10801'), 'yes'), 'true가 아닌 값')
  await deny(set(at(w.A1.db, 'g01', 'u10801'), null), '학생이 지우기')
  await deny(set(at(w.A1.db, 'g01', 't'), true), '학생이 선생님을')
  await allow(set(at(w.t, 'g01', 't'), true), '선생님이 자기를')
  await allow(set(at(w.t, 'g01', 'u10801'), null), '선생님은 지운다')
  await deny(set(at(w.t, 'g01', 'zz'), true), '사람 키 모양')
  await admin('PATCH', `group/${w.r}/m5`, { state: 'done', share: 'g02' })
  await allow(set(at(w.A1.db, 'g02', 'u10801'), true), '공유 중인 모둠에는 누구나 자기를')
  await deny(set(at(w.B.db, 'g02', 'u10901'), true), '다른 반 학생')
})

test('m2: 모둠원이 진행 중에 아직 없을 때만 화이트보드 줄 하나를 더한다', async () => {
  const w = await world()
  const m2 = (db, g = 'g01') => ref(db, `group/${w.r}/m5/mats/${g}/m2`)
  const BOARD = '{"k":"w","t":"화이트보드 2","o":2}'
  await deny(set(m2(w.A1.db), '{"k":"p","t":"x","n":1,"o":2}'), '화이트보드가 아닌 줄')
  await deny(set(m2(w.A1.db), `{"k":"w","t":"${'가'.repeat(200)}","o":2}`), '200자 넘는 줄')
  await deny(set(m2(w.A1.db), '{"k":"w","t":"x","o":2}'), '정해진 줄이 아닌 화이트보드')
  await deny(set(m2(w.A1.db), '{"k":"w","k":"y","t":"x","u":"https://youtu.be/abcdefghijk","o":2}'), '같은 키를 두 번 써서 다른 종류로')
  assert.equal(BOARD, EXTRA_BOARD, 'groups.js의 줄과 같다')
  await deny(set(m2(w.A3.db), BOARD), '다른 모둠 학생')
  await deny(set(ref(w.A1.db, `group/${w.r}/m5/mats/g01/m3`), BOARD), 'm2가 아닌 자리')
  await allow(set(m2(w.A1.db), BOARD), '모둠원')
  await deny(set(m2(w.A2.db), BOARD), '이미 있을 때')
  await deny(set(m2(w.A1.db), null), '모둠원이 지우기')
  await admin('DELETE', `group/${w.r}/m5/mats/g01/m2`)
  await admin('PUT', `group/${w.r}/m5/state`, 'done')
  await deny(set(m2(w.A1.db), BOARD), '종료 뒤')
  await allow(set(m2(w.t, 'g02'), BOARD), '선생님은 언제나')
})

test('gcur: 모둠원이 자기 커서를 쓰고 지운다. 읽기는 모둠원·주인. 다른 모둠·남의 커서는 안 된다', async () => {
  const w = await world()
  const cur = (db, g, who) => ref(db, `gcur/${w.r}/m5/${g}/${who}`)
  await allow(set(cur(w.A1.db, 'g01', 'u10801'), 'm1-p001 10,20'), '모둠원 본인')
  await allow(set(cur(w.G.db, 'g01', w.gw), 'm1-p001 30,40'), '게스트 본인')
  await deny(set(cur(w.A1.db, 'g01', 'u10802'), 'm1-p001 1,1'), '남의 커서')
  await deny(set(cur(w.A1.db, 'g02', 'u10801'), 'm1-p001 1,1'), '다른 모둠에')
  await deny(set(cur(w.A1.db, 'g01', 'u10801'), 'x'.repeat(61)), '60자 넘는 값')
  await deny(set(cur(w.A1.db, 'g01', 'u10801'), 5), '글자열이 아닌 값')
  await allow(get(ref(w.A2.db, `gcur/${w.r}/m5/g01`)), '같은 모둠원이 읽는다')
  await allow(get(ref(w.t, `gcur/${w.r}/m5/g01`)), '주인이 읽는다')
  await deny(get(ref(w.A3.db, `gcur/${w.r}/m5/g01`)), '다른 모둠')
  await deny(set(cur(w.A2.db, 'g01', 'u10801'), null), '남의 커서 지우기')
  await allow(set(cur(w.A1.db, 'g01', 'u10801'), null), '본인이 지우기')
  await allow(set(cur(w.t, 'g01', w.gw), null), '주인이 지우기')
  await allow(set(cur(w.t, 'g01', 't'), 'm1-p001 5,5'), '선생님 커서')
  // 끊기면 지워지게 맡겨 둘 수 있다
  await allow(onDisconnect(cur(w.A1.db, 'g01', 'u10801')).remove(), '끊기면 지우기 맡기기')
})

test('지난 방: 그 반의 학생은 모든 모둠 판을 읽는다(커서는 아니다). 다른 반·게스트는 못 읽는다', async () => {
  const w = await world({ open: false, state: 'done' })
  await allow(inkOf(w.A3.db, w, 'g01'), '지난 방에서 다른 모둠의 판')
  await allow(inkOf(w.A1.db, w, 'g02'), '지난 방에서 다른 모둠의 판 (2)')
  await deny(get(ref(w.A3.db, `gcur/${w.r}/m5/g01`)), '지난 방에서도 다른 모둠의 커서는 아니다')
  await deny(inkOf(w.B.db, w, 'g01'), '다른 반 학생')
  await deny(inkOf(w.G.db, w, 'g02'), '게스트(모둠원 아님)')
  await allow(inkOf(w.G.db, w, 'g01'), '게스트는 자기 모둠만')
})

test('group/{방}/{자료}: 방에 들어온 사람이 읽고, 방 주인만 쓴다. 칸마다 모양 검사', async () => {
  const w = await world()
  const at = (db, tail = '') => ref(db, `group/${w.r}/m5${tail}`)
  for (const [p, what] of [[w.A1, '학생'], [w.G, '게스트']]) await allow(get(at(p.db)), `${what}가 읽는다`)
  await allow(get(at(w.t)), '주인이 읽는다')
  await deny(get(at(w.B.db)), '다른 반 학생')
  await deny(get(at(w.t2)), '다른 교사')
  await deny(get(ref(w.A1.db, `group/${w.r}`)), '학생이 방의 모든 모둠 수업을')
  await deny(set(at(w.A1.db, '/state'), 'done'), '학생이 state')
  await deny(set(at(w.A1.db, '/who/u10801'), 'g02'), '학생이 자기 모둠 바꾸기')
  await deny(set(at(w.A1.db, '/live/g01/allowInk'), true), '학생이 쓰기 멈춤 풀기')
  await deny(set(at(w.t2, '/state'), 'done'), '다른 교사')
  // 주인: 칸마다
  const good = {
    '/cfg': CFG,
    '/state': 'done',
    '/t0': 123,
    '/who/u10801': 'g02',
    [`/who/${w.gw}`]: 'g02',
    [`/nick/${w.gw}`]: '손님',
    '/mats/g01/m1': '{"k":"w","t":"화이트보드","o":1}',
    '/live/g01/at': 'm1/p001 0,0,10,10',
    '/live/g01/follow': true,
    '/live/g01/allowInk': false,
    '/live/g01/until': Date.now() + 3600e3,
    '/authors/g01/u10801': true,
    '/share': 'g02',
    '/shareInk': true,
  }
  for (const [tail, value] of Object.entries(good)) await allow(set(at(w.t, tail), value), `주인: ${tail}`)
  const bad = {
    '/cfg': 'x'.repeat(2001),
    '/state': 'paused',
    '/t0': 'soon',
    '/who/u10801': 'g1',
    '/who/zz': 'g01',
    '/nick/u10801': '이름',
    [`/nick/${w.gw}`]: '가'.repeat(21),
    '/mats/g1/m1': 'x',
    '/mats/g01/x1': 'x',
    '/live/g01/follow': 'yes',
    '/live/g01/until': Date.now() + 3 * 86400e3,
    '/live/g01/other': 1,
    '/live/x1/follow': true,
    '/authors/g01/u10801': false,
    '/share': 'm1',
    '/shareInk': 1,
    '/other': 1,
  }
  for (const [tail, value] of Object.entries(bad)) await deny(set(at(w.t, tail), value), `주인도 모양이 틀리면: ${tail}`)
  await deny(set(ref(w.t, `group/${w.r}/m9`), { state: 'ready' }), 'cfg 없이 만들기')
  await allow(set(ref(w.t, `group/${w.r}/m9`), { cfg: CFG, state: 'ready' }), '새 모둠 수업')
  await allow(set(at(w.t), null), '주인이 통째로 지우기')
  await allow(set(ref(w.t, `group/${w.r}`), null), '주인이 방의 모둠 수업 전체를 지우기')
  await deny(set(ref(w.t2, `group/${w.r}`), null), '다른 교사가 지우기')
})

test('live/{방}/group: 방 주인이 자료 키 모양으로만. 학생은 못 쓴다. 보통 수업의 live는 그대로 된다', async () => {
  const w = await world()
  await allow(set(ref(w.t, `live/${w.r}/group`), 'm5'), '주인')
  await allow(get(ref(w.A1.db, `live/${w.r}/group`)), '학생이 읽는다')
  await deny(set(ref(w.t, `live/${w.r}/group`), 'g01'), '자료 키가 아니다')
  await deny(set(ref(w.t, `live/${w.r}/group`), 5), '숫자')
  await deny(set(ref(w.A1.db, `live/${w.r}/group`), null), '학생')
  await allow(set(ref(w.t, `live/${w.r}/group`), null), '주인이 지우기')
  await allow(update(ref(w.t, `live/${w.r}`), { follow: false, allowInk: true }), '보통 수업의 live')
})

test('teams: 반 주인만 읽고 쓴다. 모양 검사', async () => {
  const w = await world()
  const team = (db, id = 'kabcdefg') => ref(db, `teams/${w.c}/${id}`)
  const good = { name: '1학기 모둠', n: 2, who: { u10801: 'g01', u10803: 'g02' }, at: 1 }
  await allow(set(team(w.t), good), '반 주인')
  await allow(get(ref(w.t, `teams/${w.c}`)), '반 주인이 읽는다')
  await deny(get(ref(w.A1.db, `teams/${w.c}`)), '학생이 읽기')
  await deny(get(ref(w.t2, `teams/${w.c}`)), '다른 교사가 읽기')
  await deny(set(team(w.t2, 'kabcdefh'), good), '다른 교사가 쓰기')
  await deny(set(team(w.A1.db, 'kabcdefh'), good), '학생이 쓰기')
  for (const [what, value] of [
    ['이름 없음', { ...good, name: '' }],
    ['이름 31자', { ...good, name: '가'.repeat(31) }],
    ['n이 0', { ...good, n: 0 }],
    ['n이 41', { ...good, n: 41 }],
    ['n이 소수', { ...good, n: 1.5 }],
    ['who가 객체가 아님', { ...good, who: 'g01' }],
    ['게스트 키', { ...good, who: { gabc: 'g01' } }],
    ['모둠 키 모양', { ...good, who: { u10801: 'g1' } }],
    ['모르는 칸', { ...good, x: 1 }],
    ['at 없음', { name: 'a', n: 1 }],
  ]) {
    await deny(set(team(w.t, 'kabcdefj'), value), what)
  }
  await deny(set(team(w.t, 'xabcdefg'), good), '구성 키 모양')
  await deny(set(ref(w.t, `teams/${w.c}`), { kabcdefk: good }), '부모(반)에 통째로 쓰기 (부모에는 지우기만)')
  await deny(set(ref(w.t, `teams/${w.c}`), { kabcdefk: { name: 'x' } }), '부모에 쓰면 모양 검사를 건너뛸 수 있었다')
  await allow(set(ref(w.t, `teams/${w.c}`), null), '반 주인이 통째로 지우기')
})

test('방·반을 만들 때 찌꺼기가 있으면 거절, 지우기(deleteRoom·deleteClass)는 모둠 자리도 지운다', async () => {
  const w = await world({ open: false })
  await adminPatch({
    [`gink/${w.r}/m5/g01/m1/p001/u10801/${ID(1)}`]: STROKE(),
    [`gcur/${w.r}/m5/g01/u10801`]: 'm1-p001 1,1',
    [`teams/${w.c}/kabcdefg`]: { name: 'a', n: 1, at: 1 },
  })
  await deleteRoom(w.t, w.T, w.r)
  for (const tree of ['group', 'gink', 'gcur']) assert.equal(await admin('GET', `${tree}/${w.r}`), null, `${tree} 지워짐`)
  checks++
  await deleteClass(w.t, w.T, w.c)
  assert.equal(await admin('GET', `teams/${w.c}`), null, 'teams 지워짐')
  checks++
  // 찌꺼기: 방 코드에 모둠 자리가 남아 있으면 그 코드로 방을 만들 수 없다
  const r2 = `rzz${w.r.slice(3)}`
  await admin('PUT', `gink/${r2}/m5/g01/m1/p001/t/${ID(1)}`, STROKE())
  const c3 = await seedClass(w.T)
  const room2 = () => set(ref(w.t, `rooms/${r2}`), { owner: w.T, created: serverTimestamp(), class: c3 })
  await deny(room2(), '방 코드에 gink 찌꺼기')
  await admin('DELETE', `gink/${r2}`)
  await allow(room2(), '찌꺼기를 치우면 된다')
  // 반 ID에 teams 찌꺼기가 있으면 그 ID로 반을 만들 수 없다
  const c4 = `czz${w.c.slice(3)}`
  await admin('PUT', `teams/${c4}/kabcdefg`, { name: 'a', n: 1, at: 1 })
  const class4 = () => set(ref(w.t, `classes/${c4}`), { owner: w.T, name: '반', p: '1', o: 1 })
  await deny(class4(), '반 ID에 teams 찌꺼기')
  await admin('DELETE', `teams/${c4}`)
  await allow(class4(), '찌꺼기를 치우면 된다')
})

// ── groups.js ─────────────────────────────────────────────────────

const readAct = (w) => admin('GET', `group/${w.r}/m5`)

test('흐름: 만들기 → 시작 → 종료 → 공유 → 학생 드로잉 허용 → 공유 끝 → 이어하기가 22.5의 칸만 남긴다', async () => {
  const w = await world()
  await admin('DELETE', `group/${w.r}/m5`)
  const who = { u10801: 'g01', u10802: 'g01', u10803: 'g02' }
  await saveActivity(w.t, w.r, 'm5', { cfg: { topic: ' 주제 ', n: 2, mode: 'random', bookMode: 'one' }, who, mats: { g01: { m1: '{"k":"w","t":"화이트보드","o":1}' } } })
  let v = await readAct(w)
  assert.equal(v.state, 'ready')
  assert.deepEqual(v.who, who)
  assert.equal(JSON.parse(v.cfg).t, '주제')
  assert.equal(await admin('GET', `live/${w.r}/group`), null)

  const seen = []
  const stop = watchActivity(w.A1.db, w.r, 'm5', (a) => seen.push(a))
  await startActivity(w.t, w.r, 'm5')
  v = await readAct(w)
  assert.equal(v.state, 'run')
  assert.equal(typeof v.t0, 'number')
  assert.equal(await admin('GET', `live/${w.r}/group`), 'm5')
  for (const g of ['g01', 'g02']) {
    assert.equal(v.live[g].follow, false)
    assert.equal(v.live[g].allowInk, true)
    assert.ok(v.live[g].until > Date.now() + 11 * 3600e3)
  }
  assert.equal(v.share, undefined)
  await until(() => seen.at(-1)?.state === 'run', '학생 화면이 진행 중을 듣는다')
  assert.deepEqual(seen.at(-1).cfg, { topic: '주제', n: 2, mode: 'random', bookMode: 'one' })
  stop()

  await admin('PUT', `group/${w.r}/m5/live/g01/follow`, true)
  await endActivity(w.t, w.r, 'm5')
  v = await readAct(w)
  assert.equal(v.state, 'done')
  assert.equal(v.live.g01.follow, false)
  assert.equal(await admin('GET', `live/${w.r}/group`), null)

  await shareGroup(w.t, w.r, 'm5', 'g02')
  v = await readAct(w)
  assert.equal(v.share, 'g02')
  assert.equal(v.shareInk, undefined)
  assert.deepEqual([v.live.g02.follow, v.live.g02.allowInk], [true, false])
  assert.equal(await admin('GET', `live/${w.r}/group`), 'm5')
  await setShareInk(w.t, w.r, 'm5', 'g02', true)
  v = await readAct(w)
  assert.deepEqual([v.shareInk, v.live.g02.allowInk], [true, true])
  // 다른 모둠으로 공유를 옮기면 앞 모둠의 follow를 끈다
  await shareGroup(w.t, w.r, 'm5', 'g01')
  v = await readAct(w)
  assert.deepEqual([v.share, v.shareInk, v.live.g02.follow, v.live.g01.follow], ['g01', undefined, false, true])

  await stopShare(w.t, w.r, 'm5')
  v = await readAct(w)
  assert.equal(v.share, undefined)
  assert.equal(v.shareInk, undefined)
  assert.equal(v.live.g01.follow, false)
  assert.equal(await admin('GET', `live/${w.r}/group`), null)
  assert.equal(v.state, 'done')

  await startActivity(w.t, w.r, 'm5') // 이어하기
  v = await readAct(w)
  assert.equal(v.state, 'run')
  assert.equal(v.live.g01.allowInk, true)
  assert.equal(await admin('GET', `live/${w.r}/group`), 'm5')
  await assert.rejects(shareGroup(w.t, w.r, 'm5', 'g01'), { code: 'bad-input' })
  checks += 6
})

test('saveActivity: 진행 중에는 늦게 온 게스트를 넣을 수 있고, 옮기기·모둠 수 바꾸기는 거절한다. 학생은 저장하지 못한다', async () => {
  const w = await world()
  const base = { u10801: 'g01', u10802: 'g01', u10803: 'g02', [w.gw]: 'g01' }
  const late = 'gLATE12345'
  await saveActivity(w.t, w.r, 'm5', { cfg: CFG, who: { ...base, [late]: 'g02' }, nick: { [late]: '늦은 손님', [w.gw]: '손님' } })
  const v = await readAct(w)
  assert.equal(v.who[late], 'g02')
  assert.equal(v.state, 'run')
  assert.equal(v.nick[late], '늦은 손님')
  await assert.rejects(saveActivity(w.t, w.r, 'm5', { cfg: CFG, who: { ...base, u10801: 'g02' } }), { code: 'bad-input' })
  await assert.rejects(saveActivity(w.t, w.r, 'm5', { cfg: JSON.stringify({ t: '', n: 3, mode: 'random', bm: 'one' }), who: base }), { code: 'bad-input' })
  await assert.rejects(saveActivity(w.t, w.r, 'm5', { cfg: CFG, who: { ...base, u10801: 'g05' } }), { code: 'bad-input' })
  await assert.rejects(saveActivity(w.A1.db, w.r, 'm5', { cfg: CFG, who: { ...base, [late]: 'g02' } }), { code: 'denied', message: /보안 규칙/ })
  checks += 5
})

test('setPause(all)·한 모둠, leadControl 켜기·끄기, markAuthor, addExtraBoard 두 번', async () => {
  const w = await world()
  await setPause(w.t, w.r, 'm5', 'all', true)
  let v = await readAct(w)
  assert.deepEqual([v.live.g01.allowInk, v.live.g02.allowInk], [false, false])
  await setPause(w.t, w.r, 'm5', 'g02', false)
  v = await readAct(w)
  assert.deepEqual([v.live.g01.allowInk, v.live.g02.allowInk], [false, true])
  await setPause(w.t, w.r, 'm5', 'all', false)

  const lead = leadControl(w.t, w.r, 'm5', 'g01')
  await lead.set(true)
  assert.equal(await admin('GET', `group/${w.r}/m5/live/g01/follow`), true)
  await lead.set(false)
  assert.equal(await admin('GET', `group/${w.r}/m5/live/g01/follow`), false)
  await lead.set(true)
  await lead.release()
  assert.equal(await admin('GET', `group/${w.r}/m5/live/g01/follow`), false)
  await lead.release() // 꺼져 있으면 아무 일도 없다

  await markAuthor(w.A1.db, w.r, 'm5', 'g01', 'u10801')
  await markAuthor(w.A1.db, w.r, 'm5', 'g01', 'u10801')
  await markAuthor(w.t, w.r, 'm5', 'g01', 't')
  assert.deepEqual(await admin('GET', `group/${w.r}/m5/authors/g01`), { t: true, u10801: true })
  await assert.rejects(markAuthor(w.A1.db, w.r, 'm5', 'g02', 'u10801'), (error) => error.code === 'denied' && !/규칙/.test(error.message))

  assert.equal(await addExtraBoard(w.A2.db, w.r, 'm5', 'g01'), true)
  assert.equal(await addExtraBoard(w.G.db, w.r, 'm5', 'g01'), false)
  assert.equal(JSON.parse(await admin('GET', `group/${w.r}/m5/mats/g01/m2`)).k, 'w')
  await assert.rejects(addExtraBoard(w.A1.db, w.r, 'm5', 'g02'), { code: 'denied' })
  checks += 8
})

test('저장한 모둠 구성: 저장 → 듣기(새것이 앞) → 지우기. 게스트는 빼고 저장한다', async () => {
  const w = await world()
  const lists = []
  const stop = watchTeams(w.t, w.c, (list) => lists.push(list))
  const a = await saveTeam(w.t, w.c, { name: ' 첫 구성 ', n: 2, who: { u10801: 'g01', u10803: 'g02', [w.gw]: 'g01' } })
  await new Promise((resolve) => setTimeout(resolve, 5))
  const b = await saveTeam(w.t, w.c, { name: '둘째', n: 1, who: { u10801: 'g01' } })
  await until(() => lists.at(-1)?.length === 2, '구성 둘')
  assert.deepEqual(lists.at(-1).map((t) => t.id), [b, a])
  assert.deepEqual(lists.at(-1)[1], { id: a, name: '첫 구성', n: 2, who: { u10801: 'g01', u10803: 'g02' }, at: lists.at(-1)[1].at })
  await deleteTeam(w.t, w.c, a)
  await until(() => lists.at(-1)?.length === 1, '하나 지움')
  stop()
  await assert.rejects(saveTeam(w.t, w.c, { name: '', n: 2, who: {} }), { code: 'bad-input' })
  await assert.rejects(saveTeam(w.A1.db, w.c, { name: 'x', n: 2, who: {} }), { code: 'denied' })
  checks += 4
})

test('share는 종료 상태에서만: 진행 중에는 거절, 같은 쓰기에서 종료로 바꾸면 된다. stopShare·이어하기는 된다', async () => {
  const w = await world()
  await deny(set(ref(w.t, `group/${w.r}/m5/share`), 'g01'), '진행 중에 share')
  await allow(update(ref(w.t, `group/${w.r}/m5`), { state: 'done', share: 'g01' }), '같은 쓰기에서 종료 + share')
  await deny(set(ref(w.t, `group/${w.r}/m5/state`), 'run'), 'share가 남은 채 진행 중으로')
  await stopShare(w.t, w.r, 'm5')
  await shareGroup(w.t, w.r, 'm5', 'g02')
  await startActivity(w.t, w.r, 'm5') // 이어하기: share를 지우며 진행 중으로
  const v = await readAct(w)
  assert.deepEqual([v.state, v.share], ['run', undefined])
  checks += 2
})

test('gcur 지우기: 표가 살아 있지 않아도 본인은 자기 커서를 지운다. 남은 못 지운다', async () => {
  const w = await world()
  await adminPatch({ [`gcur/${w.r}/m5/g01/u10801`]: 'm1-p001 1,1', [`gcur/${w.r}/m5/g01/${w.gw}`]: 'm1-p001 2,2', [`gcur/${w.r}/m5/g01/u10802`]: 'm1-p001 3,3' })
  await admin('PATCH', `members/${w.c}/${w.A1.uid}`, { at: 1 }) // 표가 지난날의 것
  await admin('DELETE', `guests/${w.r}/${w.G.uid}`) // 게스트가 내보내졌다
  await deny(set(ref(w.A1.db, `gcur/${w.r}/m5/g01/u10801`), 'm1-p001 5,5'), '표가 지난 학생은 쓰지 못한다')
  await allow(set(ref(w.A1.db, `gcur/${w.r}/m5/g01/u10801`), null), '표가 지난 학생이 자기 커서 지우기')
  await allow(set(ref(w.G.db, `gcur/${w.r}/m5/g01/${w.gw}`), null), '내보내진 게스트가 자기 커서 지우기')
  await deny(set(ref(w.A1.db, `gcur/${w.r}/m5/g01/u10802`), null), '남의 커서')
  await deny(set(ref(w.B.db, `gcur/${w.r}/m5/g01/u10802`), null), '다른 반 학생')
})

test('endLesson: 진행 중·공유 중인 모둠 활동도 같은 쓰기에서 끝낸다', async () => {
  for (const sharing of [false, true]) {
    const w = await world(sharing ? { state: 'done', extra: { share: 'g01', shareInk: true } } : {})
    await adminPatch({ [`live/${w.r}/group`]: 'm5', [`group/${w.r}/m5/live/g01/follow`]: true, [`gcur/${w.r}/m5/g01/u10801`]: 'm1-p001 1,1' })
    await endLesson(w.t, w.c, w.r)
    const v = await readAct(w)
    assert.deepEqual([v.state, v.share, v.shareInk, v.live.g01.follow, v.live.g02.follow], ['done', undefined, undefined, false, false], sharing ? '공유 중' : '진행 중')
    assert.equal(await admin('GET', `live/${w.r}/group`), null)
    assert.equal(await admin('GET', `gcur/${w.r}`), null)
    assert.equal(await admin('GET', `now/${w.c}`), null, '수업도 끝났다')
    checks++
  }
  // 모둠 활동이 없는 보통 수업
  const w = await world({ state: 'ready' })
  await endLesson(w.t, w.c, w.r)
  assert.equal((await readAct(w)).state, 'ready')
  assert.equal(await admin('GET', `now/${w.c}`), null)
  checks++
})

test('refreshActivity·진행 중의 startActivity: until만 새로 쓴다. 공유 중이면 공유하는 모둠만', async () => {
  const w = await world()
  const old = Date.now() + 1000
  await adminPatch({ [`group/${w.r}/m5/live/g01/until`]: old, [`group/${w.r}/m5/live/g02/until`]: old, [`group/${w.r}/m5/t0`]: 5, [`group/${w.r}/m5/live/g01/allowInk`]: false })
  assert.equal(await refreshActivity(w.t, w.r, 'm5'), true)
  let v = await readAct(w)
  assert.ok(v.live.g01.until > Date.now() + 11 * 3600e3 && v.live.g02.until > Date.now() + 11 * 3600e3)
  assert.deepEqual([v.state, v.t0, v.live.g01.allowInk], ['run', 5, false], '다른 칸은 그대로')
  await adminPatch({ [`group/${w.r}/m5/live/g01/until`]: old })
  await startActivity(w.t, w.r, 'm5')
  v = await readAct(w)
  assert.ok(v.live.g01.until > Date.now() + 11 * 3600e3)
  assert.deepEqual([v.t0, v.live.g01.allowInk], [5, false], '진행 중의 startActivity는 until만')
  await adminPatch({ [`group/${w.r}/m5/state`]: 'done', [`group/${w.r}/m5/share`]: 'g02', [`group/${w.r}/m5/live/g01/until`]: old, [`group/${w.r}/m5/live/g02/until`]: old })
  assert.equal(await refreshActivity(w.t, w.r, 'm5'), true)
  v = await readAct(w)
  assert.deepEqual([v.live.g01.until === old, v.live.g02.until > Date.now() + 11 * 3600e3], [true, true], '공유하는 모둠만')
  await adminPatch({ [`group/${w.r}/m5/share`]: null })
  assert.equal(await refreshActivity(w.t, w.r, 'm5'), false, '종료·공유 없음')
  assert.equal(await refreshActivity(w.t, w.r, 'm7'), false, '없는 모둠 수업')
  checks += 5
})

test('leadControl: 켜 둔 채 끊기면 서버가 끄고, 다시 연결되면 다시 켠다. 끄면 끊겨도 꺼진 채', async () => {
  const w = await world()
  const db = client(w.T)
  const path = `group/${w.r}/m5/live/g01/follow`
  const lead = leadControl(db, w.r, 'm5', 'g01')
  await lead.set(true)
  goOffline(db)
  for (let i = 0; i < 100 && (await admin('GET', path)) !== false; i++) await new Promise((r) => setTimeout(r, 30))
  assert.equal(await admin('GET', path), false, '끊기면 꺼진다')
  goOnline(db)
  for (let i = 0; i < 100 && (await admin('GET', path)) !== true; i++) await new Promise((r) => setTimeout(r, 30))
  assert.equal(await admin('GET', path), true, '다시 연결되면 다시 켠다')
  await lead.set(false)
  goOffline(db)
  await new Promise((r) => setTimeout(r, 300))
  goOnline(db)
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(await admin('GET', path), false, '끈 뒤에는 끊겼다 이어져도 꺼진 채')
  checks += 3
})
