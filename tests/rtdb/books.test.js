// 교재 저장소 설정·교재 목록 시험 (docs/board-design.md 19.5, 19.10 "에뮬레이터"). 진짜 규칙이 걸린 에뮬레이터에서
// mine/{uid}/store·books 규칙과 src/lib/bookStore.js의 읽기·쓰기를 확인한다. 올리기 한 벌은 가짜 저장소(진짜 Code.gs)로 돈다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, ref, serverTimestamp, set, update } from 'firebase/database'
import { createBookFiles } from '../../src/lib/bookFiles.js'
import { addBookFromFile, clearStore, ensureStoreKey, removeBook, saveBook, saveStore, watchBooks, watchStore } from '../../src/lib/bookStore.js'
import { startFakeStore, tinyPdf } from '../harness/fakeStore.mjs'
import { admin, client, closeAll, requireEmulator, uidOf, until } from './kit.js'

await requireEmulator()
after(closeAll)

const eq = assert.deepStrictEqual
const S = 'AKfycb' + 'w'.repeat(50)
const URL_OK = `https://script.google.com/macros/s/${S}/exec`
const KEY = 'Ab3'.repeat(10) + 'Zz'
const F = `${S}/1fileIdABCdefGHI`
const E = `{"k":"p","t":"3단원","n":2,"z":[960,540],"b":1000,"f":"${F}"}`
const INFO = { title: '3단원', n: 2, z: [960, 540], b: 1000 }

async function teacher(name) {
  const uid = uidOf(name)
  await admin('PUT', `teachers/${uid}`, true)
  return { uid, db: client(uid) }
}
const person = (name) => {
  const uid = uidOf(name)
  return { uid, db: client(uid) }
}
const can = (promise) => promise.then(() => true, () => false)
function collect(watch, ...args) {
  const seen = []
  watch(...args, (value) => seen.push(value), (error) => seen.push(error))
  return seen
}

test('규칙 store: 본인(등록된 교사)만 읽고 쓴다. 열쇠만 쓸 수 있고, 주소에는 열쇠가 있어야 한다. 모양이 틀리면 거절', async () => {
  const t = await teacher('t')
  const other = await teacher('t2')
  const x = person('x')
  const at = (who, path = '') => ref(who.db, `mine/${t.uid}/store${path}`)
  assert.equal(await can(set(at(t, '/url'), URL_OK)), false, '열쇠 없이 주소만')
  assert.equal(await can(set(at(t), { key: KEY })), true, '열쇠만')
  assert.equal(await can(set(at(t, '/url'), URL_OK)), true)
  eq((await get(at(t))).val(), { key: KEY, url: URL_OK })
  assert.equal(await can(get(at(other))), false, '다른 선생님은 읽지 못한다')
  assert.equal(await can(get(at(x))), false)
  assert.equal(await can(set(at(other, '/url'), URL_OK)), false)
  assert.equal(await can(set(ref(x.db, `mine/${x.uid}/store`), { key: KEY })), false, '등록되지 않은 사람은 자기 자리에도 못 쓴다')
  for (const bad of [
    { key: KEY.slice(1) },
    { key: `${KEY.slice(1)}-` },
    { key: KEY, url: 'https://example.org/exec' },
    { key: KEY, url: `https://script.google.com/macros/s/${S}/dev` },
    { key: KEY, url: `https://script.google.com/${'a'.repeat(290)}/exec` },
    { key: KEY, extra: 1 },
  ]) {
    assert.equal(await can(set(at(t), bad)), false, JSON.stringify(bad).slice(0, 60))
  }
  assert.equal(await can(set(at(t, '/key'), null)), false, '주소가 남은 채 열쇠만 지우기')
  assert.equal(await can(set(at(t), null)), true, '통째로 지우기')
})

