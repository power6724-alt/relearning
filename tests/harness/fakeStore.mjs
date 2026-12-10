// 시험용 가짜 교재 저장소 (docs/board-design.md 19.9, 19.10).
// apps-script/Code.gs를 고치지 않고 node:vm 안에서 돌린다. 구글 서비스(DriveApp, UrlFetchApp …)는 메모리 속 가짜다.
// 그래서 다른 시험(그리고 나중의 브라우저 시험)이 진짜와 같은 약속(19.3)으로 이야기한다. 진짜 구글에는 아무 요청도 가지 않는다.
// 바이트 배열은 진짜 런타임처럼 부호 있는 바이트(−128…127)의 보통 배열로 주고받는다: 자르기·길이 실수가 드러나게.
//
// fail(n, mode): 다음 n개의 요청을 실패시킨다. 'http'(500 화면) · 'busy'(200 붐빔 화면) · 'drop-after'(스크립트는 돌고 답만 끊긴다)
//
// 손으로 켜 보기: node tests/harness/fakeStore.mjs --port 4599  → 주소와 열쇠를 찍는다
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SCRIPT_PATH = fileURLToPath(new URL('../../apps-script/Code.gs', import.meta.url))
const SLIDES = 'application/vnd.google-apps.presentation'
const UNIT = 256 * 1024
const API = 'https://www.googleapis.com/drive/v3/'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable'

const newId = () => randomBytes(25).toString('base64url') // 드라이브 번호처럼 33~34글자
const enc = new TextEncoder()
const dec = new TextDecoder()

/** Uint8Array → 부호 있는 바이트 배열 (진짜 런타임의 Byte[]) */
export function toSigned(bytes) {
  const out = new Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] > 127 ? bytes[i] - 256 : bytes[i]
  return out
}

/** 부호 있는 바이트 배열 → Uint8Array. 범위를 벗어난 값이 있으면 진짜 런타임처럼 거절한다 */
export function fromSigned(array) {
  if (array instanceof Uint8Array) throw new TypeError('Uint8Array가 아니라 바이트 배열이어야 합니다')
  const out = new Uint8Array(array.length)
  for (let i = 0; i < array.length; i++) {
    const v = array[i]
    if (!Number.isInteger(v) || v < -128 || v > 127) throw new TypeError(`바이트 값이 아닙니다: ${v} (${i}번째)`)
    out[i] = v & 255
  }
  return out
}

/** 시험용 작은 PDF 한 쪽 (흰 바탕에 파란 네모) */
export function tinyPdf(label = 'converted') {
  const stream = `0 0 1 rg 100 100 200 100 re f % ${label}`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Contents 4 0 R /Resources << >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ]
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, 'latin1'))
}

class FakeBlob {
  constructor(bytes, name = '', type = 'application/octet-stream') {
    this.bytes = bytes
    this.name = name
    this.type = type
  }
  getBytes() {
    return toSigned(this.bytes)
  }
  getName() {
    return this.name
  }
  setName(name) {
    this.name = String(name)
    return this
  }
  getContentType() {
    return this.type
  }
}

function iterator(items) {
  let i = 0
  return { hasNext: () => i < items.length, next: () => items[i++] }
}

/**
 * 가짜 구글 서비스 한 벌.
 * @param {{ convertedPdf?: Uint8Array }} [options] convertedPdf: PPT를 바꾸면 나오는 PDF
 * @returns {object} globals(스크립트에 줄 전역들), drive, props, log(부른 주소들), intercept(가로채기), route, reply, advancedDrive()
 */
