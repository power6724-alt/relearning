// 교재 저장소 부르기 (src/lib/bookStore.js, docs/board-design.md 19.6, 19.8) — 가짜 저장소(진짜 Code.gs + 가짜 구글 서비스)에 진짜 HTTP로 묻는다.
// 앱은 https://script.google.com/macros/s/{번호}/exec를 부르므로, 시험의 fetch가 그 주소를 가짜 저장소로 돌린다.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { PART_BYTES } from '../../src/lib/bookFiles.js'
import { CHUNK_BYTES, bookMatEntry, callStore, checkStoreUrl, deleteStoreFile, kindOfFile, newStoreKey, pingStore, runStoreCheck, uploadFile } from '../../src/lib/bookStore.js'
import { startFakeStore, tinyPdf } from '../harness/fakeStore.mjs'

const S = 'AKfycb' + 'z'.repeat(50)
const ORIGIN = 'https://my-relearning.example'
const SCRIPT = `https://script.google.com/macros/s/${S}/exec`
const KEY = newStoreKey()
const CONVERTED = tinyPdf('ppt')

let fake
let store
before(async () => {
  fake = await startFakeStore({ key: KEY, convertedPdf: CONVERTED })
  store = { url: SCRIPT, key: KEY }
})
after(() => fake.close())

/** 스크립트 주소 → 가짜 저장소, /api/file → 함수처럼(ok면 200, 아니면 502 !notok). beforeSend(body)로 요청마다 끼어든다 */
function wire({ beforeSend, edge = true } = {}) {
  return async (url, init = {}) => {
    if (url.startsWith(SCRIPT)) {
      if (init.body) beforeSend?.(JSON.parse(init.body))
      return fetch(fake.url + url.slice(SCRIPT.length), init)
    }
    if (url.startsWith(`${ORIGIN}/api/file?`)) {
      if (!edge) return new Response('<!DOCTYPE html><html></html>', { headers: { 'content-type': 'text/html' } })
      const q = new URL(url).searchParams
      const text = await (await fetch(`${fake.url}?f=${q.get('f')}&p=${q.get('p')}`)).text()
      if (!text.startsWith('ok ')) return new Response('!notok', { status: 502 })
      return q.get('w') === '1' ? new Response(null, { status: 204 }) : new Response(text)
    }
    throw new Error(`시험이 모르는 주소: ${url}`)
  }
}
function pdfFile(size, name = '3단원.pdf') {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) bytes[i] = (i * 7919) & 255
  bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d])
  return { bytes, file: new File([bytes], name, { type: 'application/pdf' }) }
}
const sameBytes = (a, b) => assert.ok(Buffer.from(a).equals(Buffer.from(b)), '바이트가 같다')

test('모양: checkStoreUrl, kindOfFile, newStoreKey, bookMatEntry', () => {
  assert.deepEqual(checkStoreUrl(`  ${SCRIPT}\n`), { url: SCRIPT, s: S })
  assert.equal(checkStoreUrl('https://script.google.com/home'), null)
  assert.equal(checkStoreUrl(''), null)
  assert.deepEqual(
    [{ name: 'a.PDF' }, { name: 'b.pptx' }, { name: 'c.ppt' }, { name: 'd.docx' }, { name: 'blob', type: 'application/pdf' }, { name: '', type: 'application/pdf' }, null].map(kindOfFile),
    ['pdf', 'ppt', 'ppt', null, 'pdf', 'pdf', null],
  )
  const keys = new Set(Array.from({ length: 20 }, newStoreKey))
  assert.equal(keys.size, 20)
  for (const k of keys) assert.match(k, /^[A-Za-z0-9]{32}$/)
  const book = { entry: { k: 'p', t: '3단원', n: 12, z: [960, 540], b: 5000, f: `${S}/1abcdefghijk` } }
  assert.equal(bookMatEntry(book, 4), `{"k":"p","t":"3단원","n":12,"o":4,"z":[960,540],"b":5000,"f":"${S}/1abcdefghijk"}`)
  const zs = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 2, [1234.56, 789.01]]))
  const long = JSON.parse(bookMatEntry({ entry: { ...book.entry, t: '가'.repeat(120), zs, f: `${'s'.repeat(200)}/${'f'.repeat(100)}` } }, 9999))
  assert.ok(JSON.stringify(long).length <= 2000)
})

