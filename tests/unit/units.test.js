// 단원 목록 글자열 시험 (docs/board-design.md 18.2 "단원 목록 글자열", 18.5). src/lib/units.js, src/config/defaultUnits.js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_UNITS } from '../../src/config/defaultUnits.js'
import { countUnits, findPath, parseUnits, splitPath, unitName, unitPath, unitTitle } from '../../src/lib/units.js'

const eq = assert.deepStrictEqual
// 나무를 [label, [자식들]] 모양으로 줄여 본다
const brief = (nodes) => nodes.map((node) => (node.children.length ? [node.label, brief(node.children)] : node.label))

test('들여쓰기: 빈칸 2개 또는 탭 1개가 한 단계. 홀수 빈칸은 내림, 빈 줄은 건너뜀', () => {
  const text = ['Ⅰ. 가', '  1. 나', '    1) 다', '', '   (2) 라', '\t2. 마', '\t\t가. 바', '  \t', 'Ⅱ. 사', '\r'].join('\n')
  // '   (2) 라'는 빈칸 3개 → 1단계(중단원)
  eq(brief(parseUnits(text)), [['Ⅰ. 가', [['1. 나', ['1) 다']], '(2) 라', ['2. 마', ['가. 바']]]], 'Ⅱ. 사'])
  eq(brief(parseUnits('A\r\n  B\r\n')), [['A', ['B']]], '윈도 줄바꿈')
  eq([parseUnits(''), parseUnits(null), parseUnits('\n \n')], [[], [], []])
})

test('두 단계 이상 깊은 줄은 가장 가까운 윗단원에 붙고, 맨 처음 줄이 들여 써 있어도 대단원이다. 오류를 내지 않는다', () => {
  eq(brief(parseUnits(['A', '      B', '  C', '        D'].join('\n'))), [['A', ['B', ['C', ['D']]]]])
  eq(brief(parseUnits('    처음\n그다음')), ['처음', '그다음'])
})

test('번호 떼기: Ⅰ. / I. / 1. / 1) / (1) / 가. / ①. 떼면 빈 이름은 그대로 둔다', () => {
  eq(
    ['Ⅰ. 일제 식민 통치', 'IV. 넷', '1. 하나', '12) 열둘', '(3) 셋', '가. 가나', '① 동그라미', '3·1 운동', '6·25 전쟁', '1.', '대한민국'].map(unitName),
    ['일제 식민 통치', '넷', '하나', '열둘', '셋', '가나', '동그라미', '3·1 운동', '6·25 전쟁', '1.', '대한민국'],
  )
  const [big] = parseUnits('Ⅲ. 민족 운동\n  3. 대한민국 임시 정부가 수립되다')
  eq([big.label, big.name, big.children[0].name], ['Ⅲ. 민족 운동', '민족 운동', '대한민국 임시 정부가 수립되다'])
})

test('수업명: 과목. 가장 깊이 고른 단원 이름(번호 뗌)', () => {
  eq(unitTitle('한국사2', ['Ⅰ. 일제 식민 통치와 민족 운동', '3. 민족 운동의 전개와 분화', '3. 대한민국 임시 정부가 수립되다']), '한국사2. 대한민국 임시 정부가 수립되다')
  eq(unitTitle('한국사2', ['Ⅰ. 일제 식민 통치와 민족 운동', '', '']), '한국사2. 일제 식민 통치와 민족 운동', '대단원만 골랐다')
  eq(unitTitle('한국사1', 'Ⅰ. 가|1. 나'), '한국사1. 나', '경로 글자열도 받는다')
  eq([unitTitle('한국사1', []), unitTitle('', ['1. 나']), unitTitle(null, null)], ['한국사1', '나', ''])
  eq(unitTitle('과목', ['가'.repeat(200)]).length, 100)
})

test('단원 경로: a|b|c로 잇고 나눈다. 뒤쪽 빈 칸은 버리고 이름 안의 |는 /로', () => {
  eq(unitPath(['Ⅰ. 가', '1. 나|다', '', '']), 'Ⅰ. 가|1. 나/다')
  eq([unitPath([]), unitPath(null), unitPath(['x'.repeat(400)]).length], ['', '', 300])
  eq([splitPath('a|b|c'), splitPath(''), splitPath(null)], [['a', 'b', 'c'], [], []])
  const tree = parseUnits('Ⅰ. 가\n  1. 나\n    1. 다\n  2. 라')
  eq(findPath(tree, 'Ⅰ. 가|1. 나|1. 다').map((node) => node.name), ['가', '나', '다'])
  eq(findPath(tree, ['가', '2. 라']).map((node) => node.label), ['Ⅰ. 가', '2. 라'], '번호가 바뀌어도 이름으로 찾는다')
  eq(findPath(tree, 'Ⅰ. 가|9. 없음|1. 다').length, 1, '못 찾으면 거기까지')
})

test('처음 목록(한국사1·한국사2): 대단원·중단원만 (소단원은 교과서마다 달라서 넣지 않는다)', () => {
  eq(Object.keys(DEFAULT_UNITS), ['한국사1', '한국사2'])
  eq(countUnits(parseUnits(DEFAULT_UNITS['한국사1'])), { big: 3, mid: 13, small: 0 })
  eq(countUnits(parseUnits(DEFAULT_UNITS['한국사2'])), { big: 3, mid: 13, small: 0 })
  const [first] = parseUnits(DEFAULT_UNITS['한국사2'])
  eq([first.label, first.children.length, first.children[2].children.length], ['Ⅰ. 일제 식민 통치와 민족 운동', first.children.length, 0])
  for (const text of Object.values(DEFAULT_UNITS)) assert.ok(text.length < 30000)
  eq(countUnits([]), { big: 0, mid: 0, small: 0 })
})
