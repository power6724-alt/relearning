// 수업 도구 규칙 시험 (docs/board-design.md 23.2): live/{방}의 timer·watch·bell·pick·open. 진짜 규칙이 걸린 에뮬레이터에서.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, ref, set, update } from 'firebase/database'
import { endLesson } from '../../src/lib/rooms.js'
import { TOOL_KEYS, formatPick, timerRunning, watchPaused, writeTools } from '../../src/lib/tools.js'
import { admin, adminPatch, client, closeAll, requireEmulator, seedClass, seedGuest, seedLesson, seedStudent, uidOf } from './kit.js'

await requireEmulator()
after(closeAll)
const allow = (promise, what) => assert.doesNotReject(promise, `허용되어야 함: ${what}`)
const deny = (promise, what) => assert.rejects(promise, /permission.denied/i, `거절되어야 함: ${what}`)

async function world() {
  const T = uidOf('t')
  const T2 = uidOf('t2')
  await adminPatch({ [`teachers/${T}`]: true, [`teachers/${T2}`]: true })
  const c = await seedClass(T)
  const r = await seedLesson(T, c, { open: true })
  const a = uidOf('a')
  const g = uidOf('g')
  await seedStudent(c, a, 'u10801')
  await seedGuest(r, g)
  return { c, r, t: client(T), t2: client(T2), a: client(a), g: client(g), x: client(uidOf('x')) }
}
const ALL = () => ({ timer: timerRunning(300000, Date.now() + 300000), watch: watchPaused(1500), bell: true, pick: formatPick({ kind: 'mix', names: ['1번 학생01', '2번 학생02'], at: Date.now() }), open: '01' })

test('수업 도구: 방 주인만 쓰고, 그 방의 학생·게스트는 읽기만, 다른 사람은 읽지도 못한다', async () => {
  const w = await world()
  await allow(writeTools(w.t, w.r, ALL()), '선생님이 다섯 칸을 한꺼번에')
  for (const [name, db] of [['학생', w.a], ['게스트', w.g]]) {
    for (const key of TOOL_KEYS) assert.ok((await get(ref(db, `live/${w.r}/${key}`))).exists(), `${name}이 ${key}를 읽는다`)
    for (const [key, value] of Object.entries({ ...ALL(), bell: 1 })) await deny(set(ref(db, `live/${w.r}/${key}`), value), `${name}의 ${key}`)
    await deny(set(ref(db, `live/${w.r}/bell`), null), `${name}이 집중벨 끄기`)
  }
  for (const [name, db] of [['다른 선생님', w.t2], ['모르는 사람', w.x]]) {
    await deny(get(ref(db, `live/${w.r}/pick`)), `${name}의 읽기`)
    await deny(writeTools(db, w.r, { bell: true }), `${name}의 집중벨`)
  }
  await allow(writeTools(w.t, w.r, Object.fromEntries(TOOL_KEYS.map((key) => [key, null]))), '선생님이 모두 지우기')
})

test('수업 도구: 모양이 틀린 값은 거절한다', async () => {
  const w = await world()
  const at = (key) => ref(w.t, `live/${w.r}/${key}`)
  for (const [key, value] of [['timer', 5], ['timer', 'x'.repeat(61)], ['timer', { a: 1 }], ['watch', true], ['bell', 'x'], ['bell', Date.now() + 3600e3], ['pick', 'x'.repeat(4001)], ['pick', { k: 'p' }], ['open', '0'.repeat(61)], ['tool', 'x']]) {
    await deny(set(at(key), value), `${key} = ${JSON.stringify(value).slice(0, 30)}`)
  }
  await allow(set(at('pick'), 'x'.repeat(4000)), '4000자')
})

test('수업을 끝내면 도구 칸이 모두 지워지고, 다른 수업 값은 남는다', async () => {
  const w = await world()
  await writeTools(w.t, w.r, ALL())
  await update(ref(w.t, `live/${w.r}`), { at: 'm1-p001' })
  await endLesson(w.t, w.c, w.r)
  const live = await admin('GET', `live/${w.r}`)
  for (const key of TOOL_KEYS) assert.equal(live[key], undefined, key)
  assert.equal(live.at, 'm1-p001')
})
