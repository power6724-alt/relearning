// 교재 받기의 only (필기 열람): 연 교재 하나만 받고, 수업의 다른 교재는 뒤에서 받지 않는다. 판서 화면(only 없음)은 그대로.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBookFetcher } from '../../src/pages/board/useBookFiles.js'

const MATS = ['m1', 'm2', 'm3'].map((id) => ({ id, kind: 'pdf', fileRef: `ref-${id}`, bytes: 10, status: 'nofile', title: id }))

function setup(only, role = 'review') {
  const fetched = []
  const warmed = []
  const bookFiles = {
    fetchBook: async (ref) => (fetched.push(ref), new Blob(['%PDF'])),
    warmBook: (ref) => warmed.push(ref),
  }
  const engine = { getState: () => ({ materials: MATS, materialId: 'm2' }), attachPdfFile: () => new Promise(() => {}) }
  const fetcher = createBookFetcher()
  fetcher.connect(engine, bookFiles, () => {}, role, only)
  return { fetcher, fetched, warmed }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('only가 있으면 연 교재 하나만 받는다 (다른 교재는 뒤에서도 받지 않고, 미리 저장도 없다)', async () => {
  const { fetcher, fetched, warmed } = setup('m2')
  for (let i = 0; i < 4; i++) {
    fetcher.sync(MATS, 'm2')
    await tick()
  }
  assert.deepStrictEqual([...new Set(fetched)], ['ref-m2']) // 붙일 때 기기 보관함에서 다시 꺼내는 것도 같은 교재
  assert.deepStrictEqual(warmed, [])
})

test('only가 없으면(판서 화면) 보는 교재와 뒤에서 다음 교재를 받는다. 선생님은 미리 저장도 한다', async () => {
  const { fetcher, fetched, warmed } = setup(null, 'teacher')
  for (let i = 0; i < 4; i++) {
    fetcher.sync(MATS, 'm2')
    await tick()
  }
  assert.deepStrictEqual(fetched.slice(0, 3), ['ref-m2', 'ref-m1', 'ref-m3'])
  assert.deepStrictEqual(warmed.length, 3)
})
