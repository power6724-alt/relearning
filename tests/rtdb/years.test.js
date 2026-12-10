// 학년도 교체 시험 (docs/board-design.md 24장). 진짜 규칙이 걸린 에뮬레이터에서 보관·되돌리기·지우기와
// "보관한 반은 학생에게 완전히 닫힌다"를 확인한다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, increment, ref, serverTimestamp, set, update } from 'firebase/database'
import { readClass } from '../../src/lib/classes.js'
import { enter, readJoin, readTicket } from '../../src/lib/entry.js'
import { enterLesson, readLesson, saveLesson } from '../../src/lib/lessons.js'
import { endLesson, openGuestDoor, openLesson } from '../../src/lib/rooms.js'
import { archiveClass, deleteYear, restoreClass } from '../../src/lib/years.js'
import { ID, STROKE, admin, adminPatch, client, closeAll, joinCode, requireEmulator, seedClass, uidOf } from './kit.js'

await requireEmulator()
let checks = 0
after(async () => {
  await closeAll()
  console.log(`years: 확인 ${checks}건`)
})
const eq = (a, b, what) => {
  assert.deepStrictEqual(a, b, what)
  checks++
}
const allow = async (promise, what) => {
  await assert.doesNotReject(promise, `허용되어야 함: ${what}`)
  checks++
}
const deny = async (promise, what) => {
  await assert.rejects(promise, /permission.denied/i, `거절되어야 함: ${what}`)
  checks++
}

// 교사 T(반 c: u10801 핀 1111, u10802 핀 2222, u10803 핀 0000), 다른 교사 T2(반 c2). 끝난 수업 r(필기·모둠 판이 있다)
async function world() {
  const T = uidOf('t')
  const T2 = uidOf('t2')
  const code = joinCode()
  await adminPatch({ [`teachers/${T}`]: true, [`teachers/${T2}`]: true, [`join/${code}/owner`]: T, [`mine/${T}/join`]: code })
  const c = await seedClass(T, { pins: { u10801: '1111', u10802: '2222' } })
  const c2 = await seedClass(T2, { o: 9, p: '109', students: { u10901: '학생91' } })
  await adminPatch({ [`mine/${T}/classes/${c}`]: true, [`join/${code}/classes/${c}`]: true })
  const t = client(T)
  const { room: r } = await openLesson(t, T, c)
  await adminPatch({
    [`ink/${r}/s/m1/p001/u10801/${ID(1)}`]: STROKE(),
    [`ink/${r}/t/m1/p001/${ID(2)}`]: STROKE(),
    [`group/${r}/m2`]: { state: 'done', who: { u10801: 'g01' } },
    [`gink/${r}/m2/g01/m1/p001/u10801/${ID(3)}`]: STROKE(),
    [`teams/${c}/kabcdefg`]: '{}',
  })
  await endLesson(t, c, r)
  const person = (name) => {
    const uid = uidOf(name)
    return { uid, db: client(uid) }
  }
  return { T, T2, c, c2, r, code, t, t2: client(T2), person }
}

// 학생이 지난 수업에서 읽는 자리들
const READS = (w) => [`rosters/${w.c}`, `past/${w.c}`, `meta/${w.r}/mats`, `live/${w.r}`, `ink/${w.r}/t/m1/p001`, `ink/${w.r}/s/m1/p001/u10801`, `group/${w.r}/m2`, `gink/${w.r}/m2/g01/m1/p001`]

