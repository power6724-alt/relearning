// PDF 모듈 시험 화면의 스크립트. tests/e2e/pdf.mjs 가 page.evaluate 안에서 window.T 를 쓴다.
//   T.isPdfSupported                      — 언제나 있다 (가벼운 파일)
//   T.openPdfDocument, T.isRenderCancelled — pdfDoc.js (주소에 ?mode=support 를 붙이면 불러오지 않는다)
//   T.createPageImages, T.config          — pageImages.js, config.js
//   T.pixels / T.px / T.maxDiff ...       — 시험용 캔버스의 픽셀을 읽는 도구
import { isPdfSupported } from '/src/board/pdf/pdfSupport.js'

const mode = new URLSearchParams(location.search).get('mode')
const logEl = document.querySelector('#log')
const log = (text) => {
  logEl.textContent += `${text}\n`
}

const T = { isPdfSupported, ready: false, errors: [] }
window.T = T

// ── 픽셀 읽기 ──────────────────────────────────────────────────────────────
// 시험할 캔버스(pdf.js가 만든 GPU 캔버스)에서 직접 읽지 않고, 읽기 전용 캔버스에 옮겨 그린 뒤 읽는다.
// 판서 화면의 캔버스에서는 getImageData를 부르지 않는다는 규칙을 시험 화면에서도 지키기 위해서다.
const scratch = document.createElement('canvas')
const scratchCtx = scratch.getContext('2d', { willReadFrequently: true })

/** 캔버스의 (x, y, w, h) 부분을 RGBA 바이트로 */
T.pixels = (canvas, x = 0, y = 0, w = canvas.width - x, h = canvas.height - y) => {
  if (scratch.width < w) scratch.width = w
  if (scratch.height < h) scratch.height = h
  scratchCtx.clearRect(0, 0, w, h)
  scratchCtx.drawImage(canvas, x, y, w, h, 0, 0, w, h)
  return scratchCtx.getImageData(0, 0, w, h).data
}

/** 한 점의 색 [r, g, b, a] */
T.px = (canvas, x, y) => Array.from(T.pixels(canvas, Math.floor(x), Math.floor(y), 1, 1))

/** 두 픽셀 묶음을 견준다: 가장 큰 채널 차이와, 조금이라도 다른 픽셀 수 */
T.maxDiff = (a, b) => {
  if (a.length !== b.length) return { max: 255, different: -1, pixels: a.length / 4, sameLength: false }
  let max = 0
  let different = 0
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]))
    if (d > 0) different += 1
    if (d > max) max = d
  }
  return { max, different, pixels: a.length / 4, sameLength: true }
}

/** 픽셀 묶음의 간단한 지문 (같은 그림인지 숫자 하나로 견줄 때) */
T.hash = (data) => {
  let h = 2166136261
  for (let i = 0; i < data.length; i += 1) h = Math.imul(h ^ data[i], 16777619)
  return (h >>> 0).toString(16)
}

/** 네 귀퉁이에서 inset만큼 들어온 곳과 한가운데의 색 */
T.corners = (canvas, inset) => ({
  tl: T.px(canvas, inset, inset),
  tr: T.px(canvas, canvas.width - 1 - inset, inset),
  bl: T.px(canvas, inset, canvas.height - 1 - inset),
  br: T.px(canvas, canvas.width - 1 - inset, canvas.height - 1 - inset),
  center: T.px(canvas, canvas.width / 2, canvas.height / 2),
})

// ── 시간과 조각 세기 ───────────────────────────────────────────────────────
// pdf.js는 그림을 조각(약 15ms)으로 나눠 그리고, 조각마다 window.requestAnimationFrame을 부른다.
// 그 횟수(T.chunks)를 세면 "멈춰 있는 동안 정말 한 조각도 안 그렸는지"를 숫자로 확인할 수 있다.
// 이 화면 자신은 원래 함수(nativeFrame)를 쓰므로 세지 않는다.
const nativeFrame = window.requestAnimationFrame.bind(window)
T.chunks = 0
window.requestAnimationFrame = (callback) => {
  T.chunks += 1
  return nativeFrame(callback)
}

// pdf.js는 문서마다 워커를 하나 만든다. 만든 횟수를 세어 "지금 문서를 여는 중"인 때를 알아낸다(여는 도중 중단 시험).
const NativeWorker = window.Worker
T.workersCreated = 0
if (NativeWorker) {
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args)
      T.workersCreated += 1
    }
  }
}

T.blob = (bytes) => new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })
T.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
T.frame = () => new Promise((resolve) => nativeFrame(resolve))
T.file = () => document.querySelector('#file').files[0] || null

/** test()가 참이 될 때까지 프레임마다 본다. 시간이 다 되면 false */
T.waitFor = async (test, timeoutMs = 10000) => {
  const start = performance.now()
  while (!test()) {
    if (performance.now() - start > timeoutMs) return false
    await T.frame()
  }
  return true
}

/** fn이 도는 동안 화면이 가장 오래 멈춘 시간(프레임 사이 간격의 최댓값, ms)과 걸린 시간 */
T.withFrameGaps = async (fn) => {
  let running = true
  let last = performance.now()
  let maxGap = 0
  const tick = (now) => {
    maxGap = Math.max(maxGap, now - last)
    last = now
    if (running) nativeFrame(tick)
  }
  nativeFrame(tick)
  const start = performance.now()
  try {
    const value = await fn()
    return { value, ms: performance.now() - start, maxGap }
  } finally {
    running = false
  }
}

