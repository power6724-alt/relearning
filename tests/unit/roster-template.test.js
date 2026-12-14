// 명단 엑셀 빈 양식(public/roster-template.xlsx)을 리러닝이 그대로 알아보는가.
// 양식을 고치면 node tools/roster-template.mjs 로 다시 만든다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { findRoster, readXlsx } from '../../src/lib/xlsxRoster.js'

const TEMPLATE = new URL('../../public/roster-template.xlsx', import.meta.url)

test('빈 양식: 이름이 없으면 명단이 없다(반이 만들어지지 않는다)', async () => {
  const { sheets } = await readXlsx(readFileSync(TEMPLATE))
  assert.equal(sheets.length, 1)
  assert.equal(findRoster(sheets[0].rows), null)
})

/** 양식의 줄들 (고칠 수 있게 베낀 것)과 머리줄의 자리 */
async function templateRows() {
  const { sheets } = await readXlsx(readFileSync(TEMPLATE))
  const rows = sheets[0].rows.map((row) => [...row])
  return { rows, head: rows.findIndex((row) => row[0] === '번호') }
}

test('양식의 반 이름 칸은 비어 있고 첫 칸에만 흐린 예시, 번호는 1~40', async () => {
  const { rows, head } = await templateRows()
  assert.deepEqual(rows[head].slice(0, 2), ['번호', '예: 8반'])
  assert.ok(rows[head].slice(2).every((cell) => cell === ''), '나머지 반 이름 칸은 비어 있다')
  assert.deepEqual(rows.slice(head + 1, head + 41).map((row) => row[0]), Array.from({ length: 40 }, (_, i) => String(i + 1)))
})

test('반 이름을 적고 이름을 넣으면: 적은 반만 번호대로 읽고, 이름 없는 반은 한 줄로 알린다', async () => {
  const { rows, head } = await templateRows()
  rows[head][1] = '8반'
  rows[head][2] = '12반'
  rows[head][3] = '13반'
  rows[head][4] = '14반'
  rows[head + 1][1] = '가짜하나'
  rows[head + 2][1] = '가짜둘'
  rows[head + 40][2] = '가짜셋' // 40번
  const roster = findRoster(rows)
  assert.deepEqual(roster.classes, [
    { no: 8, label: '8반', students: [{ no: 1, name: '가짜하나' }, { no: 2, name: '가짜둘' }] },
    { no: 12, label: '12반', students: [{ no: 40, name: '가짜셋' }] },
  ])
  assert.deepEqual(roster.warnings, ['13반, 14반에는 이름이 없어서 뺐어요.'])
})

test('반 하나만 적어도 읽고, 흐린 예시를 고치지 않은 칸 아래의 이름은 알린다', async () => {
  const { rows, head } = await templateRows()
  rows[head][3] = '11반'
  rows[head + 1][3] = '가짜넷'
  rows[head + 1][1] = '예시 아래'
  const roster = findRoster(rows)
  assert.deepEqual(roster.classes, [{ no: 11, label: '11반', students: [{ no: 1, name: '가짜넷' }] }])
  assert.equal(roster.warnings.length, 1)
  assert.match(roster.warnings[0], /'예: 8반' 칸 아래의 이름은 읽지 않았어요/)
})
