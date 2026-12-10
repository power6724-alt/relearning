// 판서 화면을 그리는 곳: 보이는 캔버스 2장(main, live) + 캐시 합성, 0.2초 뒤 선명하게, GPU 복구.
// 규칙과 이유: docs/board-design.md 5장, 8.4, 10장.
//
// 엔진이 보기(view)·페이지·선 목록의 주인이고, 여기서는 받은 대로 그리기만 한다.
//   main  불투명. 바닥색 → 판(점무늬) → 카드 → 페이지 그림 → 확정된 필기(캐시). 매번 전체를 다시 칠한다.
//   live  투명. 쓰는 중인 선과, 캐시에 반영되기를 기다리는 방금 확정된 선.
//
// 꼭 지키는 것
//   - 확대·이동 중에는 캐시를 늘려 붙이기만 한다. 선을 다시 그리는 일(윤곽 채우기)은 캐시를 만들 때만 한다.
//   - 캔버스 크기는 ResizeObserver 콜백 안에서 바꾸고 같은 콜백에서 다시 칠한다(빈 화면이 한 번도 보이지 않게).
//   - 어떤 캔버스에서도 getImageData를 부르지 않는다. 모든 컨텍스트는 { willReadFrequently: false }.
//   - GPU가 죽으면 그리기를 멈추고, main의 contextrestored에서만 복구를 시작한다.
import { BOARD_W, BOARD_H, GRID, COLORS, DOTS, CARD, RENDER } from '../config.js'
import { buildStrokePath, strokeAlpha, strokeCssColor } from '../ink/stroke.js'
import { layoutPage } from '../view/layout.js'
import { snapView } from '../view/viewport.js'
import { observeDeviceSize, applyCanvasSize } from './canvasFit.js'
import { createInkSurface } from './inkSurface.js'
import { getStrokePath } from './strokePaths.js'
import { boardImages } from './imageCache.js'
import { paintObjects } from './objectPaint.js'
import { createLayoutCache, canvasMeasure } from '../objects/objectLayout.js'
import {
  createSliceController,
  boardDest,
  visibleBoard,
  rectCovers,
  inkBaseGeometry,
  inkDetailGeometry,
  inkDetailUsable,
  surfaceDest,
  placeBlit,
  sameScale,
  basePageScale,
  pageDetailPlan,
  pageDetailCovers,
} from './renderMath.js'

const LOADING_TEXT = '불러오는 중…'
const ERROR_TEXT = '이 페이지를 그리지 못했어요.'
const STATUS_FONT_PX = 16 // 화면에서의 글자 크기 (CSS px). 확대해도 같은 크기
const STATUS_FONT_FAMILY = "system-ui, -apple-system, 'Segoe UI', 'Noto Sans KR', sans-serif"
// 점무늬 한 칸이 이보다 크면(기기 px) 무늬 대신 점을 하나씩 칠한다 (무늬 캔버스가 커지지 않게. 그때는 보이는 점이 몇 개뿐이다)
const DOT_TILE_MAX_PX = 256
// 점은 40 bu 칸의 한가운데에 놓는다
const DOT_OFFSET = (DOTS.step - DOTS.size) / 2
const GAP_WINDOW_MS = 5000 // 가장 긴 프레임 간격을 이 시간만큼만 기억한다

const noop = () => {}

