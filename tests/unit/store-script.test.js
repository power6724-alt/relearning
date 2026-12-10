// 교재 저장소 스크립트(apps-script/Code.gs)를 가짜 구글 서비스 위에서 돌려 본다 (docs/board-design.md 19.3, 19.10).
// 진짜 구글에는 아무 요청도 가지 않는다. 스크립트는 고치지 않은 그대로 node:vm 안에서 돈다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeServices, loadScript, startFakeStore, tinyPdf } from '../harness/fakeStore.mjs'

const KEY = 'a'.repeat(32)
const PART = 3 * 1024 * 1024
const UNIT = 256 * 1024
const SLIDES = 'application/vnd.google-apps.presentation'

const post = (ctx, body) => JSON.parse(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).getContent())
const get = (ctx, parameter) => ctx.doGet({ parameter }).getContent()
const make = (options) => {
  const services = fakeServices(options)
  return { ctx: loadScript({ key: KEY, services }), services }
}
function bytesOf(size, seed = 7) {
  const out = new Uint8Array(size)
  let x = seed
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) >>> 0
    out[i] = x >>> 24
  }
  out.set([0x25, 0x50, 0x44, 0x46, 0x2d].slice(0, size)) // %PDF-
  return out
}
const b64 = (bytes) => Buffer.from(bytes).toString('base64')

/** begin → chunk… → id. chunk: 한 번에 보낼 바이트 (마지막이 아니면 256KiB의 배수) */
function upload(ctx, bytes, { kind = 'pdf', name = '자료.pdf', chunk } = {}) {
  const begun = post(ctx, { key: KEY, op: 'begin', name, size: bytes.length, kind })
  assert.equal(begun.ok, true, JSON.stringify(begun))
  const step = chunk ?? Math.max(UNIT, Math.ceil(bytes.length / 3 / UNIT) * UNIT)
  let from = 0
  let calls = 0
  for (;;) {
    const res = post(ctx, { key: KEY, op: 'chunk', up: begun.up, from, total: bytes.length, data: b64(bytes.subarray(from, from + step)) })
    assert.equal(res.ok, true, JSON.stringify(res))
    calls += 1
    if (res.id) return { id: res.id, calls }
    from = res.next
  }
}
/** GET으로 조각을 모두 받아 이어 붙인다 */
function download(ctx, f) {
  const parts = []
  let count = 1
  for (let p = 0; p < count; p++) {
    const text = get(ctx, { f, p: String(p) })
    const [head, body] = text.split('\n')
    const m = /^ok (\d+) (\d+) (\d+)$/.exec(head)
    assert.ok(m, text.slice(0, 80))
    count = Number(m[2])
    parts.push(Buffer.from(body, 'base64'))
  }
  return new Uint8Array(Buffer.concat(parts))
}

test('열쇠: 틀린 열쇠와 처음 값(__KEY__) 그대로인 스크립트는 거절한다', () => {
  const { ctx } = make()
  assert.deepEqual(post(ctx, { key: 'b'.repeat(32), op: 'ping' }), { ok: false, where: 'key', error: '열쇠가 맞지 않아요' })
  const raw = loadScript() // 열쇠를 넣지 않은 그대로
  assert.equal(post(raw, { key: '__KEY__', op: 'ping' }).where, 'key')
  assert.equal(post(raw, { key: 'a'.repeat(32), op: 'ping' }).where, 'key')
  assert.equal(post(ctx, '{깨진 JSON').where, 'read', '읽지 못한 몸통')
})

test('ping: 폴더를 한 번 만들고 다시 쓴다. 휴지통에 간 폴더는 새로 만든다. 인자 없는 GET은 켜져 있다고 말한다', () => {
  const { ctx, services } = make()
  const first = post(ctx, { key: KEY, op: 'ping' })
  assert.deepEqual(first, { ok: true, v: 1, folder: '리러닝 교재' })
  post(ctx, { key: KEY, op: 'ping' })
  assert.equal(services.folders.size, 1)
  const id = services.props.get('folder')
  services.folders.get(id).trashed = true
  post(ctx, { key: KEY, op: 'ping' })
  assert.equal(services.folders.size, 2)
  assert.notEqual(services.props.get('folder'), id)
  assert.match(get(ctx, {}), /리러닝 교재 저장소가 켜져 있어요/)
})

