// 교재 저장소와 교재 목록 (docs/board-design.md 19.5, 19.6, 19.8 [점검]).
// - 저장소 설정 mine/{uid}/store { key, url? }: 열쇠는 먼저 만들어 둔다(복사한 스크립트와 나중의 연결이 같은 열쇠를 쓰게)
// - 선생님 구글 계정의 교재 저장소 스크립트 부르기: ping · 조각으로 올리기 · 지우기
// - 내 교재 목록 mine/{uid}/books, 파일 하나를 올려 목록에 넣기까지 한 벌, 설정 화면의 [점검]
// 스크립트에는 브라우저가 미리 묻지 않는 "단순 요청"만 보낸다(text/plain, 다른 머리글 없음): 스크립트는 미리 묻는 요청에 답하지 않는다.
// 화면에 보이는 오류는 모두 우리말 message. 스크립트의 원래 오류 글자는 .detail에(화면의 "자세히").
import { get, ref, runTransaction, serverTimestamp } from 'firebase/database'
import { CODE_CHARS, newCode } from './codes.js'
import { PART_BYTES, bookFiles as sharedBookFiles, decodePart, deployIdOf, makeFileRef, scriptUrlOf } from './bookFiles.js'
import { pdfThumb, pdfTitle, readPdfInfo } from './pdfInfo.js'
import { friendly, mustBeOnline, problem, send, watchValue } from './rooms.js'

/** 이 앱이 바라는 스크립트 버전 (Code.gs의 VERSION) */
export const STORE_VERSION = 1
/** 한 번에 올리는 크기 (256KiB의 배수. 스크립트의 CHUNK_MAX 이하) */
export const CHUNK_BYTES = 4 * 1024 * 1024
/** 올릴 수 있는 가장 큰 파일 (구글이 바꿔 주는 발표 자료의 한도) */
export const MAX_BOOK_BYTES = 100 * 1024 * 1024

const KEY_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const KEY_SHAPE = /^[A-Za-z0-9]{32}$/
const BOOK_SHAPE = new RegExp(`^b[${CODE_CHARS}]{7}$`)
const MAX_ENTRY = 2000
const MAX_NAME = 200
const MAX_THUMB = 12000
const RETRIES = 3 // 요청 하나가 실패하면 그 요청만 이만큼 다시 한다
const FINISH_MS = 5.5 * 60 * 1000 // PPT 바꾸기는 몇 분 걸릴 수 있다 (스크립트는 270초쯤에 스스로 그만둔다)
const CHUNK_MS = 180 * 1000 // 조각 하나(4MiB)를 보내는 시간: 학교의 느린 올리기 회선
const LONGEST_ORDER = 999 // 자료 줄 길이는 순서 o가 가장 길 때로 잰다 (설계 화면이 번호를 다시 매겨도 2000자 안에 들게)
const NOT_TEACHER = '이 계정은 아직 선생님으로 등록되지 않았어요.'

const MESSAGES = {
  network: '교재 저장소에 연결하지 못했어요. 주소를 확인해 주세요.',
  key: '교재 저장소의 열쇠가 맞지 않아요. 설정에서 스크립트를 새로 복사해 붙여 넣어 주세요.',
  old: '교재 저장소의 스크립트가 옛것이에요. 설정에서 스크립트를 새로 붙여 넣어 주세요.',
  failed: '교재 저장소에서 일을 마치지 못했어요. "자세히"를 눌러 까닭을 볼 수 있어요.',
  kind: 'PDF·PPT 파일만 올릴 수 있어요.',
  big: '100MB까지 올릴 수 있어요.',
  empty: '빈 파일이에요.',
  url: '교재 저장소 주소가 올바르지 않아요. https://script.google.com/…/exec 모양의 주소를 붙여 넣어 주세요.',
  noKey: '교재 저장소 열쇠가 없어요. 설정 화면을 새로고침해 주세요.',
  access: '교재 저장소에 연결하지 못했어요. 주소를 확인해 주세요. 배포할 때 액세스 권한을 ‘모든 사용자’로 했는지도 확인해 주세요.',
  slow: 'PDF로 바꾸는 데 너무 오래 걸렸어요. 파워포인트에서 PDF로 저장한 파일을 올려 보세요.',
}

