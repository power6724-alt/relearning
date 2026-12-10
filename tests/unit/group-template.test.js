// 수업 설계의 모둠 자료 줄(틀) 시험 (docs/board-design.md 22.3): 만들기·읽기, 저장·복사·엔진을 거쳐도 틀 칸이 그대로 남는가.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatEntry, parseEntry } from '../../src/board/engine/materials.js'
import { readTemplate, templateLine, templateSummary } from '../../src/pages/live/group/groupTemplate.js'

const eq = assert.deepStrictEqual
const BOOK = JSON.stringify({ k: 'p', t: '가짜 교재', n: 3, o: 1, z: { width: 960, height: 540 }, f: 'AKfycbFAKE/1abc' })

test('틀 만들기: 랜덤·이름순·저장한 구성(이름만, 없는 반은 랜덤), 교재 하나', () => {
  eq(templateLine({ topic: ' 토론 ', n: 2, mode: 'name' }), { k: 'g', t: '토론', n: 2, mode: 'name' })
  eq(templateLine({ topic: '토론', n: 4, mode: 'team', team: ' 가 구성 ' }), { k: 'g', t: '토론', n: 4, mode: 'random', team: '가 구성' })
  const withBook = templateLine({ topic: '토론', n: 3, mode: 'random', book: BOOK })
  eq(withBook.bk, { k: 'p', t: '가짜 교재', n: 3, z: { width: 960, height: 540 }, f: 'AKfycbFAKE/1abc' })
  // 쪽마다 크기(zs)가 줄 한도를 넘기면 뺀다
  const zs = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [String(i), { width: 595.28, height: 841.89 }]))
  const long = templateLine({ topic: '토론', n: 3, mode: 'random', book: { ...JSON.parse(BOOK), zs } })
  assert.equal(long.bk.zs, undefined)
  assert.ok(JSON.stringify(long).length < 2000)
  // 교재가 아닌 줄(화이트보드)은 교재로 담지 않는다
  eq(templateLine({ topic: '토론', n: 2, mode: 'random', book: '{"k":"w","t":"화이트보드"}' }).bk, undefined)
  for (const bad of [{ topic: '', n: 2 }, { topic: '가', n: 0 }, { topic: '가', n: 41 }, { topic: '가', n: 1.5 }, { topic: '가', n: 2, mode: 'team', team: ' ' }]) {
    assert.throws(() => templateLine(bad), (e) => e.code === 'bad-input' && /[가-힣]/.test(e.message))
  }
})

test('설계 저장(o를 매김) → 방으로 복사 → 엔진이 읽고 다시 써도 틀 칸이 그대로, 방에서 틀을 읽는다', () => {
  const raw = templateLine({ topic: '토론', n: 3, mode: 'team', team: '가 구성', book: BOOK })
  const saved = JSON.stringify({ ...raw, o: 2 }) // LessonEditor의 저장과 같은 모양 (saveLesson·enterLesson은 글자열을 그대로 둔다)
  const entry = parseEntry(saved)
  eq([entry.kind, entry.title, entry.order], ['group', '토론', 2])
  eq(entry.extra, { n: 3, mode: 'random', team: '가 구성', bk: raw.bk })
  const rewritten = formatEntry({ kind: 'group', title: entry.title, order: 5, extra: entry.extra })
  eq(JSON.parse(rewritten), { k: 'g', t: '토론', o: 5, n: 3, mode: 'random', team: '가 구성', bk: raw.bk })
  const template = readTemplate(rewritten)
  eq({ ...template, book: { title: template.book.title } }, { topic: '토론', n: 3, mode: 'random', team: '가 구성', book: { title: '가짜 교재' } })
  eq(JSON.parse(template.book.line), { ...raw.bk, o: 1 }) // 모둠 판의 m1이 될 교재 줄
})

test('틀이 없는 모둠 자료(수업 중에 만든 것)와 이상한 줄은 null, 설명 글', () => {
  assert.equal(readTemplate('{"k":"g","t":"모둠 판 시험","o":7}'), null)
  assert.equal(readTemplate('{"k":"g","t":"x","o":1,"n":99}'), null)
  assert.equal(readTemplate('{"k":"w","t":"화이트보드","o":1}'), null)
  assert.equal(readTemplate('깨진 줄'), null)
  assert.equal(readTemplate(undefined), null)
  eq(readTemplate('{"k":"g","t":"x","o":1,"n":2,"mode":"이상함"}'), { topic: 'x', n: 2, mode: 'random', team: null, book: null })
  assert.equal(templateSummary({ k: 'g', t: '토론', n: 2, mode: 'name' }), '모둠 수업 · 2모둠 · 이름순 · 화이트보드')
  assert.equal(templateSummary(templateLine({ topic: '토론', n: 3, mode: 'team', team: '가 구성', book: BOOK })), '모둠 수업 · 3모둠 · 구성 "가 구성" · 가짜 교재')
})
