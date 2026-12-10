// 그리기 모듈(boardRenderer.js) 시험 화면의 스크립트. tests/e2e/render.mjs 가 window.__t 를 쓴다.
//
// 여기 있는 것은 "아주 작은 가짜 엔진"이다: 선 목록, 보기, 페이지를 들고 렌더러에 알려 준다.
// 기준 그림(drawReference)은 렌더러와 따로 짠 코드로, 캐시 없이 같은 장면을 지금 보기 그대로 바로 그린다.
//   주소에 ?slice=60 을 붙이면 나눠 그리기의 한 프레임 몫을 60으로 고정한다(다시 그리기를 일부러 느리게).
import * as config from '/src/board/config.js'
import { createStroke, buildStrokePath, strokeAlpha, strokeCssColor, quantizePressure } from '/src/board/ink/stroke.js'
import { layoutPage, BOARD_RECT } from '/src/board/view/layout.js'
import { fitRect, fitPadding, clampView, zoomAround } from '/src/board/view/viewport.js'
import { createPageImages } from '/src/board/pdf/pageImages.js'
import { createBoardRenderer } from '/src/board/render/boardRenderer.js'

const { BOARD_W, BOARD_H, GRID, GRID_W, GRID_H, COLORS, DOTS, CARD, PDF, PEN_COLORS, PEN_WIDTHS, HIGHLIGHTER_WIDTHS } = config
const params = new URLSearchParams(location.search)
const sliceOverride = Number(params.get('slice')) || 0
if (sliceOverride) config.RENDER.slicePoints = { start: sliceOverride, min: sliceOverride, max: sliceOverride }

const stageEl = document.querySelector('#stage')
const mainCanvas = document.querySelector('#main')
const liveCanvas = document.querySelector('#live')
const overlayEl = document.querySelector('#overlay')
const refCanvas = document.querySelector('#ref')

// ── 가짜 엔진의 상태 ───────────────────────────────────────────────────────
let strokes = [] // ID순. 바뀔 때마다 새 배열
let view = { s: 1, tx: 0, ty: 0 }
let autoFit = true
let page = { kind: 'whiteboard', pageIndex: 0, userRotation: 0, layout: null }
let live = [] // [{ id, shape }]
let pdfDoc = null
let pageSizes = []
let nextId = 0
const frameCosts = [] // 렌더러의 프레임 하나에 든 스크립트 시간 (ms)
const snapped = []

const idOf = (n) => `s${String(n).padStart(7, '0')}`
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
async function frames(n = 2) {
  for (let i = 0; i < n; i += 1) await nextFrame()
}

const pageImages = createPageImages({ onUpdate: () => renderer.invalidate() })
const renderer = createBoardRenderer({
  stageEl,
  mainCanvas,
  liveCanvas,
  overlayEl,
  pageImages,
  getStrokes: () => strokes,
  raf: (fn) =>
    requestAnimationFrame((t) => {
      const t0 = performance.now()
      fn(t)
      frameCosts.push(performance.now() - t0)
    }),
})
const stageSize = () => ({ w: renderer.stage.w, h: renderer.stage.h })
const fitTarget = () => (page.layout ? page.layout.card : BOARD_RECT)

function applyView(next) {
  view = clampView(next, stageSize())
  renderer.setView(view)
  return view
}
function fit() {
  autoFit = true
  return applyView(fitRect(stageSize(), fitTarget(), fitPadding('right')))
}
renderer.onStageChange((stage, old) => {
  if (autoFit || !(old.w > 0)) fit()
  else applyView(view)
})
renderer.onViewSnapped((v) => {
  snapped.push(v)
  view = v
  renderer.setView(v) // 엔진이 받아들인 보기를 돌려줘도 다시 "바뀐 것"으로 치면 안 된다
})

// 렌더러보다 뒤에 만든 ResizeObserver: 렌더러의 콜백 바로 다음, 화면을 칠하기 전에 불린다.
// 그 순간 main이 이미 칠해져 있는지 본다(크기를 바꾼 직후의 빈 화면을 잡아낸다).
const probe = document.createElement('canvas')
probe.width = 4
probe.height = 4
const probeCtx = probe.getContext('2d', { willReadFrequently: true })
const resizeLog = []
new ResizeObserver(() => {
  // main에서 직접 읽지 않고, 읽기용 캔버스에 옮겨 그린 뒤 읽는다
  const read = (x, y) => {
    probeCtx.drawImage(mainCanvas, x, y, 1, 1, 0, 0, 1, 1)
    return Array.from(probeCtx.getImageData(0, 0, 1, 1).data.slice(0, 3))
  }
  const w = mainCanvas.width
  const h = mainCanvas.height
  resizeLog.push({ w, h, corner: read(2, 2), center: read(w >> 1, h >> 1), far: read(w - 3, h - 3) })
}).observe(stageEl)

