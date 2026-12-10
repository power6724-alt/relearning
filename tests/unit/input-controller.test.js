// 입력 모듈(src/board/input/inputController.js) 시험.
//
// 브라우저 없이 Node에서 돈다: 가짜 요소(듣개를 달고 이벤트를 흘려보낼 수 있는 객체), 가짜 시계, 가짜 타이머,
// 그리고 평범한 객체로 만든 이벤트를 쓴다. 이렇게 해야 안드로이드의 순서(손가락 취소가 먼저, 펜이 나중)를
// 그대로 재생할 수 있다. PC 크롬의 펜은 "마우스 길"로 들어와서 그 순서를 만들 수 없다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createInputController } from '../../src/board/input/inputController.js'
import { INPUT, ZOOM } from '../../src/board/config.js'

// ── 가짜 요소 ──────────────────────────────────────────────────────────────

class FakeTarget {
  constructor(name, parent = null) {
    this.name = name
    this.parent = parent
    this.listeners = []
    this.rect = { left: 0, top: 0, width: 1000, height: 600 }
    this.rectReads = 0
    this.captured = []
    this.added = 0
  }

  addEventListener(type, fn, opts) {
    const capture = opts === true || Boolean(opts && opts.capture)
    this.listeners.push({ type, fn, capture, passive: opts && typeof opts === 'object' ? opts.passive : undefined })
    this.added++
  }

  removeEventListener(type, fn, opts) {
    const capture = opts === true || Boolean(opts && opts.capture)
    const i = this.listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture)
    if (i >= 0) this.listeners.splice(i, 1)
  }

  getBoundingClientRect() {
    this.rectReads++
    const { left, top, width, height } = this.rect
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }
  }

  setPointerCapture(id) {
    this.captured.push(id)
  }

  count(type) {
    return this.listeners.filter((l) => l.type === type).length
  }
}

// 브라우저처럼 이벤트를 흘려보낸다: 바깥(window)에서 안쪽으로 capture, 대상, 다시 바깥으로.
function dispatch(target, event) {
  const path = []
  for (let node = target; node; node = node.parent) path.unshift(node)
  event.target = target
  const run = (node, capture) => {
    for (const l of [...node.listeners]) {
      if (l.type !== event.type || l.capture !== capture) continue
      l.fn(event)
      if (event.immediateStopped) return false
    }
    return !event.stopped
  }
  for (let i = 0; i < path.length - 1; i++) if (!run(path[i], true)) return event
  if (!run(target, true) || !run(target, false)) return event
  if (event.bubbles === false) return event
  for (let i = path.length - 2; i >= 0; i--) if (!run(path[i], false)) return event
  return event
}

function createFakeTimers(clock) {
  let seq = 0
  const pending = new Map()
  return {
    pending,
    created: 0,
    set(fn, ms) {
      seq++
      this.created++
      pending.set(seq, { fn, at: clock.t + Math.max(0, ms) })
      return seq
    },
    clear(id) {
      pending.delete(id)
    },
    // 시계를 ms만큼 돌리면서, 그 사이에 울릴 타이머를 시간순으로 울린다(울리면서 새로 건 것도 포함)
    advance(ms) {
      const end = clock.t + ms
      for (;;) {
        let nextId = null
        for (const [id, timer] of pending) {
          if (timer.at <= end && (nextId === null || timer.at < pending.get(nextId).at)) nextId = id
        }
        if (nextId === null) break
        const timer = pending.get(nextId)
        pending.delete(nextId)
        clock.t = Math.max(clock.t, timer.at)
        timer.fn()
      }
      clock.t = end
    },
  }
}

// 읽으면 안 되는 값: 읽는 순간 시험이 실패한다
function forbid(object, names, why) {
  for (const name of names) {
    Object.defineProperty(object, name, {
      get() {
        throw new Error(`${why}: ${name}을(를) 읽었습니다`)
      },
      enumerable: true,
      configurable: true,
    })
  }
  return object
}

// ── 시험 환경 ──────────────────────────────────────────────────────────────

function createEnv({ options = {}, handlers = {}, create = true } = {}) {
  const win = new FakeTarget('window')
  const root = new FakeTarget('root', win)
  const el = new FakeTarget('canvas', root)
  const button = new FakeTarget('button', root)
  el.rect = { left: 100, top: 60, width: 1000, height: 600 }
  const clock = { t: 1000 }
  const timers = createFakeTimers(clock)
  const calls = []
  const env = {
    win,
    root,
    el,
    button,
    clock,
    timers,
    calls,
    view: { s: 1, tx: 0, ty: 0 },
    views: [],
    dragMode: 'draw',
    accept: true,
    limits: { min: 0.1, max: 15 },
    input: null,
  }
  env.handlers = {
    getView: () => env.view,
    setView: (view, info) => {
      env.view = view
      env.views.push(view)
      calls.push({ name: 'setView', view, source: info.source })
    },
    getScaleLimits: () => env.limits,
    getDragMode: (pointerType) => {
      calls.push({ name: 'getDragMode', pointerType })
      return env.dragMode
    },
    strokeStart: (info, point) => {
      calls.push({ name: 'strokeStart', info, point })
      return env.accept
    },
    strokePoints: (points) => calls.push({ name: 'strokePoints', points }),
    strokeEnd: (point) => calls.push({ name: 'strokeEnd', point }),
    strokeCancel: (reason, info) => calls.push({ name: 'strokeCancel', reason, info }),
    gestureStart: () => calls.push({ name: 'gestureStart' }),
    gestureEnd: () => calls.push({ name: 'gestureEnd' }),
    hover: (point) => calls.push({ name: 'hover', point }),
    ...handlers,
  }
  env.options = {
    now: () => clock.t,
    setTimeout: (fn, ms) => timers.set(fn, ms),
    clearTimeout: (id) => timers.clear(id),
    proximityTarget: win,
    uiRoot: root,
    ...options,
  }
  if (create) env.input = createInputController(el, env.handlers, env.options)

  // 이벤트의 시각(timeStamp)은 컨트롤러 시계보다 조금 앞선 값으로 준다. 둘을 섞어 쓰면 숫자가 어긋나 드러난다
  const base = (type, props) => ({
    type,
    bubbles: type !== 'pointerleave',
    cancelable: true,
    timeStamp: clock.t - 2,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
    stopPropagation() {
      this.stopped = true
    },
    stopImmediatePropagation() {
      this.stopped = true
      this.immediateStopped = true
    },
    ...props,
  })
  // 좌표는 캔버스 안쪽 기준으로 적고, 여기서 화면 좌표(clientX/Y)로 바꾼다
  const at = (x, y) => ({ clientX: x + el.rect.left, clientY: y + el.rect.top })
  const pointer = (type, pointerType, pointerId, x, y, props) =>
    base(type, { pointerType, pointerId, button: 0, buttons: 1, pressure: 0.5, width: 1, height: 1, ...at(x, y), ...props })
  // 취소 이벤트의 좌표·필압은 읽으면 안 된다
  const cancelEvent = (pointerType, pointerId) =>
    forbid(base('pointercancel', { pointerType, pointerId, button: 0, buttons: 0, width: 1, height: 1 }), ['clientX', 'clientY', 'pressure'], 'pointercancel')

  env.names = (from = 0) => calls.slice(from).map((c) => c.name)
  env.only = (name) => calls.filter((c) => c.name === name)
  env.advance = (ms) => timers.advance(ms)
  env.boardAt = (x, y, view = env.view) => ({ x: (x - view.tx) / view.s, y: (y - view.ty) / view.s })

  env.pen = {
    hover: (x, y, { target = el, id = 1, buttons = 0 } = {}) =>
      dispatch(target, pointer('pointermove', 'pen', id, x, y, { buttons, pressure: 0 })),
    down: (x, y, { target = el, id = 5, p = 0.5, button = 0 } = {}) =>
      dispatch(target, pointer('pointerdown', 'pen', id, x, y, { pressure: p, button, buttons: button === 0 ? 1 : 2 })),
    // samples: [[x, y, p], ...] 이면 getCoalescedEvents가 그 점들을 돌려준다. list: 'none'이면 메서드가 없고, 'empty'면 빈 배열
    move: (x, y, { target = el, id = 5, p = 0.5, samples = null, list = 'self' } = {}) => {
      const e = pointer('pointermove', 'pen', id, x, y, { pressure: p })
      if (samples) {
        e.getCoalescedEvents = () =>
          samples.map(([sx, sy, sp], i) =>
            forbid(
              { ...at(sx, sy), pressure: sp, timeStamp: clock.t - 10 + i },
              ['pointerId', 'target', 'offsetX', 'offsetY'],
              '중간 점(coalesced)',
            ),
          )
      } else if (list === 'self') {
        e.getCoalescedEvents = () => [{ ...at(x, y), pressure: p, timeStamp: e.timeStamp }]
      } else if (list === 'empty') {
        e.getCoalescedEvents = () => []
      }
      return dispatch(target, e)
    },
    // pointerup의 필압은 0이고 읽으면 안 된다
    up: (x, y, { target = el, id = 5 } = {}) =>
      dispatch(target, forbid(pointer('pointerup', 'pen', id, x, y, { buttons: 0 }), ['pressure'], 'pointerup')),
    cancel: ({ target = el, id = 5 } = {}) => dispatch(target, cancelEvent('pen', id)),
  }
  env.touch = {
    down: (id, x, y, { target = el, size = 20 } = {}) =>
      dispatch(target, pointer('pointerdown', 'touch', id, x, y, { width: size, height: size * 0.8 })),
    move: (id, x, y, { target = el, size = 20 } = {}) => {
      const e = pointer('pointermove', 'touch', id, x, y, { width: size, height: size * 0.8 })
      e.getCoalescedEvents = () => [{ ...at(x, y), pressure: 0.5, timeStamp: e.timeStamp }]
      return dispatch(target, e)
    },
    up: (id, x, y, { target = el } = {}) =>
      dispatch(target, forbid(pointer('pointerup', 'touch', id, x, y, { buttons: 0 }), ['pressure'], 'pointerup')),
    cancel: (id, { target = el } = {}) => dispatch(target, cancelEvent('touch', id)),
  }
  env.mouse = {
    down: (x, y, { button = 0, target = el } = {}) =>
      dispatch(target, pointer('pointerdown', 'mouse', 1, x, y, { button, buttons: [1, 4, 2][button] ?? 1 })),
    move: (x, y, { buttons = 1, target = el } = {}) => {
      const e = pointer('pointermove', 'mouse', 1, x, y, { buttons, pressure: buttons ? 0.5 : 0 })
      e.getCoalescedEvents = () => [{ ...at(x, y), pressure: e.pressure, timeStamp: e.timeStamp }]
      return dispatch(target, e)
    },
    up: (x, y, { button = 0, target = el } = {}) =>
      dispatch(target, forbid(pointer('pointerup', 'mouse', 1, x, y, { button, buttons: 0 }), ['pressure'], 'pointerup')),
  }
  env.lost = (pointerId, pointerType = 'pen') => dispatch(el, base('lostpointercapture', { pointerId, pointerType }))
  env.leave = (pointerType = 'pen', pointerId = 1) => dispatch(el, base('pointerleave', { pointerId, pointerType }))
  env.wheel = (x, y, props = {}) =>
    dispatch(
      props.target || el,
      base('wheel', { ...at(x, y), deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false, shiftKey: false, ...props }),
    )
  env.click = (target, props = {}) => dispatch(target, base('click', { detail: 1, ...props }))
  return env
}

const near = (actual, expected, eps, message = '') =>
  assert.ok(Math.abs(actual - expected) <= eps, `${message} ${actual} ≉ ${expected} (허용 ${eps})`)

// 화면의 한 점 아래에 있는 판의 점이 한 번에 얼마나 움직였는지의 최댓값 (튀는지 보기 위해)
function maxStep(views, at = { x: 500, y: 300 }) {
  let max = 0
  for (let i = 1; i < views.length; i++) {
    const a = { x: (at.x - views[i - 1].tx) / views[i - 1].s, y: (at.y - views[i - 1].ty) / views[i - 1].s }
    const b = { x: (at.x - views[i].tx) / views[i].s, y: (at.y - views[i].ty) / views[i].s }
    max = Math.max(max, Math.hypot(a.x - b.x, a.y - b.y))
  }
  return max
}

// 손가락 여러 개를 한꺼번에 옮긴다 (브라우저는 손가락마다 pointermove를 따로 준다)
function touchMoveAll(env, points) {
  for (const [id, x, y] of points) env.touch.move(id, x, y)
}

// ── 1. 펜으로 쓰기 ─────────────────────────────────────────────────────────

test('펜 획: 댐 → 중간 점 묶음 3번 → 뗌. 받은 점을 모두, 캔버스 기준 좌표로 넘긴다', () => {
  const env = createEnv()
  const { el, calls } = env
  assert.equal(env.input.isBusy(), false)

  env.pen.down(10, 20, { p: 0.3 })
  assert.equal(env.input.isBusy(), true)
  assert.equal(env.input.isPenDown(), true)
  assert.deepEqual(el.captured, [5], 'pointerdown에서 setPointerCapture')
  assert.equal(el.rectReads, 1, '댈 때 캔버스 위치는 한 번만 읽는다')

  env.clock.t += 16
  env.pen.move(16, 26, { samples: [[12, 22, 0.31], [14, 24, 0.32], [16, 26, 0.33]] })
  assert.equal(el.rectReads, 2, '점이 3개여도 이벤트마다 한 번만 읽는다')
  env.clock.t += 16
  env.pen.move(18, 28, { samples: [[18, 28, 0.4]] })
  env.clock.t += 16
  env.pen.move(26, 36, { samples: [[20, 30, 0.5], [22, 32, 0.6], [24, 34, 0.7], [26, 36, 0.8]] })
  env.clock.t += 16
  env.pen.up(26, 36)

  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokePoints', 'strokePoints', 'strokePoints', 'strokeEnd'])
  assert.deepEqual(calls[0], { name: 'getDragMode', pointerType: 'pen' })
  assert.deepEqual(calls[1].info, { pointerType: 'pen', pointerId: 5 })
  assert.deepEqual(calls[1].point, { x: 10, y: 20, p: 0.3, t: 998 }, '댄 점: 캔버스 기준 좌표, 기기 필압, 이벤트 시각')
  const sent = calls.filter((c) => c.name === 'strokePoints').map((c) => c.points)
  assert.deepEqual(sent.map((points) => points.length), [3, 1, 4])
  assert.deepEqual(
    sent.flat().map((p) => [p.x, p.y, p.p]),
    [[12, 22, 0.31], [14, 24, 0.32], [16, 26, 0.33], [18, 28, 0.4], [20, 30, 0.5], [22, 32, 0.6], [24, 34, 0.7], [26, 36, 0.8]],
  )
  assert.deepEqual(sent[0].map((p) => p.t), [1006, 1007, 1008], '점마다 제 시각')
  assert.equal(calls[5].point, null, '뗀 자리가 마지막 점과 같으면 null')
  assert.equal(env.input.isBusy(), false)
  assert.equal(env.input.isPenDown(), false)
  assert.equal(el.rectReads, 5, '댐 1 + 움직임 3 + 뗌 1')
  assert.equal(env.views.length, 0, '쓰는 동안 보기는 그대로')

  const s = env.input.stats()
  assert.equal(s.penSamples, 9)
  assert.equal(s.penEvents, 3)
  assert.deepEqual(s.samplesPerEvent, { avg: 2.67, max: 4 })
  assert.equal(s.penDownMs, 64)
  assert.equal(s.samplesPerSecond, 125, '8점 ÷ 0.064초')
  assert.deepEqual(s.pressure, { min: 0.3, max: 0.8 })
  assert.equal(s.coalescedSupported, true)
  assert.deepEqual(s.penPointerIds, [5])
})

