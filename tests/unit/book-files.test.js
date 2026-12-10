// 교재 PDF 받기 (src/lib/bookFiles.js, docs/board-design.md 19.7) — /api/file과 스크립트를 흉내 내는 가짜 fetch, 가짜 Cache Storage로 본다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PART_BYTES, createBookFiles, decodePart, deployIdOf, makeFileRef, parseFileRef, partCountOf, scriptUrlOf } from '../../src/lib/bookFiles.js'

const ORIGIN = 'https://my-relearning.example'
const S = 'AKfycb' + 'x'.repeat(50)
const F = '1Abc_DEF-' + 'q'.repeat(24)
const REF = `${S}/${F}`
const DAY = 86400000

function bytesOf(size) {
  const out = new Uint8Array(size)
  for (let i = 0; i < size; i++) out[i] = (i * 31 + 7) & 255
  return out
}
const partText = (bytes, p) => {
  const count = partCountOf(bytes.length)
  if (!(p >= 0 && p < count)) return '!notfound'
  return `ok ${p} ${count} ${bytes.length}\n${Buffer.from(bytes.subarray(p * PART_BYTES, (p + 1) * PART_BYTES)).toString('base64')}`
}

/** 가짜 Cache Storage. broken이면 모든 것이 실패한다 */
function fakeCaches({ broken = false } = {}) {
  const map = new Map()
  const url = (k) => (typeof k === 'string' ? k : k.url)
  const cache = {
    match: async (k) => map.get(url(k))?.clone(),
    put: async (k, res) => {
      map.set(url(k), res)
    },
    keys: async () => [...map.keys()].map((k) => new Request(k)),
    delete: async (k) => map.delete(url(k)),
  }
  return {
    map,
    open: async () => {
      if (broken) throw new DOMException('quota', 'QuotaExceededError')
      return cache
    },
  }
}

/**
 * 가짜 네트워크. edge(p, n, init, url): /api/file의 답을 정한다 (n = 그 조각을 몇 번째 묻는가). 비우면 진짜처럼 조각을 준다(w=1이면 204).
 * 스크립트 주소는 늘 진짜처럼 답한다.
 */
function setup({ size = 2 * PART_BYTES + 5, edge, script, caches = fakeCaches(), now = () => 1000 * DAY, partTimeoutMs } = {}) {
  const bytes = bytesOf(size)
  const calls = []
  const seen = new Map()
  const sleeps = []
  const fetch = async (url, init) => {
    const u = new URL(url)
    const p = Number(u.searchParams.get('p'))
    const w = u.searchParams.get('w') === '1' ? ' w' : ''
    calls.push(u.origin === ORIGIN ? `edge ${p}${w}` : `script ${p}`)
    if (u.origin === ORIGIN) {
      const key = `edge ${p}${w}`
      seen.set(key, (seen.get(key) ?? 0) + 1)
      const custom = await edge?.(p, seen.get(key), init, u)
      if (custom) return custom
      const text = partText(bytes, p)
      if (w) return text.startsWith('ok') ? new Response(null, { status: 204 }) : new Response('!notfound', { status: 502 })
      return text.startsWith('ok') ? new Response(text) : new Response('!notfound', { status: 502 })
    }
    assert.equal(url.split('?')[0], `https://script.google.com/macros/s/${S}/exec`)
    return script?.(p) ?? new Response(partText(bytes, p))
  }
  const files = createBookFiles({ fetch, caches, origin: ORIGIN, now, sleep: async (ms) => sleeps.push(ms), random: () => 0.5, partTimeoutMs })
  return { files, bytes, calls, sleeps, caches }
}
const same = async (blob, bytes) => assert.ok(Buffer.from(await blob.arrayBuffer()).equals(Buffer.from(bytes)), '바이트가 같다')
const html = (status = 200) => new Response('<!DOCTYPE html><html><body>앱</body></html>', { status, headers: { 'content-type': 'text/html' } })

