// 교재 PDF 받기 (모든 기기). 설계: docs/board-design.md 19.7
// 교재 자료 줄의 f("배포 번호/파일 번호")로 PDF를 조각(3MiB)씩 받아 이어 붙이고, 기기 보관함(Cache Storage)에 넣어 둔다.
// 조각은 먼저 우리 Cloudflare 함수(/api/file)에 묻는다: 학생 25명이 선생님 스크립트에 바로 물으면 "한꺼번에 30개" 한도를 넘는다.
// 함수가 아예 없거나 고장일 때만(개발 서버 등) 그 뒤로는 스크립트에 바로 묻는다.
// Firebase·React를 쓰지 않는다. 시험이 fetch·caches·시계를 바꿔 끼울 수 있게 createBookFiles로 만든다.

/** 조각 하나의 원본 크기 (스크립트의 PART와 같다. 3의 배수라 조각마다 base64가 딱 떨어진다) */
export const PART_BYTES = 3 * 1024 * 1024

const S_SHAPE = /^[A-Za-z0-9_-]{20,200}$/
const F_SHAPE = /^[A-Za-z0-9_-]{10,100}$/
const REF_SHAPE = /^([A-Za-z0-9_-]{20,200})\/([A-Za-z0-9_-]{10,100})$/
const URL_SHAPE = /^https:\/\/script\.google\.com\/(?:a\/macros\/[A-Za-z0-9.-]+|macros)\/s\/([A-Za-z0-9_-]{20,200})\/exec$/
const CACHE_NAME = 'rl-books-v1'
const KEEP_DAYS = 30
const KEEP_COUNT = 40
const TRIES = 8 // 조각 하나를 묻는 횟수 (학생 25명이 한꺼번에 와서 붐빌 때를 견디게)
const WAITS = [1000, 2000, 4000, 8000, 8000, 8000, 8000] // 다시 묻기 전에 기다리는 시간 (±20%)
const PART_TIMEOUT_MS = 45000 // 조각 요청 하나를 기다리는 시간 (멈춘 연결)
const STAGGER_MS = 2000 // stagger: 첫 조각 전에 0~이만큼 쉰다
const AT_ONCE = 2 // 한 번에 받는 조각 수

const MESSAGES = {
  'bad-ref': '교재 주소가 올바르지 않아요.',
  notfound: '교재를 찾지 못했어요. 선생님이 교재를 지웠을 수 있어요.',
  network: '교재를 받지 못했어요. 잠시 뒤 다시 해 보세요.',
}
const failure = (code, cause) => Object.assign(new Error(MESSAGES[code], { cause }), { code })
const partError = (code, message) => Object.assign(new Error(message), { code })
const abortError = () => new DOMException('교재 받기를 그만두었어요.', 'AbortError')
const isCount = (n) => Number.isInteger(n) && n > 0

/**
 * 교재 자료 줄의 f를 만든다.
 * @param {string} deployId 스크립트 배포 번호
 * @param {string} fileId 드라이브 파일 번호
 * @returns {string | null} '배포 번호/파일 번호'. 모양이 틀리면 null
 */
export function makeFileRef(deployId, fileId) {
  return typeof deployId === 'string' && typeof fileId === 'string' && S_SHAPE.test(deployId) && F_SHAPE.test(fileId) ? `${deployId}/${fileId}` : null
}

/**
 * 교재 자료 줄의 f를 읽는다.
 * @param {unknown} ref
 * @returns {{ s: string, f: string } | null} s: 배포 번호, f: 파일 번호. 모양이 틀리면 null
 */
export function parseFileRef(ref) {
  const m = typeof ref === 'string' ? REF_SHAPE.exec(ref) : null
  return m ? { s: m[1], f: m[2] } : null
}

/**
 * 스크립트 웹 앱 주소에서 배포 번호를 뽑는다.
 * @param {unknown} url https://script.google.com/macros/s/{번호}/exec 또는 …/a/macros/{도메인}/s/{번호}/exec
 * @returns {string | null}
 */
export function deployIdOf(url) {
  const m = typeof url === 'string' ? URL_SHAPE.exec(url.trim()) : null
  return m ? m[1] : null
}