test('getCoalescedEvents가 없으면(http) 이벤트 하나가 점 하나. 빈 배열을 돌려줘도 같다', () => {
  const env = createEnv()
  env.pen.down(10, 10)
  env.pen.move(12, 11, { list: 'none', p: 0.4 })
  assert.equal(env.input.stats().coalescedSupported, false)
  env.pen.move(14, 12, { list: 'none', p: 0.45 })
  env.pen.move(16, 13, { list: 'empty', p: 0.5 })
  env.pen.up(16, 13)
  const sent = env.only('strokePoints').map((c) => c.points)
  assert.deepEqual(sent.map((points) => points.length), [1, 1, 1])
  assert.deepEqual(sent.flat().map((p) => [p.x, p.y, p.p]), [[12, 11, 0.4], [14, 12, 0.45], [16, 13, 0.5]])
  assert.equal(env.only('strokeEnd')[0].point, null)
})

test('뗀 자리가 마지막 점과 다르면 그 자리를 넘기되, 필압은 직전 점의 값을 쓴다', () => {
  const env = createEnv()
  env.pen.down(10, 10, { p: 0.2 })
  env.pen.move(20, 10, { p: 0.6 })
  env.clock.t += 5
  env.pen.up(23, 11) // pressure를 읽으면 forbid가 오류를 낸다
  assert.deepEqual(env.only('strokeEnd')[0].point, { x: 23, y: 11, p: 0.6, t: 1003 })

  // 움직임 없이 다른 자리에서 뗀 경우: 댄 점의 필압
  env.pen.down(50, 50, { p: 0.25 })
  env.pen.up(50, 52)
  assert.deepEqual(env.only('strokeEnd')[1].point, { x: 50, y: 52, p: 0.25, t: 1003 })
})

test('캔버스 위치가 바뀌어도 그때그때의 위치를 뺀다', () => {
  const env = createEnv()
  env.pen.down(10, 10)
  env.el.rect = { left: 300, top: 200, width: 1000, height: 600 } // 레이아웃이 바뀜 (좌표 도우미도 이 값을 쓴다)
  env.pen.move(40, 50)
  assert.deepEqual(env.only('strokePoints')[0].points.map((p) => [p.x, p.y]), [[40, 50]])
  env.pen.up(40, 50)
})

// ── 2. strokeStart가 거절할 때 ─────────────────────────────────────────────

test('strokeStart가 false를 돌려주면 그 접촉은 버린다: 콜백은 더 없고, 뗄 때까지 닿아 있음으로 센다', () => {
  const env = createEnv()
  env.accept = false
  env.pen.down(10, 10)
  assert.equal(env.input.isBusy(), true)
  assert.equal(env.input.isPenDown(), true)
  env.pen.move(20, 20)
  env.pen.move(30, 30)
  // 버린 접촉이어도 손바닥 규칙에서는 펜이 닿아 있는 것이다
  env.touch.down(11, 500, 300)
  touchMoveAll(env, [[11, 540, 300], [11, 580, 300]])
  env.touch.up(11, 580, 300)
  assert.equal(env.input.isBusy(), true, '뗄 때까지')
  env.pen.up(30, 30)
  assert.equal(env.input.isBusy(), false)
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart'])
  assert.equal(env.input.stats().ignoredTouches.penDown, 1)

  // 다음 접촉은 다시 물어본다
  env.accept = true
  env.pen.down(10, 10)
  env.pen.move(20, 20)
  env.pen.up(20, 20)
  assert.deepEqual(env.names(2), ['getDragMode', 'strokeStart', 'strokePoints', 'strokeEnd'])
})

test('strokeStart가 아무것도 돌려주지 않으면(undefined) 계속 쓴다', () => {
  const env = createEnv({ handlers: { strokeStart: () => {} } })
  env.pen.down(10, 10)
  env.pen.move(20, 20)
  env.pen.up(20, 20)
  assert.deepEqual(env.names(), ['getDragMode', 'strokePoints', 'strokeEnd'])
})

// ── 3. 쓸지 끌지, 버튼 ─────────────────────────────────────────────────────

test('getDragMode는 접촉마다 한 번만 묻고, 뗄 때까지 바꾸지 않는다', () => {
  const env = createEnv()
  env.pen.down(100, 100)
  env.dragMode = 'pan' // 쓰는 도중에 도구가 바뀌어도
  for (let i = 1; i <= 5; i++) env.pen.move(100 + i * 10, 100)
  env.pen.up(150, 100)
  assert.equal(env.only('getDragMode').length, 1)
  assert.equal(env.only('strokePoints').length, 5, '끝까지 쓴다')
  assert.equal(env.views.length, 0)
})

test("getDragMode가 'pan'이면 펜으로 끌어서 이동한다: 슬롭 뒤 setView, gestureStart / gestureEnd, 확대 없음", () => {
  const env = createEnv()
  env.dragMode = 'pan'
  env.view = { s: 2, tx: 30, ty: 40 }
  env.pen.down(100, 100)
  assert.equal(env.input.isBusy(), true, '끌어서 이동도 닿아 있는 동안은 바쁨')
  env.pen.move(103, 100) // 슬롭(6px) 안
  env.pen.move(105, 100)
  assert.deepEqual(env.names(), ['getDragMode'], '슬롭을 넘기 전에는 아무 일도 없다')
  env.pen.move(108, 100) // 슬롭을 넘음: 여기를 기준으로 삼는다(튀지 않게)
  assert.deepEqual(env.names(), ['getDragMode'])
  env.pen.move(118, 104)
  assert.deepEqual(env.names(), ['getDragMode', 'gestureStart', 'setView'], 'gestureStart는 첫 setView 바로 앞')
  assert.deepEqual(env.view, { s: 2, tx: 40, ty: 44 })
  assert.equal(env.calls[2].source, 'gesture')
  env.pen.move(128, 94)
  assert.deepEqual(env.view, { s: 2, tx: 50, ty: 34 })
  env.pen.up(128, 94)
  assert.deepEqual(env.names(3), ['setView', 'gestureEnd'])
  assert.equal(env.input.isBusy(), false)
  assert.equal(env.only('strokeStart').length, 0)

  // 슬롭을 넘지 않은 접촉은 gestureStart도 gestureEnd도 없다
  const before = env.calls.length
  env.pen.down(100, 100)
  env.pen.move(102, 101)
  env.pen.up(102, 101)
  assert.deepEqual(env.names(before), ['getDragMode'])
})

test('받은 쪽이 보기를 한계에서 멈춰 세워도 그 자리에서 이어 간다 (매번 보기를 새로 읽는다)', () => {
  const env = createEnv({
    handlers: {
      setView: (view) => {
        env.view = { ...view, tx: Math.min(view.tx, 20) } // tx는 20까지만
        env.views.push(env.view)
      },
    },
  })
  env.dragMode = 'pan'
  env.pen.down(100, 100)
  env.pen.move(110, 100)
  env.pen.move(150, 100) // +40 → 20에서 멈춤
  env.pen.move(250, 100) // +100 → 그대로 20
  assert.equal(env.view.tx, 20)
  env.pen.move(240, 100) // 10 되돌아오면 바로 10 움직인다 (멈춰 있던 만큼을 다시 돌아가지 않아도 된다)
  assert.equal(env.view.tx, 10)
  env.pen.up(240, 100)
})

test('마우스: 왼쪽은 쓰고, 가운데 버튼은 언제나 이동, 오른쪽은 아무것도 시작하지 않는다', () => {
  const env = createEnv()
  env.mouse.down(100, 100)
  env.mouse.move(120, 110)
  env.mouse.up(120, 110)
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokePoints', 'strokeEnd'])
  assert.deepEqual(env.calls[1].info, { pointerType: 'mouse', pointerId: 1 })

  let from = env.calls.length
  env.mouse.down(100, 100, { button: 1 })
  assert.equal(env.input.isBusy(), true)
  env.mouse.move(110, 100, { buttons: 4 })
  env.mouse.move(130, 105, { buttons: 4 })
  env.mouse.up(130, 105, { button: 1 })
  assert.deepEqual(env.names(from), ['gestureStart', 'setView', 'gestureEnd'], '가운데 버튼은 getDragMode를 묻지 않는다')
  assert.deepEqual(env.view, { s: 1, tx: 20, ty: 5 })

  from = env.calls.length
  env.mouse.down(100, 100, { button: 2 })
  assert.equal(env.input.isBusy(), false)
  env.mouse.move(150, 150, { buttons: 2 })
  env.mouse.up(150, 150, { button: 2 })
  assert.deepEqual(env.names(from), [])
  assert.deepEqual(env.el.captured, [1, 1, 1], '아무것도 시작하지 않아도 pointerdown마다 붙잡는다')
})

test('펜의 옆 버튼(2)과 지우개 끝(5)은 시작하지 않는다. 그래도 펜이 닿아 있는 것으로는 센다', () => {
  for (const button of [2, 5, 1]) {
    const env = createEnv()
    env.pen.down(100, 100, { button })
    assert.equal(env.input.isBusy(), false, `button ${button}`)
    assert.equal(env.input.isPenDown(), true)
    env.pen.move(120, 120)
    env.touch.down(11, 500, 300) // 손바닥
    touchMoveAll(env, [[11, 540, 300], [11, 580, 300]])
    env.pen.up(120, 120)
    assert.deepEqual(env.names(), [], `button ${button}: 콜백 없음`)
    assert.equal(env.input.isPenDown(), false)
    assert.equal(env.input.stats().ignoredTouches.penDown, 1)
  }
})

// ── 4. 손가락 확대·이동 ────────────────────────────────────────────────────

test('한 손가락 이동: 6px을 넘어야 시작하고, 넘은 자리부터 따라간다', () => {
  const env = createEnv()
  env.touch.down(11, 500, 300)
  env.touch.move(11, 503, 300)
  env.touch.move(11, 505.9, 300)
  assert.deepEqual(env.names(), [], '슬롭 안')
  env.touch.move(11, 506, 300) // 정확히 6px: 시작
  assert.deepEqual(env.names(), [])
  env.touch.move(11, 516, 310)
  assert.deepEqual(env.names(), ['gestureStart', 'setView'])
  assert.deepEqual(env.view, { s: 1, tx: 10, ty: 10 })
  assert.equal(env.input.isBusy(), false, '손가락 이동은 "펜·마우스가 닿아 있음"이 아니다')
  env.touch.up(11, 516, 310)
  assert.deepEqual(env.names(), ['gestureStart', 'setView', 'gestureEnd'])
  assert.equal(env.only('getDragMode').length, 0, "fingerDraws가 'off'이면 손가락은 묻지도 않는다")
  assert.equal(env.only('strokeStart').length, 0)
})

test('슬롭을 넘지 않은 손가락은 gestureStart도 gestureEnd도 부르지 않는다', () => {
  const env = createEnv()
  env.touch.down(11, 500, 300)
  env.touch.move(11, 503, 302)
  env.touch.up(11, 503, 302)
  env.touch.down(12, 500, 300)
  env.touch.cancel(12)
  assert.deepEqual(env.names(), [])
})

test('두 손가락 벌리기: 배율 = 슬롭을 넘은 뒤의 벌어진 비, 중심 아래의 판 위치는 그대로', () => {
  const env = createEnv()
  const gapAt = (gap) => [[11, 500 - gap / 2, 300], [12, 500 + gap / 2, 300]]
  env.touch.down(11, 450, 300)
  env.touch.down(12, 550, 300)
  let engaged = null // 슬롭을 넘은 순간의 { 중심, 벌어진 정도, 그 아래 판의 점 }
  const pos = new Map([[11, 450], [12, 550]])
  for (let gap = 104; gap <= 400; gap += 4) {
    for (const [id, x, y] of gapAt(gap)) {
      env.touch.move(id, x, y)
      pos.set(id, x)
      const cx = (pos.get(11) + pos.get(12)) / 2
      const d = (pos.get(12) - pos.get(11)) / 2
      if (!engaged && Math.abs(d - 50) >= INPUT.zoomSlopPx) {
        engaged = { cx, d, board: env.boardAt(cx, 300) }
        assert.equal(env.views.length, 0, '슬롭을 넘기 전에는 보기가 움직이지 않는다')
      } else if (engaged && env.views.length) {
        // 걸음마다: 슬롭을 넘을 때 중심 아래에 있던 판의 점이 지금 중심 아래에 있다
        const now = env.boardAt(cx, 300)
        near(now.x, engaged.board.x, 1e-9, '중심 아래 x')
        near(now.y, engaged.board.y, 1e-9, '중심 아래 y')
        near(env.view.s, d / engaged.d, 1e-9, '배율')
      }
    }
  }
  assert.equal(engaged.d, 62, '중심까지 평균 거리가 12px 바뀐 때 = 두 손가락 사이가 24px 바뀐 때')
  near(env.view.s, 200 / 62, 1e-9, '마지막 배율 = 400 / 124')
  near(env.boardAt(500, 300).x, 500, 1e-9)
  near(env.boardAt(500, 300).y, 300, 1e-9)
  assert.equal(env.only('strokeStart').length, 0, '손가락은 쓰지 않는다')
  assert.equal(env.only('gestureStart').length, 1)
  assert.ok(env.calls.every((c) => c.name !== 'setView' || c.source === 'gesture'))
  env.touch.up(11, 300, 300)
  env.touch.up(12, 700, 300)
  assert.equal(env.only('gestureEnd').length, 1, '마지막 손가락이 떨어질 때 한 번')
})