test('주소·조각 셈: fileRef 만들기·읽기, 배포 번호 뽑기, 조각 수, 조각 풀기의 검사', () => {
  assert.equal(makeFileRef(S, F), REF)
  assert.equal(makeFileRef('short', F), null)
  assert.equal(makeFileRef(S, 'a/b'), null)
  assert.deepEqual(parseFileRef(REF), { s: S, f: F })
  assert.equal(parseFileRef(`${S}/${F}/x`), null)
  assert.equal(parseFileRef(null), null)
  assert.equal(deployIdOf(` https://script.google.com/macros/s/${S}/exec `), S)
  assert.equal(deployIdOf(`https://script.google.com/a/macros/school.example.kr/s/${S}/exec`), S)
  assert.equal(deployIdOf(`https://script.google.com/macros/s/${S}/dev`), null)
  assert.equal(deployIdOf(`https://evil.example/macros/s/${S}/exec`), null)
  assert.equal(scriptUrlOf(S), `https://script.google.com/macros/s/${S}/exec`, 'Node에서도 던지지 않는다')
  assert.deepEqual([partCountOf(1), partCountOf(PART_BYTES), partCountOf(PART_BYTES + 1), partCountOf(0), partCountOf(1.5)], [1, 1, 2, 0, 0])

  const bytes = bytesOf(PART_BYTES + 10)
  const one = decodePart(partText(bytes, 1), { p: 1, bytes: bytes.length })
  assert.deepEqual([one.count, one.total, one.data.length], [2, PART_BYTES + 10, 10])
  const code = (fn) => {
    try {
      fn()
    } catch (error) {
      return error.code
    }
    return 'none'
  }
  assert.equal(code(() => decodePart('!notfound', { p: 0 })), 'notfound')
  assert.equal(code(() => decodePart(partText(bytes, 1), { p: 0 })), 'bad-part', '번호가 다름')
  assert.equal(code(() => decodePart(partText(bytes, 1), { p: 1, bytes: 99 })), 'bad-part', '크기가 다름')
  assert.equal(code(() => decodePart(`ok 1 2 ${PART_BYTES + 10}\nAAAA`, { p: 1 })), 'bad-part', '길이가 다름')
  assert.equal(code(() => decodePart('<html>', { p: 0 })), 'bad-part')
})

test('받기: /api/file로 2개씩 받아 이어 붙이고 진행률은 1까지. 두 번째는 기기 보관함에서(묻지 않는다)', async () => {
  const { files, bytes, calls, caches } = setup()
  const seen = []
  const blob = await files.fetchBook(REF, bytes.length, { onProgress: (f) => seen.push(f) })
  assert.equal(blob.type, 'application/pdf')
  await same(blob, bytes)
  assert.deepEqual(calls.sort(), ['edge 0', 'edge 1', 'edge 2'])
  assert.equal(seen.at(-1), 1)
  assert.ok(seen.every((f, i) => i === 0 || f >= seen[i - 1]))
  const entry = caches.map.get(`${ORIGIN}/__book/${F}`)
  assert.equal(entry.headers.get('x-at'), String(1000 * DAY))
  assert.equal(await files.hasBook(REF), true)
  calls.length = 0
  await same(await files.fetchBook(REF, bytes.length), bytes)
  assert.equal(calls.length, 0)
})

test('바이트 수를 모르면 0번 조각의 첫 줄에서 읽는다', async () => {
  const { files, bytes, calls } = setup({ size: PART_BYTES + 3 })
  await same(await files.fetchBook(REF, undefined), bytes)
  assert.deepEqual(calls, ['edge 0', 'edge 1'])
})

test('함수가 없거나 고장이면(개발 서버의 HTML, HTML 502, 404) 그 받기의 나머지는 스크립트에 바로 묻는다', async () => {
  for (const answer of [() => html(200), () => html(502), () => new Response('Not Found', { status: 404 })]) {
    const { files, bytes, calls } = setup({ edge: answer })
    await same(await files.fetchBook(REF, bytes.length), bytes)
    assert.ok(calls.filter((c) => c.startsWith('edge')).length <= 2, '처음 물은 것만 함수로')
    assert.deepEqual(calls.filter((c) => c.startsWith('script')).sort(), ['script 0', 'script 1', 'script 2'])
  }
})

test('함수가 "스크립트에서 못 받았다"(!로 시작하는 502)면 스크립트로 가지 않고 1·2·4초 뒤 다시 묻는다', async () => {
  const { files, bytes, calls, sleeps } = setup({ size: 100, edge: (p, n) => (n <= 3 ? new Response('!upstream 500', { status: 502 }) : null) })
  await same(await files.fetchBook(REF, bytes.length), bytes)
  assert.deepEqual(calls, ['edge 0', 'edge 0', 'edge 0', 'edge 0'])
  assert.deepEqual(sleeps, [1000, 2000, 4000], '±20% 흔들기 (random 0.5 → 그대로)')
})

