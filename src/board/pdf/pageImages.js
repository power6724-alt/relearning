// 페이지 그림 창고 + PDF 그리기 작업 줄 세우기.  (docs/board-design.md 5장 "PDF 그림 만들기", 8.3)
//
// 하는 일
//   - "이 페이지들의 전체 그림(base)을 이 크기로 갖고 싶다"는 목표를 받아, PdfDoc.render로 그려 두고 내준다.
//   - 지금 보이는 부분만 현재 배율로 그린 그림(detail) 한 장과, 썸네일처럼 한 번 그리고 마는 그림도 맡는다.
//   - 급한 것부터 한 번에 하나씩 그린다: 현재 페이지 base > detail > 앞뒤 페이지 base > 한 번 그리기.
//   - 더 급한 일이 생기면 돌고 있던 일을 취소하지 않고 "멈췄다가" 나중에 이어서 한다.
//   - 펜이 닿아 있거나 손가락으로 확대·이동하는 동안에는 쉰다(펜이 끊기지 않게). 취소는 결과를 쓸 수 없을 때만 한다.
//
// 이 파일은 pdf.js도, window·document·타이머도 직접 쓰지 않는다. 필요한 것은 모두 인자로 받는다.
// 그래서 가짜 PdfDoc과 가짜 시계로 Node에서 시험한다 (tests/unit/pdf-pageImages.test.js).
//
// 캔버스의 주인: PdfDoc.render에서 받은 캔버스는 모두 이 창고의 것이고, 버릴 때 width = height = 0으로 비운다.
// getBase()·getDetail()이 내준 캔버스는 "지금 이 순간"에만 쓸 것(다음 알림이나 다음 명령 뒤에는 비워져 있을 수 있다).
// renderOnce()가 돌려준 캔버스만 받은 쪽의 것이다.
import { RENDER } from '../config.js'

/** 목표와 가진 그림의 가로가 이만큼(기기 px)까지 다르면 같은 크기로 본다. 더 다르면 새로 그린다 */
const SAME_WIDTH_PX = 0.5
/** detail 요청끼리 "같은 요청"인지 볼 때의 가로 오차 (계산 오차만 봐준다) */
const SAME_DETAIL_WIDTH_PX = 1e-6

// 급한 순서 (작을수록 먼저)
const PRIORITY_CURRENT = 0
const PRIORITY_DETAIL = 1
const PRIORITY_NEIGHBOR = 2 // + 앞뒤 페이지 목록에서의 차례
const PRIORITY_ONCE = 1000

const CANCEL_NAME = 'RenderingCancelledException' // pdfDoc.js의 isRenderCancelled가 알아보는 이름

const noop = () => {}

function isCancelError(error) {
  return error?.name === CANCEL_NAME
}

function cancelError(pageIndex) {
  const error = new Error(`${pageIndex + 1}쪽 그리기를 그만두었습니다`)
  error.name = CANCEL_NAME
  return error
}

