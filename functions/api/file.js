// 교재 조각을 저장해 두고 내주는 작은 서버 기능 (Cloudflare Pages Functions, 무료 범위). 설계: docs/board-design.md 19.4
// GET /api/file?s={배포 번호}&f={파일 번호}&p={조각 번호}
// 선생님의 교재 저장소 스크립트는 한꺼번에 30개까지만 돈다. 학생 25명이 스크립트에 바로 물으면 넘치므로,
// 학생 기기는 여기에 묻고, 여기는 한 번 받은 조각을 Cloudflare에 저장해 두었다가 그대로 준다. 저장해 둔 것이 없을 때만 스크립트에 묻는다.
// 몸통은 글자로 풀지 않는다(무료 함수의 계산 시간 10ms). 첫 세 글자 "ok "만 본다.
// 누구나 아무 Apps Script의 글자를 이 주소로 받아 갈 수 있지만 글자로만 나가고(nosniff) 화면에서 실행되지 않는다(받아들이는 위험).

const MAX_BYTES = 6 * 1024 * 1024 // 조각 하나(3MiB)의 base64는 4MB쯤
const S_SHAPE = /^[A-Za-z0-9_-]{20,200}$/
const F_SHAPE = /^[A-Za-z0-9_-]{10,100}$/
const P_SHAPE = /^(0|[1-9][0-9]{0,2})$/ // 0~999
const NOT_FOUND = [...'!notfound'].map((c) => c.charCodeAt(0))

// 실패는 저장하지 않는다. 몸통은 '!'로 시작하는 짧은 까닭 (앱이 "함수는 있는데 스크립트가 실패했다"로 알아본다)
const fail = (why, status = 502) => new Response(`!${why}`, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })

/**
 * 교재 조각 하나를 준다: 저장해 둔 것이 있으면 그것, 없으면 스크립트에서 받아 "ok "로 시작할 때만 저장하고 준다.
 * @param {{ request: Request, waitUntil: (promise: Promise<unknown>) => void }} context
 * w=1("미리 데우기"): 조각을 돌려주지 않고 저장만 해 둔다. 선생님 기기는 자기가 올린 PDF를 이 함수에 묻지 않으므로,
 * 올린 뒤 한 번 데워 두어야 학생 25명이 한꺼번에 와도 스크립트에 몰리지 않는다. 저장 열쇠에는 w가 들어가지 않는다.
 * @returns {Promise<Response>} 200 조각 글자 | 204 데우기 끝 | 400 모양이 틀림 | 502 스크립트에서 받지 못함
 */
export async function onRequestGet({ request, waitUntil }) {
  const url = new URL(request.url)
  const s = url.searchParams.get('s') ?? ''
  const f = url.searchParams.get('f') ?? ''
  const p = url.searchParams.get('p') ?? ''
  if (!S_SHAPE.test(s) || !F_SHAPE.test(f) || !P_SHAPE.test(p)) return fail('bad', 400)

  // 저장 열쇠: 세 값만 정해진 순서로 (다른 인자를 붙여도 같은 저장을 쓴다)
  const key = new Request(`${url.origin}/api/file?s=${s}&f=${f}&p=${p}`)
  const warm = url.searchParams.get('w') === '1'
  const cache = caches.default
  const hit = await cache.match(key)
  if (hit) return warm ? new Response(null, { status: 204 }) : hit

  let upstream
  try {
    upstream = await fetch(`https://script.google.com/macros/s/${s}/exec?f=${f}&p=${p}`, { redirect: 'follow' })
  } catch {
    return fail('network')
  }
  if (!upstream.ok) return fail(`upstream ${upstream.status}`)
  if (/^text\/html/i.test(upstream.headers.get('content-type') || '')) return fail('html') // 구글의 오류·로그인 화면
  const length = Number(upstream.headers.get('content-length'))
  if (length > MAX_BYTES) return fail('toolarge')
  let body
  try {
    body = await upstream.arrayBuffer()
  } catch {
    return fail('network')
  }
  if (body.byteLength > MAX_BYTES) return fail('toolarge')
  const head = new Uint8Array(body, 0, Math.min(NOT_FOUND.length, body.byteLength))
  if (head.length < 3 || head[0] !== 0x6f || head[1] !== 0x6b || head[2] !== 0x20) {
    // 스크립트가 "그런 파일 없음"이라고 했으면 그대로 알린다 (앱이 다시 묻지 않게). 그 밖에는 notok
    return fail(head.length === NOT_FOUND.length && head.every((b, i) => b === NOT_FOUND[i]) ? 'notfound' : 'notok')
  }

  const response = new Response(body, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=2592000, immutable',
      'x-content-type-options': 'nosniff',
      'content-length': String(body.byteLength),
    },
  })
  if (warm) {
    await cache.put(key, response) // 기다린다: 다음 요청이 꼭 저장된 것을 받게
    return new Response(null, { status: 204 })
  }
  waitUntil(cache.put(key, response.clone()))
  return response
}