test('보관: 들어와 있던 학생은 그 순간 아무것도 못 읽고, 맞는 핀으로도 다시 들어오지 못한다. 선생님은 모두 읽는다', async () => {
  const w = await world()
  const a = w.person('a')
  eq(await enter(a.db, w.c, a.uid, 'u10801', '1111'), { ok: true, d: false })
  for (const path of READS(w)) await allow(get(ref(a.db, path)), `보관 전 학생의 ${path}`)

  await archiveClass(w.t, w.T, w.c, 2026)
  eq((await readClass(a.db, w.c)).arc, 2026)
  eq(await readTicket(a.db, w.c, a.uid), null, '표가 지워졌다')
  for (const path of READS(w)) await deny(get(ref(a.db, path)), `보관 뒤 학생의 ${path}`)
  for (const pin of ['1111', '9999']) eq((await enter(a.db, w.c, a.uid, 'u10801', pin)).ok, false, `보관한 반에 핀 ${pin}`)
  const b = w.person('b')
  eq((await enter(b.db, w.c, b.uid, 'u10803', '0000')).ok, false, '0000')
  // 앱을 거치지 않고 직접 써도
  await deny(update(ref(b.db), { [`tries/${w.c}/u10802`]: increment(1), [`guess/${w.c}/u10802/${b.uid}`]: { p: '2222', at: serverTimestamp() }, [`spent/${w.c}/${b.uid}`]: { n: increment(1), s: 'u10802' } }), '시도 적기')
  await admin('PUT', `guess/${w.c}/u10802/${b.uid}`, { p: '2222', at: Date.now() })
  await deny(update(ref(b.db), { [`members/${w.c}/${b.uid}`]: { sid: 'u10802', at: serverTimestamp(), d: false }, [`holder/${w.c}/u10802`]: b.uid, [`tries/${w.c}/u10802`]: null }), '맞는 답이 적혀 있어도 표 얻기')
  await admin('DELETE', `guess/${w.c}`)
  for (const key of ['tries', 'guess', 'spent', 'members', 'holder']) eq(await admin('GET', `${key}/${w.c}`), null, `${key}에 찌꺼기가 없다`)
  for (const path of READS(w)) await allow(get(ref(w.t, path)), `선생님의 ${path}`)
  eq((await readJoin(b.db, w.code)).classes, [], '반 고르기에서 사라진다')
  eq([await admin('GET', `mine/${w.T}/classes`), await admin('GET', `mine/${w.T}/old`)], [null, { [w.c]: 2026 }])
  eq(await admin('GET', `pins/${w.c}/u10801`), '1111', '핀은 남는다')
})

test('되돌리기: 다시 목록에 나오고, 학생은 쓰던 핀으로 들어와 지난 필기를 본다', async () => {
  const w = await world()
  await archiveClass(w.t, w.T, w.c, 2026)
  await archiveClass(w.t, w.T, w.c, 2026) // 다시 해도 된다
  await restoreClass(w.t, w.T, w.c)
  eq([(await readClass(w.t, w.c)).arc, await admin('GET', `mine/${w.T}/classes/${w.c}`), await admin('GET', `mine/${w.T}/old`)], [null, true, null])
  const a = w.person('a')
  eq((await readJoin(a.db, w.code)).classes.length, 1)
  eq(await enter(a.db, w.c, a.uid, 'u10801', '1111'), { ok: true, d: false })
  await allow(get(ref(a.db, `ink/${w.r}/s/m1/p001/u10801`)), '되돌린 뒤 자기 필기')
})

test('수업이 열려 있으면 보관하지 못하고, 보관한 반에서는 수업을 열지 못한다', async () => {
  const w = await world()
  await openLesson(w.t, w.T, w.c, w.r)
  await assert.rejects(archiveClass(w.t, w.T, w.c, 2026), { code: 'bad-input' })
  await deny(update(ref(w.t), { [`classes/${w.c}/arc`]: 2026, [`mine/${w.T}/old/${w.c}`]: 2026 }), '열린 채로 직접 보관')
  await endLesson(w.t, w.c, w.r)
  await archiveClass(w.t, w.T, w.c, 2026)
  await assert.rejects(openLesson(w.t, w.T, w.c, w.r), { code: 'denied' })
  await assert.rejects(openLesson(w.t, w.T, w.c), { code: 'denied' })
  eq(Object.keys((await admin('GET', `mine/${w.T}/rooms`)) ?? {}).length, 1, '거절돼도 빈 방이 생기지 않는다')
  await deny(set(ref(w.t, `now/${w.c}`), { room: w.r, at: serverTimestamp() }), '직접 열기')
  checks += 3
})

