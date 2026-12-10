// 필기 캐시 한 장 (inkBase 또는 inkDetail). docs/board-design.md 5장 "필기 캐시를 고치는 규칙".
//
// 그림은 두 장까지 있다.
//   shown  지금 화면에 붙여도 되는 완성된 그림. 선이 더해지거나 빠지면 그 자리에서 고친다.
//   build  새 캔버스에 여러 프레임에 나눠 그리는 중인 그림. 다 그리면 shown과 바꿔 끼우고 옛 캔버스를 비운다.
//
// 지키는 것
//   - 다시 그리기는 언제나 "새 캔버스"에 한다. 그리는 동안에는 옛 그림을 계속 보여 준다.
//   - 그리는 동안 들어온 더하기·지우기는 ① shown에 바로 반영하고 ② 적어 두었다가, 스냅샷을 다 그린 뒤
//     바꿔 끼우기 전에 새 그림에 순서대로 반영한다.
//   - 반투명한 선(형광펜)이 두 번 칠해지지 않게, 부분 다시 그리기는 사각형을 지운 뒤 그 안만 다시 칠한다.
//   - getImageData를 부르지 않는다. 모든 컨텍스트는 { willReadFrequently: false }.
import { RENDER } from '../config.js'
import { strokeAlpha, strokeCssColor } from '../ink/stroke.js'
import { getStrokePath } from './strokePaths.js'
import { DIRTY_PAD_PX, boundsToRect, rectsIntersect } from './renderMath.js'