// 저장소 오류: message(우리말) + where(어디서) + detail(원래 글자) + code
const storeError = (code, message, where, detail = '') => Object.assign(new Error(message), { code, where, detail: String(detail).slice(0, 300) })
const abortError = () => new DOMException('그만두었어요.', 'AbortError')

/**
 * 교재 저장소 스크립트의 열쇠를 새로 만든다.
 * @returns {string} 영숫자 32자
 */
export function newStoreKey() {
  let out = ''
  const bytes = new Uint8Array(48)
  while (out.length < 32) {
    globalThis.crypto.getRandomValues(bytes)
    // 248 이상은 버린다 (62글자가 고르게 나오게)
    for (const byte of bytes) if (byte < 248 && out.length < 32) out += KEY_CHARS[byte % KEY_CHARS.length]
  }
  return out
}

/**
 * 붙여 넣은 웹 앱 주소를 검사한다.
 * @param {unknown} text
 * @returns {{ url: string, s: string } | null} url: 앞뒤 빈칸을 뗀 주소, s: 배포 번호
 */
export function checkStoreUrl(text) {
  const url = String(text ?? '').trim()
  const s = url.length <= 300 ? deployIdOf(url) : null
  return s ? { url, s } : null
}

/**
 * 올릴 수 있는 파일인가 (이름, 없으면 형식으로).
 * @param {{ name?: string, type?: string } | null} file
 * @returns {'pdf' | 'ppt' | null}
 */
