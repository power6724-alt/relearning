// 필기를 얹은 PDF (docs/board-design.md 20.5).
//
// 고른 사람(선생님 또는 학생 한 명. 모둠 판은 쓴 사람 모두, 22.5)의 필기를 쪽마다 투명한 그림으로 그려 원래 PDF의 그 쪽 위에 얹는다.
// 원래 글자는 글자로 남는다(검색·확대에 좋다). 화이트보드는 판과 같은 비율의 흰 쪽에 그린다.
//   - 그림은 화면의 그리는 코드(선 윤곽 strokePaths, 물건 objectPaint)로 그린다: 화면과 똑같이 보이게.
//   - 필기의 자리는 판서 화면과 같은 규칙(3장 "페이지를 판에 놓는 규칙", layoutPage)으로 쪽에 맞춘다.
//     그래서 페이지 그림 밖(카드 테두리·판의 빈 곳)에 쓴 필기는 PDF에 들어가지 않는다.
//   - 쪽 회전: 화면은 페이지 자체 회전(/Rotate)에 선생님이 돌린 값(pr)을 더해 보여 준다. PDF도 그 쪽의 /Rotate를
//     그 합으로 바꾸고, 그림은 돌아간 화면 방향에서 똑바로 보이게 얹는다.
//   - pdf-lib(무료 부품, MIT)은 이 함수들 안에서만 불러온다: [PDF]를 누르기 전에는 받지 않는다.
import { BOARD_W, BOARD_H } from '../board/config.js'
import { pageKey } from '../board/engine/materials.js'
import { decodeEntries, paintItems } from '../board/render/paintEntries.js'
import { boardImages } from '../board/render/imageCache.js'
import { layoutPage } from '../board/view/layout.js'
import { bookFiles as defaultBookFiles } from './bookFiles.js'

/** 화이트보드 한 쪽의 크기 (pt). 판(1920 × 1080 bu)과 같은 16:9 */
export const WHITEBOARD_PAGE = Object.freeze({ width: 960, height: 540 })
/** 그림의 해상도: 쪽 크기(pt) × 2 */
export const IMAGE_SCALE = 2
const MAX_IMAGE_SIDE = 4096 // 아주 큰 쪽도 캔버스 한도 안에서 그린다
const READ_TIMEOUT_MS = 20000

export const MSG_PDF_FAILED = 'PDF를 만들지 못했어요. 다시 해 보세요.'
export const MSG_NO_FILE = '이 자료의 PDF 파일이 이 기기에 없어요. 먼저 PDF 파일을 열어 주세요.'
export const MSG_ENCRYPTED = '이 PDF는 잠겨 있어서 필기를 얹은 PDF를 만들 수 없어요.'

const abortError = () => (typeof DOMException === 'function' ? new DOMException('그만두었습니다', 'AbortError') : Object.assign(new Error('그만두었습니다'), { name: 'AbortError' }))
function checkAbort(signal) {
  if (signal && signal.aborted) throw abortError()
}
const right = (angle) => ((Math.round((Number(angle) || 0) / 90) * 90) % 360 + 360) % 360

/**
 * 돌아간 쪽 위에 그림을 똑바로 얹을 자리 (pdf-lib의 drawImage 값). 그림의 왼쪽 위가 화면에 보이는 쪽의 왼쪽 위에 온다.
 * @param {{ x: number, y: number, width: number, height: number }} box 쪽의 보이는 상자 (돌리기 전 좌표, pt)
 * @param {number} turn 화면에 보이는 회전 (0·90·180·270, 시계 방향)
 * @returns {{ x: number, y: number, width: number, height: number, rotate: number }} rotate는 반시계 방향 각도
 */
export function imagePlacement(box, turn) {
  const { x, y, width: w, height: h } = box
  if (turn === 90) return { x: x + w, y, width: h, height: w, rotate: 90 }
  if (turn === 180) return { x: x + w, y: y + h, width: w, height: h, rotate: 180 }
  if (turn === 270) return { x, y: y + h, width: h, height: w, rotate: 270 }
  return { x, y, width: w, height: h, rotate: 0 }
}