test('보관 칸의 규칙: 남의 반은 안 되고, 값은 학년도이고, 두 자리의 값이 같아야 한다. 게스트 입장도 닫힌다', async () => {
  const w = await world()
  const a = w.person('a')
  await assert.rejects(archiveClass(w.t2, w.T2, w.c, 2026), { code: 'bad-code' })
  await deny(set(ref(w.t2, `classes/${w.c}/arc`), 2026), '다른 선생님')
  await deny(set(ref(a.db, `classes/${w.c}/arc`), 2026), '모르는 사람')
  for (const bad of [1999, 2101, 2026.5, '2026', true]) await deny(set(ref(w.t, `classes/${w.c}/arc`), bad), `arc = ${bad}`)
  await deny(set(ref(w.t, `mine/${w.T}/old/${w.c}`), 2026), 'arc 없이 목록에만')
  await deny(update(ref(w.t), { [`classes/${w.c}/arc`]: 2026, [`mine/${w.T}/old/${w.c}`]: 2025 }), '두 값이 다르다')
  await deny(set(ref(w.t, `mine/${w.T}/old/${w.c2}`), 2026), '남의 반을 목록에')
  await admin('PUT', `guestkey/${w.r}`, 'guestkey2345')
  await admin('PUT', `guests/${w.r}/${a.uid}`, { name: '손님', k: 'guestkey2345' })
  await allow(get(ref(a.db, `ink/${w.r}/t/m1/p001`)), '보관 전의 게스트')
  await archiveClass(w.t, w.T, w.c, 2026)
  await deny(get(ref(a.db, `ink/${w.r}/t/m1/p001`)), '보관 뒤의 게스트')
  // 보관한 반의 수업에서는 선생님도 게스트 입장을 다시 켜지 못한다 (끄기는 된다). 되돌리면 다시 켤 수 있다
  eq(await admin('GET', `guestkey/${w.r}`), null, '보관하며 열쇠가 지워졌다')
  await deny(set(ref(w.t, `guestkey/${w.r}`), 'guestkey9999'), '보관한 반의 수업에서 게스트 열쇠 만들기')
  await assert.rejects(openGuestDoor(w.t, w.r), { code: 'denied' })
  await allow(set(ref(w.t, `guestkey/${w.r}`), null), '열쇠 지우기')
  await restoreClass(w.t, w.T, w.c)
  await allow(openGuestDoor(w.t, w.r), '되돌린 뒤 게스트 입장 켜기')
})

test('지난해 설계를 고쳐 새 반에 배정해도 보관한 반의 차시 연결(방·종료)이 그대로다', async () => {
  const w = await world()
  const id = await saveLesson(w.t, w.T, { no: 1, title: '1차시', classes: { [w.c]: { at: 1000 } } })
  const { room } = await enterLesson(w.t, w.T, id, w.c)
  await endLesson(w.t, w.c, room)
  const before = (await admin('GET', `lessons/${id}/classes/${w.c}`))
  eq(before, { at: 1000, room, done: true })
  await archiveClass(w.t, w.T, w.c, 2026)
  const c3 = await seedClass(w.T)
  await adminPatch({ [`mine/${w.T}/classes/${c3}`]: true })
  // 설계 화면은 불러온 배정(보관한 반 포함)을 그대로 돌려보낸다
  await saveLesson(w.t, w.T, { id, no: 1, title: '고친 1차시', classes: { [w.c]: { at: 1000 }, [c3]: { at: 2000 } } })
  eq([(await readLesson(w.t, id)).title, await admin('GET', `lessons/${id}/classes`)], ['고친 1차시', { [w.c]: before, [c3]: { at: 2000 } }])
  // 보관한 반을 빼고 보내도 지우지 않는다
  await saveLesson(w.t, w.T, { id, no: 1, title: '고친 1차시', classes: {} })
  eq(await admin('GET', `lessons/${id}/classes`), { [w.c]: before })
})

test('학년도 지우기: 그 학년도의 것이 어디에도 남지 않고, 다른 학년도·지금 반은 그대로다', async () => {
  const w = await world()
  const keep = await seedClass(w.T, { o: 1, p: '201', students: { u20101: '학생11' } })
  const older = await seedClass(w.T, { o: 2, p: '102', students: { u10201: '학생21' } })
  await adminPatch({ [`mine/${w.T}/classes/${keep}`]: true, [`mine/${w.T}/classes/${older}`]: true })
  const id = await saveLesson(w.t, w.T, { no: 1, title: '1차시', classes: { [w.c]: { at: 1000 }, [keep]: { at: 2000 } } })
  const { room: r2 } = await enterLesson(w.t, w.T, id, w.c)
  await endLesson(w.t, w.c, r2)
  await archiveClass(w.t, w.T, w.c, 2026)
  await archiveClass(w.t, w.T, older, 2025)
  const steps = []
  await deleteYear(w.t, w.T, 2026, (p) => steps.push(`${p.done}/${p.total} ${p.rooms}/${p.allRooms}`))
  eq(steps, ['0/1 0/2', '0/1 1/2', '0/1 2/2', '1/1 0/0'])
  const all = JSON.stringify(await admin('GET', ''))
  for (const key of [w.c, w.r, r2]) assert.ok(!all.includes(key), `${key}가 어딘가에 남아 있다`)
  checks += 3
  eq([await admin('GET', `mine/${w.T}/old`), await admin('GET', `mine/${w.T}/classes`)], [{ [older]: 2025 }, { [keep]: true }])
  eq(await admin('GET', `rosters/${keep}`), { u20101: '학생11' })
  eq(await admin('GET', `lessons/${id}/classes`), { [keep]: { at: 2000 } })
  await deleteYear(w.t, w.T, 2026) // 지울 것이 없어도 된다
  await deleteYear(w.t2, w.T2, 2025) // 남의 학년도에는 닿지 않는다
  assert.ok(await readClass(w.t, older))
})

