// 선생님 화면의 모둠 카드마다 그 모둠 판의 작은 화면 (docs/board-design.md 22.5 "진행 중": 작은 화면이 보여 주는 쪽).
// 화면 녹화가 아니라 필기 자료를 작게 그린 것이다: 모니터링(21.3, Monitor.jsx)의 그리기(paintEntries)를 함께 쓴다.
// 보여 주는 쪽(groupPages.js): 그 모둠에서 접속한 사람이 가장 많이 보는 쪽(접속 기록의 v: 모둠 판이 싣는다. 진행 중일 때만).
// 그런 사람이 없으면(TV·클래스보드·결과 격자, 모두 나감) 글씨가 가장 많은 쪽: 그 모둠의 필기를 한 번 읽어 센다(진행 중에는 1분 30초마다 다시).
// 그것도 모르면 마지막으로 보여 준 쪽, 처음에는 m1의 1쪽.
// 모둠 활동이 막 시작되면 모둠원의 v는 아직 수업 판의 자리다(자료 키가 겹친다): 시작할 때의 값은 모둠 판이 새 값을 알려 올 때까지 세지 않는다.
// 카드가 화면에 보이는 동안만 그 쪽(gink/{방}/{자료}/{모둠}/{판 자료}/{쪽})을 듣고, 쓴 사람마다 층 하나로 그린다. 한 카드는 1초에 2번까지만 다시 그린다.
// 교재 쪽 그림은 수업 화면의 엔진이 그 문서를 열어 두었을 때만 받는다(대개 모둠 활동 중에는 열려 있지 않다): 없으면 쪽 테두리와 "교재 제목 · n쪽".
import { useCallback, useEffect, useRef, useState } from 'react'
import { get, onChildAdded, onChildChanged, onChildRemoved, ref } from 'firebase/database'
import { BOARD_H, BOARD_W, CARD, COLORS } from '../../../board/config.js'
import { parseEntry } from '../../../board/engine/materials.js'
import { canvasMeasure, createLayoutCache } from '../../../board/objects/objectLayout.js'
import { createEntryDecoder, paintItems } from '../../../board/render/paintEntries.js'
import { layoutPage } from '../../../board/view/layout.js'
import { guestWho } from '../../../lib/codes.js'
import { db } from '../../../lib/firebase.js'
import { groupKey, membersOf } from '../../../lib/groups.js'
import { busiestPage, freshViews, pickPage, staleViews } from './groupPages.js'
import { useServerOffset } from './useActivity.js'

export { pickPage }

const THUMB_CSS_W = 320 // 그림 폭 (CSS px)
const MAX_DPR = 1.5
const MIN_GAP_MS = 500 // 한 카드를 다시 그리는 가장 짧은 간격 (1초에 2번)
const BOARD = Object.freeze({ x: 0, y: 0, w: BOARD_W, h: BOARD_H })
const DEFAULT_ASPECT = 16 / 9
const BUSIEST_AGAIN_MS = 90 * 1000 // 진행 중: 글씨가 가장 많은 쪽을 다시 세는 간격
const FRESH_START_MS = 20 * 1000 // 이보다 최근에 시작한 활동이면, 시작할 때의 v는 수업 판의 자리로 본다

const pageKey = (pageIndex) => `p${String(pageIndex + 1).padStart(3, '0')}`

/** { ID: 글자열 } → [[ID, 글자열], …] ID순 (화면과 같은 그리는 순서) */
function entriesOf(value) {
  if (!value || typeof value !== 'object') return []
  const list = Object.entries(value).filter(([, data]) => typeof data === 'string')
  list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return list
}