test('나란히 움직이는 두 손가락은 이동만 한다 (확대가 새어 들지 않는다)', () => {
  const env = createEnv()
  env.touch.down(11, 400, 300)
  env.touch.down(12, 600, 300)
  for (let i = 1; i <= 30; i++) touchMoveAll(env, [[11, 400 + i * 4, 300 + i * 3], [12, 600 + i * 4, 300 + i * 3]])
  assert.equal(env.view.s, 1)
  assert.ok(env.view.tx > 100 && env.view.ty > 70)
})

test('배율은 getScaleLimits 안에서 멈추고, 멈춰도 중심 아래의 점은 그대로다', () => {
  const env = createEnv()
  env.limits = { min: 0.5, max: 2 }
  const pinchTo = (gap) => touchMoveAll(env, [[11, 500 - gap / 2, 300], [12, 500 + gap / 2, 300]])
  env.touch.down(11, 450, 300)
  env.touch.down(12, 550, 300)
  for (let gap = 104; gap <= 160; gap += 8) pinchTo(gap)
  assert.ok(env.view.s > 1.1 && env.view.s < 2, `확대가 시작됐다 (${env.view.s})`)
  const anchor = env.boardAt(500, 300) // 두 손가락의 중심 아래에 있는 판의 점
  for (let gap = 168; gap <= 600; gap += 8) pinchTo(gap)
  assert.equal(env.view.s, 2)
  near(env.boardAt(500, 300).x, anchor.x, 1e-9)
  near(env.boardAt(500, 300).y, anchor.y, 1e-9)
  for (let gap = 600; gap >= 40; gap -= 8) pinchTo(gap)
  assert.equal(env.view.s, 0.5)
  near(env.boardAt(500, 300).x, anchor.x, 1e-9)
  near(env.boardAt(500, 300).y, anchor.y, 1e-9)
})

test('손가락 수가 바뀌어도 튀지 않는다: 2 → 1 → 2', () => {
  const env = createEnv()
  env.touch.down(11, 400, 300)
  env.touch.down(12, 600, 300)
  for (let i = 1; i <= 20; i++) touchMoveAll(env, [[11, 400 - i * 3, 300], [12, 600 + i * 3, 300]])
  env.touch.up(12, 660, 300) // 한 손가락을 뗀다
  for (let i = 1; i <= 20; i++) env.touch.move(11, 340 + i * 4, 300 + i * 2)
  env.touch.down(12, 700, 500) // 멀리 다시 댄다
  for (let i = 1; i <= 20; i++) touchMoveAll(env, [[11, 420 + i * 2, 340], [12, 700 + i * 2, 500]])
  assert.ok(env.views.length > 60, `보기 갱신 ${env.views.length}번`)
  assert.ok(maxStep(env.views) <= INPUT.panSlopPx, `가장 큰 한 걸음 ${maxStep(env.views).toFixed(2)}px`)
  assert.equal(env.only('gestureStart').length, 1, '손가락 수가 바뀌어도 같은 제스처')
  assert.equal(env.only('gestureEnd').length, 0)
  env.touch.up(11, 460, 340)
  env.touch.up(12, 740, 500)
  assert.equal(env.only('gestureEnd').length, 1)
})

test('손가락 수가 바뀌어도 튀지 않는다: 세 번째 손가락이 닿았다 떨어짐', () => {
  const env = createEnv()
  const two = (i) => [[11, 400 - i * 2, 300], [12, 600 + i * 2, 300]]
  env.touch.down(11, 400, 300)
  env.touch.down(12, 600, 300)
  for (let i = 1; i <= 15; i++) touchMoveAll(env, two(i))
  env.touch.down(13, 500, 550)
  for (let i = 16; i <= 30; i++) touchMoveAll(env, [...two(i), [13, 500, 550 + (i - 15)]])
  env.touch.up(13, 500, 565)
  for (let i = 31; i <= 45; i++) touchMoveAll(env, two(i))
  assert.ok(env.views.length > 60)
  assert.ok(maxStep(env.views) <= INPUT.panSlopPx, `가장 큰 한 걸음 ${maxStep(env.views).toFixed(2)}px`)
})

test('손가락을 더 대면 확대는 다시 슬롭을 넘어야 시작한다', () => {
  const env = createEnv()
  env.touch.down(11, 400, 300)
  for (let i = 1; i <= 5; i++) env.touch.move(11, 400 + i * 4, 300) // 한 손가락 이동 중
  env.touch.down(12, 800, 300) // 멀리 두 번째 손가락: 벌어진 정도가 0 → 190으로 확 바뀐다
  const sBefore = env.view.s
  touchMoveAll(env, [[11, 422, 300], [12, 802, 300]])
  assert.equal(env.view.s, sBefore, '닿기만 해서는 배율이 바뀌지 않는다')
  touchMoveAll(env, [[11, 400, 300], [12, 830, 300]]) // 벌어진 정도 +25: 슬롭(12)을 넘었다. 여기서부터 확대를 잰다
  assert.equal(env.view.s, sBefore, '슬롭을 넘는 순간에는 배율이 튀지 않는다')
  touchMoveAll(env, [[11, 380, 300], [12, 850, 300]])
  near(env.view.s, sBefore * (235 / 215), 1e-9, '그 뒤로는 벌어진 비만큼')
})

// ── 5. 손바닥 규칙 ─────────────────────────────────────────────────────────

test('규칙 1: 펜이 닿아 있는 동안 시작한 손가락은 뗄 때까지 무시한다', () => {
  const env = createEnv()
  env.pen.down(300, 300)
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  env.pen.up(300, 300)
  env.advance(1000) // 펜이 멀어진 뒤에도, 그 손가락은 뗄 때까지 무시
  for (let i = 11; i <= 20; i++) env.touch.move(11, 700 + i * 5, 400)
  env.touch.up(11, 800, 400)
  assert.equal(env.views.length, 0)
  assert.deepEqual(env.input.stats().ignoredTouches, { penDown: 1, cooldown: 0, palmSize: 0 })
  // 뗀 뒤 새로 댄 손가락은 움직인다
  env.touch.down(12, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(12, 700 + i * 5, 400)
  env.touch.up(12, 750, 400)
  assert.ok(env.view.tx > 30)
})

test('규칙 2: 펜이 다른 곳(툴바) 위에 떠 있어도, 0.4초 안에 시작한 손가락은 무시한다', () => {
  const env = createEnv()
  env.pen.hover(20, 20, { target: env.button }) // 캔버스가 아닌 버튼 위의 호버
  assert.equal(env.input.isPenNear(), true)
  assert.equal(env.input.isPenDown(), false)
  env.clock.t += 399
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  env.touch.up(11, 750, 400)
  assert.equal(env.views.length, 0)
  assert.deepEqual(env.input.stats().ignoredTouches, { penDown: 0, cooldown: 1, palmSize: 0 })
  assert.equal(env.only('hover').length, 0, '캔버스 밖의 호버는 hover 콜백을 부르지 않는다')

  // 정확히 0.4초가 지나면 가까이 있지 않다
  env.clock.t = 1000 + INPUT.penCooldownMs
  assert.equal(env.input.isPenNear(), false)
  env.touch.down(12, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(12, 700 + i * 5, 400)
  env.touch.up(12, 750, 400)
  assert.ok(env.view.tx > 30, '쿨다운 뒤에는 이동한다')
})

test('펜을 뗀 뒤에도 0.4초 동안은 가까이 있는 것으로 본다', () => {
  const env = createEnv()
  env.pen.down(300, 300)
  env.pen.up(300, 300)
  env.clock.t += 100
  env.touch.down(11, 700, 400)
  env.touch.move(11, 750, 400)
  env.touch.move(11, 790, 400)
  env.touch.up(11, 790, 400)
  assert.equal(env.views.length, 0)
  assert.equal(env.input.stats().ignoredTouches.cooldown, 1)
})

test('규칙 3: 얼마 안 된 손가락 이동 중에 펜이 닿으면 되돌린다. 순서는 되돌리는 setView → gestureEnd → strokeStart', () => {
  const env = createEnv()
  env.view = { s: 1.5, tx: 7, ty: -3 }
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400 + i * 3)
  assert.ok(env.view.tx > 40, '손바닥이 먼저 화면을 밀었다')
  env.clock.t += 300 // 첫 손가락이 닿은 지 0.3초
  const from = env.calls.length
  env.pen.down(300, 300)
  assert.deepEqual(env.names(from), ['setView', 'gestureEnd', 'getDragMode', 'strokeStart'])
  assert.deepEqual(env.calls[from], { name: 'setView', view: { s: 1.5, tx: 7, ty: -3 }, source: 'revert' })
  assert.deepEqual(env.view, { s: 1.5, tx: 7, ty: -3 })

  // 손바닥이 계속 미끄러져도, 펜을 뗀 뒤에도 그 손가락은 무시한다
  env.pen.move(320, 310)
  env.touch.move(11, 800, 500)
  env.pen.up(320, 310)
  env.advance(1000)
  env.touch.move(11, 850, 550)
  assert.deepEqual(env.view, { s: 1.5, tx: 7, ty: -3 })
  assert.equal(env.only('gestureEnd').length, 1)
  env.touch.up(11, 850, 550)
  assert.equal(env.only('gestureEnd').length, 1, '이미 끝난 제스처라 다시 부르지 않는다')
  assert.deepEqual(env.input.stats().reverts, { penLanded: 1, cancelThenPen: 0, palmSize: 0 })
})

test('규칙 3: 오래 한 손가락 이동(0.5초 이상) 중에 펜이 닿으면 이동은 끝내되 보기는 그대로 둔다', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  const reached = { ...env.view }
  env.clock.t += INPUT.revertYoungGestureMs // 정확히 0.5초: 더는 "얼마 안 된" 것이 아니다
  const from = env.calls.length
  env.pen.down(300, 300)
  assert.deepEqual(env.names(from), ['gestureEnd', 'getDragMode', 'strokeStart'])
  env.touch.move(11, 900, 400)
  assert.deepEqual(env.view, reached)
  assert.equal(env.input.stats().reverts.penLanded, 0)
  env.pen.up(300, 300)
  env.touch.up(11, 900, 400)
})

test('규칙 3: 0.5초는 첫 손가락이 닿은 때부터 잰다 (나중에 닿은 손가락이나 움직이기 시작한 때가 아니다)', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  env.clock.t += 450
  env.touch.down(12, 800, 400) // 두 번째 손가락은 방금 닿았다
  for (let i = 1; i <= 10; i++) touchMoveAll(env, [[11, 700 + i * 5, 400], [12, 800 + i * 5, 400]])
  env.clock.t += 60 // 첫 손가락부터 0.51초
  const reached = { ...env.view }
  env.pen.down(300, 300)
  assert.deepEqual(env.view, reached, '되돌리지 않는다')
  assert.equal(env.only('gestureEnd').length, 1)
})

test('규칙 3: 아직 움직이지 않은 손가락도, 펜이 닿는 순간 닿아 있었으면 뗄 때까지 무시한다', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400) // 얹기만 한 손바닥
  env.clock.t += 2000
  env.pen.down(300, 300)
  env.pen.up(300, 300)
  env.advance(1000) // 펜이 멀어진 뒤
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  assert.equal(env.views.length, 0)
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokeEnd'], 'gestureStart·gestureEnd 없음')
})

test('규칙 3은 펜이 캔버스 밖(버튼)에 닿아도 듣는다', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  env.clock.t += 100
  const from = env.calls.length
  env.pen.down(10, 10, { target: env.button }) // 펜으로 버튼을 누름
  assert.deepEqual(env.names(from), ['setView', 'gestureEnd'])
  assert.deepEqual(env.view, { s: 1, tx: 0, ty: 0 })
  assert.equal(env.input.isPenDown(), true)
  assert.equal(env.input.isBusy(), false, '캔버스에서 시작한 접촉은 없다')
  env.pen.up(10, 10, { target: env.button })
  assert.equal(env.input.isPenDown(), false)
})

test('규칙 4 (안드로이드 순서): 손가락 이동 → 손가락 취소 → 50ms 뒤 펜 호버 → 되돌린다', () => {
  const env = createEnv()
  env.view = { s: 2, tx: 5, ty: 6 }
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400 + i * 3)
  env.clock.t += 200
  const reached = { ...env.view }
  env.touch.cancel(11) // 좌표를 읽으면 forbid가 오류를 낸다
  assert.deepEqual(env.view, reached, '취소만으로는 그때까지의 이동을 유지한다')
  assert.deepEqual(env.names().slice(-1), ['gestureEnd'])
  env.clock.t += 50
  const from = env.calls.length
  env.pen.hover(300, 300)
  assert.deepEqual(env.calls[from], { name: 'setView', view: { s: 2, tx: 5, ty: 6 }, source: 'revert' })
  assert.deepEqual(env.names(from), ['setView', 'hover'], 'gestureEnd는 취소 때 이미 불렀다')
  const s = env.input.stats()
  assert.deepEqual(s.reverts, { penLanded: 0, cancelThenPen: 1, palmSize: 0 })
  assert.deepEqual(s.cancelToPen, [{ cancelToPenMs: 50, gestureAgeMs: 200, moved: true, reverted: true }])
  // 기록은 한 번 쓰고 잊는다
  env.clock.t += 10
  env.pen.hover(301, 300)
  env.pen.down(301, 300)
  assert.equal(env.only('setView').filter((c) => c.source === 'revert').length, 1)
})

test('규칙 4: 취소 뒤 펜이 닿는 것으로 시작해도(호버 없이) 되돌리고 나서 쓴다', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  env.touch.cancel(11)
  env.clock.t += 5
  const from = env.calls.length
  env.pen.down(300, 300)
  assert.deepEqual(env.names(from), ['setView', 'getDragMode', 'strokeStart'])
  assert.equal(env.calls[from].source, 'revert')
  assert.deepEqual(env.view, { s: 1, tx: 0, ty: 0 })
})

