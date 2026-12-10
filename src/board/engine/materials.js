// 자료 목록과 PDF 문서 여닫기 (docs/board-design.md 5장 "PDF 그림 만들기", 7장, 8.5).
//
//   - 자료 = 화이트보드 또는 PDF 파일 하나. 자료 키는 m1, m2, … (글자로 시작하는 2~8글자)
//   - PDF 문서는 한 번에 하나만 열어 둔다. 다른 PDF를 열 때는 열려 있던 것을 먼저 닫는다(문서 하나가 150MB쯤 쓴다).
//     그래서 파일(File)을 자료마다 보관해 두고, 다시 볼 때 그 파일에서 새로 연다.
//   - 여는 일은 취소할 수 있다. 여는 도중에 다른 PDF를 열면 앞의 것은 취소하고, 뒤늦게 열린 문서는 쓰지 않고 닫는다.
//   - 페이지 크기와 작은 그림(썸네일)은 자료마다 기억해 둔다(문서를 닫아도 남는다).
//
// 화면에 보이는 것(무엇을 고를지, 어느 페이지인지)은 엔진이 정한다. 이 파일은 목록과 문서만 맡는다.
//
// 3번(실시간 연결, 16.6)부터 목록의 주인은 저장소의 doc('mats')다. 자료 하나 = JSON 글자열 하나:
//   화이트보드 {"k":"w","t":"제목","o":순서}
//   PDF        {"k":"p","t":"제목","n":쪽수,"o":순서,"z":[1쪽 폭,높이],"zs":{"7":[폭,높이]},"b":파일 바이트 수,"f":"배포 번호/파일 번호"}
//              f는 교재 라이브러리의 파일(19.5). 있으면 각 기기가 저절로 받아 붙인다. 모양이 틀리면 없는 것으로 본다
//   유튜브     {"k":"y","t":"제목","u":"https://www.youtube.com/watch?v=영상ID","o":순서}   (18.2. kind 'youtube')
//   웹 주소    {"k":"u","t":"제목","u":"https://…","o":순서}                               (18.2. kind 'link')
//   모둠 수업  {"k":"g","t":"주제","o":순서, …}                                          (22.3. kind 'group')
//              한 쪽짜리이고 필기 층이 없다: 판 자리에 화면이 모둠 화면을 띄운다. 수업 설계에서 복사된 줄의 다른 칸(n, mode, team, bk)은 그대로 지킨다
// 링크 자료(유튜브·웹 주소)는 한 쪽짜리이고 필기 층이 없다: 판 자리에 화면이 영상 틀이나 주소 카드를 띄운다 (18.5).
// 이 기기에 파일이 없는 PDF 자료는 status가 'nofile'이고, 쪽의 크기는 목록의 zs[쪽] ?? z로 "아는 것"으로 친다.
import { COLORS, PDF, FOLLOW } from '../config.js'
import { checkWebUrl, linkEntry, siteName, youtubeId, youtubeUrl } from '../../lib/links.js'
import { parseFileRef } from '../../lib/bookFiles.js'

const noop = () => {}
const FALLBACK_SIZE = Object.freeze({ width: 16, height: 9 }) // 크기를 하나도 모를 때: 16:9
const THUMB_RETRY_MS = 500 // GPU가 살아난 뒤 작은 그림을 다시 그리기까지 기다리는 시간

/**
 * 페이지 키. 1쪽이 'p001' (숫자만으로 된 키는 RTDB가 순서를 바꾸므로 글자를 붙인다).
 * @param {number} pageIndex 0부터
 * @returns {string}
 */
export function pageKey(pageIndex) {
  return `p${String(pageIndex + 1).padStart(3, '0')}`
}

/**
 * "그만두었다"는 뜻의 오류 (name이 'AbortError').
 * @param {string} [message]
 * @returns {Error}
 */