// ── 선 만들기 (씨앗이 있는 가짜 난수) ──────────────────────────────────────
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const clampInt = (v, max) => Math.max(0, Math.min(max, Math.round(v)))

/** 손글씨 비슷한 선 하나 (조절점 8~40개, 부드럽게 휘는 길) */
function randomStroke(rand, id, { kind = rand() < 0.2 ? 'h' : 'p', area = null } = {}) {
  const box = area ?? { x: 60, y: 60, w: BOARD_W - 120, h: BOARD_H - 120 }
  const n = 8 + Math.floor(rand() * 33)
  const widths = kind === 'h' ? HIGHLIGHTER_WIDTHS : PEN_WIDTHS
  const style = {
    kind,
    color: parseInt(PEN_COLORS[Math.floor(rand() * 7)].slice(1), 16),
    width: Math.round(widths[Math.floor(rand() * widths.length)] * GRID),
    dash: rand() < 0.15 ? 1 + Math.floor(rand() * 2) : 0,
    pressure: kind === 'p' && rand() < 0.7,
  }
  let x = box.x + rand() * box.w
  let y = box.y + rand() * box.h
  let angle = rand() * Math.PI * 2
  const step = 3 + rand() * 9
  const pts = []
  for (let i = 0; i < n; i += 1) {
    pts.push(clampInt(x * GRID, GRID_W), clampInt(y * GRID, GRID_H), quantizePressure(0.2 + rand() * 0.5, style.pressure))
    angle += (rand() - 0.5) * 1.4
    x += Math.cos(angle) * step
    y += Math.sin(angle) * step
  }
  return createStroke(id, style, pts, n)
}

/** 점들을 그대로 잇는 선 (bu 좌표). spec = { kind, color '#RRGGBB', width bu, dash, points: [[x, y], ...] } */
function strokeFromSpec(spec, id) {
  const style = {
    kind: spec.kind ?? 'p',
    color: parseInt((spec.color ?? '#2E3542').slice(1), 16),
    width: Math.round((spec.width ?? 4) * GRID),
    dash: spec.dash ?? 0,
    pressure: false,
  }
  const pts = []
  for (const [x, y] of spec.points) pts.push(clampInt(x * GRID, GRID_W), clampInt(y * GRID, GRID_H), 0.5)
  return createStroke(id, style, pts, spec.points.length)
}