export function kindOfFile(file) {
  const name = String(file?.name ?? '').toLowerCase()
  if (/\.pdf$/.test(name)) return 'pdf'
  if (/\.pptx?$/.test(name)) return 'ppt'
  if (name.includes('.')) return null
  const type = String(file?.type ?? '')
  if (type === 'application/pdf') return 'pdf'
  if (type === 'application/vnd.ms-powerpoint' || type === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') return 'ppt'
  return null
}

/**
 * 교재 키 모양인가 ('b' + 7글자).
 * @param {unknown} text
 * @returns {boolean}
 */
export function isBookId(text) {
  return typeof text === 'string' && BOOK_SHAPE.test(text)
}

// ── 저장소 설정 mine/{uid}/store ─────────────────────────────

/**
 * 내 교재 저장소 설정을 계속 듣는다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {(store: { key: string, url: string | null } | null) => void} fn 열쇠가 없으면 null. url이 있으면 연결된 것
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchStore(db, uid, fn, onError) {
  return watchValue(
    db,
    `mine/${uid}/store`,
    (value) => (typeof value?.key === 'string' && KEY_SHAPE.test(value.key) ? { key: value.key, url: checkStoreUrl(value.url) ? value.url : null } : null),
    fn,
    onError,
  )
}

/**
 * 열쇠가 있으면 그것을, 없으면 새로 만들어 저장하고 돌려준다. 두 기기가 동시에 해도 열쇠는 하나로 끝난다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @returns {Promise<string>} 열쇠 (영숫자 32자)
 */
export async function ensureStoreKey(db, uid) {
  await mustBeOnline(db)
  try {
    const result = await runTransaction(ref(db, `mine/${uid}/store/key`), (current) => (typeof current === 'string' && KEY_SHAPE.test(current) ? undefined : newStoreKey()))
    const key = result.snapshot.val()
    if (typeof key !== 'string' || !KEY_SHAPE.test(key)) throw new Error('no key')
    return key
  } catch (error) {
    throw friendly(error, '교재 저장소 열쇠를 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.', NOT_TEACHER)
  }
}

/**
 * 웹 앱 주소를 저장한다(연결). 열쇠는 ensureStoreKey로 먼저 있어야 한다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {{ url: string }} store
 * @returns {Promise<void>} 주소가 틀리거나 열쇠가 없으면 code 'bad-input'
 */
export async function saveStore(db, uid, { url } = {}) {
  const checked = checkStoreUrl(url)
  if (!checked) throw problem('bad-input', MESSAGES.url)
  await mustBeOnline(db)
  const key = await get(ref(db, `mine/${uid}/store/key`)).then(
    (snapshot) => snapshot.val(),
    (error) => {
      throw friendly(error, '교재 저장소를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.', NOT_TEACHER)
    },
  )
  if (typeof key !== 'string' || !KEY_SHAPE.test(key)) throw problem('bad-input', MESSAGES.noKey)
  await write(db, { [`mine/${uid}/store/url`]: checked.url }, '교재 저장소를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 연결을 끊는다: 주소만 지우고 열쇠는 남긴다(스크립트를 다시 붙여 넣지 않아도 다시 연결할 수 있게).
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @returns {Promise<void>}
 */
export async function clearStore(db, uid) {
  await write(db, { [`mine/${uid}/store/url`]: null }, '연결을 끊지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

async function write(db, updates, fallback) {
  await mustBeOnline(db)
  try {
    await send(db, updates)
  } catch (error) {
    throw friendly(error, fallback, NOT_TEACHER)
  }
}

// ── 스크립트 부르기 ──────────────────────────────────────────

// 요청 한 번. 실패의 종류: 'busy'(답은 왔는데 스크립트가 돌지 않았다: 다시 해도 된다) | 'lost'(끊김·시간 초과: 스크립트가 했는지 모른다)
async function postOnce(url, payload, { signal, timeoutMs, fetchFn }) {
  const timer = new AbortController()
  const stop = () => timer.abort()
  const clock = setTimeout(stop, timeoutMs)
  signal?.addEventListener('abort', stop, { once: true })
  try {
    let res
    let text
    try {
      res = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: payload, redirect: 'follow', signal: timer.signal })
      text = await res.text()
    } catch (error) {
      if (signal?.aborted) throw abortError()
      throw Object.assign(storeError('network', MESSAGES.network, 'network', timer.signal.aborted ? '시간 초과' : error?.message), { kind: 'lost' })
    }
    let answer = null
    try {
      answer = JSON.parse(text)
    } catch {
      // 구글의 오류 화면(HTML): 스크립트가 붐비거나 돌다 멈췄다
    }
    if (!answer || typeof answer !== 'object') {
      const detail = res.ok ? `알 수 없는 답: ${text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)}` : `HTTP ${res.status}`
      throw Object.assign(storeError('network', MESSAGES.network, 'network', detail), { kind: 'busy' })
    }
    return answer
  } finally {
    clearTimeout(clock)
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * 교재 저장소 스크립트를 부른다 (POST, 몸통 = 열쇠를 넣은 JSON 글자).
 * @param {{ url: string, key: string }} store
 * @param {object} body { op, … }
 * @param {{ signal?: AbortSignal, timeoutMs?: number, fetch?: typeof fetch, retries?: number, retryLost?: boolean }} [options]
 *   retries: 실패하면 다시 하는 횟수(처음 값 0), retryLost: 끊김·시간 초과도 다시 하는가(처음 값 참)
 * @returns {Promise<object>} ok:true인 답
 *   실패: 우리말 message, where('key' · 'network' · 스크립트가 알려 준 곳), detail(원래 오류 글자), code('network' | 'store'). 그만두면 AbortError
 */
export async function callStore(store, body, { signal, timeoutMs = 60000, fetch: fetchFn, retries = 0, retryLost = true } = {}) {
  const s = deployIdOf(store?.url)
  if (!s) throw storeError('store', MESSAGES.url, 'url')
  const url = scriptUrlOf(s)
  const payload = JSON.stringify({ ...body, key: store.key })
  const doFetch = fetchFn ?? ((...args) => globalThis.fetch(...args))
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortError()
    let answer
    try {
      answer = await postOnce(url, payload, { signal, timeoutMs, fetchFn: doFetch })
    } catch (error) {
      const again = error.kind === 'busy' || (error.kind === 'lost' && retryLost)
      if (error.name === 'AbortError' || !again || attempt >= retries) throw error
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt))
      continue
    }
    if (answer.ok === true) return answer
    const where = String(answer.where ?? 'unknown')
    throw storeError('store', where === 'key' ? MESSAGES.key : MESSAGES.failed, where, answer.error ?? '')
  }
}

/**
 * 연결 확인: 스크립트가 답하는지, 버전이 맞는지 본다. 폴더가 없으면 스크립트가 만든다.
 * @param {{ url: string, key: string }} store
 * @param {object} [options] callStore와 같다
 * @returns {Promise<{ v: number, folder: string }>} 스크립트가 옛것이면 code 'old-script'
 */
export async function pingStore(store, options = {}) {
  let answer
  try {
    answer = await callStore(store, { op: 'ping' }, options)
  } catch (error) {
    // 읽을 수 없는 답·HTML 화면: 액세스 권한이 "모든 사용자"가 아니면 구글 로그인 화면이 온다
    if (error.kind === 'busy' || error.kind === 'lost') throw Object.assign(error, { message: MESSAGES.access })
    throw error
  }
  if (!(Number(answer.v) >= STORE_VERSION)) throw storeError('old-script', MESSAGES.old, 'version', `스크립트 버전 ${answer.v}, 필요한 버전 ${STORE_VERSION}`)
  return { v: Number(answer.v), folder: String(answer.folder ?? '') }
}

// 4MiB를 한 번에 String.fromCharCode에 넘기면 스택이 넘친다: 32KiB씩
function toBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64()
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/**
 * 파일 하나를 저장소에 올린다: begin → 4MiB씩 chunk → finish. 요청 하나가 실패하면 그 요청만 3번까지 다시 한다(조각은 그대로 다시 보내지 않고 status로 드라이브가 받은 곳을 물어 이어 간다).
 * @param {{ url: string, key: string }} store
 * @param {Blob & { name?: string }} file
 * @param {{ kind?: 'pdf' | 'ppt', onProgress?: (fraction: number) => void, signal?: AbortSignal, fetch?: typeof fetch }} [options]
 *   onProgress: 보낸 바이트의 비율. PPT는 오래 걸리는 finish(변환) 전에 1을 알린다.
 *   onChunk({ up, from, answer }): 조각 하나가 끝날 때마다 기다려 부른다 ([점검]이 status를 재 본다)
 * @returns {Promise<{ f: string, b: number }>} f: 저장소의 PDF 파일 번호, b: 그 바이트 수
 */
export async function uploadFile(store, file, { kind = kindOfFile(file), onProgress, signal, fetch, onChunk } = {}) {
  if (kind !== 'pdf' && kind !== 'ppt') throw storeError('bad-input', MESSAGES.kind, 'file')
  const size = Number(file?.size)
  if (!(size > 0)) throw storeError('bad-input', MESSAGES.empty, 'file')
  if (size > MAX_BOOK_BYTES) throw storeError('bad-input', MESSAGES.big, 'file')
  const name = String(file.name || (kind === 'pdf' ? '교재.pdf' : '교재.pptx'))
  const call = (body, extra = {}) => callStore(store, body, { signal, fetch, retries: RETRIES, ...extra })

  const { up } = await call({ op: 'begin', name, size, kind })
  onProgress?.(0)
  let from = 0
  let id = null
  let stalls = 0
  let failures = 0 // 이어서 실패한 조각 요청 수
  while (!id) {
    const bytes = new Uint8Array(await file.slice(from, from + CHUNK_BYTES).arrayBuffer())
    let answer
    let lost = false
    try {
      // 조각은 그대로 다시 보내지 않는다: 드라이브가 이미 받았는데 답만 잃었을 수 있다
      answer = await call({ op: 'chunk', up, from, total: size, data: toBase64(bytes) }, { retries: 0, timeoutMs: CHUNK_MS })
      failures = 0
    } catch (error) {
      const maybeStored = error.kind === 'lost' || error.kind === 'busy' || error.where === 'chunk'
      if (error.name === 'AbortError' || !maybeStored || failures >= RETRIES) throw error
      failures += 1
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (failures - 1)))
      // 드라이브에 어디까지 받았는지 물어 그곳부터 이어 간다 (다 받았으면 파일 번호가 온다)
      answer = await call({ op: 'status', up, total: size })
      lost = true
    }
    if (!lost) await onChunk?.({ up, from, answer })
    if (answer.id) {
      id = String(answer.id)
      break
    }
    const next = Number(answer.next)
    if (!Number.isInteger(next) || next < 0 || next >= size) throw storeError('store', MESSAGES.failed, 'chunk', `다음 위치가 이상해요: ${answer.next}`)
    // 드라이브가 보낸 것보다 덜 받았을 수 있다: 드라이브가 알려 준 곳부터 다시 보낸다
    stalls = next > from ? 0 : stalls + 1
    if (stalls > RETRIES) throw storeError('store', MESSAGES.failed, 'chunk', '드라이브가 조각을 받지 않아요')
    from = next
    onProgress?.(from / size)
  }
  onProgress?.(1)
  // PPT 변환은 끊겨서 답을 못 받았으면 다시 하지 않는다(이미 바꿨을 수 있다). 붐빔 화면(스크립트가 돌지 않음)은 다시 한다
  let done
  try {
    done = await call({ op: 'finish', id, kind, name }, { timeoutMs: FINISH_MS, retryLost: kind === 'pdf' })
  } catch (error) {
    // PPT 바꾸기가 시간 안에 끝나지 않았다 (답이 끊김·시간 초과, 또는 스크립트가 스스로 그만둠)
    const slow = kind === 'ppt' && (error.kind === 'lost' || /시간이 너무/.test(error.detail ?? ''))
    if (slow) throw Object.assign(error, { message: MESSAGES.slow })
    throw error
  }
  const b = Number(done.b)
  if (typeof done.f !== 'string' || !Number.isInteger(b) || b < 1) throw storeError('store', MESSAGES.failed, 'finish', JSON.stringify(done).slice(0, 200))
  return { f: done.f, b }
}