function releaseCanvas(canvas) {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

function roundedRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

/**
 * 판서 화면의 그리는 쪽을 만든다.
 * @param {Object} options
 * @param {HTMLElement} [options.stageEl] 두 캔버스를 감싼 상자 (크기를 지켜본다). 없으면 mainCanvas의 부모
 * @param {HTMLCanvasElement} options.mainCanvas
 * @param {HTMLCanvasElement} options.liveCanvas
 * @param {HTMLElement} [options.overlayEl] 판과 같이 움직이는 DOM 층 (transform과 --inv를 넣어 준다)
 * @param {Object} [options.pageImages] pdf/pageImages.js의 창고. setTargets·requestDetail·setHold·dropAll은 여기서만 부른다
 * @param {() => object[]} options.getStrokes 지금의 선 목록 (ID순)
 * @param {() => object[]} [options.getObjects] 지금의 물건 목록 (ID순, 15.4). 페이지와 필기 사이에 칠한다
 * @param {(fn: (t: number) => void) => number} [options.raf]
 * @param {(id: number) => void} [options.caf]
 * @param {() => number} [options.now] 밀리초 시계
 * @param {Function} [options.setTimeout]
 * @param {Function} [options.clearTimeout]
 * @param {() => HTMLCanvasElement} [options.createCanvas] 캐시용 새 캔버스
 * @returns {Object} stage, onStageChange, setPage, setView, onViewSnapped, resetInk, inkChanged, setLive, keepOnLive,
 *   setHold, setPageStatusText, objectsChanged, setObjectOverride, invalidate, stats, destroy
 */
export function createBoardRenderer({
  stageEl,
  mainCanvas,
  liveCanvas,
  overlayEl = null,
  pageImages = null,
  getStrokes,
  getObjects = () => [],
  raf = (fn) => requestAnimationFrame(fn),
  caf = (id) => cancelAnimationFrame(id),
  now = () => performance.now(),
  setTimeout: setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: clearTimer = (id) => globalThis.clearTimeout(id),
  createCanvas = () => mainCanvas.ownerDocument.createElement('canvas'),
}) {
  const doc = mainCanvas.ownerDocument
  const mainCtx = mainCanvas.getContext('2d', { alpha: false, willReadFrequently: false })
  const liveCtx = liveCanvas.getContext('2d', { willReadFrequently: false })

  // 크롬의 버릇(크롬 158, 실제 화면에서 확인): 같은 모양의 선을 배율이 비슷한 두 캔버스(배율 차이 약 0.7~1.5배)에
  // 잇달아 채우면, 나중 캔버스에는 앞의 배율로 만든 그림이 그대로 붙는다. 작은 글씨가 거칠어지고 점선의 간격이 어긋난다.
  // inkBase(1 px / bu)와 inkDetail·live(화면 배율)가 바로 그런 사이다. 재 보니 두 가지를 모두 지켜야 어긋나지 않았다.
  //   ① 한 캔버스에 칠한 묶음이 끝날 때마다 그 캔버스를 1×1 캔버스에 한 번 붙여, 밀려 있던 그리기를 내보낸다(flushPainted).
  //   ② 같은 선을 다른 배율로 칠하는 일은 서로 다른 프레임(task)에서 한다. 그래서 한 프레임에는 필기 캐시 하나만 칠하고,
  //      inkBase에 알릴 변경은 줄(baseQueue)에 세워 두었다가 inkBase가 칠할 차례인 프레임에 넘긴다.
  const flushCanvas = createCanvas()
  flushCanvas.width = 1
  flushCanvas.height = 1
  const flushCtx = flushCanvas.getContext('2d', { willReadFrequently: false })
  const flushPainted = (canvas) => {
    if (canvas && canvas.width > 0 && canvas.height > 0) flushCtx.drawImage(canvas, 0, 0, 1, 1, 0, 0, 1, 1)
  }

  // 물건의 글자 폭은 이 작은 캔버스로 잰다 (글꼴만 바꾸고 칠하지 않으므로 위의 버릇과 상관없다). 배치는 물건마다 한 번만 계산한다
  const objectLayouts = createLayoutCache(canvasMeasure(flushCtx))
  const objectOverrides = new Map() // 물건 ID → 대신 그릴 물건(옮기는 중) 또는 null(편집 중이라 그리지 않음)
  const resolveObject = (obj) => (objectOverrides.has(obj.id) ? objectOverrides.get(obj.id) : obj)

  const inkBase = createInkSurface({ createCanvas, onPainted: flushPainted })
  const inkDetail = createInkSurface({ createCanvas, onPainted: flushPainted })
  const slice = createSliceController()

  let destroyed = false
  let stage = Object.freeze({ w: 0, h: 0, dpr: 1 })
  let view = { s: 1, tx: 0, ty: 0 }
  let page = { kind: 'whiteboard', pageIndex: 0, userRotation: 0, layout: null, neighbors: [], toolbarPosition: 'right' }
  let statusText = null
  let hold = { pen: false, gesture: false }

  // 판에 넣은 그림(25장)을 다 받으면 다시 칠한다
  const offImages = boardImages.onChange(() => {
    if (destroyed || !getObjects().some((obj) => obj.type === 'image')) return
    mainDirty = true
    schedule()
  })

  let baseQueue = [] // inkBase에 아직 넘기지 않은 변경 [{ removed, added: [[선, 맨 위인가], …] }]
  let lastPainter = null // 지난 프레임에 칠한 캐시 (둘 다 할 일이 있으면 번갈아 칠한다)

  let liveList = [] // 쓰는 중인 선들 [{ id, shape }]
  let liveIds = []
  const kept = new Map() // 방금 확정된 선: 캐시에 들어갈 때까지 live에 남긴다 (id → Stroke)

  let mainDirty = true
  let liveDirty = true
  let overlayDirty = true
  let rafId = 0
  let chained = false // 이번 프레임이 "앞 프레임에서 이어서" 예약된 것인가 (그래야 프레임 간격을 믿을 수 있다)
  let lastFrameT = null
  let slicedLastFrame = false
  const gaps = [] // { at, gap } 손가락 제스처·나눠 그리기 중의 프레임 간격

  let lost = false // main의 GPU 컨텍스트가 죽어 있다
  let liveLost = false
  let liveBlank = false // live에 아무것도 그려져 있지 않다 (그러면 확대·이동 프레임마다 다시 지우지 않는다)
  let dotTile = null // { canvas, pattern, size }

  // 선명하게 다시 그리기 (상태로 다룬다)
  let needsSettle = false
  let settlePhase = 'idle' // 'idle' | 'ink' | 'page'
  let settleDue = false
  let settleTimer = null
  let lastChangeAt = 0 // 보기·화면 크기·페이지가 마지막으로 바뀐 때
  let pageRequested = false
  let inSnapEmit = false

  const stageListeners = new Set()
  const snapListeners = new Set()
  const counts = { frames: 0, liveFrames: 0, liveFills: 0, rebuilds: 0, exactBlits: 0, settles: 0, snaps: 0, contextLosses: 0, recoveries: 0, objectDraws: 0 }
  let maxTextureSize // 처음 stats()를 부를 때 한 번 읽는다

  const baseGeom = inkBaseGeometry()

  // ── 프레임 예약 ─────────────────────────────────────────────────────────
  function schedule() {
    if (rafId || destroyed || lost) return
    rafId = raf(frame)
  }

  /**
   * 펜·손가락 때문에 이 캐시의 다시 그리기를 쉬어야 하는가. 보여 줄 그림이 하나도 없는 캐시는 쉬지 않는다.
   * 보이는 그림이 낡은 캐시(되돌리기로 선이 한꺼번에 돌아온 직후 등)도 펜 때문에는 쉬지 않는다:
   * 쉬면 쓰는 내내 돌아온 필기가 보이지 않는다. 손가락 제스처 중에는 쉰다(제스처는 짧고, 그 프레임에는 선을 칠하지 않는다).
   */
  const isPaused = (surface) => surface.canvas !== null && (hold.gesture || (hold.pen && !surface.stale))
  const isActive = (surface) => surface.rebuilding && !isPaused(surface)
  /** 이 캐시에 칠할 것이 남아 있는가 */
  const hasWork = (surface) => surface.dirty || isActive(surface) || (surface === inkBase && baseQueue.length > 0)

  /** 줄 세워 둔 변경을 inkBase에 넘긴다 (inkBase가 칠할 차례인 프레임에만 부른다) */
  function applyBaseQueue() {
    const queue = baseQueue
    baseQueue = []
    if (!queue.length) return
    // 그림도 없고 그리는 중도 아니면, 지금 목록으로 처음부터 그리면 된다 (목록에는 이미 이 변경이 들어 있다)
    if (!inkBase.canvas && !inkBase.rebuilding) {
      inkBase.configure(baseGeom)
      inkBase.beginRebuild(getStrokes())
      return
    }
    for (const change of queue) {
      for (const stroke of change.removed) inkBase.remove(stroke)
      for (const [stroke, top] of change.added) inkBase.add(stroke, top)
    }
  }

  function frame(t) {
    rafId = 0
    if (destroyed || lost) return
    const at = typeof t === 'number' ? t : now()
    if (chained && lastFrameT !== null) {
      const gap = at - lastFrameT
      gaps.push({ at, gap })
      while (gaps.length && gaps[0].at < at - GAP_WINDOW_MS) gaps.shift()
      if (slicedLastFrame) slice.frame(gap)
    }
    lastFrameT = at
    chained = false
    runFrame()
    // 이어서 할 일이 있으면 다음 프레임도 돈다 (손가락 제스처 중에는 프레임 간격을 재려고 계속 돈다)
    if (hasWork(inkBase) || hasWork(inkDetail) || hold.gesture) {
      chained = true
      schedule()
    }
  }

  function runFrame() {
    if (needsSettle && settlePhase === 'idle' && settleDue && !hold.gesture && stage.w > 0) startSettle()

    // 한 프레임에는 필기 캐시 하나만 칠한다 (이유는 위의 flushPainted 설명). 둘 다 할 일이 있으면 번갈아,
    // 화면에 보이는 쪽(지금 보기에 맞는 inkDetail)부터.
    slicedLastFrame = false
    const detailFirst = inkDetailUsable(inkDetail.config, view, stage.dpr, mainCanvas.width, mainCanvas.height)
    const waiting = (detailFirst ? [inkDetail, inkBase] : [inkBase, inkDetail]).filter(hasWork)
    const painter = waiting.length === 2 && waiting[0] === lastPainter ? waiting[1] : (waiting[0] ?? null)
    lastPainter = painter
    if (painter) {
      if (painter === inkBase) applyBaseQueue()
      // 1. 모인 부분 다시 그리기
      if (painter.dirty && painter.flush(getStrokes())) mainDirty = true
      // 2. 통째로 다시 그리기의 한 프레임 몫
      if (isActive(painter)) {
        const result = painter.step(slice.points)
        slicedLastFrame = true
        if (result.done) {
          counts.rebuilds += 1
          mainDirty = true
        }
      }
      if (painter === inkBase) mainDirty = true
    }

    if (settlePhase !== 'idle') advanceSettle()

    // 3. 방금 확정된 선이 캐시에 들어갔으면, 그 선이 들어간 main을 칠하는 이 프레임에 live에서 뺀다
    for (const stroke of kept.values()) {
      if (inkBase.has(stroke) && (inkDetail.canvas === null || inkDetail.has(stroke))) {
        kept.delete(stroke.id)
        mainDirty = true
        liveDirty = true
      }
    }

    paintNow()
  }

  function paintNow() {
    if (lost || !(stage.w > 0)) return
    if (mainDirty) {
      mainDirty = false
      composeMain()
    }
    if (liveDirty) {
      liveDirty = false
      paintLive()
    }
    if (overlayDirty) {
      overlayDirty = false
      writeOverlay()
    }
  }

  function writeOverlay() {
    if (!overlayEl) return
    overlayEl.style.transform = `translate(${view.tx}px, ${view.ty}px) scale(${view.s})`
    overlayEl.style.setProperty('--inv', String(1 / view.s))
  }

  // ── main 캔버스 ─────────────────────────────────────────────────────────
  /** 그림 한 장을 붙인다. 배율이 정확히 1이고 정수 자리면 보간 없이 붙인다 */
  function blit(ctx, canvas, dest) {
    if (!(canvas.width > 0 && canvas.height > 0)) return null // 이미 비워진 캔버스
    const place = placeBlit(dest, canvas.width, canvas.height)
    if (place.exact) {
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(canvas, place.x, place.y)
      ctx.imageSmoothingEnabled = true
      counts.exactBlits += 1
    } else {
      ctx.drawImage(canvas, place.x, place.y, place.w, place.h)
    }
    return place
  }

  function makeDotTile(S) {
    if (dotTile) releaseCanvas(dotTile.canvas)
    const size = Math.max(2, Math.round(DOTS.step * S))
    const canvas = createCanvas()
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d', { willReadFrequently: false })
    const unit = size / DOTS.step
    ctx.fillStyle = COLORS.board
    ctx.fillRect(0, 0, size, size)
    ctx.fillStyle = COLORS.dot
    ctx.fillRect(DOT_OFFSET * unit, DOT_OFFSET * unit, DOTS.size * unit, DOTS.size * unit)
    dotTile = { canvas, pattern: mainCtx.createPattern(canvas, 'repeat'), size }
    return dotTile
  }

  function drawBoard(ctx, S, tx, ty, W, H) {
    const bw = BOARD_W * S
    const bh = BOARD_H * S
    const stepPx = DOTS.step * S
    if (stepPx <= DOT_TILE_MAX_PX) {
      // 무늬 한 칸을 지금 배율에 맞춰 늘려 쓴다. 너무 달라졌으면(2배 넘게) 다시 만든다. 선명한 것은 멈춘 뒤에 만든다
      let tile = dotTile
      if (!tile || !tile.pattern || stepPx / tile.size > 2 || stepPx / tile.size < 0.5) tile = makeDotTile(S)
      const f = stepPx / tile.size
      tile.pattern.setTransform({ a: f, b: 0, c: 0, d: f, e: tx, f: ty })
      ctx.fillStyle = tile.pattern
      ctx.fillRect(tx, ty, bw, bh)
    } else {
      ctx.fillStyle = COLORS.board
      ctx.fillRect(tx, ty, bw, bh)
      ctx.fillStyle = COLORS.dot
      const i0 = Math.max(0, Math.floor((0 - tx) / stepPx))
      const i1 = Math.min(BOARD_W / DOTS.step - 1, Math.floor((W - tx) / stepPx))
      const j0 = Math.max(0, Math.floor((0 - ty) / stepPx))
      const j1 = Math.min(BOARD_H / DOTS.step - 1, Math.floor((H - ty) / stepPx))
      for (let j = j0; j <= j1; j += 1) {
        for (let i = i0; i <= i1; i += 1) {
          ctx.fillRect(tx + (i * DOTS.step + DOT_OFFSET) * S, ty + (j * DOTS.step + DOT_OFFSET) * S, DOTS.size * S, DOTS.size * S)
        }
      }
    }
    const lw = Math.max(1, Math.round(stage.dpr))
    ctx.strokeStyle = COLORS.boardBorder
    ctx.lineWidth = lw
    ctx.strokeRect(tx + lw / 2, ty + lw / 2, bw - lw, bh - lw)
  }

  /** 페이지를 불러오는 중이라는 글자. 다크 모드 규칙(10장 7번) 때문에 DOM이 아니라 캔버스에 쓴다 */
  function drawStatusText(ctx, rect, W, H) {
    const x0 = Math.max(0, rect.x)
    const y0 = Math.max(0, rect.y)
    const x1 = Math.min(W, rect.x + rect.w)
    const y1 = Math.min(H, rect.y + rect.h)
    if (!(x1 > x0 && y1 > y0)) return
    const failed = pageImages?.status(page.pageIndex) === 'error'
    ctx.fillStyle = COLORS.loadingText
    ctx.font = `${Math.round(STATUS_FONT_PX * stage.dpr)}px ${STATUS_FONT_FAMILY}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(failed ? ERROR_TEXT : (statusText ?? LOADING_TEXT), (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0)
  }

  function drawPage(ctx, S, tx, ty, W, H) {
    const { layout, pageIndex, userRotation } = page
    if (!layout) {
      // 페이지 크기를 아직 모른다: 판 가운데에 글자만
      drawStatusText(ctx, { x: tx, y: ty, w: BOARD_W * S, h: BOARD_H * S }, W, H)
      return
    }
    const { card, image } = layout
    const lw = Math.max(1, Math.round(stage.dpr))
    roundedRect(ctx, tx + card.x * S, ty + card.y * S, card.w * S, card.h * S, CARD.radius * S)
    ctx.fillStyle = COLORS.paper
    ctx.fill()
    roundedRect(ctx, tx + card.x * S + lw / 2, ty + card.y * S + lw / 2, card.w * S - lw, card.h * S - lw, CARD.radius * S - lw / 2)
    ctx.strokeStyle = COLORS.cardBorder
    ctx.lineWidth = lw
    ctx.stroke()

    const ix = tx + image.x * S
    const iy = ty + image.y * S
    const iw = image.w * S
    const imageRect = { x: ix, y: iy, w: iw, h: image.h * S }
    ctx.fillStyle = COLORS.paper
    ctx.fillRect(imageRect.x, imageRect.y, imageRect.w, imageRect.h)

    const base = pageImages?.getBase(pageIndex, userRotation) ?? null
    if (!base || !(base.canvas.width > 0)) {
      drawStatusText(ctx, imageRect, W, H)
      return
    }
    // 그림의 한 픽셀이 화면에서 f 픽셀. 캔버스는 정확한 크기를 올림한 것이라 캔버스 크기에 f를 곱해 붙인다
    const f = iw / base.widthPx
    blit(ctx, base.canvas, { x: ix, y: iy, w: base.canvas.width * f, h: base.canvas.height * f })

    const detail = pageImages.getDetail()
    if (!detail || detail.pageIndex !== pageIndex || detail.userRotation !== userRotation) return
    const detailScale = detail.widthPx / image.w
    const g = S / detailScale
    // base보다 거친 옛 detail은 지금 배율에 딱 맞을 때만 쓴다
    if (detailScale < (base.widthPx / image.w) * (1 - 1e-6) && !sameScale(g, 1)) return
    const { region } = detail
    blit(ctx, detail.canvas, { x: ix + region.x * g, y: iy + region.y * g, w: region.w * g, h: region.h * g })
  }

  function drawInk(ctx, W, H) {
    const dpr = stage.dpr
    const baseCanvas = inkBase.canvas
    const detailCanvas = inkDetail.canvas
    let detailDest = null
    if (detailCanvas && detailCanvas.width > 0) {
      const geom = inkDetail.transform
      const dest = surfaceDest(geom, view, dpr)
      // inkBase보다 거친 옛 detail은 지금 배율에 딱 맞을 때만 쓴다
      const fineEnough = geom.k * GRID >= RENDER.inkBasePxPerBu * (1 - 1e-6) || sameScale(dest.f, 1)
      if (fineEnough || !baseCanvas) detailDest = placeBlit(dest, detailCanvas.width, detailCanvas.height)
    }
    const visible = visibleBoard(view, dpr, W, H)
    if (!visible) return
    const detailOnly = detailDest !== null && rectCovers(detailDest, visible)
    if (baseCanvas && !detailOnly) {
      if (detailDest) {
        // 반투명한 필기가 두 번 겹쳐 칠해지지 않게, detail이 덮는 자리를 빼고 그린다
        ctx.save()
        ctx.beginPath()
        ctx.rect(0, 0, W, H)
        ctx.rect(detailDest.x, detailDest.y, detailDest.w, detailDest.h)
        ctx.clip('evenodd')
      }
      blit(ctx, baseCanvas, boardDest(view, dpr))
      if (detailDest) ctx.restore()
    }
    if (detailDest) blit(ctx, detailCanvas, detailDest)
  }

  function composeMain() {
    const ctx = mainCtx
    const W = mainCanvas.width
    const H = mainCanvas.height
    const S = view.s * stage.dpr
    const tx = view.tx * stage.dpr
    const ty = view.ty * stage.dpr
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.imageSmoothingEnabled = true
    ctx.fillStyle = COLORS.outside
    ctx.fillRect(0, 0, W, H)
    drawBoard(ctx, S, tx, ty, W, H)
    if (page.kind === 'pdf') drawPage(ctx, S, tx, ty, W, H)
    // 물건은 페이지와 필기 사이 (메모 위에도 펜으로 쓰고, 형광펜이 메모 위에서도 반투명하게 보이게)
    counts.objectDraws += paintObjects(ctx, getObjects(), { S, tx, ty, W, H, layoutOf: objectLayouts.get, resolve: resolveObject })
    drawInk(ctx, W, H)
    counts.frames += 1
  }

  // ── live 캔버스 ─────────────────────────────────────────────────────────
  function paintLive() {
    if (liveLost || !(stage.w > 0)) return
    const ctx = liveCtx
    const empty = !kept.size && !liveList.length
    if (empty && liveBlank) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, liveCanvas.width, liveCanvas.height)
    counts.liveFrames += 1
    liveBlank = empty
    if (empty) return
    const S = view.s * stage.dpr
    const tx = view.tx * stage.dpr
    const ty = view.ty * stage.dpr
    const k = S / GRID
    ctx.save()
    // 캐시가 판 밖의 필기를 잘라내므로 여기서도 판 안으로 자른다 (펜을 떼는 순간 모양이 달라지지 않게)
    ctx.beginPath()
    ctx.rect(tx, ty, BOARD_W * S, BOARD_H * S)
    ctx.clip()
    ctx.setTransform(k, 0, 0, k, tx, ty)
    for (const stroke of kept.values()) {
      ctx.globalAlpha = strokeAlpha(stroke)
      ctx.fillStyle = strokeCssColor(stroke)
      ctx.fill(getStrokePath(stroke))
      counts.liveFills += 1
    }
    for (const item of liveList) {
      const shape = item?.shape
      if (!shape || !(shape.n > 0)) continue
      ctx.globalAlpha = strokeAlpha(shape)
      ctx.fillStyle = strokeCssColor(shape)
      ctx.fill(buildStrokePath(shape, new Path2D()))
      counts.liveFills += 1
    }
    ctx.restore()
    // 방금 확정된 선은 곧 inkBase에도(다른 배율로) 칠해진다. 그 전에 여기서 칠한 것을 내보낸다
    if (kept.size) flushPainted(liveCanvas)
  }

  // ── 페이지 그림 (창고를 여기서 몬다) ────────────────────────────────────
  function updateTargets() {
    if (!pageImages || !(stage.w > 0)) return
    if (page.kind !== 'pdf') {
      pageImages.setTargets({ current: null, neighbors: [] })
      return
    }
    if (!page.layout) return // 페이지 크기를 모르는 동안에는 그려 둔 그림을 건드리지 않는다
    const target = (pageIndex, userRotation, layout) => ({
      pageIndex,
      userRotation,
      widthPx: layout.image.w * basePageScale(layout, stage, page.toolbarPosition), // 반올림하지 않는다
    })
    const neighbors = []
    for (const neighbor of page.neighbors) {
      if (!(neighbor && neighbor.aspect > 0 && Number.isFinite(neighbor.aspect))) continue
      neighbors.push(target(neighbor.pageIndex, neighbor.userRotation ?? 0, layoutPage(neighbor.aspect)))
    }
    pageImages.setTargets({ current: target(page.pageIndex, page.userRotation, page.layout), neighbors })
  }

  /** 지금 보기에 필요한 페이지 detail. 필요 없으면 null */
  function wantedPageDetail() {
    if (!pageImages || page.kind !== 'pdf' || !page.layout) return null
    const { image } = page.layout
    const plan = pageDetailPlan(view, stage.dpr, mainCanvas.width, mainCanvas.height, image)
    // 전체 그림(base)의 배율과 같으면 base를 그대로 쓴다 (base가 아직 오는 중이어도 같은 그림을 두 번 그리지 않는다)
    if (sameScale(plan.scale, basePageScale(page.layout, stage, page.toolbarPosition))) return null
    return plan
  }

  // ── 선명하게 다시 그리기 ────────────────────────────────────────────────
  /** 보기·화면 크기·페이지가 바뀌었다: 0.2초 뒤에 선명하게 다시 그린다 */
  function touchSettle() {
    needsSettle = true
    settleDue = false
    settlePhase = 'idle'
    lastChangeAt = now()
    // 그리던 inkDetail이 새 보기에서 쓸 수 없게 됐으면 그만둔다 (조금 옮긴 정도면 계속 그린다)
    if (inkDetail.rebuilding && !inkDetailUsable(inkDetail.config, view, stage.dpr, mainCanvas.width, mainCanvas.height)) {
      inkDetail.cancelRebuild()
    }
    armSettle()
  }

  function armSettle() {
    if (settleTimer !== null) clearTimer(settleTimer)
    settleTimer = null
    if (!needsSettle || destroyed || lost || hold.gesture || settlePhase !== 'idle') return
    // 마지막 변화 뒤 0.2초. 손가락을 오래 대고 있다 뗐으면 바로
    const wait = Math.max(0, RENDER.settleMs - (now() - lastChangeAt))
    settleTimer = setTimer(() => {
      settleTimer = null
      settleDue = true
      schedule()
    }, wait)
  }

  function startSettle() {
    settleDue = false
    counts.settles += 1
    // 1. 보기를 기기 픽셀에 맞춘다 (페이지 그림의 왼쪽 위, 화이트보드는 판의 왼쪽 위)
    const anchor = page.kind === 'pdf' && page.layout ? { x: page.layout.image.x, y: page.layout.image.y } : { x: 0, y: 0 }
    const snapped = snapView(view, stage.dpr, anchor)
    if (snapped.tx !== view.tx || snapped.ty !== view.ty) {
      view = snapped
      counts.snaps += 1
      mainDirty = true
      liveDirty = true
      overlayDirty = true
      // 엔진이 이 보기를 받아들여 setView로 돌려줘도 "바뀐 것"으로 치지 않는다
      inSnapEmit = true
      try {
        for (const fn of [...snapListeners]) fn({ ...snapped })
      } finally {
        inSnapEmit = false
      }
    }
    // 2. 점무늬 한 칸을 지금 배율로
    if (DOTS.step * view.s * stage.dpr <= DOT_TILE_MAX_PX) makeDotTile(view.s * stage.dpr)
    // 3. inkDetail: 배율이 그대로이고 화면이 지금 사각형 안이면 다시 만들지 않는다
    const W = mainCanvas.width
    const H = mainCanvas.height
    if (!inkDetailUsable(inkDetail.config, view, stage.dpr, W, H, { aligned: true })) {
      const geom = inkDetailGeometry(view, stage.dpr, W, H)
      if (geom) {
        inkDetail.configure(geom)
        inkDetail.beginRebuild(getStrokes())
      }
    }
    settlePhase = 'ink'
    pageRequested = false
    mainDirty = true
  }

  function advanceSettle() {
    if (settlePhase === 'ink') {
      if (inkDetail.config && !inkDetail.ready) return // 아직 그리는 중 (한 번에 하나씩)
      settlePhase = 'page'
    }
    // 4. 그다음에 페이지 detail
    const plan = wantedPageDetail()
    if (!pageRequested) {
      pageRequested = true
      if (!plan) {
        if (pageImages && page.kind === 'pdf' && page.layout) pageImages.clearDetail()
      } else if (plan.region && !pageDetailCovers(currentDetail(), plan)) {
        pageImages.requestDetail({
          pageIndex: page.pageIndex,
          userRotation: page.userRotation,
          widthPx: plan.widthPx,
          region: plan.region,
        })
      }
    }
    // 5. 지금 보기에 맞는 것이 끼워졌을 때만 끝난 것으로 한다
    if (plan && plan.region && !pageDetailCovers(currentDetail(), plan)) {
      // 그리다 실패했으면(줄 선 작업이 없다) 더 기다리지 않는다
      const pending = pageImages.stats?.().jobs?.some((job) => job.kind === 'detail')
      if (pending !== false) return
    }
    settlePhase = 'idle'
    needsSettle = false
    mainDirty = true
  }

  function currentDetail() {
    const detail = pageImages?.getDetail() ?? null
    if (!detail || detail.pageIndex !== page.pageIndex || detail.userRotation !== page.userRotation) return null
    return detail
  }

  // ── 화면 크기 ───────────────────────────────────────────────────────────
  function onSize(size) {
    if (destroyed) return
    const oldStage = stage
    applyCanvasSize(mainCanvas, size, { setCssSize: true })
    if (applyCanvasSize(liveCanvas, size, { setCssSize: true })) liveBlank = true // 크기를 바꾸면 지워진다
    stage = Object.freeze({ w: size.cssWidth, h: size.cssHeight, dpr: size.dpr })
    updateTargets()
    mainDirty = true
    liveDirty = true
    overlayDirty = true
    touchSettle()
    // 크기를 바꾸면 캔버스가 지워진다. 다음 프레임으로 미루지 않고 이 콜백 안에서 바로 칠한다
    paintNow()
    try {
      for (const fn of [...stageListeners]) fn(stage, oldStage)
    } finally {
      // 듣는 쪽(엔진)이 보기를 새 크기에 맞췄으면 그 보기로 한 번 더 칠한다
      paintNow()
      schedule()
    }
  }

  // ── GPU가 죽었다 살아날 때 ──────────────────────────────────────────────
  // 주의: 2D 캔버스의 contextlost에서는 preventDefault()를 부르면 안 된다. WebGL과 반대로,
  // 2D에서는 이 이벤트를 막으면 브라우저가 "되살리지 말라"는 뜻으로 받아들여 contextrestored가 오지 않는다
  // (HTML 표준. 크롬에서 확인: 막으면 복구 0번, 막지 않으면 복구됨).
  function onMainLost() {
    if (lost) return
    lost = true
    counts.contextLosses += 1
    if (rafId) caf(rafId)
    rafId = 0
    chained = false
    if (settleTimer !== null) clearTimer(settleTimer)
    settleTimer = null
  }

  function onMainRestored() {
    if (destroyed) return
    lost = false
    counts.recoveries += 1
    // 캐시 캔버스는 모두 비우고 새로 만든다 (죽었던 캔버스에 다시 그리지 않는다)
    const detailGeom = inkDetail.config
    baseQueue = []
    inkBase.release()
    inkDetail.release()
    if (dotTile) releaseCanvas(dotTile.canvas)
    dotTile = null
    try {
      pageImages?.dropAll()?.catch?.(noop)
    } catch {
      // 창고가 이미 닫혔다
    }
    const strokes = getStrokes()
    inkBase.configure(baseGeom)
    inkBase.beginRebuild(strokes)
    if (detailGeom) {
      inkDetail.configure(detailGeom)
      inkDetail.beginRebuild(strokes)
    }
    mainDirty = true
    liveDirty = true
    overlayDirty = true
    paintNow() // 바닥·판·카드·"불러오는 중…"을 바로 칠한다
    touchSettle() // 페이지 detail은 멈춘 화면 규칙대로 다시 받는다
    schedule()
  }

  function onLiveLost() {
    liveLost = true
  }

  function onLiveRestored() {
    if (destroyed) return
    liveLost = false
    liveDirty = false
    liveBlank = false // 되살아난 캔버스의 상태는 믿지 않고 다시 칠한다
    paintLive()
  }

  function onVisibility() {
    if (destroyed || doc.visibilityState !== 'visible') return
    if (mainCtx.isContextLost?.()) return // contextrestored를 기다린다
    mainDirty = true
    liveDirty = true
    schedule()
  }

  mainCanvas.addEventListener('contextlost', onMainLost)
  mainCanvas.addEventListener('contextrestored', onMainRestored)
  liveCanvas.addEventListener('contextlost', onLiveLost)
  liveCanvas.addEventListener('contextrestored', onLiveRestored)
  doc.addEventListener('visibilitychange', onVisibility)

  inkBase.configure(baseGeom)
  const stopObserving = observeDeviceSize(stageEl ?? mainCanvas.parentElement, onSize)

  // ── 밖에서 부르는 것 ────────────────────────────────────────────────────
  function readMaxTextureSize() {
    if (maxTextureSize !== undefined) return maxTextureSize
    maxTextureSize = null
    try {
      const probe = doc.createElement('canvas')
      const gl = probe.getContext('webgl') || probe.getContext('experimental-webgl')
      if (gl) {
        maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE)
        gl.getExtension('WEBGL_lose_context')?.loseContext()
      }
      releaseCanvas(probe)
    } catch {
      // WebGL이 없는 브라우저
    }
    return maxTextureSize
  }

  return {
    /** { w, h, dpr } CSS px와 실제로 쓰는 dpr. 크기를 모르면 w = h = 0 */
    get stage() {
      return stage
    },

    /**
     * 화면 크기나 dpr이 바뀌면 부른다. ResizeObserver 콜백 안에서, 캔버스 크기를 바꾸고 다시 칠한 뒤에 부른다.
     * @param {(stage: object, oldStage: object) => void} fn
     * @returns {() => void} 그만 듣기
     */
    onStageChange(fn) {
      stageListeners.add(fn)
      return () => stageListeners.delete(fn)
    },

    /**
     * 보여 줄 페이지를 바꾼다. 툴바 위치만 바뀌었을 때도 다시 부른다.
     * @param {{ kind: 'pdf' | 'whiteboard', pageIndex?: number, userRotation?: number, layout?: object | null,
     *   neighbors?: { pageIndex: number, userRotation?: number, aspect: number }[], toolbarPosition?: string }} next
     */
    setPage(next) {
      if (destroyed) return
      page = {
        kind: next?.kind === 'pdf' ? 'pdf' : 'whiteboard',
        pageIndex: next?.pageIndex ?? 0,
        userRotation: next?.userRotation ?? 0,
        layout: next?.layout ?? null,
        neighbors: Array.isArray(next?.neighbors) ? next.neighbors : [],
        toolbarPosition: next?.toolbarPosition ?? 'right',
      }
      updateTargets()
      mainDirty = true
      touchSettle()
      schedule()
    },

    /**
     * 엔진이 정한 보기. 다음 프레임에 그리고, 0.2초 뒤에 선명하게 다시 그린다.
     * @param {{ s: number, tx: number, ty: number }} next
     */
    setView(next) {
      if (destroyed || !next || !(next.s > 0)) return
      if (next.s === view.s && next.tx === view.tx && next.ty === view.ty) return
      view = { s: next.s, tx: next.tx, ty: next.ty }
      mainDirty = true
      liveDirty = true
      overlayDirty = true
      if (!inSnapEmit) touchSettle()
      schedule()
    },

    /**
     * 선명하게 다시 그릴 때 보기를 기기 픽셀에 맞췄으면(1 기기 px 미만 이동) 알려 준다. 엔진은 이것을 지금 보기로 삼는다.
     * @param {(view: { s: number, tx: number, ty: number }) => void} fn
     * @returns {() => void} 그만 듣기
     */
    onViewSnapped(fn) {
      snapListeners.add(fn)
      return () => snapListeners.delete(fn)
    },

    /** 선 목록이 통째로 바뀌었다(페이지 넘김, 처음 묶음): 두 필기 캐시를 getStrokes()로 처음부터 다시 그린다 */
    resetInk() {
      if (destroyed) return
      if (kept.size) liveDirty = true
      kept.clear()
      const strokes = getStrokes()
      const detailGeom = inkDetail.config
      baseQueue = [] // 지금 목록으로 처음부터 그리므로 밀린 변경은 필요 없다
      inkBase.release()
      inkDetail.release()
      inkBase.configure(baseGeom)
      inkBase.beginRebuild(strokes)
      // inkDetail은 지금 보기에 맞을 때만 바로 다시 그린다. 아니면 멈춘 뒤(선명하게 다시 그리기)에 만든다
      if (inkDetailUsable(detailGeom, view, stage.dpr, mainCanvas.width, mainCanvas.height)) {
        inkDetail.configure(detailGeom)
        inkDetail.beginRebuild(strokes)
      } else if (!needsSettle && stage.w > 0) {
        touchSettle()
      }
      mainDirty = true
      schedule()
    },

    /**
     * 선이 더해지거나 빠졌다. getStrokes()는 이미 새 목록을 돌려줘야 한다.
     * @param {{ added?: object[], removed?: object[] }} change
     */
    inkChanged({ added = [], removed = [] } = {}) {
      if (destroyed) return
      // inkDetail(화면 배율)에는 바로 반영하고, inkBase에 넘길 것은 줄에 세운다 (다음 프레임에 inkBase 차례에서 칠한다)
      const change = { removed, added: [] }
      for (const stroke of removed) {
        inkDetail.remove(stroke)
        if (kept.delete(stroke.id)) liveDirty = true
      }
      if (added.length) {
        // 목록의 꼬리에 붙은 선(그보다 큰 ID가 모두 이번에 더해진 것)만 "맨 위에 덧칠"할 수 있다
        const strokes = getStrokes()
        const addedIds = new Set(added.map((stroke) => stroke.id))
        const tailIds = new Set()
        for (let i = strokes.length - 1; i >= 0 && addedIds.has(strokes[i].id); i -= 1) tailIds.add(strokes[i].id)
        const ordered = added.length > 1 ? [...added].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) : added
        for (const stroke of ordered) {
          const top = tailIds.has(stroke.id)
          inkDetail.add(stroke, top)
          change.added.push([stroke, top])
        }
      }
      // resetInk()를 한 번도 부르지 않았어도 필기가 보이게: inkBase가 없으면 지금 목록으로 그리기 시작한다
      if (!inkBase.canvas && !inkBase.rebuilding) {
        baseQueue = []
        inkBase.configure(baseGeom)
        inkBase.beginRebuild(getStrokes())
      } else baseQueue.push(change)
      mainDirty = true
      schedule()
    },

    /**
     * 쓰는 중인 선들. 빈 배열이면 지운다.
     * 선이 자라기만 하는 동안에는 바로 그린다(펜이 한 프레임 늦지 않게). 목록에서 선이 빠질 때는
     * 다음 프레임에 main과 함께 그린다(확정된 선이 한 프레임 사라져 보이지 않게).
     * @param {{ id: string, shape: object }[]} list shape = { kind, color, width, dash, pressure, pts, n }
     */
    setLive(list) {
      if (destroyed) return
      const next = Array.isArray(list) ? list : []
      const nextIds = next.map((item) => item.id)
      const gone = liveIds.some((id) => !nextIds.includes(id))
      liveList = next
      liveIds = nextIds
      if (!gone && !lost && !liveLost && stage.w > 0) {
        liveDirty = false
        paintLive()
      } else {
        liveDirty = true
        schedule()
      }
    },

    /**
     * 방금 확정된 선을, 필기 캐시에 반영될 때까지 live에 남겨 둔다.
     * @param {object} stroke
     */
    keepOnLive(stroke) {
      if (destroyed || !stroke) return
      // 쓰는 중이던 선(같은 모양)을 live에 칠한 것이 아직 밀려 있을 수 있다. 캐시에 칠하기 전에 내보낸다
      if (!lost && !liveLost && !liveBlank && stage.w > 0) flushPainted(liveCanvas)
      kept.set(stroke.id, stroke)
      liveDirty = true
      schedule()
    },

    /**
     * 멈춤 규칙. pen: 펜이 닿아 있다(캐시 다시 그리기와 PDF 그리기를 쉰다). gesture: 손가락으로 확대·이동 중
     * (선명하게 다시 그리기를 시작하지 않는다). 빼놓은 칸은 그대로 둔다.
     * @param {{ pen?: boolean, gesture?: boolean }} next
     */
    setHold(next = {}) {
      if (destroyed) return
      const pen = next.pen === undefined ? hold.pen : Boolean(next.pen)
      const gesture = next.gesture === undefined ? hold.gesture : Boolean(next.gesture)
      if (pen === hold.pen && gesture === hold.gesture) return
      hold = { pen, gesture }
      pageImages?.setHold(pen || gesture)
      if (gesture) {
        if (settleTimer !== null) clearTimer(settleTimer)
        settleTimer = null
        settleDue = false
      } else if (needsSettle && settlePhase === 'idle' && !settleDue) {
        armSettle()
      }
      schedule() // 쉬던 다시 그리기를 잇는다
    },

    /**
     * "불러오는 중…" 대신 보여 줄 글자. null이면 기본 글자.
     * @param {string | null} text
     */
    setPageStatusText(text) {
      const next = typeof text === 'string' && text ? text : null
      if (next === statusText) return
      statusText = next
      mainDirty = true
      schedule()
    },

    /** 물건 목록이 바뀌었다 (getObjects()는 이미 새 목록): main을 다시 칠한다 */
    objectsChanged() {
      if (destroyed) return
      mainDirty = true
      schedule()
    },

    /**
     * 물건 하나를 잠시 다르게 그린다 (15.4).
     * @param {string} id
     * @param {object | null | undefined} value 물건이면 그것으로 바꿔 그리고(옮기는 중 미리 보기), null이면 그리지 않고(편집 중),
     *   undefined면 원래대로
     */
    setObjectOverride(id, value) {
      if (destroyed) return
      if (value === undefined) {
        if (!objectOverrides.delete(id)) return
      } else {
        if (objectOverrides.get(id) === value && objectOverrides.has(id)) return
        objectOverrides.set(id, value)
      }
      mainDirty = true
      schedule()
    },

    /** 다음 프레임에 다시 칠한다 (페이지 그림이 준비됐을 때 등) */
    invalidate() {
      if (destroyed) return
      mainDirty = true
      schedule()
    },

    /**
     * 점검용 숫자 (숫자판·시험).
     * @returns {Object}
     */
    stats() {
      const size = (canvas) => (canvas && canvas.width > 0 ? `${canvas.width}×${canvas.height}` : null)
      const base = inkBase.stats()
      const detail = inkDetail.stats()
      const images = pageImages?.stats?.() ?? null
      const currentBase = page.kind === 'pdf' ? (pageImages?.getBase(page.pageIndex, page.userRotation) ?? null) : null
      const pageDetail = pageImages?.getDetail() ?? null
      let totalPixels = mainCanvas.width * mainCanvas.height + liveCanvas.width * liveCanvas.height
      for (const pic of [base.shown, base.build, detail.shown, detail.build]) if (pic) totalPixels += pic.width * pic.height
      if (images) for (const item of images.bases) totalPixels += item.width * item.height
      else if (currentBase) totalPixels += currentBase.canvas.width * currentBase.canvas.height
      if (pageDetail) totalPixels += pageDetail.canvas.width * pageDetail.canvas.height
      if (dotTile) totalPixels += dotTile.size * dotTile.size
      const at = lastFrameT ?? 0
      let maxFrameGapMs = 0
      for (const item of gaps) if (item.at >= at - GAP_WINDOW_MS && item.gap > maxFrameGapMs) maxFrameGapMs = item.gap
      return {
        stage,
        dpr: stage.dpr,
        view: { ...view },
        surfaces: {
          main: size(mainCanvas),
          live: size(liveCanvas),
          inkBase: size(inkBase.canvas),
          inkDetail: size(inkDetail.canvas),
          pageBase: size(currentBase?.canvas),
          pageDetail: size(pageDetail?.canvas),
        },
        pageBases: images ? images.bases.map((item) => `${item.pageIndex}: ${item.width}×${item.height}`) : [],
        totalPixels,
        estimatedMB: Math.round((totalPixels * 4) / 2 ** 20 * 10) / 10,
        maxTextureSize: readMaxTextureSize(),
        slicePoints: slice.points,
        maxFrameGapMs: Math.round(maxFrameGapMs * 10) / 10,
        frames: counts.frames,
        liveFrames: counts.liveFrames,
        rebuilds: counts.rebuilds,
        rebuildStarts: base.rebuildStarts + detail.rebuildStarts,
        rebuildRestarts: base.restarts + detail.restarts,
        rebuildsCancelled: base.cancelled + detail.cancelled,
        dirtyRepaints: base.dirtyRepaints + detail.dirtyRepaints,
        inkFills: base.fills + detail.fills, // 캐시에 선을 칠한 횟수 (확대·이동 프레임에서는 늘지 않아야 한다)
        liveFills: counts.liveFills,
        objectDraws: counts.objectDraws, // main에 물건을 칠한 횟수 (물건 수 × 프레임)
        objectLayouts: objectLayouts.size,
        exactBlits: counts.exactBlits,
        needsSettle,
        settlePhase,
        settles: counts.settles,
        snaps: counts.snaps,
        contextLosses: counts.contextLosses,
        recoveries: counts.recoveries,
        lost,
        kept: kept.size,
        hold: { ...hold },
        ink: { base, detail },
      }
    },

    /** 끝낸다: 듣개·타이머·rAF·ResizeObserver를 없애고 캐시를 비운다. 여러 번 불러도 된다 */
    destroy() {
      if (destroyed) return
      destroyed = true
      offImages()
      stopObserving()
      if (rafId) caf(rafId)
      rafId = 0
      if (settleTimer !== null) clearTimer(settleTimer)
      settleTimer = null
      mainCanvas.removeEventListener('contextlost', onMainLost)
      mainCanvas.removeEventListener('contextrestored', onMainRestored)
      liveCanvas.removeEventListener('contextlost', onLiveLost)
      liveCanvas.removeEventListener('contextrestored', onLiveRestored)
      doc.removeEventListener('visibilitychange', onVisibility)
      inkBase.release()
      inkDetail.release()
      releaseCanvas(flushCanvas)
      if (dotTile) releaseCanvas(dotTile.canvas)
      dotTile = null
      kept.clear()
      liveList = []
      objectOverrides.clear()
      objectLayouts.clear()
      stageListeners.clear()
      snapListeners.clear()
    },
  }
}