// ── 기준 그림 ──────────────────────────────────────────────────────────────
// 기준 그림 캔버스는 화면보다 사방으로 REF_MARGIN(기기 px)만큼 크게 만들어, 화면 가장자리가 캔버스 가장자리가 되지 않게 한다
// (GPU는 캔버스 가장자리에 걸친 도형의 맨 끝 줄을 조금 다르게 칠한다. 렌더러의 캐시도 화면보다 크다).
const REF_MARGIN = 64
async function drawReference() {
  const dpr = renderer.stage.dpr
  const W = mainCanvas.width + REF_MARGIN * 2
  const H = mainCanvas.height + REF_MARGIN * 2
  refCanvas.width = W
  refCanvas.height = H
  refCanvas.style.left = `${-REF_MARGIN / dpr}px`
  refCanvas.style.top = `${-REF_MARGIN / dpr}px`
  refCanvas.style.width = `${W / dpr}px`
  refCanvas.style.height = `${H / dpr}px`
  const ctx = refCanvas.getContext('2d', { alpha: false })
  const S = view.s * dpr
  const tx = view.tx * dpr + REF_MARGIN
  const ty = view.ty * dpr + REF_MARGIN
  const lw = Math.max(1, Math.round(dpr))
  ctx.fillStyle = COLORS.outside
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = COLORS.board
  ctx.fillRect(tx, ty, BOARD_W * S, BOARD_H * S)
  ctx.fillStyle = COLORS.dot
  const first = (DOTS.step - DOTS.size) / 2
  for (let y = first; y < BOARD_H; y += DOTS.step) {
    for (let x = first; x < BOARD_W; x += DOTS.step) ctx.fillRect(tx + x * S, ty + y * S, DOTS.size * S, DOTS.size * S)
  }
  ctx.strokeStyle = COLORS.boardBorder
  ctx.lineWidth = lw
  ctx.strokeRect(tx + lw / 2, ty + lw / 2, BOARD_W * S - lw, BOARD_H * S - lw)

  if (page.kind === 'pdf' && page.layout) {
    const { card, image } = page.layout
    ctx.beginPath()
    ctx.roundRect(tx + card.x * S, ty + card.y * S, card.w * S, card.h * S, CARD.radius * S)
    ctx.fillStyle = COLORS.paper
    ctx.fill()
    ctx.beginPath()
    ctx.roundRect(tx + card.x * S + lw / 2, ty + card.y * S + lw / 2, card.w * S - lw, card.h * S - lw, CARD.radius * S - lw / 2)
    ctx.strokeStyle = COLORS.cardBorder
    ctx.stroke()
    // 페이지: 보이는 부분을 pdf.js로 바로 그린다 (렌더러의 캐시를 거치지 않는다)
    const scale = Math.min(S, PDF.maxDetailPagePx / Math.max(image.w, image.h))
    const g = S / scale
    const pageW = Math.ceil(image.w * scale - 1e-6)
    const pageH = Math.ceil(image.h * scale - 1e-6)
    const ix = tx + image.x * S
    const iy = ty + image.y * S
    const lim = (v, max) => Math.max(0, Math.min(max, v))
    const x0 = lim(Math.floor((0 - ix) / g) - 2, pageW)
    const y0 = lim(Math.floor((0 - iy) / g) - 2, pageH)
    const x1 = lim(Math.ceil((W - ix) / g) + 2, pageW)
    const y1 = lim(Math.ceil((H - iy) / g) + 2, pageH)
    if (x1 > x0 && y1 > y0) {
      const canvas = await pdfDoc.render(page.pageIndex, {
        widthPx: image.w * scale,
        userRotation: page.userRotation,
        region: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
      }).promise
      if (Math.abs(g - 1) < 1e-9) {
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(canvas, Math.round(ix + x0), Math.round(iy + y0))
        ctx.imageSmoothingEnabled = true
      } else {
        ctx.drawImage(canvas, ix + x0 * g, iy + y0 * g, canvas.width * g, canvas.height * g)
      }
      canvas.width = 0
      canvas.height = 0
    }
  }

  // 필기: 캐시 없이 지금 보기로 바로 (판 안으로 자른다)
  ctx.save()
  ctx.beginPath()
  ctx.rect(tx, ty, BOARD_W * S, BOARD_H * S)
  ctx.clip()
  ctx.setTransform(S / GRID, 0, 0, S / GRID, tx, ty)
  for (const item of [...strokes, ...live.map((entry) => entry.shape)]) {
    ctx.globalAlpha = strokeAlpha(item)
    ctx.fillStyle = strokeCssColor(item)
    ctx.fill(buildStrokePath(item, new Path2D()))
  }
  ctx.restore()
}