/** 시험 사이에 값을 넘겨 두는 곳 (문서, 캔버스 등) */
T.keep = {}

// ── 시험용 PDF 만들기 (큰 것은 브라우저 안에서 만든다. 몇 MB를 시험 스크립트에서 넘기지 않으려고) ──

/**
 * 아주 단순한 PDF를 만든다. pages: [{ width, height, stream }] (stream = 페이지 내용 명령).
 * locked: true면 "암호가 걸린 PDF"처럼 보이게 한다(암호 확인 값이 엉터리라 어떤 암호로도 열리지 않는다).
 * 돌려주는 값: Uint8Array
 */
T.buildPdf = (pages, { locked = false } = {}) => {
  const objects = []
  const add = (body) => {
    objects.push(body)
    return objects.length // 객체 번호 (1부터)
  }
  const catalogId = add('')
  const pagesId = add('')
  const kids = []
  for (const page of pages) {
    const contentId = add(`<< /Length ${page.stream.length} >>\nstream\n${page.stream}\nendstream`)
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Contents ${contentId} 0 R /Resources << >> >>`,
      ),
    )
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((id) => `${id} 0 R`).join(' ')}] >>`
  let extra = ''
  if (locked) {
    const encryptId = add(`<< /Filter /Standard /V 1 /R 2 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> /P -44 >>`)
    extra = ` /Encrypt ${encryptId} 0 R /ID [<${'01'.repeat(16)}> <${'01'.repeat(16)}>]`
  }
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R${extra} >>\nstartxref\n${xref}\n%%EOF\n`
  return Uint8Array.from(out, (ch) => ch.charCodeAt(0))
}

/** 작은 색 네모 count개로 된 페이지 내용. 그리는 데 여러 조각이 걸리는 "무거운 페이지"를 만들 때 쓴다 (늘 같은 그림) */
T.heavyStream = (count, width, height) => {
  let seed = 12345
  const rand = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return seed / 4294967296
  }
  const parts = [`1 1 1 rg 0 0 ${width} ${height} re f`]
  for (let i = 0; i < count; i += 1) {
    const x = (rand() * (width - 20)).toFixed(1)
    const y = (rand() * (height - 20)).toFixed(1)
    const color = `${rand().toFixed(2)} ${rand().toFixed(2)} ${rand().toFixed(2)}`
    parts.push(`${color} rg ${x} ${y} ${(4 + rand() * 16).toFixed(1)} ${(4 + rand() * 16).toFixed(1)} re f`)
  }
  return parts.join('\n')
}

/** 약속이 어떻게 끝났는지를 값으로 (시험 스크립트로 넘기기 쉽게) */
T.outcome = (promise) =>
  promise.then(
    (value) => ({ ok: true, value }),
    (error) => ({
      ok: false,
      name: error?.name,
      message: String(error?.message ?? error),
      code: error?.code,
      causeName: error?.cause?.name,
      isDomException: error instanceof DOMException,
      cancelled: T.isRenderCancelled ? T.isRenderCancelled(error) : undefined,
    }),
  )

/** 약속이 ms 안에 끝나는지 ('pending'이면 아직 안 끝남) */
T.settledWithin = (promise, ms) =>
  Promise.race([promise.then(() => 'fulfilled', () => 'rejected'), T.sleep(ms).then(() => 'pending')])

// ── 모듈 불러오기 ──────────────────────────────────────────────────────────
// 하나가 아직 없거나 고장 나 있어도 나머지는 시험할 수 있게 따로따로 불러온다.
async function load(name, path) {
  try {
    Object.assign(T, await import(/* @vite-ignore */ path))
  } catch (error) {
    T.errors.push(`${name}: ${error?.message ?? error}`)
    log(`불러오지 못함 — ${name}: ${error?.message ?? error}`)
  }
}

if (mode !== 'support') {
  await load('pdfDoc.js', '/src/board/pdf/pdfDoc.js')
  await load('pageImages.js', '/src/board/pdf/pageImages.js')
  try {
    T.config = await import('/src/board/config.js')
  } catch (error) {
    T.errors.push(`config.js: ${error?.message ?? error}`)
  }
}

// ── 손으로 해 보기: 파일을 고르면 1쪽을 그려 보여 준다 ─────────────────────
let shown = null
document.querySelector('#file').addEventListener('change', async (event) => {
  if (window.__driven || !T.openPdfDocument) return // 시험 스크립트가 쓰는 중이면 끼어들지 않는다
  const file = event.target.files[0]
  if (!file) return
  const stage = document.querySelector('#stage')
  const previous = shown
  shown = null
  previous?.destroy()
  for (const old of stage.querySelectorAll('canvas')) old.width = old.height = 0
  stage.replaceChildren()
  try {
    const t0 = performance.now()
    const doc = await T.openPdfDocument(file)
    shown = doc
    const size = await doc.pageSize(0)
    const t1 = performance.now()
    const canvas = await doc.render(0, { widthPx: 1200 }).promise
    stage.append(canvas)
    log(
      `${file.name}: ${doc.pageCount}쪽, 1쪽 ${size.width}×${size.height}pt, 열기 ${Math.round(t1 - t0)}ms, 그리기 ${Math.round(performance.now() - t1)}ms`,
    )
  } catch (error) {
    log(`${file.name}: ${error?.message ?? error}`)
  }
})

log(`isPdfSupported() = ${isPdfSupported()}`)
T.ready = true