test('올리기 → 받기: 1, PART, PART+1, 2·PART+5 바이트가 그대로 돌아온다', () => {
  const { ctx, services } = make()
  for (const size of [1, PART, PART + 1, 2 * PART + 5]) {
    const bytes = bytesOf(size, size)
    const { id, calls } = upload(ctx, bytes)
    if (size > UNIT) assert.equal(calls, 3, `${size}바이트는 조각 셋으로`)
    const done = post(ctx, { key: KEY, op: 'finish', id, kind: 'pdf', name: '자료.pdf' })
    assert.deepEqual({ ...done }, { ok: true, f: id, b: size })
    assert.deepEqual(services.files.get(id).parents, [services.props.get('folder')])
    const back = download(ctx, id)
    assert.equal(back.length, size)
    assert.ok(Buffer.from(back).equals(Buffer.from(bytes)), `${size}바이트가 같다`)
  }
})

test('조각 검사: 마지막이 아닌 조각이 256KiB의 배수가 아니면 거절, 올리기 주소가 드라이브가 아니면 거절', () => {
  const { ctx } = make()
  const bytes = bytesOf(UNIT * 2)
  const begun = post(ctx, { key: KEY, op: 'begin', name: 'a.pdf', size: bytes.length, kind: 'pdf' })
  const bad = post(ctx, { key: KEY, op: 'chunk', up: begun.up, from: 0, total: bytes.length, data: b64(bytes.subarray(0, UNIT + 1)) })
  assert.equal(bad.ok, false)
  assert.equal(bad.where, 'chunk')
  const evil = post(ctx, { key: KEY, op: 'chunk', up: 'https://evil.example/upload/drive/', from: 0, total: 1, data: b64([1]) })
  assert.equal(evil.ok, false)
})

test('status: 드라이브가 받은 곳을 알려 준다 (처음 0, 가운데 다음 위치, 다 받았으면 파일 번호)', () => {
  const { ctx, services } = make()
  const bytes = bytesOf(UNIT * 2 + 7)
  const begun = post(ctx, { key: KEY, op: 'begin', name: 'a.pdf', size: bytes.length, kind: 'pdf' })
  const status = () => post(ctx, { key: KEY, op: 'status', up: begun.up, total: bytes.length })
  assert.deepEqual({ ...status() }, { ok: true, next: 0 }, '아무것도 받지 않음')
  post(ctx, { key: KEY, op: 'chunk', up: begun.up, from: 0, total: bytes.length, data: b64(bytes.subarray(0, UNIT)) })
  assert.deepEqual({ ...status() }, { ok: true, next: UNIT })
  const last = post(ctx, { key: KEY, op: 'chunk', up: begun.up, from: UNIT, total: bytes.length, data: b64(bytes.subarray(UNIT)) })
  assert.deepEqual({ ...status() }, { ok: true, id: last.id }, '다 받음')
  assert.ok(services.log.some((line) => line.startsWith('put https://www.googleapis.com/upload/')))
  const evil = post(ctx, { key: KEY, op: 'status', up: 'https://evil.example/upload/drive/', total: 5 })
  assert.deepEqual([evil.ok, evil.where], [false, 'status'])
  assert.equal(post(ctx, { key: KEY, op: 'status', up: begun.up, total: 0 }).ok, false)
})

test('받기 거절: 폴더 밖 파일, 휴지통의 파일, 이상한 번호, 범위 밖 조각은 !notfound', () => {
  const { ctx, services } = make()
  const { id } = upload(ctx, bytesOf(100))
  const outside = services.addFile({ name: '내 다른 파일.pdf', mime: 'application/pdf', bytes: bytesOf(50), parents: ['root'] })
  assert.equal(get(ctx, { f: outside.id, p: '0' }), '!notfound')
  assert.equal(get(ctx, { f: '../../etc', p: '0' }), '!notfound')
  assert.equal(get(ctx, { f: id, p: '1' }), '!notfound')
  assert.equal(get(ctx, { f: id, p: '-1' }), '!notfound')
  assert.equal(get(ctx, { f: id, p: 'x' }), '!notfound')
  assert.match(get(ctx, { f: id, p: '0' }), /^ok 0 1 100\n/)
  services.files.get(id).trashed = true
  assert.equal(get(ctx, { f: id, p: '0' }), '!notfound')
})

test('지우기: 폴더 안의 파일만 휴지통으로, 없는 파일도 ok', () => {
  const { ctx, services } = make()
  const { id } = upload(ctx, bytesOf(10))
  const outside = services.addFile({ name: '다른 것', mime: 'application/pdf', bytes: bytesOf(5), parents: ['root'] })
  assert.deepEqual({ ...post(ctx, { key: KEY, op: 'delete', f: outside.id }) }, { ok: true })
  assert.equal(services.files.get(outside.id).trashed, false)
  post(ctx, { key: KEY, op: 'delete', f: id })
  assert.equal(services.files.get(id).trashed, true)
  assert.equal(post(ctx, { key: KEY, op: 'delete', f: 'nothing-here-123' }).ok, true)
})