test('ping: 버전과 폴더 이름. 옛 스크립트는 code old-script, 틀린 열쇠는 where key', async () => {
  assert.deepEqual(await pingStore(store, { fetch: wire() }), { v: 1, folder: '리러닝 교재' })
  const old = async () => new Response(JSON.stringify({ ok: true, v: 0, folder: 'x' }))
  await assert.rejects(pingStore(store, { fetch: old }), (e) => e.code === 'old-script' && /옛것/.test(e.message))
  await assert.rejects(pingStore({ url: SCRIPT, key: 'Z'.repeat(32) }, { fetch: wire() }), (e) => e.where === 'key' && /열쇠가 맞지 않아요/.test(e.message) && e.detail === '열쇠가 맞지 않아요')
  await assert.rejects(callStore({ url: 'https://example.org/exec', key: KEY }, { op: 'ping' }), (e) => e.where === 'url')
})

test('올리기: 9MB PDF가 4MiB씩 가서 드라이브에 똑같이 들어간다. 진행률은 1까지', async () => {
  const { bytes, file } = pdfFile(9 * 1000 * 1000)
  fake.stats.reset()
  const seen = []
  const { f, b } = await uploadFile(store, file, { fetch: wire(), onProgress: (x) => seen.push(x) })
  assert.equal(b, bytes.length)
  const saved = fake.drive.files.get(f)
  assert.equal(saved.name, '3단원.pdf')
  assert.deepEqual(saved.parents, [fake.drive.folderId()])
  sameBytes(saved.bytes, bytes)
  assert.equal(fake.stats.post, 2 + Math.ceil(bytes.length / CHUNK_BYTES), 'begin + 조각 3 + finish')
  assert.equal(seen.at(-1), 1)
  assert.ok(seen.every((x, i) => i === 0 || x >= seen[i - 1]))
})

test('올리기 도중 요청 하나가 실패해도(500 화면, 붐빔 화면) 그 요청만 다시 해서 끝낸다', async () => {
  for (const mode of ['http', 'busy']) {
    const { bytes, file } = pdfFile(CHUNK_BYTES + 5000)
    let chunks = 0
    const beforeSend = (body) => {
      if (body.op === 'chunk' && ++chunks === 2) fake.fail(1, mode)
    }
    fake.stats.reset()
    const { f } = await uploadFile(store, file, { fetch: wire({ beforeSend }) })
    sameBytes(fake.drive.files.get(f).bytes, bytes)
    assert.equal(fake.stats.post, 6, `${mode}: begin + 조각 2 + status + 다시 1 + finish`)
  }
})

test('드라이브는 받았는데 답만 끊긴 조각: 옛 위치에서 다시 보내지 않고 status로 물어 이어 간다 (가운데 조각, 마지막 조각)', async () => {
  for (const [which, label] of [[1, '가운데'], [3, '마지막']]) {
    const { bytes, file } = pdfFile(2 * CHUNK_BYTES + 5000)
    const ops = []
    let chunks = 0
    const beforeSend = (body) => {
      ops.push(body.op)
      if (body.op === 'chunk' && ++chunks === which) fake.fail(1, 'drop-after')
    }
    const { f } = await uploadFile(store, file, { fetch: wire({ beforeSend }) })
    sameBytes(fake.drive.files.get(f).bytes, bytes)
    const after = ops.slice(ops.indexOf('status'))
    assert.deepEqual(ops.filter((op) => op === 'chunk').length, 3, `${label}: 조각은 셋만 보낸다 (끊긴 조각을 다시 보내지 않음)`)
    assert.equal(after[0], 'status', label)
    assert.equal(ops.at(-1), 'finish')
    if (which === 3) assert.deepEqual(after, ['status', 'finish'], '마지막 조각이면 status가 파일 번호를 준다')
  }
})