test('규칙 books: 키 모양, e 1~2000자, name 1~200자, at은 처음에 서버 시각·고칠 때 그대로, th는 data:image/ 12000자 이하, 다른 칸 없음', async () => {
  const t = await teacher('t')
  const other = await teacher('t2')
  const x = person('x')
  const book = (id, who = t) => ref(who.db, `mine/${t.uid}/books/${id}`)
  const good = { e: E, name: '3단원.pdf', at: serverTimestamp(), th: 'data:image/jpeg;base64,AAAA' }
  assert.equal(await can(set(book('babcdefg'), good)), true)
  assert.equal(await can(get(book('babcdefg', other))), false)
  assert.equal(await can(get(book('babcdefg', x))), false)
  assert.equal(await can(set(book('bhjkmnpq', other), good)), false, '다른 선생님은 쓰지 못한다')
  for (const [why, id, value] of [
    ['키 모양 (i 없음)', 'babcdefi', good],
    ['키 길이', 'babcdef', good],
    ['e 2001자', 'bbbbbbbb', { ...good, e: 'x'.repeat(2001) }],
    ['빈 e', 'bbbbbbbb', { ...good, e: '' }],
    ['name 201자', 'bbbbbbbb', { ...good, name: 'n'.repeat(201) }],
    ['at이 서버 시각이 아님', 'bbbbbbbb', { ...good, at: Date.now() }],
    ['th가 그림이 아님', 'bbbbbbbb', { ...good, th: 'javascript:1' }],
    ['th 12001자', 'bbbbbbbb', { ...good, th: `data:image/jpeg;base64,${'A'.repeat(12001 - 23)}` }],
    ['다른 칸', 'bbbbbbbb', { ...good, x: 1 }],
    ['at 없음', 'bbbbbbbb', { e: E, name: 'a' }],
  ]) {
    assert.equal(await can(set(book(id), value)), false, why)
  }
  const at = (await get(book('babcdefg'))).val().at
  assert.equal(await can(update(book('babcdefg'), { name: '새 이름.pdf', at })), true, '고칠 때 at 그대로')
  assert.equal(await can(update(book('babcdefg'), { at: at + 1 })), false, '고칠 때 at을 바꿈')
  assert.equal(await can(set(book('babcdefg'), null)), true, '지우기')
})

test('저장소 설정: ensureStoreKey는 한 번 만든 열쇠를 돌려준다(동시에 해도 하나). saveStore는 주소만, clearStore는 열쇠를 남긴다', async () => {
  const t = await teacher('t')
  const t2db = client(t.uid) // 같은 선생님의 다른 기기
  const seen = collect(watchStore, t.db, t.uid)
  await until(() => seen.length === 1, '처음 값')
  assert.equal(seen[0], null)
  await assert.rejects(saveStore(t.db, t.uid, { url: URL_OK }), { code: 'bad-input' }, '열쇠가 없으면 거절')
  const [a, b] = await Promise.all([ensureStoreKey(t.db, t.uid), ensureStoreKey(t2db, t.uid)])
  assert.match(a, /^[A-Za-z0-9]{32}$/)
  assert.equal(a, b, '두 기기가 같은 열쇠')
  assert.equal(await ensureStoreKey(t.db, t.uid), a)
  await assert.rejects(saveStore(t.db, t.uid, { url: 'https://example.org/x' }), { code: 'bad-input' })
  await saveStore(t.db, t.uid, { url: `  ${URL_OK}  ` })
  await until(() => seen.at(-1)?.url === URL_OK, '연결됨')
  eq(seen.at(-1), { key: a, url: URL_OK })
  await clearStore(t.db, t.uid)
  await until(() => seen.at(-1)?.url === null, '연결 끊김')
  eq(seen.at(-1), { key: a, url: null })
  assert.equal(await ensureStoreKey(t.db, t.uid), a, '끊어도 열쇠는 그대로')
  const x = person('x')
  await assert.rejects(ensureStoreKey(x.db, x.uid), (error) => error.code === 'denied')
})

test('교재 목록: saveBook(새로·고치기)·removeBook, watchBooks는 새것부터이고 읽을 수 없는 줄은 뺀다', async () => {
  const t = await teacher('t')
  const seen = collect(watchBooks, t.db, t.uid)
  await until(() => seen.length === 1, '처음 목록')
  eq(seen[0], [])
  const first = await saveBook(t.db, t.uid, { name: '1단원.pdf', info: { ...INFO, title: '1단원' }, f: F, th: 'data:image/jpeg;base64,AA' })
  await new Promise((resolve) => setTimeout(resolve, 5))
  const second = await saveBook(t.db, t.uid, { name: '2단원.pptx', info: { ...INFO, title: '2단원', zs: { 2: [540, 960] } }, f: F, th: 'x'.repeat(13000) })
  await admin('PUT', `mine/${t.uid}/books/bzzzzzzz`, { e: '{깨진', name: '깨진 줄', at: Date.now() + 1e6 })
  await until(() => seen.at(-1).length === 2, '두 권')
  const list = seen.at(-1)
  eq(list.map((b) => b.id), [second, first])
  eq(list[0].entry, { k: 'p', t: '2단원', n: 2, z: [960, 540], zs: { 2: [540, 960] }, b: 1000, f: F })
  assert.equal(list[0].th, null, '12000자를 넘는 그림은 뺀다')
  assert.equal(list[1].th, 'data:image/jpeg;base64,AA')
  assert.equal(list[1].name, '1단원.pdf')
  const at = list[1].at
  await saveBook(t.db, t.uid, { id: first, name: '1단원 고침.pdf', info: { ...INFO, title: '1단원' }, f: F })
  await until(() => seen.at(-1).find((b) => b.id === first)?.name === '1단원 고침.pdf', '고침')
  assert.equal(seen.at(-1).find((b) => b.id === first).at, at, '올린 시각 그대로')
  await removeBook(t.db, t.uid, first)
  await until(() => seen.at(-1).length === 1, '지움')
  await assert.rejects(saveBook(t.db, t.uid, { name: 'a', info: INFO, f: 'bad' }), { code: 'bad-input' })
  await assert.rejects(removeBook(t.db, t.uid, 'nope'), { code: 'bad-code' })
})