// 개발 서버에서만: localStorage의 rl-fake-store(가짜 저장소 주소)가 있으면 그것 (19.9)
function fakeStoreUrl() {
  try {
    if (!import.meta.env?.DEV) return null
    const url = globalThis.localStorage?.getItem('rl-fake-store')
    return url && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/exec$/.test(url) ? url : null
  } catch {
    return null
  }
}

/**
 * 배포 번호로 부를 스크립트 주소. 개발 서버에서는 가짜 저장소 주소로 바꿀 수 있다.
 * @param {string} s 배포 번호
 * @returns {string}
 */
export function scriptUrlOf(s) {
  return fakeStoreUrl() ?? `https://script.google.com/macros/s/${s}/exec`
}

/**
 * 파일 크기로 조각 수를 센다.
 * @param {number} bytes
 * @returns {number} 바이트 수가 양의 정수가 아니면 0
 */
export function partCountOf(bytes) {
  return isCount(bytes) ? Math.ceil(bytes / PART_BYTES) : 0
}

function fromBase64(text) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text)
  const binary = atob(text)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/**
 * 스크립트가 준 조각 글자를 푼다: 첫 줄 'ok p 조각수 전체바이트', 다음 줄 base64.
 * @param {string} text
 * @param {{ p: number, bytes?: number }} want p: 바라는 조각 번호, bytes: 아는 전체 바이트 수(모르면 비운다)
 * @returns {{ count: number, total: number, data: Uint8Array }}
 *   '!notfound'면 code 'notfound', 모양·번호·길이가 틀리면 code 'bad-part'인 Error
 */
export function decodePart(text, { p, bytes } = {}) {
  const body = String(text ?? '')
  if (body.startsWith('!notfound')) throw partError('notfound', '교재를 찾지 못했어요.')
  const cut = body.indexOf('\n')
  const m = /^ok (\d+) (\d+) (\d+)$/.exec(cut < 0 ? body : body.slice(0, cut))
  if (!m || cut < 0) throw partError('bad-part', '조각의 모양이 맞지 않아요.')
  const [got, count, total] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (got !== p || !isCount(total) || count !== partCountOf(total)) throw partError('bad-part', '조각 번호가 맞지 않아요.')
  if (isCount(bytes) && total !== bytes) throw partError('bad-part', '교재의 크기가 맞지 않아요.')
  let data
  try {
    data = fromBase64(body.slice(cut + 1).trim())
  } catch {
    throw partError('bad-part', '조각을 풀지 못했어요.')
  }
  if (data.length !== Math.min(PART_BYTES, total - p * PART_BYTES)) throw partError('bad-part', '조각의 길이가 맞지 않아요.')
  return { count, total, data }
}

/**
 * 교재 받기 한 벌을 만든다 (시험은 모든 것을 바꿔 끼운다).
 * @param {{ fetch?: typeof fetch, caches?: CacheStorage | null, origin?: string, now?: () => number, sleep?: (ms: number) => Promise<void>,
 *   random?: () => number, partTimeoutMs?: number, cacheName?: string, keepCount?: number, type?: string }} [deps] partTimeoutMs: 조각 요청 하나를 기다리는 시간 (처음 값 45초).
 *   cacheName·keepCount·type: 기기 보관함의 이름, 남길 개수, 파일 형식 (처음 값은 교재. 판에 넣은 그림은 따로 둔다, 25장)
 * @returns {{ fetchBook: (ref: string, bytes?: number, options?: { onProgress?: (fraction: number) => void, signal?: AbortSignal, stagger?: boolean }) => Promise<Blob>,
 *   warmBook: (ref: string, bytes: number) => Promise<boolean>,
 *   hasBook: (ref: string) => Promise<boolean>, putBook: (ref: string, blob: Blob) => Promise<void>, dropBook: (ref: string) => Promise<void> }}
 */
