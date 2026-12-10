// 교재 조각 함수 (functions/api/file.js, docs/board-design.md 19.4) — 진짜 Cloudflare·구글 없이, caches와 fetch를 가짜로 바꿔서 본다.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { onRequestGet } from '../../functions/api/file.js'

const S = 'AKfycbx' + 'A'.repeat(40)
const F = '1AbC_dEf-' + 'g'.repeat(24)
const ORIGIN = 'https://my-relearning.example'

let store
let pending
beforeEach(() => {
  store = new Map()
  pending = []
  globalThis.caches = {
    default: {
      match: async (req) => store.get(req.url)?.clone(),
      put: async (req, res) => {
        store.set(req.url, res)
      },
    },
  }
})

async function ask(query) {
  const response = await onRequestGet({ request: new Request(`${ORIGIN}/api/file?${query}`), waitUntil: (p) => pending.push(p) })
  await Promise.all(pending)
  return { status: response.status, headers: response.headers, text: await response.text() }
}
function fakeFetch(t, makeResponse) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init })
    return makeResponse()
  })
  return calls
}
const PART = `ok 0 1 5\n${Buffer.from('%PDF-').toString('base64')}`

test('모양이 틀린 인자는 400 (스크립트에 묻지 않는다)', async (t) => {
  const calls = fakeFetch(t, () => new Response(PART))
  for (const q of [`s=short&f=${F}&p=0`, `s=${S}&f=bad/id&p=0`, `s=${S}&f=${F}&p=1000`, `s=${S}&f=${F}&p=01`, `s=${S}&f=${F}`, `f=${F}&p=0`]) {
    assert.equal((await ask(q)).status, 400, q)
  }
  assert.equal(calls.length, 0)
})

test('처음: 스크립트 주소에서 받아 저장하고 머리글과 함께 준다. 두 번째는 저장한 것을 준다', async (t) => {
  const calls = fakeFetch(t, () => new Response(PART, { headers: { 'content-type': 'text/plain' } }))
  const first = await ask(`s=${S}&f=${F}&p=0`)
  assert.equal(first.status, 200)
  assert.equal(first.text, PART)
  assert.equal(calls[0].url, `https://script.google.com/macros/s/${S}/exec?f=${F}&p=0`)
  assert.equal(calls[0].init.redirect, 'follow')
  assert.equal(first.headers.get('cache-control'), 'public, max-age=2592000, immutable')
  assert.equal(first.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(first.headers.get('content-length'), String(Buffer.byteLength(PART)))
  assert.deepEqual([...store.keys()], [`${ORIGIN}/api/file?s=${S}&f=${F}&p=0`])

  const second = await ask(`p=0&f=${F}&s=${S}&x=1&_=2`) // 인자 순서가 다르고 다른 인자가 붙어도 같은 저장
  assert.equal(second.text, PART)
  assert.equal(calls.length, 1, '두 번째는 스크립트에 묻지 않는다')
  assert.equal(store.size, 1)
})

test('실패는 502와 !까닭, 저장하지 않는다: !notfound, HTML 화면, 500, 6MB 넘음, 끊김', async (t) => {
  const cases = [
    [() => new Response('!notfound'), '!notfound'],
    [() => new Response('!error 드라이브 오류'), '!notok'],
    [() => new Response('<!DOCTYPE html><html>busy</html>', { headers: { 'content-type': 'text/html' } }), '!html'],
    [() => new Response('<html>busy</html>'), '!notok'],
    [() => Object.assign(new Response('ok 1 2 3'), { arrayBuffer: () => Promise.reject(new TypeError('cut')) }), '!network'],
    [() => new Response('error', { status: 500 }), '!upstream 500'],
    [() => new Response(new Uint8Array(6 * 1024 * 1024 + 1).fill(0x6f)), '!toolarge'],
    [() => new Response(''), '!notok'],
    [() => Promise.reject(new TypeError('fetch failed')), '!network'],
  ]
  for (const [make, why] of cases) {
    t.mock.restoreAll()
    fakeFetch(t, make)
    const res = await ask(`s=${S}&f=${F}&p=1`)
    assert.equal(res.status, 502, why)
    assert.equal(res.text, why)
    assert.equal(res.headers.get('cache-control'), 'no-store')
  }
  assert.equal(store.size, 0)
})

test('w=1(미리 데우기): 없으면 받아 저장을 마친 뒤 204, 있으면 묻지 않고 204, 실패는 지금처럼 502. 저장 열쇠에 w는 없다', async (t) => {
  const calls = fakeFetch(t, () => new Response(PART))
  const warm = async (query) => {
    const response = await onRequestGet({ request: new Request(`${ORIGIN}/api/file?${query}`), waitUntil: () => assert.fail('데우기는 waitUntil을 쓰지 않는다') })
    return { status: response.status, text: await response.text() }
  }
  assert.deepEqual(await warm(`s=${S}&f=${F}&p=0&w=1`), { status: 204, text: '' })
  assert.deepEqual([...store.keys()], [`${ORIGIN}/api/file?s=${S}&f=${F}&p=0`], '답하기 전에 저장을 마쳤다')
  assert.deepEqual(await warm(`s=${S}&f=${F}&p=0&w=1`), { status: 204, text: '' })
  assert.equal(calls.length, 1, '두 번째 데우기는 묻지 않는다')
  assert.equal((await ask(`s=${S}&f=${F}&p=0`)).text, PART, '데운 것을 보통 요청이 받는다')
  assert.equal(calls.length, 1)
  t.mock.restoreAll()
  fakeFetch(t, () => new Response('!notfound'))
  assert.deepEqual(await warm(`s=${S}&f=${F}&p=1&w=1`), { status: 502, text: '!notfound' })
  assert.equal((await warm(`s=bad&f=${F}&p=1&w=1`)).status, 400)
  assert.equal(store.size, 1)
})