// ── 시험이 부르는 것 ───────────────────────────────────────────────────────
const T = {
  ready: false,
  r: renderer,
  pageImages,
  config,
  frames,
  frameCosts,
  resizeLog,
  snapped,
  sliceOverride,
  view: () => ({ ...view }),
  strokeCount: () => strokes.length,
  strokeIds: () => strokes.map((s) => s.id),
  stats: () => ({ ...renderer.stats(), images: pageImages.stats() }),
  overlay: () => ({ transform: overlayEl.style.transform, inv: overlayEl.style.getPropertyValue('--inv') }),

  setStageSize(w, h) {
    stageEl.style.width = `${w}px`
    stageEl.style.height = `${h}px`
  },
  fit,
  /** 화면 가운데(또는 anchor)를 기준으로 배율을 s로 */
  zoomTo(s, anchor = null) {
    autoFit = false
    const stage = stageSize()
    return applyView(zoomAround(view, s, anchor ?? { x: stage.w / 2, y: stage.h / 2 }, stage))
  },
  pan(dx, dy) {
    autoFit = false
    return applyView({ s: view.s, tx: view.tx + dx, ty: view.ty + dy })
  },
  /** 판의 점(bu)이 화면 가운데에 오게 */
  centerOn(x, y) {
    autoFit = false
    const stage = stageSize()
    return applyView({ s: view.s, tx: stage.w / 2 - x * view.s, ty: stage.h / 2 - y * view.s })
  },

  /** 선 목록을 통째로 바꾼다 (페이지 넘김과 같은 길) */
  seed(count, seed = 1, options = {}) {
    const rand = rng(seed)
    strokes = Array.from({ length: count }, () => randomStroke(rand, idOf((nextId += 1)), options))
    renderer.resetInk()
    return strokes.length
  },
  resetInk: () => renderer.resetInk(),
  addRandom(seed, options = {}) {
    const stroke = randomStroke(rng(seed), idOf((nextId += 1)), options)
    strokes = [...strokes, stroke]
    renderer.inkChanged({ added: [stroke], removed: [] })
    return stroke.id
  },
  addSpec(spec, { keep = false } = {}) {
    const stroke = strokeFromSpec(spec, idOf((nextId += 1)))
    strokes = [...strokes, stroke]
    if (keep) renderer.keepOnLive(stroke)
    renderer.inkChanged({ added: [stroke], removed: [] })
    return stroke.id
  },
  /** index번째 선을 지운다. 지운 선은 T.removed에 남는다(되돌리기 시험용) */
  removeAt(index) {
    const stroke = strokes[index]
    if (!stroke) return null
    strokes = strokes.filter((s) => s !== stroke)
    T.removed.push(stroke)
    renderer.inkChanged({ added: [], removed: [stroke] })
    return stroke.id
  },
  removed: [],
  /** 지웠던 선을 같은 ID로 다시 넣는다 (되돌리기: 목록의 사이에 끼어든다) */
  restore(id) {
    const at = T.removed.findIndex((s) => s.id === id)
    if (at < 0) return false
    const [stroke] = T.removed.splice(at, 1)
    strokes = [...strokes, stroke].sort(byId)
    renderer.inkChanged({ added: [stroke], removed: [] })
    return true
  },
  /** 쓰는 중인 선들 */
  setLive(specs) {
    live = specs.map((spec, i) => {
      const s = strokeFromSpec(spec, `live${i}`)
      return { id: `live${i}`, shape: { kind: s.kind, color: s.color, width: s.width, dash: s.dash, pressure: s.pressure, pts: s.pts, n: s.n } }
    })
    renderer.setLive(live)
  },

  async loadPdf(base64) {
    const { openPdfDocument } = await import('/src/board/pdf/pdfDoc.js')
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    pdfDoc = await openPdfDocument(new Blob([bytes], { type: 'application/pdf' }))
    pageImages.setDocument(pdfDoc)
    pageSizes = []
    for (let i = 0; i < pdfDoc.pageCount; i += 1) pageSizes.push(await pdfDoc.pageSize(i))
    return pdfDoc.pageCount
  },
  setPage({ kind = 'pdf', pageIndex = 0, userRotation = 0, refit = true } = {}) {
    const aspectOf = (index, rotation) => {
      const size = pageSizes[index]
      return rotation % 180 ? size.height / size.width : size.width / size.height
    }
    if (kind !== 'pdf') {
      page = { kind: 'whiteboard', pageIndex: 0, userRotation: 0, layout: null }
      renderer.setPage({ kind: 'whiteboard', layout: null, neighbors: [], toolbarPosition: 'right' })
    } else {
      page = { kind, pageIndex, userRotation, layout: layoutPage(aspectOf(pageIndex, userRotation)) }
      const neighbors = [pageIndex + 1, pageIndex - 1]
        .filter((index) => index >= 0 && index < pageSizes.length)
        .map((index) => ({ pageIndex: index, userRotation: 0, aspect: aspectOf(index, 0) }))
      renderer.setPage({ ...page, neighbors, toolbarPosition: 'right' })
    }
    if (refit) fit()
    return page.layout
  },

  /** 다 선명해졌는가: 선명하게 다시 그리기가 끝났고, 나눠 그리기와 PDF 작업이 없다 */
  isSettled() {
    const s = renderer.stats()
    const images = pageImages.stats()
    return !s.needsSettle && !s.ink.base.build && !s.ink.detail.build && images.jobs.length === 0 && s.kept === 0 && !s.lost
  },
  async whenSettled(timeoutMs = 15000) {
    const until = performance.now() + timeoutMs
    while (performance.now() < until) {
      await frames(2)
      if (T.isSettled()) {
        await frames(2)
        if (T.isSettled()) return true
      }
    }
    return false
  },

  drawReference,
  async showReference(on) {
    refCanvas.style.display = on ? 'block' : 'none'
    await frames(3)
  },

  /** rAF마다 보기를 바꾸는 확대 제스처. 프레임 간격과 렌더러의 프레임당 스크립트 시간을 돌려준다 */
  async pinch({ to, frameCount = 60, hold = true }) {
    autoFit = false
    const stage = stageSize()
    const from = view.s
    const before = renderer.stats()
    if (hold) renderer.setHold({ gesture: true })
    await frames(2)
    frameCosts.length = 0
    const gaps = []
    let last = null
    for (let i = 1; i <= frameCount; i += 1) {
      const t = await nextFrame()
      if (last !== null) gaps.push(t - last)
      last = t
      applyView(zoomAround(view, from * (to / from) ** (i / frameCount), { x: stage.w / 2, y: stage.h / 2 }, stage))
    }
    await nextFrame()
    const after = renderer.stats()
    const costs = frameCosts.slice()
    if (hold) renderer.setHold({ gesture: false })
    return {
      gaps,
      costs,
      inkFills: after.inkFills - before.inkFills,
      frames: after.frames - before.frames,
      rebuildStarts: after.rebuildStarts - before.rebuildStarts,
      maxFrameGapMs: after.maxFrameGapMs,
    }
  },
}
window.__t = T
T.ready = true