export function fakeServices({ convertedPdf = tinyPdf() } = {}) {
  const files = new Map()
  const folders = new Map()
  const sessions = new Map()
  const props = new Map()
  const log = []
  // 가짜 시계: Utilities.sleep은 기다리지 않고 시계만 앞으로 돌린다 (스크립트 안의 Date도 이 시계를 따른다)
  const clock = { offset: 0 }
  const now = () => Date.now() + clock.offset

  const folderObj = (id) => {
    const f = folders.get(id)
    return {
      getId: () => f.id,
      getName: () => f.name,
      isTrashed: () => f.trashed,
      createFile: (blob) => fileObj(addFile({ name: blob.getName(), mime: blob.getContentType(), bytes: blob.bytes, parents: [f.id] }).id),
      // 드라이브 v2 검색 글 가운데 'title contains "…"'와 'trashed = false'만 안다
      searchFiles(query) {
        const word = /title contains "([^"]*)"/.exec(query)?.[1] ?? ''
        const live = /trashed = false/.test(query)
        return iterator([...files.values()].filter((x) => x.parents.includes(f.id) && x.name.includes(word) && !(live && x.trashed)).map((x) => fileObj(x.id)))
      },
    }
  }
  const fileObj = (id) => {
    const f = files.get(id)
    if (!f) throw new Error(`파일 없음: ${id}`)
    return {
      getId: () => f.id,
      getName: () => f.name,
      getSize: () => (f.mime.startsWith('application/vnd.google-apps.') ? 0 : f.bytes.length),
      isTrashed: () => f.trashed,
      setTrashed(value) {
        f.trashed = Boolean(value)
        return this
      },
      getParents: () => iterator(f.parents.filter((p) => folders.has(p)).map(folderObj)),
      getDateCreated: () => new Date(f.created),
      getBlob: () => new FakeBlob(f.bytes, f.name, f.mime),
      getAs(mime) {
        if (mime !== 'application/pdf') throw new Error('지원하지 않는 형식')
        if (f.mime === 'application/pdf') return new FakeBlob(f.bytes, f.name, mime)
        if (f.mime === SLIDES) return new FakeBlob(convertedPdf, `${f.name}.pdf`, mime)
        throw new Error('PDF로 바꿀 수 없는 파일')
      },
    }
  }
  function addFile({ name, mime, bytes = new Uint8Array(), parents = [] }) {
    const f = { id: newId(), name, mime, bytes, parents, trashed: false, created: now() }
    files.set(f.id, f)
    return f
  }

  const DriveApp = {
    getFolderById(id) {
      if (!folders.has(id)) throw new Error(`폴더 없음: ${id}`)
      return folderObj(id)
    },
    createFolder(name) {
      const f = { id: newId(), name, trashed: false }
      folders.set(f.id, f)
      return folderObj(f.id)
    },
    getFileById: (id) => fileObj(id),
    getFilesByName: (name) => iterator([...files.values()].filter((f) => f.name === name).map((f) => fileObj(f.id))),
  }

  /** 가짜 HTTP 응답 */
  function reply(code, body = '', headers = {}) {
    const bytes = body instanceof Uint8Array ? body : enc.encode(typeof body === 'string' ? body : JSON.stringify(body))
    return {
      getResponseCode: () => code,
      getContentText: () => dec.decode(bytes),
      getContent: () => toSigned(bytes),
      getBlob: () => new FakeBlob(bytes, '', headers['Content-Type'] || 'application/octet-stream'),
      getHeaders: () => ({ ...headers }),
    }
  }
  const header = (headers, name) => {
    for (const [k, v] of Object.entries(headers || {})) if (k.toLowerCase() === name.toLowerCase()) return String(v)
    return ''
  }
  const payloadBytes = (payload) => (typeof payload === 'string' ? enc.encode(payload) : payload == null ? new Uint8Array() : fromSigned(payload))
  const pdfOut = () => reply(200, convertedPdf, { 'Content-Type': 'application/pdf' })

  /** 진짜 구글처럼 주소마다 답한다 */
  function route({ url, method, headers, payload }) {
    // 이어 올리기 주소(upload_id)는 그 자체가 허락이라 열쇠 머리글이 없어도 된다 (드라이브 문서의 예와 같다)
    const session = method === 'put' && url.startsWith(`${UPLOAD}&upload_id=`)
    if (!session && !/^Bearer \S+/.test(header(headers, 'Authorization'))) return reply(401, { error: { message: 'Login Required' } })
    if (method === 'post' && url === UPLOAD) {
      const meta = JSON.parse(dec.decode(payloadBytes(payload)))
      const total = Number(header(headers, 'X-Upload-Content-Length'))
      if (!(total > 0)) return reply(400, 'X-Upload-Content-Length 없음')
      const sid = randomBytes(12).toString('hex')
      sessions.set(sid, { meta, total, mime: header(headers, 'X-Upload-Content-Type') || meta.mimeType, parts: [], size: 0 })
      return reply(200, '', { Location: `${UPLOAD}&upload_id=${sid}` })
    }
    if (session) {
      const s = sessions.get(url.split('upload_id=')[1])
      if (!s) return reply(404, '올리기 주소 없음')
      // 상태 묻기 (빈 PUT, Content-Range: bytes */전체): 다 받았으면 200, 아니면 308 (받은 것이 있을 때만 Range)
      const asked = /^bytes \*\/(\d+)$/.exec(header(headers, 'Content-Range'))
      if (asked) {
        if (Number(asked[1]) !== s.total || payloadBytes(payload).length !== 0) return reply(400, '상태 묻기가 맞지 않음')
        if (s.fileId) return reply(200, { kind: 'drive#file', id: s.fileId, name: s.meta.name })
        return s.size > 0 ? reply(308, '', { Range: `bytes=0-${s.size - 1}` }) : reply(308, '')
      }
      const m =/^bytes (\d+)-(\d+)\/(\d+)$/.exec(header(headers, 'Content-Range'))
      const bytes = payloadBytes(payload)
      if (!m) return reply(400, 'Content-Range 없음')
      const [from, last, total] = [Number(m[1]), Number(m[2]), Number(m[3])]
      if (from !== s.size || total !== s.total || last - from + 1 !== bytes.length) return reply(400, `범위가 맞지 않음 (${from}, 받은 것 ${s.size})`)
      if (last + 1 < total && bytes.length % UNIT !== 0) return reply(400, '256KiB의 배수가 아님')
      s.parts.push(bytes)
      s.size += bytes.length
      if (s.size < s.total) return reply(308, '', { Range: `bytes=0-${s.size - 1}` })
      const all = new Uint8Array(s.size)
      let at = 0
      for (const part of s.parts) {
        all.set(part, at)
        at += part.length
      }
      const f = addFile({ name: s.meta.name, mime: s.mime, bytes: all, parents: s.meta.parents || [] })
      s.fileId = f.id
      return reply(200, { kind: 'drive#file', id: f.id, name: f.name })
    }
    let m = /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^/?]+)\/copy(\?|$)/.exec(url)
    if (method === 'post' && m) {
      const src = files.get(m[1])
      if (!src || src.trashed) return reply(404, { error: { message: 'File not found' } })
      const meta = JSON.parse(dec.decode(payloadBytes(payload)))
      const convert = meta.mimeType === SLIDES && /presentation|powerpoint/.test(src.mime)
      const f = addFile({ name: meta.name || src.name, mime: convert ? SLIDES : src.mime, bytes: convert ? new Uint8Array() : src.bytes, parents: [...src.parents] })
      return reply(200, { id: f.id })
    }
    m = /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^/?]+)\?(.*)$/.exec(url)
    if (method === 'get' && m) {
      const f = files.get(m[1])
      if (!f) return reply(404, { error: { message: 'File not found' } })
      if (m[2] === 'fields=id,size,trashed,parents,mimeType') {
        const meta = { id: f.id, trashed: f.trashed, parents: [...f.parents], mimeType: f.mime }
        if (!f.mime.startsWith('application/vnd.google-apps.')) meta.size = String(f.bytes.length) // 드라이브는 size를 글자로 준다
        return reply(200, meta)
      }
      if (m[2] === 'fields=exportLinks') {
        if (f.mime !== SLIDES) return reply(200, {})
        return reply(200, { exportLinks: { 'application/pdf': `https://docs.google.com/feeds/download/presentations/Export?id=${f.id}&exportFormat=pdf` } })
      }
      if (m[2] === 'alt=media') {
        if (f.mime.startsWith('application/vnd.google-apps.')) return reply(403, { error: { message: 'Only files with binary content can be downloaded' } })
        const r = /^bytes=(\d+)-(\d+)$/.exec(header(headers, 'Range'))
        if (!r) return reply(200, f.bytes)
        const from = Number(r[1])
        const end = Math.min(f.bytes.length, Number(r[2]) + 1)
        if (from >= f.bytes.length) return reply(416, 'Range Not Satisfiable')
        return reply(206, f.bytes.slice(from, end), { 'Content-Range': `bytes ${from}-${end - 1}/${f.bytes.length}` })
      }
    }
    if (method === 'get' && url.startsWith(`${API}about`)) return reply(200, { user: { displayName: '가나다' } })
    m = /^https:\/\/docs\.google\.com\/feeds\/download\/presentations\/Export\?id=([^&]+)&exportFormat=pdf$/.exec(url) || /^https:\/\/docs\.google\.com\/presentation\/d\/([^/]+)\/export\/pdf$/.exec(url)
    if (method === 'get' && m) return files.get(m[1])?.mime === SLIDES ? pdfOut() : reply(404, 'Not Found')
    return reply(404, `가짜 저장소가 모르는 주소: ${method} ${url}`)
  }

  const services = {
    clock,
    files,
    folders,
    props,
    log,
    /** 시험이 요청 하나를 가로챈다: (req) => 응답 | undefined(그대로 진행). services.route(req)로 진짜처럼 처리할 수 있다 */
    intercept: null,
    route,
    reply,
    addFile,
    /** 편집기의 [서비스]에 더한 Drive API (v3) 가짜 */
    advancedDrive: () => ({
      Files: {
        create(resource, blob) {
          log.push(`Drive.Files.create ${resource.mimeType}`)
          const convert = resource.mimeType === SLIDES
          return { id: addFile({ name: resource.name, mime: convert ? SLIDES : blob.getContentType(), bytes: convert ? new Uint8Array() : blob.bytes }).id }
        },
      },
    }),
  }

  const UrlFetchApp = {
    fetch(url, opts = {}) {
      const req = { url: String(url), method: String(opts.method || 'get').toLowerCase(), headers: opts.headers || {}, payload: opts.payload }
      log.push(`${req.method} ${req.url}`)
      const res = services.intercept?.(req) ?? route(req)
      if (res.getResponseCode() >= 400 && !opts.muteHttpExceptions) throw new Error(`Request failed for ${url} returned code ${res.getResponseCode()}`)
      return res
    },
  }

  services.globals = {
    DriveApp,
    UrlFetchApp,
    Utilities: {
      base64Encode: (data) => Buffer.from(typeof data === 'string' ? enc.encode(data) : fromSigned(data)).toString('base64'),
      base64Decode: (text) => toSigned(new Uint8Array(Buffer.from(String(text), 'base64'))),
      getUuid: () => crypto.randomUUID(),
      sleep: (ms) => {
        clock.offset += Number(ms) || 0
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty(k, v) {
          props.set(k, String(v))
          return this
        },
        deleteProperty(k) {
          props.delete(k)
          return this
        },
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: { getOAuthToken: () => 'fake-token' },
    ContentService: {
      MimeType: { TEXT: 'TEXT', JSON: 'JSON' },
      createTextOutput: (text) => ({
        text: String(text),
        mime: null,
        setMimeType(m) {
          this.mime = m
          return this
        },
        getContent() {
          return this.text
        },
      }),
    },
    Logger: { log: () => {} },
  }
  return services
}

/**
 * Code.gs를 가짜 서비스 위에서 불러온다. '__KEY__' 자리는 key로 바꾼다(앱의 [스크립트 복사]와 같다). key가 없으면 그대로 둔다.
 * @param {{ key?: string, services?: object }} [options]
 * @returns {object} vm 문맥: doGet, doPost, setup, folder_ … 을 부를 수 있다. __fake에 가짜 서비스
 */
export function loadScript({ key, services = fakeServices() } = {}) {
  let text = readFileSync(SCRIPT_PATH, 'utf8')
  if (key !== undefined) text = text.replace("'__KEY__'", `'${key}'`)
  const clock = services.clock
  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(Date.now() + clock.offset)
      else super(...args)
    }
    static now() {
      return Date.now() + clock.offset
    }
  }
  const context = vm.createContext({ ...services.globals, Date: FakeDate, __fake: services })
  vm.runInContext(text, context, { filename: 'Code.gs' })
  return context
}