function uploadPpt(ctx) {
  const { id } = upload(ctx, bytesOf(UNIT + 10), { kind: 'ppt', name: '3단원 수업.pptx' })
  return { id, done: post(ctx, { key: KEY, op: 'finish', id, kind: 'ppt', name: '3단원 수업.pptx' }) }
}

test('PPT: 슬라이드로 바꿔 PDF를 폴더에 넣고, 슬라이드와 올린 PPT는 휴지통으로', () => {
  const pdf = tinyPdf('ppt')
  const { ctx, services } = make({ convertedPdf: pdf })
  const { id, done } = uploadPpt(ctx)
  assert.equal(done.ok, true, JSON.stringify(done))
  assert.equal(done.b, pdf.length)
  const out = services.files.get(done.f)
  assert.equal(out.name, '3단원 수업.pdf')
  assert.equal(out.mime, 'application/pdf')
  assert.deepEqual(out.parents, [services.props.get('folder')])
  assert.equal(services.files.get(id).trashed, true, '올린 PPT')
  const slides = [...services.files.values()].filter((f) => f.mime === SLIDES)
  assert.equal(slides.length, 1)
  assert.equal(slides[0].trashed, true, '슬라이드')
  assert.ok(services.log.some((line) => line.includes('/feeds/download/presentations/Export')), '내보내기 주소(exportLinks)를 먼저 쓴다')
  assert.ok(Buffer.from(download(ctx, done.f)).equals(Buffer.from(pdf)))
})

test('PPT: 사본 만들기가 500으로 답해도(만들어지긴 했다) 이름으로 찾아 이어 간다', () => {
  const { ctx, services } = make()
  let once = true
  services.intercept = (req) => {
    if (!once || !req.url.includes('/copy')) return undefined
    once = false
    services.route(req) // 드라이브는 만들었지만 답이 늦어 실패로 왔다
    return services.reply(500, 'Backend Error')
  }
  const { done } = uploadPpt(ctx)
  assert.equal(done.ok, true, JSON.stringify(done))
  assert.equal(services.files.get(done.f).mime, 'application/pdf')
})

test('PPT: 사본 만들기가 403으로 거절되면 Drive API(있으면)로 바꾸고, 없으면 알기 쉬운 오류', () => {
  const refuse = (services) => {
    services.intercept = (req) => (req.url.includes('/copy') ? services.reply(403, { error: { message: 'The user does not have sufficient permissions' } }) : undefined)
  }
  const a = make()
  refuse(a.services)
  const failed = uploadPpt(a.ctx).done
  assert.equal(failed.ok, false)
  assert.equal(failed.where, 'finish')
  assert.match(failed.error, /^슬라이드로 바꾸지 못했어요: 드라이브 오류 403/)

  const b = make()
  refuse(b.services)
  b.ctx.Drive = b.services.advancedDrive()
  const done = uploadPpt(b.ctx).done
  assert.equal(done.ok, true, JSON.stringify(done))
  assert.ok(b.services.log.includes(`Drive.Files.create ${SLIDES}`))
  assert.equal(b.services.files.get(done.f).mime, 'application/pdf')
})

test('PDF 내보내기: exportLinks 주소가 403이면 다음 길(export/pdf)로', () => {
  const { ctx, services } = make()
  services.intercept = (req) => (req.url.includes('/feeds/download/') ? services.reply(403, 'Forbidden') : undefined)
  const { done } = uploadPpt(ctx)
  assert.equal(done.ok, true, JSON.stringify(done))
  const order = services.log.filter((line) => /docs\.google\.com/.test(line))
  assert.equal(order.length, 2)
  assert.match(order[0], /feeds\/download/)
  assert.match(order[1], /presentation\/d\/.+\/export\/pdf$/)
})

test('오류는 { ok:false, where, error }로 돌아온다 (begin의 크기, finish의 없는 파일, 모르는 op)', () => {
  const { ctx } = make()
  const big = post(ctx, { key: KEY, op: 'begin', name: 'a.pdf', size: 200 * 1024 * 1024, kind: 'pdf' })
  assert.deepEqual({ ...big }, { ok: false, where: 'begin', error: '파일 크기가 맞지 않아요 (100MB까지)' })
  const missing = post(ctx, { key: KEY, op: 'finish', id: 'nothing-here-123', kind: 'pdf' })
  assert.equal(missing.where, 'finish')
  assert.equal(post(ctx, { key: KEY, op: 'zzz' }).where, 'op')
})