test('규칙 4: 펜이 창(0.3초)이 지난 뒤에 오면 되돌리지 않는다. 간격은 그래도 적어 둔다', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  env.clock.t += 100
  env.touch.cancel(11)
  const reached = { ...env.view }
  env.clock.t += INPUT.cancelThenPenWindowMs + 1
  env.pen.hover(300, 300)
  assert.deepEqual(env.view, reached)
  const s = env.input.stats()
  assert.equal(s.reverts.cancelThenPen, 0)
  assert.deepEqual(s.cancelToPen, [{ cancelToPenMs: 301, gestureAgeMs: 100, moved: true, reverted: false }])
})

test('규칙 4: 오래 한 제스처(0.5초 이상)는 취소 뒤 바로 펜이 와도 되돌리지 않는다', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  env.clock.t += 600
  env.touch.cancel(11)
  const reached = { ...env.view }
  env.clock.t += 20
  env.pen.hover(300, 300)
  env.pen.down(300, 300)
  assert.deepEqual(env.view, reached)
  assert.deepEqual(env.input.stats().cancelToPen, [{ cancelToPenMs: 20, gestureAgeMs: 600, moved: true, reverted: false }])
})

test('규칙 4: 두 손가락이 차례로 취소돼도(안드로이드는 모두 취소한다) 처음 보기로 되돌린다', () => {
  const env = createEnv()
  env.touch.down(11, 600, 400)
  env.touch.down(12, 700, 420)
  for (let i = 1; i <= 10; i++) touchMoveAll(env, [[11, 600 + i * 5, 400], [12, 700 + i * 6, 420]])
  assert.notDeepEqual(env.view, { s: 1, tx: 0, ty: 0 })
  env.clock.t += 150
  env.touch.cancel(11)
  assert.equal(env.only('gestureEnd').length, 0, '손가락이 남아 있다')
  env.touch.cancel(12)
  assert.equal(env.only('gestureEnd').length, 1)
  env.clock.t += 30
  env.pen.down(300, 300)
  assert.deepEqual(env.view, { s: 1, tx: 0, ty: 0 })
})

test('규칙 4: 마지막 손가락이 취소가 아니라 그냥 떨어졌으면 되돌리지 않는다', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  env.touch.up(11, 750, 400)
  const reached = { ...env.view }
  env.clock.t += 20
  env.pen.hover(300, 300)
  assert.deepEqual(env.view, reached)
  assert.deepEqual(env.input.stats().cancelToPen, [])
})

test('규칙 4: 취소와 펜 사이에 보기가 달리 바뀌었으면(휠) 되돌리지 않는다', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  env.touch.cancel(11)
  env.clock.t += 20
  env.wheel(500, 300, { deltaY: 40 })
  const reached = { ...env.view }
  env.clock.t += 20
  env.pen.hover(300, 300)
  assert.deepEqual(env.view, reached)
  assert.equal(env.input.stats().cancelToPen[0].reverted, false)
})

test('규칙 4: 움직이지 않은 손가락이 취소됐다면 되돌릴 것이 없다 (간격만 적는다)', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  env.clock.t += 80
  env.touch.cancel(11)
  env.clock.t += 12
  env.pen.down(300, 300)
  assert.equal(env.only('setView').length, 0)
  assert.deepEqual(env.input.stats().cancelToPen, [{ cancelToPenMs: 12, gestureAgeMs: 80, moved: false, reverted: false }])
})

test('손가락의 pointercancel: 그때까지의 이동을 유지하고, 다음 제스처가 정상으로 돈다', () => {
  const env = createEnv()
  env.touch.down(11, 500, 300)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 500 + i * 5, 300)
  env.touch.cancel(11)
  const tx = env.view.tx
  assert.ok(tx > 30)
  assert.deepEqual(env.input.stats().fingers, { down: 0, ignored: 0 }, '남은 손가락 없음')
  env.clock.t += 1000
  env.touch.down(12, 500, 300)
  for (let i = 1; i <= 10; i++) env.touch.move(12, 500, 300 + i * 5)
  env.touch.up(12, 500, 350)
  assert.equal(env.view.tx, tx)
  assert.ok(env.view.ty > 30)
  assert.deepEqual(env.names().filter((n) => n.startsWith('gesture')), ['gestureStart', 'gestureEnd', 'gestureStart', 'gestureEnd'])
})

test('palmSizePx: 넓게 닿은 접촉은 무시한다. 닿은 뒤에 넓어져도 무시하고, 얼마 안 된 이동이면 되돌린다', () => {
  const env = createEnv({ options: { palmSizePx: 40 } })
  env.touch.down(11, 500, 300, { size: 60 })
  for (let i = 1; i <= 10; i++) env.touch.move(11, 500 + i * 5, 300, { size: 60 })
  env.touch.up(11, 550, 300)
  assert.equal(env.views.length, 0)
  assert.equal(env.input.stats().ignoredTouches.palmSize, 1)

  // 작게 닿았다가 넓어짐
  env.touch.down(12, 500, 300, { size: 20 })
  for (let i = 1; i <= 5; i++) env.touch.move(12, 500 + i * 5, 300, { size: 20 })
  assert.ok(env.view.tx > 10)
  env.clock.t += 100
  const from = env.calls.length
  env.touch.move(12, 530, 300, { size: 45 })
  assert.deepEqual(env.names(from), ['setView', 'gestureEnd'])
  assert.equal(env.calls[from].source, 'revert')
  assert.deepEqual(env.view, { s: 1, tx: 0, ty: 0 })
  env.touch.move(12, 600, 300, { size: 20 }) // 다시 작아져도 뗄 때까지 무시
  assert.deepEqual(env.view, { s: 1, tx: 0, ty: 0 })
  env.touch.up(12, 600, 300)
  const s = env.input.stats()
  assert.equal(s.ignoredTouches.palmSize, 2)
  assert.equal(s.reverts.palmSize, 1)
  assert.deepEqual(s.touchSize, { median: 60, max: 60, count: 2 })
})

test('palmSizePx: 두 손가락 가운데 하나가 넓어지면 남은 손가락으로 튀지 않고 이어 간다', () => {
  const env = createEnv({ options: { palmSizePx: 40 } })
  env.touch.down(11, 400, 300)
  env.touch.down(12, 600, 300)
  for (let i = 1; i <= 10; i++) touchMoveAll(env, [[11, 400 + i * 4, 300], [12, 600 + i * 4, 300]])
  const before = env.views.length
  env.touch.move(12, 640, 300, { size: 50 })
  for (let i = 11; i <= 20; i++) env.touch.move(11, 400 + i * 4, 300)
  assert.ok(env.views.length > before)
  assert.ok(maxStep(env.views) <= INPUT.panSlopPx)
  assert.equal(env.only('gestureEnd').length, 0)
})

test('마우스로 쓰는 중에 닿은 손가락은 무시하고, 마우스를 누르면 하던 손가락 이동은 끝난다 (되돌리지는 않는다)', () => {
  const env = createEnv()
  env.touch.down(11, 700, 400)
  for (let i = 1; i <= 10; i++) env.touch.move(11, 700 + i * 5, 400)
  const reached = { ...env.view }
  const from = env.calls.length
  env.mouse.down(100, 100)
  assert.deepEqual(env.names(from), ['gestureEnd', 'getDragMode', 'strokeStart'])
  env.touch.move(11, 900, 400)
  env.touch.down(12, 300, 300)
  env.touch.move(12, 400, 300)
  env.touch.move(12, 450, 300)
  assert.deepEqual(env.view, reached)
  env.mouse.up(100, 100)
  assert.equal(env.input.stats().ignoredTouches.penDown, 1)
})

// ── 6. 취소, 붙잡기 풀림, 겹친 접촉 ────────────────────────────────────────

test("펜의 pointercancel → strokeCancel('pointercancel', { ms, px }). 좌표는 읽지 않는다", () => {
  const env = createEnv()
  env.pen.down(100, 100)
  env.clock.t += 40
  env.pen.move(103, 104, { samples: [[103, 104, 0.5]] }) // 5px
  env.clock.t += 40
  env.pen.move(109, 112, { samples: [[106, 108, 0.5], [109, 112, 0.5]] }) // 5 + 5px
  env.clock.t += 43
  env.pen.cancel()
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokePoints', 'strokePoints', 'strokeCancel'])
  const cancel = env.only('strokeCancel')[0]
  assert.equal(cancel.reason, 'pointercancel')
  assert.equal(cancel.info.ms, 123, 'pointerdown부터의 시간 (컨트롤러 시계)')
  near(cancel.info.px, 15, 1e-9, '그은 길이')
  assert.equal(env.input.isBusy(), false)
  assert.equal(env.input.isPenDown(), false)
  // 끝난 접촉의 뒤늦은 이벤트는 아무 일도 하지 않는다
  env.pen.move(120, 120)
  env.pen.up(120, 120)
  env.lost(5)
  assert.equal(env.calls.length, 5)
})

test("lostpointercapture → strokeCancel('lost'). 뗀 뒤에 오는 lostpointercapture는 무시한다", () => {
  const env = createEnv()
  env.pen.down(100, 100)
  env.clock.t += 30
  env.pen.move(100, 108)
  env.clock.t += 30
  env.lost(5)
  const cancel = env.only('strokeCancel')[0]
  assert.equal(cancel.reason, 'lost')
  assert.deepEqual(cancel.info, { ms: 60, px: 8 })
  assert.equal(env.input.isBusy(), false)

  const from = env.calls.length
  env.pen.down(100, 100, { id: 6 })
  env.pen.move(110, 100, { id: 6 })
  env.pen.up(110, 100, { id: 6 })
  env.lost(6) // 브라우저는 뗀 직후에 늘 이 이벤트를 준다
  assert.deepEqual(env.names(from), ['getDragMode', 'strokeStart', 'strokePoints', 'strokeEnd'])
})

test("앞 접촉이 남아 있는데(뗌을 놓침) 펜이 또 닿으면: 앞 것을 'lost'로 끝내고 새로 시작한다", () => {
  const env = createEnv()
  env.pen.down(100, 100, { id: 5 })
  env.clock.t += 20
  env.pen.move(110, 100, { id: 5 })
  env.clock.t += 500
  env.pen.down(200, 200, { id: 6 })
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokePoints', 'strokeCancel', 'getDragMode', 'strokeStart'])
  assert.equal(env.calls[3].reason, 'lost')
  assert.deepEqual(env.calls[3].info, { ms: 520, px: 10 })
  assert.deepEqual(env.calls[5].info, { pointerType: 'pen', pointerId: 6 })
  env.pen.move(120, 100, { id: 5 }) // 옛 접촉의 뒤늦은 이벤트
  env.pen.move(210, 200, { id: 6 })
  env.pen.up(210, 200, { id: 6 })
  assert.deepEqual(env.names(6), ['strokePoints', 'strokeEnd'])
  assert.deepEqual(env.only('strokePoints')[1].points.map((p) => [p.x, p.y]), [[210, 200]])
})

test('같은 번호의 펜이 뗌 없이 또 닿아도 같다. 마우스가 끼어들어도 같다', () => {
  const env = createEnv()
  env.pen.down(100, 100, { id: 5 })
  env.pen.down(150, 150, { id: 5 })
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokeCancel', 'getDragMode', 'strokeStart'])
  env.mouse.down(300, 300)
  assert.deepEqual(env.names(5), ['strokeCancel', 'getDragMode', 'strokeStart'])
  assert.equal(env.calls[5].reason, 'lost')
  assert.deepEqual(env.calls[7].info, { pointerType: 'mouse', pointerId: 1 })
  env.mouse.up(300, 300)
  assert.equal(env.input.isBusy(), false)
})

test('뗌을 놓친 마우스: 버튼이 눌리지 않은 움직임이 오면 그 접촉을 끝낸다 (바쁜 상태로 남지 않게)', () => {
  const env = createEnv()
  env.mouse.down(100, 100)
  env.clock.t += 10
  env.mouse.move(110, 100)
  env.clock.t += 10
  assert.equal(env.input.isBusy(), true)
  env.mouse.move(130, 100, { buttons: 0 })
  assert.equal(env.input.isBusy(), false)
  assert.equal(env.only('strokeCancel')[0].reason, 'lost')
  assert.deepEqual(env.only('strokeCancel')[0].info, { ms: 20, px: 10 })
})

test('뗌을 놓친 펜: 호버가 오면 "닿아 있음"을 풀고, 쓰던 접촉은 끝낸다', () => {
  const env = createEnv()
  env.pen.down(100, 100, { id: 5 })
  env.pen.move(110, 100, { id: 5 })
  assert.equal(env.input.isPenDown(), true)
  env.clock.t += 50
  env.pen.hover(130, 100, { id: 5 }) // 같은 번호로 떠서 움직인다: 뗌을 놓쳤다
  assert.equal(env.input.isPenDown(), false)
  assert.equal(env.input.isBusy(), false)
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokePoints', 'strokeCancel', 'hover'])
  assert.equal(env.calls[3].reason, 'lost')

  // 버튼 위에서 닿은 펜의 뗌을 놓친 경우에도 호버가 풀어 준다
  env.pen.down(10, 10, { target: env.button, id: 7 })
  assert.equal(env.input.isPenDown(), true)
  env.pen.hover(12, 10, { target: env.button, id: 7 })
  assert.equal(env.input.isPenDown(), false)
})

// ── 7. 손가락으로 쓰기 ─────────────────────────────────────────────────────