/**
 * 저장소의 파일을 휴지통으로 보낸다 (없어도 ok).
 * @param {{ url: string, key: string }} store
 * @param {string} fileId
 * @param {object} [options] callStore와 같다
 * @returns {Promise<void>}
 */
export async function deleteStoreFile(store, fileId, options = {}) {
  await callStore(store, { op: 'delete', f: String(fileId) }, { retries: RETRIES, ...options })
}

// ── 교재 목록 mine/{uid}/books ─────────────────────────────────

const isSize = (z) => Array.isArray(z) && z.length === 2 && z.every((v) => typeof v === 'number' && v > 0)

// 자료 줄 JSON → 교재 자료 정보. 읽을 수 없으면 null
function readEntry(e) {
  let v
  try {
    v = JSON.parse(e)
  } catch {
    return null
  }
  if (v?.k !== 'p' || typeof v.t !== 'string' || !Number.isInteger(v.n) || v.n < 1 || !isSize(v.z) || typeof v.f !== 'string' || !makeFileRef(...v.f.split('/'))) return null
  const entry = { k: 'p', t: v.t, n: v.n, z: v.z }
  if (v.zs && typeof v.zs === 'object') entry.zs = v.zs
  if (Number.isInteger(v.b) && v.b > 0) entry.b = v.b
  entry.f = v.f
  return entry
}

