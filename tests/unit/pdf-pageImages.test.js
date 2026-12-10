// 페이지 그림 창고(pageImages.js) 시험. 가짜 PdfDoc과 가짜 시계로 Node에서 돈다.
// 가짜 PdfDoc의 render는 시험이 원하는 때에 끝내거나 실패시킬 수 있고, cancel·setPaused가 불린 것을 적어 둔다.
// 실제 pdf.js로 하는 시험은 tests/e2e/pdf.mjs.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createPageImages } from '../../src/board/pdf/pageImages.js'
import { RENDER } from '../../src/board/config.js'

// ── 도구 ───────────────────────────────────────────────────────────────────

let checks = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  checks++
}
const eq = (a, b, msg) => {
  assert.deepStrictEqual(a, b, msg)
  checks++
}
after(() => console.log(`pdf-pageImages: 확인 ${checks}건`))

/** 약속으로 이어진 일들이 모두 돌 때까지 기다린다 */
const flush = () => new Promise((resolve) => setImmediate(resolve))

/** 씨앗이 같으면 늘 같은 수열을 주는 난수 (mulberry32) */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function cancelError() {
  const error = new Error('취소')
  error.name = 'RenderingCancelledException'
  return error
}

/** 가짜 시계: 시간은 advance()로만 흐른다 */
function createClock() {
  let t = 0
  let seq = 0
  const timers = new Map()
  return {
    now: () => t,
    setTimeout(fn, ms) {
      seq += 1
      timers.set(seq, { at: t + ms, fn })
      return seq
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    advance(ms) {
      const end = t + ms
      for (;;) {
        let next = null
        for (const [id, timer] of timers) {
          if (timer.at <= end && (!next || timer.at < next.timer.at)) next = { id, timer }
        }
        if (!next) break
        timers.delete(next.id)
        t = next.timer.at
        next.timer.fn()
      }
      t = end
    },
    pending: () => timers.size,
  }
}

/**
 * 가짜 PdfDoc.
 *   renders: render가 불린 순서대로 { index, widthPx, userRotation, region, paused, cancelled, settled, pauseLog, canvas, finish(), fail(e) }
 *   log: ['cleanup', n] / ['cleanupAll']
 *   maxRunning: 멈추지 않고 동시에 돌던 그리기의 최댓값 (1을 넘으면 안 된다)
 *   late: true면 cancel()이 약속을 거절하지 않는다(취소한 뒤에 결과가 늦게 오는 상황을 만들 때)
 */
function createFakeDoc({ pageCount = 9, size = { width: 1920, height: 1080 }, late = false } = {}) {
  let canvasSeq = 0
  const doc = {
    pageCount,
    fingerprint: 'fake',
    renders: [],
    log: [],
    maxRunning: 0,
    late,
    throwOnRender: null,
    cleanupAllResult: () => Promise.resolve(),
    pageSize: (index) => Promise.resolve(typeof size === 'function' ? size(index) : size),
    render(index, { widthPx, userRotation = 0, region = null }) {
      if (doc.throwOnRender) throw doc.throwOnRender
      let settle = null
      const promise = new Promise((resolve, reject) => {
        settle = { resolve, reject }
      })
      const r = {
        index,
        widthPx,
        userRotation,
        region,
        paused: false,
        cancelled: false,
        settled: false,
        pauseLog: [],
        canvas: null,
        finish() {
          r.settled = true
          canvasSeq += 1
          r.canvas = {
            id: canvasSeq,
            width: region ? region.w : Math.ceil(widthPx),
            height: region ? region.h : Math.ceil((widthPx * 9) / 16),
          }
          settle.resolve(r.canvas)
          return r.canvas
        },
        fail(error) {
          r.settled = true
          settle.reject(error)
        },
      }
      doc.renders.push(r)
      note()
      return {
        promise,
        cancel() {
          if (r.settled || r.cancelled) return
          r.cancelled = true
          if (doc.late) return
          r.settled = true
          settle.reject(cancelError())
        },
        setPaused(value) {
          r.paused = Boolean(value)
          r.pauseLog.push(r.paused)
          note()
        },
      }
    },
    cleanup(index) {
      doc.log.push(['cleanup', index])
    },
    cleanupAll() {
      doc.log.push(['cleanupAll'])
      return doc.cleanupAllResult()
    },
    destroy: () => Promise.resolve(),
  }
  function note() {
    doc.maxRunning = Math.max(doc.maxRunning, running(doc).length)
  }
  return doc
}

/** 끝나지도 취소되지도 않은 그리기 */
const live = (doc) => doc.renders.filter((r) => !r.settled && !r.cancelled)
/** 그 가운데 멈춰 있지 않은 것 (언제나 하나 이하여야 한다) */
const running = (doc) => live(doc).filter((r) => !r.paused)
const cleanups = (doc) => doc.log.filter(([what]) => what === 'cleanup').map(([, index]) => index)
const released = (canvas) => canvas.width === 0 && canvas.height === 0

const target = (pageIndex, widthPx = 2000, userRotation = 0) => ({ pageIndex, userRotation, widthPx })
const detailOf = (pageIndex, x = 100, widthPx = 6000, userRotation = 0) => ({
  pageIndex,
  userRotation,
  widthPx,
  region: { x, y: 50, w: 800, h: 600 },
})

/** updates: 받은 알림 ('base:3' 꼴). statuses: status 알림을 받은 순간의 값 ('3:ready' 꼴) */
function setup(docOptions) {
  const clock = createClock()
  const updates = []
  const statuses = []
  const images = createPageImages({
    onUpdate(update) {
      updates.push(`${update.kind}:${update.pageIndex}`)
      if (update.kind === 'status') statuses.push(`${update.pageIndex}:${images.status(update.pageIndex)}`)
    },
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  })
  const doc = createFakeDoc(docOptions)
  return { images, doc, clock, updates, statuses }
}

/** 현재 페이지 base 하나를 다 그려 둔 상태로 만든다 */
async function withCurrentReady(pageIndex = 3, docOptions) {
  const ctx = setup(docOptions)
  ctx.images.setDocument(ctx.doc)
  ctx.images.setTargets({ current: target(pageIndex) })
  ctx.baseCanvas = ctx.doc.renders[0].finish()
  await flush()
  return ctx
}

// ── 시험 ───────────────────────────────────────────────────────────────────

test('급한 순서: 현재 페이지 base > detail > 앞뒤 페이지(적힌 순서) > 한 번 그리기', async () => {
  const { images, doc, updates } = setup()
  images.setDocument(doc)
  images.setTargets({ current: target(3), neighbors: [target(4), target(2)] })
  const once = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  images.requestDetail(detailOf(3))

  eq(doc.renders.length, 1, '처음에는 하나만 시작한다')
  eq([doc.renders[0].index, doc.renders[0].region], [3, null])
  eq([images.status(3), images.status(4), images.status(2), images.status(0)], ['rendering', 'rendering', 'rendering', 'idle'])

  doc.renders[0].finish()
  await flush()
  eq(doc.renders.length, 2)
  eq([doc.renders[1].index, doc.renders[1].region], [3, { x: 100, y: 50, w: 800, h: 600 }], '둘째는 detail')
  eq(doc.renders[1].widthPx, 6000)

  doc.renders[1].finish()
  await flush()
  eq([doc.renders[2].index, doc.renders[2].region], [4, null], '셋째는 먼저 적힌 이웃')

  doc.renders[2].finish()
  await flush()
  eq([doc.renders[3].index, doc.renders[3].region], [2, null], '넷째는 다음 이웃')

  doc.renders[3].finish()
  await flush()
  eq([doc.renders[4].index, doc.renders[4].widthPx], [0, 320], '마지막이 한 번 그리기')

  const thumb = doc.renders[4].finish()
  eq(await once, thumb, '한 번 그리기는 캔버스를 그대로 돌려준다')
  ok(!released(thumb), '돌려준 캔버스는 받은 쪽의 것이라 비우지 않는다')
  await flush()
  eq(doc.renders.length, 5)
  eq(doc.maxRunning, 1, '동시에 도는 그리기는 하나')
  eq([images.status(3), images.status(4), images.status(2)], ['ready', 'ready', 'ready'])
  // 알림: base마다 한 번, detail 한 번, status는 바뀔 때마다
  eq(updates.filter((u) => u.startsWith('base')), ['base:3', 'base:4', 'base:2'])
  eq(updates.filter((u) => u.startsWith('detail')), ['detail:3'])
  eq(updates.filter((u) => u.startsWith('status')), [
    'status:3', 'status:4', 'status:2', // idle → rendering
    'status:3', 'status:4', 'status:2', // rendering → ready
  ])
})

test('getBase: 요청한 정확한 크기(소수)를 돌려주고, 회전하면 세로 크기가 바뀐다', async () => {
  const { images, doc } = setup({ size: { width: 960, height: 540 } })
  images.setDocument(doc)
  eq(images.getBase(3, 0), null)
  images.setTargets({ current: target(3, 801.3), neighbors: [target(4, 500.5, 90)] })
  const c3 = doc.renders[0].finish()
  await flush()
  const c4 = doc.renders[1].finish()
  await flush()

  const base = images.getBase(3, 0)
  eq(base.canvas, c3)
  eq(base.widthPx, 801.3)
  ok(Math.abs(base.heightPx - (801.3 * 540) / 960) < 1e-9, `heightPx ${base.heightPx}`)
  eq([base.userRotation, base.exact], [0, true])
  eq(images.getBase(3), base, 'userRotation을 안 주면 0')
  eq(images.getBase(3, 0), base, '바뀐 것이 없으면 같은 객체')
  eq(images.getBase(3, 90), null, '회전이 다른 그림은 주지 않는다')
  eq(images.getBase(3, 360), base, '360은 0과 같다')

  const turned = images.getBase(4, 90)
  eq(turned.canvas, c4)
  ok(Math.abs(turned.heightPx - (500.5 * 960) / 540) < 1e-9, `돌린 페이지의 heightPx ${turned.heightPx}`)
  eq(doc.renders[1].userRotation, 90)
  eq(images.getBase(4, -270), turned, '-270은 90과 같다')
  eq(images.getBase(5, 0), null)
})

test('끼어들기: 더 급한 일이 오면 돌던 일을 취소하지 않고 멈췄다가 이어서 한다', async () => {
  const { images, doc } = await withCurrentReady(3)
  images.setTargets({ current: target(3), neighbors: [target(4)] })
  const neighbor = doc.renders[1]
  eq([neighbor.index, neighbor.paused], [4, false], '이웃 페이지를 그리는 중')

  images.requestDetail(detailOf(3))
  eq(neighbor.cancelled, false, '취소하지 않는다')
  eq(neighbor.pauseLog, [true], '멈춘다')
  const detail = doc.renders[2]
  eq([detail.index, detail.region.x, detail.paused], [3, 100, false], 'detail이 먼저 돈다')
  eq(running(doc).length, 1)

  detail.finish()
  await flush()
  eq(neighbor.pauseLog, [true, false], 'detail이 끝나면 이어서 한다')
  eq(doc.renders.length, 3, '이웃을 처음부터 다시 그리지 않는다')
  neighbor.finish()
  await flush()
  ok(images.getBase(4, 0), '이웃 그림이 준비됐다')
  eq(doc.maxRunning, 1)
})

test('끼어들기: 한 번 그리기는 무엇에든 밀린다. 멈춘 것이 둘이어도 도는 것은 하나', async () => {
  const { images, doc } = await withCurrentReady(3)
  const once = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  const thumb = doc.renders[1]
  eq(thumb.index, 0)

  images.setTargets({ current: target(3), neighbors: [target(4)] })
  eq(thumb.pauseLog, [true], '이웃 base가 썸네일보다 급하다')
  const neighbor = doc.renders[2]
  eq(neighbor.index, 4)

  images.setTargets({ current: target(5), neighbors: [target(4)] }) // 그림이 없는 페이지로 넘김
  eq(neighbor.pauseLog, [true], '현재 페이지 base가 가장 급하다')
  eq(neighbor.cancelled, false)
  const current = doc.renders[3]
  eq(current.index, 5)
  eq(running(doc), [current])
  eq(live(doc).length, 3)

  current.finish()
  await flush()
  eq(neighbor.pauseLog, [true, false])
  eq(thumb.pauseLog, [true], '썸네일은 아직 멈춰 있다')
  neighbor.finish()
  await flush()
  eq(thumb.pauseLog, [true, false])
  const canvas = thumb.finish()
  eq(await once, canvas)
  eq(doc.maxRunning, 1)
})

test('쉬기(hold): 돌던 작업을 멈추고 새로 시작하지 않는다. 취소하지는 않는다', async () => {
  const { images, doc, clock } = await withCurrentReady(3)
  images.setTargets({ current: target(3), neighbors: [target(4), target(2)] })
  const neighbor = doc.renders[1]

  images.setHold(true)
  eq(neighbor.pauseLog, [true])
  eq(neighbor.cancelled, false)
  images.requestDetail(detailOf(3))
  const once = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  eq(doc.renders.length, 2, '쉬는 동안에는 아무것도 새로 시작하지 않는다')
  eq(running(doc).length, 0)
  images.setHold(true) // 또 불러도 같다
  eq(neighbor.pauseLog, [true])

  images.setHold(false)
  clock.advance(RENDER.penQuietMs)
  // 쉬는 동안 들어온 detail이 이웃보다 급하므로 detail부터, 이웃은 계속 멈춰 있는다
  eq(doc.renders.length, 3)
  eq(doc.renders[2].region.x, 100)
  eq(neighbor.pauseLog, [true])
  doc.renders[2].finish()
  await flush()
  eq(neighbor.pauseLog, [true, false])
  neighbor.finish()
  await flush()
  doc.renders[3].finish() // 이웃 2
  await flush()
  doc.renders[4].finish() // 썸네일
  await once
  eq(doc.renders.filter((r) => r.cancelled).length, 0, '쉬기는 아무것도 취소하지 않는다')
  eq(doc.maxRunning, 1)
})

test('쉬기의 예외: 보여 줄 그림이 하나도 없는 현재 페이지 base는 멈추지 않는다', async () => {
  // ① 그리는 도중에 펜이 닿아도 계속 그린다
  {
    const { images, doc } = setup()
    images.setDocument(doc)
    images.setTargets({ current: target(3), neighbors: [target(4)] })
    images.setHold(true)
    eq(doc.renders[0].pauseLog, [], '빈 카드를 보고 있으므로 멈추지 않는다')
    eq(doc.renders[0].paused, false)
    doc.renders[0].finish()
    await flush()
    eq(images.status(3), 'ready')
    eq(doc.renders.length, 1, '그다음 일(이웃)은 쉬는 동안 시작하지 않는다')
  }
  // ② 쉬는 동안 그림이 없는 페이지로 넘어가면 바로 시작한다. 멈춰 있던 다른 작업은 그대로 멈춰 있다
  {
    const { images, doc } = await withCurrentReady(3)
    images.setTargets({ current: target(3), neighbors: [target(4)] })
    const neighbor = doc.renders[1]
    images.setHold(true)
    eq(neighbor.pauseLog, [true])
    images.setTargets({ current: target(6), neighbors: [target(4)] })
    eq(doc.renders.length, 3)
    eq([doc.renders[2].index, doc.renders[2].paused], [6, false])
    eq(neighbor.pauseLog, [true])
    eq(running(doc), [doc.renders[2]])
    eq(doc.maxRunning, 1)
  }
  // ③ 옛 크기의 그림이라도 있으면 예외가 아니다: 새 크기로 그리던 것은 멈춘다
  {
    const { images, doc } = await withCurrentReady(3)
    images.setTargets({ current: target(3, 2400) })
    const resize = doc.renders[1]
    eq(resize.widthPx, 2400)
    images.setHold(true)
    eq(resize.pauseLog, [true], '보여 줄 그림(옛 크기)이 있으니 멈춘다')
    eq(images.getBase(3, 0).exact, false)
  }
  // ④ 쉬는 중에 회전해서 그림이 없어지면(틀린 방향의 그림은 버린다) 예외가 된다
  {
    const { images, doc } = await withCurrentReady(3)
    images.setHold(true)
    images.setTargets({ current: target(3, 1200, 90) })
    eq(doc.renders.length, 2)
    eq([doc.renders[1].userRotation, doc.renders[1].paused], [90, false])
  }
})

test('쉬기를 풀면 penQuietMs 뒤에 이어서 한다. 그 안에 다시 쉬면 계속 쉰다', async () => {
  const { images, doc, clock } = await withCurrentReady(3)
  images.setTargets({ current: target(3), neighbors: [target(4)] })
  const neighbor = doc.renders[1]
  images.setHold(true)
  images.requestDetail(detailOf(3))
  eq(neighbor.pauseLog, [true])

  images.setHold(false)
  eq(clock.pending(), 1, '타이머 하나')
  clock.advance(RENDER.penQuietMs - 1)
  eq(doc.renders.length, 2, '아직 조용히 기다린다')
  eq(neighbor.pauseLog, [true])

  images.setHold(true) // 다시 펜이 닿았다: 타이머를 없앤다
  eq(clock.pending(), 0)
  clock.advance(10 * RENDER.penQuietMs)
  eq(doc.renders.length, 2)
  eq(neighbor.pauseLog, [true])

  images.setHold(false)
  images.setHold(false) // 두 번 불러도 타이머는 하나
  eq(clock.pending(), 1)
  clock.advance(RENDER.penQuietMs - 1)
  eq(doc.renders.length, 2)
  clock.advance(1)
  eq(doc.renders.length, 3, 'penQuietMs가 지나면 줄 서 있던 detail을 시작한다')
  doc.renders[2].finish()
  await flush()
  eq(neighbor.pauseLog, [true, false], '멈춰 있던 작업도 이어서 한다')
  eq(doc.maxRunning, 1)

  // 조용히 기다리는 동안에도 "그림 없는 현재 페이지"는 바로 그린다
  images.setHold(true)
  images.setHold(false)
  images.setTargets({ current: target(7), neighbors: [target(4)] })
  const last = doc.renders[doc.renders.length - 1]
  eq([last.index, last.paused], [7, false])
})

test('크기가 바뀌면 새로 그리되, 새 그림이 올 때까지 옛 그림을 exact: false로 내주고 그 뒤에 비운다', async () => {
  const { images, doc, updates, baseCanvas } = await withCurrentReady(3)
  eq(images.getBase(3, 0).exact, true)

  // 0.5px 이하의 차이는 같은 크기다 (새로 그리지 않는다)
  images.setTargets({ current: target(3, 2000.4) })
  eq(doc.renders.length, 1)
  eq([images.getBase(3, 0).exact, images.getBase(3, 0).widthPx], [true, 2000])

  // 0.5px을 넘으면 새로 그린다
  updates.length = 0
  images.setTargets({ current: target(3, 2000.6) })
  eq(doc.renders.length, 2)
  eq(doc.renders[1].widthPx, 2000.6)
  const stale = images.getBase(3, 0)
  eq([stale.canvas, stale.exact, stale.widthPx], [baseCanvas, false, 2000])
  ok(Math.abs(stale.heightPx - 1125) < 1e-9, `2000 × 1080 / 1920 = 1125 (받은 값 ${stale.heightPx})`)
  eq(images.status(3), 'ready', '보여 줄 그림이 있으면 ready')
  ok(!released(baseCanvas), '새 그림이 오기 전에는 옛 그림을 비우지 않는다')
  eq(updates, [], '상태가 그대로이므로 알림도 없다')

  const fresh = doc.renders[1].finish()
  await flush()
  const base = images.getBase(3, 0)
  eq([base.canvas, base.exact, base.widthPx], [fresh, true, 2000.6])
  ok(released(baseCanvas), '옛 그림은 width = height = 0')
  eq(updates, ['base:3'])

  // 그리는 도중에 크기가 또 바뀌면 앞 작업은 쓸모없다: 취소하고 새로
  images.setTargets({ current: target(3, 2400) })
  images.setTargets({ current: target(3, 2800) })
  eq(doc.renders.length, 4)
  eq([doc.renders[2].widthPx, doc.renders[2].cancelled], [2400, true])
  eq([doc.renders[3].widthPx, doc.renders[3].cancelled], [2800, false])
  eq(images.getBase(3, 0).canvas, fresh, '그동안에는 가진 그림을 계속 내준다')
  // 목표가 가진 그림의 크기로 돌아오면 그리던 것을 그만둔다
  images.setTargets({ current: target(3, 2000.6) })
  eq(doc.renders[3].cancelled, true)
  eq(live(doc).length, 0)
  eq(images.getBase(3, 0).exact, true)
})

test('목표에서 빠진 페이지의 그림은 바로 비운다', async () => {
  const { images, doc } = setup()
  images.setDocument(doc)
  images.setTargets({ current: target(3), neighbors: [target(4), target(2)] })
  const canvases = {}
  for (const page of [3, 4, 2]) {
    const r = doc.renders[doc.renders.length - 1]
    eq(r.index, page)
    canvases[page] = r.finish()
    await flush()
  }

  images.setTargets({ current: target(4), neighbors: [target(5), target(3)] }) // 다음 페이지로
  ok(released(canvases[2]), '2쪽은 목표에서 빠졌다')
  eq(images.getBase(2, 0), null)
  eq(images.status(2), 'idle')
  eq(images.getBase(4, 0).canvas, canvases[4], '미리 그려 둔 그림을 그대로 쓴다')
  eq(images.getBase(3, 0).canvas, canvases[3])
  ok(!released(canvases[3]) && !released(canvases[4]))
  eq(doc.renders.length, 4)
  eq(doc.renders[3].index, 5, '새 이웃만 그린다')

  images.setTargets({ current: null }) // 화이트보드로
  ok(released(canvases[3]) && released(canvases[4]))
  eq(doc.renders[3].cancelled, true)
  eq([images.status(3), images.status(4), images.status(5)], ['idle', 'idle', 'idle'])
})

test('회전이 바뀌면 틀린 방향의 그림을 바로 비우고 새로 그린다', async () => {
  const { images, doc, baseCanvas } = await withCurrentReady(3)
  images.requestDetail(detailOf(3))
  const detailCanvas = doc.renders[1].finish()
  await flush()
  eq(images.getDetail().canvas, detailCanvas)
  images.setTargets({ current: target(3, 2400) }) // 크기만 다른 새 그림을 그리는 중
  const resize = doc.renders[2]

  images.setTargets({ current: target(3, 1125, 90) })
  ok(released(baseCanvas), '옛 방향의 그림은 새 그림을 기다리지 않고 비운다')
  eq(images.getBase(3, 0), null)
  eq(images.getBase(3, 90), null)
  eq(images.status(3), 'rendering')
  eq(resize.cancelled, true, '옛 방향으로 그리던 것은 취소')
  ok(released(detailCanvas), 'detail도 버린다')
  eq(images.getDetail(), null)
  const turned = doc.renders[3]
  eq([turned.index, turned.userRotation, turned.widthPx], [3, 90, 1125])

  const canvas = turned.finish()
  await flush()
  eq(images.getBase(3, 90).canvas, canvas)
  eq(images.getBase(3, 0), null)
  ok(Math.abs(images.getBase(3, 90).heightPx - 2000) < 1e-9, '1125 × 1920 / 1080 = 2000')
})

test('detail: 같은 요청은 한 번만, 새 요청은 앞 요청을 취소하고, 옛 그림은 새것이 올 때까지 둔다', async () => {
  const { images, doc, updates } = await withCurrentReady(3)
  const A = detailOf(3, 100)
  const B = detailOf(3, 200)
  const C = detailOf(3, 300)

  images.requestDetail(A)
  images.requestDetail({ ...A, region: { ...A.region } })
  eq(doc.renders.length, 2, '같은 요청이면 아무 일도 하지 않는다')
  eq(images.getDetail(), null, '다 그려진 것만 내준다')
  const canvasA = doc.renders[1].finish()
  await flush()
  const got = images.getDetail()
  eq([got.canvas, got.pageIndex, got.userRotation, got.widthPx, got.region], [canvasA, 3, 0, 6000, A.region])
  eq(updates.filter((u) => u.startsWith('detail')), ['detail:3'])
  images.requestDetail(A)
  eq(doc.renders.length, 2, '이미 그려진 요청도 다시 그리지 않는다')

  images.requestDetail(B)
  eq(doc.renders.length, 3)
  eq(images.getDetail().canvas, canvasA, '새 요청을 그리는 동안 옛 detail을 계속 내준다')
  images.requestDetail(C)
  eq(doc.renders[2].cancelled, true, '새 요청이 앞 요청을 취소한다')
  eq(doc.renders.length, 4)
  ok(!released(canvasA))
  const canvasC = doc.renders[3].finish()
  await flush()
  eq(images.getDetail().canvas, canvasC)
  eq(images.getDetail().region.x, 300)
  ok(released(canvasA), '새 detail이 오면 옛것을 비운다')

  // 그리는 중에 "이미 가진 것과 같은 요청"이 오면 그리던 것만 그만둔다
  images.requestDetail(B)
  images.requestDetail(C)
  eq(doc.renders[4].cancelled, true)
  eq(doc.renders.length, 5)
  eq(images.getDetail().canvas, canvasC)

  images.clearDetail()
  eq(images.getDetail(), null)
  ok(released(canvasC))
  images.requestDetail(C)
  eq(doc.renders.length, 6, 'clearDetail 뒤에는 같은 요청도 다시 그린다')
  images.clearDetail()
  eq(doc.renders[5].cancelled, true, 'clearDetail은 그리는 중인 것도 취소한다')

  // 현재 페이지가 바뀌면 detail을 버린다
  images.requestDetail(A)
  const canvasA2 = doc.renders[6].finish()
  await flush()
  images.requestDetail(B)
  images.setTargets({ current: target(4), neighbors: [target(3)] })
  eq(images.getDetail(), null)
  ok(released(canvasA2))
  eq(doc.renders[7].cancelled, true)
  ok(!released(images.getBase(3, 0).canvas), 'base는 이웃으로 남는다')

  // 크기(가로)만 바뀌는 목표 변경은 detail을 건드리지 않는다
  doc.renders.at(-1).finish() // 새 현재 페이지(4쪽) base
  await flush()
  images.requestDetail(detailOf(4, 100))
  eq(doc.renders.at(-1).region?.x, 100)
  const canvas4 = doc.renders.at(-1).finish()
  await flush()
  images.setTargets({ current: target(4, 2400), neighbors: [target(3)] })
  eq(images.getDetail()?.canvas, canvas4)
  ok(!released(canvas4))
})

test('문서를 떼면(setDocument(null)) 그리던 것을 버린다: 늦게 온 결과는 비우고, 오류로 치지 않는다', async () => {
  const { images, doc, updates, statuses } = setup({ late: true }) // cancel해도 약속이 끝나지 않는 PdfDoc
  images.setDocument(doc)
  images.setTargets({ current: target(3), neighbors: [target(4)] })
  const once = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  const onceResult = once.then(
    () => 'resolved',
    (error) => error.name,
  )
  const first = doc.renders[0]

  images.setDocument(null)
  eq(first.cancelled, true)
  eq(await onceResult, 'RenderingCancelledException', '한 번 그리기는 취소 오류로 끝난다')
  eq([images.status(3), images.status(4)], ['idle', 'idle'])
  eq(statuses, ['3:rendering', '4:rendering', '3:idle', '4:idle'])
  updates.length = 0

  const lateCanvas = first.finish() // 취소했는데도 결과가 왔다
  await flush()
  ok(released(lateCanvas), '늦게 온 그림은 비운다')
  eq(images.getBase(3, 0), null)
  eq(images.status(3), 'idle')
  eq(updates, [], '알리지 않는다')

  // 다른 문서를 붙인 뒤에 옛 문서의 결과가 와도 새 문서의 페이지로 들어가지 않는다
  const docB = createFakeDoc({ late: true })
  images.setDocument(docB)
  images.setTargets({ current: target(3) })
  const renderB = docB.renders[0]
  const docC = createFakeDoc({ late: true })
  images.setDocument(docC)
  images.setTargets({ current: target(3) })
  const lateB = renderB.finish()
  await flush()
  ok(released(lateB))
  eq(images.getBase(3, 0), null, '옛 문서의 3쪽이 새 문서의 3쪽이 되지 않는다')
  eq(images.status(3), 'rendering')

  // 옛 문서의 오류가 늦게 와도 'error'가 되지 않는다
  const renderC = docC.renders[0]
  images.setDocument(null)
  renderC.fail(new Error('옛 문서의 오류'))
  await flush()
  eq(images.status(3), 'idle')
  eq(images.error(3), null)
  ok(!statuses.some((entry) => entry.endsWith(':error')), `'error'를 알린 적이 없다 (${statuses.join(', ')})`)
})

test('문서와 목표의 순서: 문서가 없을 때 받은 목표는 문서가 오면 그리고, 문서를 바꾸면 옛 목표는 버린다', async () => {
  const { images, doc } = setup()
  images.setTargets({ current: target(3), neighbors: [target(4), target(40)] })
  eq(images.status(3), 'idle', '문서가 없으면 그릴 수 없다')
  images.setDocument(doc)
  eq(doc.renders.length, 1, '문서가 오면 바로 시작')
  eq(doc.renders[0].index, 3)
  eq(images.status(40), 'idle', '이 문서에 없는 페이지는 그리지 않는다')
  images.setDocument(doc) // 같은 문서를 다시 붙이면 아무 일도 없다
  eq(doc.renders[0].cancelled, false)
  const canvas = doc.renders[0].finish()
  await flush()

  const other = createFakeDoc()
  images.setDocument(other)
  ok(released(canvas), '문서가 바뀌면 가진 그림을 모두 비운다')
  eq(doc.renders[1].cancelled, true, '그리던 것(이웃)도 취소')
  eq(other.renders.length, 0, '옛 문서를 보고 정한 목표로 새 문서를 그리지 않는다')
  eq(images.getBase(3, 0), null)
  ok(cleanups(doc).includes(3), '옛 문서의 현재 페이지를 내려 달라고 한다')
  images.setTargets({ current: target(1) })
  eq(other.renders[0].index, 1)

  // 문서가 없으면 detail과 한 번 그리기는 받지 않는다
  images.setDocument(null)
  images.requestDetail(detailOf(1))
  eq(images.getDetail(), null)
  await assert.rejects(images.renderOnce({ pageIndex: 0, widthPx: 320 }), /문서가 없습니다/)
  checks++
})

test('dropAll(GPU 복구): 그림을 모두 버리고, cleanupAll이 끝난 뒤에 목표를 다시 그린다', async () => {
  const { images, doc, clock, updates, baseCanvas } = await withCurrentReady(3)
  images.setTargets({ current: target(3), neighbors: [target(4)] })
  const neighborCanvas = doc.renders[1].finish()
  await flush()
  images.requestDetail(detailOf(3))
  const detailCanvas = doc.renders[2].finish()
  await flush()
  const once = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  const thumb = doc.renders[3]
  let releaseCleanup = null
  doc.cleanupAllResult = () =>
    new Promise((resolve) => {
      releaseCleanup = resolve
    })
  images.setHold(true) // 펜이 닿아 있어도 현재 페이지는 다시 그려야 한다
  updates.length = 0

  const dropped = images.dropAll()
  ok(released(baseCanvas) && released(neighborCanvas) && released(detailCanvas), '가진 그림을 모두 비운다')
  eq([images.getBase(3, 0), images.getBase(4, 0), images.getDetail()], [null, null, null])
  eq(thumb.cancelled, true, '그리던 것은 버린다')
  eq(doc.log.filter(([what]) => what === 'cleanupAll').length, 1)
  eq([images.status(3), images.status(4)], ['rendering', 'rendering'])
  eq(updates, ['status:3', 'status:4'])
  await flush()
  eq(doc.renders.length, 4, 'cleanupAll이 끝나기 전에는 다시 그리지 않는다')

  releaseCleanup()
  await dropped
  eq(doc.renders.length, 5)
  eq([doc.renders[4].index, doc.renders[4].paused], [3, false], '쉬는 중이어도 그림 없는 현재 페이지부터')
  const again = doc.renders[4].finish()
  await flush()
  eq(images.getBase(3, 0).canvas, again)
  eq(doc.renders.length, 5, '나머지는 쉬기가 풀린 뒤에')

  images.setHold(false)
  clock.advance(RENDER.penQuietMs)
  eq(doc.renders[5].index, 4, '쉬기가 풀리면 이웃')
  doc.renders[5].finish()
  await flush()
  eq([doc.renders[6].index, doc.renders[6].widthPx], [0, 320], '그리다 만 한 번 그리기도 처음부터 다시')
  const thumbCanvas = doc.renders[6].finish()
  eq(await once, thumbCanvas, '약속은 그대로 지켜진다')
  eq(doc.maxRunning, 1)
})

test('dropAll: 한 번 그리기는 처음부터 다시 해서 약속을 지키고, 실패 기록은 지운다', async () => {
  const { images, doc, clock } = await withCurrentReady(3)
  const once = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  const firstTry = doc.renders[1]
  eq(firstTry.index, 0)

  await images.dropAll()
  eq(firstTry.cancelled, true)
  eq(doc.renders[2].index, 3, '현재 페이지가 먼저')
  doc.renders[2].finish()
  await flush()
  const secondTry = doc.renders[3]
  eq([secondTry.index, secondTry.widthPx], [0, 320], '한 번 그리기를 다시 시작한다')
  const canvas = secondTry.finish()
  eq(await once, canvas)

  // cleanupAll이 실패해도 다시 그리기는 한다
  doc.cleanupAllResult = () => Promise.reject(new Error('cleanup 실패'))
  await images.dropAll()
  eq(doc.renders.at(-1).index, 3)
  // cleanupAll이 던져도 마찬가지
  doc.cleanupAllResult = () => {
    throw new Error('cleanup이 던짐')
  }
  await images.dropAll()
  eq(doc.renders.at(-1).index, 3)
  eq(live(doc).length, 1)

  // 연달아 두 번: 앞의 것은 무시되고 한 번만 다시 그린다
  const before = doc.renders.length
  doc.cleanupAllResult = () => Promise.resolve()
  const a = images.dropAll()
  const b = images.dropAll()
  await Promise.all([a, b])
  eq(doc.renders.length, before + 1)
  eq(clock.pending(), 0)
})

test('해석된 그림 내리기(cleanup): 현재 페이지만 남기고, 나머지는 그리기가 끝나면 내린다', async () => {
  const { images, doc } = setup()
  images.setDocument(doc)
  images.setTargets({ current: target(3), neighbors: [target(4), target(2)] })
  doc.renders[0].finish()
  await flush()
  eq(cleanups(doc), [], '현재 페이지는 내리지 않는다 (확대했을 때 빨리 그리려고)')
  doc.renders[1].finish()
  await flush()
  eq(cleanups(doc), [4], '이웃은 다 그리면 내린다')
  doc.renders[2].finish()
  await flush()
  eq(cleanups(doc), [4, 2])

  // detail은 현재 페이지에서 그리므로 내리지 않는다
  images.requestDetail(detailOf(3))
  doc.renders[3].finish()
  await flush()
  eq(cleanups(doc), [4, 2])

  // 현재 페이지가 바뀌면 떠난 페이지를 내린다
  images.setTargets({ current: target(4), neighbors: [target(5), target(3)] })
  eq(cleanups(doc), [4, 2, 3])
  doc.renders[4].finish() // 이웃 5
  await flush()
  eq(cleanups(doc), [4, 2, 3, 5])

  // 떠난 페이지를 아직 그리고 있으면(이웃으로 남아 새 크기로 그리는 중) 그 작업이 끝날 때 내린다
  images.setTargets({ current: target(4, 2400), neighbors: [target(5, 2400)] })
  const resize4 = doc.renders[5]
  eq(resize4.index, 4)
  images.setTargets({ current: target(5, 2400), neighbors: [target(4, 2400)] })
  eq(cleanups(doc), [4, 2, 3, 5], '4쪽은 그리는 중이라 아직 내리지 않는다')
  eq(resize4.cancelled, false)
  doc.renders.at(-1).finish() // 현재 페이지 5 (2400)
  await flush()
  eq(cleanups(doc), [4, 2, 3, 5])
  resize4.finish()
  await flush()
  eq(cleanups(doc), [4, 2, 3, 5, 4])

  // 한 번 그리기도 현재 페이지가 아니면 끝난 뒤에 내린다. 현재 페이지면 내리지 않는다
  const once0 = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  doc.renders.at(-1).finish()
  await once0
  await flush()
  eq(cleanups(doc).at(-1), 0)
  const count = cleanups(doc).length
  const once5 = images.renderOnce({ pageIndex: 5, widthPx: 320 })
  doc.renders.at(-1).finish()
  await once5
  await flush()
  eq(cleanups(doc).length, count)

  // 시작했다가 취소된 작업의 페이지도 내린다 (시작하지 않은 작업은 내릴 것이 없다)
  images.setTargets({ current: target(5, 2400), neighbors: [target(6, 2400), target(7, 2400)] })
  eq(doc.renders.at(-1).index, 6)
  images.setTargets({ current: target(5, 2400) })
  eq(doc.renders.at(-1).cancelled, true)
  eq(cleanups(doc).slice(count), [6], '그리다 만 6쪽을 내린다. 7쪽은 시작도 안 했으니 내릴 것이 없다')
})

test('오류: base가 실패하면 error로 알리고, 목표가 바뀌거나 dropAll 전에는 다시 그리지 않는다', async () => {
  const { images, doc, updates } = setup()
  images.setDocument(doc)
  images.setTargets({ current: target(3), neighbors: [target(4)] })
  const boom = new Error('그리기 실패')
  updates.length = 0
  doc.renders[0].fail(boom)
  await flush()
  eq(images.status(3), 'error')
  eq(images.error(3), boom)
  eq(images.getBase(3, 0), null)
  eq(updates, ['status:3'])
  eq(doc.renders[1].index, 4, '다음 일은 계속한다')

  images.setTargets({ current: target(3), neighbors: [target(4)] })
  images.setTargets({ current: target(3, 2000.3), neighbors: [target(4)] })
  eq(doc.renders.length, 2, '같은 목표로는 다시 그리지 않는다')
  eq(images.status(3), 'error')

  images.setTargets({ current: target(3, 2400), neighbors: [target(4)] })
  eq(images.status(3), 'rendering', '목표가 바뀌면 다시 해 본다')
  eq(images.error(3), null)
  eq(doc.renders[2].index, 3)
  eq(doc.renders[1].pauseLog, [true], '이웃을 멈추고 현재 페이지부터')
  doc.renders[2].fail(new Error('또 실패'))
  await flush()
  eq(images.status(3), 'error')

  await images.dropAll()
  eq(images.error(3), null)
  eq(images.status(3), 'rendering', 'dropAll 뒤에도 다시 해 본다')

  // 옛 그림이 있으면 실패해도 그 그림을 계속 내준다 (상태는 ready, 오류는 물어보면 알려 준다)
  {
    const ctx = await withCurrentReady(3)
    ctx.images.setTargets({ current: target(3, 2400) })
    const failure = new Error('새 크기 실패')
    ctx.doc.renders[1].fail(failure)
    await flush()
    eq(ctx.images.status(3), 'ready')
    eq(ctx.images.getBase(3, 0).canvas, ctx.baseCanvas)
    eq(ctx.images.getBase(3, 0).exact, false)
    eq(ctx.images.error(3), failure)
    ok(!released(ctx.baseCanvas))
  }

  // 실패했던 페이지로 넘어오면(현재 페이지가 되면) 한 번 더 그려 본다. 같은 자리에서 같은 목표를 또 받는 것만으로는 아니다
  {
    const ctx = await withCurrentReady(3)
    ctx.images.setTargets({ current: target(3), neighbors: [target(4)] })
    ctx.doc.renders[1].fail(new Error('이웃 실패'))
    await flush()
    eq(ctx.images.status(4), 'error')
    ctx.images.setTargets({ current: target(3), neighbors: [target(4)] })
    eq(ctx.doc.renders.length, 2)
    ctx.images.setTargets({ current: target(4), neighbors: [target(5), target(3)] })
    eq(ctx.images.status(4), 'rendering', '넘어오면 다시 그린다')
    eq(ctx.doc.renders[2].index, 4)
    ctx.doc.renders[2].fail(new Error('또 실패'))
    await flush()
    ctx.images.setTargets({ current: target(4), neighbors: [target(5), target(3)] })
    eq(ctx.images.status(4), 'error')
    eq(ctx.doc.renders.filter((r) => r.index === 4).length, 2, '되풀이하지 않는다')
  }
})

test('오류: render가 바로 던져도(RangeError) 줄이 멈추지 않고, detail·한 번 그리기의 실패도 되풀이하지 않는다', async () => {
  const { images, doc } = setup()
  images.setDocument(doc)
  const tooBig = new RangeError('캔버스가 너무 큽니다')
  doc.throwOnRender = tooBig
  images.setTargets({ current: target(3, 5000), neighbors: [target(4, 5000)] })
  eq([images.status(3), images.status(4)], ['error', 'error'])
  eq(images.error(3), tooBig)
  await assert.rejects(images.renderOnce({ pageIndex: 0, widthPx: 320 }), tooBig)
  checks++
  doc.throwOnRender = null
  images.setTargets({ current: target(3), neighbors: [target(4)] })
  eq(doc.renders.length, 1)
  doc.renders[0].finish()
  await flush()
  doc.renders[1].finish()
  await flush()

  // detail 실패: 같은 요청은 다시 그리지 않고, 다른 요청이나 clearDetail 뒤에는 그린다
  images.requestDetail(detailOf(3, 100))
  doc.renders[2].fail(new Error('detail 실패'))
  await flush()
  eq(images.getDetail(), null)
  images.requestDetail(detailOf(3, 100))
  eq(doc.renders.length, 3, '실패한 요청을 되풀이하지 않는다')
  images.requestDetail(detailOf(3, 200))
  eq(doc.renders.length, 4)
  doc.renders[3].finish()
  await flush()
  images.clearDetail()
  images.requestDetail(detailOf(3, 100))
  eq(doc.renders.length, 5)

  // 잘못된 요청은 조용히 무시한다 (던지지 않는다)
  images.requestDetail({ pageIndex: 3, widthPx: 6000 })
  images.requestDetail({ pageIndex: 3, widthPx: NaN, region: { x: 0, y: 0, w: 1, h: 1 } })
  images.requestDetail(null)
  eq(doc.renders.length, 5)
  images.setTargets({ current: { pageIndex: 3, widthPx: 0 }, neighbors: [null, undefined, { pageIndex: 1.5, widthPx: 100 }] })
  eq(images.stats().counts.invalidTargets, 2)
  images.setTargets()
  images.setTargets(null)
  await assert.rejects(images.renderOnce({ pageIndex: 99, widthPx: 320 }), RangeError)
  await assert.rejects(images.renderOnce({ pageIndex: 0, widthPx: -1 }), RangeError)
  await assert.rejects(images.renderOnce(), RangeError)
  checks += 3
})

test('열려 있는 문서가 닫혀서 그리기가 취소 오류로 끝나면 error로 치지 않고, 되풀이하지도 않는다', async () => {
  const { images, doc, statuses } = setup()
  images.setDocument(doc)
  images.setTargets({ current: target(3) })
  const once = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  doc.renders[0].fail(cancelError()) // 우리가 취소하지 않았는데 취소로 끝났다
  await flush()
  eq(images.status(3), 'idle')
  eq(images.error(3), null)
  eq(statuses, ['3:rendering', '3:idle'])
  images.setTargets({ current: target(3) })
  eq(doc.renders.length, 2, '같은 목표를 다시 그리지 않는다 (둘째는 줄 서 있던 한 번 그리기)')
  eq(doc.renders[1].index, 0)
  doc.renders[1].fail(cancelError())
  await assert.rejects(once, { name: 'RenderingCancelledException' })
  checks++
})

test('destroy 뒤에는 아무 일도 하지 않는다: 알림 없음, 그리던 것 취소, 늦은 결과는 비움', async () => {
  const { images, doc, clock, updates, baseCanvas } = await withCurrentReady(3, { late: true })
  images.setTargets({ current: target(3), neighbors: [target(4)] })
  images.requestDetail(detailOf(3))
  const neighbor = doc.renders[1]
  const detail = doc.renders[2]
  const once = images.renderOnce({ pageIndex: 0, widthPx: 320 })
  const onceResult = once.then(
    () => 'resolved',
    (error) => error.name,
  )
  images.setHold(true)
  images.setHold(false)
  eq(clock.pending(), 1)
  updates.length = 0

  images.destroy()
  eq([neighbor.cancelled, detail.cancelled], [true, true])
  ok(released(baseCanvas), '가진 그림을 비운다')
  eq(clock.pending(), 0, '타이머를 없앤다')
  eq(await onceResult, 'RenderingCancelledException')

  const lateDetail = detail.finish()
  const lateNeighbor = neighbor.finish()
  await flush()
  ok(released(lateDetail) && released(lateNeighbor), '늦게 온 그림은 비운다')
  clock.advance(10000)

  images.setDocument(createFakeDoc())
  images.setTargets({ current: target(1) })
  images.requestDetail(detailOf(1))
  images.clearDetail()
  images.setHold(true)
  images.setHold(false)
  await images.dropAll()
  images.destroy()
  await flush()
  eq(updates, [], 'destroy 뒤에는 onUpdate를 부르지 않는다')
  eq([images.getBase(3, 0), images.getDetail(), images.status(3), images.error(3)], [null, null, 'idle', null])
  eq(clock.pending(), 0)
  await assert.rejects(images.renderOnce({ pageIndex: 0, widthPx: 320 }), { name: 'RenderingCancelledException' })
  checks++
  eq(doc.renders.length, 3, '새로 그리지 않는다 (줄 서 있던 한 번 그리기도 시작하지 않았다)')
})

test('알림을 받은 쪽이 그 안에서 다시 명령을 불러도 된다. 받는 쪽이 던져도 나머지 알림은 간다', async () => {
  const clock = createClock()
  const doc = createFakeDoc()
  const seen = []
  let images = null
  let explode = false
  images = createPageImages({
    onUpdate(update) {
      seen.push(`${update.kind}:${update.pageIndex}`)
      // 그림이 준비됐다는 알림 안에서 바로 읽고, 다음 일을 시킨다
      if (update.kind === 'base' && update.pageIndex === 3) {
        ok(images.getBase(3, 0), '알림을 받는 순간 이미 읽을 수 있다')
        eq(images.status(3), 'ready')
        images.requestDetail(detailOf(3))
      }
      if (explode && update.kind === 'status') throw new Error('받는 쪽의 오류')
    },
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
  })
  images.setDocument(doc)
  images.setTargets({ current: target(3), neighbors: [target(4)] })
  doc.renders[0].finish()
  await flush()
  eq([doc.renders[1].index, doc.renders[1].pauseLog], [4, [true]], '먼저 시작됐던 이웃은 멈추고')
  eq([doc.renders[2].region?.x, doc.renders[2].paused], [100, false], '알림 안에서 부른 detail이 돈다')
  eq(doc.maxRunning, 1)
  eq(seen, ['status:3', 'status:4', 'base:3', 'status:3'])

  explode = true
  seen.length = 0
  assert.throws(() => images.setTargets({ current: target(5), neighbors: [target(6), target(7)] }), /받는 쪽의 오류/)
  checks++
  eq(
    seen.filter((u) => u.startsWith('status')).sort(),
    ['status:3', 'status:4', 'status:5', 'status:6', 'status:7'],
    '하나가 던져도 나머지 알림을 모두 보낸다',
  )
  eq(images.status(5), 'rendering', '안쪽 상태는 멀쩡하다')
})

test('아무렇게나 섞어 불러도: 도는 그리기는 하나 이하, 받은 캔버스는 쓰이고 있거나 비워져 있다', async () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const rand = rng(seed)
    const pick = (n) => Math.floor(rand() * n)
    const clock = createClock()
    let destroyed = false
    let afterDestroy = 0
    const images = createPageImages({
      onUpdate: () => {
        if (destroyed) afterDestroy += 1
      },
      now: clock.now,
      setTimeout: clock.setTimeout,
      clearTimeout: clock.clearTimeout,
    })
    const docs = [createFakeDoc({ late: seed % 2 === 0 })]
    let doc = docs[0]
    images.setDocument(doc)
    const handedOut = new Set() // 한 번 그리기로 받은 캔버스 (우리 것)
    const onces = []
    const widths = [1000, 1000.3, 1600, 2400]

    const check = (where) => {
      for (const d of docs) {
        ok(running(d).length <= 1, `seed ${seed} ${where}: 도는 그리기 ${running(d).length}개`)
        ok(d.maxRunning <= 1, `seed ${seed} ${where}: maxRunning ${d.maxRunning}`)
      }
      // 창고가 받은 캔버스: 지금 내주는 것이거나, 한 번 그리기로 넘겼거나, 비워져 있어야 한다
      const inUse = new Set()
      for (let page = 0; page < 9; page += 1) {
        for (const rot of [0, 90]) {
          const base = images.getBase(page, rot)
          if (base) inUse.add(base.canvas)
        }
      }
      if (images.getDetail()) inUse.add(images.getDetail().canvas)
      for (const d of docs) {
        for (const r of d.renders) {
          if (!r.canvas) continue
          ok(inUse.has(r.canvas) || handedOut.has(r.canvas) || released(r.canvas), `seed ${seed} ${where}: 샌 캔버스 (page ${r.index})`)
        }
      }
      for (const canvas of inUse) ok(!released(canvas), `seed ${seed} ${where}: 내주는 캔버스가 비워져 있다`)
      const stats = images.stats()
      ok(stats.jobs.filter((job) => job.started && !job.paused).length <= 1, `seed ${seed} ${where}: stats`)
    }

    for (let step = 0; step < 400; step += 1) {
      const action = pick(13)
      if (action <= 1) {
        const page = pick(7)
        const rotation = pick(5) === 0 ? 90 : 0
        const width = widths[pick(widths.length)]
        const neighbors = [page + 1, page - 1].filter((p) => p >= 0 && pick(4) > 0).map((p) => target(p, width, rotation))
        images.setTargets({ current: pick(12) === 0 ? null : target(page, width, rotation), neighbors })
      } else if (action === 2) {
        images.requestDetail(detailOf(pick(7), 100 * pick(3), 6000, pick(5) === 0 ? 90 : 0))
      } else if (action === 3) {
        if (pick(3) === 0) images.clearDetail()
      } else if (action === 4) {
        const promise = images.renderOnce({ pageIndex: pick(9), widthPx: 320 })
        onces.push(promise.then((canvas) => handedOut.add(canvas), () => {}))
      } else if (action === 5) {
        images.setHold(pick(2) === 0)
      } else if (action === 6) {
        clock.advance(pick(2) === 0 ? 50 : 400)
      } else if (action <= 9) {
        const open = live(doc)
        if (open.length) {
          // 주로 돌고 있는 것을 끝내고, 가끔은 실패시킨다
          const r = running(doc)[0] ?? open[pick(open.length)]
          if (pick(10) === 0) r.fail(new Error('가끔 나는 오류'))
          else if (!r.paused) r.finish()
        }
      } else if (action === 10) {
        if (pick(6) === 0) images.dropAll()
      } else if (action === 11) {
        if (pick(10) === 0) {
          doc = createFakeDoc({ late: pick(2) === 0 })
          docs.push(doc)
          images.setDocument(pick(4) === 0 ? null : doc)
          if (pick(2) === 0) images.setDocument(doc)
        }
      } else {
        // 늦게 오는 결과: 취소됐지만 아직 끝나지 않은 그리기를 끝낸다
        const lateOnes = docs.flatMap((d) => d.renders.filter((r) => r.cancelled && !r.settled))
        if (lateOnes.length) lateOnes[pick(lateOnes.length)].finish()
      }
      await flush()
      check(`step ${step}`)
    }
    destroyed = true
    images.destroy()
    for (const d of docs) for (const r of d.renders) if (!r.settled) r.finish()
    await flush()
    await Promise.all(onces)
    eq(afterDestroy, 0, `seed ${seed}: destroy 뒤 알림`)
    for (const d of docs) {
      for (const r of d.renders) {
        if (r.canvas) ok(handedOut.has(r.canvas) || released(r.canvas), `seed ${seed}: destroy 뒤 남은 캔버스`)
      }
    }
    eq(clock.pending(), 0, `seed ${seed}: 남은 타이머`)
  }
})