test('PPT 올리기: 바꾼 PDF의 번호와 크기가 돌아온다. finish 전에 진행률 1', async () => {
  const bytes = new Uint8Array(300 * 1024).fill(80)
  const file = new File([bytes], '근대 국가.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })
  const seen = []
  let progressAtFinish = null
  const beforeSend = (body) => {
    if (body.op === 'finish') progressAtFinish = seen.at(-1)
  }
  const { f, b } = await uploadFile(store, file, { fetch: wire({ beforeSend }), onProgress: (x) => seen.push(x) })
  assert.equal(progressAtFinish, 1)
  const out = fake.drive.files.get(f)
  assert.equal(out.mime, 'application/pdf')
  assert.equal(out.name, '근대 국가.pdf')
  assert.equal(b, CONVERTED.length)
  await deleteStoreFile(store, f, { fetch: wire() })
  assert.equal(fake.drive.files.get(f).trashed, true)
})

test('올리기 거절: PDF·PPT가 아님, 100MB 넘음, 빈 파일 (스크립트에 묻지 않는다)', async () => {
  fake.stats.reset()
  await assert.rejects(uploadFile(store, new File(['x'], 'a.hwp'), { fetch: wire() }), /PDF·PPT 파일만/)
  await assert.rejects(uploadFile(store, { name: 'a.pdf', size: 101 * 1024 * 1024 }, { fetch: wire() }), /100MB까지/)
  await assert.rejects(uploadFile(store, new File([], 'a.pdf'), { fetch: wire() }), /빈 파일/)
  assert.equal(fake.stats.post, 0)
})

test('[점검]: 가짜 저장소에서 모든 줄이 ✓ (조각 셋·status·큰 받기 조각·데우기). 저장소가 꺼져 있으면 ping 줄이 ✗', async () => {
  const seen = []
  const ops = []
  const steps = await runStoreCheck(store, { onStep: (s) => seen.push(s.step), deps: { fetch: wire({ beforeSend: (b) => ops.push(b.op) }), origin: ORIGIN } })
  const names = ['ping', 'upload', 'viaEdge', 'direct', 'warm', 'delete']
  assert.deepEqual(steps.map((s) => [s.step, s.ok]), names.map((n) => [n, true]), JSON.stringify(steps))
  assert.deepEqual(seen, names)
  assert.deepEqual(ops, ['ping', 'begin', 'chunk', 'status', 'chunk', 'chunk', 'finish', 'delete'], '첫 조각 뒤에 status')
  assert.equal(steps[1].detail, `${2 * CHUNK_BYTES + 1000}바이트, status ✓(${CHUNK_BYTES})`)
  assert.equal(steps[2].detail, '3조각(0·1·2번), 바이트 같음')
  assert.equal(steps[3].detail, '2조각(0·2번), 바이트 같음')
  assert.ok(Math.ceil((2 * CHUNK_BYTES + 1000) / PART_BYTES) === 3)
  assert.ok([...fake.drive.files.values()].some((file) => file.bytes.length === 2 * CHUNK_BYTES + 1000 && file.trashed), '시험 파일은 휴지통으로')

  const noEdge = await runStoreCheck(store, { deps: { fetch: wire({ edge: false }), origin: ORIGIN } })
  assert.deepEqual(noEdge.map((s) => s.ok), [true, true, false, true, false, true], '개발 서버처럼 /api/file이 없으면 경유·데우기 줄만 ✗')

  const closed = await startFakeStore({ key: KEY })
  const closedUrl = closed.url
  await closed.close()
  const down = async (url, init) => fetch(closedUrl + url.slice(SCRIPT.length), init)
  const failed = await runStoreCheck(store, { deps: { fetch: down, origin: ORIGIN } })
  assert.equal(failed.length, 1)
  assert.equal(failed[0].step, 'ping')
  assert.equal(failed[0].ok, false)
  assert.match(failed[0].detail, /교재 저장소에 연결하지 못했어요/)
})

test('ping이 HTML·읽을 수 없는 답을 받으면 액세스 권한도 확인하라고 알린다. PPT 바꾸기가 끊기면 PDF로 저장해 올리라고 알린다', async () => {
  fake.fail(1, 'busy')
  await assert.rejects(pingStore(store, { fetch: wire() }), (e) => /‘모든 사용자’로 했는지도/.test(e.message))
  const unreadable = async () => {
    throw new TypeError('Failed to fetch')
  }
  await assert.rejects(pingStore(store, { fetch: unreadable }), (e) => /‘모든 사용자’로 했는지도/.test(e.message))

  const ppt = new File([new Uint8Array(1000).fill(1)], 'a.pptx')
  const cut = wire({
    beforeSend: (body) => {
      if (body.op === 'finish') throw new TypeError('network error')
    },
  })
  await assert.rejects(uploadFile(store, ppt, { fetch: cut }), (e) => e.message === 'PDF로 바꾸는 데 너무 오래 걸렸어요. 파워포인트에서 PDF로 저장한 파일을 올려 보세요.' && e.where === 'network')
})

test('bookMatEntry: 순서가 999여도 2000자 안에 들게 잰다 (지금 순서로는 들어가는 줄도 zs를 뺀다)', () => {
  const zs = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i + 2, [1234.56, 789.01]]))
  const f = `${'s'.repeat(150)}/${'f'.repeat(60)}`
  let found = null
  for (let pad = 0; pad < 2000 && !found; pad++) {
    const entry = { k: 'p', t: '가'.repeat(pad), n: 61, z: [960, 540], zs, b: 5000, f }
    const at4 = JSON.stringify({ k: 'p', t: entry.t, n: 61, o: 4, z: entry.z, zs, b: 5000, f }).length
    if (at4 === 2000) found = entry
  }
  assert.ok(found, '순서 4로는 딱 2000자인 줄')
  const line = JSON.parse(bookMatEntry({ entry: found }, 4))
  assert.equal(line.zs, undefined, '순서 999면 2002자라 zs를 뺀다')
  assert.equal(line.o, 4)
  const short = JSON.parse(bookMatEntry({ entry: { ...found, t: '가' } }, 4))
  assert.ok(short.zs, '짧은 줄은 zs를 둔다')
})