function releaseCanvas(canvas) {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

function sameGeom(a, b) {
  return (
    Boolean(a) &&
    Boolean(b) &&
    a.width === b.width &&
    a.height === b.height &&
    a.k === b.k &&
    a.ox === b.ox &&
    a.oy === b.oy
  )
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** 겹치는 사각형끼리 하나로 합쳐, 서로 겹치지 않는 사각형들로 만든다 */
function mergeRects(rects) {
  const out = []
  for (const rect of rects) {
    let merged = { ...rect }
    for (let i = 0; i < out.length; ) {
      if (rectsIntersect(out[i], merged)) {
        const other = out[i]
        merged = {
          x0: Math.min(other.x0, merged.x0),
          y0: Math.min(other.y0, merged.y0),
          x1: Math.max(other.x1, merged.x1),
          y1: Math.max(other.y1, merged.y1),
        }
        out.splice(i, 1)
        i = 0 // 커진 사각형이 앞의 것과 새로 겹칠 수 있다
      } else {
        i += 1
      }
    }
    out.push(merged)
  }
  return out
}

/**
 * @typedef {{ width: number, height: number, k: number, ox: number, oy: number }} InkGeometry
 *   캐시의 크기(기기 px)와 변환: 캐시 픽셀 = gu × k + o
 */

/**
 * 필기 캐시 한 장을 만든다.
 * @param {Object} [options]
 * @param {() => HTMLCanvasElement} [options.createCanvas] 새 캔버스 만들기 (시험에서 가짜로 바꾼다)
 * @param {(stroke: object) => Path2D} [options.getPath] 선의 윤곽 도형 (시험에서 가짜로 바꾼다)
 * @param {(canvas: HTMLCanvasElement) => void} [options.onPainted] 한 캔버스에 선을 칠한 묶음이 끝날 때마다 부른다
 *   (그리는 쪽이 그 캔버스의 밀린 그리기를 먼저 내보내는 데 쓴다. 이유는 boardRenderer.js의 flushPainted)
 * @returns {Object} canvas, ready, transform, shownTransform, config, rebuilding, dirty,
 *   configure, beginRebuild, step, cancelRebuild, add, remove, flush, has, release, stats
 */
export function createInkSurface({ createCanvas = () => document.createElement('canvas'), getPath = getStrokePath, onPainted = null } = {}) {
  /** @type {InkGeometry | null} 원하는 모양 */
  let config = null
  let shown = null // { canvas, ctx, geom, ids, maxId, dirty, pending }
  let build = null // 위와 같은 칸 + { snapshot, index, log }
  const counts = { rebuildStarts: 0, rebuildsDone: 0, restarts: 0, cancelled: 0, dirtyRepaints: 0, overflows: 0, fills: 0 }

  function newPicture(geom) {
    const canvas = createCanvas()
    canvas.width = geom.width
    canvas.height = geom.height
    const ctx = canvas.getContext('2d', { willReadFrequently: false })
    return {
      canvas,
      ctx,
      geom,
      ids: new Map(), // 이 그림에 들어 있는 선 (id → Stroke)
      maxId: '', // 이 그림에 들어온 적 있는 가장 큰 ID (지워도 내리지 않는다: 틀려도 "느린 쪽"으로만 틀린다)
      dirty: [], // 이번 프레임에 다시 그릴 사각형들
      pending: new Set(), // 더해졌지만 아직 칠하지 않은 선 (다음 flush에서 칠한다)
    }
  }

  /** 선 하나를 칠한다. 캐시 밖의 선은 건너뛴다(false) */
  function paint(pic, stroke) {
    const { geom, ctx } = pic
    if (!boundsToRect(stroke.bounds, geom)) return false
    ctx.setTransform(geom.k, 0, 0, geom.k, geom.ox, geom.oy)
    ctx.globalAlpha = strokeAlpha(stroke)
    ctx.fillStyle = strokeCssColor(stroke)
    ctx.fill(getPath(stroke))
    counts.fills += 1
    pic.painted = true
    return true
  }

  /** 이 그림에 선을 칠한 묶음이 끝났다 (같은 선을 다른 캔버스에 칠하기 전에 알린다) */
  function donePainting(pic) {
    if (!pic || !pic.painted) return
    pic.painted = false
    if (onPainted) onPainted(pic.canvas)
  }

  function markDirty(pic, bounds) {
    const rect = boundsToRect(bounds, pic.geom, DIRTY_PAD_PX)
    if (rect) pic.dirty.push(rect)
  }

  function addTo(pic, stroke, isTopmost) {
    // 맨 위에 그냥 덧칠해도 되는 것은 "이 그림의 모든 선보다 ID가 큰 새 선"뿐이다
    const top = isTopmost && stroke.id > pic.maxId && !pic.ids.has(stroke.id)
    pic.ids.set(stroke.id, stroke)
    if (stroke.id > pic.maxId) pic.maxId = stroke.id
    if (top) {
      paint(pic, stroke)
    } else {
      markDirty(pic, stroke.bounds)
      pic.pending.add(stroke.id)
    }
  }

  function removeFrom(pic, stroke) {
    if (!pic.ids.has(stroke.id)) return
    pic.ids.delete(stroke.id)
    pic.pending.delete(stroke.id)
    markDirty(pic, stroke.bounds)
  }

  /**
   * 모아 둔 사각형을 지우고, 겹치는 선들을 ID순으로 다시 칠한다.
   * @returns {'none' | 'repainted' | 'overflow'} overflow: 다시 칠할 선이 limit보다 많아 아무것도 하지 않았다
   */
  function repaintDirty(pic, strokesInOrder, limit) {
    if (!pic.dirty.length) return 'none'
    const rects = mergeRects(pic.dirty)
    pic.dirty = []
    const hits = [] // [선, 그 선의 사각형]
    for (const stroke of strokesInOrder) {
      const rect = boundsToRect(stroke.bounds, pic.geom)
      if (!rect || !rects.some((dirty) => rectsIntersect(dirty, rect))) continue
      hits.push([stroke, rect])
      if (hits.length > limit) return 'overflow'
    }
    // 사각형마다 따로 자르고 칠한다. 사각형 하나로 자르면(정수 픽셀) 자르지 않고 칠한 것과 픽셀까지 같지만,
    // 여러 사각형을 한꺼번에 자르면 GPU가 선 가장자리를 조금 다르게 칠한다(실제 크롬에서 확인).
    const { ctx } = pic
    for (const r of rects) {
      ctx.save()
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.beginPath()
      ctx.rect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0)
      ctx.clip()
      ctx.clearRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0)
      for (const [stroke, rect] of hits) if (rectsIntersect(r, rect)) paint(pic, stroke)
      ctx.restore()
    }
    pic.pending.clear()
    counts.dirtyRepaints += 1
    return 'repainted'
  }

  function startBuild(strokes) {
    if (build) releaseCanvas(build.canvas)
    build = newPicture(config)
    build.snapshot = strokes
    build.index = 0
    build.log = []
    for (const stroke of strokes) {
      build.ids.set(stroke.id, stroke)
      if (stroke.id > build.maxId) build.maxId = stroke.id
    }
  }

  /** 적어 둔 변경이 너무 많다: 스냅샷 + 변경 = 지금의 목록으로 처음부터 다시 그린다 */
  function restartBuild() {
    const now = new Map()
    for (const stroke of build.snapshot) now.set(stroke.id, stroke)
    for (const entry of build.log) {
      if (entry.add) now.set(entry.add.id, entry.add)
      else now.delete(entry.remove.id)
    }
    counts.restarts += 1
    startBuild([...now.values()].sort(byId))
  }

  function logChange(entry) {
    build.log.push(entry)
    if (build.log.length > RENDER.rebuildLogMax) restartBuild()
  }

  function finishBuild() {
    // 그리는 동안 적어 둔 변경을 순서대로 반영한다
    for (const entry of build.log) {
      if (entry.add) addTo(build, entry.add, true)
      else removeFrom(build, entry.remove)
    }
    if (build.dirty.length) repaintDirty(build, [...build.ids.values()].sort(byId), Infinity)
    build.pending.clear()
    const old = shown
    shown = build
    shown.snapshot = null
    shown.log = null
    build = null
    if (old) releaseCanvas(old.canvas) // 바꿔 끼운 옛 캔버스는 그 자리에서 비운다
    counts.rebuildsDone += 1
  }

  return {
    /** 지금 화면에 붙여도 되는 캔버스 (처음 다시 그리기가 끝나기 전에는 null) */
    get canvas() {
      return shown ? shown.canvas : null
    },
    /** canvas의 모양 (없으면 null). configure로 모양을 바꿔도, 새 그림이 끝날 때까지는 옛 모양이다 */
    get transform() {
      return shown ? shown.geom : null
    },
    get shownTransform() {
      return shown ? shown.geom : null
    },
    /** 원하는 모양 (configure로 넣은 것. 없으면 null) */
    get config() {
      return config
    },
    /** 원하는 모양의 완성된 그림이 있는가 */
    get ready() {
      return shown !== null && !shown.stale && sameGeom(shown.geom, config)
    },
    /** 보이는 그림이 낡았는가: 한 번에 다시 칠하기에는 바뀐 선이 너무 많아 통째로 다시 그리기를 기다리는 중 */
    get stale() {
      return shown !== null && shown.stale === true
    },
    get rebuilding() {
      return build !== null
    },
    /** 다음 flush에서 다시 그릴 것이 있는가 */
    get dirty() {
      return shown !== null && shown.dirty.length > 0
    },

    /**
     * 원하는 모양을 바꾼다. 옛 그림은 새 그림이 끝날 때까지 canvas에 남는다(자기 모양은 shownTransform).
     * 다른 모양으로 그리던 것은 그만둔다. 새 그림은 beginRebuild를 불러야 그리기 시작한다.
     * @param {InkGeometry} geom
     */
    configure(geom) {
      const next = {
        width: Math.max(1, Math.round(geom.width)),
        height: Math.max(1, Math.round(geom.height)),
        k: geom.k,
        ox: geom.ox,
        oy: geom.oy,
      }
      if (sameGeom(config, next)) return
      config = next
      if (build && !sameGeom(build.geom, config)) {
        releaseCanvas(build.canvas)
        build = null
        counts.cancelled += 1
      }
    },

    /**
     * 통째로 다시 그리기를 시작한다: 지금의 선 목록(복사해 둔다)을 새 캔버스에 step()마다 조금씩 그린다.
     * @param {object[]} strokes ID순
     * @returns {boolean} configure를 아직 부르지 않았으면 false
     */
    beginRebuild(strokes) {
      if (!config) return false
      startBuild(strokes.slice())
      counts.rebuildStarts += 1
      return true
    },

    /**
     * 한 프레임 몫을 그린다 (조절점 약 maxPoints개).
     * 스냅샷을 다 그리면 적어 둔 변경을 반영하고 새 캔버스로 바꿔 끼운다.
     * @param {number} maxPoints
     * @returns {{ done: boolean, points: number }} done: 이번 호출에서 바꿔 끼웠다
     */
    step(maxPoints) {
      if (!build) return { done: false, points: 0 }
      let points = 0
      const pic = build
      const { snapshot } = build
      while (build.index < snapshot.length && points < maxPoints) {
        const stroke = snapshot[build.index]
        build.index += 1
        if (paint(build, stroke)) points += stroke.n
      }
      const done = build.index >= snapshot.length
      if (done) finishBuild()
      donePainting(pic)
      return { done, points }
    },

    /** 그리던 것을 그만둔다(결과를 쓸 수 없게 됐을 때). 원하는 모양은 지금 보이는 그림의 것으로 돌아간다 */
    cancelRebuild() {
      if (!build) return
      releaseCanvas(build.canvas)
      build = null
      counts.cancelled += 1
      // 낡은 그림의 모양으로는 돌아가지 않는다: 돌아가면 "준비됨"으로 보여서 다시 그리지 않은 채 낡은 그림이 남는다
      config = shown && !shown.stale ? shown.geom : null
    },

    /**
     * 선이 더해졌다. isTopmost(이 그림의 모든 선보다 ID가 큼)면 바로 위에 칠하고, 아니면 다음 flush에서
     * 그 자리를 다시 그린다. 다시 그리는 중이면 적어 둔다.
     * @param {object} stroke
     * @param {boolean} isTopmost
     */
    add(stroke, isTopmost) {
      if (shown) addTo(shown, stroke, Boolean(isTopmost))
      donePainting(shown)
      if (build) logChange({ add: stroke })
    },

    /**
     * 선이 빠졌다. 다음 flush에서 그 자리를 다시 그린다. 다시 그리는 중이면 적어 둔다.
     * @param {object} stroke
     */
    remove(stroke) {
      if (shown) removeFrom(shown, stroke)
      if (build) logChange({ remove: stroke })
    },

    /**
     * 이번 프레임에 모아 둔 사각형을 한 번에 다시 그린다. 다시 그릴 선이 RENDER.dirtyMaxStrokes보다 많으면
     * 통째로 다시 그리기를 시작한다(이미 그리는 중이면 그것이 끝나기를 기다린다).
     * @param {object[]} strokesInOrder 지금의 선 목록 (ID순)
     * @returns {boolean} 보이는 그림이 바뀌었으면 true
     */
    flush(strokesInOrder) {
      if (!shown) return false
      const result = repaintDirty(shown, strokesInOrder, RENDER.dirtyMaxStrokes)
      donePainting(shown)
      if (result !== 'overflow') return result === 'repainted'
      counts.overflows += 1
      // 이 그림은 이제 낡았다. 통째로 다시 그린 새 그림으로 바뀔 때까지 "준비됨"이 아니다
      shown.stale = true
      // 칠하지 못한 선은 "아직 이 그림에 없는 것"으로 둔다 (has()가 거짓말하지 않게)
      for (const id of shown.pending) shown.ids.delete(id)
      shown.pending.clear()
      if (!build && sameGeom(shown.geom, config)) {
        startBuild(strokesInOrder.slice())
        counts.rebuildStarts += 1
      }
      return false
    },

    /**
     * 그 선이 지금 보이는 그림에 칠해져 있는가.
     * @param {{ id: string }} stroke
     * @returns {boolean}
     */
    has(stroke) {
      return shown !== null && shown.ids.has(stroke.id) && !shown.pending.has(stroke.id)
    },

    /** 모두 비운다 (캔버스, 그리던 것, 원하는 모양) */
    release() {
      if (shown) releaseCanvas(shown.canvas)
      if (build) releaseCanvas(build.canvas)
      shown = null
      build = null
      config = null
    },

    /**
     * 점검용 숫자.
     * @returns {Object}
     */
    stats() {
      const size = (pic) => (pic ? { width: pic.canvas.width, height: pic.canvas.height } : null)
      return {
        shown: size(shown),
        build: size(build),
        ready: shown !== null && !shown.stale && sameGeom(shown.geom, config),
        stale: shown !== null && shown.stale === true,
        strokes: shown ? shown.ids.size : 0,
        progress: build ? { index: build.index, total: build.snapshot.length, log: build.log.length } : null,
        ...counts,
      }
    },
  }
}