function shapeBook(id, value) {
  if (!isBookId(id) || typeof value?.e !== 'string' || typeof value.name !== 'string' || typeof value.at !== 'number') return null
  const entry = readEntry(value.e)
  if (!entry) return null
  const th = typeof value.th === 'string' && value.th.startsWith('data:image/') ? value.th : null
  return { id, name: value.name, at: value.at, th, e: value.e, entry }
}

/**
 * 내 교재 목록을 계속 듣는다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {(books: Array<{ id: string, name: string, at: number, th: string | null, e: string, entry: { k: 'p', t: string, n: number, z: [number, number], zs?: object, b?: number, f: string } }>) => void} fn
 *   새것부터. 읽을 수 없는 줄은 뺀다
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchBooks(db, uid, fn, onError) {
  return watchValue(
    db,
    `mine/${uid}/books`,
    (value) =>
      Object.entries(value ?? {})
        .map(([id, item]) => shapeBook(id, item))
        .filter(Boolean)
        .sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)),
    fn,
    onError,
  )
}

// 교재 자료 줄(순서 o 없음). 2000자를 넘으면 쪽별 크기(zs)를 뺀다
function entryText({ title, n, z, zs, b }, f) {
  const entry = { k: 'p', t: String(title ?? '').slice(0, 120), n, z }
  if (zs) entry.zs = zs
  entry.b = b
  entry.f = f
  if (entry.zs && lineLength(entry) > MAX_ENTRY) delete entry.zs
  return JSON.stringify(entry)
}

// 수업·차시의 자료 줄이 되었을 때의 길이 (순서 o가 가장 길 때)
const lineLength = (entry) => JSON.stringify({ ...entry, o: Math.max(LONGEST_ORDER, Number(entry.o) || 0) }).length

/**
 * 교재 하나를 목록에 쓴다 (새로 또는 고치기. 고칠 때 올린 시각은 그대로).
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {{ id?: string, name: string, info: { title: string, n: number, z: [number, number], zs?: object, b: number }, f: string, th?: string | null }} book
 *   info: readPdfInfo의 결과, f: makeFileRef의 결과, th: 1쪽 작은 그림(data:image/jpeg… 12000자 이하. 넘으면 뺀다)
 * @returns {Promise<string>} 교재 키
 */