test("fingerDraws 'always': 한 손가락은 쓰고, 두 번째 손가락이 닿으면 쓰던 선을 버리고 둘이 이동·확대한다", () => {
  const env = createEnv({ options: { fingerDraws: 'always' } })
  env.touch.down(11, 300, 300)
  assert.equal(env.input.isBusy(), true)
  env.clock.t += 30
  for (let i = 1; i <= 5; i++) env.touch.move(11, 300 + i * 4, 300)
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', ...Array(5).fill('strokePoints')])
  assert.deepEqual(env.calls[0], { name: 'getDragMode', pointerType: 'touch' })
  assert.deepEqual(env.calls[1].info, { pointerType: 'touch', pointerId: 11 })
  env.clock.t += 30
  const from = env.calls.length
  env.touch.down(12, 600, 300)
  assert.deepEqual(env.names(from), ['strokeCancel'])
  assert.equal(env.calls[from].reason, 'second-finger')
  assert.deepEqual(env.calls[from].info, { ms: 60, px: 20 })
  assert.equal(env.input.isBusy(), false)
  for (let i = 1; i <= 20; i++) touchMoveAll(env, [[11, 320 + i * 4, 300 + i * 4], [12, 600 + i * 4, 300 + i * 4]])
  assert.ok(env.view.tx > 40 && env.view.ty > 40, '두 손가락이 이동했다')
  near(env.view.s, 1, 1e-12, '나란히 움직이면 배율은 그대로')
  assert.ok(maxStep(env.views) <= INPUT.panSlopPx)
  env.touch.up(12, 680, 380)
  for (let i = 1; i <= 5; i++) env.touch.move(11, 400 + i * 4, 380) // 남은 손가락은 계속 이동(다시 쓰지 않는다)
  env.touch.up(11, 420, 380)
  assert.equal(env.only('strokeStart').length, 1)
  assert.equal(env.only('gestureEnd').length, 1)

  // 한 손가락으로 끝까지 쓰면 strokeEnd
  const next = env.calls.length
  env.touch.down(13, 100, 100)
  env.touch.move(13, 110, 100)
  env.touch.up(13, 110, 100)
  assert.deepEqual(env.names(next), ['getDragMode', 'strokeStart', 'strokePoints', 'strokeEnd'])
})

test("fingerDraws 'always': 두 손가락 확대는 한 손가락이 먼저 닿아도 선(점)을 남기지 않고 확대한다", () => {
  const env = createEnv({ options: { fingerDraws: 'always' } })
  env.touch.down(11, 400, 300) // 첫 손가락: 잠깐 쓰기 접촉
  env.clock.t += 15
  env.touch.down(12, 440, 300)
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokeCancel'])
  assert.equal(env.calls[2].reason, 'second-finger', '받는 쪽은 second-finger를 언제나 버린다')
  for (let i = 1; i <= 20; i++) touchMoveAll(env, [[11, 400 - i * 6, 300], [12, 440 + i * 6, 300]])
  env.touch.up(12, 560, 300)
  env.touch.up(11, 280, 300)
  assert.ok(env.view.s > 3, `벌린 만큼 확대했다 (${env.view.s})`)
  assert.equal(env.only('strokeEnd').length + env.only('strokePoints').length, 0)
})

test("fingerDraws 'always': 화면 이동 도구(getDragMode 'pan')이면 손가락은 쓰지 않고 이동한다", () => {
  const env = createEnv({ options: { fingerDraws: 'always' } })
  env.dragMode = 'pan'
  env.touch.down(11, 300, 300)
  for (let i = 1; i <= 5; i++) env.touch.move(11, 300 + i * 4, 300)
  env.touch.up(11, 320, 300)
  assert.deepEqual(env.names(), ['getDragMode', 'gestureStart', 'setView', 'setView', 'setView', 'gestureEnd'])
})

test("fingerDraws 'always': 펜을 본 뒤에도 손가락으로 쓴다. 다만 펜이 닿으면 쓰던 손가락 선은 버리고 그 손가락은 무시한다", () => {
  const env = createEnv({ options: { fingerDraws: 'always' } })
  env.pen.hover(100, 100)
  env.advance(1000)
  env.touch.down(11, 300, 300)
  env.touch.move(11, 320, 300)
  assert.equal(env.only('strokeStart').length, 1, '펜을 본 뒤에도 쓴다')
  const from = env.calls.length
  env.pen.down(500, 500)
  assert.deepEqual(env.names(from), ['strokeCancel', 'getDragMode', 'strokeStart'])
  assert.equal(env.calls[from].reason, 'second-finger', '손바닥이 그은 선은 항상 버린다')
  env.touch.move(11, 400, 300) // 무시
  env.pen.move(510, 500)
  env.pen.up(510, 500)
  env.touch.move(11, 450, 300)
  env.touch.up(11, 450, 300)
  assert.deepEqual(env.names(from + 3), ['strokePoints', 'strokeEnd'])
  assert.equal(env.views.length, 0)
})

test("fingerDraws 'untilPen': 펜을 보기 전에는 손가락으로 쓰고, 펜 이벤트를 하나라도 본 뒤에는 쓰지 않는다", () => {
  const env = createEnv({ options: { fingerDraws: 'untilPen' } })
  env.touch.down(11, 300, 300)
  env.touch.move(11, 320, 300)
  env.touch.up(11, 320, 300)
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokePoints', 'strokeEnd'])
  assert.equal(env.input.stats().penSeen, false)

  env.pen.hover(10, 10, { target: env.button }) // 어디서든 펜을 한 번 봤다
  assert.equal(env.input.stats().penSeen, true)
  env.advance(1000)
  const from = env.calls.length
  env.touch.down(12, 300, 300)
  for (let i = 1; i <= 5; i++) env.touch.move(12, 300 + i * 4, 300)
  env.touch.up(12, 320, 300)
  assert.deepEqual(env.names(from), ['gestureStart', 'setView', 'setView', 'setView', 'gestureEnd'], "이제는 'off'와 같다")
})

test("fingerDraws 'untilPen': 손가락으로 쓰는 중에 펜을 처음 보면, 그 선을 버리고 그 손가락은 뗄 때까지 무시한다", () => {
  const env = createEnv({ options: { fingerDraws: 'untilPen' } })
  env.touch.down(11, 300, 300)
  env.touch.move(11, 320, 300)
  const from = env.calls.length
  env.pen.hover(500, 500)
  assert.deepEqual(env.names(from), ['strokeCancel', 'hover'])
  assert.equal(env.calls[from].reason, 'second-finger')
  assert.equal(env.input.isBusy(), false)
  env.advance(1000)
  env.touch.move(11, 400, 300)
  env.touch.move(11, 450, 300)
  env.touch.up(11, 450, 300)
  assert.equal(env.views.length, 0)
  assert.equal(env.only('strokePoints').length, 1)
})

test('손가락으로 쓰기: 펜이 가까이 있을 때 닿은 손가락은 쓰지도 이동하지도 않는다. 판 밖에서 시작한 손가락은 버린다', () => {
  const env = createEnv({ options: { fingerDraws: 'always' } })
  env.pen.hover(100, 100)
  env.touch.down(11, 300, 300)
  env.touch.move(11, 350, 300)
  env.touch.up(11, 350, 300)
  assert.deepEqual(env.names(), ['hover'])

  env.advance(1000)
  assert.deepEqual(env.names(), ['hover', 'hover'], '타이머가 hover(null)을 보냈다')
  env.accept = false
  const from = env.calls.length
  env.touch.down(12, 300, 300)
  assert.equal(env.input.isBusy(), true)
  env.touch.move(12, 350, 300)
  env.touch.up(12, 350, 300)
  assert.deepEqual(env.names(from), ['getDragMode', 'strokeStart'], '거절된 뒤에는 콜백이 없다')
  assert.equal(env.input.isBusy(), false)
})

test("fingerDraws의 기본은 'off'이고, 모르는 값도 'off'로 본다", () => {
  for (const options of [{}, { fingerDraws: true }, { fingerDraws: 'yes' }]) {
    const env = createEnv({ options })
    env.touch.down(11, 300, 300)
    for (let i = 1; i <= 5; i++) env.touch.move(11, 300 + i * 4, 300)
    env.touch.up(11, 320, 300)
    assert.equal(env.only('strokeStart').length, 0)
    assert.equal(env.only('gestureStart').length, 1)
  }
})

// ── 8. 규칙 7: 버튼에 얹힌 손바닥 ──────────────────────────────────────────

test('규칙 7: 펜이 가까이 있을 때 버튼에 닿은 손가락의 click은 막는다', () => {
  const env = createEnv()
  let reached = 0
  env.button.addEventListener('click', () => reached++)
  env.pen.hover(300, 300) // 펜이 캔버스 위에 떠 있다
  env.clock.t += 100
  env.touch.down(21, 0, 0, { target: env.button })
  env.clock.t += 60
  env.touch.up(21, 0, 0, { target: env.button })
  const click = env.click(env.button, { pointerType: 'touch', pointerId: 21 })
  assert.equal(click.defaultPrevented, true)
  assert.equal(click.immediateStopped, true)
  assert.equal(reached, 0, '버튼의 듣개까지 가지 않는다')
  assert.equal(env.input.stats().blockedClicks, 1)
  assert.equal(env.views.length, 0)
  assert.equal(env.only('strokeStart').length, 0, '버튼 위의 손가락은 캔버스 입력이 아니다')

  // 같은 번호의 click이 또 와도(있을 수 없지만) 한 번 쓴 표시는 잊는다
  const again = env.click(env.button, { pointerType: 'touch', pointerId: 21 })
  assert.equal(again.defaultPrevented, false)
  assert.equal(reached, 1)
})

test('규칙 7: 버튼에 닿아 있는 동안 펜 이벤트가 오면 그 손가락의 click도 막는다', () => {
  const env = createEnv()
  let reached = 0
  env.button.addEventListener('click', () => reached++)
  env.touch.down(21, 0, 0, { target: env.button }) // 펜이 없을 때 닿았다
  env.clock.t += 200
  env.pen.hover(300, 300) // 닿아 있는 동안 펜이 다가왔다
  env.clock.t += 2000 // 펜이 다시 멀어졌어도
  env.touch.up(21, 0, 0, { target: env.button })
  const click = env.click(env.button, { pointerType: 'touch', pointerId: 21 })
  assert.equal(click.defaultPrevented, true)
  assert.equal(reached, 0)
  assert.equal(env.input.stats().blockedClicks, 1)
})

test('규칙 7: 펜이 멀리 있으면 손가락 click은 그대로 간다. 펜·마우스·키보드의 click은 언제나 간다', () => {
  const env = createEnv()
  let reached = 0
  env.button.addEventListener('click', () => reached++)
  // 펜이 없는 평소의 손가락
  env.touch.down(21, 0, 0, { target: env.button })
  env.touch.up(21, 0, 0, { target: env.button })
  assert.equal(env.click(env.button, { pointerType: 'touch', pointerId: 21 }).defaultPrevented, false)
  assert.equal(reached, 1)

  // 펜 호버 뒤 쿨다운이 지난 손가락
  env.pen.hover(300, 300)
  env.advance(INPUT.penCooldownMs)
  env.touch.down(22, 0, 0, { target: env.button })
  env.touch.up(22, 0, 0, { target: env.button })
  assert.equal(env.click(env.button, { pointerType: 'touch', pointerId: 22 }).defaultPrevented, false)
  assert.equal(reached, 2)

  // 펜으로 누른 click: 손바닥(23)이 막힌 채 얹혀 있어도 펜의 click은 간다
  env.pen.hover(300, 300)
  env.touch.down(23, 0, 0, { target: env.button })
  env.pen.down(5, 5, { target: env.button, id: 8 })
  env.pen.up(5, 5, { target: env.button, id: 8 })
  assert.equal(env.click(env.button, { pointerType: 'pen', pointerId: 8 }).defaultPrevented, false)
  assert.equal(env.click(env.button, { pointerType: 'mouse', pointerId: 1 }).defaultPrevented, false)
  assert.equal(env.click(env.button, { pointerType: '', pointerId: -1, detail: 0 }).defaultPrevented, false, '키보드')
  assert.equal(reached, 5)
  assert.equal(env.input.stats().blockedClicks, 0)
  // 그 손바닥이 떨어지며 낸 click은 막는다
  env.touch.up(23, 0, 0, { target: env.button })
  assert.equal(env.click(env.button, { pointerType: 'touch', pointerId: 23 }).defaultPrevented, true)
  assert.equal(env.input.stats().blockedClicks, 1)
})

test('규칙 7: 뗀 지 1초가 지난 손가락의 표시는 잊는다', () => {
  const env = createEnv()
  env.pen.hover(300, 300)
  env.touch.down(21, 0, 0, { target: env.button })
  env.touch.up(21, 0, 0, { target: env.button })
  env.clock.t += 1001
  assert.equal(env.click(env.button, { pointerType: 'touch', pointerId: 21 }).defaultPrevented, false)
  assert.equal(env.input.stats().blockedClicks, 0)
})

test('규칙 7: 취소된 손가락, 캔버스에 닿은 손가락', () => {
  const env = createEnv()
  env.pen.hover(300, 300)
  env.touch.down(21, 0, 0, { target: env.button })
  env.touch.cancel(21, { target: env.button })
  env.clock.t += 10
  assert.equal(env.click(env.button, { pointerType: 'touch', pointerId: 21 }).defaultPrevented, true, '취소 직후의 click도 막는다')
  // 캔버스에 닿은 손가락은 규칙 7의 대상이 아니다 (규칙 1·2가 맡는다)
  env.touch.down(22, 300, 300)
  env.touch.up(22, 300, 300)
  assert.equal(env.click(env.el, { pointerType: 'touch', pointerId: 22 }).defaultPrevented, false)
  assert.equal(env.input.stats().blockedClicks, 1)
})

test('규칙 7: click에 포인터 정보가 없는 브라우저에서는 마지막으로 누른 것이 손가락이었는지로 판단한다', () => {
  const env = createEnv()
  let reached = 0
  env.button.addEventListener('click', () => reached++)
  env.pen.hover(300, 300)
  env.touch.down(21, 0, 0, { target: env.button })
  env.touch.up(21, 0, 0, { target: env.button })
  assert.equal(env.click(env.button, {}).defaultPrevented, true, '마지막으로 누른 것이 막힌 손가락')
  assert.equal(reached, 0)

  // 막힌 손바닥이 얹힌 채로 펜이 버튼을 누르면: 마지막으로 누른 것은 펜이므로 막지 않는다
  env.touch.down(22, 0, 0, { target: env.button })
  env.pen.down(5, 5, { target: env.button, id: 8 })
  env.pen.up(5, 5, { target: env.button, id: 8 })
  assert.equal(env.click(env.button, {}).defaultPrevented, false)
  assert.equal(reached, 1)

  // 키보드로 누른 click(detail 0)은 막지 않는다
  env.touch.up(22, 0, 0, { target: env.button })
  env.touch.down(23, 0, 0, { target: env.button })
  env.touch.up(23, 0, 0, { target: env.button })
  assert.equal(env.click(env.button, { detail: 0 }).defaultPrevented, false)
  assert.equal(reached, 2)
})

