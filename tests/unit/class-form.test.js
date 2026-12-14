// 엑셀 없이 반 만들기·이름 붙여 넣기 계산 (src/lib/classForm.js). 이름은 모두 가짜다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classPlan, parsePasted } from '../../src/lib/classForm.js'

const eq = assert.deepStrictEqual
const message = (fn) => {
  try {
    fn()
  } catch (error) {
    return error.message
  }
  return ''
}

test('학년·반: 이름과 학번 앞자리가 정해지고, 같은 반은 또 만들지 않는다', () => {
  eq(classPlan({ kind: 'number', grade: '1', no: '8' }), { name: '1학년 8반', p: '108', o: 8 })
  eq(classPlan({ kind: 'number', grade: 3, no: ' 12 ' }), { name: '3학년 12반', p: '312', o: 12 })
  eq(classPlan({ kind: 'number', grade: '1', no: '11반' }), { name: '1학년 11반', p: '111', o: 11 })
  eq(classPlan({ kind: 'number', grade: '1', no: '9 반' }), { name: '1학년 9반', p: '109', o: 9 })
  assert.match(message(() => classPlan({ kind: 'number', grade: '1', no: '8' }, [{ name: '1학년 8반', p: '108' }])), /이미 있어요/)
  assert.match(message(() => classPlan({ kind: 'number', grade: '', no: '8' })), /학년을 골라/)
  for (const no of ['', '0', '100', '1.5', '가', '반', '8반반']) assert.match(message(() => classPlan({ kind: 'number', grade: '2', no })), /1부터 99/)
})

test('학번 반: 적은 이름 그대로, 학번 앞자리는 비운다', () => {
  eq(classPlan({ kind: 'sid', name: '  한국사  탐구 ' }), { name: '한국사 탐구', p: '', o: 0 })
  assert.match(message(() => classPlan({ kind: 'sid', name: ' ' })), /1~20자/)
  assert.match(message(() => classPlan({ kind: 'sid', name: '가'.repeat(21) })), /1~20자/)
  assert.match(message(() => classPlan({ kind: 'sid', name: '동아리' }, [{ name: '동아리', p: '' }])), /이미 있어요/)
})

test('이름만 붙여 넣으면 1번부터 차례로, 명단이 있으면 그다음 번호부터', () => {
  eq(parsePasted('가짜하나\n\n 가짜  둘 \r\n가짜셋', '108'), {
    add: [
      { sid: 'u10801', no: '1', name: '가짜하나' },
      { sid: 'u10802', no: '2', name: '가짜 둘' },
      { sid: 'u10803', no: '3', name: '가짜셋' },
    ],
    problems: [],
  })
  eq(parsePasted('가짜넷', '108', { u10801: '가', u10803: '다' }).add, [{ sid: 'u10804', no: '4', name: '가짜넷' }])
})

test('번호와 이름: 엑셀 두 칸(탭), 빈칸, "3번", "4." 모두 받는다', () => {
  eq(
    parsePasted('1\t가짜하나\n3번 가짜셋\n4. 가짜넷\n가짜다섯', '108').add.map((s) => `${s.no}:${s.name}`),
    ['1:가짜하나', '3:가짜셋', '4:가짜넷', '5:가짜다섯'],
  )
})

test('받지 않는 줄은 까닭을 알린다', () => {
  const { problems } = parsePasted('2 가짜\n2 또가짜\n100 가짜\n7\n' + '나'.repeat(41), '108', { u10801: '있음' })
  eq(problems.length, 4)
  assert.match(problems[0], /2번째 줄: 이미 명단에 있는 번호예요\(2번\)/)
  assert.match(problems[1], /3번째 줄: 번호는 1부터 99/)
  assert.match(problems[2], /4번째 줄: 이름이 없어요/)
  assert.match(problems[3], /5번째 줄: 이름은 40자/)
  assert.match(parsePasted('1 가짜', '108', { u10801: '있음' }).problems[0], /번호예요\(1번\)/)
  assert.match(parsePasted('가\n'.repeat(201), '108').problems[0], /200명까지/)
})

test('학번 반: 학번을 꼭 적고, 학번 그대로 넣는다', () => {
  eq(parsePasted('10805 가짜하나\n20311\t가짜둘', '').add, [
    { sid: 'u10805', no: '10805', name: '가짜하나' },
    { sid: 'u20311', no: '20311', name: '가짜둘' },
  ])
  assert.match(parsePasted('가짜하나', '').problems[0], /학번을 이름 앞에/)
  assert.match(parsePasted('12 가짜', '').problems[0], /3~8자리/)
  assert.match(parsePasted('10805 가짜', '', { u10805: '있음' }).problems[0], /학번이에요\(10805\)/)
})
