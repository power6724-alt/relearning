// 웹 주소의 제목을 대신 읽어 주는 작은 서버 기능 (Cloudflare Pages Functions, 무료 범위).
// 브라우저는 다른 사이트의 글을 읽지 못하게 막아서(CORS), 링크 자료를 더할 때 제목을 채우려면 서버가 읽어야 한다.
// GET /api/title?url=https://… → { "title": "…" | null }
// 지키는 것: https만, 이 PC·학교 안의 주소(사설 IP, localhost) 거절, 6초·256KB까지만 읽기, 제목 100자만 돌려주기.
// 아무 주소나 대신 읽어 주는 통로가 되지 않게 글은 돌려주지 않는다(제목 한 줄만).

const MAX_BYTES = 256 * 1024
const WAIT_MS = 6000

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=86400' },
  })

function blockedHost(host) {
  const h = host.toLowerCase()
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true
  if (h.startsWith('[')) return true // IPv6 글자 주소는 받지 않는다
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h)
  if (!m) return !h.includes('.')
  const [a, b] = [Number(m[1]), Number(m[2])]
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" }
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole
    }
    return ENTITIES[code.toLowerCase()] ?? whole
  })
}

function findTitle(html) {
  const meta = (name) => {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*>`, 'i')
    const tag = re.exec(html)?.[0]
    return tag ? /content=["']([^"']*)["']/i.exec(tag)?.[1] : null
  }
  const raw = meta('og:title') || meta('twitter:title') || /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || ''
  const title = decodeEntities(raw).replace(/\s+/g, ' ').trim().slice(0, 100)
  return title || null
}

async function readSome(response) {
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const parts = []
  let size = 0
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.byteLength
  }
  reader.cancel().catch(() => {})
  const out = new Uint8Array(Math.min(size, MAX_BYTES))
  let at = 0
  for (const part of parts) {
    const take = part.subarray(0, out.length - at)
    out.set(take, at)
    at += take.length
    if (at >= out.length) break
  }
  return out
}

function decode(bytes, contentType) {
  const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 4096))
  const label = /charset=["']?([\w-]+)/i.exec(contentType || '')?.[1] || /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] || 'utf-8'
  try {
    return new TextDecoder(label.toLowerCase()).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

export async function onRequestGet({ request }) {
  let target
  try {
    target = new URL(new URL(request.url).searchParams.get('url') || '')
  } catch {
    return json({ title: null }, 400)
  }
  if (target.protocol !== 'https:' || blockedHost(target.hostname) || target.port) return json({ title: null }, 400)
  try {
    const response = await fetch(target.toString(), {
      redirect: 'follow',
      signal: AbortSignal.timeout(WAIT_MS),
      headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Mozilla/5.0 (compatible; link-title)' },
    })
    const finalHost = new URL(response.url || target.toString())
    if (finalHost.protocol !== 'https:' || blockedHost(finalHost.hostname)) return json({ title: null })
    const type = response.headers.get('content-type') || ''
    if (!response.ok || !/html/i.test(type)) return json({ title: null })
    return json({ title: findTitle(decode(await readSome(response), type)) })
  } catch {
    return json({ title: null })
  }
}
