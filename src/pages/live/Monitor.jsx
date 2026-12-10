import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BOARD_H, BOARD_W, CARD, COLORS, DOTS } from '../../board/config.js'
import { boardImages } from '../../board/render/imageCache.js'
import { createEntryDecoder, paintItems } from '../../board/render/paintEntries.js'
import { canvasMeasure, createLayoutCache } from '../../board/objects/objectLayout.js'
import { layoutPage } from '../../board/view/layout.js'
import { guestWho } from '../../lib/codes.js'
import { db } from '../../lib/firebase.js'
import { createMonitor, planViews } from '../../lib/monitor.js'
import ConfirmDialog from '../board/ConfirmDialog.jsx'
import styles from './monitor.module.css'

// 첨삭 화면은 카드를 처음 눌렀을 때 받아 온다 (21.4)
const Coach = lazy(() => import('./Coach.jsx'))

// 학생 모니터링 창 (docs/board-design.md 21.3, 캡처 04-02·04-03).
// 수업 화면 위를 덮는다(data-dialog: 밑의 판에 펜·키가 가지 않는다). 왼쪽 접속·미접속 목록, 오른쪽 학생마다 작은 화면.
// 작은 화면은 화면 녹화가 아니라 필기 자료를 작게 그린 것이다: 판 전체 → 쪽 그림 → 선생님 필기 → 그 학생 필기 → 첨삭.
// "판 + 쪽 그림 + 선생님 필기"는 쪽마다 한 번 그려 두고 학생마다 그 위에 얹는다.
// 한 프레임에 4장까지, 한 학생은 1초에 2번까지만 다시 그린다. 창을 닫으면 듣기를 모두 끊고 캔버스를 버린다.
// 카드나 왼쪽 목록의 이름(미접속 학생도)을 누르면 오른쪽 자리가 그 학생의 첨삭 화면(Coach.jsx)으로 바뀐다.
// 그동안 듣기는 그대로 두고 카드만 뗀다(그리지 않는다). 격자로 돌아오면 카드를 다시 붙여 그사이의 첨삭까지 새로 그린다.
// 뒤로 가기: 창을 열면 기록 한 칸, 첨삭을 열면 한 칸을 더 쌓는다. 뒤로 가기는 첨삭 → 격자 → 닫기로 한 칸씩 물러난다.
// 쌓는 칸에는 수업 화면의 가드 표시(boardGuard)를 함께 넣는다: 수업 화면의 "나갈까요?"가 이 칸들 사이의 이동에 반응하지 않게.

const HISTORY_KEY = 'lessonMonitor' // history.state에 넣는 이 창의 단계 (1 격자, 2 첨삭)
const MSG_UNSAVED = '아직 저장되지 않은 첨삭이 있어요. 닫으면 사라질 수 있어요.'
let openMonitors = 0 // 떠 있는 창 수 (StrictMode의 떼었다 붙이기와 진짜 닫힘을 가린다)
const historyLevel = () => window.history.state?.[HISTORY_KEY] ?? 0

const THUMB_CSS_W = 360 // 작은 화면의 그림 폭 (CSS px)
const MAX_DPR = 1.5
const PER_FRAME = 4
const MIN_GAP_MS = 500 // 한 학생을 다시 그리는 가장 짧은 간격
const PICTURE_CACHE = 6 // 쪽 그림을 기억해 두는 수
const BOARD = Object.freeze({ x: 0, y: 0, w: BOARD_W, h: BOARD_H })
const DEFAULT_ASPECT = 16 / 9 // 쪽 크기를 모를 때 (교재는 대부분 PPT를 바꾼 16:9)
const DEV_HANDLE = import.meta.env.DEV
const RETRY_MS = 3000 // 쪽 그림을 못 받은 빈 쪽이 보이는 동안 다시 받아 보는 간격
const NO_ITEMS = Object.freeze({ strokes: Object.freeze([]), objects: Object.freeze([]) })

const sameAt = (a, b) => a === b || (a && b && a.material === b.material && a.pageIndex === b.pageIndex)
const pageId = (material, pageIndex) => `${material}/${pageIndex}`