test('여덟 번 다 실패하면 code network. !notfound는 다시 묻지 않고 code notfound', async () => {
  const busy = setup({ size: 100, edge: () => new Response('!notok', { status: 502 }) })
  await assert.rejects(busy.files.fetchBook(REF, 100), (e) => e.code === 'network' && e.message === '교재를 받지 못했어요. 잠시 뒤 다시 해 보세요.')
  assert.equal(busy.calls.length, 8)
  assert.deepEqual(busy.sleeps, [1000, 2000, 4000, 8000, 8000, 8000, 8000])

  const gone = setup({ size: 100, edge: () => new Response('!notfound', { status: 502 }) })
  await assert.rejects(gone.files.fetchBook(REF, 100), (e) => e.code === 'notfound')
  assert.equal(gone.calls.length, 1)
  const goneDirect = setup({ size: 100, edge: () => html(), script: () => new Response('!notfound') })
  await assert.rejects(goneDirect.files.fetchBook(REF, 100), (e) => e.code === 'notfound')
  assert.deepEqual(goneDirect.calls, ['edge 0', 'script 0'])
})

test('스크립트에 바로 물을 때 끊김·읽을 수 없는 답·붐빔 화면은 다시 묻는다', async () => {
  let n = 0
  const { files, bytes, calls } = setup({
    size: 100,
    edge: () => html(),
    script: () => {
      n += 1
      if (n === 1) throw new TypeError('Failed to fetch') // CORS 머리글 없는 오류 화면도 이렇게 온다
      if (n === 2) return html()
      return null
    },
  })
  await same(await files.fetchBook(REF, 100), bytes)
  assert.deepEqual(calls, ['edge 0', 'script 0', 'script 0', 'script 0'])
})

test('길이가 틀린 조각은 받지 않는다 (다시 묻고, 끝내 틀리면 실패)', async () => {
  const short = `ok 0 1 100\n${Buffer.from(bytesOf(90)).toString('base64')}`
  const { files, caches } = setup({ size: 100, edge: () => new Response(short) })
  await assert.rejects(files.fetchBook(REF, 100), (e) => e.code === 'network')
  assert.equal(caches.map.size, 0)
  const other = setup({ size: 100 })
  await assert.rejects(other.files.fetchBook(REF, 120), (e) => e.code === 'network', '자료 줄의 b와 다른 크기')
})

test('같은 교재를 두 곳에서 동시에 받으면 한 번만 받는다. 한쪽이 그만둬도 다른 쪽은 받는다', async () => {
  const { files, bytes, calls } = setup()
  const [a, b] = await Promise.all([files.fetchBook(REF, bytes.length), files.fetchBook(REF, bytes.length)])
  await same(a, bytes)
  assert.equal(a, b)
  assert.equal(calls.length, 3)

  const again = setup()
  const stop = new AbortController()
  const quitter = again.files.fetchBook(REF, again.bytes.length, { signal: stop.signal })
  const stayer = again.files.fetchBook(REF, again.bytes.length)
  stop.abort()
  await assert.rejects(quitter, (e) => e.name === 'AbortError')
  await same(await stayer, again.bytes)
  await assert.rejects(again.files.fetchBook(REF, 1, { signal: stop.signal }), (e) => e.name === 'AbortError', '이미 그만둔 신호')
  await assert.rejects(again.files.fetchBook('nope', 1), (e) => e.code === 'bad-ref')
})

test('보관함 정리: 30일 넘은 것과 새것 40개 밖의 것을 지운다', async () => {
  let clock = 1000 * DAY
  const caches = fakeCaches()
  const { files } = setup({ caches, now: () => clock })
  const old = makeFileRef(S, 'old' + 'o'.repeat(20))
  await files.putBook(old, new Blob(['x']))
  clock += 31 * DAY
  const refs = Array.from({ length: 41 }, (_, i) => makeFileRef(S, `book${String(i).padStart(3, '0')}xxxxxxxx`))
  for (const ref of refs) {
    clock += 1000
    await files.putBook(ref, new Blob(['y']))
  }
  assert.equal(caches.map.size, 40)
  assert.equal(await files.hasBook(old), false, '30일 넘음')
  assert.equal(await files.hasBook(refs[0]), false, '가장 오래된 41번째')
  assert.equal(await files.hasBook(refs[40]), true)
  await files.dropBook(refs[40])
  assert.equal(await files.hasBook(refs[40]), false)
})