function releaseCanvas(canvas) {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

/** 0·90·180·270으로 맞춘다. 90의 배수가 아니면 null */
function normalizeRotation(value) {
  if (!Number.isInteger(value) || value % 90 !== 0) return null
  return ((value % 360) + 360) % 360
}

function normalizeTarget(raw) {
  if (!raw || !Number.isInteger(raw.pageIndex) || raw.pageIndex < 0) return null
  if (!(Number.isFinite(raw.widthPx) && raw.widthPx > 0)) return null
  const userRotation = normalizeRotation(raw.userRotation ?? 0)
  if (userRotation === null) return null
  return { pageIndex: raw.pageIndex, userRotation, widthPx: raw.widthPx }
}

function normalizeDetail(raw) {
  const target = normalizeTarget(raw)
  const region = raw?.region
  if (!target || !region) return null
  if (![region.x, region.y, region.w, region.h].every(Number.isFinite)) return null
  return { ...target, region: Object.freeze({ x: region.x, y: region.y, w: region.w, h: region.h }) }
}

const sameWidth = (a, b) => Math.abs(a - b) <= SAME_WIDTH_PX

/** base 목표·작업·실패 기록이 "같은 그림"을 가리키는가 */
function sameBase(a, b) {
  return a.pageIndex === b.pageIndex && a.userRotation === b.userRotation && sameWidth(a.widthPx, b.widthPx)
}

function sameDetail(a, b) {
  return (
    a.pageIndex === b.pageIndex &&
    a.userRotation === b.userRotation &&
    Math.abs(a.widthPx - b.widthPx) <= SAME_DETAIL_WIDTH_PX &&
    a.region.x === b.region.x &&
    a.region.y === b.region.y &&
    a.region.w === b.region.w &&
    a.region.h === b.region.h
  )
}

/**
 * @typedef {{ pageIndex: number, userRotation?: number, widthPx: number }} PageTarget
 *   pageIndex는 0부터. widthPx는 그 방향으로 놓은 페이지 전체의 가로(기기 px, 소수 가능)
 * @typedef {{ x: number, y: number, w: number, h: number }} PixelRect 정수, 기기 px
 * @typedef {{ kind: 'base' | 'detail' | 'status', pageIndex: number }} PageImagesUpdate
 */

/**
 * 페이지 그림 창고를 만든다. 문서 하나(setDocument)의 그림을 맡는다.
 * @param {Object} [options]
 * @param {(update: PageImagesUpdate) => void} [options.onUpdate] 그림이 준비될 때('base'·'detail')와 status가 바뀔 때('status')마다
 * @param {() => number} [options.now] 밀리초 시계 (걸린 시간을 잴 때만 쓴다)
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimeout]
 * @param {(id: unknown) => void} [options.clearTimeout]
 * @returns {Object} setDocument, setTargets, getBase, requestDetail, clearDetail, getDetail, renderOnce, status, error, setHold, dropAll, destroy, stats
 */
export function createPageImages({
  onUpdate = noop,
  now = () => performance.now(),
  setTimeout: setTimer = globalThis.setTimeout,
  clearTimeout: clearTimer = globalThis.clearTimeout,
} = {}) {
  let doc = null
  let generation = 0 // setDocument·dropAll·destroy마다 오른다. 옛 세대의 작업은 결과도 오류도 버린다
  let destroyed = false

  let targets = [] // 목표. current가 맨 앞, 그 뒤로 neighbors가 받은 순서대로
  let current = null
  const bases = new Map() // pageIndex → { canvas, widthPx, heightPx, userRotation, info }
  const failures = new Map() // pageIndex → { error | null, userRotation, widthPx } 같은 목표를 되풀이해 그리지 않게
  let detail = null // 다 그려진 detail 한 장 { canvas, pageIndex, userRotation, widthPx, region }
  let detailFailure = null // 실패한 detail 요청 (같은 요청을 되풀이하지 않게)

  let jobs = [] // 살아 있는 작업: 줄 서 있는 것(handle 없음)과 시작한 것(handle 있음)
  let jobSeq = 0
  let hold = false
  let quietTimer = null // 펜을 뗀 뒤 조용히 기다리는 시간 (RENDER.penQuietMs)
  let blockedGeneration = -1 // dropAll이 cleanupAll을 기다리는 동안은 아무것도 시작하지 않는다

  const cleanupQueue = new Set() // 이번 차례가 끝날 때 "해석된 그림을 내려도 되는지" 볼 페이지
  const lastStatus = new Map() // pageIndex → 마지막으로 알린 status ('idle'은 넣지 않는다)
  const queue = [] // 알릴 일. 안쪽 상태를 다 고친 뒤에 한꺼번에 알린다
  let flushing = false

  const counts = { started: 0, done: 0, failed: 0, cancelled: 0, pauses: 0, invalidTargets: 0 }
  const lastMs = { base: null, detail: null, once: null }
  let lastError = null

  // ── 알림 ────────────────────────────────────────────────────────────────
  function emit(kind, pageIndex) {
    queue.push({ kind, pageIndex })
  }

  function flush() {
    if (flushing) return // 알림을 받은 쪽이 다시 명령을 불렀을 때: 바깥 차례가 이어서 알린다
    flushing = true
    let thrown = null
    try {
      while (queue.length && !destroyed) {
        const update = queue.shift()
        try {
          onUpdate(update)
        } catch (error) {
          thrown ||= { error } // 나머지 알림은 마저 보내고, 처음 난 오류를 끝에 다시 던진다
        }
      }
    } finally {
      flushing = false
      if (destroyed) queue.length = 0
    }
    if (thrown) throw thrown.error
  }

  function statusOf(pageIndex) {
    if (bases.has(pageIndex)) return 'ready' // 크기가 다른 옛 그림이라도 보여 줄 것이 있으면 ready
    if (failures.get(pageIndex)?.error) return 'error'
    if (jobs.some((job) => job.kind === 'base' && job.pageIndex === pageIndex)) return 'rendering'
    return 'idle'
  }

  function syncStatus() {
    const pages = new Set([...lastStatus.keys(), ...bases.keys(), ...failures.keys()])
    for (const job of jobs) if (job.kind === 'base') pages.add(job.pageIndex)
    for (const pageIndex of pages) {
      const next = statusOf(pageIndex)
      if (next === (lastStatus.get(pageIndex) ?? 'idle')) continue
      if (next === 'idle') lastStatus.delete(pageIndex)
      else lastStatus.set(pageIndex, next)
      emit('status', pageIndex)
    }
  }

  // ── 가진 그림 ───────────────────────────────────────────────────────────
  const targetOf = (pageIndex) => targets.find((target) => target.pageIndex === pageIndex) ?? null

  /** 내줄 정보({ canvas, widthPx, heightPx, userRotation, exact })를 목표에 맞춰 고친다 */
  function refreshBase(pageIndex) {
    const base = bases.get(pageIndex)
    if (!base) return
    const target = targetOf(pageIndex)
    const exact = Boolean(target) && sameBase(target, { pageIndex, ...base })
    if (base.info?.exact === exact) return
    base.info = Object.freeze({
      canvas: base.canvas,
      widthPx: base.widthPx,
      heightPx: base.heightPx,
      userRotation: base.userRotation,
      exact,
    })
  }

  function releaseEverything() {
    for (const base of bases.values()) releaseCanvas(base.canvas)
    bases.clear()
    failures.clear()
    if (detail) releaseCanvas(detail.canvas)
    detail = null
    detailFailure = null
  }

  // ── 작업 ────────────────────────────────────────────────────────────────
  function addJob(fields) {
    const job = {
      kind: 'base', // 'base' | 'detail' | 'once'
      pageIndex: 0,
      userRotation: 0,
      widthPx: 0,
      region: null,
      priority: PRIORITY_ONCE,
      seq: (jobSeq += 1),
      resolve: null, // once 작업만: 부른 쪽에 돌려준 약속
      reject: null,
      promise: null,
      ...fields,
      doc,
      generation,
      alive: true,
      handle: null,
      paused: false,
      startedAt: 0,
    }
    jobs.push(job)
    return job
  }

  function retire(job) {
    job.alive = false
    const at = jobs.indexOf(job)
    if (at >= 0) jobs.splice(at, 1)
    // 시작했던 작업이 끝났다: 그 페이지의 해석된 그림을 내려도 되는지 이번 차례 끝에 본다
    if (job.handle && job.doc === doc) cleanupQueue.add(job.pageIndex)
  }

  /** 결과를 쓸 수 없게 된 작업을 그만둔다 (멈춤과 다르다. 그리던 것을 버린다) */
  function cancelJob(job, { rejectOnce = true } = {}) {
    if (!job.alive) return
    retire(job)
    counts.cancelled += 1
    job.handle?.cancel()
    if (job.kind === 'once' && rejectOnce) {
      job.promise?.catch(noop)
      job.reject(cancelError(job.pageIndex))
    }
  }

  function recordFailure(job, error) {
    retire(job)
    const cancelled = isCancelError(error) // 우리가 취소하지 않았는데 온 취소: 문서가 닫혔다
    if (cancelled) counts.cancelled += 1
    else {
      counts.failed += 1
      lastError = error
    }
    if (job.kind === 'base') {
      // 같은 목표를 다시 그리지 않는다(목표가 바뀌거나 dropAll을 부를 때까지). 취소는 'error'로 치지 않는다
      failures.set(job.pageIndex, {
        error: cancelled ? null : error,
        userRotation: job.userRotation,
        widthPx: job.widthPx,
      })
    } else if (job.kind === 'detail') {
      detailFailure = { pageIndex: job.pageIndex, userRotation: job.userRotation, widthPx: job.widthPx, region: job.region }
    } else {
      if (cancelled) job.promise?.catch(noop)
      job.reject(error)
    }
  }

  function onJobDone(job, canvas, size) {
    if (!job.alive) {
      releaseCanvas(canvas) // 취소했거나 옛 세대의 작업이 뒤늦게 낸 결과: 쓰지 않고 비운다
      return
    }
    retire(job)
    counts.done += 1
    lastMs[job.kind] = now() - job.startedAt
    if (job.kind === 'base') {
      // 그림의 정확한 크기(소수). 캔버스는 이것을 올림한 크기라서 canvas.width와 다를 수 있다
      const turned = job.userRotation % 180 !== 0
      const unitW = turned ? size.height : size.width
      const unitH = turned ? size.width : size.height
      const old = bases.get(job.pageIndex)
      bases.set(job.pageIndex, {
        canvas,
        widthPx: job.widthPx,
        heightPx: unitH * (job.widthPx / unitW),
        userRotation: job.userRotation,
        info: null,
      })
      refreshBase(job.pageIndex)
      if (old) releaseCanvas(old.canvas) // 새 그림이 준비됐으니 옛 크기의 그림을 비운다
      emit('base', job.pageIndex)
    } else if (job.kind === 'detail') {
      if (detail) releaseCanvas(detail.canvas)
      detail = Object.freeze({
        canvas,
        pageIndex: job.pageIndex,
        userRotation: job.userRotation,
        widthPx: job.widthPx,
        region: job.region,
      })
      emit('detail', job.pageIndex)
    } else {
      job.resolve(canvas) // 이제 받은 쪽의 캔버스
    }
    commit()
  }

  function onJobFailed(job, error) {
    if (!job.alive) return // 우리가 취소한 작업이거나 옛 세대의 오류: 'error'로 알리지 않는다
    recordFailure(job, error)
    commit()
  }

  /** 줄 서 있던 작업을 시작한다. 시작하자마자 실패하면(크기가 맞지 않는 등) false */
  function startJob(job) {
    const source = job.doc
    let handle
    try {
      handle = source.render(job.pageIndex, {
        widthPx: job.widthPx,
        userRotation: job.userRotation,
        region: job.region,
      })
    } catch (error) {
      recordFailure(job, error)
      return false
    }
    job.handle = handle
    job.paused = false
    job.startedAt = now()
    counts.started += 1
    handle.promise.then(
      (canvas) => {
        if (job.kind !== 'base' || !job.alive) return onJobDone(job, canvas, null)
        // base는 정확한 세로 크기를 알아야 한다 (PdfDoc이 기억해 둔 값이라 바로 온다)
        return source.pageSize(job.pageIndex).then(
          (size) => onJobDone(job, canvas, size),
          (error) => {
            releaseCanvas(canvas)
            onJobFailed(job, error)
          },
        )
      },
      (error) => onJobFailed(job, error),
    )
    return true
  }

  /** 지금 돌아야 하는 작업 하나 (없으면 null) */
  function pickRunner() {
    if (blockedGeneration === generation) return null
    if (hold || quietTimer !== null) {
      // 쉬는 동안에도 하는 한 가지: 보여 줄 그림이 하나도 없는 현재 페이지 (빈 카드를 보고 있게 두지 않는다)
      if (!current || bases.has(current.pageIndex)) return null
      return jobs.find((job) => job.kind === 'base' && job.pageIndex === current.pageIndex) ?? null
    }
    let best = null
    for (const job of jobs) {
      if (!best || job.priority < best.priority || (job.priority === best.priority && job.seq < best.seq)) best = job
    }
    return best
  }

  /** 멈추지 않고 도는 작업이 언제나 하나 이하가 되게 맞춘다 */
  function pump() {
    if (destroyed || !doc) return
    for (;;) {
      const runner = pickRunner()
      // 먼저 나머지를 멈추고, 그다음에 하나를 돌린다
      for (const job of jobs) {
        if (job === runner || !job.handle || job.paused) continue
        job.paused = true
        counts.pauses += 1
        job.handle.setPaused(true)
      }
      if (!runner) return
      if (runner.handle) {
        if (runner.paused) {
          runner.paused = false
          runner.handle.setPaused(false)
        }
        return
      }
      if (startJob(runner)) return
    }
  }

  /** 현재 페이지만 해석된 채로 두고(확대했을 때 빨리 그리려고), 나머지는 그리기가 끝나면 메모리를 돌려준다 */
  function runCleanups() {
    if (!cleanupQueue.size) return
    const pages = [...cleanupQueue]
    cleanupQueue.clear()
    if (!doc) return
    for (const pageIndex of pages) {
      if (current?.pageIndex === pageIndex) continue
      if (jobs.some((job) => job.handle && job.pageIndex === pageIndex)) continue // 끝나면 다시 본다
      try {
        doc.cleanup(pageIndex)
      } catch {
        // 내리지 못해도 그림에는 지장이 없다
      }
    }
  }

  /** 명령 하나(또는 작업 하나의 끝)를 마무리한다: 줄 세우기 → 메모리 → 상태 → 알림 */
  function commit() {
    if (destroyed) return
    pump()
    runCleanups()
    syncStatus()
    flush()
  }

  /** 목표에 맞춰 가진 그림·실패 기록·base 작업을 정리하고, 모자란 그림을 그릴 작업을 줄 세운다 */
  function reconcile() {
    for (const [pageIndex, base] of bases) {
      const target = targetOf(pageIndex)
      if (target && target.userRotation === base.userRotation) {
        refreshBase(pageIndex)
        continue
      }
      // 목표에서 빠진 페이지, 회전이 달라진 페이지의 그림은 바로 비운다 (틀린 방향의 그림은 내주지 않는다)
      releaseCanvas(base.canvas)
      bases.delete(pageIndex)
    }
    for (const [pageIndex, failure] of failures) {
      const target = targetOf(pageIndex)
      if (!target || !sameBase(target, { pageIndex, ...failure })) failures.delete(pageIndex) // 목표가 바뀌었으니 다시 해 본다
    }
    for (const job of [...jobs]) {
      if (job.kind !== 'base') continue
      const target = targetOf(job.pageIndex)
      const wanted = target && sameBase(target, job) && !bases.get(job.pageIndex)?.info.exact
      if (!wanted) {
        cancelJob(job) // 크기·회전이 바뀌었거나 목표에서 빠졌다: 그려도 쓸 수 없다
        continue
      }
      job.priority = priorityOf(target)
      if (!job.handle) job.widthPx = target.widthPx
    }
    if (!doc) return
    for (const target of targets) {
      const { pageIndex } = target
      if (pageIndex >= doc.pageCount) continue // 이 문서에 없는 페이지 (자료를 바꾸는 사이의 옛 목표)
      if (bases.get(pageIndex)?.info.exact) continue
      if (failures.has(pageIndex)) continue
      if (jobs.some((job) => job.kind === 'base' && job.pageIndex === pageIndex)) continue
      addJob({ kind: 'base', ...target, priority: priorityOf(target) })
    }
  }

  function priorityOf(target) {
    if (target === current) return PRIORITY_CURRENT
    return PRIORITY_NEIGHBOR + targets.indexOf(target)
  }

  // ── 밖에서 부르는 것 ────────────────────────────────────────────────────

  /**
   * 문서를 바꾸거나(pdfDoc) 뗀다(null). 세대 번호를 올리고, 가진 그림과 진행 중인 작업을 모두 버린다.
   * 문서를 떼거나 다른 문서로 바꾸면 목표도 지운다. 문서가 없는 동안 받은 목표는 새 문서가 오면 바로 그린다.
   * @param {Object | null} pdfDoc pdfDoc.js의 PdfDoc
   */
  function setDocument(pdfDoc) {
    if (destroyed) return
    const next = pdfDoc ?? null
    if (next === doc) return
    const old = doc
    const leaving = new Set(jobs.filter((job) => job.handle).map((job) => job.pageIndex))
    if (current) leaving.add(current.pageIndex)

    generation += 1
    for (const job of [...jobs]) cancelJob(job)
    releaseEverything()
    cleanupQueue.clear()
    if (old) {
      targets = []
      current = null
      // 옛 문서를 열어 둔 채로 떼는 경우를 위해, 해석해 둔 페이지를 내려 달라고 해 둔다 (닫힌 문서면 아무 일도 없다)
      for (const pageIndex of leaving) {
        try {
          old.cleanup(pageIndex)
        } catch {
          // 이미 닫힌 문서
        }
      }
    }
    doc = next
    if (doc) reconcile()
    commit()
  }

  /**
   * "이 페이지들의 전체 그림(base)을 이 크기로 갖고 싶다". current가 가장 급하고 neighbors는 적힌 순서대로.
   * 목표에서 빠진 페이지의 그림과 회전이 달라진 그림은 바로 비운다. PDF가 아닌 판이면 current: null.
   * @param {{ current?: PageTarget | null, neighbors?: (PageTarget | null)[] }} [wanted]
   */
  function setTargets(wanted) {
    if (destroyed) return
    const previous = current
    const list = []
    const add = (raw) => {
      const target = normalizeTarget(raw)
      if (!target) {
        if (raw != null) counts.invalidTargets += 1
        return null
      }
      if (list.some((other) => other.pageIndex === target.pageIndex)) return null // 같은 페이지는 앞에 적힌 것만
      list.push(target)
      return target
    }
    current = add(wanted?.current)
    for (const raw of wanted?.neighbors ?? []) add(raw)
    targets = list
    // 실패했던 페이지로 넘어오면(현재 페이지가 되면) 한 번 더 그려 본다. 잠깐의 문제였을 수 있다
    if (current && current.pageIndex !== previous?.pageIndex) failures.delete(current.pageIndex)
    reconcile()

    // detail은 현재 페이지·회전의 것만 둔다
    const stray = (item) => !current || item.pageIndex !== current.pageIndex || item.userRotation !== current.userRotation
    if (detail && stray(detail)) {
      releaseCanvas(detail.canvas)
      detail = null
    }
    const pendingDetail = jobs.find((job) => job.kind === 'detail')
    if (pendingDetail && stray(pendingDetail)) cancelJob(pendingDetail)
    if (detailFailure && stray(detailFailure)) detailFailure = null

    // 현재 페이지가 아니게 된 페이지는 해석된 그림을 내린다 (그리는 중이면 그 작업이 끝날 때)
    if (previous && previous.pageIndex !== current?.pageIndex) cleanupQueue.add(previous.pageIndex)
    commit()
  }

  /**
   * 그 페이지의 전체 그림. 없거나 회전이 다르면 null.
   * widthPx·heightPx는 그 그림을 요청했을 때의 정확한 페이지 크기(소수)다. canvas.width가 아니다.
   * 목표 크기와 다르면 exact: false (늘려서 쓰고, 새 그림이 오면 'base' 알림이 온다).
   * @param {number} pageIndex
   * @param {number} [userRotation]
   * @returns {{ canvas: HTMLCanvasElement, widthPx: number, heightPx: number, userRotation: number, exact: boolean } | null}
   */
  function getBase(pageIndex, userRotation = 0) {
    const base = bases.get(pageIndex)
    if (!base || base.userRotation !== normalizeRotation(userRotation)) return null
    return base.info
  }

  /**
   * 보이는 부분(region)을 현재 배율(widthPx = 그 배율에서 페이지 전체의 가로)로 그려 달라고 한다.
   * 같은 요청이면 아무 일도 하지 않는다. 다른 요청은 앞 요청을 취소한다(다 그려진 옛 detail은 새것이 올 때까지 둔다).
   * @param {{ pageIndex: number, userRotation?: number, widthPx: number, region: PixelRect }} request
   */
  function requestDetail(request) {
    if (destroyed || !doc) return
    const wanted = normalizeDetail(request)
    if (!wanted || wanted.pageIndex >= doc.pageCount) return
    const pending = jobs.find((job) => job.kind === 'detail')
    if (pending) {
      if (sameDetail(pending, wanted)) return
      cancelJob(pending) // 새 요청이 앞 요청을 쓸모없게 했다
    }
    const have = (detail && sameDetail(detail, wanted)) || (detailFailure && sameDetail(detailFailure, wanted))
    if (!have) {
      detailFailure = null
      addJob({ kind: 'detail', ...wanted, priority: PRIORITY_DETAIL })
    }
    commit()
  }

  /** detail을 버린다 (그려 둔 것과 그리는 중인 것 모두) */
  function clearDetail() {
    if (destroyed) return
    const pending = jobs.find((job) => job.kind === 'detail')
    if (pending) cancelJob(pending)
    if (detail) releaseCanvas(detail.canvas)
    detail = null
    detailFailure = null
    commit()
  }

  /**
   * 다 그려진 detail (없으면 null).
   * @returns {{ canvas: HTMLCanvasElement, pageIndex: number, userRotation: number, widthPx: number, region: PixelRect } | null}
   */
  function getDetail() {
    return detail
  }

  /**
   * 한 번 그려서 돌려준다 (썸네일용). 가장 낮은 순위. 받은 쪽이 캔버스의 주인이다.
   * 문서가 바뀌거나 destroy()되면 취소 오류(isRenderCancelled)로 거절한다.
   * @param {{ pageIndex: number, userRotation?: number, widthPx: number }} request
   * @returns {Promise<HTMLCanvasElement>}
   */
  function renderOnce(request) {
    const target = normalizeTarget(request)
    if (destroyed) return Promise.reject(cancelError(target?.pageIndex ?? 0))
    if (!doc) return Promise.reject(new Error('renderOnce: 열려 있는 PDF 문서가 없습니다'))
    if (!target || target.pageIndex >= doc.pageCount) {
      return Promise.reject(new RangeError('renderOnce: pageIndex 또는 widthPx가 맞지 않습니다'))
    }
    const job = addJob({ kind: 'once', ...target, priority: PRIORITY_ONCE })
    job.promise = new Promise((resolve, reject) => {
      job.resolve = resolve
      job.reject = reject
    })
    commit()
    return job.promise
  }

  /**
   * 그 페이지 base의 상태. 그림이 하나라도 있으면(옛 크기라도) 'ready'.
   * @param {number} pageIndex
   * @returns {'idle' | 'rendering' | 'ready' | 'error'}
   */
  function status(pageIndex) {
    return destroyed ? 'idle' : statusOf(pageIndex)
  }

  /**
   * 그 페이지 base를 그리다 난 오류 (없으면 null). 같은 목표로는 다시 그리지 않는다.
   * 그 페이지의 목표(크기·회전)가 바뀌거나, 그 페이지로 넘어오거나(현재 페이지가 됨), dropAll()을 부르면 지우고 다시 그린다.
   * @param {number} pageIndex
   * @returns {Error | null}
   */
  function error(pageIndex) {
    return failures.get(pageIndex)?.error ?? null
  }

  /**
   * 쉬기. true: 펜이 닿아 있거나 손가락으로 확대·이동 중 — 새로 시작하지 않고, 돌던 작업은 멈춘다(취소하지 않는다).
   * 다만 보여 줄 그림이 하나도 없는 현재 페이지의 base는 계속 그린다.
   * false: RENDER.penQuietMs 뒤에 이어서 한다. 그 안에 다시 true가 오면 계속 쉰다.
   * @param {boolean} value
   */
  function setHold(value) {
    if (destroyed) return
    if (value) {
      if (quietTimer !== null) {
        clearTimer(quietTimer)
        quietTimer = null
      }
      if (hold) return
      hold = true
      commit()
      return
    }
    if (!hold) return
    hold = false
    quietTimer = setTimer(() => {
      quietTimer = null
      commit()
    }, RENDER.penQuietMs)
  }

  /**
   * GPU가 죽었다 살아났을 때: 가진 그림을 모두 버리고(죽은 그림이다), pdf.js가 풀어 둔 그림도 버리게 한 뒤
   * (PdfDoc.cleanupAll), 목표를 다시 그린다. 한 번 그리기(renderOnce)는 처음부터 다시 한다.
   * @returns {Promise<void>} 다시 그리기를 시작했을 때 풀린다
   */
  function dropAll() {
    if (destroyed) return Promise.resolve()
    generation += 1
    const mine = generation
    const source = doc
    const once = jobs.filter((job) => job.kind === 'once')
    for (const job of [...jobs]) cancelJob(job, { rejectOnce: false })
    releaseEverything()
    cleanupQueue.clear()
    for (const job of once) {
      addJob({
        kind: 'once',
        pageIndex: job.pageIndex,
        userRotation: job.userRotation,
        widthPx: job.widthPx,
        priority: PRIORITY_ONCE,
        seq: job.seq,
        resolve: job.resolve,
        reject: job.reject,
        promise: job.promise,
      })
    }
    reconcile()
    if (!source) {
      commit()
      return Promise.resolve()
    }
    blockedGeneration = mine
    let cleaned
    try {
      cleaned = Promise.resolve(source.cleanupAll())
    } catch (error) {
      cleaned = Promise.reject(error)
    }
    const restarted = cleaned.catch(noop).then(() => {
      if (destroyed || generation !== mine) return // 그 사이에 문서가 바뀌었거나 다시 dropAll이 왔다
      blockedGeneration = -1
      commit()
    })
    commit()
    return restarted
  }

  /** 끝낸다. 작업을 모두 취소하고 그림을 비운다. 이 뒤로는 onUpdate를 부르지 않는다. 문서는 닫지 않는다(연 쪽이 닫는다). */
  function destroy() {
    if (destroyed) return
    generation += 1
    for (const job of [...jobs]) cancelJob(job)
    releaseEverything()
    if (quietTimer !== null) clearTimer(quietTimer)
    quietTimer = null
    cleanupQueue.clear()
    lastStatus.clear()
    queue.length = 0
    targets = []
    current = null
    doc = null
    destroyed = true
  }

  /**
   * 점검용 숫자 (숫자판·시험에서 본다).
   * @returns {Object}
   */
  function stats() {
    return {
      generation,
      hold,
      quiet: quietTimer !== null,
      blocked: blockedGeneration === generation,
      jobs: jobs.map((job) => ({
        kind: job.kind,
        pageIndex: job.pageIndex,
        widthPx: job.widthPx,
        started: Boolean(job.handle),
        paused: job.paused,
      })),
      bases: [...bases].map(([pageIndex, base]) => ({
        pageIndex,
        width: base.canvas.width,
        height: base.canvas.height,
        exact: base.info.exact,
      })),
      detail: detail ? { pageIndex: detail.pageIndex, width: detail.canvas.width, height: detail.canvas.height } : null,
      counts: { ...counts },
      lastMs: { ...lastMs },
      lastError: lastError ? String(lastError.message ?? lastError) : null,
    }
  }

  return {
    setDocument,
    setTargets,
    getBase,
    requestDetail,
    clearDetail,
    getDetail,
    renderOnce,
    status,
    error,
    setHold,
    dropAll,
    destroy,
    stats,
  }
}
