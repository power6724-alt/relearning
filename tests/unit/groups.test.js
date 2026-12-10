// 모둠 수업의 순수 함수 (docs/board-design.md 22.3, 22.5): 모둠 키, 편성(랜덤·이름순·저장한 구성 불러오기), 모둠별 목록, cfg 글자열.
import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_GROUPS, applyTeam, composeByName, composeRandom, formatCfg, groupKey, groupLine, groupNo, groupScope, membersOf, parseCfg } from '../../src/lib/groups.js'
import { rng } from './engine-kit.js'

const eq = assert.deepStrictEqual
const students = (count) => Array.from({ length: count }, (_, i) => ({ who: `u108${String(i + 1).padStart(2, '0')}`, name: `학생${String(i + 1).padStart(2, '0')}` }))
const sizes = (assignment, n) => Array.from({ length: n }, (_, i) => Object.values(assignment).filter((g) => g === groupKey(i + 1)).length)

test('모둠 키와 번호', () => {
  eq([groupKey(3), groupKey(40), groupKey(0), groupKey(41), groupKey(1.5)], ['g03', 'g40', null, null, null])
  eq([groupNo('g03'), groupNo('g40'), groupNo('g00'), groupNo('g41'), groupNo('g3'), groupNo(3)], [3, 40, null, null, null, null])
  eq(MAX_GROUPS, 40)
})

test('랜덤 편성: 모두 들어가고 모둠 인원은 많아야 1명 차이. 같은 씨앗이면 같은 결과', () => {
  for (const [count, n, expected] of [
    [27, 2, [14, 13]],
    [27, 6, [5, 5, 5, 4, 4, 4]],
    [25, 25, Array(25).fill(1)],
  ]) {
    const result = composeRandom(students(count), n, rng(count))
    eq(Object.keys(result).length, count)
    eq(sizes(result, n), expected, `${count}명 ${n}모둠`)
  }
  eq(composeRandom(students(27), 6, rng(7)), composeRandom(students(27), 6, rng(7)))
  assert.notDeepEqual(composeRandom(students(27), 6, rng(7)), composeByName(students(27), 6), '섞인다')
  // 사람보다 모둠이 많으면 뒤 모둠은 비어 있다 (늦게 온 게스트를 넣을 수 있다)
  eq(sizes(composeRandom(students(3), 5, rng(1)), 5), [1, 1, 1, 0, 0])
  eq(composeRandom([], 3), {})
  for (const bad of [0, 41, 2.5, '3']) assert.throws(() => composeRandom(students(3), bad), { code: 'bad-input' })
})

test('이름순 편성: 가나다순으로 1모둠부터 채운다', () => {
  const people = [
    { who: 'u10803', name: '다나' },
    { who: 'u10801', name: '가람' },
    { who: 'gGUEST1', name: '나래' },
    { who: 'u10802', name: '라온' },
    { who: 'u10804', name: '마루' },
  ]
  eq(composeByName(people, 2), { u10801: 'g01', gGUEST1: 'g01', u10803: 'g01', u10802: 'g02', u10804: 'g02' })
})

test('저장한 구성 불러오기: 새로 온 학생은 가장 적은 모둠에, 전학 간 학생은 빠진다', () => {
  const team = { n: 3, who: { u10801: 'g01', u10802: 'g01', u10803: 'g02', u10804: 'g03', u10805: 'g03', u10899: 'g02' } }
  const today = students(5).concat([{ who: 'u10806' }, { who: 'gGUEST1' }])
  const result = applyTeam(today, team)
  eq(result, { u10801: 'g01', u10802: 'g01', u10803: 'g02', u10804: 'g03', u10805: 'g03', u10806: 'g02', gGUEST1: 'g01' })
  assert.ok(!('u10899' in result), '전학 간 학생')
  // 모둠 수보다 큰 모둠에 있던 사람도 새로 온 사람처럼
  eq(applyTeam([{ who: 'u10801' }], { n: 1, who: { u10801: 'g05' } }), { u10801: 'g01' })
  assert.throws(() => applyTeam([], { n: 0, who: {} }), { code: 'bad-input' })
})

test('모둠별 목록: 학생은 번호순, 그 뒤에 게스트', () => {
  eq(membersOf({ gZed: 'g01', u10810: 'g01', u10802: 'g01', u10805: 'g02', bad: 'x1' }), { g01: ['u10802', 'u10810', 'gZed'], g02: ['u10805'] })
})

test('cfg 글자열: 오가고, 틀린 것은 null', () => {
  const cfg = { topic: '  임진왜란  ', n: 6, mode: 'manual', bookMode: 'each' }
  const text = formatCfg(cfg)
  eq(JSON.parse(text), { t: '임진왜란', n: 6, mode: 'manual', bm: 'each' })
  eq(parseCfg(text), { topic: '임진왜란', n: 6, mode: 'manual', bookMode: 'each' })
  for (const bad of [null, 'x', '{}', '{"t":"a","n":0,"mode":"random","bm":"one"}', '{"t":"a","n":2,"mode":"x","bm":"one"}', '{"t":"a","n":2,"mode":"random","bm":"x"}']) eq(parseCfg(bad), null, String(bad))
  assert.throws(() => formatCfg({ ...cfg, mode: 'x' }), { code: 'bad-input' })
  assert.throws(() => formatCfg({ ...cfg, n: 41 }), { code: 'bad-input' })
})

test('자료 줄과 저장소 자리', () => {
  eq(JSON.parse(groupLine({ title: ' 토론 ', order: 4 })), { k: 'g', t: '토론', o: 4 })
  eq(groupScope('rabcdefg', 'm5', 'g03'), { ink: 'gink/rabcdefg/m5/g03', mats: 'group/rabcdefg/m5/mats/g03', live: 'group/rabcdefg/m5/live/g03', wet: null, props: null })
})

test('[+ 화이트보드]의 줄은 규칙이 받는 줄과 같다', async () => {
  const { EXTRA_BOARD } = await import('../../src/lib/groups.js')
  const rules = await import('../../rules/build.mjs')
  eq(EXTRA_BOARD, rules.EXTRA_BOARD)
  eq(JSON.parse(EXTRA_BOARD).k, 'w')
})
