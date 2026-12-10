// pdf.js(PDF를 그리는 부품) 감싸기. pdfjs-dist를 가져오는 파일은 여기 하나뿐이다.
// 덩치가 커서(압축해도 약 150kB + 워커 400kB) 앱은 PDF를 열 때에야 이 파일을 import()로 불러온다.
// 약속과 이유: docs/board-design.md 7장, 8.3.
//
// 꼭 지키는 것
//   - legacy 빌드를 쓴다(기본 빌드는 크롬 145·삼성 인터넷 31보다 옛 브라우저에서 안 열린다).
//   - 그리기는 언제나 새 캔버스에 한다. 다 그린 캔버스는 받은 쪽의 것이고, 여기서는 다시 건드리지 않는다.
//   - 배율은 반올림하지 않는다. 캔버스 크기만 올림한다(배율이 0.02% 틀리면 글자 픽셀의 8%가 달라진다).
//   - 문서를 닫을 때 loadingTask.destroy()를 꼭 부른다(안 부르면 열 때마다 150MB와 워커 하나가 샌다).
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { PDF, RENDER } from '../config.js'

// 문서마다 워커(뒤에서 도는 일꾼)를 하나씩 만들고 destroy()가 그 워커를 끝낸다.
// workerPort(워커 하나를 같이 쓰기)는 쓰지 않는다: 앞 문서를 닫는 도중에 다음 문서를 열면 오류가 난다.
GlobalWorkerOptions.workerSrc = workerUrl

// 글꼴·압축 해제용 보조 파일이 있는 곳 (vite.config.js의 pdfjsAssets). 주소는 꼭 '/'로 끝나야 한다.
const ASSETS = `${import.meta.env.BASE_URL}pdfjs/`

const CANCEL_NAME = 'RenderingCancelledException'
const SIZE_EPSILON = 1e-6 // 801.0000000001 같은 계산 오차 때문에 캔버스가 1픽셀 커지지 않게
const CLEANUP_POLL_MS = 25
const CLEANUP_POLL_TRIES = 80 // 취소된 그리기의 뒷정리를 최대 2초 기다린다 (pdf.js는 보통 0.1초 뒤에 끝낸다)

const OPEN_MESSAGES = {
  invalid: 'PDF 파일이 아니거나 파일이 손상됐어요.',
  password: '암호가 걸린 PDF는 열 수 없어요.',
  read: '파일을 읽지 못했어요. 파일을 다시 골라 주세요.',
  unknown: 'PDF를 열지 못했어요.',
}

