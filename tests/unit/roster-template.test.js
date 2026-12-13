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

test('양식에 이름을 넣으면: 넣은 반만, 번호대로 읽고 빈 반은 한 줄로 알린다', async () => {
  const { sheets } = await readXlsx(readFileSync(TEMPLATE))
  const rows = sheets[0].rows.map((row) => [...row])
  const head = rows.findIndex((row) => row[0] === '번호')
  assert.deepEqual(rows[head].slice(0, 11), ['번호', ...Array.from({ length: 10 }, (_, i) => `${i + 1}반`)])
  rows[head + 1][1] = '가짜하나'
  rows[head + 2][1] = '가짜둘'
  rows[head + 40][3] = '가짜셋' // 40번
  const roster = findRoster(rows)
  assert.deepEqual(roster.classes, [
    { no: 1, label: '1반', students: [{ no: 1, name: '가짜하나' }, { no: 2, name: '가짜둘' }] },
    { no: 3, label: '3반', students: [{ no: 40, name: '가짜셋' }] },
  ])
  assert.deepEqual(roster.warnings, ['2반, 4반, 5반, 6반, 7반, 8반, 9반, 10반에는 이름이 없어서 뺐어요.'])
})