test('기기 보관함이 고장이거나 없어도 받기는 되고, 이 화면에서는 메모리에 두어 다시 받지 않는다. dropBook은 메모리도 비운다', async () => {
  for (const caches of [fakeCaches({ broken: true }), null]) {
    const { files, bytes, calls } = setup({ size: 100, caches })
    await same(await files.fetchBook(REF, 100), bytes)
    assert.equal(calls.length, 1)
    await same(await files.fetchBook(REF, 100), bytes)
    assert.equal(calls.length, 1, '두 번째는 묻지 않는다')
    assert.equal(await files.hasBook(REF), true)
    await files.dropBook(REF)
    assert.equal(await files.hasBook(REF), false)
  }
})

test('보관함에 넣으면 보관함에서 다시 읽은 것(디스크의 것)으로 답한다', async () => {
  const caches = fakeCaches()
  const { files } = setup({ size: 100, caches })
  // 보관함에 넣을 때 표시를 한다 (첫 바이트를 'S'로): 답이 보관함에서 온 것인지 알 수 있게
  const cache = await caches.open()
  const put = cache.put
  cache.put = async (k, res) => {
    const bytes = new Uint8Array(await res.arrayBuffer())
    bytes[0] = 83
    return put(k, new Response(bytes, { headers: res.headers }))
  }
  const blob = await files.fetchBook(REF, 100)
  assert.equal(new Uint8Array(await blob.arrayBuffer())[0], 83)
})

test('뒷 조각이 먼저 와도 차례대로 이어 붙여 바이트가 같다', async () => {
  const { files, bytes } = setup({ size: 3 * PART_BYTES + 9, edge: async (p) => (p === 0 ? new Promise((resolve) => setTimeout(() => resolve(null), 40)) : null) })
  await same(await files.fetchBook(REF, bytes.length), bytes)
})

test('답이 오지 않는 요청은 시간이 지나면 버리고 다시 묻는다 (partTimeoutMs)', async () => {
  const { files, bytes, calls } = setup({
    size: 100,
    partTimeoutMs: 20,
    edge: (p, n, init) => (n === 1 ? new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('시간 초과', 'AbortError')))) : null),
  })
  await same(await files.fetchBook(REF, 100), bytes)
  assert.deepEqual(calls, ['edge 0', 'edge 0'])
})

test('stagger: 보관함에 없을 때만 첫 조각 전에 0~2초 쉰다', async () => {
  const { files, sleeps } = setup({ size: 100 })
  await files.fetchBook(REF, 100, { stagger: true })
  assert.deepEqual(sleeps, [1000], 'random 0.5 → 1초')
  await files.fetchBook(REF, 100, { stagger: true })
  assert.deepEqual(sleeps, [1000], '보관함에 있으면 쉬지 않는다')
})

test('warmBook: 조각마다 w=1을 하나씩 차례로, 붐비면 다시, 한 번 데운 파일은 다시 묻지 않는다', async () => {
  const { files, calls, sleeps } = setup({ size: 2 * PART_BYTES + 5, edge: (p, n, init, u) => (u.searchParams.get('w') && p === 1 && n === 1 ? new Response('!upstream 500', { status: 502 }) : null) })
  assert.equal(await files.warmBook(REF, 2 * PART_BYTES + 5), true)
  assert.deepEqual(calls, ['edge 0 w', 'edge 1 w', 'edge 1 w', 'edge 2 w'])
  assert.deepEqual(sleeps, [1000])
  assert.equal(await files.warmBook(REF, 2 * PART_BYTES + 5), true)
  assert.equal(calls.length, 4, '두 번째는 묻지 않는다')
  assert.equal(await files.warmBook(REF, undefined), false, '바이트 수를 모르면 데우지 않는다')
  assert.equal(await files.warmBook('bad', 5), false)

  const noFunction = setup({ size: 100, edge: () => html() })
  assert.equal(await noFunction.files.warmBook(REF, 100), false, '개발 서버처럼 함수가 없으면 조용히 그만')
  assert.deepEqual(noFunction.calls, ['edge 0 w'])
  const gone = setup({ size: 100, edge: () => new Response('!notfound', { status: 502 }) })
  assert.equal(await gone.files.warmBook(REF, 100), false)
  assert.equal(gone.calls.length, 1)
})
