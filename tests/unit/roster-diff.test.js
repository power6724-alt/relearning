// 명단 견주기 시험 (docs/board-design.md 17.9). 이름은 모두 가짜다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rosterDiff, tooDifferent } from '../../src/lib/rosterDiff.js'

const eq = assert.deepStrictEqual

test('rosterDiff: 더함·빠짐·이름 바뀜·그대로를 학번 순서로', () => {
  const current = { u10803: '학생03', u10801: '학생01', u10802: '학생02', u10810: '학생10', u10805: '학생05' }
  const next = { u10812: '새학생12', u10802: '학생02', u10801: '바뀐01', u10810: '바뀐10', u10804: '새학생04', u10803: '학생03' }
  eq(rosterDiff(current, next), {
    add: [
      { sid: 'u10804', name: '새학생04' },
      { sid: 'u10812', name: '새학생12' },
    ],
    remove: ['u10805'],
    rename: [
      { sid: 'u10801', name: '바뀐01', from: '학생01' },
      { sid: 'u10810', name: '바뀐10', from: '학생10' },
    ],
    same: 2,
  })
  // 같은 명단이면 달라지는 것이 없다
  eq(rosterDiff(current, { ...current }), { add: [], remove: [], rename: [], same: 5 })
  // 빈 반에 처음 올리기 / 모두 빼기
  eq(rosterDiff(null, { u10802: '나', u10801: '가' }), {
    add: [
      { sid: 'u10801', name: '가' },
      { sid: 'u10802', name: '나' },
    ],
    remove: [],
    rename: [],
    same: 0,
  })
  eq(rosterDiff({ u10802: '나', u10801: '가' }, undefined), { add: [], remove: ['u10801', 'u10802'], rename: [], same: 0 })
  // 자릿수가 다른 학번은 짧은 것이 앞
  eq(rosterDiff({}, { u10805: '다', u905: '가', u1205: '나' }).add.map((s) => s.sid), ['u905', 'u1205', 'u10805'])
})

test('rosterDiff: 이름은 빈칸을 다듬어 견주고, 빈 이름은 없는 것으로 본다', () => {
  const diff = rosterDiff(
    { u10801: 'FAKE  NAME (가나다)', u10802: ' 학생02 ', u10803: '학생03', u10804: '학생04' },
    { u10801: ' FAKE NAME\n(가나다) ', u10802: '학생02', u10803: '학생 03', u10804: '   ', u10805: '  새  학생 ', u10806: '' },
  )
  eq(diff, {
    add: [{ sid: 'u10805', name: '새 학생' }],
    remove: ['u10804'],
    rename: [{ sid: 'u10803', name: '학생 03', from: '학생03' }],
    same: 2,
  })
})

test('tooDifferent: 있던 학생의 절반 넘게 빠지거나 바뀌면 참 (4명부터)', () => {
  const diff = (rename, remove) => ({ add: [], rename: new Array(rename).fill({}), remove: new Array(remove).fill('u1'), same: 0 })
  eq(tooDifferent(diff(0, 0), 25), false)
  eq(tooDifferent(diff(6, 6), 25), false, '12 / 25: 절반 이하')
  eq(tooDifferent(diff(6, 7), 25), true, '13 / 25: 절반 넘음')
  eq(tooDifferent(diff(13, 0), 26), false, '꼭 절반은 넘은 것이 아니다')
  eq(tooDifferent(diff(13, 1), 26), true)
  eq(tooDifferent(diff(0, 14), 26), true)
  eq(tooDifferent(diff(2, 1), 3), false, '4명이 안 되는 반은 묻지 않는다')
  eq(tooDifferent(diff(2, 1), 4), true)
  eq(tooDifferent(diff(0, 0), 0), false)
  // 더하는 학생은 세지 않는다
  eq(tooDifferent({ add: new Array(30).fill({}), rename: [], remove: [], same: 25 }, 25), false)
  // rosterDiff의 결과를 그대로 넣는다: 새 학년도의 명단(번호는 같고 이름이 모두 다름)
  const old = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`u108${String(i + 1).padStart(2, '0')}`, `작년${i}`]))
  const fresh = Object.fromEntries(Object.keys(old).map((sid, i) => [sid, `올해${i}`]))
  eq(tooDifferent(rosterDiff(old, fresh), 10), true)
  eq(tooDifferent(rosterDiff(old, { ...old, u10811: '전입생' }), 10), false)
})