/**
 * 쪽의 보이는 상자: CropBox와 MediaBox의 겹친 곳 (pdf.js와 같은 셈이라 화면의 쪽과 줄이 맞는다).
 * 두 상자는 모서리 순서가 뒤집혀 있을 수 있어 먼저 고른다(min/max). 겹치지 않으면 MediaBox.
 * @param {{ x: number, y: number, width: number, height: number }} media pdf-lib의 getMediaBox()
 * @param {{ x: number, y: number, width: number, height: number } | null} crop pdf-lib의 getCropBox() (없으면 null)
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
export function visibleBox(media, crop) {
  const norm = (r) => ({ x0: Math.min(r.x, r.x + r.width), y0: Math.min(r.y, r.y + r.height), x1: Math.max(r.x, r.x + r.width), y1: Math.max(r.y, r.y + r.height) })
  const m = norm(media)
  let v = m
  if (crop) {
    const c = norm(crop)
    const cut = { x0: Math.max(m.x0, c.x0), y0: Math.max(m.y0, c.y0), x1: Math.min(m.x1, c.x1), y1: Math.min(m.y1, c.y1) }
    if (cut.x1 > cut.x0 && cut.y1 > cut.y0) v = cut
  }
  return { x: v.x0, y: v.y0, width: v.x1 - v.x0, height: v.y1 - v.y0 }
}

/**
 * 필기 그림을 얹은 새 PDF를 만든다 (브라우저·Node 모두에서 돈다).
 * @param {Object} options
 * @param {'pdf' | 'whiteboard'} options.kind
 * @param {ArrayBuffer | Uint8Array} [options.pdfBytes] 원래 PDF (kind 'pdf')
 * @param {number} [options.pages] 쪽 수 (kind 'whiteboard')
 * @param {(index: number) => number} [options.rotationOf] 그 쪽에 선생님이 돌린 값 pr (0·90·180·270, 기본 0)
 * @param {(index: number, size: { width: number, height: number }) => Promise<{ png: Uint8Array, width: number, height: number } | null>} options.renderPage
 *   그 쪽의 필기 그림. size는 화면에 보이는 방향의 쪽 크기(pt). null이면 그 쪽에 필기가 없다(그림을 얹지 않는다)
 * @param {(done: number, total: number) => void} [options.onProgress] 한 쪽을 마칠 때마다
 * @param {AbortSignal} [options.signal] 그만두면 AbortError로 거절된다
 * @returns {Promise<Uint8Array>} 새 PDF의 바이트. 암호가 걸린 PDF는 MSG_ENCRYPTED(code 'encrypted')로 거절된다
 */
export async function buildReviewPdf({ kind, pdfBytes, pages, rotationOf = () => 0, renderPage, onProgress, signal }) {
  if (typeof renderPage !== 'function') throw new TypeError('buildReviewPdf: renderPage 함수가 필요합니다')
  checkAbort(signal)
  const { PDFDocument, degrees } = await import('pdf-lib')
  checkAbort(signal)
  let doc
  let total
  if (kind === 'pdf') {
    if (!pdfBytes) throw new TypeError('buildReviewPdf: pdfBytes가 필요합니다')
    try {
      doc = await PDFDocument.load(pdfBytes, { updateMetadata: false })
    } catch (error) {
      // 주인 암호가 걸린 교재: 화면(pdf.js)에서는 열리지만 pdf-lib은 고쳐 쓸 수 없다 (ignoreEncryption은 깨진 PDF를 만든다).
      // pdf-lib의 EncryptedPDFError는 옛 방식으로 빌드되어 instanceof가 맞지 않는다: 글로 알아본다
      if (/is encrypted/.test(String(error?.message))) throw Object.assign(new Error(MSG_ENCRYPTED, { cause: error }), { code: 'encrypted' })
      throw error
    }
    total = doc.getPageCount()
  } else if (kind === 'whiteboard') {
    if (!Number.isInteger(pages) || pages < 1) throw new TypeError('buildReviewPdf: pages(쪽 수)가 필요합니다')
    doc = await PDFDocument.create()
    total = pages
  } else {
    throw new TypeError(`buildReviewPdf: kind는 'pdf' 또는 'whiteboard'여야 합니다`)
  }
  for (let index = 0; index < total; index++) {
    checkAbort(signal)
    let page
    let box
    let turn = 0
    if (kind === 'pdf') {
      page = doc.getPage(index)
      box = visibleBox(page.getMediaBox(), page.node.CropBox() ? page.getCropBox() : null)
      turn = right(right(page.getRotation().angle) + right(rotationOf(index)))
      if (turn !== right(page.getRotation().angle)) page.setRotation(degrees(turn))
    } else {
      page = doc.addPage([WHITEBOARD_PAGE.width, WHITEBOARD_PAGE.height])
      box = { x: 0, y: 0, width: WHITEBOARD_PAGE.width, height: WHITEBOARD_PAGE.height }
    }
    const size = turn % 180 === 0 ? { width: box.width, height: box.height } : { width: box.height, height: box.width }
    const picture = await renderPage(index, size)
    checkAbort(signal)
    if (picture && picture.png) {
      const image = await doc.embedPng(picture.png)
      const at = imagePlacement(box, turn)
      page.drawImage(image, { x: at.x, y: at.y, width: at.width, height: at.height, rotate: degrees(at.rotate) })
      // 바로 압축해 넣고 날 픽셀을 놓는다: 그러지 않으면 save()까지 쪽마다 수 MB가 쌓여 태블릿 탭이 죽는다
      await image.embed()
    }
    onProgress?.(index + 1, total)
  }
  checkAbort(signal)
  return doc.save()
}