test('uiRoot가 없으면 click 듣개를 달지 않는다', () => {
  const env = createEnv({ options: { uiRoot: null } })
  assert.equal(env.root.listeners.length, 0)
  env.pen.hover(300, 300)
  env.touch.down(21, 0, 0, { target: env.button })
  env.touch.up(21, 0, 0, { target: env.button })
  assert.equal(env.click(env.button, { pointerType: 'touch', pointerId: 21 }).defaultPrevented, false)
})

// ── 9. 휠 ──────────────────────────────────────────────────────────────────

test('휠: 위아래 이동, Shift는 좌우, 줄 단위는 33을 곱한다', () => {
  const env = createEnv()
  env.view = { s: 2, tx: 10, ty: 20 }
  let e = env.wheel(500, 300, { deltaY: 100 })
  assert.equal(e.defaultPrevented, true)
  assert.deepEqual(env.view, { s: 2, tx: 10, ty: -80 })
  assert.deepEqual(env.calls[0], { name: 'setView', view: { s: 2, tx: 10, ty: -80 }, source: 'wheel' })

  env.wheel(500, 300, { deltaX: 30, deltaY: -40 }) // 터치패드: 두 방향
  assert.deepEqual(env.view, { s: 2, tx: -20, ty: -40 })

  env.wheel(500, 300, { deltaY: 100, shiftKey: true }) // 가로 값으로 바꿔 주지 않는 브라우저
  assert.deepEqual(env.view, { s: 2, tx: -120, ty: -40 })
  env.wheel(500, 300, { deltaX: 100, deltaY: 0, shiftKey: true }) // 크롬(윈도우): 이미 가로 값으로 온다
  assert.deepEqual(env.view, { s: 2, tx: -220, ty: -40 })

  env.wheel(500, 300, { deltaY: 3, deltaMode: 1 }) // 줄 단위 3줄 = 99px
  assert.deepEqual(env.view, { s: 2, tx: -220, ty: -139 })

  e = env.wheel(500, 300, { deltaY: 0 })
  assert.equal(env.only('setView').length, 5, '움직임이 없으면 setView를 부르지 않는다')
  assert.equal(e.defaultPrevented, true)
  assert.deepEqual(env.names().filter((n) => n !== 'setView'), [], '휠은 gestureStart·gestureEnd를 부르지 않는다')
})

test('Ctrl+휠: 포인터 아래의 판 위치를 그대로 두고 1.002^(-deltaY)배', () => {
  const env = createEnv()
  env.view = { s: 1.5, tx: 40, ty: -25 }
  const before = env.boardAt(620, 410)
  env.wheel(620, 410, { deltaY: -100, ctrlKey: true })
  near(env.view.s, 1.5 * ZOOM.wheelBase ** 100, 1e-12)
  near(env.boardAt(620, 410).x, before.x, 1e-9)
  near(env.boardAt(620, 410).y, before.y, 1e-9)
  assert.equal(env.calls[0].source, 'wheel')

  env.wheel(620, 410, { deltaY: 250, metaKey: true }) // 맥의 Cmd
  near(env.view.s, 1.5 * ZOOM.wheelBase ** -150, 1e-12)
  near(env.boardAt(620, 410).x, before.x, 1e-9)

  env.wheel(100, 100, { deltaY: 3, deltaMode: 1, ctrlKey: true }) // 줄 단위
  near(env.view.s, 1.5 * ZOOM.wheelBase ** -249, 1e-12)
})

test('Ctrl+휠: 배율은 getScaleLimits 안에서 멈춘다. 한계에서는 setView를 부르지 않는다', () => {
  const env = createEnv()
  env.limits = { min: 0.5, max: 2 }
  const before = env.boardAt(300, 200)
  env.wheel(300, 200, { deltaY: -100000, ctrlKey: true })
  assert.equal(env.view.s, 2)
  near(env.boardAt(300, 200).x, before.x, 1e-9)
  const count = env.views.length
  env.wheel(300, 200, { deltaY: -100, ctrlKey: true })
  assert.equal(env.views.length, count)
  env.wheel(300, 200, { deltaY: 100000, ctrlKey: true })
  assert.equal(env.view.s, 0.5)
  near(env.boardAt(300, 200).x, before.x, 1e-9)
  near(env.boardAt(300, 200).y, before.y, 1e-9)
})

test('휠: 펜·마우스가 닿아 있는 동안에는 보기를 바꾸지 않는다 (브라우저의 확대는 막는다)', () => {
  const env = createEnv()
  env.pen.down(100, 100)
  let e = env.wheel(500, 300, { deltaY: 100 })
  assert.equal(e.defaultPrevented, true)
  e = env.wheel(500, 300, { deltaY: -100, ctrlKey: true })
  assert.equal(e.defaultPrevented, true)
  assert.equal(env.views.length, 0)
  env.pen.up(100, 100)
  env.wheel(500, 300, { deltaY: 100 })
  assert.equal(env.views.length, 1)

  // 버린 접촉, 끌어서 이동 중에도 같다
  env.accept = false
  env.mouse.down(100, 100)
  env.wheel(500, 300, { deltaY: 100 })
  assert.equal(env.views.length, 1)
  env.mouse.up(100, 100)
})

test('휠: 스크롤되는 창 안에서 온 휠은 건드리지 않는다 (isScrollable)', () => {
  const env = createEnv({ options: { isScrollable: (target) => target === env.button } })
  const e = env.wheel(500, 300, { deltaY: 100, target: env.button })
  assert.equal(e.defaultPrevented, false)
  assert.equal(env.views.length, 0)
  env.wheel(500, 300, { deltaY: 100 })
  assert.equal(env.views.length, 1)
})

test('휠 듣개: 기본은 el에 passive: false로 달고, wheelTarget을 주면 그곳에 단다', () => {
  let env = createEnv()
  assert.deepEqual(env.el.listeners.filter((l) => l.type === 'wheel').map((l) => l.passive), [false])
  env = createEnv({ options: { wheelTarget: null } })
  assert.equal(env.el.count('wheel'), 0)
  const env2 = createEnv({ create: false })
  env2.input = createInputController(env2.el, env2.handlers, { ...env2.options, wheelTarget: env2.root })
  assert.equal(env2.el.count('wheel'), 0)
  assert.equal(env2.root.count('wheel'), 1)
  env2.view = { s: 1, tx: 0, ty: 0 }
  env2.wheel(250, 150, { deltaY: -100, ctrlKey: true, target: env2.button }) // 캔버스 밖(툴바) 위에서 굴려도
  near(env2.boardAt(250, 150).x, 250, 1e-9, '기준점은 캔버스 좌표로 잰다')
})

// ── 10. 호버, 정리 ─────────────────────────────────────────────────────────

test('hover: 펜이 캔버스 위에 떠서 움직이면 그 자리를, 펜 이벤트가 0.4초 없으면 null을 알린다 (타이머 하나)', () => {
  const env = createEnv()
  env.pen.hover(100, 120)
  assert.deepEqual(env.calls, [{ name: 'hover', point: { x: 100, y: 120, p: 0, t: 998 } }])
  assert.equal(env.timers.pending.size, 1)
  env.advance(300)
  env.pen.hover(110, 120)
  assert.equal(env.timers.pending.size, 1, '타이머는 하나만')
  env.advance(399)
  assert.equal(env.only('hover').length, 2, '마지막 펜 이벤트부터 0.4초가 안 됐다')
  env.advance(1)
  assert.deepEqual(env.names(), ['hover', 'hover', 'hover'])
  assert.equal(env.calls[2].point, null)
  assert.equal(env.timers.pending.size, 0)
  env.advance(5000)
  assert.equal(env.only('hover').length, 3, 'null은 한 번만')
  assert.ok(env.timers.created <= 3, `타이머를 ${env.timers.created}번 걸었다 (펜 이벤트마다 걸지 않는다)`)
})

test('hover: 다른 곳(버튼) 위의 펜 이벤트도 타이머를 늦춘다. 마우스의 움직임은 hover가 아니다', () => {
  const env = createEnv()
  env.pen.hover(100, 120)
  env.advance(300)
  env.pen.hover(5, 5, { target: env.button })
  env.advance(399)
  assert.equal(env.only('hover').length, 1)
  env.advance(1)
  assert.equal(env.only('hover').length, 2)
  env.mouse.move(100, 100, { buttons: 0 })
  assert.equal(env.only('hover').length, 2)
})

test('hover(null): 펜이 닿을 때, 캔버스를 벗어날 때(pointerleave)', () => {
  const env = createEnv()
  env.pen.hover(100, 120)
  env.pen.down(100, 120)
  assert.deepEqual(env.names(), ['hover', 'hover', 'getDragMode', 'strokeStart'])
  assert.equal(env.calls[1].point, null)
  assert.equal(env.timers.pending.size, 0, '닿아 있는 동안에는 타이머가 없다')
  env.pen.move(110, 120)
  env.pen.up(110, 120)
  env.advance(1000)
  assert.equal(env.only('hover').length, 2, '호버가 없었으면 null을 또 보내지 않는다')

  env.pen.hover(120, 120)
  env.leave('touch')
  assert.equal(env.only('hover').length, 3, '손가락이 벗어난 것은 상관없다')
  env.leave('pen')
  assert.equal(env.only('hover').length, 4)
  assert.equal(env.calls.at(-1).point, null)
  env.leave('pen')
  assert.equal(env.only('hover').length, 4)
  assert.equal(env.timers.pending.size, 0)
})

test('버튼을 누른 채 떠 있는 펜(buttons ≠ 0)은 hover로 알리지 않는다', () => {
  const env = createEnv()
  env.pen.hover(100, 100, { buttons: 2 })
  assert.deepEqual(env.calls, [])
  assert.equal(env.input.isPenNear(), true, '그래도 펜이 가까이 있는 것으로는 센다')
})