export async function saveBook(db, uid, { id, name, info, f, th } = {}) {
  if (id !== undefined && id !== null && !isBookId(id)) throw problem('bad-code', '교재를 찾을 수 없어요.')
  if (!makeFileRef(...String(f ?? '').split('/')) || !info || !Number.isInteger(info.n) || !isSize(info.z) || !Number.isInteger(info.b)) throw problem('bad-input', '교재 정보가 올바르지 않아요.')
  const cleanName = String(name ?? '').trim().slice(0, MAX_NAME) || `${info.title || '교재'}.pdf`
  const e = entryText(info, f)
  if (lineLength(JSON.parse(e)) > MAX_ENTRY) throw problem('bad-input', '교재 제목이 너무 길어요.')
  const thumb = typeof th === 'string' && th.startsWith('data:image/') && th.length <= MAX_THUMB ? th : null
  const key = id ?? newCode('b')
  await mustBeOnline(db)
  const exists = id ? await get(ref(db, `mine/${uid}/books/${key}/at`)).then((snapshot) => snapshot.exists(), () => false) : false
  const at = (field) => `mine/${uid}/books/${key}/${field}`
  const updates = exists
    ? { [at('e')]: e, [at('name')]: cleanName, [at('th')]: thumb }
    : { [`mine/${uid}/books/${key}`]: { e, name: cleanName, at: serverTimestamp(), ...(thumb ? { th: thumb } : {}) } }
  await write(db, updates, '교재를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.')
  return key
}

/**
 * 교재를 목록에서 뺀다 (저장소의 파일은 deleteStoreFile로 따로 지운다).
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {string} id 교재 키
 * @returns {Promise<void>}
 */
export async function removeBook(db, uid, id) {
  if (!isBookId(id)) throw problem('bad-code', '교재를 찾을 수 없어요.')
  await write(db, { [`mine/${uid}/books/${id}`]: null }, '교재를 지우지 못했어요. 잠시 뒤 다시 시도해 주세요.')
}

/**
 * 교재를 수업·차시의 자료 줄로 만든다: 교재의 자료 정보 + 순서 o.
 * @param {{ entry: { t: string, n: number, z: [number, number], zs?: object, b?: number, f: string } }} book watchBooks의 한 줄
 * @param {number} order 자료 순서
 * @returns {string} JSON 글자열 (2000자를 넘으면 zs를 뺀다)
 */
export function bookMatEntry(book, order) {
  const { t, n, z, zs, b, f } = book.entry
  const out = { k: 'p', t, n, o: order, z }
  if (zs) out.zs = zs
  if (Number.isFinite(b)) out.b = b
  out.f = f
  if (out.zs && lineLength(out) > MAX_ENTRY) delete out.zs
  return JSON.stringify(out)
}

// ── 올리기 한 벌 (19.6의 1~4) ─────────────────────────────────

/** 파일 이름 → 자료 제목: 확장자(.pdf .pptx .ppt)를 뗀다 */
const titleOf = (name) => pdfTitle(String(name ?? '').replace(/\.pptx?$/i, ''))

// pdf.js는 readPdfInfo·pdfThumb가 부를 때에야 불러온다 (Node에서 이 파일을 불러와도 괜찮다)
function resolveDeps(deps = {}) {
  return {
    fetch: deps.fetch,
    readPdfInfo: deps.readPdfInfo ?? readPdfInfo,
    pdfThumb: deps.pdfThumb ?? pdfThumb,
    bookFiles: deps.bookFiles ?? sharedBookFiles,
    now: deps.now ?? Date.now,
  }
}
const thumbOf = (pdfThumb, blob) => Promise.resolve().then(() => pdfThumb(blob)).catch(() => null)

