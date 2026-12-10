// 수업 도구의 계산 (docs/board-design.md 23장): 타이머·초시계 값, 뽑기·섞기, 함께 보는 화면의 장면.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_CARDS, SHUFFLE_MS, clockText, draw, elapsedText, formatOpen, formatPick, parseOpen, parsePick, parseTimer, parseWatch, pickScene, poolOf, randomBelow, shuffled, timerLeft, timerPaused, timerRunning, watchElapsed, watchPaused, watchRunning } from '../../src/lib/tools.js'

test('타이머: 가는 중·멈춤을 오가도 남은 시간이 이어지고, 틀린 값은 없는 것으로 본다', () => {
  const t0 = 1_800_000_000_000
  const run = parseTimer(timerRunning(300000, t0 + 300000))
  assert.equal(timerLeft(run, t0), 300000)
  assert.equal(timerLeft(run, t0 + 1234), 298766)
  assert.equal(timerLeft(run, t0 + 999999), 0)
  assert.equal(timerLeft(run, t0 - 5000), 300000) // 시계가 조금 늦은 기기에서도 맞춘 시간을 넘지 않는다
  const paused = parseTimer(timerPaused(300000, 120000))
  assert.equal(timerLeft(paused, t0 + 5e6), 120000)
  for (const bad of [null, 5, '', 'r 1', 'x 1 2', 'r -1 5', 'p 1 2 3']) assert.equal(parseTimer(bad), null)
})

test('시계 글자: 맞춘 시간부터 보이고 정말 끝났을 때만 00:00', () => {
  assert.equal(clockText(300000), '05:00')
  assert.equal(clockText(299999), '05:00')
  assert.equal(clockText(1), '00:01')
  assert.equal(clockText(0), '00:00')
  assert.equal(clockText(99 * 60000 + 59000), '99:59')
  assert.equal(elapsedText(0), '00:00.0')
  assert.equal(elapsedText(187450), '03:07.4')
  assert.equal(elapsedText(3723400), '1:02:03.4')
})

test('초시계: 멈췄다 다시 가도 쌓인다', () => {
  const w = parseWatch(watchRunning(5000, 1000000))
  assert.equal(watchElapsed(w, 1002500), 7500)
  assert.equal(watchElapsed(parseWatch(watchPaused(7500)), 9e9), 7500)
  for (const bad of [null, 'r 1', 'p', 'p x']) assert.equal(parseWatch(bad), null)
})

const below = (seed) => {
  let x = seed
  return (n) => {
    x = (x * 1103515245 + 12345) % 2147483648
    return x % n
  }
}

test('뽑기: 중복 없이 뽑으면 겹치지 않고, 앞서 뽑힌 학생은 빠지고, 남은 사람까지만 뽑는다', () => {
  const people = ['a', 'b', 'c', 'd', 'e']
  const first = draw(poolOf(people, [], false), 3, false, below(7))
  assert.equal(new Set(first).size, 3)
  const rest = poolOf(people, first, false)
  assert.equal(rest.length, 2)
  const second = draw(rest, 3, false, below(9))
  assert.deepEqual([...first, ...second].sort(), people)
  assert.deepEqual(draw([], 3, false), [])
  assert.deepEqual(draw([], 3, true), [])
})

test('뽑기: 중복을 허용하면 대상보다 많이 뽑을 수 있고 앞서 뽑힌 학생도 다시 나온다', () => {
  assert.deepEqual(poolOf(['a', 'b'], ['a', 'b'], true), ['a', 'b'])
  const out = draw(['a', 'b'], 10, true, below(3))
  assert.equal(out.length, 10)
  assert.ok(out.every((x) => x === 'a' || x === 'b'))
})