export function abortError(message = '그만두었습니다') {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

/**
 * @param {unknown} error
 * @returns {boolean} 취소로 생긴 오류인가
 */
export function isAbortError(error) {
  return error !== null && typeof error === 'object' && error.name === 'AbortError'
}

const numberOf = (id) => {
  const m = /^m(\d{1,4})$/.exec(id)
  return m ? Number(m[1]) : 0
}
const isSize = (v) => Array.isArray(v) && v.length === 2 && v[0] > 0 && v[1] > 0 && v[0] < Infinity && v[1] < Infinity
const round2 = (v) => Math.round(v * 100) / 100
/** 링크 자료(유튜브·웹 주소)의 kind */
export const LINK_KINDS = Object.freeze(['youtube', 'link'])
/**
 * @param {string} kind 자료의 kind
 * @returns {boolean} 링크 자료인가 (필기 층이 없는 자료)
 */
export const isLinkKind = (kind) => LINK_KINDS.includes(kind)
/**
 * @param {string} kind 자료의 kind
 * @returns {boolean} 필기 층이 없는 자료인가 (링크 자료, 모둠 수업)
 */
export const isInkless = (kind) => kind === 'group' || LINK_KINDS.includes(kind)

const sameSize = (a, b) => a === b || (Boolean(a) && Boolean(b) && a.width === b.width && a.height === b.height)

/**
 * 자료 목록의 한 줄(JSON 글자열)을 읽는다. 모르는 칸은 무시한다.
 * @param {unknown} text
 * @returns {{ kind: 'whiteboard' | 'pdf' | 'youtube' | 'link' | 'group', title: string, order: number, pages: number, z: object | null, zs: Map<number, object> | null, bytes: number | null, fileRef?: string | null, url?: string, videoId?: string | null } | null}
 *   읽을 수 없으면 null. z·zs의 크기는 { width, height } pt, zs의 키는 pageIndex(0부터).
 *   링크 자료에만 url(다듬은 주소)과 videoId(유튜브 영상 ID, 웹 주소는 null)가 있다. PDF에는 fileRef(교재 파일, 없으면 null)
 */
export function parseEntry(text) {
  if (typeof text !== 'string') return null
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object') return null
  const title = typeof raw.t === 'string' ? raw.t : ''
  const order = Number.isFinite(raw.o) ? raw.o : 0
  if (raw.k === 'w') return { kind: 'whiteboard', title: title || '화이트보드', order, pages: 1, z: null, zs: null, bytes: null }
  if (raw.k === 'g') {
    // 모둠 수업: 주제·순서 말고 다른 칸(수업 설계의 틀)은 다시 쓸 때 잃지 않게 따로 들고 있는다
    const { k: _k, t: _t, o: _o, ...extra } = raw
    return { kind: 'group', title: title || '모둠 수업', order, pages: 1, z: null, zs: null, bytes: null, extra }
  }
  if (raw.k === 'y') {
    // 주소에서 영상 ID를 다시 뽑는다: 목록에 이상한 주소가 들어 있어도 틀에는 유튜브 영상만 들어간다
    const videoId = youtubeId(raw.u)
    if (!videoId) return null
    return { kind: 'youtube', title: title || '유튜브 영상', order, pages: 1, z: null, zs: null, bytes: null, url: youtubeUrl(videoId), videoId, tvOnly: raw.tv === 1 }
  }
  if (raw.k === 'u') {
    const checked = checkWebUrl(raw.u)
    if (!checked.ok) return null
    return { kind: 'link', title: title || siteName(checked.url), order, pages: 1, z: null, zs: null, bytes: null, url: checked.url, videoId: null, tvOnly: false }
  }
  if (raw.k !== 'p' || !Number.isInteger(raw.n) || raw.n < 1 || raw.n > 999) return null
  const z = isSize(raw.z) ? Object.freeze({ width: raw.z[0], height: raw.z[1] }) : null
  let zs = null
  if (z && raw.zs !== null && typeof raw.zs === 'object') {
    for (const key of Object.keys(raw.zs)) {
      const page = Number(key)
      if (!Number.isInteger(page) || page < 1 || page > raw.n || !isSize(raw.zs[key])) continue
      zs ??= new Map()
      zs.set(page - 1, Object.freeze({ width: raw.zs[key][0], height: raw.zs[key][1] }))
    }
  }
  const fileRef = typeof raw.f === 'string' && parseFileRef(raw.f) ? raw.f : null
  return { kind: 'pdf', title: title || 'PDF', order, pages: raw.n, z, zs, bytes: Number.isFinite(raw.b) ? raw.b : null, fileRef }
}

/**
 * 지운 자료의 줄. 키를 아예 지우지 않고 이 표시를 남긴다: 키를 지우면 다음에 같은 번호(m3)가 새 자료에 다시 쓰여,
 * 지운 자료의 필기(ink/{방}/…/m3)가 새 자료 위에 나타난다. 읽는 쪽(옛 화면 포함)은 모르는 모양이라 자료로 보지 않는다
 */
export const REMOVED_ENTRY = '{"k":"x"}'
/** @param {unknown} text @returns {boolean} 지운 자료의 줄인가 */
export const isRemovedEntry = (text) => text === REMOVED_ENTRY

/**
 * 자료를 목록의 한 줄(JSON 글자열)로 바꾼다. PDF는 1쪽 크기를 잰 뒤에만 쓸 수 있다.
 * @param {object} record
 * @returns {string | null} 아직 쓸 수 없으면 null
 */
export function formatEntry(record) {
  const t = record.title.slice(0, FOLLOW.maxTitleChars)
  if (record.kind === 'whiteboard') return JSON.stringify({ k: 'w', t, o: record.order })
  if (record.kind === 'group') return JSON.stringify({ k: 'g', t, o: record.order, ...(record.extra ?? {}) })
  if (isLinkKind(record.kind)) {
    try {
      return linkEntry({ kind: record.kind, title: t, url: record.url, order: record.order, tvOnly: record.tvOnly })
    } catch {
      return null // 주소가 맞지 않는 자료는 목록에 쓰지 않는다 (만들 때 이미 검사한다)
    }
  }
  // 이 기기에 파일이 없는 자료(교재를 막 더했거나 아직 받지 못함)는 목록에 적혀 있던 1쪽 크기로 쓴다
  const first = record.sizes.get(0) ?? (record.file ? null : record.z)
  if (!first || record.pageCount < 1) return null
  const out = { k: 'p', t, n: record.pageCount, o: record.order, z: [round2(first.width), round2(first.height)] }
  // 모든 쪽의 크기를 잰 뒤에: 1쪽과 다른 쪽들 (너무 많으면 넣지 않는다)
  if (record.sizes.size >= record.pageCount) {
    const zs = {}
    let count = 0
    for (let i = 1; i < record.pageCount; i++) {
      const size = record.sizes.get(i)
      const pair = [round2(size.width), round2(size.height)]
      if (pair[0] === out.z[0] && pair[1] === out.z[1]) continue
      zs[i + 1] = pair
      count += 1
    }
    if (count > 0 && count <= FOLLOW.maxSizedPages) out.zs = zs
  } else if (record.zs) {
    // 아직 다 재지 못했다: 목록에 이미 적혀 있던 것을 그대로 둔다
    out.zs = {}
    for (const [index, size] of record.zs) out.zs[index + 1] = [size.width, size.height]
  }
  if (typeof record.bytes === 'number') out.b = record.bytes
  if (record.fileRef) out.f = record.fileRef // 쪽 크기를 다시 적을 때도 교재 파일을 잃지 않는다
  let text = JSON.stringify(out)
  if (text.length > 2000 && out.zs) {
    delete out.zs
    text = JSON.stringify(out)
  }
  return text
}

function releaseCanvas(canvas) {
  if (!canvas) return
  try {
    canvas.width = 0
    canvas.height = 0
  } catch {
    // 이미 버려진 캔버스
  }
}

/**
 * 자료 목록을 만든다.
 * @param {Object} options
 * @param {object} options.pageImages 페이지 그림 창고 (pdf/pageImages.js). 문서가 바뀔 때 setDocument를 불러 준다
 * @param {() => Promise<{ openPdfDocument: Function }>} options.loadPdfModule pdf.js를 감싼 모듈을 늦게 불러오는 함수
 * @param {(what: 'list' | 'doc') => void} options.onChange 목록의 내용이 바뀌었거나('list'), 열린 문서가 바뀌었을 때('doc')
 * @returns {object}
 */
export function createMaterials({ pageImages, loadPdfModule, onChange }) {
  const records = [] // 넣은 순서
  let seq = 0 // 아는 자료 번호 중 가장 큰 것 (새 자료는 그다음 번호)
  let listCache = null
  let doc = null // 열려 있는 PDF 문서
  let docOwner = null // 그 문서의 자료
  let docVersion = 0 // 문서가 열리거나 닫힐 때마다 오른다
  let pending = null // 열고 있는 중: { record, controller }
  let closing = Promise.resolve() // 문서 닫기가 모두 끝나면 풀린다 (다음 문서는 그 뒤에 연다)
  let destroyed = false

  function touch(record) {
    record.pub = null
    listCache = null
    onChange('list')
  }

  function sortRecords() {
    records.sort((a, b) => a.order - b.order || numberOf(a.id) - numberOf(b.id))
  }

  function createRecord(kind, title, file, id = `m${seq + 1}`, order = records.reduce((max, r) => Math.max(max, r.order), 0) + 1) {
    seq = Math.max(seq, numberOf(id))
    const record = {
      id,
      kind,
      title,
      order, // 목록에서의 순서
      z: null, // 목록에 적힌 1쪽 크기 { width, height } (PDF)
      zs: null, // 목록에 적힌, 1쪽과 크기가 다른 쪽들: pageIndex → { width, height }
      bytes: typeof file?.size === 'number' ? file.size : null, // 파일 바이트 수 (같은 파일인지 어림하는 데 쓴다)
      fileRef: null, // 교재 파일 'S/F' (PDF. 19.5) — 있으면 화면이 받아 붙인다
      url: null, // 링크 자료의 주소 (다듬은 것)
      videoId: null, // 유튜브 영상 ID
      tvOnly: false, // 유튜브를 선생님 화면(TV)에서만 튼다
      pageCount: kind === 'pdf' ? 0 : 1,
      status: 'ready',
      thumbSeq: 0,
      pub: null, // 화면에 내주는 얼린 객체 (내용이 바뀔 때만 새로 만든다)
      file,
      sizes: new Map(), // pageIndex → { width, height } pt
      sizeRequests: new Set(),
      saved: null, // 이 자료에서 보던 보기 { view, autoFit }
      pageIndex: 0, // 이 자료에서 보던 페이지
      thumb: null, // 1쪽의 작은 그림 (캔버스)
      thumbPending: false,
      adding: kind === 'pdf', // 처음 여는 중 (아직 고를 수 없다)
      openError: null, // 다시 열다가 실패했을 때의 안내 문구
    }
    records.push(record)
    sortRecords()
    listCache = null
    onChange('list')
    return record
  }

  function closeDoc() {
    if (!doc) return
    const old = doc
    doc = null
    docOwner = null
    docVersion += 1
    pageImages.setDocument(null)
    closing = closing.then(() => old.destroy()).catch(noop)
    onChange('doc')
  }

  function abortPending() {
    if (!pending) return
    const ticket = pending
    pending = null
    ticket.controller.abort()
  }

  /**
   * 그 자료의 PDF 문서를 연다. 열려 있던 문서는 닫고, 열고 있던 다른 일은 취소한다.
   * @param {object} record PDF 자료
   * @returns {Promise<object>} 열린 문서. 취소되면 AbortError, 열지 못하면 사용자에게 보여 줄 message를 가진 오류
   */
  function open(record, { file = record.file, expectPages = 0 } = {}) {
    if (destroyed) return Promise.reject(abortError())
    abortPending()
    closeDoc()
    const ticket = { record, controller: new AbortController() }
    pending = ticket
    record.openError = null
    if (record.status !== 'loading') {
      record.status = 'loading'
      touch(record)
    }
    const closed = closing
    const superseded = () => pending !== ticket
    const run = async () => {
      await closed
      if (superseded()) throw abortError()
      let pdfModule
      try {
        pdfModule = await loadPdfModule()
      } catch (cause) {
        // 인터넷이 잠깐 끊겼거나, 새 버전이 올라가 옛 파일이 없어진 경우다. 브라우저의 영어 오류 대신 할 일을 알려 준다
        throw new Error('PDF 기능을 불러오지 못했어요. 인터넷 연결을 확인하고, 계속 안 되면 화면을 새로고침해 주세요.', { cause })
      }
      const { openPdfDocument } = pdfModule
      if (superseded()) throw abortError()
      const opened = await openPdfDocument(file, { signal: ticket.controller.signal })
      if (superseded()) {
        // 밀려난 뒤에 뒤늦게 열린 문서: 쓰지 않고 닫는다 (안 닫으면 워커와 메모리가 샌다)
        closing = closing.then(() => opened.destroy()).catch(noop)
        throw abortError()
      }
      if (expectPages && opened.pageCount !== expectPages) {
        // 선생님 파일과 쪽수가 다른 파일: 붙이지 않는다
        closing = closing.then(() => opened.destroy()).catch(noop)
        const error = new Error('쪽수가 다른 파일입니다')
        error.code = 'page-count'
        throw error
      }
      pending = null
      doc = opened
      docOwner = record
      docVersion += 1
      record.file = file
      record.adding = false
      record.status = 'ready'
      if (Number.isInteger(opened.pageCount) && opened.pageCount >= 1) record.pageCount = opened.pageCount
      else if (record.pageCount < 1) record.pageCount = 1
      pageImages.setDocument(opened)
      touch(record)
      onChange('doc')
      return opened
    }
    return run().catch((error) => {
      if (pending === ticket) pending = null
      // 다시 열다가 그만둔 자료는 목록에 그대로 남는다 (처음 여는 중이던 자료는 엔진이 목록에서 뺀다)
      if (!destroyed && !record.adding && records.includes(record) && record.status === 'loading') {
        record.status = record.kind === 'pdf' && !record.file ? 'nofile' : 'ready'
        touch(record)
      }
      throw error
    })
  }

  // 그 페이지의 크기. 모르면 같은 문서에서 가장 가까운 아는 페이지의 크기(보통 모든 쪽이 같은 크기다)
  function sizeOf(record, pageIndex) {
    const exact = record.sizes.get(pageIndex)
    if (exact) return { size: exact, known: true }
    // 목록에 적힌 크기. 이 기기에 파일이 없으면 이것을 "아는 크기"로 친다 (16.6: 파일 없이도 쓸 수 있게)
    const shared = record.z ? (record.zs?.get(pageIndex) ?? record.z) : null
    if (shared && !record.file) return { size: shared, known: true }
    let best = null
    let bestGap = Infinity
    for (const [index, size] of record.sizes) {
      const gap = Math.abs(index - pageIndex)
      if (gap < bestGap || (gap === bestGap && index < pageIndex)) {
        best = size
        bestGap = gap
      }
    }
    return { size: best ?? shared ?? FALLBACK_SIZE, known: false }
  }

  const api = {
    /** @returns {ReadonlyArray<object>} 화면에 내줄 목록. 바뀌지 않은 자료는 같은 객체로 남는다 */
    list() {
      if (!listCache) {
        listCache = Object.freeze(
          records.map((r) => {
            if (!r.pub) {
              const pub = { id: r.id, kind: r.kind, title: r.title, pageCount: r.pageCount, status: r.status, thumbSeq: r.thumbSeq }
              // 교재 PDF는 파일 번호와 바이트 수를 내준다: 화면이 받아 붙인다 (19.7). 교재가 아니면 칸이 없다
              if (r.fileRef) {
                pub.fileRef = r.fileRef
                if (typeof r.bytes === 'number') pub.bytes = r.bytes
              }
              // 링크 자료만 주소와 영상 ID를 더 내준다 (자료 목록의 작은 그림에 쓴다)
              if (isLinkKind(r.kind)) Object.assign(pub, { url: r.url, videoId: r.videoId, tvOnly: r.tvOnly })
              r.pub = Object.freeze(pub)
            }
            return r.pub
          }),
        )
      }
      return listCache
    },
    get: (id) => records.find((r) => r.id === id) ?? null,
    has: (record) => records.includes(record),
    /** @returns {object | null} 목록의 첫 자료 */
    first: () => records[0] ?? null,

    /** @returns {object} 새 화이트보드 자료 */
    addWhiteboard() {
      const n = records.filter((r) => r.kind === 'whiteboard').length + 1
      return createRecord('whiteboard', n === 1 ? '화이트보드' : `화이트보드 ${n}`, null)
    },

    /**
     * 모둠 수업 자료를 만든다 (22.2). 한 쪽짜리이고 필기 층이 없다.
     * @param {string} title 주제 (비우면 '모둠 수업')
     * @returns {object} 새 자료
     */
    addGroup(title) {
      const clean = typeof title === 'string' ? title.trim() : ''
      return createRecord('group', clean || '모둠 수업', null)
    },

    /**
     * 링크 자료를 만든다. 주소가 맞지 않으면 만들지 않는다.
     * @param {'youtube' | 'link'} kind
     * @param {string} title 비우면 유튜브는 '유튜브 영상', 웹 주소는 사이트 이름
     * @param {string} url 사람이 적은 주소
     * @returns {object | null} 새 자료
     */
    addLink(kind, title, url, tvOnly = false) {
      if (!isLinkKind(kind)) return null
      let entry = null
      try {
        entry = parseEntry(linkEntry({ kind, title, url, tvOnly }))
      } catch {
        return null
      }
      if (!entry) return null
      const record = createRecord(kind, entry.title, null)
      record.url = entry.url
      record.videoId = entry.videoId
      record.tvOnly = entry.tvOnly
      touch(record)
      return record
    },

    /**
     * 자료 목록(doc 'mats')의 한 줄을 반영한다: 모르는 자료면 만들고, 아는 자료면 제목·쪽수·크기를 맞춘다.
     * 읽을 수 없는 줄은 무시한다. 같은 내용을 다시 받아도 아무 일도 하지 않는다.
     * @param {string} id 자료 키
     * @param {unknown} text JSON 글자열
     * @returns {object | null} 그 자료
     */
    upsert(id, text) {
      const entry = parseEntry(text)
      let record = api.get(id)
      if (!entry || (record && record.kind !== entry.kind)) return record
      if (!record) {
        record = createRecord(entry.kind, entry.title, null, id, entry.order)
        if (entry.kind === 'pdf') {
          // 이 기기에는 아직 파일이 없다 (학생, 새로고침한 교사)
          record.adding = false
          record.status = 'nofile'
          record.pageCount = entry.pages
        }
        record.z = entry.z
        record.zs = entry.zs
        record.bytes = entry.bytes
        if (entry.kind === 'pdf') record.fileRef = entry.fileRef
        if (isLinkKind(entry.kind)) {
          record.url = entry.url
          record.videoId = entry.videoId
          record.tvOnly = entry.tvOnly
        }
        if (entry.kind === 'group') record.extra = entry.extra
        touch(record)
        return record
      }
      if (entry.kind === 'group') record.extra = entry.extra
      const sized = !sameSize(record.z, entry.z) || JSON.stringify([...(record.zs ?? [])]) !== JSON.stringify([...(entry.zs ?? [])])
      record.z = entry.z
      record.zs = entry.zs
      let shown = record.title !== entry.title
      if (entry.bytes !== null) {
        if (record.fileRef && record.bytes !== entry.bytes) shown = true // 교재는 바이트 수도 화면에 내준다
        record.bytes = entry.bytes
      }
      record.title = entry.title
      if (entry.kind === 'pdf' && record.fileRef !== entry.fileRef) {
        record.fileRef = entry.fileRef
        shown = true
      }
      if (isLinkKind(entry.kind) && (record.url !== entry.url || record.videoId !== entry.videoId || record.tvOnly !== entry.tvOnly)) {
        record.url = entry.url
        record.videoId = entry.videoId
        record.tvOnly = entry.tvOnly
        shown = true
      }
      if (record.order !== entry.order) {
        record.order = entry.order
        sortRecords()
        shown = true
      }
      if (!record.file && record.kind === 'pdf' && record.pageCount !== entry.pages) {
        record.pageCount = entry.pages
        shown = true
      }
      if (shown) touch(record)
      else if (sized) onChange('doc') // 화면에 내주는 목록은 그대로지만 쪽의 자리가 달라질 수 있다
      return record
    },

    /**
     * 교재(파일이 아직 이 기기에 없는 PDF 자료)를 만든다. 다음 번호와 순서를 쓴다.
     * @param {{ title: string, pages: number, z: object, zs: Map<number, object> | null, bytes: number | null, fileRef: string }} entry parseEntry가 읽은 것
     * @returns {object} 새 PDF 자료 (status 'nofile')
     */
    addBook(entry) {
      const record = createRecord('pdf', entry.title, null)
      record.adding = false
      record.status = 'nofile'
      record.pageCount = entry.pages
      record.z = entry.z
      record.zs = entry.zs
      record.bytes = entry.bytes
      record.fileRef = entry.fileRef
      touch(record)
      return record
    },

    /**
     * @param {{ name?: string }} file PDF 파일. 보관해 두고 열 때마다 새로 읽는다
     * @returns {object} 새 PDF 자료 (아직 열지 않았다)
     */
    addPdf(file) {
      const name = typeof file?.name === 'string' ? file.name.replace(/\.pdf$/i, '').trim() : ''
      return createRecord('pdf', name || 'PDF', file)
    },

    /** 이 번호는 쓰였다(지운 자료). 새 자료가 이 번호를 다시 쓰지 않게 한다 */
    reserve(id) {
      seq = Math.max(seq, numberOf(id))
    },

    /**
     * 두 자료의 순서를 바꾼다 (목록에 다시 쓰는 것은 엔진이 한다)
     * @returns {boolean} 바꿨는가
     */
    swap(a, b) {
      if (!a || !b || a === b || !records.includes(a) || !records.includes(b)) return false
      ;[a.order, b.order] = [b.order, a.order]
      if (a.order === b.order) b.order += records.indexOf(b) > records.indexOf(a) ? -1 : 1 // 같은 순서 값이었으면 갈라 놓는다
      sortRecords()
      touch(a)
      touch(b)
      return true
    },

    remove(record) {
      const at = records.indexOf(record)
      if (at < 0) return
      records.splice(at, 1)
      releaseCanvas(record.thumb)
      record.thumb = null
      listCache = null
      onChange('list')
    },

    open,
    /**
     * 파일이 없는 PDF 자료에 이 기기의 파일을 붙인다. 쪽수가 목록과 다르면 붙이지 않는다(오류의 code가 'page-count').
     * @param {object} record
     * @param {File | Blob} file
     * @returns {Promise<object>} 열린 문서
     */
    attach: (record, file) => open(record, { file, expectPages: record.pageCount }),
    /** 열려 있는 문서를 닫는다 (파일은 자료에 남는다. 다시 볼 때 새로 연다) */
    close: closeDoc,

    /**
     * 열려 있는 문서의 모든 쪽 크기를 뒤에서 차례로 읽는다 (자료 목록에 쪽별 크기를 적으려고). 문서가 닫히면 그만둔다.
     * @param {object} record
     * @param {(record: object, pageIndex: number) => void} onArrive 크기 하나를 새로 알 때마다
     * @returns {Promise<boolean>} 모든 쪽의 크기를 알게 됐는가
     */
    async scanSizes(record, onArrive) {
      const from = doc
      if (from === null || docOwner !== record) return false
      for (let index = 0; index < record.pageCount; index++) {
        if (record.sizes.has(index)) continue
        let size = null
        try {
          size = await from.pageSize(index)
        } catch {
          return false
        }
        if (destroyed || doc !== from) return false
        if (!(size && size.width > 0 && size.height > 0)) return false
        if (record.sizes.has(index)) continue
        record.sizes.set(index, Object.freeze({ width: size.width, height: size.height }))
        onArrive(record, index)
      }
      return record.sizes.size >= record.pageCount
    },

    /** 그 자료의 문서가 열려 있는가 */
    isOpen: (record) => doc !== null && docOwner === record,
    /** @returns {object | null} 지금 여는 중인 자료 */
    get opening() {
      return pending ? pending.record : null
    },
    get docVersion() {
      return docVersion
    },
    get hasDocument() {
      return doc !== null
    },

    /**
     * 페이지의 보이는 방향 가로세로비.
     * @param {object} record PDF 자료
     * @param {number} pageIndex
     * @param {number} rotation 사용자 회전 (0, 90, 180, 270)
     * @returns {{ aspect: number, known: boolean }} known: 그 페이지의 실제 크기로 계산했는가
     */
    aspect(record, pageIndex, rotation) {
      const { size, known } = sizeOf(record, pageIndex)
      return { aspect: rotation % 180 !== 0 ? size.height / size.width : size.width / size.height, known }
    },

    /**
     * 아직 모르는 페이지 크기를 문서에 묻는다. 답이 오면 onArrive(record, pageIndex)를 부른다.
     * @param {object} record 문서가 열려 있는 PDF 자료 (아니면 아무것도 하지 않는다)
     * @param {number[]} indexes 앞에 적힌 것부터 묻는다
     * @param {(record: object, pageIndex: number) => void} onArrive
     */
    requestSizes(record, indexes, onArrive) {
      if (doc === null || docOwner !== record) return
      const from = doc
      for (const index of indexes) {
        if (!(index >= 0 && index < record.pageCount)) continue
        if (record.sizes.has(index) || record.sizeRequests.has(index)) continue
        record.sizeRequests.add(index)
        Promise.resolve()
          .then(() => from.pageSize(index))
          .then(
            (size) => {
              record.sizeRequests.delete(index)
              if (destroyed || !(size && size.width > 0 && size.height > 0)) return
              record.sizes.set(index, Object.freeze({ width: size.width, height: size.height }))
              onArrive(record, index)
            },
            () => {
              record.sizeRequests.delete(index) // 문서가 닫혔다. 다음에 다시 묻는다
            },
          )
      }
    },

    /** 그 자료의 작은 그림을 한 번 그려 둔다 (문서가 열려 있을 때만. 이미 있으면 아무것도 하지 않는다). */
    requestThumb(record) {
      if (record.thumb || record.thumbPending || doc === null || docOwner !== record) return
      record.thumbPending = true
      Promise.resolve()
        .then(() => pageImages.renderOnce({ pageIndex: 0, widthPx: PDF.thumbWidthPx }))
        .then(
          (canvas) => {
            record.thumbPending = false
            if (destroyed || !records.includes(record) || !canvas) {
              releaseCanvas(canvas)
              return
            }
            record.thumb = canvas
            record.thumbSeq += 1
            touch(record)
            // GPU가 죽었다 살아나면 이 그림도 지워진다. 버리고(화면에는 종이색), 문서가 열려 있으면 조금 뒤에 다시 그린다.
            // 바로 그리지 않는 까닭: 그리는 쪽이 복구하면서 하던 PDF 작업을 모두 취소하기 때문이다.
            canvas.addEventListener?.('contextrestored', () => {
              if (destroyed || record.thumb !== canvas) return
              releaseCanvas(canvas)
              record.thumb = null
              record.thumbSeq += 1
              touch(record)
              globalThis.setTimeout(() => {
                if (!destroyed && records.includes(record)) api.requestThumb(record)
              }, THUMB_RETRY_MS)
            })
          },
          () => {
            record.thumbPending = false // 그리기 전에 문서가 바뀌었다. 다음에 열 때 다시 그린다
          },
        )
    },

    /**
     * 자료의 작은 그림을 캔버스에 그린다. 캔버스의 지금 크기 안에 비율을 지켜 가운데 놓고 나머지는 종이색.
     * (색 견본·썸네일을 CSS나 img가 아니라 캔버스로 그리는 이유: 삼성 인터넷 다크 모드가 색을 바꾸지 못하게)
     * @param {object | null} record
     * @param {{ width: number, height: number, getContext: Function }} canvas
     * @returns {boolean} 그렸으면 true. PDF의 작은 그림이 아직 없으면 종이색만 칠하고 false
     */
    drawThumbnail(record, canvas) {
      const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null
      if (!ctx) return false
      const w = canvas.width
      const h = canvas.height
      ctx.fillStyle = COLORS.paper
      ctx.fillRect(0, 0, w, h)
      if (!record) return false
      // 링크 자료·모둠 수업: 종이색 바탕만 칠한다 (영상 그림·링크 표시·모둠 표시는 화면이 그 위에 얹는다)
      if (isInkless(record.kind)) return true
      if (record.kind === 'whiteboard') {
        ctx.fillStyle = COLORS.board
        ctx.fillRect(0, 0, w, h)
        // 점무늬 판을 작게: 가로로 열두 칸쯤
        const step = Math.max(6, w / 12)
        const dot = Math.max(1, Math.round(step / 8))
        ctx.fillStyle = COLORS.dot
        for (let y = step / 2; y < h; y += step) {
          for (let x = step / 2; x < w; x += step) ctx.fillRect(Math.round(x), Math.round(y), dot, dot)
        }
        return true
      }
      const thumb = record.thumb
      if (!thumb || !(thumb.width > 0 && thumb.height > 0) || !(w > 0 && h > 0)) return false
      const k = Math.min(w / thumb.width, h / thumb.height)
      const dw = thumb.width * k
      const dh = thumb.height * k
      ctx.drawImage(thumb, (w - dw) / 2, (h - dh) / 2, dw, dh)
      return true
    },

    /** 열고 있던 것을 취소하고, 열린 문서를 닫고, 작은 그림을 비운다. */
    destroy() {
      if (destroyed) return
      destroyed = true
      abortPending()
      if (doc) {
        const old = doc
        doc = null
        docOwner = null
        closing = closing.then(() => old.destroy()).catch(noop)
      }
      for (const record of records) {
        releaseCanvas(record.thumb)
        record.thumb = null
      }
    },
  }
  return api
}