// ── 독립 검토 (2026-12-08): 보관한 반에 닿는 모든 길을 훑는다 ──
test('훑기: 보관한 반과 그 수업의 모든 자리를 옛 학생·낯선 사람·옛 게스트·다른 선생님이 읽고 쓰려 해도, 공개된 네 자리 말고는 모두 거절되거나 비어 있다', async () => {
  const { buildRules } = await import('../../rules/build.mjs')
  const w = await world()
  const x = w.person('x') // 옛 학생: 보관 전에 표를 가졌다
  const g = w.person('g') // 옛 게스트: 보관 전에 게스트로 들어왔다
  const n = w.person('n') // 낯선 사람
  eq(await enter(x.db, w.c, x.uid, 'u10801', '1111'), { ok: true, d: false })
  await adminPatch({ [`guestkey/${w.r}`]: 'guestkey2345', [`guests/${w.r}/${g.uid}`]: { name: '손님', k: 'guestkey2345' }, [`presence/${w.r}/u10801/${x.uid}`]: { at: Date.now(), away: false } })
  await archiveClass(w.t, w.T, w.c, 2026)

  // 값이 돌아와도 되는 자리: 로그인한 누구나 읽는 반 이름·학번 앞자리와 방의 주인·반 (공개 자리는 없는 키를 읽으면 빈 값이 온다: 그것은 새는 것이 아니다)
  // + 자기 접속 기록(시각과 벗어남 표시뿐. 보통은 수업이 끝날 때 지워진다: 여기서는 일부러 남겨 두었다)
  const OPEN = new Set([`classes/${w.c}`, `rooms/${w.r}`])
  const OWN = `presence/${w.r}/u10801/${x.uid}`
  const trees = Object.keys(buildRules().rules).filter((key) => !key.startsWith('.'))
  const tails = ['', '/u10801', `/${x.uid}`, `/u10801/${x.uid}`, '/t/m1/p001', '/s/m1/p001', '/s/m1/p001/u10801', '/f/m1/p001/u10801', '/mats', '/info', '/m2', '/m2/g01', '/m2/g01/m1/p001', '/m2/g01/m1/p001/u10801', '/kabcdefg']
  const paths = []
  for (const tree of trees) for (const key of [w.c, w.r, w.T]) for (const tail of tails) paths.push(`${tree}/${key}${tail}`)
  const leaked = []
  for (const [who, db] of [['옛 학생', x.db], ['옛 게스트', g.db], ['낯선 사람', n.db], ['다른 선생님', w.t2]]) {
    for (const path of paths) {
      const value = await get(ref(db, path)).then((snapshot) => snapshot.val(), () => null)
      if (value !== null && !OPEN.has(path) && !(path === OWN && who === '옛 학생')) leaked.push(`${who} ${path} → ${JSON.stringify(value).slice(0, 80)}`)
      if (OPEN.has(path) && value === null) leaked.push(`${who} ${path} → 읽혀야 하는데 비어 있다`)
      checks++
    }
  }
  eq(leaked, [], '읽기')

  // 쓰기: 옛 학생과 낯선 사람이 앱을 거치지 않고 직접
  const now = serverTimestamp()
  for (const [who, p] of [['옛 학생', x], ['낯선 사람', n], ['옛 게스트', g]]) {
    const tries = {
      '표 만들기': { [`members/${w.c}/${p.uid}`]: { sid: 'u10801', at: now, d: false } },
      '표와 자리 함께': { [`members/${w.c}/${p.uid}`]: { sid: 'u10801', at: now, d: false }, [`holder/${w.c}/u10801`]: p.uid },
      '자리만': { [`holder/${w.c}/u10801`]: p.uid },
      '핀 바꾸기': { [`pins/${w.c}/u10803`]: '4321' },
      '명단 고치기': { [`rosters/${w.c}/u10801`]: '가짜' },
      '시도 적기': { [`tries/${w.c}/u10801`]: increment(1), [`guess/${w.c}/u10801/${p.uid}`]: { p: '1111', at: now }, [`spent/${w.c}/${p.uid}`]: { n: increment(1), s: 'u10801' } },
      '기기 한도만': { [`spent/${w.c}/${p.uid}`]: { n: 1, s: 'u10801' } },
      '답만': { [`guess/${w.c}/u10801/${p.uid}`]: { p: '1111', at: now } },
      '틀린 횟수 지우기': { [`tries/${w.c}/u10801`]: null },
      '내 층에 필기': { [`ink/${w.r}/s/m1/p001/u10801/${ID(9)}`]: STROKE() },
      '게스트 층에 필기': { [`ink/${w.r}/s/m1/p001/g${p.uid}/${ID(9)}`]: STROKE() },
      '모둠 판 필기': { [`gink/${w.r}/m2/g01/m1/p001/u10801/${ID(9)}`]: STROKE() },
      '접속 기록': { [`presence/${w.r}/u10801/${p.uid}`]: { at: now, away: false } },
      '게스트로 들어오기(옛 열쇠)': { [`guests/${w.r}/${p.uid}`]: { name: '손님', k: 'guestkey2345' } },
      '게스트 열쇠 만들기': { [`guestkey/${w.r}`]: 'guestkey2345' },
      '보관 풀기': { [`classes/${w.c}/arc`]: null },
      '반 고르기에 다시 넣기': { [`join/${w.code}/classes/${w.c}`]: true },
      '수업 열기': { [`now/${w.c}`]: { room: w.r, at: now } },
      '지난 수업 목록 쓰기': { [`past/${w.c}/${w.r}`]: '{}' },
      '선생님 목록 쓰기': { [`mine/${w.T}/old/${w.c}`]: null },
    }
    for (const [what, updates] of Object.entries(tries)) await deny(update(ref(p.db), updates), `${who}의 ${what}`)
  }
  // 다른 선생님(등록된 교사)도 남의 보관한 반을 풀거나 가져가지 못한다
  for (const [what, updates] of Object.entries({
    '보관 풀기': { [`classes/${w.c}/arc`]: null },
    '되돌리기 흉내': { [`classes/${w.c}/arc`]: null, [`mine/${w.T2}/classes/${w.c}`]: true },
    '자기 목록에 넣기': { [`mine/${w.T2}/old/${w.c}`]: 2026 },
    '자기 입장 코드에 넣기': { [`mine/${w.T2}/classes/${w.c}`]: true },
    '수업 열기': { [`now/${w.c}`]: { room: w.r, at: now } },
    '반 지우기': { [`classes/${w.c}`]: null },
    '명단 지우기': { [`rosters/${w.c}`]: null },
  })) await deny(update(ref(w.t2), updates), `다른 선생님의 ${what}`)
  await assert.rejects(restoreClass(w.t2, w.T2, w.c), { code: 'denied' })
  await deleteYear(w.t2, w.T2, 2026)
  eq((await readClass(w.t, w.c)).arc, 2026, '다른 선생님의 되돌리기·지우기 뒤에도 그대로')
})

