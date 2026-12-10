// 지난 수업 목록의 한 줄 시험 (docs/board-design.md 20.3): 모양, 길이, 읽기, 잘못된 값.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatInfo } from '../../src/lib/lessons.js'
import { formatPast, parsePast, pastLine } from '../../src/lib/past.js'

const eq = assert.deepStrictEqual
const AT = Date.UTC(2026, 10, 30, 2, 48)

test('만들고 다시 읽으면 같다. 없는 칸(차시·끝낸 시각·학습주제)은 줄에 넣지 않는다', () => {
  const full = { title: '조선의 건국', no: 31, at: AT, end: AT + 50 * 60e3, topic: '건국 과정을 안다' }
  const text = formatPast(full)
  eq(JSON.parse(text), { t: '조선의 건국', no: 31, at: AT, end: AT + 50 * 60e3, topic: '건국 과정을 안다' })
  eq(parsePast(text), full)
  eq(JSON.parse(formatPast({ title: '수업', at: AT })), { t: '수업', at: AT })
  eq(parsePast(formatPast({ title: '  ', at: AT, no: null, end: null })), { title: '수업', no: null, at: AT, end: null, topic: '' })
})

test('2000자를 넘으면 학습주제, 그다음 수업명을 줄인다 (따옴표·줄바꿈처럼 길어지는 글자도)', () => {
  const long = formatPast({ title: '가'.repeat(100), no: 1, at: AT, end: AT, topic: '"\n'.repeat(1500) })
  assert.ok(long.length <= 2000, String(long.length))
  eq(parsePast(long).title, '가'.repeat(100))
  const huge = formatPast({ title: '"'.repeat(3000), at: AT, topic: 'x'.repeat(3000) })
  assert.ok(huge.length <= 2000)
  eq(parsePast(huge).topic, '')
  assert.ok(parsePast(huge).title.length > 100)
})

test('잘못된 값은 만들지 않고, 읽을 수 없는 줄은 null', () => {
  assert.throws(() => formatPast({ title: '수업' }), /시각/)
  assert.throws(() => formatPast({ title: '수업', at: -1 }))
  assert.throws(() => formatPast({ title: 3, at: AT }))
  assert.throws(() => formatPast({ title: '수업', at: AT, no: 0 }))
  assert.throws(() => formatPast({ title: '수업', at: AT, no: 1.5 }))
  assert.throws(() => formatPast({ title: '수업', at: AT, end: 'x' }))
  assert.throws(() => formatPast())
  for (const bad of [null, 3, '', 'not json', '[]', '{"t":"a"}', '{"t":"a","at":"x"}', '{"t":"a","at":0}']) eq(parsePast(bad), null, String(bad))
  eq(parsePast('{"t":5,"no":"3","at":1,"end":-2,"topic":7}'), { title: '수업', no: null, at: 1, end: null, topic: '' })
})

test('pastLine: 수업 정보(info 글자열)에서, 없으면 빈 수업("수업")', () => {
  const info = formatInfo({ title: '고려의 성립', no: 12, topic: '후삼국 통일', notice: '교과서 준비', at: AT + 1000 })
  eq(parsePast(pastLine(info, AT)), { title: '고려의 성립', no: 12, at: AT, end: null, topic: '후삼국 통일' })
  eq(parsePast(pastLine(null, AT)), { title: '수업', no: null, at: AT, end: null, topic: '' })
  eq(parsePast(pastLine('broken', AT)), { title: '수업', no: null, at: AT, end: null, topic: '' })
  eq(parsePast(pastLine({ title: '직접', no: 0 }, AT)).no, null)
})
