// 웹 주소 제목 읽기 (functions/api/title.js) — 진짜 인터넷 없이, fetch를 가짜로 바꿔서 본다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { onRequestGet } from '../../functions/api/title.js'

const ask = async (url) => {
  const response = await onRequestGet({ request: new Request(`https://my-relearning.example/api/title?url=${encodeURIComponent(url)}`) })
  return { status: response.status, ...(await response.json()) }
}

function fakeFetch(t, body, { type = 'text/html; charset=utf-8', finalUrl } = {}) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url)
    const response = new Response(body, { headers: { 'content-type': type } })
    Object.defineProperty(response, 'url', { value: finalUrl ?? url })
    return response
  })
  return calls
}

test('제목: og:title이 먼저, 없으면 <title>. 글자 참조를 풀고 빈칸을 줄인다', async (t) => {
  fakeFetch(t, '<html><head><meta property="og:title" content="대한민국 임시 정부 &amp; 독립운동"><title>다른 제목</title></head></html>')
  assert.deepEqual(await ask('https://example.org/a'), { status: 200, title: '대한민국 임시 정부 & 독립운동' })
})

test('제목: <title>만 있는 쪽, EUC-KR로 된 옛 한국어 사이트', async (t) => {
  fakeFetch(t, '<html><head><title>\n  우리 역사   넷\n</title></head></html>')
  assert.equal((await ask('https://example.org/b')).title, '우리 역사 넷')
  t.mock.restoreAll()
  // "역사" (EUC-KR: BF AA BB E7)
  const bytes = new Uint8Array([...new TextEncoder().encode('<html><head><meta charset="euc-kr"><title>'), 0xbf, 0xaa, 0xbb, 0xe7, ...new TextEncoder().encode('</title></head></html>')])
  fakeFetch(t, bytes, { type: 'text/html' })
  assert.equal((await ask('https://example.org/c')).title, '역사')
})

test('거절: https가 아님, 이 PC·학교 안의 주소, 포트, HTML이 아님', async (t) => {
  const calls = fakeFetch(t, '<title>안 돼</title>')
  for (const bad of ['http://example.org/', 'https://localhost/', 'https://127.0.0.1/', 'https://192.168.0.1/', 'https://10.1.2.3/', 'https://172.20.0.1/', 'https://intranet/', 'https://example.org:8443/', 'not a url']) {
    assert.deepEqual(await ask(bad), { status: 400, title: null }, bad)
  }
  assert.equal(calls.length, 0, '거절한 주소는 읽으러 가지 않는다')
  t.mock.restoreAll()
  fakeFetch(t, '%PDF-1.7', { type: 'application/pdf' })
  assert.equal((await ask('https://example.org/file.pdf')).title, null)
  t.mock.restoreAll()
  fakeFetch(t, '<title>안 돼</title>', { finalUrl: 'https://192.168.0.5/' })
  assert.equal((await ask('https://example.org/redirect')).title, null, '안쪽 주소로 넘겨지면 돌려주지 않는다')
})