test('캔버스에서: contextmenu·dragstart·selectstart·touchstart를 막는다', () => {
  const env = createEnv()
  for (const type of ['contextmenu', 'dragstart', 'selectstart', 'touchstart']) {
    const e = { type, cancelable: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    dispatch(env.el, e)
    assert.equal(e.defaultPrevented, true, type)
  }
  assert.deepEqual(env.el.listeners.filter((l) => l.type === 'touchstart').map((l) => l.passive), [false])
  // 취소할 수 없는 이벤트에는 preventDefault를 부르지 않는다 (콘솔 경고가 난다)
  const e = { type: 'touchstart', cancelable: false, preventDefault() { throw new Error('부르면 안 된다') } }
  dispatch(env.el, e)
})

test('펜 추적 듣개는 proximityTarget에 capture·passive로 단다', () => {
  const env = createEnv()
  assert.deepEqual(
    env.win.listeners.map((l) => [l.type, l.capture, l.passive]),
    [['pointerdown', true, true], ['pointermove', true, true], ['pointerup', true, true], ['pointercancel', true, true]],
  )
  assert.deepEqual(
    env.root.listeners.map((l) => [l.type, l.capture]),
    [['pointerdown', true], ['pointerup', true], ['pointercancel', true], ['click', true]],
  )
})

test('destroy: 모든 듣개와 타이머를 없애고, 쓰던 선은 lost로, 하던 이동은 gestureEnd로 끝낸다', () => {
  // 쓰던 중
  let env = createEnv()
  const added = env.win.added + env.root.added + env.el.added
  assert.equal(added, 4 + 4 + 11, '듣개 수: window 4, uiRoot 4, 캔버스 11')
  env.pen.hover(90, 100)
  env.pen.down(100, 100)
  env.clock.t += 30
  env.pen.move(100, 107)
  env.clock.t += 30
  env.input.destroy()
  assert.equal(env.win.listeners.length + env.root.listeners.length + env.el.listeners.length, 0, '남은 듣개 없음')
  assert.deepEqual(env.names().slice(-1), ['strokeCancel'])
  assert.equal(env.calls.at(-1).reason, 'lost')
  assert.deepEqual(env.calls.at(-1).info, { ms: 60, px: 7 })
  assert.equal(env.input.isBusy(), false)
  assert.equal(env.input.isPenDown(), false)
  assert.equal(env.input.isPenNear(), false)
  env.input.destroy() // 두 번 불러도 된다
  env.input.setOptions({ fingerDraws: 'always' })
  assert.equal(typeof env.input.stats().penSamples, 'number')

  // 손가락으로 이동하던 중 + 호버 표시가 떠 있던 중
  env = createEnv()
  env.pen.hover(100, 100)
  env.advance(INPUT.penCooldownMs - 1)
  env.touch.down(11, 500, 300) // 쿨다운 안이라 무시된다
  env.advance(1)
  env.pen.hover(100, 100)
  env.advance(INPUT.penCooldownMs)
  env.touch.down(12, 500, 300)
  for (let i = 1; i <= 5; i++) env.touch.move(12, 500 + i * 5, 300)
  env.pen.hover(100, 100, { target: env.button }) // 캔버스 밖 호버: 손가락 이동은 그대로
  const from = env.calls.length
  env.pen.hover(100, 100)
  assert.equal(env.timers.pending.size, 1)
  env.input.destroy()
  assert.deepEqual(env.names(from), ['hover', 'gestureEnd', 'hover'])
  assert.equal(env.calls.at(-1).point, null)
  assert.equal(env.timers.pending.size, 0, '타이머도 없앤다')
  assert.equal(env.win.listeners.length + env.root.listeners.length + env.el.listeners.length, 0)

  // 끌어서 이동하던 중
  env = createEnv()
  env.dragMode = 'pan'
  env.mouse.down(100, 100)
  env.mouse.move(120, 100)
  env.mouse.move(140, 100)
  env.input.destroy()
  assert.deepEqual(env.names(), ['getDragMode', 'gestureStart', 'setView', 'gestureEnd'])
})

// ── setOptions ─────────────────────────────────────────────────────────────

test('setOptions: 숫자와 fingerDraws를 바꾼다. 잘못된 값(undefined, NaN, 음수)은 무시한다', () => {
  const env = createEnv({ options: { penCooldownMs: undefined, panSlopPx: Number.NaN } })
  env.pen.hover(300, 300)
  env.clock.t += 399
  assert.equal(env.input.isPenNear(), true, 'undefined가 기본값 400을 덮어쓰지 않았다')
  env.input.setOptions({ penCooldownMs: 100, revertYoungGestureMs: -5, zoomSlopPx: 'big' })
  assert.equal(env.input.isPenNear(), false)
  env.input.setOptions({ panSlopPx: 20 })
  env.touch.down(11, 500, 300)
  env.touch.move(11, 515, 300)
  env.touch.move(11, 519, 300)
  assert.equal(env.views.length, 0, '슬롭이 20으로 바뀌었다')
  env.touch.move(11, 520, 300)
  env.touch.move(11, 530, 300)
  assert.equal(env.view.tx, 10)
  env.touch.up(11, 530, 300)

  env.input.setOptions({ fingerDraws: 'always' })
  env.touch.down(12, 300, 300)
  assert.equal(env.only('strokeStart').length, 1)
  env.touch.up(12, 300, 300)
  env.input.setOptions()
  env.input.setOptions(null)
})

test('setOptions: 듣개를 다는 곳(uiRoot, wheelTarget, proximityTarget)을 바꾸면 옮겨 단다', () => {
  const env = createEnv({ options: { uiRoot: null } })
  assert.equal(env.root.listeners.length, 0)
  env.input.setOptions({ uiRoot: env.root })
  assert.equal(env.root.listeners.length, 4)
  env.pen.hover(300, 300)
  env.touch.down(21, 0, 0, { target: env.button })
  env.touch.up(21, 0, 0, { target: env.button })
  assert.equal(env.click(env.button, { pointerType: 'touch', pointerId: 21 }).defaultPrevented, true)

  env.input.setOptions({ wheelTarget: env.root })
  assert.equal(env.el.count('wheel'), 0)
  assert.equal(env.root.count('wheel'), 1)
  env.input.setOptions({ proximityTarget: env.root })
  assert.equal(env.win.listeners.length, 0)
  assert.equal(env.root.count('pointermove'), 1)
  env.input.setOptions({ uiRoot: null, wheelTarget: null, proximityTarget: null })
  assert.equal(env.root.listeners.length, 0)
  env.input.destroy()
  assert.equal(env.el.listeners.length, 0)
})

test('setOptions: 호버 타이머가 걸려 있을 때 쿨다운을 바꿔도 타이머는 하나이고 새 값으로 울린다', () => {
  const env = createEnv()
  env.pen.hover(100, 100)
  env.advance(100)
  env.input.setOptions({ penCooldownMs: 1000 })
  assert.equal(env.timers.pending.size, 1)
  env.advance(899)
  assert.equal(env.only('hover').length, 1)
  env.advance(1)
  assert.equal(env.calls.at(-1).point, null)
})

// ── 튼튼함 ─────────────────────────────────────────────────────────────────

test('handlers가 비어 있어도, proximityTarget·uiRoot가 없어도 오류 없이 돈다 (펜 추적은 캔버스 이벤트로 한다)', () => {
  const env = createEnv({ create: false })
  // Node의 globalThis에는 addEventListener가 없다: 기본 proximityTarget에 듣개를 달지 못해도 된다
  const input = createInputController(env.el, {}, { now: () => env.clock.t, setTimeout: env.timers.set.bind(env.timers), clearTimeout: env.timers.clear })
  env.pen.hover(10, 10)
  assert.equal(input.isPenNear(), true)
  env.pen.down(10, 10)
  assert.equal(input.isPenDown(), true)
  assert.equal(input.isBusy(), true)
  env.touch.down(11, 300, 300)
  env.touch.move(11, 400, 300)
  env.pen.move(20, 20)
  env.pen.up(20, 20)
  assert.equal(input.isPenDown(), false)
  env.touch.up(11, 400, 300)
  env.advance(1000)
  env.touch.down(12, 300, 300)
  env.touch.down(13, 400, 300)
  touchMoveAll(env, [[12, 250, 300], [13, 450, 300], [12, 200, 300], [13, 500, 300]])
  env.touch.cancel(12)
  env.touch.up(13, 500, 300)
  env.mouse.down(10, 10, { button: 1 })
  env.mouse.move(40, 40, { buttons: 4 })
  env.mouse.move(80, 80, { buttons: 4 })
  env.mouse.up(80, 80, { button: 1 })
  env.wheel(10, 10, { deltaY: 100 })
  env.wheel(10, 10, { deltaY: 100, ctrlKey: true })
  assert.equal(input.stats().ignoredTouches.penDown, 1)
  input.destroy()
  assert.equal(env.el.listeners.length, 0)

  assert.doesNotThrow(() => createInputController(env.el, null).destroy())
})

test('캔버스에 setPointerCapture가 실패해도(이미 떨어진 포인터) 계속 진행한다', () => {
  const env = createEnv()
  env.el.setPointerCapture = () => {
    throw new Error('InvalidStateError')
  }
  env.pen.down(10, 10)
  env.pen.move(20, 20)
  env.pen.up(20, 20)
  assert.deepEqual(env.names(), ['getDragMode', 'strokeStart', 'strokePoints', 'strokeEnd'])
})

test('모르는 pointerType은 아무것도 시작하지 않는다', () => {
  const env = createEnv()
  dispatch(env.el, { type: 'pointerdown', pointerType: '', pointerId: 9, button: 0, buttons: 1, clientX: 200, clientY: 200, pressure: 0.5 })
  dispatch(env.el, { type: 'pointermove', pointerType: '', pointerId: 9, button: -1, buttons: 1, clientX: 250, clientY: 200, pressure: 0.5 })
  dispatch(env.el, { type: 'pointerup', pointerType: '', pointerId: 9, button: 0, buttons: 0, clientX: 250, clientY: 200 })
  assert.deepEqual(env.calls, [])
  assert.equal(env.input.isBusy(), false)
  assert.equal(env.input.stats().pointerTypes.other.down, 1)
})

// ── stats ──────────────────────────────────────────────────────────────────

test('stats: 포인터 종류별 횟수, 펜 번호 목록, 손가락 크기, 최근 이벤트 줄', () => {
  const env = createEnv()
  env.pen.hover(100, 100, { id: 1 })
  env.pen.hover(101, 100, { id: 1 })
  env.pen.hover(102, 100, { id: 1 })
  env.clock.t += 12.34
  env.pen.down(102, 100, { id: 5 })
  env.clock.t += 8
  for (let i = 1; i <= 4; i++) env.pen.move(102 + i, 100, { id: 5 })
  env.pen.up(106, 100, { id: 5 })
  env.advance(1000)
  env.touch.down(11, 500, 300, { size: 30 })
  env.touch.move(11, 520, 300)
  env.touch.cancel(11)
  env.touch.down(12, 500, 300, { size: 10 })
  env.touch.up(12, 500, 300)
  env.touch.down(13, 500, 300, { size: 50 })
  env.touch.up(13, 500, 300)
  env.mouse.move(5, 5, { buttons: 0 })

  const s = env.input.stats()
  assert.deepEqual(s.pointerTypes, {
    pen: { down: 1, up: 1, cancel: 0, move: 7 },
    touch: { down: 3, up: 2, cancel: 1, move: 1 },
    mouse: { down: 0, up: 0, cancel: 0, move: 1 },
    other: { down: 0, up: 0, cancel: 0, move: 0 },
  })
  assert.deepEqual(s.penPointerIds, [1, 5])
  assert.equal(s.penPointerIdsMore, false)
  assert.deepEqual(s.touchSize, { median: 30, max: 50, count: 3 })
  assert.deepEqual(s.timeline, [
    '1000.0 hover pen#1 ×3',
    '1012.3 down pen#5',
    '1020.3 move pen#5 ×4',
    '1020.3 up pen#5',
    '2020.3 down touch#11 30px',
    '2020.3 move touch#11',
    '2020.3 cancel touch#11',
    '2020.3 down touch#12 10px',
    '2020.3 up touch#12',
    '2020.3 down touch#13 50px',
    '2020.3 up touch#13',
    '2020.3 move mouse#1',
  ])
  assert.deepEqual(
    { penSeen: s.penSeen, penNear: s.penNear, penDown: s.penDown, busy: s.busy, gesture: s.gesture },
    { penSeen: true, penNear: false, penDown: false, busy: false, gesture: false },
  )
  // 돌려준 값은 복사본이다 (고쳐도 안쪽 숫자가 바뀌지 않는다)
  s.ignoredTouches.penDown = 99
  s.timeline.push('x')
  assert.equal(env.input.stats().ignoredTouches.penDown, 0)
  assert.equal(env.input.stats().timeline.length, 12)
  assert.doesNotThrow(() => JSON.stringify(s))
})

test('stats: 최근 이벤트는 40줄까지만, 규칙이 한 일(무시·되돌림·막음)도 줄로 남는다', () => {
  const env = createEnv()
  for (let i = 0; i < 30; i++) {
    env.clock.t += 500
    env.touch.down(100 + i, 500, 300)
    env.touch.up(100 + i, 500, 300)
  }
  let s = env.input.stats()
  assert.equal(s.timeline.length, 40)
  assert.match(s.timeline[39], /^16000\.0 up touch#129$/)
  assert.match(s.timeline[0], /^6500\.0 down touch#110 20px$/)

  env.clock.t += 1000
  env.touch.down(11, 500, 300)
  for (let i = 1; i <= 5; i++) env.touch.move(11, 500 + i * 5, 300)
  env.pen.down(100, 100) // 되돌림
  env.touch.down(12, 600, 300) // 무시
  env.touch.down(21, 0, 0, { target: env.button })
  env.touch.up(21, 0, 0, { target: env.button })
  env.click(env.button, { pointerType: 'touch', pointerId: 21 }) // 막음
  s = env.input.stats()
  assert.equal(s.timeline.length, 40)
  assert.deepEqual(s.timeline.slice(-9), [
    '17000.0 down touch#11 20px',
    '17000.0 move touch#11 ×5',
    '17000.0 down pen#5',
    '17000.0 revert penLanded',
    '17000.0 down touch#12 20px',
    '17000.0 ignore touch#12 penDown',
    '17000.0 down touch#21 20px',
    '17000.0 up touch#21',
    '17000.0 block click touch#21',
  ])
})

test('stats: 펜 번호가 접촉마다 바뀌는 기기에서도 목록이 끝없이 늘지 않는다', () => {
  const env = createEnv()
  for (let id = 100; id < 140; id++) {
    env.pen.down(10, 10, { id })
    env.pen.up(10, 10, { id })
  }
  const s = env.input.stats()
  assert.equal(s.penPointerIds.length, 16)
  assert.deepEqual(s.penPointerIds.slice(0, 3), [100, 101, 102])
  assert.equal(s.penPointerIdsMore, true)
})

test('stats: "손가락 취소 → 펜" 기록은 최근 20개만 남긴다', () => {
  const env = createEnv()
  for (let i = 0; i < 25; i++) {
    env.advance(1000)
    env.touch.down(100 + i, 500, 300)
    env.clock.t += 10 + i
    env.touch.cancel(100 + i)
    env.clock.t += 5
    env.pen.hover(100, 100)
  }
  const pairs = env.input.stats().cancelToPen
  assert.equal(pairs.length, 20)
  assert.deepEqual(pairs[0], { cancelToPenMs: 5, gestureAgeMs: 15, moved: false, reverted: false })
  assert.deepEqual(pairs[19], { cancelToPenMs: 5, gestureAgeMs: 34, moved: false, reverted: false })

  // 취소 뒤 한참(3초 넘게) 지나서 온 펜은 그 취소와 상관없다: 적지 않는다
  env.advance(1000)
  env.touch.down(200, 500, 300)
  env.touch.cancel(200)
  env.clock.t += 3001
  env.pen.hover(100, 100)
  assert.equal(env.input.stats().cancelToPen.length, 20)
  assert.equal(env.input.stats().cancelToPen[19].gestureAgeMs, 34)
})

test('stats: getCoalescedEvents가 있는지는 처음 본 포인터 이벤트로 안다 (그 전에는 null)', () => {
  // https(또는 localhost): 모든 포인터 이벤트에 메서드가 있다. 손가락이 닿기만 해도 안다
  let env = createEnv()
  assert.equal(env.input.stats().coalescedSupported, null, '아직 이벤트를 못 봤다')
  env.touch.move(11, 5, 5, { target: env.button }) // 캔버스 밖의 이벤트여도 된다
  assert.equal(env.input.stats().coalescedSupported, true)

  // http 주소: 메서드가 없다
  env = createEnv()
  env.pen.down(10, 10)
  assert.equal(env.input.stats().coalescedSupported, false)
  env.pen.move(20, 20, { list: 'none' })
  assert.equal(env.input.stats().coalescedSupported, false)
  env.pen.up(20, 20)
})

test('전역 객체(window·document·performance·PointerEvent)를 건드리지 않고 만든다', () => {
  // 읽으면 오류가 나는 가짜 전역을 잠깐 끼워 둔다. 시계·타이머·듣개를 달 곳을 모두 인자로 줬으니 읽을 일이 없어야 한다
  const names = ['window', 'document', 'performance', 'PointerEvent', 'navigator']
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)])
  try {
    forbid(globalThis, names, '전역')
    const env = createEnv()
    env.pen.hover(10, 10)
    env.pen.down(10, 10)
    env.pen.move(20, 20)
    env.pen.up(20, 20)
    env.touch.down(11, 300, 300)
    env.touch.move(11, 340, 300)
    env.touch.up(11, 340, 300)
    env.wheel(10, 10, { deltaY: 10 })
    env.advance(1000)
    env.input.stats()
    env.input.destroy()
    assert.equal(env.only('strokeEnd').length, 1)
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  }
})

test('stats: 쓰는 도중에도 초당 점 수를 낸다', () => {
  const env = createEnv()
  env.pen.down(10, 10)
  for (let i = 1; i <= 10; i++) {
    env.clock.t += 10
    env.pen.move(10 + i, 10, { samples: [[10 + i - 0.5, 10, 0.5], [10 + i, 10, 0.5]] })
  }
  const s = env.input.stats()
  assert.equal(s.busy, true)
  assert.equal(s.penDown, true)
  assert.equal(s.penDownMs, 100)
  assert.equal(s.samplesPerSecond, 200, '20점 ÷ 0.1초')
  env.pen.up(20, 10)
})

// ── 마구잡이 순서 시험 ─────────────────────────────────────────────────────