test('훑기: 한 번의 쓰기에 보관과 다른 것을 섞어도 빈틈이 없다 (보관하며 수업 열기, 보관하며 표 얻기)', async () => {
  const w = await world()
  const now = serverTimestamp()
  // 선생님 본인이라도: 보관과 수업 열기를 한 쓰기에 넣을 수 없다 (열린 채 보관된 반이 생기지 않는다)
  await deny(update(ref(w.t), { [`classes/${w.c}/arc`]: 2026, [`mine/${w.T}/old/${w.c}`]: 2026, [`now/${w.c}`]: { room: w.r, at: now } }), '보관 + 수업 열기')
  // 반을 통째로 다시 쓰면서 보관 표시를 넣어도 열린 수업이 있으면 거절
  await openLesson(w.t, w.T, w.c, w.r)
  const info = await admin('GET', `classes/${w.c}`)
  await deny(set(ref(w.t, `classes/${w.c}`), { ...info, arc: 2026 }), '반 통째로 쓰기에 보관 표시')
  await endLesson(w.t, w.c, w.r)
  // 학생이 "답 적기"는 보관 전에 해 두고, 표 얻기를 보관 뒤에 보내도 거절
  const a = w.person('a')
  await update(ref(a.db), { [`tries/${w.c}/u10801`]: increment(1), [`guess/${w.c}/u10801/${a.uid}`]: { p: '1111', at: now }, [`spent/${w.c}/${a.uid}`]: { n: increment(1), s: 'u10801' } })
  await adminPatch({ [`classes/${w.c}/arc`]: 2026 }) // 표·답을 지우지 않고 보관 표시만 (가장 나쁜 경우)
  await deny(update(ref(a.db), { [`members/${w.c}/${a.uid}`]: { sid: 'u10801', at: now, d: false }, [`holder/${w.c}/u10801`]: a.uid, [`tries/${w.c}/u10801`]: null, [`guess/${w.c}/u10801/${a.uid}`]: null, [`spent/${w.c}/${a.uid}`]: null }), '보관 전에 적은 맞는 답으로 보관 뒤에 표 얻기')
  eq(await admin('GET', `members/${w.c}`), null)
})