export function createBookFiles(deps = {}) {
  const fetchFn = deps.fetch ?? ((...args) => globalThis.fetch(...args))
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const random = deps.random ?? Math.random
  const partTimeoutMs = deps.partTimeoutMs ?? PART_TIMEOUT_MS
  const { cacheName = CACHE_NAME, keepCount = KEEP_COUNT, type = 'application/pdf' } = deps
  const origin = () => deps.origin ?? globalThis.location?.origin ?? ''
  const storage = () => ('caches' in deps ? deps.caches : globalThis.caches)
  const keyOf = (f) => `${origin()}/__book/${f}`
  const inflight = new Map() // 파일 번호 → { promise, listeners }
  const memory = new Map() // 파일 번호 → Blob: 기기 보관함에 넣지 못한 것 (이 화면에서만 다시 받지 않게)
  const warmed = new Map() // 파일 번호 → Promise<boolean>: 데우기 (성공한 것만 남는다)
  const waitBefore = (attempt) => sleep(WAITS[attempt - 1] * (0.8 + 0.4 * random()))

  // ── 기기 보관함: 실패는 모두 삼킨다 (보관하지 못해도 교재는 쓴다) ──
  async function openStore() {
    try {
      return (await storage()?.open(cacheName)) ?? null
    } catch {
      return null
    }
  }
  async function readStored(f, bytes) {
    const kept = memory.get(f)
    if (kept && (!isCount(bytes) || kept.size === bytes)) return kept
    try {
      const cache = await openStore()
      const res = await cache?.match(keyOf(f))
      if (!res) return null
      const blob = await res.blob()
      if (isCount(bytes) && blob.size !== bytes) return null // 다른 파일이 남아 있다
      return blob.type === type ? blob : new Blob([blob], { type })
    } catch {
      return null
    }
  }
  async function trim(cache) {
    const keys = (await cache.keys()).filter((req) => req.url.includes('/__book/'))
    const items = await Promise.all(keys.map(async (req) => ({ req, at: Number((await cache.match(req))?.headers.get('x-at')) || 0 })))
    items.sort((a, b) => b.at - a.at)
    const oldest = now() - KEEP_DAYS * 86400000
    await Promise.all(items.filter((item, index) => index >= keepCount || item.at < oldest).map((item) => cache.delete(item.req)))
  }
  /** 보관함에 넣고 다시 읽은 것(디스크에 있는 것)을 돌려준다. 넣지 못하면 메모리에 두고 null */
  async function store(f, blob) {
    memory.delete(f)
    try {
      const cache = await openStore()
      if (cache) {
        await cache.put(keyOf(f), new Response(blob, { headers: { 'content-type': type, 'x-at': String(now()) } }))
        await trim(cache)
        const back = await readStored(f, blob.size)
        if (back) return back
      }
    } catch {
      // 저장 공간이 모자라거나 사생활 보호 모드: 아래에서 메모리에 둔다
    }
    memory.set(f, blob)
    return null
  }

  // 요청 하나 + 글자 읽기를 시간 안에 (멈춘 연결이 받기 전체를 붙잡지 않게). 시간이 지나면 던진다 → 다시 묻는다
  async function fetchText(url, init = {}) {
    const timer = new AbortController()
    const clock = setTimeout(() => timer.abort(), partTimeoutMs)
    try {
      const res = await fetchFn(url, { ...init, signal: timer.signal })
      return { status: res.status, text: await res.text() }
    } finally {
      clearTimeout(clock)
    }
  }

  // ── 조각 하나 묻기 ──
  // 돌려주는 것: { part } 성공 | { retry: true } 다시 묻기 | { direct: true } 함수가 없다(스크립트로) | 던짐: notfound
  async function askEdge(s, f, p, bytes) {
    let res
    try {
      res = await fetchText(`${origin()}/api/file?s=${s}&f=${f}&p=${p}`)
    } catch {
      return { retry: true } // 끊김·시간 초과: 우리 쪽 주소이니 다시 묻는다
    }
    if (res.status === 200 && res.text.startsWith('ok ')) return { part: decodePart(res.text, { p, bytes }) }
    if (res.status === 502 && res.text.startsWith('!')) {
      if (res.text.startsWith('!notfound')) throw partError('notfound', res.text)
      return { retry: true } // 함수는 있는데 스크립트가 실패했다: 스크립트에 바로 묻지 않는다(붐빌 때 두 배가 된다)
    }
    return { direct: true }
  }
  async function askScript(s, f, p, bytes) {
    let text
    try {
      text = (await fetchText(`${scriptUrlOf(s)}?f=${f}&p=${p}`, { redirect: 'follow' })).text
    } catch {
      return { retry: true } // 끊김·시간 초과이거나 읽을 수 없는 답(구글의 오류 화면은 CORS 머리글이 없다)
    }
    if (text.startsWith('!notfound')) throw partError('notfound', text)
    if (text.startsWith('ok ')) return { part: decodePart(text, { p, bytes }) }
    return { retry: true } // 붐빔 화면, !error …
  }

  /** 파일 하나를 조각으로 받아 Blob으로. route.direct는 이 받기 동안 함께 쓴다 */
  async function download({ s, f }, bytes, report) {
    const route = { direct: false }
    const getPart = async (p, known) => {
      let lastError = null
      for (let attempt = 0; attempt < TRIES; attempt++) {
        if (attempt > 0) await waitBefore(attempt)
        let answer
        try {
          answer = route.direct ? await askScript(s, f, p, known) : await askEdge(s, f, p, known)
          if (answer.direct) {
            route.direct = true
            answer = await askScript(s, f, p, known)
          }
        } catch (error) {
          if (error.code === 'notfound') throw failure('notfound', error)
          lastError = error // 길이·모양이 틀린 조각: 다시 받는다
          continue
        }
        if (answer.part) return answer.part
      }
      throw failure('network', lastError)
    }

    let total = isCount(bytes) ? bytes : 0
    let count = partCountOf(total)
    // 조각을 다 모았다가 한꺼번에 복사하지 않는다: 차례대로 Blob 뒤에 붙이고 배열은 놓아준다. 먼저 온 뒷 조각만 잠깐 기다린다
    let blob = new Blob([], { type })
    let appended = 0
    const early = new Map()
    let received = 0
    const got = (p, part) => {
      received += part.data.length
      early.set(p, part.data)
      while (early.has(appended)) {
        blob = new Blob([blob, early.get(appended)], { type })
        early.delete(appended)
        appended += 1
      }
      report(received / total)
    }
    let next = 0
    if (!count) {
      const first = await getPart(0, undefined) // 바이트 수를 모르면 0번 조각의 첫 줄에서 읽는다
      total = first.total
      count = first.count
      got(0, first)
      next = 1
    }
    let failed = false // 한 조각이 끝내 실패하면 나머지는 더 묻지 않는다
    const worker = async () => {
      while (next < count && !failed) {
        const p = next++
        try {
          got(p, await getPart(p, total))
        } catch (error) {
          failed = true
          throw error
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, count) }, worker))
    if (appended !== count || blob.size !== total) throw failure('network')
    return blob
  }

  /**
   * 교재 PDF를 받는다: 기기 보관함(또는 이 화면의 메모리) → 받는 중인 것에 얹기 → 조각으로 받기.
   * @param {string} ref 교재 자료 줄의 f
   * @param {number} [bytes] 파일 바이트 수(자료 줄의 b). 모르면 0번 조각에서 읽는다
   * @param {{ onProgress?: (fraction: number) => void, signal?: AbortSignal, stagger?: boolean }} [options]
   *   onProgress: 0…1. stagger: 보관함에 없을 때 첫 조각을 묻기 전에 0~2초 쉰다(대기 화면의 학생들이 한꺼번에 묻지 않게)
   * @returns {Promise<Blob>} application/pdf (보관함에 넣었으면 보관함에서 다시 읽은 것). 실패하면 우리말 message와 code('bad-ref' | 'notfound' | 'network'), 그만두면 AbortError
   */
  async function fetchBook(ref, bytes, { onProgress, signal, stagger = false } = {}) {
    const parsed = parseFileRef(ref)
    if (!parsed) throw failure('bad-ref')
    if (signal?.aborted) throw abortError()
    let job = inflight.get(parsed.f)
    if (!job) {
      const listeners = new Set()
      const report = (fraction) => listeners.forEach((fn) => fn(Math.max(0, Math.min(1, fraction))))
      job = { listeners }
      job.promise = (async () => {
        const stored = await readStored(parsed.f, bytes)
        if (stored) return stored
        if (stagger) await sleep(random() * STAGGER_MS)
        const blob = await download(parsed, bytes, report)
        return (await store(parsed.f, blob)) ?? blob
      })().finally(() => inflight.delete(parsed.f))
      inflight.set(parsed.f, job)
    }
    const listener = (fraction) => {
      try {
        onProgress?.(fraction)
      } catch {
        // 화면 쪽 실수가 받기를 멈추지 않게
      }
    }
    job.listeners.add(listener)
    // 그만둔 사람은 기다리기만 그만둔다. 함께 받는 다른 사람의 받기는 계속된다
    let unhook = () => {}
    const aborted = new Promise((_, reject) => {
      if (!signal) return
      const onAbort = () => reject(abortError())
      signal.addEventListener('abort', onAbort, { once: true })
      unhook = () => signal.removeEventListener('abort', onAbort)
    })
    try {
      return await Promise.race([job.promise, aborted])
    } finally {
      unhook()
      job.listeners.delete(listener)
    }
  }

  /**
   * 교재를 Cloudflare에 미리 데워 둔다: 조각마다 /api/file?…&w=1을 하나씩 차례로 묻는다.
   * 선생님 기기는 자기가 올린 PDF를 함수에 묻지 않으므로, 올린 뒤 이것을 불러야 학생들이 한꺼번에 와도 스크립트에 몰리지 않는다.
   * @param {string} ref
   * @param {number} bytes 파일 바이트 수 (모르면 데우지 않는다)
   * @returns {Promise<boolean>} 모든 조각이 204로 답했으면 true. 던지지 않는다. 이 화면에서 한 번 데운 파일은 다시 묻지 않는다
   */
  function warmBook(ref, bytes) {
    const parsed = parseFileRef(ref)
    if (!parsed || !isCount(bytes)) return Promise.resolve(false)
    const known = warmed.get(parsed.f)
    if (known) return known
    const { s, f } = parsed
    const job = (async () => {
      for (let p = 0; p < partCountOf(bytes); p++) {
        let done = false
        for (let attempt = 0; attempt < TRIES && !done; attempt++) {
          if (attempt > 0) await waitBefore(attempt)
          let res
          try {
            res = await fetchText(`${origin()}/api/file?s=${s}&f=${f}&p=${p}&w=1`)
          } catch {
            continue // 끊김·시간 초과: 다시
          }
          if (res.status === 204) done = true
          else if (res.status !== 502 || !res.text.startsWith('!')) return false // 함수가 없다(개발 서버 등): 조용히 그만
          else if (res.text.startsWith('!notfound')) return false
        }
        if (!done) return false
      }
      return true
    })().catch(() => false)
    warmed.set(f, job)
    job.then((ok) => {
      if (!ok) warmed.delete(f) // 실패한 것은 다음에 다시 데울 수 있게
    })
    return job
  }

  return {
    fetchBook,
    warmBook,
    /**
     * 기기 보관함(또는 이 화면의 메모리)에 그 교재가 있는가.
     * @param {string} ref
     * @returns {Promise<boolean>}
     */
    async hasBook(ref) {
      const parsed = parseFileRef(ref)
      return parsed ? (await readStored(parsed.f)) !== null : false
    },
    /**
     * 교재 파일을 기기 보관함에 넣는다 (선생님이 올린 PDF를 다시 받지 않게). 넣지 못하면 이 화면의 메모리에 둔다. 던지지 않는다.
     * @param {string} ref
     * @param {Blob} blob
     * @returns {Promise<void>}
     */
    async putBook(ref, blob) {
      const parsed = parseFileRef(ref)
      if (parsed && blob) await store(parsed.f, blob)
    },
    /**
     * 기기 보관함과 메모리에서 교재를 뺀다. 던지지 않는다.
     * @param {string} ref
     * @returns {Promise<void>}
     */
    async dropBook(ref) {
      const parsed = parseFileRef(ref)
      if (!parsed) return
      memory.delete(parsed.f)
      try {
        await (await openStore())?.delete(keyOf(parsed.f))
      } catch {
        // 넘어간다
      }
    },
  }
}

let instance = null
const shared = () => (instance ??= createBookFiles())

/** 앱이 쓰는 교재 받기 (브라우저의 fetch·caches). 처음 쓸 때 만든다: Node에서 불러와도 아무 일도 하지 않는다 */
export const bookFiles = {
  fetchBook: (...args) => shared().fetchBook(...args),
  warmBook: (...args) => shared().warmBook(...args),
  hasBook: (...args) => shared().hasBook(...args),
  putBook: (...args) => shared().putBook(...args),
  dropBook: (...args) => shared().dropBook(...args),
}

let images = null
/** 판에 넣은 그림 받기 (25장): 교재와 같은 길이지만 기기 보관함이 따로다. 처음 부를 때 만든다 */
export const imageFiles = () => (images ??= createBookFiles({ cacheName: 'rl-images-v1', keepCount: 300, type: 'image/jpeg' }))