const noop = () => {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 그리기가 취소돼서 난 오류인가 (문서를 닫아서 그리기가 끝난 경우도 포함).
 * 압축된 코드에서는 오류 클래스 이름이 바뀌므로 name으로 알아본다.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isRenderCancelled(error) {
  return error?.name === CANCEL_NAME
}

function cancelError(index) {
  const error = new Error(`${index + 1}쪽 그리기를 그만두었습니다`)
  error.name = CANCEL_NAME
  return error
}

function abortError() {
  return new DOMException('PDF 열기를 그만두었습니다', 'AbortError')
}

function closedError() {
  return new Error('PDF 문서가 이미 닫혔습니다')
}

/** 사용자에게 보여 줄 한국어 message를 가진 오류로 바꾼다. 원래 오류는 cause에, 종류는 code에 둔다. */
function openError(code, cause) {
  const error = new Error(OPEN_MESSAGES[code], { cause })
  error.code = code
  return error
}

function openErrorCode(error) {
  if (error?.name === 'InvalidPDFException') return 'invalid'
  if (error?.name === 'PasswordException') return 'password'
  return 'unknown'
}

/** 부른 쪽의 콜백에서 난 오류를 pdf.js 안으로 흘리지 않고, 콘솔에는 보이게 한다. */
function reportLater(error) {
  if (typeof globalThis.reportError === 'function') {
    globalThis.reportError(error)
    return
  }
  setTimeout(() => {
    throw error
  })
}

function normalizeRotation(value) {
  if (!Number.isInteger(value) || value % 90 !== 0) {
    throw new RangeError(`render: userRotation(${value})은 0, 90, 180, 270 가운데 하나여야 합니다`)
  }
  return ((value % 360) + 360) % 360
}

function assertSide(px, what) {
  if (!(px >= 1 && px <= RENDER.maxSidePx)) {
    throw new RangeError(`render: ${what} ${px}px — 캔버스의 한 변은 1 이상 ${RENDER.maxSidePx} 이하여야 합니다`)
  }
}

function normalizeRegion(region) {
  const { x, y, w, h } = region
  if (![x, y, w, h].every(Number.isInteger)) {
    throw new RangeError(`render: region은 정수여야 합니다 (x ${x}, y ${y}, w ${w}, h ${h})`)
  }
  if (x < 0 || y < 0) throw new RangeError(`render: region이 페이지 밖에서 시작합니다 (x ${x}, y ${y})`)
  assertSide(w, 'region 가로')
  assertSide(h, 'region 세로')
  return { x, y, w, h }
}

/**
 * 그릴 캔버스 크기와 pdf.js에 넘길 viewport를 정한다. 맞지 않으면 RangeError.
 * widthPx: 그 방향으로 놓은 페이지 전체의 가로(기기 px, 소수 가능). box: 잘라 그릴 부분 또는 null.
 */
function planRender(page, widthPx, userRotation, box) {
  const rotation = (page.rotate + userRotation) % 360 // rotation 인자는 "더하기"가 아니라 "최종 값"이다
  const unit = page.getViewport({ scale: 1, rotation })
  const scale = widthPx / unit.width // 반올림하지 않는다
  const pageW = Math.ceil(widthPx - SIZE_EPSILON)
  const pageH = Math.ceil(unit.height * scale - SIZE_EPSILON)
  if (!box) {
    assertSide(pageW, '가로')
    assertSide(pageH, '세로')
    return { width: pageW, height: pageH, viewport: page.getViewport({ scale, rotation }) }
  }
  if (box.x + box.w > pageW || box.y + box.h > pageH) {
    throw new RangeError(
      `render: region(${box.x}, ${box.y}, ${box.w}×${box.h})이 페이지(${pageW}×${pageH}) 밖으로 나갑니다`,
    )
  }
  // 캔버스 크기가 잘라 그릴 크기를 정하고, viewport는 페이지를 그만큼 왼쪽·위로 민다
  const viewport = page.getViewport({ scale, rotation, offsetX: -box.x, offsetY: -box.y })
  return { width: box.w, height: box.h, viewport }
}

/**
 * PDF 파일을 연다. blob은 File 또는 Blob. 열 때마다 새 버퍼를 읽는다(pdf.js가 버퍼를 가져가 버리므로).
 * 열지 못하면 사용자에게 보여 줄 한국어 message를 가진 Error로 거절한다(원래 오류는 cause, 종류는 code).
 * signal이 중단되면 열던 것을 닫고 AbortError로 거절한다. 문서를 돌려준 뒤의 중단은 아무 일도 하지 않는다.
 * @param {Blob} blob
 * @param {{ onProgress?: (progress: { loaded: number, total: number }) => void, signal?: AbortSignal }} [options]
 * @returns {Promise<PdfDoc>}
 */
export async function openPdfDocument(blob, { onProgress, signal } = {}) {
  if (typeof blob?.arrayBuffer !== 'function') {
    throw new TypeError('openPdfDocument: File 또는 Blob을 넘겨야 합니다')
  }
  if (signal?.aborted) throw abortError()

  // 중단되면 기다리던 일을 바로 끝내는 약속 (읽기와 열기 모두 이것과 경주시킨다)
  let stop = noop
  const whenAborted = new Promise((_, reject) => {
    stop = () => reject(abortError())
  })
  whenAborted.catch(noop)
  signal?.addEventListener('abort', stop, { once: true })

  let loadingTask = null
  let stage = 'read'
  try {
    const buffer = await Promise.race([blob.arrayBuffer(), whenAborted])
    stage = 'open'
    loadingTask = getDocument({
      data: new Uint8Array(buffer),
      cMapUrl: `${ASSETS}cmaps/`, // 글꼴이 박혀 있지 않은 한글 PDF: 없으면 글자가 통째로 빠진다
      cMapPacked: true,
      standardFontDataUrl: `${ASSETS}standard_fonts/`,
      wasmUrl: `${ASSETS}wasm/`, // 흑백 스캔본(JBIG2·CCITT), JPEG 2000
      iccUrl: `${ASSETS}iccs/`,
      enableHWA: PDF.enableHWA, // GPU 캔버스에 그린다. 없으면 처음 붙일 때 15~170ms가 걸린다
    })
    if (typeof onProgress === 'function') {
      loadingTask.onProgress = ({ loaded, total }) => {
        if (signal?.aborted) return
        try {
          onProgress({ loaded, total })
        } catch (error) {
          reportLater(error)
        }
      }
    }
    const pdf = await Promise.race([loadingTask.promise, whenAborted])
    if (signal?.aborted) throw abortError() // 다 열린 바로 그 순간에 중단됐다: 내주지 않고 닫는다
    const doc = createPdfDoc(loadingTask, pdf)
    loadingTask = null // 이제부터는 받은 쪽이 doc.destroy()로 닫는다
    return doc
  } catch (error) {
    // 여기까지 왔으면 문서를 내주지 못한 것이다. 워커와 메모리가 남지 않게 닫는다.
    loadingTask?.destroy().catch(noop)
    if (signal?.aborted) throw abortError()
    throw openError(stage === 'read' ? 'read' : openErrorCode(error), error)
  } finally {
    signal?.removeEventListener('abort', stop)
  }
}

/**
 * @typedef {Object} PdfRenderHandle
 * @property {Promise<HTMLCanvasElement>} promise 다 그린 캔버스(받은 쪽이 주인). 취소되면 isRenderCancelled인 오류로 거절
 * @property {() => void} cancel 그만둔다. 끝난 뒤에 부르면 아무 일도 하지 않는다
 * @property {(paused: boolean) => void} setPaused true면 조각 사이에서 멈춰 있고, false면 이어서 그린다
 */

/**
 * @typedef {Object} PdfDoc
 * @property {number} pageCount
 * @property {string} fingerprint 파일마다 같은 값이 나오는 표식
 * @property {(index: number) => Promise<{ width: number, height: number }>} pageSize
 *   pt 단위. 페이지 자체 회전(/Rotate)과 userUnit이 이미 반영된 크기. index는 0부터
 * @property {(index: number, options: { widthPx: number, userRotation?: number, region?: { x: number, y: number, w: number, h: number } | null }) => PdfRenderHandle} render
 * @property {(index: number) => void} cleanup 그 페이지의 해석된 그림을 메모리에서 내린다. 그리는 중이면 끝난 뒤에
 * @property {() => Promise<void>} cleanupAll 모든 페이지와 글꼴. 그리는 것이 없을 때만 실제로 한다(있으면 끝난 뒤)
 * @property {() => Promise<void>} destroy 진행 중인 그리기를 취소하고 워커를 끝낸다
 */

/** @returns {PdfDoc} */
function createPdfDoc(loadingTask, pdf) {
  const pageCount = pdf.numPages
  const pages = new Map() // index → 불러온 페이지 (pdf.js의 PDFPageProxy)
  const pagePromises = new Map()
  const sizePromises = new Map()
  const renders = new Set() // 아직 끝나지 않은 그리기 (기다리는 것 + 그리는 중인 것)
  let cleaning = null // cleanupAll이 도는 동안의 약속. 이동안 새 그리기는 시작을 미룬다
  let destroyed = false
  let destroying = null

  const isPageIndex = (index) => Number.isInteger(index) && index >= 0 && index < pageCount
  const badIndex = (index) => new RangeError(`PDF: ${index}번 페이지는 없습니다 (0 ~ ${pageCount - 1})`)

  function loadPage(index) {
    let promise = pagePromises.get(index)
    if (!promise) {
      promise = pdf.getPage(index + 1).then((page) => {
        pages.set(index, page)
        return page
      })
      pagePromises.set(index, promise)
      promise.catch(() => pagePromises.delete(index)) // 실패는 기억하지 않는다
    }
    return promise
  }

  function pageSize(index) {
    if (destroyed) return Promise.reject(closedError())
    if (!isPageIndex(index)) return Promise.reject(badIndex(index))
    let promise = sizePromises.get(index)
    if (!promise) {
      promise = loadPage(index).then(
        (page) => {
          const unit = page.getViewport({ scale: 1 }) // 페이지 자체 회전과 userUnit이 들어간 크기
          return Object.freeze({ width: unit.width, height: unit.height })
        },
        (error) => {
          sizePromises.delete(index)
          throw destroyed ? closedError() : error
        },
      )
      sizePromises.set(index, promise)
    }
    return promise
  }

  function render(index, { widthPx, userRotation = 0, region = null } = {}) {
    if (destroyed) {
      const promise = Promise.reject(cancelError(Number.isInteger(index) ? index : 0))
      promise.catch(noop)
      return { promise, cancel: noop, setPaused: noop }
    }
    if (!isPageIndex(index)) throw badIndex(index)
    if (!(Number.isFinite(widthPx) && widthPx > 0)) {
      throw new RangeError(`render: widthPx(${widthPx})는 0보다 큰 수여야 합니다`)
    }
    const rotation = normalizeRotation(userRotation)
    const box = region == null ? null : normalizeRegion(region)
    // 가로는 페이지를 불러오기 전에도 확인할 수 있다
    const pageW = Math.ceil(widthPx - SIZE_EPSILON)
    if (!box) assertSide(pageW, '가로')
    else if (box.x + box.w > pageW) {
      throw new RangeError(`render: region(x ${box.x}, w ${box.w})이 페이지 가로(${pageW}) 밖으로 나갑니다`)
    }
    // 세로는 페이지 크기를 알아야 한다. 이미 불러온 페이지면 지금 확인하고(바로 오류), 아니면 불러온 뒤에 확인한다(거절).
    const known = pages.get(index)
    let plan = known ? planRender(known, widthPx, rotation, box) : null

    let state = 'waiting' // 'waiting' → 'drawing' → 'done' | 'cancelled' | 'failed'
    let paused = false
    let held = null // 멈춰 있는 동안 붙잡아 둔 pdf.js의 "다음 조각 그리기"
    let task = null
    let canvas = null
    let settle = null
    const promise = new Promise((resolve, reject) => {
      settle = { resolve, reject }
    })
    const entry = { promise, drawing: false, cancel }

    function finish(next) {
      state = next
      entry.drawing = false
      held = null
      renders.delete(entry)
    }
    function releaseCanvas() {
      if (!canvas) return
      canvas.width = 0
      canvas.height = 0
      canvas = null
    }
    function fail(error) {
      if (state !== 'waiting' && state !== 'drawing') return
      finish('failed')
      releaseCanvas()
      if (isRenderCancelled(error)) promise.catch(noop) // 취소는 받는 쪽이 꼭 처리하지 않아도 된다
      settle.reject(error)
    }
    function cancel() {
      if (state !== 'waiting' && state !== 'drawing') return
      finish('cancelled')
      try {
        task?.cancel()
      } catch {
        // 이미 끝난 그리기를 취소하다 난 오류는 볼 것이 없다
      }
      releaseCanvas()
      promise.catch(noop)
      settle.reject(cancelError(index))
    }
    function setPaused(value) {
      paused = Boolean(value)
      if (paused || !held) return
      const go = held
      held = null
      go()
    }
    async function run() {
      try {
        const page = await loadPage(index)
        while (cleaning && state === 'waiting') await cleaning
        if (state !== 'waiting') return
        plan ||= planRender(page, widthPx, rotation, box)
        // 언제나 새 캔버스. getContext는 pdf.js가 부르게 둔다(enableHWA면 { alpha: false, willReadFrequently: false }).
        canvas = document.createElement('canvas')
        canvas.width = plan.width
        canvas.height = plan.height
        task = page.render({ canvas, viewport: plan.viewport })
        state = 'drawing'
        entry.drawing = true
        // pdf.js는 조각(약 15ms)을 그리기 전마다 이것을 부른다. go를 붙잡아 두면 그 자리에서 멈춘다.
        // 첫 조각 전에도 부르므로, 시작하기 전에 걸어 둔 멈춤도 듣는다.
        task.onContinue = (go) => {
          if (state !== 'drawing') return
          if (paused) held = go
          else go()
        }
        await task.promise
        if (state !== 'drawing') return
        const done = canvas
        canvas = null // 이제 받은 쪽의 것
        finish('done')
        settle.resolve(done)
      } catch (error) {
        // 문서가 닫혀서 죽은 그리기는 pdf.js가 TypeError로 알려 주기도 한다. 모두 "취소"로 바꾼다.
        fail(destroyed || isRenderCancelled(error) ? cancelError(index) : error)
      }
    }

    renders.add(entry)
    run()
    return { promise, cancel, setPaused }
  }

  function cleanup(index) {
    if (destroyed) return
    // 그리는 중이면 pdf.js가 false를 돌려주고 그리기가 끝날 때 스스로 내린다.
    // (그 사이에 같은 페이지를 다시 그리기 시작하면 내리지 않는다. 다시 쓸 페이지이기 때문이다.)
    pages.get(index)?.cleanup()
  }

  async function runCleanupAll() {
    try {
      // ① 그리고 있는 것이 끝나기를 기다린다. 그리는 도중에 문서 전체를 비우면 그림이 빠진 채 그려질 수 있다.
      for (;;) {
        const busy = [...renders].filter((entry) => entry.drawing)
        if (!busy.length) break
        await Promise.allSettled(busy.map((entry) => entry.promise))
      }
      // ② 페이지마다 내린다. 취소된 그리기는 pdf.js가 0.1초쯤 뒤에야 뒷정리를 끝내므로 그때까지 기다린다.
      const busyPages = new Set(pages.values())
      for (let tries = 0; tries < CLEANUP_POLL_TRIES && !destroyed; tries += 1) {
        for (const page of busyPages) {
          if (page.cleanup()) busyPages.delete(page)
        }
        if (!busyPages.size) break
        await sleep(CLEANUP_POLL_MS)
      }
      // ③ 글꼴과 워커 쪽에 남은 것까지 비운다 (모든 페이지가 쉬고 있을 때만 안전하다)
      if (!busyPages.size && !destroyed) await pdf.cleanup()
    } catch {
      // 비우지 못해도 다음 그리기는 된다. 조금 덜 비워졌을 뿐이다.
    }
  }

  function cleanupAll() {
    if (destroyed) return Promise.resolve()
    cleaning ||= runCleanupAll().finally(() => {
      cleaning = null
    })
    return cleaning
  }

  function destroy() {
    if (!destroying) {
      destroyed = true
      for (const entry of [...renders]) entry.cancel() // 기다리던 쪽은 모두 취소 오류를 받는다
      destroying = loadingTask.destroy().catch(noop)
    }
    return destroying
  }

  return Object.freeze({
    pageCount,
    fingerprint: String(pdf.fingerprints?.[0] ?? ''),
    pageSize,
    render,
    cleanup,
    cleanupAll,
    destroy,
  })
}