/**
 * 한 층의 필기를 한 번 읽는다 (처음 묶음이 오면 듣기를 뗀다).
 * @param {object} store 필기 층 저장소
 * @param {object} ref 층 ref
 * @param {AbortSignal} [signal]
 * @returns {Promise<Array<[string, string]>>} [[ID, 글자열], …] ID순
 */
function readLayerOnce(store, ref, signal) {
  return new Promise((resolve, reject) => {
    const layer = store.layer(ref)
    let stop = null
    let done = false
    let offError = null
    const onAbort = () => finish(reject, abortError())
    const timer = setTimeout(() => finish(reject, new Error(MSG_PDF_FAILED)), READ_TIMEOUT_MS)
    function finish(settle, value) {
      if (done) return
      done = true
      clearTimeout(timer)
      offError?.()
      signal?.removeEventListener('abort', onAbort)
      queueMicrotask(() => stop?.()) // 알리는 도중에 떼지 않게 한 박자 뒤에
      settle(value)
    }
    signal?.addEventListener('abort', onAbort)
    if (typeof store.onError === 'function') {
      offError = store.onError((event) => {
        if (event && event.code === 'denied' && event.where === 'layer') finish(reject, new Error(MSG_PDF_FAILED))
      })
    }
    stop = layer.subscribe((change, info) => {
      if (info && info.initial) finish(resolve, layer.entries())
    })
    if (signal?.aborted) onAbort()
  })
}

/** 캔버스를 PNG 바이트로 */
function canvasPng(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error(MSG_PDF_FAILED))
        return
      }
      blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject)
    }, 'image/png')
  })
}

/** 내려받기: a[download]에 잠깐 주소를 붙여 누른다 */
function download(bytes, fileName) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000) // 느린 기기가 파일을 다 쓸 때까지 둔다
}