/** 캔버스를 버린다 (태블릿 메모리) */
function release(canvas) {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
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
 * 작은 화면을 그리는 곳 (React 밖). 카드마다 캔버스 하나와 그 쪽의 듣기 하나.
 * @param {{ room: string, act: string, engineOf: () => object | null }} options engineOf: 수업 화면의 엔진(교재 쪽 그림)
 */
export function createGroupPainter({ room, act, engineOf }) {
  const dpr = Math.min(MAX_DPR, Math.max(1, globalThis.devicePixelRatio || 1))
  const W = Math.round(THUMB_CSS_W * dpr)
  const H = Math.round((W * BOARD_H) / BOARD_W)
  const S = W / BOARD_W
  const cards = new Map() // g → { el, canvas, target, visible, stops, listenKey, layers: Map(쓴 사람 → entries), decoders, dirty, last, draws }
  const pictures = new Map() // '파일/쪽' → 캔버스 | null | undefined(받는 중)
  let layouts = null
  let raf = 0
  let timer = null
  let destroyed = false
  const observer =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver((list) => {
          for (const item of list) {
            for (const [g, card] of cards) {
              if (card.el !== item.target) continue
              card.visible = item.isIntersecting
              sync(g, card)
            }
          }
        })
      : null

  const layoutCache = () => (layouts ??= createLayoutCache(canvasMeasure(document.createElement('canvas').getContext('2d'))))
  const schedule = () => {
    if (destroyed || raf) return
    raf = requestAnimationFrame(frame)
  }

  function close(card) {
    for (const stop of card.stops.splice(0)) stop()
    card.listenKey = null
    card.layers = new Map()
    card.decoders = new Map()
  }
  /** 카드가 보이고 그릴 쪽이 정해져 있으면 그 쪽을 듣는다 (쪽이 바뀌면 듣기를 바꾼다) */
  function sync(g, card) {
    const want = card.visible && card.target ? `${g}/${card.target.material}/${pageKey(card.target.pageIndex)}` : null
    if (want === card.listenKey) return
    close(card)
    card.dirty = true
    schedule()
    if (!want) return
    card.listenKey = want
    const node = ref(db, `gink/${room}/${act}/${want}`)
    const put = (snapshot) => {
      card.layers.set(snapshot.key, entriesOf(snapshot.val()))
      card.dirty = true
      schedule()
    }
    const drop = (snapshot) => {
      card.layers.delete(snapshot.key)
      card.decoders.delete(snapshot.key)
      card.dirty = true
      schedule()
    }
    const quiet = () => {} // 옛 보안 규칙이면 빈 쪽으로 남는다
    card.stops.push(onChildAdded(node, put, quiet), onChildChanged(node, put, quiet), onChildRemoved(node, drop, quiet))
  }

  /** 교재 쪽 그림: 수업 화면의 엔진이 같은 교재 파일을 열어 두었을 때만 (캔버스 · null · undefined(받는 중)) */
  function picture(fileRef, pageIndex) {
    const key = `${fileRef}/${pageIndex}`
    if (pictures.has(key)) return pictures.get(key)
    const engine = engineOf()
    const lesson = engine?.getState?.().materials?.find((m) => m.kind === 'pdf' && m.fileRef === fileRef)
    if (!lesson || typeof engine.renderPageThumb !== 'function') {
      pictures.set(key, null)
      return null
    }
    pictures.set(key, undefined)
    engine.renderPageThumb(lesson.id, pageIndex, Math.ceil(CARD.maxImageW * S)).then(
      (canvas) => {
        if (destroyed) return release(canvas)
        pictures.set(key, canvas && canvas.width > 0 ? canvas : null)
        for (const card of cards.values()) card.dirty = true
        schedule()
      },
      () => pictures.set(key, null),
    )
    return undefined
  }

  /** 바탕: 화이트보드는 흰 판, 교재는 판 + 쪽 카드(쪽 그림 또는 테두리와 "제목 · n쪽") */
  function paintBase(ctx, target) {
    const record = target.record
    const px = (n) => Math.max(9, Math.round(n * dpr))
    if (!record || record.kind === 'whiteboard') {
      ctx.fillStyle = COLORS.paper
      ctx.fillRect(0, 0, W, H)
      return
    }
    ctx.fillStyle = COLORS.board
    ctx.fillRect(0, 0, W, H)
    const pic = record.fileRef ? picture(record.fileRef, target.pageIndex) : null
    const size = record.zs?.get(target.pageIndex) ?? record.z
    const aspect = pic ? pic.width / pic.height : size && size.width > 0 && size.height > 0 ? size.width / size.height : DEFAULT_ASPECT
    const { card, image } = layoutPage(aspect)
    ctx.fillStyle = COLORS.paper
    ctx.fillRect(card.x * S, card.y * S, card.w * S, card.h * S)
    ctx.strokeStyle = COLORS.cardBorder
    ctx.lineWidth = 1
    ctx.strokeRect(card.x * S + 0.5, card.y * S + 0.5, card.w * S - 1, card.h * S - 1)
    if (pic) {
      ctx.drawImage(pic, image.x * S, image.y * S, image.w * S, image.h * S)
      return
    }
    ctx.strokeStyle = COLORS.loadingText
    ctx.setLineDash([4 * dpr, 3 * dpr])
    ctx.strokeRect(image.x * S + 0.5, image.y * S + 0.5, image.w * S - 1, image.h * S - 1)
    ctx.setLineDash([])
    centerText(ctx, `${record.title || '교재'} · ${target.pageIndex + 1}쪽`, (image.x + image.w / 2) * S, (image.y + image.h / 2) * S, image.w * S - 12 * dpr, px(12), COLORS.loadingText)
  }

  function draw(card) {
    const ctx = card.canvas.getContext('2d')
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = 1
    paintBase(ctx, card.target)
    // 쓴 사람마다 층 하나: 선생님 층을 맨 아래에, 나머지는 키 순서로
    const owners = [...card.layers.keys()].sort((a, b) => (a === 't' ? -1 : b === 't' ? 1 : a < b ? -1 : a > b ? 1 : 0))
    const layers = owners.map((owner) => {
      let decoder = card.decoders.get(owner)
      if (!decoder) card.decoders.set(owner, (decoder = createEntryDecoder()))
      return decoder.decode(card.layers.get(owner))
    })
    if (layers.some((layer) => layer.strokes.length > 0 || layer.objects.length > 0)) paintItems(ctx, layers, BOARD, S, W, H, { layouts: layoutCache() })
    card.dirty = false
    card.last = performance.now()
    card.draws += 1
    card.el.dataset.draws = String(card.draws) // 브라우저 시험이 카드마다 다시 그린 수를 본다
  }

  function frame() {
    raf = 0
    if (destroyed) return
    if (timer !== null) clearTimeout(timer)
    timer = null
    const now = performance.now()
    let wait = Infinity
    for (const card of cards.values()) {
      if (!card.dirty || !card.target || !card.visible) continue
      const gap = card.last + MIN_GAP_MS - now
      if (gap > 0) {
        wait = Math.min(wait, gap)
        continue
      }
      draw(card)
    }
    if (wait < Infinity) timer = setTimeout(schedule, wait)
  }

  return {
    /** 카드의 작은 화면 자리(그 안에 캔버스를 만든다)를 붙인다. el이 null이면 뗀다 */
    attach(g, el) {
      if (destroyed) return
      const old = cards.get(g)
      if (old && old.el === el) return
      if (old) {
        close(old)
        observer?.unobserve(old.el)
        old.canvas.remove()
        release(old.canvas)
        cards.delete(g)
      }
      if (!el) return
      const canvas = document.createElement('canvas')
      canvas.width = W
      canvas.height = H
      canvas.className = el.dataset.canvasClass ?? ''
      el.prepend(canvas)
      const card = { el, canvas, target: old?.target ?? null, visible: !observer, stops: [], listenKey: null, layers: new Map(), decoders: new Map(), dirty: true, last: -Infinity, draws: 0 }
      cards.set(g, card)
      observer?.observe(el)
      sync(g, card)
    },
    /** 그 카드가 그릴 쪽 { material, pageIndex, record(자료 줄을 읽은 것) } */
    setTarget(g, target) {
      const card = cards.get(g)
      if (!card) return
      const same = card.target && card.target.material === target.material && card.target.pageIndex === target.pageIndex && card.target.line === target.line
      if (same) return
      card.target = target
      card.dirty = true
      sync(g, card)
      schedule()
    },
    /** 그 카드가 지금 그리는 쪽 (없으면 null) */
    targetOf(g) {
      return cards.get(g)?.target ?? null
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      cancelAnimationFrame(raf)
      if (timer !== null) clearTimeout(timer)
      observer?.disconnect()
      for (const card of cards.values()) {
        close(card)
        card.canvas.remove()
        release(card.canvas)
      }
      cards.clear()
      for (const canvas of pictures.values()) release(canvas)
      pictures.clear()
    },
  }
}

/**
 * 모둠 카드의 작은 화면들. 돌려준 함수로 카드의 자리(요소)마다 ref를 얻는다.
 * @param {{ room: string, act: string, activity: object | null | undefined, data: object, engine: object | null, active: boolean }} options
 *   activity: watchActivity의 값. data: useLessonData의 값(접속 상태·보는 곳). engine: 수업 화면의 엔진(교재 쪽 그림).
 *   active: 거짓이면 그리지도 듣지도 않는다(선생님이 모둠 판에 들어가 카드가 가려져 있을 때)
 * @returns {(g: string) => (el: HTMLElement | null) => void}
 */
export function useGroupThumbs({ room, act, activity, data, engine, active }) {
  const [painter, setPainter] = useState(null)
  const engineRef = useRef(engine)
  useEffect(() => {
    engineRef.current = engine
  })
  const shown = active && Boolean(activity?.cfg) && activity.state !== 'ready'
  const offset = useServerOffset()
  // 글씨가 가장 많은 쪽: 모둠 → { at, time } (읽는 중이면 at이 undefined). 다 읽으면 turn을 올려 다시 고른다
  const busiest = useRef(new Map())
  const [, setTurn] = useState(0)
  // 이번 활동이 시작될 때의 모둠원 v (그 값은 아직 수업 판의 자리다)
  const stale = useRef({ key: null, t0: null, views: new Map() })
  useEffect(() => {
    if (!shown) return undefined
    const made = createGroupPainter({ room, act, engineOf: () => engineRef.current })
    setPainter(made)
    return () => {
      made.destroy()
      setPainter((old) => (old === made ? null : old))
    }
  }, [room, act, shown])

  // 카드 자리마다 변하지 않는 ref 함수 (렌더마다 새 함수면 React가 떼었다 붙인다)
  const refs = useRef(new Map())
  const painterRef = useRef(painter)
  useEffect(() => {
    painterRef.current = painter
    if (!painter) return
    for (const [g, holder] of refs.current) if (holder.el) painter.attach(g, holder.el)
  }, [painter])
  // 카드마다 그릴 쪽을 정한다
  useEffect(() => {
    if (!painter || !activity?.cfg) return
    // 다른 모둠 수업·방으로 바뀌면 센 것을 버린다
    if (stale.current.key !== room + '/' + act) {
      busiest.current = new Map()
      stale.current = { key: room + '/' + act, t0: null, views: new Map() }
    }
    const running = activity.state === 'run'
    let views = new Map()
    if (running) {
      for (const s of data?.students ?? []) if (s.state !== 'off' && s.view) views.set(s.sid, s.view)
      for (const guest of data?.guests ?? []) if (guest.state !== 'off' && guest.view) views.set(guestWho(guest.uid), guest.view)
      // 새 활동(t0가 바뀜): 막 시작했으면 지금의 v는 수업 판의 자리로 본다. 화면을 새로 연 것이면(시작한 지 오래) 지금 값을 믿는다
      if (stale.current.t0 !== activity.t0) {
        const recent = typeof activity.t0 === 'number' && Date.now() + offset - activity.t0 < FRESH_START_MS
        stale.current = { key: stale.current.key, t0: activity.t0, views: recent ? staleViews(Object.keys(activity.who ?? {}), views) : new Map() }
      }
      views = freshViews(views, stale.current.views)
    }
    const members = membersOf(activity.who)
    const now = Date.now()
    for (let i = 1; i <= activity.cfg.n; i += 1) {
      const g = groupKey(i)
      const mats = activity.mats?.[g] ?? {}
      const watching = (members[g] ?? []).some((who) => views.has(who))
      const known = busiest.current.get(g)
      // 보는 모둠원이 없으면 글씨가 가장 많은 쪽을 센다 (한 번. 진행 중이면 가끔 다시)
      if (!watching && (!known || (running && known.at !== undefined && now - known.time > BUSIEST_AGAIN_MS))) {
        busiest.current.set(g, { at: known?.at, time: now })
        const counted = busiest.current
        get(ref(db, `gink/${room}/${act}/${g}`)).then(
          (snapshot) => {
            if (busiest.current !== counted) return // 그사이 다른 모둠 수업으로 바뀌었다
            counted.set(g, { at: busiestPage(snapshot.val(), mats), time: Date.now() })
            setTurn((n) => n + 1)
          },
          () => counted.set(g, { at: null, time: Date.now() }), // 옛 보안 규칙: 지난 쪽·1쪽 그대로
        )
      }
      const at = pickPage(members[g] ?? [], views, mats, painter.targetOf(g), watching ? null : (busiest.current.get(g)?.at ?? null))
      const line = mats[at.material] ?? null
      painter.setTarget(g, { ...at, line, record: parseEntry(line) })
    }
  })

  return useCallback((g) => {
    let holder = refs.current.get(g)
    if (!holder) {
      holder = {
        el: null,
        fn: (el) => {
          holder.el = el
          painterRef.current?.attach(g, el)
        },
      }
      refs.current.set(g, holder)
    }
    return holder.fn
  }, [])
}