/**
 * 파일 하나를 올려 내 교재 목록에 넣는다. PDF: 이 기기에서 먼저 열어 본 뒤 올린다. PPT: 올리고 바꾼 PDF를 받아 읽는다.
 * @param {import('firebase/database').Database} db
 * @param {string} uid 내 번호
 * @param {{ url: string, key: string }} store
 * @param {File} file
 * @param {{ onStage?: (stage: { stage: 'read' | 'upload' | 'convert' | 'fetch' | 'save', fraction?: number }) => void, signal?: AbortSignal,
 *   deps?: { fetch?: typeof fetch, readPdfInfo?: Function, pdfThumb?: Function, bookFiles?: object, now?: () => number } }} [options]
 * @returns {Promise<{ id: string, name: string, at: number, th: string | null, e: string, entry: object }>} watchBooks의 한 줄과 같은 모양
 */
export async function addBookFromFile(db, uid, store, file, { onStage, signal, deps } = {}) {
  const kind = kindOfFile(file)
  if (!kind) throw storeError('bad-input', MESSAGES.kind, 'file')
  if (!(file.size > 0)) throw storeError('bad-input', MESSAGES.empty, 'file')
  if (file.size > MAX_BOOK_BYTES) throw storeError('bad-input', MESSAGES.big, 'file')
  const s = deployIdOf(store?.url)
  if (!s) throw storeError('store', MESSAGES.url, 'url')
  const d = resolveDeps(deps)
  const stage = (name, fraction) => onStage?.(fraction === undefined ? { stage: name } : { stage: name, fraction })
  const title = titleOf(file.name)

  let info = null
  let th = null
  if (kind === 'pdf') {
    stage('read')
    info = await d.readPdfInfo(file, { title }) // 열지 못하면 올리지 않는다
    th = await thumbOf(d.pdfThumb, file)
  }
  const sent = await uploadFile(store, file, {
    kind,
    signal,
    fetch: d.fetch,
    onProgress: (fraction) => (kind === 'ppt' && fraction >= 1 ? stage('convert') : stage('upload', fraction)),
  })
  const f = makeFileRef(s, sent.f)
  try {
    if (kind === 'pdf') await d.bookFiles.putBook(f, file)
    else {
      stage('fetch', 0)
      const blob = await d.bookFiles.fetchBook(f, sent.b, { signal, onProgress: (fraction) => stage('fetch', fraction) })
      info = await d.readPdfInfo(blob, { title })
      th = await thumbOf(d.pdfThumb, blob)
    }
    stage('save')
    const book = { name: String(file.name || `${title}.pdf`).slice(0, MAX_NAME), info: { ...info, title, b: sent.b }, f, th }
    const id = await saveBook(db, uid, book)
    // Cloudflare에 미리 데워 둔다 (선생님 기기는 이 파일을 함수에 묻지 않아서, 학생들이 처음 묻게 된다). 기다리지 않는다
    Promise.resolve()
      .then(() => d.bookFiles.warmBook?.(f, sent.b))
      .catch(() => {})
    const e = entryText(book.info, f)
    return { id, name: book.name, at: d.now(), th: th && th.length <= MAX_THUMB ? th : null, e, entry: readEntry(e) }
  } catch (error) {
    // 목록에 넣지 못한 파일은 저장소에서도 지운다 (실패해도 넘어간다)
    deleteStoreFile(store, sent.f, { fetch: d.fetch, retries: 0 }).catch(() => {})
    throw error
  }
}

// ── 설정의 [점검] (19.8) ─────────────────────────────────────

// 시험 파일: %PDF-로 시작하고 나머지는 압축되지 않는 흩어진 바이트.
// 4MiB 조각 셋(드라이브의 308 답이 실제로 오는지), 3MiB 받기 조각 셋(가장 큰 조각이 실제로 오가는지)이 되게
function checkFile(seed) {
  const bytes = new Uint8Array(2 * CHUNK_BYTES + 1000)
  let x = (seed >>> 0) || 1
  for (let i = 0; i < bytes.length; i++) {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    bytes[i] = x & 255
  }
  bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d]) // %PDF-
  return { bytes, blob: new Blob([bytes], { type: 'application/pdf' }) }
}

const pageText = (text) => text.replace(/<[^>]*>/g, ' ').replace(/s+/g, ' ').trim().slice(0, 120)

