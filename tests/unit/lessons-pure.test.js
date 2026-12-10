// 수업 설계의 순수한 부분 시험 (docs/board-design.md 18.2 ~ 18.5): 키 모양, 대기 화면 정보, 차시 목록의 셈, PDF 정보.
// src/lib/lessons.js(순수 함수만), src/lib/pdfInfo.js(pdf.js 없이 쪽 크기 → 정보. pdf.js는 node에서 돌지 않는다)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseEntry } from '../../src/board/engine/materials.js'
import { formatInfo, isLessonId, isSubjectId, lessonStatus, lessonsOfClass, nextLesson, nextNumber, parseInfo } from '../../src/lib/lessons.js'
import { pdfEntry, pdfInfoOf, pdfTitle } from '../../src/lib/pdfInfo.js'
import { kstMs } from '../../src/lib/schedule.js'

const eq = assert.deepStrictEqual

test('키 모양: 과목 s + 7글자, 차시 l + 7글자', () => {
  eq([isSubjectId('sabcdefg'), isSubjectId('labcdefg'), isSubjectId('sabcdefi'), isSubjectId(null)], [true, false, false, false])
  eq([isLessonId('labcdefg'), isLessonId('sabcdefg'), isLessonId('labc'), isLessonId(undefined)], [true, false, false, false])
})

test('대기 화면 정보: JSON 글자열로 쓰고 읽는다. 2000자를 넘으면 공지 끝을 줄인다', () => {
  const at = kstMs('2026-12-03', '10:50')
  const text = formatInfo({ title: '한국사2. 대한민국 임시 정부가 수립되다', no: 6, topic: '임시 정부의 활동', notice: '교과서 준비', at })
  eq(JSON.parse(text), { t: '한국사2. 대한민국 임시 정부가 수립되다', no: 6, topic: '임시 정부의 활동', notice: '교과서 준비', at })
  eq(parseInfo(text), { title: '한국사2. 대한민국 임시 정부가 수립되다', no: 6, topic: '임시 정부의 활동', notice: '교과서 준비', at })
  const long = formatInfo({ title: '가'.repeat(100), no: 999, topic: '나'.repeat(200), notice: '"\n'.repeat(500), at })
  assert.ok(long.length <= 2000, `${long.length}자`)
  assert.ok(parseInfo(long).notice.length > 400, '공지는 들어갈 만큼 남는다')
  eq([parseInfo(null), parseInfo('{'), parseInfo('3')], [null, null, null])
  eq(parseInfo('{"t":1}'), { title: '', no: 0, topic: '', notice: '', at: null })
})

test('차시 목록의 셈: 상태(진행·종료·예정·지남), 반 카드의 다음 수업, 새 차시 번호, 반의 차시 목록', () => {
  const now = kstMs('2026-12-03', '12:00')
  const c = 'cabcdefg'
  const L = (id, no, s, entry, created = no) => ({ id, no, s, created, classes: entry ? { [c]: entry } : {} })
  eq(lessonStatus({ at: now - 1, room: 'rabcdefg' }, 'rabcdefg', now), 'live')
  eq(lessonStatus({ at: now - 1, room: 'rabcdefg', done: true }, null, now), 'done')
  eq([lessonStatus({ at: now - 1 }, null, now), lessonStatus({ at: now + 1 }, null, now), lessonStatus(null, null, now)], ['late', 'planned', null])
  const lessons = [
    L('l1', 1, 'sa', { at: kstMs('2026-12-01', '10:50'), done: true }),
    L('l2', 2, 'sa', { at: kstMs('2026-12-02', '10:50') }), // 어제, 입장하지 않음
    L('l3', 3, 'sa', { at: kstMs('2026-12-03', '09:00') }), // 오늘 아침(지났지만 오늘)
    L('l4', 4, 'sa', { at: kstMs('2026-12-07', '10:50') }),
    L('l5', 9, 'sb', null),
  ]
  eq(nextLesson(lessons, c, now)?.lesson.id, 'l3')
  eq(nextLesson(lessons.slice(3), c, now)?.lesson.id, 'l4')
  eq([nextLesson([], c, now), nextLesson(lessons, 'cother12', now)], [null, null])
  eq([nextNumber(lessons, 'sa'), nextNumber(lessons, 'sb'), nextNumber(lessons, null), nextNumber([{ s: null, no: 999 }], null)], [5, 10, 1, 999])
  eq(lessonsOfClass([lessons[3], lessons[0], lessons[4], lessons[2]], c).map((item) => item.lesson.id), ['l1', 'l3', 'l4'])
})

test('PDF 정보: 쪽 크기 → { title, n, z, zs, b }. 엔진의 parseEntry가 그대로 읽는다', () => {
  const A4 = { width: 595.276, height: 841.89 }
  const wide = { width: 841.89, height: 595.276 }
  const info = pdfInfoOf({ title: '3단원 자료', sizes: [A4, A4, wide, A4], bytes: 123456 })
  eq(info, { title: '3단원 자료', n: 4, z: [595.28, 841.89], zs: { 3: [841.89, 595.28] }, b: 123456 })
  assert.ok(parseEntry(JSON.stringify({ k: 'p', ...info, o: 1 })))
  const line = pdfEntry(info, 2)
  eq(JSON.parse(line), { k: 'p', t: '3단원 자료', n: 4, o: 2, z: [595.28, 841.89], zs: { 3: [841.89, 595.28] }, b: 123456 })
  const entry = parseEntry(line)
  eq([entry.kind, entry.title, entry.order, entry.pages, entry.z, entry.zs.get(2), entry.bytes], ['pdf', '3단원 자료', 2, 4, { width: 595.28, height: 841.89 }, { width: 841.89, height: 595.28 }, 123456])
  eq(pdfInfoOf({ title: 'x', sizes: [A4, A4] }), { title: 'x', n: 2, z: [595.28, 841.89] }, '모든 쪽이 같으면 zs 없음')
  const many = pdfInfoOf({ title: 'x', sizes: [A4, ...Array(61).fill(wide)], bytes: 1 })
  eq([many.n, 'zs' in many], [62, false], '1쪽과 다른 쪽이 60개를 넘으면 zs 없음')
  eq(Object.keys(pdfInfoOf({ title: 'x', sizes: [A4, ...Array(60).fill(wide)] }).zs).length, 60)
  eq([pdfTitle('수업자료.PDF'), pdfTitle('.pdf'), pdfTitle('가'.repeat(200) + '.pdf').length], ['수업자료', 'PDF', 120])
})
