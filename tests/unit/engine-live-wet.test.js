// 쓰는 중인 선 (16.8): 교사 엔진이 조각을 내고, 학생 엔진이 미리 보기로 그린다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, makeKit, flush } from './engine-kit.js'
import { readWetChunks } from '../../src/board/engine/wetStrokes.js'
import { LIVE } from '../../src/board/config.js'

const eq = assert.deepStrictEqual
const ok = assert.ok
const st = (kit) => kit.engine.getState()
const liveIds = (kit) => kit.last('setLive').map((item) => item.id)
const zigzag = (from, n) => Array.from({ length: n }, (_, i) => [from + i * 20, 300 + (i % 2) * 80])

async function setup(teacherOptions) {
  const room = makeRoom()
  const t = room.teacher(teacherOptions)
  const s = room.student('s1')
  await flush()
  const sets = [] // 저장소가 알린 조각 묶음들
  room.store.live.subscribe((chunks) => sets.push(chunks))
  return { room, t, s, sets }
}

test('1. 0.3초 넘게 긋는 선만, 0.2초마다 조각으로 나가고, 조각을 이으면 완성된 선의 앞부분이다. 확정되면 미리 보기를 뺀다', async () => {
  const { room, t, s, sets } = await setup()
  t.down(100, 300)
  t.move(zigzag(120, 8))
  room.tick(LIVE.startMs - 1)
  eq(sets.length, 0, '0.3초가 되기 전에는 보내지 않는다')
  room.tick(1)
  eq(sets.length, 1)
  const first = readWetChunks(sets[0])
  const id = first.id
  eq([first.where, sets[0][0].startsWith(`${id} m1/p001:1p`)], ['m1/p001', true])
  eq(liveIds(s), [id], '학생 화면에 미리 보기')
  room.tick(LIVE.everyMs)
  eq(sets.length, 1, '새로 확정된 점이 없으면 그 차례는 건너뛴다')
  t.move(zigzag(300, 8))
  room.tick(LIVE.everyMs)
  eq([sets.length, sets[1].length], [2, 2])
  ok(readWetChunks(sets[1]).shape.n > first.shape.n)

  // 도중에 들어온 학생도 지금까지의 조각을 받는다. 학생이 쓰는 동안에도 교사의 미리 보기가 함께 그려진다
  const late = room.student('s2')
  await flush()
  eq(liveIds(late), [id])
  s.down(800, 800)
  eq(liveIds(s).length, 2)
  eq(liveIds(s)[0], id)
  s.up()
  eq(liveIds(s), [id], '내 선을 뗀 뒤에도 교사의 미리 보기는 남는다')

  // 펜을 떼면: 완성된 선을 넣는 쓰기 하나가 조각도 지운다. 학생 쪽은 그 선이 오자마자 미리 보기를 뺀다
  t.up()
  const data = t.layer().get(id)
  eq(sets.at(-1), [])
  for (const set of sets.slice(0, 2)) ok(data.startsWith(set.join('').split(':')[1]), '조각 = 완성된 글자열의 앞부분')
  eq([liveIds(s), liveIds(late), s.last('keepOnLive').id], [[], [], id])
  eq(s.renderer.args.getStrokes().map((stroke) => stroke.id).includes(id), true)
  room.tick(5000)
  eq(sets.at(-1), [], '뗀 뒤에는 더 보내지 않는다')

  // 짧은 선은 조각을 내지 않는다
  const count = sets.length
  t.draw([[100, 600], [200, 600]])
  room.tick(1000)
  eq(sets.length, count)
})

test('2. 버린 선은 조각을 지우고, 학생은 0.5초 뒤에 미리 보기를 뺀다. 읽을 수 없는 조각과 다른 페이지의 조각은 그리지 않는다', async () => {
  const { room, t, s, sets } = await setup()
  t.down(100, 300)
  t.move(zigzag(120, 8))
  room.tick(LIVE.startMs)
  const id = readWetChunks(sets[0]).id
  const chunk = sets[0][0]
  t.cancel('second-finger')
  eq([sets.at(-1), t.layer().size, liveIds(s)], [[], 0, [id]], '조각만 사라졌다: 확정된 선이 따로 올 수 있으니 잠깐 둔다')
  room.tick(LIVE.graceMs - 1)
  eq(liveIds(s), [id])
  room.tick(1)
  eq(liveIds(s), [])

  // 첫 조각을 읽을 수 없으면 무시한다. 첫 조각(c000)이 없는 묶음은 저장소가 걸러 빈 묶음으로 온다
  const calls = s.calls.length
  room.store.live.publish(0, '망가진 조각')
  room.store.live.publish(1, 'abc')
  room.store.live.clear()
  room.store.live.publish(1, chunk)
  eq(s.calls.slice(calls).filter((c) => c[0] === 'setLive' && c[1].length > 0), [])
  room.store.live.clear()

  // 다른 자료·페이지의 조각은 지금 화면에 그리지 않는다
  room.store.live.publish(0, chunk.replace(' m1/p001:', ' m1/p002:'))
  eq(liveIds(s), [])
  room.store.live.publish(0, chunk)
  eq(liveIds(s), [id])
  // 학생은 조각을 내지 않는다 (교사만 낸다)
  room.store.live.clear()
  const count = sets.length
  s.down(100, 100)
  s.move(zigzag(120, 8))
  room.tick(1000)
  s.up()
  eq(sets.length, count)
})

test('3. 조절점 한도에서 나뉜 선은 새 선으로 c000부터 다시 나가고, 끊겨 있으면 내보내지 않는다', async () => {
  const { room, t, sets } = await setup({ maxControlPoints: 8 })
  t.down(100, 300)
  for (let i = 0; i < 6; i++) {
    t.move(zigzag(120 + i * 100, 5))
    room.tick(i === 0 ? LIVE.startMs : LIVE.everyMs)
  }
  t.up()
  const ids = new Set()
  for (const set of sets) {
    if (!set.length) continue
    const read = readWetChunks(set)
    const data = t.layer().get(read.id)
    if (!data) continue // 나뉜 직후에 떼어, 이어받은 점 하나뿐이라 넣지 않은 마지막 선
    ids.add(read.id)
    ok(data.startsWith(set.join('').split(':')[1]), '나뉜 선마다 조각 = 그 선 글자열의 앞부분')
  }
  ok(ids.size >= 2 && t.layer().size > ids.size - 1, `여러 선으로 나뉘어 나갔다 (${ids.size})`)
  eq(sets.at(-1), [])

  // 끊긴 교사: 그리기와 저장은 그대로 하고, 조각만 내지 않는다. 상태의 connected가 거짓이다
  const offline = { ...room.store, connection: { connected: false, everConnected: true, subscribe: () => () => {} } }
  const cut = makeKit({ store: offline, role: 'teacher', clock: room.clock, seed: 99 })
  await flush()
  eq(st(cut).connected, false)
  const count = sets.length
  cut.down(100, 700)
  cut.move(zigzag(120, 8))
  room.tick(1000)
  cut.up()
  eq([sets.length, cut.layer().size > t.layer().size - 1], [count, true])
})