/** 파일 이름에 쓸 수 없는 글자를 뺀다 */
export function safeFileName(name) {
  const visible = [...String(name ?? '')].map((ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('') // 줄바꿈 같은 보이지 않는 글자
  const clean = visible.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
  return `${clean || '필기'}.pdf`
}

/**
 * 고른 사람의 필기를 얹은 PDF를 만들어 내려받는다 (브라우저).
 * @param {Object} options
 * @param {object} options.engine 복습 보기의 엔진 (이 기기에 열어 둔 PDF 파일을 꺼낸다: getMaterialFile)
 * @param {object} options.store 실시간 저장소 (층과 쪽 회전을 읽는다)
 * @param {{ id: string, kind: string, title?: string, pageCount: number, fileRef?: string, bytes?: number }} options.material 엔진 상태의 자료
 * @param {{ kind: 't' } | { kind: 's', owner: string } | { kind: 'a', owners: string[] }} options.show 누구의 필기인가
 *   (학생이면 그 학생이 받은 첨삭도 함께 얹는다. 'a'는 모둠 판: 쓴 사람마다의 층을 모두 함께 얹는다 — store는 그 모둠 판의 저장소(scope))
 * @param {string} options.fileName 내려받을 파일 이름 (".pdf"는 붙여 준다)
 * @param {(done: number, total: number) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @param {{ fetchBook: Function }} [options.bookFiles] 교재 파일 받기 (시험용으로 바꿔 끼울 것)
 * @returns {Promise<{ bytes: Uint8Array, fileName: string }>} 만든 PDF (내려받기도 했다). 그만두면 AbortError
 */
export async function exportReviewPdf({ engine, store, material, show, fileName, onProgress, signal, bookFiles = defaultBookFiles }) {
  if (!material || (material.kind !== 'pdf' && material.kind !== 'whiteboard')) throw new Error(MSG_PDF_FAILED)
  checkAbort(signal)
  const whiteboard = material.kind === 'whiteboard'
  let pdfBytes = null
  const rotations = []
  if (!whiteboard) {
    // 원래 PDF: 이 기기에 열어 둔 파일, 아니면 교재 보관함(받아 둔 교재는 기기 보관함에서 바로 나온다)
    let file = engine.getMaterialFile(material.id)
    if (!file && material.fileRef) file = await bookFiles.fetchBook(material.fileRef, material.bytes, { signal })
    if (!file) throw new Error(MSG_NO_FILE)
    pdfBytes = new Uint8Array(await file.arrayBuffer())
    checkAbort(signal)
    // 선생님이 돌린 쪽 (화면과 같게)
    for (let index = 0; index < material.pageCount; index++) {
      const props = store.props({ material: material.id, page: pageKey(index) })
      if (props.ready === false && typeof props.whenReady === 'function') await props.whenReady()
      const value = props.get('rot')
      rotations[index] = value === 90 || value === 180 || value === 270 ? value : 0
    }
  }
  // 읽을 층들 (그리는 차례대로): 선생님은 교사 층, 학생은 그 학생 층 다음에 받은 첨삭 층 (21.4),
  // 모둠 판은 쓴 사람마다 층 하나(선생님 층을 맨 아래에. 모둠 카드의 작은 화면과 같은 차례, 22.5)
  const owners = show.kind === 'a' ? [...new Set(show.owners ?? [])].sort((a, b) => (a === 't' ? -1 : b === 't' ? 1 : a < b ? -1 : a > b ? 1 : 0)) : []
  const refs = (index) => {
    const page = pageKey(index)
    if (show.kind === 'a') return owners.map((owner) => ({ material: material.id, page, kind: 'a', owner }))
    if (show.kind === 't') return [{ material: material.id, page, kind: 't' }]
    return [
      { material: material.id, page, kind: 's', owner: show.owner },
      { material: material.id, page, kind: 'f', owner: show.owner },
    ]
  }
  const renderPage = async (index, size) => {
    const layers = await Promise.all(refs(index).map((ref) => readLayerOnce(store, ref, signal)))
    if (layers.length === 0 || layers.every((entries) => entries.length === 0)) return null
    // 그림이 덮는 판의 사각형: PDF는 화면에서 페이지 그림이 놓이는 자리, 화이트보드는 판 전체
    const region = whiteboard ? { x: 0, y: 0, w: BOARD_W, h: BOARD_H } : layoutPage(size.width / size.height).image
    const scale = Math.min(IMAGE_SCALE, MAX_IMAGE_SIDE / Math.max(size.width, size.height))
    const W = Math.max(1, Math.round(size.width * scale))
    const H = Math.max(1, Math.round(size.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')
    // 화면과 같은 순서로 한 번에: 모든 층의 물건(학생 → 첨삭) 다음에 모든 층의 선(학생 → 첨삭)
    const decoded = layers.map(decodeEntries)
    await boardImages.ensure(decoded.flatMap((layer) => layer.objects.filter((obj) => obj.type === 'image'))) // 넣은 그림을 다 받은 뒤에 그린다 (25장)
    checkAbort(signal)
    const drawn = paintItems(ctx, decoded, region, W / region.w, W, H)
    if (drawn === 0) return null
    const png = await canvasPng(canvas)
    canvas.width = 0
    canvas.height = 0
    return { png, width: W, height: H }
  }
  let bytes
  try {
    bytes = await buildReviewPdf({
      kind: whiteboard ? 'whiteboard' : 'pdf',
      pdfBytes,
      pages: material.pageCount,
      rotationOf: (index) => rotations[index] ?? 0,
      renderPage,
      onProgress,
      signal,
    })
  } catch (error) {
    if (error && (error.name === 'AbortError' || error.code === 'encrypted')) throw error
    throw new Error(MSG_PDF_FAILED, { cause: error })
  }
  checkAbort(signal)
  const name = safeFileName(String(fileName ?? '').replace(/\.pdf$/i, ''))
  download(bytes, name)
  return { bytes, fileName: name }
}