/** 사람이 보는 구글 오류 화면 비슷한 것 (스크립트가 붐빌 때 오는 HTML) */
const BUSY_PAGE = '<!DOCTYPE html><html><head><title>Google Apps Script</title></head><body>Service invoked too many times in a short time. 동시에 너무 많이 실행했어요.</body></html>'

/**
 * 가짜 저장소 서버를 켠다. POST /exec → doPost, GET /exec → doGet.
 * @param {{ port?: number, key?: string, convertedPdf?: Uint8Array }} [options]
 * @returns {Promise<object>} { url, key, drive, services, stats, fail(n, mode), slow(ms), run(fn, ...args), close() }
 */
export async function startFakeStore({ port = 0, key = 'k'.repeat(32), convertedPdf } = {}) {
  const services = fakeServices({ convertedPdf })
  const context = loadScript({ key, services })
  const stats = {
    get: 0,
    post: 0,
    parts: 0,
    reset() {
      this.get = 0
      this.post = 0
      this.parts = 0
    },
  }
  let failing = { n: 0, mode: 'http' }
  let delay = 0

  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname !== '/exec') {
        res.writeHead(404, { 'content-type': 'text/html' }).end('<html>Not Found</html>')
        return
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(405, { 'content-type': 'text/html' }).end('<html>Method Not Allowed</html>')
        return
      }
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.writeHead(405).end()
        return
      }
      if (req.method === 'GET') stats.get += 1
      else stats.post += 1
      // 'drop-after': 스크립트는 돌고(드라이브는 받았다) 답만 끊긴다
      const dropAfter = failing.n > 0 && failing.mode === 'drop-after'
      if (dropAfter) failing.n -= 1
      else if (failing.n > 0) {
        failing.n -= 1
        if (failing.mode === 'busy') res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'access-control-allow-origin': '*' }).end(BUSY_PAGE)
        else res.writeHead(500, { 'content-type': 'text/html; charset=utf-8' }).end('<html><body>Error</body></html>')
        return
      }
      let out
      if (req.method === 'GET') {
        const parameter = Object.fromEntries(url.searchParams)
        if (parameter.f) stats.parts += 1
        out = context.doGet({ parameter, queryString: url.search.slice(1) })
      } else {
        const contents = Buffer.concat(chunks).toString('utf8')
        out = context.doPost({ postData: { contents, length: contents.length, type: req.headers['content-type'] || '' }, parameter: Object.fromEntries(url.searchParams) })
      }
      if (dropAfter) {
        req.socket.destroy()
        return
      }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' }).end(out.getContent())
    })
  })
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const actual = server.address().port
  const drive = { files: services.files, folderId: () => services.props.get('folder') ?? null }
  return {
    url: `http://127.0.0.1:${actual}/exec`,
    key,
    drive,
    services,
    stats,
    fail(n, mode = 'http') {
      failing = { n, mode }
    },
    slow(ms) {
      delay = ms
    },
    run: (fnName, ...args) => context[fnName](...args),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      }),
  }
}

// 바로 실행했을 때: 서버를 켜고 주소와 열쇠를 찍는다
if (process.argv[1] && resolvePath(fileURLToPath(import.meta.url)).toLowerCase() === resolvePath(process.argv[1]).toLowerCase()) {
  const at = process.argv.indexOf('--port')
  const store = await startFakeStore({ port: at > 0 ? Number(process.argv[at + 1]) : 4599 })
  console.log(`가짜 교재 저장소: ${store.url}\n열쇠: ${store.key}\n끄기: Ctrl+C`)
}