/** 캔버스를 버린다 (태블릿 메모리) */
function release(canvas) {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

/** 둥근 네모를 그린다 */
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 가운데에 한 줄 글자 (넘치면 줄여서 …) */
function centerText(ctx, text, cx, cy, maxW, px, color) {
  ctx.font = `600 ${px}px system-ui, sans-serif`
  ctx.fillStyle = color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  let shown = text
  while (shown.length > 1 && ctx.measureText(shown).width > maxW) shown = shown.slice(0, -1)
  ctx.fillText(shown === text ? text : `${shown.slice(0, -1)}…`, cx, cy)
}

/**
 * 작은 화면 그리는 일을 맡는다 (React 밖). 카드마다 캔버스 하나, 쪽마다 바탕 그림 하나.
 * @param {{ engine: object | null, monitor: ReturnType<typeof createMonitor>, materialsOf: () => Array<object>, teacherAtOf: () => object | null }} options
 */
function createPainter({ engine, monitor, materialsOf, teacherAtOf }) {
  const dpr = Math.min(MAX_DPR, Math.max(1, globalThis.devicePixelRatio || 1))
  const W = Math.round(THUMB_CSS_W * dpr)
  const H = Math.round((W * BOARD_H) / BOARD_W)
  const S = W / BOARD_W // 그림 px / bu
  const cards = new Map() // who → { el, canvas, dirty, last, draws }
  const pagesOf = new Map() // who → { material, pageIndex }
  const bases = new Map() // 'm1/0' → { canvas, dirty }
  const pictures = new Map() // 'm1/0/90' → { canvas, pending } (넣은 순서 = 오래된 순서)
  const aspects = new Map() // 자료 → 마지막으로 안 쪽 가로세로비
  const decoders = new Map() // 't/m1/0'(쪽의 선생님 층) · 'u10801/s' · 'u10801/f' → 읽어 둔 선·물건 (바뀐 글자열만 다시 읽는다)
  const queue = [] // 수업 화면 엔진에 부탁할 쪽 그림 (한 번에 하나씩)
  const log = [] // 최근 1초의 그리기 [{ t, ms }]
  let raf = 0
  let timer = null
  let destroyed = false
  let rendering = false
  let layouts = null // 물건 배치 기억 (글자 폭은 따로 둔 작은 캔버스로 잰다)

  const layoutCache = () => (layouts ??= createLayoutCache(canvasMeasure(document.createElement('canvas').getContext('2d'))))
  /** 층 하나를 읽은 것 (같은 글자열은 다시 읽지 않는다: 선 윤곽 기억이 맞는다) */
  function decoded(key, entries) {
    if (!entries || entries.length === 0) {
      decoders.delete(key)
      return NO_ITEMS
    }
    let decoder = decoders.get(key)
    if (!decoder) decoders.set(key, (decoder = createEntryDecoder()))
    return decoder.decode(entries)
  }

  const schedule = () => {
    if (destroyed || raf) return
    raf = requestAnimationFrame(frame)
  }
  const dirtyCard = (who) => {
    const card = cards.get(who)
    if (card) card.dirty = true
  }
  /** 그 쪽의 바탕을 다시 그리고 그 쪽을 보는 카드를 모두 다시 그린다 */
  function invalidatePage(material, pageIndex) {
    const base = bases.get(pageId(material, pageIndex))
    if (base) base.dirty = true
    for (const [who, at] of pagesOf) if (at.material === material && at.pageIndex === pageIndex) dirtyCard(who)
    schedule()
  }
  // 판에 넣은 그림(25장)을 다 받으면 바탕부터 다시 그린다
  const offImages = boardImages.onChange(() => {
    if (destroyed) return
    for (const base of bases.values()) base.dirty = true
    for (const card of cards.values()) card.dirty = true
    schedule()
  })
  /** 아무 카드도 보지 않는 쪽의 바탕을 버린다 */
  function prune() {
    const used = new Set([...pagesOf.values()].map((at) => pageId(at.material, at.pageIndex)))
    for (const [key, base] of bases) {
      if (used.has(key)) continue
      release(base.canvas)
      bases.delete(key)
    }
    for (const key of decoders.keys()) if (key.startsWith('t/') && !used.has(key.slice(2))) decoders.delete(key)
  }

  /** 쪽의 가로세로비. 선생님 화면이 그 쪽에 있으면 엔진이 셈한 배치(회전 반영)가 가장 정확하다. 다음은 받은 쪽 그림, 그다음은 그 자료에서 마지막으로 안 값 */
  function aspectOf(material, pageIndex, pic) {
    const state = engine?.getState?.()
    const image = state?.page?.layout?.image
    if (state && state.materialId === material && state.pageIndex === pageIndex && image && image.w > 0 && image.h > 0) return image.w / image.h
    if (pic) return pic.width / pic.height
    // 쪽 그림이 없으면 자료 목록에 적힌 그 쪽의 크기(z·zs)와 회전으로: 필기가 빈 쪽의 테두리에 맞게 놓인다
    const size = monitor.pageSize(material, pageIndex)
    if (size && size.width > 0 && size.height > 0) return monitor.rotation(material, pageIndex) % 180 ? size.height / size.width : size.width / size.height
    return aspects.get(material) ?? DEFAULT_ASPECT
  }

  /** 쪽 그림: 캔버스 · null(없음) · undefined(받는 중) */
  function picture(material, pageIndex, rot) {
    const key = `${material}/${pageIndex}/${rot}`
    const hit = pictures.get(key)
    if (hit) {
      pictures.delete(key) // 맨 뒤로 (최근에 씀)
      pictures.set(key, hit)
      return hit.pending ? undefined : hit.canvas
    }
    const entry = { canvas: null, pending: typeof engine?.renderPageThumb === 'function' }
    pictures.set(key, entry)
    trim()
    if (!entry.pending) return null
    queue.push({ key, entry, material, pageIndex })
    pump()
    return undefined
  }
  // 쪽 그림은 하나씩 부탁한다: 창을 닫으면 아직 부탁하지 않은 것은 버려지고, 수업 화면 엔진에 쌓이지 않는다
  function pump() {
    if (destroyed || rendering) return
    const job = queue.shift()
    if (!job) return
    const { key, entry, material, pageIndex } = job
    if (pictures.get(key) !== entry) {
      entry.pending = false
      pump()
      return
    }
    rendering = true
    const width = Math.ceil(CARD.maxImageW * S)
    Promise.resolve()
      .then(() => (destroyed ? null : engine.renderPageThumb(material, pageIndex, width)))
      .then(
        (canvas) => {
          if (destroyed || pictures.get(key) !== entry) {
            release(canvas)
            return
          }
          entry.canvas = canvas && canvas.width > 0 && canvas.height > 0 ? canvas : null
          if (canvas && !entry.canvas) release(canvas)
          if (entry.canvas) aspects.set(material, entry.canvas.width / entry.canvas.height)
        },
        () => {},
      )
      .finally(() => {
        entry.pending = false
        rendering = false
        if (destroyed) return
        if (pictures.get(key) === entry) invalidatePage(material, pageIndex)
        pump()
      })
  }
  function trim() {
    for (const [key, entry] of pictures) {
      if (pictures.size <= PICTURE_CACHE) break
      if (entry.pending) continue
      release(entry.canvas)
      pictures.delete(key)
    }
  }

  /** 쪽 하나의 바탕: 판(또는 흰 판) → 쪽 카드와 쪽 그림(또는 빈 쪽·링크 카드) → 선생님 필기 */
  function paintBase(canvas, material, pageIndex) {
    const ctx = canvas.getContext('2d')
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    const record = materialsOf().find((m) => m.id === material) ?? null
    const kind = record?.kind ?? 'pdf'
    const title = record?.title || '자료'
    const px = (n) => Math.max(9, Math.round(n * dpr))
    if (kind === 'whiteboard') {
      ctx.fillStyle = COLORS.paper
      ctx.fillRect(0, 0, W, H)
    } else {
      ctx.fillStyle = COLORS.board
      ctx.fillRect(0, 0, W, H)
      ctx.fillStyle = COLORS.dot
      const dot = Math.max(1, DOTS.size * S)
      for (let y = DOTS.step; y < BOARD_H; y += DOTS.step) for (let x = DOTS.step; x < BOARD_W; x += DOTS.step) ctx.fillRect(x * S, y * S, dot, dot)
    }
    if (kind === 'youtube' || kind === 'link') {
      const w = W * 0.62
      const h = H * 0.3
      roundRect(ctx, (W - w) / 2, (H - h) / 2, w, h, 8 * dpr)
      ctx.fillStyle = COLORS.paper
      ctx.fill()
      ctx.strokeStyle = COLORS.cardBorder
      ctx.lineWidth = 1
      ctx.stroke()
      centerText(ctx, `${kind === 'youtube' ? '유튜브' : '링크'} · ${title}`, W / 2, H / 2, w - 16 * dpr, px(13), '#2e3542')
    } else if (kind !== 'whiteboard') {
      const pic = picture(material, pageIndex, monitor.rotation(material, pageIndex))
      const { card, image } = layoutPage(aspectOf(material, pageIndex, pic))
      roundRect(ctx, card.x * S, card.y * S, card.w * S, card.h * S, CARD.radius * S)
      ctx.fillStyle = COLORS.paper
      ctx.fill()
      ctx.strokeStyle = COLORS.cardBorder
      ctx.lineWidth = 1
      ctx.stroke()
      if (pic) {
        ctx.drawImage(pic, image.x * S, image.y * S, image.w * S, image.h * S)
      } else if (pic === null) {
        // 그 교재가 이 기기에 열려 있지 않다(학생이 다른 교재를 본다): 빈 쪽에 이름과 쪽 번호
        ctx.strokeStyle = COLORS.loadingText
        ctx.setLineDash([4 * dpr, 3 * dpr])
        ctx.strokeRect(image.x * S + 0.5, image.y * S + 0.5, image.w * S - 1, image.h * S - 1)
        ctx.setLineDash([])
        centerText(ctx, `${title} · ${pageIndex + 1}쪽`, (image.x + image.w / 2) * S, (image.y + image.h / 2) * S, image.w * S - 12 * dpr, px(12), COLORS.loadingText)
      }
    }
    // 선생님 층의 물건만 바탕에 둔다: 화면처럼 모든 층의 물건이 모든 층의 선보다 아래에 오게 (선은 학생마다 그릴 때 함께)
    const teacher = decoded(`t/${pageId(material, pageIndex)}`, monitor.teacherEntries(material, pageIndex))
    if (teacher.objects.length > 0) paintItems(ctx, [{ objects: teacher.objects, strokes: [] }], BOARD, S, W, H, { layouts: layoutCache() })
  }

  function baseFor(material, pageIndex) {
    const key = pageId(material, pageIndex)
    let base = bases.get(key)
    if (!base) {
      const canvas = document.createElement('canvas')
      canvas.width = W
      canvas.height = H
      base = { canvas, dirty: true }
      bases.set(key, base)
    }
    if (base.dirty) {
      base.dirty = false
      paintBase(base.canvas, material, pageIndex)
    }
    return base.canvas
  }

  function draw(who, card, at) {
    const started = performance.now()
    const base = baseFor(at.material, at.pageIndex)
    const ctx = card.canvas.getContext('2d')
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    ctx.drawImage(base, 0, 0)
    // 화면과 같은 순서: (바탕에 그린 선생님 물건) → 학생 물건 → 첨삭 물건 → 선생님 선 → 학생 선 → 첨삭 선
    const { student, feedback } = monitor.get(who, at.material, at.pageIndex)
    const teacher = decoded(`t/${pageId(at.material, at.pageIndex)}`, monitor.teacherEntries(at.material, at.pageIndex))
    const layers = [{ objects: [], strokes: teacher.strokes }, decoded(`${who}/s`, student), decoded(`${who}/f`, feedback)]
    if (layers.some((layer) => layer.strokes.length > 0 || layer.objects.length > 0)) paintItems(ctx, layers, BOARD, S, W, H, { layouts: layoutCache() })
    const now = performance.now()
    card.dirty = false
    card.last = now
    card.draws += 1
    card.el.dataset.draws = String(card.draws) // 브라우저 시험이 카드마다 다시 그린 수를 본다
    log.push({ t: now, ms: now - started })
  }

  function frame() {
    raf = 0
    if (destroyed) return
    if (timer !== null) clearTimeout(timer)
    timer = null
    const now = performance.now()
    let drawn = 0
    let wait = Infinity
    for (const [who, card] of cards) {
      const at = pagesOf.get(who) ?? teacherAtOf()
      if (!card.dirty || !at) continue
      const gap = card.last + MIN_GAP_MS - now
      if (gap > 0) {
        wait = Math.min(wait, gap)
        continue
      }
      if (drawn >= PER_FRAME) {
        wait = 0
        break
      }
      draw(who, card, at)
      drawn += 1
    }
    if (wait === 0) schedule()
    else if (wait < Infinity) timer = setTimeout(schedule, wait)
  }

  return {
    W,
    H,
    /** 카드(그 안의 캔버스)를 붙인다. 같은 카드를 다시 붙이면 아무것도 하지 않는다 */
    attach(who, el) {
      const canvas = el?.querySelector('canvas')
      if (destroyed || !canvas) return
      const old = cards.get(who)
      if (old && old.el === el && old.canvas === canvas) return
      if (canvas.width !== W) canvas.width = W
      if (canvas.height !== H) canvas.height = H
      cards.set(who, { el, canvas, dirty: true, last: old?.last ?? -Infinity, draws: old?.draws ?? 0 })
      schedule()
    },
    detach(who, el) {
      const card = cards.get(who)
      if (!card || (el && card.el !== el)) return
      release(card.canvas)
      cards.delete(who)
    },
    /** 그 학생이 보는 쪽 */
    setPage(who, at) {
      if (destroyed || sameAt(pagesOf.get(who), at)) return
      if (at) pagesOf.set(who, { material: at.material, pageIndex: at.pageIndex })
      else pagesOf.delete(who)
      dirtyCard(who)
      prune()
      schedule()
    },
    /** monitor.js의 알림 */
    mark({ kind, material, pageIndex, who }) {
      if (destroyed) return
      if (kind === 'mats') {
        // 쪽 크기를 알게 됐다: 쪽 그림이 없는 빈 쪽의 모양이 바뀔 수 있다
        for (const base of bases.values()) base.dirty = true
        for (const who of cards.keys()) dirtyCard(who)
        schedule()
      } else if (kind === 'teacher' || kind === 'rotation' || !who) invalidatePage(material, pageIndex)
      else {
        const at = pagesOf.get(who)
        if (at && at.material === material && at.pageIndex === pageIndex) {
          dirtyCard(who)
          schedule()
        }
      }
    },
    /** 자료 목록(이름·종류)이 바뀌었다: 바탕을 모두 다시 */
    redrawAll() {
      for (const base of bases.values()) base.dirty = true
      for (const who of cards.keys()) dirtyCard(who)
      schedule()
    },
    /** 지금 접속해 있는 학생만 남긴다 (나간 학생의 보는 쪽·읽어 둔 필기를 버린다) */
    retain(whos) {
      for (const who of [...pagesOf.keys()]) if (!whos.has(who)) pagesOf.delete(who)
      for (const key of [...decoders.keys()]) {
        if (key.startsWith('t/')) continue
        if (!whos.has(key.slice(0, key.lastIndexOf('/')))) decoders.delete(key)
      }
      prune()
    },
    /** 쪽 그림을 받지 못해 빈 쪽으로 그린 것이 있는가 */
    hasMissing() {
      for (const entry of pictures.values()) if (!entry.pending && !entry.canvas) return true
      return false
    },
    /** "교재가 열려 있지 않음"으로 기억한 쪽 그림을 잊는다 (선생님이 다른 교재를 열었을 수 있다) */
    forgetMissing() {
      const again = []
      for (const [key, entry] of pictures) {
        if (entry.pending || entry.canvas) continue
        pictures.delete(key)
        const [material, pageIndex] = key.split('/')
        again.push([material, Number(pageIndex)])
      }
      for (const [material, pageIndex] of again) invalidatePage(material, pageIndex)
    },
    /** 점검 줄: 그린 학생 수, 최근 1초의 그리기 수, 한 장 평균 ms */
    stats() {
      const now = performance.now()
      while (log.length > 0 && now - log[0].t > 1000) log.shift()
      const drawnCards = [...cards.values()].filter((card) => card.draws > 0).length
      const avg = log.length ? log.reduce((sum, item) => sum + item.ms, 0) / log.length : 0
      return { drawn: drawnCards, perSecond: log.length, avgMs: Math.round(avg * 10) / 10 }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      offImages()
      if (raf) cancelAnimationFrame(raf)
      if (timer !== null) clearTimeout(timer)
      for (const card of cards.values()) release(card.canvas)
      for (const base of bases.values()) release(base.canvas)
      for (const entry of pictures.values()) release(entry.canvas)
      cards.clear()
      bases.clear()
      pictures.clear()
      decoders.clear()
      queue.length = 0
    },
  }
}

/** 선생님 화면이 보는 자료·쪽 (바뀔 때만 새 값) */
function useTeacherAt(engine) {
  const [at, setAt] = useState(null)
  useEffect(() => {
    if (!engine) return undefined
    const read = () => {
      const state = engine.getState()
      const next = state && typeof state.materialId === 'string' ? { material: state.materialId, pageIndex: state.pageIndex } : null
      setAt((old) => (sameAt(old, next) ? old : next))
    }
    read()
    return engine.subscribe(read)
  }, [engine])
  return at
}

/**
 * 학생 모니터링 창.
 * @param {{
 *   room: string, engine: object | null,
 *   data: { students: Array<object>, guests: Array<object> },
 *   materials: Array<{ id: string, kind: string, title?: string }>,
 *   onClose: () => void, groupMode?: boolean,
 * }} props
 *   engine: 수업 화면의 엔진(쪽 그림 renderPageThumb, 선생님이 보는 곳, 첨삭 화면에 넘길 옛 PDF 파일). data: summarize()의 결과(학생·게스트의 state·view).
 *   materials: 엔진 상태의 자료 목록. 카드·이름을 누르면 그 학생의 첨삭 화면이 열린다
 *   groupMode: 모둠 활동 중(live.group). 학생이 알리는 보는 곳(v)이 모둠 판의 자리라 수업 자료와 섞이므로, 격자 대신 한 줄 안내만 띄운다(22.5)
 */
export default function Monitor({ room, engine, data, materials, onClose, groupMode = false }) {
  const [debug] = useState(() => new URLSearchParams(window.location.search).get('debug') === '1')
  const teacherAt = useTeacherAt(engine)
  const latest = useRef({ materials, teacherAt })
  useEffect(() => {
    latest.current = { materials, teacherAt }
  })
  const [painter, setPainter] = useState(null)
  const painterRef = useRef(null)
  const monitorRef = useRef(null)
  const elements = useRef(new Map()) // who → 카드 요소 (그리는 쪽이 생기기 전에 붙은 것도 기억한다)

  useEffect(() => {
    let made = null
    const monitor = createMonitor({ db, room, onChange: (change) => made?.mark(change) })
    made = createPainter({ engine, monitor, materialsOf: () => latest.current.materials ?? [], teacherAtOf: () => latest.current.teacherAt })
    painterRef.current = made
    monitorRef.current = monitor
    // 그리는 쪽이 생기기 전에 붙은 카드들을 붙이고, 화면에 알린다
    const start = () => {
      for (const [who, el] of elements.current) made.attach(who, el)
      setPainter(made)
    }
    start()
    // 브라우저 시험·점검용 손잡이: 창을 닫은 뒤에도 남겨 "듣기가 모두 끊겼다"(0)를 볼 수 있게 한다
    if (DEV_HANDLE || debug) window.__monitor = { stats: () => monitor.stats(), draws: () => made.stats() }
    return () => {
      made.destroy()
      monitor.destroy()
      painterRef.current = null
      monitorRef.current = null
      setPainter(null)
    }
  }, [room, engine, debug])

  // 카드 요소를 붙이고 떼는 ref (학생마다 같은 함수: 다시 그릴 때마다 붙였다 떼지 않게)
  const refs = useRef(new Map())
  const refFor = useCallback((who) => {
    let fn = refs.current.get(who)
    if (!fn) {
      fn = (el) => {
        if (el) {
          elements.current.set(who, el)
          painterRef.current?.attach(who, el)
        } else {
          const old = elements.current.get(who)
          elements.current.delete(who)
          painterRef.current?.detach(who, old)
        }
      }
      refs.current.set(who, fn)
    }
    return fn
  }, [])

  const people = useMemo(() => {
    const list = []
    for (const s of data?.students ?? []) list.push({ who: s.sid, label: s.no ? `${s.no}번 ${s.name}` : `${s.studentNo} ${s.name}`, state: s.state, view: s.view ?? null, guest: false })
    for (const g of data?.guests ?? []) list.push({ who: guestWho(g.uid), label: `${g.name} (게스트)`, state: g.state, view: g.view ?? null, guest: true })
    return list
  }, [data?.students, data?.guests])
  const online = useMemo(() => people.filter((p) => p.state !== 'off'), [people])
  const offline = useMemo(() => people.filter((p) => p.state === 'off' && !p.guest), [people])

  // 학생이 알려 온 보는 곳(v)이 맞는 자리인가 (아니면 null)
  const checkedView = (view) => (view ? (planViews([{ who: '', view }], { materials, teacherAt: null, max: Infinity }).get('') ?? null) : null)

  // 첨삭 중인 학생 { who, label, start } (null이면 격자). 처음 여는 곳: 그 학생이 보는 곳, 모르면 선생님이 보는 곳
  const [coaching, setCoaching] = useState(null)
  const coachView = coaching ? checkedView(people.find((p) => p.who === coaching.who)?.view ?? null) : null
  const coachApi = useRef(null) // 첨삭 판이 채운다: { unsaved(), busy() }
  const [asking, setAsking] = useState(null) // 저장되지 않은 첨삭을 두고 떠날까 묻는 중: { then }
  const navigating = useRef(false) // 기록을 물리는 중 (popstate가 올 때까지 두 번 누름을 막는다)
  const forced = useRef(false) // 이번 물림은 이미 물어봤다
  const unsaved = () => Boolean(coachApi.current?.unsaved())

  const back = (steps) => {
    navigating.current = true
    forced.current = true
    setTimeout(() => (navigating.current = false), 1000) // popstate가 오지 않는 브라우저를 위한 안전판
    window.history.go(-steps)
  }
  /** 첨삭을 닫고 격자로 */
  const toGrid = (force = false) => {
    if (navigating.current) return
    if (!force && unsaved()) {
      setAsking({ then: () => toGrid(true) })
      return
    }
    if (historyLevel() >= 2) back(1)
    else setCoaching(null)
  }
  /** 창 전체를 닫는다 */
  const closeAll = (force = false) => {
    if (navigating.current) return
    if (!force && coachingRef.current && unsaved()) {
      setAsking({ then: () => closeAll(true) })
      return
    }
    const level = historyLevel()
    if (level > 0) back(level)
    else closeRef.current?.()
  }
  /** 그 학생의 첨삭 판을 연다 (다른 학생을 보던 중이면 바꾼다) */
  const onPick = (who, force = false) => {
    if (navigating.current || coaching?.who === who || groupMode) return
    if (!force && coaching && unsaved()) {
      setAsking({ then: () => onPick(who, true) })
      return
    }
    const person = people.find((p) => p.who === who)
    setCoaching({ who, label: person?.label ?? '', start: checkedView(person?.view ?? null) ?? teacherAt })
    if (historyLevel() === 1) window.history.pushState({ ...window.history.state, [HISTORY_KEY]: 2 }, '')
  }

  // 보는 쪽: 학생이 알려 온 곳(맞는 자리일 때), 모르면 선생님이 보는 곳. 듣는 쪽은 많아야 12개 (planViews)
  useEffect(() => {
    const monitor = monitorRef.current
    if (!painter || !monitor) return
    const plan = planViews(groupMode ? [] : online, { materials, teacherAt })
    const views = []
    for (const [who, at] of plan) {
      painter.setPage(who, at)
      if (at) views.push({ who, material: at.material, pageIndex: at.pageIndex })
    }
    painter.retain(new Set(plan.keys()))
    monitor.setViews(views)
  }, [painter, online, teacherAt, materials, groupMode])

  // 받지 못한 쪽 그림(빈 쪽)은 다시 받아 본다: 수업 화면 엔진의 자료·문서 상태가 바뀔 때, 그리고 빈 쪽이 보이는 동안 3초마다
  useEffect(() => {
    if (!painter) return undefined
    let last = ''
    const signature = () => {
      const state = engine?.getState?.()
      if (!state) return ''
      return `${state.materialId}|${state.page?.status}|${state.materials.map((m) => `${m.id}:${m.status}`).join(',')}`
    }
    const check = () => {
      const now = signature()
      if (now === last) return
      last = now
      painter.forgetMissing()
    }
    check()
    const off = engine?.subscribe ? engine.subscribe(check) : null
    const id = setInterval(() => {
      if (painter.hasMissing()) painter.forgetMissing()
    }, RETRY_MS)
    return () => {
      off?.()
      clearInterval(id)
    }
  }, [painter, engine])

  // 자료의 이름·종류가 바뀌면 바탕을 다시 그린다
  const materialsKey = (materials ?? []).map((m) => `${m.id}:${m.kind}:${m.title ?? ''}`).join('|')
  const seenMaterials = useRef(materialsKey)
  useEffect(() => {
    if (seenMaterials.current === materialsKey) return
    seenMaterials.current = materialsKey
    painter?.redrawAll()
  }, [painter, materialsKey])

  // Esc로 닫는다
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  const coachingRef = useRef(false)
  const actions = useRef(null)
  useEffect(() => {
    coachingRef.current = Boolean(coaching)
    actions.current = { toGrid, closeAll }
  })
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || document.querySelector('[data-monitor-ask]')) return
      if (coachingRef.current) {
        // 첨삭하는 동안: 펜 설정 같은 창·글 편집·확인 창이 떠 있으면 그것만 닫히게 두고, 아니면 격자로
        if (document.querySelector('[data-coach] [data-popup], [data-coach] [data-dialog]') || coachApi.current?.busy()) return
        e.preventDefault()
        actions.current?.toGrid()
        return
      }
      e.preventDefault()
      actions.current?.closeAll()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 뒤로 가기: 창을 열 때 한 칸 쌓고, 기록이 물러나면 단계에 맞춰 첨삭을 닫거나 창을 닫는다
  useEffect(() => {
    openMonitors += 1
    if (!historyLevel()) window.history.pushState({ ...window.history.state, boardGuard: true, [HISTORY_KEY]: 1 }, '')
    const onPopState = () => {
      navigating.current = false
      const level = historyLevel()
      if (level >= 2) return
      if (level === 1 && coachingRef.current && !forced.current && coachApi.current?.unsaved()) {
        // 뒤로 가기 몸짓인데 저장되지 않은 첨삭이 있다: 첨삭 칸으로 되돌아가고 묻는다
        window.history.forward()
        setAsking({ then: () => actions.current?.toGrid(true) })
        return
      }
      forced.current = false
      if (level === 1) setCoaching(null)
      else closeRef.current?.()
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      openMonitors -= 1
      window.removeEventListener('popstate', onPopState)
      // 뒤로 가기 없이 사라졌다(수업 화면이 통째로 바뀌었다): 남은 칸의 표시만 지운다. StrictMode의 다시 붙이기면 그대로 둔다
      setTimeout(() => {
        if (openMonitors > 0 || !historyLevel()) return
        const { [HISTORY_KEY]: _mine, ...rest } = window.history.state
        window.history.replaceState(rest, '')
      }, 0)
    }
  }, [])

  // 점검 줄 (?debug=1): 1초마다
  const [probe, setProbe] = useState(null)
  useEffect(() => {
    if (!debug || !painter) return undefined
    const tick = () => setProbe({ ...painter.stats(), listeners: monitorRef.current?.stats().listeners ?? 0 })
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [debug, painter])

  const dotClass = (state) => `${styles.dot} ${state === 'away' ? styles.dotAway : state === 'on' ? styles.dotOn : ''}`
  const nameOf = (person) => (
    <button type="button" className={styles.nameBtn} aria-current={coaching?.who === person.who ? 'true' : undefined} onClick={() => onPick(person.who)}>
      {person.label}
    </button>
  )
  // 카드를 누르면 그 학생의 첨삭 판 (카드의 data-monitor-card가 학생 키)
  const pickCard = (e) => onPick(e.currentTarget.dataset.monitorCard)
  // 첨삭 중인 학생의 줄은 [전체보기]처럼 칠한다
  const rowClass = (person) => `${styles.row} ${coaching?.who === person.who ? styles.allOn : ''}`

  return (
    <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="학생 모니터링" data-dialog="" data-monitor="">
      <header className={styles.top}>
        <div className={styles.pill}>
          <span className={styles.pillDot} aria-hidden="true" />
          <span>모니터링 중</span>
          <button type="button" className={styles.closeBtn} data-monitor-close="" onClick={() => closeAll()}>
            종료
          </button>
        </div>
      </header>
      <div className={styles.body}>
        <aside className={styles.side} aria-label="학생 목록">
          <button
            type="button"
            className={`${styles.allBtn} ${coaching ? '' : styles.allOn}`}
            aria-pressed={coaching ? 'false' : 'true'}
            data-monitor-all=""
            onClick={() => coaching && toGrid()}
          >
            <span className={styles.allIcon} aria-hidden="true" />
            전체보기
          </button>
          <h2 className={styles.groupTitle}>
            접속한 학생 <span className={styles.count}>({online.length})</span>
          </h2>
          <ul className={styles.list} data-monitor-online="">
            {online.map((p) => (
              <li key={p.who} className={rowClass(p)} data-monitor-person={p.who} data-state={p.state}>
                {nameOf(p)}
                <span className={dotClass(p.state)} title={p.state === 'away' ? '화면을 벗어났어요' : '접속 중'} />
              </li>
            ))}
          </ul>
          <h2 className={styles.groupTitle}>
            미접속 학생 <span className={styles.count}>({offline.length})</span>
          </h2>
          <ul className={`${styles.list} ${styles.offList}`} data-monitor-offline="">
            {offline.map((p) => (
              <li key={p.who} className={rowClass(p)} data-monitor-person={p.who} data-state="off">
                {nameOf(p)}
              </li>
            ))}
          </ul>
        </aside>
        {coaching ? (
          <Suspense fallback={null}>
            <Coach
              room={room}
              who={coaching.who}
              label={coaching.label}
              start={coaching.start}
              studentView={coachView}
              mainEngine={engine}
              onBack={() => toGrid()}
              apiRef={coachApi}
            />
          </Suspense>
        ) : groupMode ? (
          <main className={styles.grid} data-monitor-group="">
            <div className={styles.empty}>
              <p>모둠 활동 중에는 모둠 카드에서 볼 수 있어요.</p>
            </div>
          </main>
        ) : (
          <main className={styles.grid} data-monitor-grid="">
            {online.length === 0 ? (
              <div className={styles.empty} data-monitor-empty="">
                <span className={styles.emptyMark} aria-hidden="true">
                  !
                </span>
                <p>모니터링할 수 있는 학생이 없어요.</p>
              </div>
            ) : (
              online.map((p) => {
                const inner = (
                  <>
                    <span className={styles.tag}>
                      <span className={styles.tagName}>{p.label}</span>
                      <span className={dotClass(p.state)} aria-label={p.state === 'away' ? '화면을 벗어났어요' : '접속 중'} />
                    </span>
                    <canvas className={styles.thumb} aria-hidden="true" />
                  </>
                )
                const shared = { ref: refFor(p.who), className: styles.card, 'data-monitor-card': p.who, 'data-state': p.state === 'away' ? 'away' : 'on' }
                return (
                  <button key={p.who} type="button" {...shared} onClick={pickCard}>
                    {inner}
                  </button>
                )
              })
            )}
          </main>
        )}
      </div>
      {asking && (
        <div data-monitor-ask="">
          <ConfirmDialog
            message={MSG_UNSAVED}
            okLabel="닫기"
            cancelLabel="계속 쓰기"
            danger
            onOk={() => {
              const next = asking.then
              setAsking(null)
              next()
            }}
            onCancel={() => setAsking(null)}
          />
        </div>
      )}
      {debug && probe && (
        <p className={styles.debug} data-monitor-debug="">
          그린 학생 {probe.drawn} · 1초에 {probe.perSecond}장 · 한 장 {probe.avgMs}ms · 듣기 {probe.listeners}
        </p>
      )}
    </div>
  )
}