// 조각들을 받아 바이트를 비교한다. parts: 받을 조각 번호들
async function readParts(fetchFn, urlOf, bytes, parts) {
  for (const p of parts) {
    const res = await fetchFn(urlOf(p))
    const text = await res.text()
    if (!text.startsWith('ok ')) throw new Error(`${p}번 조각: HTTP ${res.status} ${pageText(text)}`)
    const { data } = decodePart(text, { p, bytes: bytes.length })
    const want = bytes.subarray(p * PART_BYTES, p * PART_BYTES + data.length)
    for (let i = 0; i < data.length; i++) if (data[i] !== want[i]) throw new Error(`${p}번 조각의 ${i}번째 바이트가 달라요`)
  }
  return `${parts.length}조각(${parts.join('·')}번), 바이트 같음`
}

/**
 * 설정의 [점검]: 연결 → 시험 파일 올리기(첫 조각 뒤 status도) → 조각 받기(Cloudflare 경유 / 스크립트 직접) → 데우기 → 지우기를 차례로 해 본다.
 * 가짜 저장소에서만 본 것(드라이브의 308·status, 큰 조각, Cloudflare 저장)을 선생님 계정에서 직접 재 본다.
 * @param {{ url: string, key: string }} store
 * @param {{ onStep?: (step: { step: string, ok: boolean, ms: number, detail: string }) => void,
 *   deps?: { fetch?: typeof fetch, now?: () => number, origin?: string } }} [options]
 * @returns {Promise<Array<{ step: 'ping' | 'upload' | 'viaEdge' | 'direct' | 'warm' | 'delete', ok: boolean, ms: number, detail: string }>>}
 *   ping이나 upload가 실패하면 거기서 멈춘다. 던지지 않는다
 */
export async function runStoreCheck(store, { onStep, deps = {} } = {}) {
  const fetchFn = deps.fetch ?? ((...args) => globalThis.fetch(...args))
  const now = deps.now ?? Date.now
  const origin = deps.origin ?? globalThis.location?.origin ?? ''
  const steps = []
  const run = async (step, work) => {
    const start = now()
    let ok = true
    let detail = ''
    try {
      detail = String((await work()) ?? '')
    } catch (error) {
      ok = false
      detail = [error?.message, error?.detail].filter(Boolean).join(' — ').slice(0, 300) || String(error)
    }
    const row = { step, ok, ms: Math.max(0, now() - start), detail }
    steps.push(row)
    try {
      onStep?.(row)
    } catch {
      // 화면 쪽 실수가 점검을 멈추지 않게
    }
    return ok
  }
  const s = deployIdOf(store?.url)
  if (!(await run('ping', async () => `폴더 "${(await pingStore(store, { fetch: fetchFn })).folder}"`))) return steps
  const { bytes, blob } = checkFile(now())
  Object.defineProperty(blob, 'name', { value: '리러닝 점검.pdf' })
  let sent = null
  if (!(await run('upload', async () => {
    let statusNote = 'status를 묻지 못했어요'
    const onChunk = async ({ up, from }) => {
      if (from !== 0) return
      const answer = await callStore(store, { op: 'status', up, total: bytes.length }, { fetch: fetchFn })
      statusNote = answer.next === CHUNK_BYTES ? `status ✓(${answer.next})` : `status가 ${answer.next ?? answer.id}을 알려 줬어요 (바란 값 ${CHUNK_BYTES})`
      if (answer.next !== CHUNK_BYTES) throw storeError('store', MESSAGES.failed, 'status', statusNote)
    }
    sent = await uploadFile(store, blob, { kind: 'pdf', fetch: fetchFn, onChunk })
    return `${sent.b}바이트, ${statusNote}`
  }))) return steps
  const count = Math.ceil(bytes.length / PART_BYTES)
  const all = Array.from({ length: count }, (_, p) => p)
  await run('viaEdge', () => readParts(fetchFn, (p) => `${origin}/api/file?s=${s}&f=${sent.f}&p=${p}`, bytes, all))
  await run('direct', () => readParts((url) => fetchFn(url, { redirect: 'follow' }), (p) => `${scriptUrlOf(s)}?f=${sent.f}&p=${p}`, bytes, [0, count - 1]))
  await run('warm', async () => {
    const res = await fetchFn(`${origin}/api/file?s=${s}&f=${sent.f}&p=0&w=1`)
    const text = await res.text()
    if (res.status !== 204) throw new Error(`HTTP ${res.status} ${pageText(text)}`)
    return '204'
  })
  await run('delete', async () => {
    await deleteStoreFile(store, sent.f, { fetch: fetchFn })
    return '휴지통으로 보냄'
  })
  return steps
}
