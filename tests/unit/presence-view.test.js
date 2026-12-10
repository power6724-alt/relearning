// presence.js의 "보는 곳"(v, docs/board-design.md 21.3): 모양 바꾸기, 쓰기에 함께 싣기, 옛 규칙이 거절하면 v 없이.
// 가짜 DB(firebase/database 함수들을 바꿔 끼운다)로 확인한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatView, parseView, startPresence } from '../../src/lib/presence.js'

test('formatView / parseView', () => {
  assert.equal(formatView('m2', 2), 'm2-p003')
  assert.equal(formatView('m1234', 998), 'm1234-p999')
  assert.equal(formatView('m2', 999), null)
  assert.equal(formatView('m2', -1), null)
  assert.equal(formatView('x2', 0), null)
  assert.equal(formatView('m2', 1.5), null)
  assert.deepEqual(parseView('m2-p003'), { material: 'm2', pageIndex: 2 })
  assert.equal(parseView('m2-p000'), null)
  assert.equal(parseView('m2-p03'), null)
  assert.equal(parseView(null), null)
})

/** 가짜 DB: 쓰기를 적어 두고, refuse(value)가 참이면 그 쓰기를 거절한다 */
function fakeDb(refuse = () => false) {
  const writes = []
  const listeners = new Map()
  const deps = {
    ref: (db, path) => ({ path }),
    serverTimestamp: () => 'NOW',
    onDisconnect: () => ({ remove: () => Promise.resolve() }),
    remove: () => Promise.resolve(),
    onValue(r, fn) {
      listeners.set(r.path, fn)
      if (r.path === '.info/connected') fn({ val: () => true })
      return () => listeners.delete(r.path)
    },
    set(r, value) {
      writes.push(value)
      return refuse(value) ? Promise.reject(Object.assign(new Error('PERMISSION_DENIED'), { code: 'PERMISSION_DENIED' })) : Promise.resolve()
    },
  }
  return { deps, writes }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const ME = { room: 'rabcdefg', who: 'u10801', uid: 'uid1' }

test('setView: 바뀌면 바로 at·away와 함께 쓴다. 같은 값·틀린 모양은 쓰지 않는다', async () => {
  const { deps, writes } = fakeDb()
  const presence = startPresence({}, ME, deps)
  await settle()
  assert.deepEqual(writes, [{ at: 'NOW', away: false }])
  presence.setView('m2-p003')
  await settle()
  assert.deepEqual(writes.at(-1), { at: 'NOW', away: false, v: 'm2-p003' })
  presence.setView('m2-p003')
  assert.equal(writes.length, 2)
  presence.setAway(true)
  await settle()
  assert.deepEqual(writes.at(-1), { at: 'NOW', away: true, v: 'm2-p003' }, 'away를 쓸 때도 v가 실린다')
  presence.setView(null)
  await settle()
  assert.deepEqual(writes.at(-1), { at: 'NOW', away: true }, 'null이면 v 없이')
  presence.setView('bad')
  assert.equal(writes.length, 4, '틀린 모양 = 모름(null): 이미 null이라 쓰지 않는다')
  await presence.stop()
})

test('옛 규칙: v가 든 쓰기가 거절되면 v 없이 다시 쓰고, 그 뒤로는 v를 보내지 않는다(거절로 치지 않는다)', async () => {
  const { deps, writes } = fakeDb((value) => 'v' in value)
  const presence = startPresence({}, ME, deps)
  await settle()
  presence.setView('m1-p001')
  await settle()
  assert.deepEqual(writes.slice(1), [{ at: 'NOW', away: false, v: 'm1-p001' }, { at: 'NOW', away: false }])
  presence.setView('m1-p002')
  await settle()
  assert.equal(writes.length, 3, '옛 규칙이면 보는 곳이 바뀌어도 쓰지 않는다')
  presence.setAway(true)
  await settle()
  assert.deepEqual(writes.at(-1), { at: 'NOW', away: true }, 'away는 계속 쓴다 (거절로 멈추지 않았다)')
  presence.beat()
  await settle()
  assert.deepEqual(writes.at(-1), { at: 'NOW', away: true })
  await presence.stop()
})

test('v 없는 쓰기마저 거절되면 그때는 "거절": 다시 쓰려 들지 않는다', async () => {
  let refuseAll = false
  const { deps, writes } = fakeDb(() => refuseAll)
  const presence = startPresence({}, ME, deps)
  await settle()
  refuseAll = true
  presence.setView('m1-p001')
  await settle()
  assert.deepEqual(writes.slice(1), [{ at: 'NOW', away: false, v: 'm1-p001' }, { at: 'NOW', away: false }])
  presence.beat()
  presence.setView('m1-p002')
  await settle()
  assert.equal(writes.length, 3, '거절된 뒤에는 쓰지 않는다')
  await presence.stop()
})

test('옛 규칙 뒤에 새 규칙이 게시되면: 다시 연결될 때, 그리고 1분마다 한 번 v를 다시 실어 보고, 받아들여지면 계속 싣는다', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1_000_000 })
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  let oldRules = true
  const { deps, writes } = fakeDb((value) => oldRules && 'v' in value)
  const listeners = new Map()
  const onValue = deps.onValue
  deps.onValue = (r, fn) => {
    listeners.set(r.path, fn)
    return onValue(r, fn)
  }
  const connect = (on) => listeners.get('.info/connected')({ val: () => on })
  const presence = startPresence({}, ME, deps)
  await flush()
  presence.setView('m1-p001')
  await flush()
  assert.deepEqual(writes.slice(-2), [{ at: 'NOW', away: false, v: 'm1-p001' }, { at: 'NOW', away: false }], '처음: 거절되면 v 없이')

  // 다시 연결되면 v를 한 번 실어 본다 (아직 옛 규칙: 거절 → v 없이)
  connect(false)
  connect(true)
  await flush()
  assert.deepEqual(writes.slice(-2), [{ at: 'NOW', away: false, v: 'm1-p001' }, { at: 'NOW', away: false }], '다시 연결: v를 실어 보고, 거절되면 v 없이')
  const n = writes.length

  // 1분 안의 박동에는 v가 없다
  t.mock.timers.tick(4000 * 10)
  await flush()
  assert.ok(writes.length > n && writes.slice(n).every((w) => !('v' in w)), '1분 안에는 v를 다시 싣지 않는다')

  // 새 규칙이 게시됐다: 1분이 지난 뒤의 박동이 v를 싣고, 받아들여지면 그 뒤로 계속 싣는다
  oldRules = false
  t.mock.timers.tick(4000 * 6)
  await flush()
  assert.deepEqual(writes.at(-1), { at: 'NOW', away: false, v: 'm1-p001' }, '1분 뒤의 박동이 v를 싣는다')
  presence.setView('m1-p002')
  await flush()
  assert.deepEqual(writes.at(-1), { at: 'NOW', away: false, v: 'm1-p002' }, '받아들여진 뒤로는 바로 싣는다')
  const tries = writes.filter((w) => 'v' in w).length
  t.mock.timers.tick(4000)
  await flush()
  assert.equal(writes.filter((w) => 'v' in w).length, tries + 1, '박동마다 v가 실린다')
  await presence.stop()
})