test('난수는 고르다: 다섯 명을 2만 번 뽑으면 저마다 20% 안팎이고, 섞은 자리도 고르다', () => {
  const seen = [0, 0, 0, 0, 0]
  for (let i = 0; i < 20000; i++) seen[randomBelow(5)]++
  for (const n of seen) assert.ok(Math.abs(n / 20000 - 0.2) < 0.02, String(seen))
  const firsts = [0, 0, 0, 0]
  for (let i = 0; i < 20000; i++) firsts[shuffled([0, 1, 2, 3])[0]]++
  for (const n of firsts) assert.ok(Math.abs(n / 20000 - 0.25) < 0.02, String(firsts))
  const xs = [0xffffffff, 4] // 범위를 넘는 값(나머지 쏠림)은 버리고 다시 뽑는다
  assert.equal(randomBelow(3, () => xs.shift()), 1)
})

test('함께 보는 값: 시작 전에는 이름이 없고, 시작하면 순서와 앞 기록이 이어진다', () => {
  const wait = parsePick(formatPick({ kind: 'pick', count: 2, of: 25, before: ['1번 가', '2번 나'] }))
  assert.deepEqual(wait, { kind: 'pick', count: 2, of: 25, base: 2, before: ['1번 가', '2번 나'], names: null, at: 0 })
  const go = parsePick(formatPick({ kind: 'pick', count: 2, of: 25, before: ['1번 가'], names: ['3번 다', '4번 라'], at: 123.4 }))
  assert.equal(go.base, 1)
  assert.equal(go.at, 123)
  assert.deepEqual(go.names, ['3번 다', '4번 라'])
  const mix = parsePick(formatPick({ kind: 'mix', names: ['가', '나', '다'], at: 5 }))
  assert.equal(mix.kind, 'mix')
  assert.equal(mix.count, 3)
  for (const bad of [null, 'x', '{}', '[]', 'null', '{"k":"s","n":[]}', '{"k":"p","c":0}', '{"k":"p","c":999}', '{"k":"s","n":[1]}']) assert.equal(parsePick(bad), null, bad)
})

test('함께 보는 값은 긴 이름·긴 기록에도 4000자를 넘지 않고, 순서 번호는 그대로다', () => {
  const long = Array.from({ length: 200 }, (_, i) => `${i}번 ${'"가'.repeat(30)}`)
  const text = formatPick({ kind: 'pick', count: 60, of: 60, before: long, names: long.slice(0, 60), at: Date.now() })
  assert.ok(text.length <= 4000, String(text.length))
  const back = parsePick(text)
  assert.equal(back.base, 200)
  assert.equal(back.names.length, MAX_CARDS)
  assert.ok(formatPick({ kind: 'mix', names: long, at: Date.now() }).length <= 4000)
})

test('긴 이름은 40자까지 자르지 않는다', () => {
  const name = '5번 KONSTANTINOVSKAYA ALEKSANDRA'
  assert.deepEqual(parsePick(formatPick({ kind: 'mix', names: [name], at: 1 })).names, [name])
  const many = Array.from({ length: 35 }, (_, i) => `${i + 1}번 KONSTANTINOVSKAYA ALEKSANDRA`)
  assert.deepEqual(parsePick(formatPick({ kind: 'mix', names: many, at: 1 })).names, many)
})

test('장면: 섞기 → 하나씩 → 끝. 많이 뽑아도 11초 안에 끝난다', () => {
  assert.equal(pickScene(0, 3).phase, 'shuffle')
  const one = pickScene(SHUFFLE_MS, 3)
  assert.deepEqual([one.phase, one.shown], ['reveal', 1])
  assert.equal(pickScene(SHUFFLE_MS + 900, 3).shown, 2)
  assert.deepEqual(pickScene(SHUFFLE_MS + 1800, 3), { phase: 'done', shown: 3, next: null })
  assert.equal(pickScene(11000, 60).phase, 'done')
  assert.equal(pickScene(SHUFFLE_MS, 1).phase, 'done')
})

test('열린 카드 표시', () => {
  assert.equal(formatOpen([true, false, true]), '101')
  assert.deepEqual(parseOpen('101', 4), [true, false, true, false])
  assert.deepEqual(parseOpen(null, 2), [false, false])
})