// 씨앗이 같으면 늘 같은 수열을 내는 난수
function createRandom(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('마구잡이 순서로 이벤트를 넣어도 약속이 깨지지 않는다 (씨앗 40개 × 600걸음)', () => {
  let totalCalls = 0
  for (let seed = 1; seed <= 40; seed++) {
    const random = createRandom(seed)
    const pick = (list) => list[Math.floor(random() * list.length)]
    const fingerMode = pick(['off', 'off', 'always', 'untilPen'])
    const state = { stroke: false, gesture: false, hoverShown: false, destroyed: false, penDown: false }
    const where = `씨앗 ${seed} (${fingerMode})`
    const env = createEnv({
      options: { fingerDraws: fingerMode, palmSizePx: seed % 5 === 0 ? 40 : 0 },
      handlers: {
        setView: (view, info) => {
          assert.ok(Number.isFinite(view.s) && view.s > 0 && Number.isFinite(view.tx) && Number.isFinite(view.ty), `${where}: 보기가 숫자가 아니다`)
          assert.ok(['gesture', 'wheel', 'revert'].includes(info.source), where)
          assert.equal(state.stroke, false, `${where}: 쓰는 중에 보기가 바뀌었다 (${info.source})`)
          if (info.source === 'gesture') assert.equal(state.gesture, true, `${where}: gestureStart 없이 setView`)
          if (info.source === 'wheel') assert.equal(env.input.isBusy(), false, `${where}: 바쁜데 휠이 들었다`)
          // 받은 쪽이 한계를 적용한다
          env.view = { s: view.s, tx: Math.max(-3000, Math.min(3000, view.tx)), ty: Math.max(-3000, Math.min(3000, view.ty)) }
          totalCalls++
        },
        getDragMode: () => pick(['draw', 'draw', 'pan']),
        strokeStart: (info, point) => {
          assert.equal(state.stroke, false, `${where}: 선이 열려 있는데 또 시작`)
          assert.equal(state.gesture, false, `${where}: 이동 중에 선을 시작`)
          assert.equal(env.input.isBusy(), true, where)
          assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), where)
          const accepted = random() < 0.85
          state.stroke = accepted
          totalCalls++
          return accepted
        },
        strokePoints: (points) => {
          assert.equal(state.stroke, true, `${where}: 열린 선이 없는데 점이 왔다`)
          assert.ok(points.length >= 1 && points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), where)
          totalCalls++
        },
        strokeEnd: (point) => {
          assert.equal(state.stroke, true, `${where}: 열린 선이 없는데 끝났다`)
          assert.ok(point === null || (Number.isFinite(point.x) && Number.isFinite(point.p)), where)
          state.stroke = false
          totalCalls++
        },
        strokeCancel: (reason, info) => {
          assert.equal(state.stroke, true, `${where}: 열린 선이 없는데 취소됐다`)
          assert.ok(['pointercancel', 'lost', 'second-finger'].includes(reason), where)
          assert.ok(info.ms >= 0 && info.px >= 0 && Number.isFinite(info.ms + info.px), where)
          state.stroke = false
          totalCalls++
        },
        gestureStart: () => {
          assert.equal(state.gesture, false, `${where}: gestureStart가 겹쳤다`)
          assert.equal(state.stroke, false, `${where}: 쓰는 중에 이동 시작`)
          state.gesture = true
          totalCalls++
        },
        gestureEnd: () => {
          assert.equal(state.gesture, true, `${where}: gestureStart 없이 gestureEnd`)
          state.gesture = false
          totalCalls++
        },
        hover: (point) => {
          if (point === null) assert.equal(state.hoverShown, true, `${where}: hover(null)을 두 번 보냈다`)
          state.hoverShown = point !== null
          totalCalls++
        },
      },
    })
    const { input } = env
    const down = new Set() // 실제로 닿아 있는 포인터: 'pen' | 'mouse' | 손가락 번호
    const targetOf = new Map()
    const xy = () => [Math.round(random() * 900) + 20, Math.round(random() * 500) + 20]
    const lastXY = new Map()
    let penId = 5

    for (let step = 0; step < 600; step++) {
      const [x, y] = xy()
      const touchIds = [...down].filter((k) => typeof k === 'number')
      // 지금 할 수 있는 일들 가운데서 고른다: [무게, 할 일]
      const actions = [
        [1, () => (env.clock.t += pick([1, 5, 20, 120, 350, 450, 700]))],
        [1, () => env.advance(pick([10, 200, 500]))],
        [1, () => env.wheel(x, y, { deltaY: pick([-120, 40, 100]), ctrlKey: random() < 0.4, shiftKey: random() < 0.2 })],
      ]
      if (!down.has('pen')) {
        actions.push([2, () => env.pen.hover(x, y, { target: random() < 0.8 ? env.el : env.button })])
        actions.push([2, () => {
          const target = random() < 0.85 ? env.el : env.button
          if (random() < 0.3) penId++
          env.pen.down(x, y, { target, id: penId, button: random() < 0.9 ? 0 : 2 })
          down.add('pen')
          targetOf.set('pen', target)
          state.penDown = true
        }])
      } else {
        actions.push([8, () => env.pen.move(x, y, { target: targetOf.get('pen'), id: penId, samples: [[x - 2, y - 1, 0.4], [x, y, 0.5]] })])
        actions.push([2, () => {
          const kind = random()
          if (kind >= 0.9) env.lost(penId) // 붙잡기만 풀렸다. 펜은 아직 닿아 있고, 이어서 진짜 뗌이 온다
          if (kind >= 0.75 && kind < 0.9) env.pen.cancel({ target: targetOf.get('pen'), id: penId })
          else env.pen.up(x, y, { target: targetOf.get('pen'), id: penId })
          down.delete('pen')
          state.penDown = false
        }])
      }
      if (touchIds.length < 3) {
        actions.push([3, () => {
          let id = 10
          while (down.has(id)) id++
          const target = random() < 0.85 ? env.el : env.button
          env.touch.down(id, x, y, { target, size: random() < 0.1 ? 60 : 20 })
          down.add(id)
          targetOf.set(id, target)
        }])
      }
      if (touchIds.length) {
        actions.push([8, () => {
          const id = pick(touchIds)
          // 조금씩 움직이기도 하고(슬롭 안팎), 크게 움직이기도 한다
          const last = lastXY.get(id) || [x, y]
          const next = random() < 0.7 ? [last[0] + Math.round(random() * 16 - 8), last[1] + Math.round(random() * 16 - 8)] : [x, y]
          lastXY.set(id, next)
          env.touch.move(id, next[0], next[1], { target: targetOf.get(id), size: random() < 0.05 ? 60 : 20 })
        }])
        actions.push([2, () => {
          const id = pick(touchIds)
          if (random() < 0.7) env.touch.up(id, x, y, { target: targetOf.get(id) })
          else env.touch.cancel(id, { target: targetOf.get(id) })
          down.delete(id)
          lastXY.delete(id)
          if (targetOf.get(id) === env.button && random() < 0.7) env.click(env.button, { pointerType: 'touch', pointerId: id })
        }])
      }
      if (!down.has('mouse')) {
        actions.push([1, () => {
          const button = pick([0, 0, 1, 2])
          env.mouse.down(x, y, { button })
          down.add('mouse')
          targetOf.set('mouse', button)
        }])
      } else {
        actions.push([4, () => env.mouse.move(x, y, { buttons: [1, 4, 2][targetOf.get('mouse')] })])
        actions.push([1, () => {
          env.mouse.up(x, y, { button: targetOf.get('mouse') })
          down.delete('mouse')
        }])
      }
      let roll = random() * actions.reduce((sum, [weight]) => sum + weight, 0)
      for (const [weight, run] of actions) {
        roll -= weight
        if (roll < 0) {
          run()
          break
        }
      }
      // 걸음마다 지켜야 하는 것
      if (state.stroke) assert.equal(input.isBusy(), true, `${where}: 선이 열려 있는데 바쁘지 않다`)
      assert.equal(input.isPenDown(), state.penDown, `${where} 걸음 ${step}: isPenDown`)
      if (state.penDown) assert.equal(input.isPenNear(), true, where)
      assert.ok(env.timers.pending.size <= 1, `${where}: 타이머가 둘 이상`)
    }

    // 모두 뗀다
    if (down.has('pen')) env.pen.up(1, 1, { target: targetOf.get('pen'), id: penId })
    if (down.has('mouse')) env.mouse.up(1, 1, { button: targetOf.get('mouse') })
    for (const id of down) if (typeof id === 'number') env.touch.up(id, 1, 1, { target: targetOf.get(id) })
    assert.equal(state.stroke, false, `${where}: 모두 뗐는데 선이 열려 있다`)
    assert.equal(state.gesture, false, `${where}: 모두 뗐는데 이동이 끝나지 않았다`)
    assert.equal(input.isBusy(), false, where)
    assert.equal(input.isPenDown(), false, where)
    assert.deepEqual(input.stats().fingers, { down: 0, ignored: 0 }, `${where}: 손가락 기록이 남았다`)
    env.advance(5000)
    assert.equal(state.hoverShown, false, `${where}: 호버 표시가 남았다`)
    assert.equal(env.timers.pending.size, 0, where)
    assert.doesNotThrow(() => JSON.stringify(input.stats()))
    input.destroy()
    assert.equal(env.win.listeners.length + env.root.listeners.length + env.el.listeners.length, 0, where)
    const after = totalCalls
    env.pen.down(5, 5)
    env.touch.down(11, 5, 5)
    env.wheel(5, 5, { deltaY: 100 })
    assert.equal(totalCalls, after, `${where}: destroy 뒤에 콜백이 왔다`)
  }
  assert.ok(totalCalls > 5000, `콜백이 충분히 불렸다 (${totalCalls})`)
})

test('마구잡이: 쓰다가 destroy해도 선과 이동이 닫힌다', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const random = createRandom(seed * 7919)
    const state = { stroke: false, gesture: false }
    const env = createEnv({
      options: { fingerDraws: seed % 2 ? 'always' : 'off' },
      handlers: {
        strokeStart: () => {
          state.stroke = true
          return true
        },
        strokeEnd: () => {
          state.stroke = false
        },
        strokeCancel: () => {
          state.stroke = false
        },
        gestureStart: () => {
          state.gesture = true
        },
        gestureEnd: () => {
          state.gesture = false
        },
      },
    })
    env.dragMode = random() < 0.5 ? 'draw' : 'pan'
    const steps = 3 + Math.floor(random() * 12)
    if (random() < 0.5) env.pen.down(100, 100)
    else env.touch.down(11, 100, 100)
    for (let i = 1; i <= steps; i++) {
      if (env.input.isPenDown()) env.pen.move(100 + i * 9, 100)
      else env.touch.move(11, 100 + i * 9, 100)
    }
    env.input.destroy()
    assert.deepEqual(state, { stroke: false, gesture: false }, `씨앗 ${seed}`)
  }
})

test('fingerGrab: true면 첫 손가락을 쓰기 접촉(touch)으로 보낸다. 두 번째 손가락이 닿으면 취소하고 두 손가락 확대로 바꾼다', () => {
  const asked = []
  const env = createEnv({
    handlers: {
      fingerGrab: (point) => {
        asked.push(point)
        return point.x < 300 // 왼쪽(물건이 있는 곳)만 잡는다
      },
    },
  })
  // 빈 곳: 잡지 않으니 지금처럼 화면 이동
  env.touch.down(11, 500, 300)
  env.touch.move(11, 510, 300) // 슬롭을 넘는 자리
  env.touch.move(11, 520, 300)
  env.touch.up(11, 520, 300)
  assert.deepEqual(env.names(), ['gestureStart', 'setView', 'gestureEnd'])
  assert.equal(env.only('strokeStart').length, 0)
  // 물건 위: 쓰기 접촉. 점은 캔버스 기준
  env.calls.length = 0
  env.touch.down(12, 200, 300)
  assert.deepEqual([asked.at(-1).x, asked.at(-1).y], [200, 300])
  assert.equal(env.only('strokeStart')[0].info.pointerType, 'touch')
  env.touch.move(12, 230, 320)
  assert.equal(env.only('strokePoints').length, 1)
  assert.equal(env.input.isBusy(), true, '물건을 끄는 동안은 닿아 있음 (명령을 받지 않는다)')
  // 두 번째 손가락: 끌던 것을 취소하고 두 손가락으로 확대·이동
  env.touch.down(13, 600, 400)
  assert.equal(env.only('strokeCancel')[0].reason, 'second-finger')
  env.touch.move(13, 640, 440)
  env.touch.move(12, 210, 300)
  assert.ok(env.only('setView').length > 0, '두 손가락은 화면을 움직인다')
  env.touch.up(12, 210, 300)
  env.touch.up(13, 640, 440)
  assert.equal(env.input.isBusy(), false)
})

test('fingerGrab: 펜이 닿아 있거나 막 뗀 뒤(손바닥 규칙)에는 묻지도 않는다', () => {
  let asked = 0
  const env = createEnv({ handlers: { fingerGrab: () => (asked++, true) } })
  env.pen.down(500, 300)
  env.touch.down(11, 200, 300)
  env.touch.up(11, 200, 300)
  env.pen.up(500, 300)
  env.touch.down(12, 200, 300) // 펜을 뗀 직후 (cooldown 안)
  env.touch.up(12, 200, 300)
  assert.equal(asked, 0)
})

test('fingerTap: 한 손가락으로 움직이지 않고 짧게 톡 → 뗀 자리를 넘긴다. 끌기·두 손가락·길게 누르기·손바닥은 톡이 아니다', () => {
  const taps = []
  const env = createEnv({ handlers: { fingerTap: (point) => taps.push(point) } })
  env.touch.down(11, 400, 300)
  env.touch.up(11, 400, 300)
  assert.deepEqual(taps.map((p) => [p.x, p.y]), [[400, 300]])
  // 끌었다
  env.touch.down(12, 400, 300)
  env.touch.move(12, 420, 300)
  env.touch.move(12, 440, 300)
  env.touch.up(12, 440, 300)
  // 두 손가락
  env.touch.down(13, 400, 300)
  env.touch.down(14, 500, 300)
  env.touch.up(14, 500, 300)
  env.touch.up(13, 400, 300)
  // 길게 누름
  env.touch.down(15, 400, 300)
  env.clock.t += 800
  env.touch.up(15, 400, 300)
  // 펜이 막 닿았다 뗀 직후의 손가락 (손바닥 규칙)
  env.pen.down(600, 300)
  env.pen.up(600, 300)
  env.touch.down(16, 400, 300)
  env.touch.up(16, 400, 300)
  assert.equal(taps.length, 1)
})