test('HTTP: POST/GET은 글자와 CORS 머리글로 답하고, 미리 묻는 요청(OPTIONS)에는 답하지 않는다', async () => {
  const store = await startFakeStore({ key: KEY })
  try {
    const res = await fetch(store.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ key: KEY, op: 'ping' }) })
    assert.equal(res.headers.get('access-control-allow-origin'), '*')
    assert.equal((await res.json()).folder, '리러닝 교재')
    assert.equal((await fetch(store.url, { method: 'OPTIONS' })).status, 405)
    store.fail(1, 'busy')
    assert.match(await (await fetch(`${store.url}?f=x`)).text(), /^<!DOCTYPE html>/)
    assert.equal(await (await fetch(`${store.url}?f=nothing-here-123&p=0`)).text(), '!notfound')
    assert.deepEqual([store.stats.post, store.stats.get, store.stats.parts], [1, 2, 1])
  } finally {
    await store.close()
  }
})

test('드라이브가 잠깐 탈이 나면 "없음"이 아니라 오류: 받기는 !error, 지우기는 ok:false', () => {
  const { ctx, services } = make()
  const { id } = upload(ctx, bytesOf(100))
  services.intercept = (req) => (req.url.includes('fields=id,size') ? services.reply(500, 'Backend Error') : undefined)
  assert.match(get(ctx, { f: id, p: '0' }), /^!error 드라이브 오류 500/)
  const res = post(ctx, { key: KEY, op: 'delete', f: id })
  assert.deepEqual([res.ok, res.where], [false, 'delete'])
  assert.equal(services.files.get(id).trashed, false)
})

test('PPT: 시간이 너무 걸리면 내보내기를 그만두고, 올린 PPT는 그래도 휴지통으로', () => {
  const { ctx, services } = make()
  services.intercept = (req) => {
    if (req.url.includes('/copy')) services.clock.offset += 280 * 1000 // 사본 만들기가 280초 걸렸다
    return undefined
  }
  const { id, done } = uploadPpt(ctx)
  assert.deepEqual([done.ok, done.where, done.error], [false, 'finish', 'PDF로 바꾸는 데 시간이 너무 오래 걸려요'])
  assert.equal(services.files.get(id).trashed, true, '올린 PPT')
  assert.ok([...services.files.values()].every((f) => f.mime !== SLIDES || f.trashed), '슬라이드')
  assert.ok(!services.log.some((line) => line.includes('docs.google.com')), '내보내기 길을 더 해 보지 않았다')
})

test('PPT: 사본의 답을 못 받으면 finish를 시작하고 200초쯤까지 이름으로 찾다가 그만둔다', () => {
  const { ctx, services } = make()
  services.intercept = (req) => {
    if (req.url.includes('/copy')) throw new Error('Timeout')
    return undefined
  }
  const before = services.clock.offset
  const { done } = uploadPpt(ctx)
  assert.equal(done.ok, false)
  assert.match(done.error, /^슬라이드로 바꾸지 못했어요: Timeout/)
  const waited = services.clock.offset - before
  assert.ok(waited >= 200 * 1000 && waited <= 210 * 1000, `${waited}ms`)
})

test('PDF인지는 형식 글자로 본다: 내보내기 주소가 HTML을 주면 다음 길로', () => {
  const { ctx, services } = make()
  services.intercept = (req) => (req.url.includes('/feeds/download/') ? services.reply(200, '<html>로그인</html>', { 'Content-Type': 'text/html' }) : undefined)
  const { done } = uploadPpt(ctx)
  assert.equal(done.ok, true, JSON.stringify(done))
  assert.ok(services.log.some((line) => /presentation\/d\/.+\/export\/pdf$/.test(line)))
})

test('ping: 폴더에 남은 30분 넘은 "리러닝 변환 중" 파일을 휴지통으로 (새것과 다른 파일은 그대로)', () => {
  const { ctx, services } = make()
  post(ctx, { key: KEY, op: 'ping' })
  const folder = services.props.get('folder')
  const add = (name, ageMin) => {
    const f = services.addFile({ name, mime: SLIDES, parents: [folder] })
    f.created -= ageMin * 60 * 1000
    return f
  }
  const stale = add('리러닝 변환 중 1234', 31)
  const fresh = add('리러닝 변환 중 5678', 5)
  const book = add('3단원 리러닝 변환 중 아님', 60)
  post(ctx, { key: KEY, op: 'ping' })
  assert.deepEqual([stale.trashed, fresh.trashed, book.trashed], [true, false, false])
})
