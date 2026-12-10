// 교재 자료 (19.8): PDF 줄의 f(교재 파일) 읽기·쓰기, engine.addBook, 파일을 붙인 뒤에도 f가 남는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { makeRoom, makePdfFile, flush } from './engine-kit.js'
import { parseEntry, formatEntry } from '../../src/board/engine/materials.js'

const eq = assert.deepStrictEqual
const st = (kit) => kit.engine.getState()
const S = 'A'.repeat(40)
const F = 'file_0123456789'
const REF = `${S}/${F}`
const BOOK = `{"k":"p","t":"교재","n":3,"o":2,"z":[1000,800],"b":5000,"f":"${REF}"}`

test('1. f가 있는 줄을 읽고 그대로 다시 쓴다. 모양이 틀린 f는 없는 것으로 본다', () => {
  const entry = parseEntry(BOOK)
  eq([entry.kind, entry.pages, entry.fileRef, entry.bytes], ['pdf', 3, REF, 5000])
  const record = { kind: 'pdf', title: '교재', order: 2, pageCount: 3, sizes: new Map(), file: null, z: entry.z, zs: null, bytes: 5000, fileRef: REF }
  eq(formatEntry(record), BOOK)
  for (const bad of ['short/file_0123456789', `${S}/f`, `${S}`, 'a b/c', 42, `${S}/${F}/x`]) {
    const parsed = parseEntry(JSON.stringify({ k: 'p', t: 'x', n: 2, o: 1, z: [10, 10], f: bad }))
    eq([parsed.kind, parsed.fileRef], ['pdf', null], String(bad))
  }
  eq(parseEntry('{"k":"p","t":"x","n":1,"o":1,"z":[1,1]}').fileRef, null)
})

test('2. 학생 화면: 목록의 f가 자료의 fileRef로 나오고, f가 바뀌면 따라 바뀐다', async () => {
  const room = makeRoom({ follow: false })
  room.mats.set('m2', BOOK)
  room.mats.set('m3', '{"k":"p","t":"그냥 PDF","n":1,"o":3,"z":[10,10],"f":"bad"}')
  const s = room.student('s1')
  await flush()
  eq(st(s).materials.map((m) => [m.id, m.status, m.fileRef]), [['m1', 'ready', undefined], ['m2', 'nofile', REF], ['m3', 'nofile', undefined]])
  const other = `${S}/other_file_99`
  room.mats.set('m2', BOOK.replace(F, 'other_file_99'))
  await flush()
  eq(st(s).materials[1].fileRef, other)
})

test('2b. 교재 자료에만 bytes(줄의 b)가 나오고, b가 바뀌면 따라 바뀐다. 다른 자료에는 칸이 없다', async () => {
  const room = makeRoom({ follow: false })
  room.mats.set('m2', BOOK)
  room.mats.set('m3', '{"k":"p","t":"그냥 PDF","n":1,"o":3,"z":[10,10],"b":77}')
  const s = room.student('s1')
  await flush()
  eq(st(s).materials.map((m) => [m.id, m.bytes]), [['m1', undefined], ['m2', 5000], ['m3', undefined]])
  eq(['bytes' in st(s).materials[0], 'bytes' in st(s).materials[2]], [false, false])
  room.mats.set('m2', BOOK.replace('"b":5000', '"b":6000'))
  await flush()
  eq(st(s).materials[1].bytes, 6000)
})

test('3. addBook: 줄 하나를 쓰고 고르며(파일 없음), 학생과 맞지 않는 칸은 받지 않고, 지운 번호를 다시 쓰지 않는다', async () => {
  const room = makeRoom()
  const t = room.teacher()
  const s = room.student('s1')
  await flush()
  eq(s.engine.addBook({ title: '교재', n: 3, z: [1000, 800], b: 5000, f: REF }), null, '학생은 더하지 못한다')
  for (const bad of [{ f: 'nope' }, { n: 0 }, { n: 1000 }, { n: 1.5 }, { z: [0, 10] }, { z: 'x' }, { f: undefined }]) {
    eq(t.engine.addBook({ title: '교재', n: 3, z: [1000, 800], f: REF, ...bad }), null, JSON.stringify(bad))
  }
  eq(Object.keys(room.mats.all()), ['m1'])

  // 지운 자료의 번호(m2)는 다시 쓰지 않는다
  t.engine.addWhiteboard()
  eq(t.engine.removeMaterial('m2'), true)
  await flush()
  eq(t.engine.addBook({ title: ' 교재 ', n: 3, z: [1000, 800], zs: { 2: [800, 1000] }, b: 5000, f: REF }), 'm3')
  await flush()
  eq(room.mats.get('m3'), `{"k":"p","t":"교재","n":3,"o":2,"z":[1000,800],"zs":{"2":[800,1000]},"b":5000,"f":"${REF}"}`)
  eq([st(t).materialId, st(t).page.status, st(t).pageCount], ['m3', 'nofile', 3])
  eq(st(t).materials.at(-1).fileRef, REF)
  eq([st(s).materialId, st(s).materials.at(-1).fileRef, st(s).page.status], ['m3', REF, 'nofile'], '학생도 따라온다')
})

test('4. 교사가 파일을 붙이고 쪽 크기를 다시 적어도 f와 b가 남는다', async () => {
  const room = makeRoom()
  room.mats.set('m2', BOOK)
  const t = room.teacher()
  await flush()
  t.engine.selectMaterial('m2')
  const pages = [{ width: 1000, height: 800 }, { width: 800, height: 1000 }, { width: 1000, height: 800 }]
  eq(await t.engine.attachPdfFile('m2', makePdfFile('교재.pdf', pages, { size: 5000 })), true)
  await flush()
  await flush()
  eq(room.mats.get('m2'), `{"k":"p","t":"교재","n":3,"o":2,"z":[1000,800],"zs":{"2":[800,1000]},"b":5000,"f":"${REF}"}`)
  eq([st(t).page.status === 'nofile', st(t).materials[1].status, st(t).materials[1].fileRef], [false, 'ready', REF])
})