test('올리기 한 벌(addBookFromFile): PDF는 먼저 읽고 올려 보관함에, PPT는 바꾼 PDF를 받아 읽는다. 목록에 들어간다', async () => {
  const t = await teacher('t')
  const key = await ensureStoreKey(t.db, t.uid)
  const fake = await startFakeStore({ key, convertedPdf: tinyPdf('ppt') })
  try {
    await saveStore(t.db, t.uid, { url: URL_OK })
    const store = { url: URL_OK, key }
    // 개발 서버처럼 /api/file에는 앱 화면(HTML)이 온다 → 조각은 스크립트(가짜 저장소)에서 바로 받는다
    const wired = async (url, init) => {
      if (url.startsWith(URL_OK)) return fetch(fake.url + url.slice(URL_OK.length), init)
      if (url.includes('/api/file?')) return new Response('<!DOCTYPE html><html></html>', { headers: { 'content-type': 'text/html' } })
      throw new Error(`시험이 모르는 주소: ${url}`)
    }
    const caches = new Map()
    const bookFiles = createBookFiles({
      fetch: wired,
      origin: 'http://localhost:5173',
      caches: { open: async () => ({ match: async (k) => caches.get(k)?.clone(), put: async (k, r) => void caches.set(k, r), keys: async () => [], delete: async () => true }) },
    })
    const reads = []
    const deps = {
      fetch: wired,
      bookFiles,
      readPdfInfo: async (blob, { title }) => {
        reads.push(blob.size)
        return { title, n: 1, z: [960, 540], b: blob.size }
      },
      pdfThumb: async () => 'data:image/jpeg;base64,BB',
    }
    const stages = []
    const pdf = new File([tinyPdf('local')], '5단원 자료.pdf', { type: 'application/pdf' })
    const a = await addBookFromFile(t.db, t.uid, store, pdf, { deps, onStage: (s) => stages.push(s.stage) })
    eq([...new Set(stages)], ['read', 'upload', 'save'])
    eq(a.entry, { k: 'p', t: '5단원 자료', n: 1, z: [960, 540], b: pdf.size, f: a.entry.f })
    assert.ok(caches.has(`http://localhost:5173/__book/${a.entry.f.split('/')[1]}`), '올린 PDF는 기기 보관함에')

    stages.length = 0
    const ppt = new File([new Uint8Array(1000).fill(1)], '6단원.pptx')
    const b = await addBookFromFile(t.db, t.uid, store, ppt, { deps, onStage: (s) => stages.push(s.stage) })
    eq([...new Set(stages)], ['upload', 'convert', 'fetch', 'save'])
    assert.equal(b.entry.t, '6단원')
    assert.equal(b.entry.b, tinyPdf('ppt').length)
    assert.equal(reads.at(-1), tinyPdf('ppt').length, '바꾼 PDF를 받아 읽었다')
    const rows = (await get(ref(t.db, `mine/${t.uid}/books`))).val()
    eq(Object.keys(rows).sort(), [a.id, b.id].sort())
    assert.equal(rows[b.id].name, '6단원.pptx')

    const broken = { ...deps, readPdfInfo: async () => Promise.reject(new Error('PDF 파일이 아니거나 파일이 손상됐어요.')) }
    fake.stats.reset()
    await assert.rejects(addBookFromFile(t.db, t.uid, store, pdf, { deps: broken }), /손상/)
    assert.equal(fake.stats.post, 0, '열지 못한 PDF는 올리지 않는다')
  } finally {
    await fake.close()
  }
})
