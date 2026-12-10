// 포인터 입력을 "선 긋기"와 "이동·확대"로 나눠 주는 곳 (docs/board-design.md 6장, 8.2).
//
//   펜, 마우스 왼쪽 → 지금 도구로 쓴다. "화면 이동" 도구이면 끌어서 이동한다(닿는 순간 한 번 정한다)
//   손가락          → 이동·확대만 한다. 펜이 닿아 있거나 방금까지 가까이 있었으면 손바닥으로 보고 무시한다
//   마우스 가운데   → 이동
//   휠              → 이동, Ctrl+휠은 포인터 위치 기준 확대
//
// 듣개를 다는 곳은 넷이다.
//   el               live 캔버스. 선과 손가락 제스처는 여기서만 받는다
//   proximityTarget  펜 추적용(기본 window, capture). 펜이 툴바 위에 있어도 "펜이 가까이 있다"를 알아야 한다
//   uiRoot           버튼에 얹힌 손바닥의 click을 막는 곳 (6장 손바닥 규칙 7)
//   wheelTarget      휠 (기본 el)
//
// window·document·performance를 직접 쓰지 않고, 듣개를 달 곳과 시계·타이머를 모두 인자로 받는다.
// 안드로이드는 펜이 오기 전에 손가락을 먼저 취소하는데 이 순서는 PC 크롬으로 만들 수 없다.
// 그래서 가짜 요소와 가짜 시계로 Node에서 이벤트를 순서대로 재생해 시험한다(tests/unit/input-controller.test.js).
import { INPUT, ZOOM } from '../config.js'
import { applyPanZoom, centroidAndSpread } from '../view/viewport.js'

const WHEEL_LINE_PX = 33 // 휠이 "줄 단위"(deltaMode 1)로 올 때 한 줄을 몇 px로 볼지
const UI_TOUCH_FORGET_MS = 1000 // 버튼 위 손가락의 "막힘" 표시를, 뗀 뒤 이만큼만 기억한다 (click은 뗀 직후에 온다)
const UI_TOUCH_MAX = 16 // 뗌을 놓친 손가락 기록이 쌓이지 않게 하는 상한
const CANCEL_STAT_MAX_MS = 3000 // "손가락 취소 → 첫 펜 이벤트" 간격이 이보다 길면 펜과 상관없는 취소로 보고 적지 않는다
const CANCEL_LOG_SIZE = 20
const TIMELINE_SIZE = 40
const TOUCH_SIZE_SAMPLES = 200 // 손가락 접촉 크기의 중앙값을 낼 때 보는 최근 개수
const PEN_ID_MAX = 16 // 펜 pointerId 목록의 상한 (접촉마다 번호가 바뀌는 기기에서 끝없이 늘지 않게)

const FINGER_MODES = ['off', 'untilPen', 'always']
const NUMBER_OPTIONS = ['penCooldownMs', 'revertYoungGestureMs', 'cancelThenPenWindowMs', 'panSlopPx', 'zoomSlopPx', 'palmSizePx']
const FUNCTION_OPTIONS = ['now', 'setTimeout', 'clearTimeout']
const TARGET_OPTIONS = ['proximityTarget', 'uiRoot', 'wheelTarget']
const PAN_ONLY = { allowZoom: false }
const FINGER_TAP_MS = 500 // 이보다 오래 누르고 있었으면 "톡"이 아니다

// 기본 시계와 타이머. 부를 때 찾으므로 이 파일을 불러오는 것만으로는 아무것도 건드리지 않는다.
const defaultNow = () => globalThis.performance.now()
const defaultSetTimeout = (fn, ms) => globalThis.setTimeout(fn, ms)
const defaultClearTimeout = (id) => globalThis.clearTimeout(id)

/**
 * @typedef {{ x: number, y: number, p: number, t: number }} InputPoint
 *   x·y는 el의 왼쪽 위를 (0, 0)으로 하는 CSS px, p는 기기 필압 그대로, t는 이벤트 시각(timeStamp)
 */
/** @typedef {{ s: number, tx: number, ty: number }} View */
/**
 * @typedef {Object} InputHandlers  모두 없어도 된다(없으면 그 일을 건너뛴다). 이동·확대에는 getView와 setView가 있어야 한다
 * @property {() => View} [getView]
 * @property {(view: View, info: { source: 'gesture' | 'wheel' | 'revert' }) => void} [setView] 받은 쪽이 이동 한계를 적용한다
 * @property {() => { min: number, max: number }} [getScaleLimits]
 * @property {(pointerType: string) => 'draw' | 'pan'} [getDragMode] 접촉의 pointerdown에서 한 번만 부른다
 * @property {(info: { pointerType: string, pointerId: number }, point: InputPoint) => (boolean | void)} [strokeStart]
 *   false를 돌려주면 그 접촉을 버린다. 뒤의 stroke 콜백은 가지 않지만 뗄 때까지 "닿아 있음"으로 센다
 * @property {(points: InputPoint[]) => void} [strokePoints] pointermove 한 번에 한 번
 * @property {(point: InputPoint | null) => void} [strokeEnd] 뗀 자리. 마지막으로 보낸 점과 같으면 null
 * @property {(reason: 'pointercancel' | 'lost' | 'second-finger', info: { ms: number, px: number }) => void} [strokeCancel]
 * @property {() => void} [gestureStart] 이동·확대가 실제로 시작될 때 (첫 setView 직전)
 * @property {() => void} [gestureEnd] 그 제스처가 끝날 때 한 번
 * @property {(point: InputPoint | null) => void} [hover] 펜이 떠서 움직이는 자리. 사라지면 null
 * @property {(point: InputPoint) => void} [fingerTap] 한 손가락으로 움직이지 않고 짧게(0.5초 안) 눌렀다 뗐을 때, 뗀 자리.
 *   손가락 뗌(pointerup) 이벤트 안에서 부른다 (그 안에서 입력칸에 포커스를 주면 태블릿 화면 키보드가 뜬다)
 * @property {(point: InputPoint) => boolean} [fingerGrab] 첫 손가락이 닿은 자리. true면 그 손가락을 이동·확대 대신
 *   쓰기 접촉(strokeStart, pointerType 'touch')으로 보낸다 (화면 이동 도구에서 손가락으로 물건 끌기). 손바닥 규칙을 통과한 손가락만 묻는다
 */
/**
 * @typedef {Object} InputOptions
 * @property {'off' | 'untilPen' | 'always'} [fingerDraws] 손가락으로 쓰기 (기본 'off')
 * @property {number} [penCooldownMs]
 * @property {number} [revertYoungGestureMs] 첫 손가락의 pointerdown부터 잰다
 * @property {number} [cancelThenPenWindowMs]
 * @property {number} [panSlopPx]
 * @property {number} [zoomSlopPx] 손가락들의 중심까지 평균 거리의 변화 (두 손가락이면 사이 거리의 절반)
 * @property {number} [palmSizePx] 0이면 접촉 크기로는 판단하지 않는다
 * @property {() => number} [now] 밀리초 시계 (기본 performance.now)
 * @property {(fn: () => void, ms: number) => any} [setTimeout]
 * @property {(id: any) => void} [clearTimeout]
 * @property {EventTarget | null} [proximityTarget] 펜 추적용 capture 듣개를 달 곳 (기본 globalThis = window)
 * @property {EventTarget | null} [uiRoot] 규칙 7의 click 막기를 달 곳. 없으면 달지 않는다
 * @property {EventTarget | null} [wheelTarget] 휠 듣개를 달 곳 (기본 el)
 * @property {((target: any) => boolean) | null} [isScrollable] 휠의 대상이 스크롤되는 창 안이면 true (그 휠은 건드리지 않는다)
 */

// 값이 올바른 것만 옮긴다. undefined나 잘못된 값이 기본값을 덮어쓰면 손바닥 규칙이 조용히 꺼진다.
function applyOptions(o, partial) {
  if (!partial) return
  for (const key of NUMBER_OPTIONS) {
    const value = partial[key]
    if (typeof value === 'number' && value >= 0) o[key] = value
  }
  for (const key of FUNCTION_OPTIONS) {
    if (typeof partial[key] === 'function') o[key] = partial[key]
  }
  for (const key of TARGET_OPTIONS) {
    if (partial[key] !== undefined) o[key] = partial[key]
  }
  if (partial.isScrollable !== undefined) o.isScrollable = typeof partial.isScrollable === 'function' ? partial.isScrollable : null
  // 모르는 값은 'off'로 본다(손가락이 뜻밖에 선을 긋는 것보다 안전하다)
  if (partial.fingerDraws !== undefined) o.fingerDraws = FINGER_MODES.includes(partial.fingerDraws) ? partial.fingerDraws : 'off'
}

const round = (value, digits) => {
  const k = 10 ** digits
  return Math.round(value * k) / k
}

/**
 * live 캔버스에 입력 듣개를 달고, 포인터 이벤트를 선 긋기·이동·확대 콜백으로 바꿔 준다.
 * @param {EventTarget} el live 캔버스. 콜백에 넘기는 좌표는 모두 이 요소의 왼쪽 위를 (0, 0)으로 하는 CSS px
 * @param {InputHandlers} handlers
 * @param {InputOptions} [options] 숫자의 기본값은 config.js의 INPUT
 * @returns {{ destroy: () => void, setOptions: (partial: InputOptions) => void, isPenNear: () => boolean, isPenDown: () => boolean, isBusy: () => boolean, stats: () => object }}
 */
export function createInputController(el, handlers, options = {}) {
  const h = handlers || {}
  const o = {
    fingerDraws: 'off',
    penCooldownMs: INPUT.penCooldownMs,
    revertYoungGestureMs: INPUT.revertYoungGestureMs,
    cancelThenPenWindowMs: INPUT.cancelThenPenWindowMs,
    panSlopPx: INPUT.panSlopPx,
    zoomSlopPx: INPUT.zoomSlopPx,
    palmSizePx: INPUT.palmSizePx,
    now: defaultNow,
    setTimeout: defaultSetTimeout,
    clearTimeout: defaultClearTimeout,
    proximityTarget: globalThis,
    uiRoot: null,
    wheelTarget: el,
    isScrollable: null,
  }
  applyOptions(o, options)

  let destroyed = false

  // ── 상태 ─────────────────────────────────────────────────────────────────
  // 쓰거나 끌고 있는 접촉 하나(펜·마우스, 또는 손가락으로 쓰기의 손가락). 한 번에 하나뿐이다.
  //   { pointerId, pointerType, mode: 'draw' | 'pan' | 'dropped', downTime,
  //     lastX, lastY, lastP, px          마지막으로 보낸 점과 지금까지 그은 길이 (draw)
  //     startX, startY, baseX, baseY, moved, started   끌어서 이동 (pan) }
  let contact = null
  // el에 닿아 있는 손가락: pointerId → { id, x, y, ignored }. ignored는 뗄 때까지 풀리지 않는다.
  const fingers = new Map()
  // 그 가운데 이동·확대에 쓰는 손가락들 (fingers에 든 것과 같은 객체)
  const live = []
  // 손가락 제스처. 무시하지 않는 손가락이 하나라도 닿아 있는 동안 있다.
  //   { startView, startTime (첫 손가락의 pointerdown), base, startCx, startCy, startD, moved, zooming, started }
  let gesture = null

  let lastPenTime = -Infinity // 마지막 펜 이벤트 (어디서 왔든)
  let penDown = false // 펜이 어딘가에 닿아 있는가
  let penSeen = false // 펜 이벤트를 한 번이라도 봤는가 (fingerDraws 'untilPen'용)
  let hoverShown = false // hover(point)를 보낸 뒤 아직 hover(null)을 보내지 않았다
  let hoverTimer = null
  // 규칙 4: 손가락 제스처가 취소로 끝났을 때의 기록. 다음 펜 이벤트에서 쓰고 지운다.
  //   { startView (되돌릴 수 없으면 null), age, cancelTime, moved }
  let cancelMark = null
  // 규칙 7: el 밖(버튼 등)에 닿은 손가락: pointerId → { id, blocked, upTime (닿아 있으면 null) }
  const uiTouches = new Map()
  let lastUiTouchId = null // uiRoot에서 마지막으로 본 pointerdown이 손가락이면 그 번호 (click에 포인터 정보가 없는 브라우저용)
  let lastTracked = null // 같은 이벤트를 두 곳(proximityTarget, el)에서 받아도 한 번만 세기 위해

  // ── 점검용 숫자 (실제 태블릿 확인에 쓴다. 이벤트마다 도니까 가볍게) ─────────
  const counts = () => ({ down: 0, up: 0, cancel: 0, move: 0 })
  const st = {
    penSamples: 0, // strokeStart·strokePoints로 넘긴 펜 점
    penMoveSamples: 0, // 그 가운데 pointermove로 받은 점
    penEvents: 0, // 그 점들을 실어 온 pointermove 수
    maxPerEvent: 0,
    penDownMs: 0, // 펜으로 쓴 접촉들의 시간 합
    pressureMin: Infinity,
    pressureMax: -Infinity,
    coalesced: null, // 이벤트에 getCoalescedEvents가 있는가. 포인터 이벤트를 하나도 못 봤으면 null
    ignored: { penDown: 0, cooldown: 0, palmSize: 0 },
    reverts: { penLanded: 0, cancelThenPen: 0, palmSize: 0 },
    blockedClicks: 0,
    types: { pen: counts(), touch: counts(), mouse: counts(), other: counts() },
    touchSizeCount: 0,
    touchSizeMax: 0,
  }
  const touchSizes = new Float32Array(TOUCH_SIZE_SAMPLES)
  const penIds = []
  let penIdsMore = false
  let lastPenId = null
  const cancelLog = [] // 최근 CANCEL_LOG_SIZE개: { cancelToPenMs, gestureAgeMs, moved, reverted }
  const timeline = new Array(TIMELINE_SIZE).fill('')
  let timelineNext = 0
  let timelineCount = 0
  // 이어지는 pointermove는 한 줄로 모은다 (이벤트마다 글자열을 만들지 않게)
  const run = { kind: '', type: '', id: 0, count: 0, t: 0 }

  const clock = () => o.now()

  function pushLine(text) {
    timeline[timelineNext] = text
    timelineNext = (timelineNext + 1) % TIMELINE_SIZE
    if (timelineCount < TIMELINE_SIZE) timelineCount++
  }
  const runText = () => `${run.t.toFixed(1)} ${run.kind} ${run.type}#${run.id}${run.count > 1 ? ` ×${run.count}` : ''}`
  function flushRun() {
    if (!run.count) return
    pushLine(runText())
    run.count = 0
  }
  function logMove(kind, e, t) {
    if (run.count && run.kind === kind && run.type === e.pointerType && run.id === e.pointerId) {
      run.count++
      return
    }
    flushRun()
    run.kind = kind
    run.type = e.pointerType
    run.id = e.pointerId
    run.count = 1
    run.t = t
  }
  function logLine(t, text) {
    flushRun()
    pushLine(`${t.toFixed(1)} ${text}`)
  }

  // ── 작은 도우미 ───────────────────────────────────────────────────────────
  const penIsDown = () => penDown || (contact !== null && contact.pointerType === 'pen')
  const penNear = (t) => penIsDown() || t - lastPenTime < o.penCooldownMs
  const fingerDrawsNow = () => o.fingerDraws === 'always' || (o.fingerDraws === 'untilPen' && !penSeen)

  function capture(pointerId) {
    try {
      el.setPointerCapture(pointerId)
    } catch {
      // 이미 떨어진 포인터이면 오류가 난다. 붙잡지 못해도 그대로 진행한다
    }
  }

  function pushView(view, source) {
    // 그 사이에 보기가 달리 바뀌었으면, 취소된 제스처를 뒤늦게 되돌리지 않는다(바뀐 것까지 지워진다)
    if (source !== 'revert' && cancelMark) cancelMark.startView = null
    h.setView?.(view, { source })
  }

  // ── 펜이 떠 있는 자리 (hover) ─────────────────────────────────────────────
  function clearHoverTimer() {
    if (hoverTimer === null) return
    o.clearTimeout(hoverTimer)
    hoverTimer = null
  }
  // 크롬은 펜이 멀어졌다는 이벤트를 주지 않는다. 그래서 펜 이벤트가 penCooldownMs 동안 없으면 사라진 것으로 본다.
  // 타이머는 하나만 쓴다. 펜 이벤트마다 다시 걸지 않고, 울렸을 때 남은 시간이 있으면 그만큼 다시 건다.
  function onHoverTimer() {
    hoverTimer = null
    if (destroyed || !hoverShown) return
    const left = lastPenTime + o.penCooldownMs - clock()
    if (left > 0) hoverTimer = o.setTimeout(onHoverTimer, left)
    else setHover(null)
  }
  function setHover(point) {
    if (point === null) {
      if (!hoverShown) return
      hoverShown = false
      clearHoverTimer()
      h.hover?.(null)
      return
    }
    hoverShown = true
    if (hoverTimer === null) hoverTimer = o.setTimeout(onHoverTimer, o.penCooldownMs)
    h.hover?.(point)
  }

  // ── 손가락 제스처 ─────────────────────────────────────────────────────────
  // 닿아 있는 손가락의 구성이 바뀔 때마다 부른다: 지금 손가락 자리를 새 기준으로 삼고 보기는 움직이지 않는다.
  // 그래서 손가락이 2개 → 1개 → 2개로 바뀌어도 화면이 튀지 않는다.
  function rebase(startTime) {
    const cs = centroidAndSpread(live)
    if (!gesture) {
      const view = h.getView?.()
      gesture = {
        startView: view ? { s: view.s, tx: view.tx, ty: view.ty } : null,
        startTime,
        base: cs,
        startCx: cs.cx,
        startCy: cs.cy,
        startD: cs.d,
        moved: false,
        zooming: false,
        started: false,
      }
      return
    }
    gesture.multi = true // 손가락이 더 닿았거나 떨어졌다: 이 제스처는 "한 손가락 톡"이 아니다
    gesture.base = cs
    gesture.startCx = cs.cx
    gesture.startCy = cs.cy
    gesture.startD = cs.d
    gesture.zooming = false // 손가락을 더 대면 벌어진 정도가 확 바뀐다. 확대는 다시 슬롭을 넘어야 시작한다
  }

  function addLiveFinger(id, x, y) {
    const finger = { id, x, y, ignored: false }
    fingers.set(id, finger)
    live.push(finger)
  }
  function removeLive(finger) {
    const i = live.indexOf(finger)
    if (i >= 0) live.splice(i, 1)
  }

  // 닿아 있는 손가락을 모두 "뗄 때까지 무시"로 바꾸고, 하던 이동·확대를 끝낸다 (규칙 3).
  // revertCounter가 있으면, 시작한 지 얼마 안 된 제스처는 손바닥이었다고 보고 시작 위치로 되돌린다.
  // 순서: 되돌리는 setView → gestureEnd. 그 뒤에 부른 쪽이 strokeStart를 한다.
  function silenceFingers(t, revertCounter) {
    if (live.length) {
      for (const finger of live) finger.ignored = true
      live.length = 0
    }
    const g = gesture
    if (!g) return
    gesture = null
    if (!g.started) return
    if (revertCounter && g.startView && t - g.startTime < o.revertYoungGestureMs) {
      st.reverts[revertCounter]++
      logLine(t, `revert ${revertCounter}`)
      pushView(g.startView, 'revert')
    }
    h.gestureEnd?.()
  }

  function ignoreFinger(id, why, t) {
    st.ignored[why]++
    logLine(t, `ignore touch#${id} ${why}`)
    fingers.set(id, { id, x: 0, y: 0, ignored: true })
  }

  // 손가락이 떨어졌다. kind: 'up' | 'cancel' | 'lost'
  function endFinger(finger, kind, t) {
    fingers.delete(finger.id)
    if (finger.ignored) return
    removeLive(finger)
    if (live.length) {
      rebase(t) // 남은 손가락으로 그 자리에서 이어 간다
      return
    }
    const g = gesture
    gesture = null
    if (!g) return
    if (g.started) h.gestureEnd?.()
    // 한 손가락으로 움직이지 않고 짧게 눌렀다 뗐다: "톡". (손바닥 규칙에 걸린 손가락은 여기까지 오지 않는다)
    if (kind === 'up' && !g.started && !g.moved && !g.multi && t - g.startTime <= FINGER_TAP_MS) {
      h.fingerTap?.({ x: finger.x, y: finger.y, p: 0.5, t })
    }
    // 취소된 손가락은 그때까지의 이동을 유지한다. 다만 안드로이드는 펜이 오기 직전에 손가락을 취소하므로,
    // 곧이어 펜 이벤트가 오면 손바닥이었다고 보고 되돌릴 수 있게 적어 둔다 (규칙 4).
    if (kind === 'cancel') {
      cancelMark = { startView: g.started ? g.startView : null, age: t - g.startTime, cancelTime: t, moved: g.started }
    }
  }

  function fingerMove(e, finger) {
    const t = clock()
    if (o.palmSizePx > 0 && Math.max(e.width || 0, e.height || 0) > o.palmSizePx) {
      // 닿은 넓이가 커졌다: 손바닥이다. 이 손가락만 하던 이동이었다면 끝내고(얼마 안 됐으면 되돌린다), 아니면 남은 손가락으로 이어 간다
      st.ignored.palmSize++
      logLine(t, `ignore touch#${finger.id} palmSize`)
      if (live.length === 1) {
        silenceFingers(t, 'palmSize')
      } else {
        finger.ignored = true
        removeLive(finger)
        rebase(t)
      }
      return
    }
    const r = el.getBoundingClientRect()
    finger.x = e.clientX - r.left
    finger.y = e.clientY - r.top
    const g = gesture
    if (!g) return
    const cur = centroidAndSpread(live)
    if (!g.moved) {
      // 슬롭: 손가락이 분명히 움직이기 전에는 아무것도 하지 않는다 (얹어 둔 손가락의 떨림)
      const panned = Math.hypot(cur.cx - g.startCx, cur.cy - g.startCy) >= o.panSlopPx
      const spread = live.length >= 2 && Math.abs(cur.d - g.startD) >= o.zoomSlopPx
      if (!panned && !spread) return
      g.moved = true
      g.zooming = spread
      g.base = cur // 여기서부터 잰다. 그래야 슬롭만큼 화면이 튀지 않는다
      return
    }
    if (!g.zooming && live.length >= 2 && Math.abs(cur.d - g.startD) >= o.zoomSlopPx) {
      g.zooming = true
      g.base = { cx: g.base.cx, cy: g.base.cy, d: cur.d } // 지금 벌어진 정도에서 확대를 시작한다 (배율이 튀지 않게)
    }
    const view = h.getView?.()
    if (!view) {
      g.base = cur
      return
    }
    let limits = PAN_ONLY
    if (g.zooming) {
      const lim = h.getScaleLimits?.()
      limits = { minScale: lim?.min, maxScale: lim?.max, allowZoom: true }
    }
    // 보기는 매번 새로 읽는다. 받은 쪽이 한계에서 멈춰 세워도 그 자리에서 이어 가게 된다
    const next = applyPanZoom(view, g.base, cur, limits)
    g.base = cur
    if (!g.started) {
      g.started = true
      h.gestureStart?.()
    }
    pushView(next, 'gesture')
  }

  // ── 쓰거나 끄는 접촉 ──────────────────────────────────────────────────────
  // 접촉이 뗌 없이 끝났다. reason: 'pointercancel' | 'lost'. 살릴지는 받은 쪽이 정한다(6장 규칙 6).
  function cancelContact(reason, t) {
    const c = contact
    contact = null
    if (c.mode === 'draw') {
      if (c.pointerType === 'pen') st.penDownMs += t - c.downTime
      h.strokeCancel?.(reason, { ms: t - c.downTime, px: c.px })
    } else if (c.mode === 'pan' && c.started) {
      h.gestureEnd?.()
    }
  }

  // 손가락으로 쓰던 중에 펜·마우스가 닿았다(또는 펜을 처음 봤다): 그 손가락은 손바닥이었다.
  // 쓰던 선은 버리게 하고('second-finger'는 받은 쪽이 항상 버린다), 그 손가락은 뗄 때까지 무시한다.
  function dropFingerStroke(t) {
    const c = contact
    if (!c || c.pointerType !== 'touch') return
    contact = null
    fingers.set(c.pointerId, { id: c.pointerId, x: c.lastX, y: c.lastY, ignored: true })
    if (c.mode === 'draw') h.strokeCancel?.('second-finger', { ms: t - c.downTime, px: c.px })
  }

  function notePenPressure(p) {
    if (p < st.pressureMin) st.pressureMin = p
    if (p > st.pressureMax) st.pressureMax = p
  }

  // 접촉을 시작한다. mode가 'draw'이면 strokeStart를 부르고, 거절(false)당하면 버린 접촉으로 남긴다.
  function startContact(e, mode, t) {
    const r = el.getBoundingClientRect()
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    const type = e.pointerType
    const c = {
      pointerId: e.pointerId,
      pointerType: type,
      mode,
      downTime: t,
      lastX: x,
      lastY: y,
      lastP: e.pressure,
      px: 0,
      startX: x,
      startY: y,
      baseX: x,
      baseY: y,
      moved: false,
      started: false,
    }
    contact = c
    // 쓰거나 끄는 동안에는 보기가 저절로 바뀌면 안 된다. 앞서 취소된 손가락 이동을 뒤늦게 되돌리는 일(규칙 4)도 접는다.
    // (펜이 닿은 것이라면 그 되돌리기는 track에서 이미 끝났다.)
    if (cancelMark) cancelMark.startView = null
    if (mode !== 'draw') return
    if (type === 'pen') {
      st.penSamples++
      notePenPressure(e.pressure)
    }
    const accepted = h.strokeStart?.({ pointerType: type, pointerId: e.pointerId }, { x, y, p: e.pressure, t: e.timeStamp })
    if (accepted === false && contact === c) c.mode = 'dropped'
  }

  function drawMove(e, c) {
    const r = el.getBoundingClientRect() // 이벤트마다 한 번만 읽는다 (점마다 읽지 않는다)
    // 화면이 한 번 갱신되는 사이에 펜이 찍은 중간 점들. https(또는 localhost)에서만 있다
    const hasList = typeof e.getCoalescedEvents === 'function'
    st.coalesced = hasList
    const list = hasList ? e.getCoalescedEvents() : null
    const n = list ? list.length : 0
    const points = new Array(n || 1)
    let lastX = c.lastX
    let lastY = c.lastY
    let px = c.px
    for (let i = 0; i < points.length; i++) {
      // 중간 점의 pointerId·target·offsetX/Y는 믿을 수 없다(브라우저마다 다르다). 좌표·필압·시각만 읽는다
      const src = n ? list[i] : e
      const x = src.clientX - r.left
      const y = src.clientY - r.top
      points[i] = { x, y, p: src.pressure, t: src.timeStamp }
      px += Math.hypot(x - lastX, y - lastY)
      lastX = x
      lastY = y
    }
    c.lastX = lastX
    c.lastY = lastY
    c.lastP = points[points.length - 1].p
    c.px = px
    if (c.pointerType === 'pen') {
      st.penSamples += points.length
      st.penMoveSamples += points.length
      st.penEvents++
      if (points.length > st.maxPerEvent) st.maxPerEvent = points.length
      for (let i = 0; i < points.length; i++) notePenPressure(points[i].p)
    }
    h.strokePoints?.(points)
  }

  // 펜·마우스로 끌어서 이동: 손가락 하나와 같다 (슬롭을 넘어야 시작, 확대 없음)
  function panMove(e, c) {
    const r = el.getBoundingClientRect()
    const x = e.clientX - r.left
    const y = e.clientY - r.top
    if (!c.moved) {
      if (Math.hypot(x - c.startX, y - c.startY) < o.panSlopPx) return
      c.moved = true
      c.baseX = x
      c.baseY = y
      return
    }
    const view = h.getView?.()
    if (view) {
      const next = { s: view.s, tx: view.tx + (x - c.baseX), ty: view.ty + (y - c.baseY) }
      if (!c.started) {
        c.started = true
        h.gestureStart?.()
      }
      pushView(next, 'gesture')
    }
    c.baseX = x
    c.baseY = y
  }

  function finishContact(e, c, t) {
    contact = null
    if (c.mode === 'draw') {
      if (c.pointerType === 'pen') st.penDownMs += t - c.downTime
      const r = el.getBoundingClientRect()
      const x = e.clientX - r.left
      const y = e.clientY - r.top
      // pointerup의 필압은 0이라서 읽지 않는다. 자리가 마지막 점과 다를 때만, 직전 점의 필압으로 넘긴다
      h.strokeEnd?.(x === c.lastX && y === c.lastY ? null : { x, y, p: c.lastP, t: e.timeStamp })
    } else if (c.mode === 'pan' && c.started) {
      h.gestureEnd?.()
    }
  }

  // ── 펜 추적과 손바닥 규칙 ────────────────────────────────────────────────
  // 손가락 제스처가 취소로 끝난 뒤의 첫 펜 이벤트 (규칙 4)
  function settleCancelMark(t) {
    const mark = cancelMark
    cancelMark = null
    const gap = t - mark.cancelTime
    if (gap > CANCEL_STAT_MAX_MS) return
    const reverted = mark.startView !== null && gap <= o.cancelThenPenWindowMs && mark.age < o.revertYoungGestureMs
    // 되돌리지 않았어도 간격은 적어 둔다. 시간값(0.3초, 0.5초)이 맞는지 실제 태블릿에서 보기 위해서다
    if (cancelLog.length >= CANCEL_LOG_SIZE) cancelLog.shift()
    cancelLog.push({ cancelToPenMs: round(gap, 1), gestureAgeMs: round(mark.age, 1), moved: mark.moved, reverted })
    if (!reverted) return
    st.reverts.cancelThenPen++
    logLine(t, 'revert cancelThenPen')
    pushView(mark.startView, 'revert')
  }

  // 펜 이벤트 하나 (호버 포함, 어디서 왔든). kind: 'down' | 'move' | 'up' | 'cancel'
  function onPenEvent(e, kind, t) {
    lastPenTime = t
    if (e.pointerId !== lastPenId) {
      lastPenId = e.pointerId
      if (!penIds.includes(lastPenId)) {
        if (penIds.length < PEN_ID_MAX) penIds.push(lastPenId)
        else penIdsMore = true
      }
    }
    if (!penSeen) {
      penSeen = true
      // 'untilPen': 펜을 본 순간부터 손가락은 쓰지 못한다. 그때 쓰고 있던 손가락은 손바닥이다
      if (o.fingerDraws === 'untilPen') dropFingerStroke(t)
    }
    if (cancelMark) settleCancelMark(t)
    if (uiTouches.size) {
      // 규칙 7: 버튼에 닿아 있는 동안 펜 이벤트가 온 손가락은 손바닥으로 본다
      for (const u of uiTouches.values()) if (u.upTime === null) u.blocked = true
    }
    if (kind === 'down') {
      penDown = true
      // 규칙 3: 펜이 닿으면 손가락 이동을 끝낸다. 닿아 있던 손가락은 모두 뗄 때까지 무시한다
      silenceFingers(t, 'penLanded')
      dropFingerStroke(t)
      setHover(null)
    } else if (kind === 'up' || kind === 'cancel') {
      penDown = false
    } else if (e.buttons === 0) {
      penDown = false // 떠서 움직이고 있다. 앞 접촉의 뗌을 놓쳤더라도 "닿아 있음"이 계속 남지 않게 한다
    }
  }

  // 모든 포인터 이벤트가 먼저 거치는 곳. proximityTarget의 capture 듣개가 부르고, el과 uiRoot의 듣개도 부른다
  // (proximityTarget이 없거나 그 요소를 품지 않는 경우에도 펜을 놓치지 않게). 같은 이벤트는 한 번만 센다.
  function track(e, kind) {
    if (e === lastTracked) return
    lastTracked = e
    const t = clock()
    const type = e.pointerType
    // 브라우저에서는 모든 포인터 이벤트에 있거나(https) 모두 없다(http). 처음 본 이벤트로 알 수 있다
    if (st.coalesced === null) st.coalesced = typeof e.getCoalescedEvents === 'function'
    const typeCounts = type === 'pen' ? st.types.pen : type === 'touch' ? st.types.touch : type === 'mouse' ? st.types.mouse : st.types.other
    typeCounts[kind]++
    if (kind === 'move') {
      logMove(type === 'pen' && e.buttons === 0 ? 'hover' : 'move', e, t)
    } else if (kind === 'down' && type === 'touch') {
      logLine(t, `down touch#${e.pointerId} ${Math.round(Math.max(e.width || 0, e.height || 0))}px`)
    } else {
      logLine(t, `${kind} ${type}#${e.pointerId}`)
    }
    if (type === 'pen') {
      onPenEvent(e, kind, t)
    } else if (type === 'touch' && (kind === 'up' || kind === 'cancel')) {
      const u = uiTouches.get(e.pointerId)
      if (u && u.upTime === null) u.upTime = t
    }
  }

  // ── el의 듣개 ─────────────────────────────────────────────────────────────
  function onPenMouseDown(e) {
    const t = clock()
    const type = e.pointerType
    // 같은 포인터가 또 닿았다면 앞 접촉의 뗌을 놓친 것이다
    if (contact && contact.pointerId === e.pointerId) cancelContact('lost', t)
    let mode = null
    if (e.button === 0) mode = 'ask'
    else if (type === 'mouse' && e.button === 1) mode = 'pan' // 가운데 버튼은 언제나 이동
    else return // 마우스 오른쪽, 펜 옆 버튼(2), 펜 지우개 끝(5): 시작하지 않는다
    // 한 번에 하나만. 앞 접촉이 남아 있으면 먼저 끝낸다
    if (contact) {
      if (contact.pointerType === 'touch') dropFingerStroke(t)
      else cancelContact('lost', t)
    }
    // 쓰거나 끄는 동안에는 손가락이 보기를 바꾸면 안 된다. (펜은 track에서 이미 했다. 마우스는 되돌리지 않고 끝내기만 한다)
    silenceFingers(t, null)
    // 쓸지 끌지는 닿는 순간 한 번 정하고 뗄 때까지 바꾸지 않는다
    if (mode === 'ask') mode = h.getDragMode?.(type) === 'pan' ? 'pan' : 'draw'
    startContact(e, mode, t)
  }

  function onTouchDown(e) {
    const t = clock()
    const id = e.pointerId
    // 같은 번호가 남아 있으면 앞 접촉의 뗌을 놓친 것이다
    const stale = fingers.get(id)
    if (stale) endFinger(stale, 'lost', t)
    if (contact && contact.pointerId === id) cancelContact('lost', t)

    const size = Math.max(e.width || 0, e.height || 0)
    touchSizes[st.touchSizeCount % TOUCH_SIZE_SAMPLES] = size
    st.touchSizeCount++
    if (size > st.touchSizeMax) st.touchSizeMax = size

    // 규칙 1·2: 펜이 닿아 있거나 가까이 있을 때 시작한 손가락은 뗄 때까지 무시한다.
    // 마우스로 쓰거나 끄는 중에도 무시한다(쓰는 중에 보기가 바뀌면 안 된다).
    if (penDown || (contact && contact.pointerType !== 'touch')) return ignoreFinger(id, 'penDown', t)
    if (t - lastPenTime < o.penCooldownMs) return ignoreFinger(id, 'cooldown', t)
    if (o.palmSizePx > 0 && size > o.palmSizePx) return ignoreFinger(id, 'palmSize', t)

    if (contact) {
      // 손가락으로 쓰던 중에 두 번째 손가락이 닿았다: 쓰려던 것이 아니라 확대·이동이다.
      // 쓰던 선은 버리게 하고, 두 손가락이 함께 이동·확대한다
      const c = contact
      contact = null
      addLiveFinger(c.pointerId, c.lastX, c.lastY)
      const r = el.getBoundingClientRect()
      addLiveFinger(id, e.clientX - r.left, e.clientY - r.top)
      rebase(c.downTime)
      if (c.mode === 'draw') h.strokeCancel?.('second-finger', { ms: t - c.downTime, px: c.px })
      return
    }
    if (!live.length && h.fingerGrab) {
      // 한 손가락이 물건(텍스트·메모) 위에 닿았고 받는 쪽이 "잡는다"고 하면, 화면 대신 그 물건을 끈다.
      // 쓰기 접촉과 같은 길로 보내므로, 두 번째 손가락이나 펜이 닿으면 strokeCancel('second-finger')로 끝난다
      const r = el.getBoundingClientRect()
      if (h.fingerGrab({ x: e.clientX - r.left, y: e.clientY - r.top, p: e.pressure, t: e.timeStamp })) {
        startContact(e, 'draw', t)
        return
      }
    }
    if (!live.length && fingerDrawsNow() && h.getDragMode?.('touch') !== 'pan') {
      startContact(e, 'draw', t) // 손가락으로 쓰기: 첫 손가락 하나만 쓴다
      return
    }
    const r = el.getBoundingClientRect()
    addLiveFinger(id, e.clientX - r.left, e.clientY - r.top)
    rebase(t)
  }

  function onDown(e) {
    track(e, 'down')
    // 모든 pointerdown에서 붙잡는다: 캔버스 위에 떠 있는 버튼이나 창 밖으로 나가도 움직임과 뗌이 캔버스로 온다.
    // (아무것도 시작하지 않는 펜 옆 버튼 접촉도 붙잡아 둬야 "펜을 뗐다"를 놓치지 않는다.)
    capture(e.pointerId)
    const type = e.pointerType
    if (type === 'touch') onTouchDown(e)
    else if (type === 'pen' || type === 'mouse') onPenMouseDown(e)
  }

  function onMove(e) {
    track(e, 'move')
    const c = contact
    if (c && c.pointerId === e.pointerId) {
      if (e.buttons !== 0 || c.pointerType === 'touch') {
        if (c.mode === 'draw') drawMove(e, c)
        else if (c.mode === 'pan') panMove(e, c)
        return
      }
      // 눌린 버튼이 없는데 접촉이 남아 있다: 뗌을 놓쳤다. 여기서 끝내지 않으면 다음에 누를 때까지 "쓰는 중"으로 남는다
      const t = clock()
      logLine(t, `lost ${c.pointerType}#${c.pointerId}`)
      cancelContact('lost', t)
    }
    const type = e.pointerType
    if (type === 'pen') {
      if (e.buttons === 0) {
        const r = el.getBoundingClientRect()
        setHover({ x: e.clientX - r.left, y: e.clientY - r.top, p: e.pressure, t: e.timeStamp })
      }
      return
    }
    if (type !== 'touch') return
    const finger = fingers.get(e.pointerId)
    if (finger && !finger.ignored) fingerMove(e, finger)
  }

  function onUp(e) {
    track(e, 'up')
    const t = clock()
    const c = contact
    if (c && c.pointerId === e.pointerId) {
      finishContact(e, c, t)
      return
    }
    const finger = fingers.get(e.pointerId)
    if (finger) endFinger(finger, 'up', t)
  }

  function onCancel(e) {
    track(e, 'cancel')
    // 취소 이벤트의 좌표와 필압은 읽지 않는다 (크롬이 스스로 취소할 때는 0, 0이 온다)
    const t = clock()
    if (contact && contact.pointerId === e.pointerId) {
      cancelContact('pointercancel', t)
      return
    }
    const finger = fingers.get(e.pointerId)
    if (finger) endFinger(finger, 'cancel', t)
  }

  // 안전망: pointerup / pointercancel 없이 붙잡기가 풀렸다(다른 코드가 붙잡기를 가져감 등).
  // 보통은 뗀 직후에 오는 이벤트라서 이미 끝난 접촉이고, 그때는 아무 일도 하지 않는다.
  function onLost(e) {
    const t = clock()
    if (contact && contact.pointerId === e.pointerId) {
      logLine(t, `lost ${contact.pointerType}#${contact.pointerId}`)
      cancelContact('lost', t)
      return
    }
    const finger = fingers.get(e.pointerId)
    if (finger) endFinger(finger, 'lost', t)
  }

  function onLeave(e) {
    if (e.pointerType === 'pen') setHover(null)
  }

  // 길게 누르기 메뉴, 끌어다 놓기, 글자 선택, (iOS) 돋보기·두 번 톡 확대를 막는다
  function stop(e) {
    if (e.cancelable !== false) e.preventDefault()
  }

  // ── 규칙 7: 버튼에 얹힌 손바닥 (uiRoot) ──────────────────────────────────
  function onUiDown(e) {
    track(e, 'down')
    if (e.pointerType !== 'touch' || e.target === el) {
      lastUiTouchId = null
      return
    }
    const t = clock()
    // 뗀 지 오래된 기록을 치운다. 그래도 너무 많으면(뗌을 놓친 것들) 오래된 것부터 버린다
    for (const u of uiTouches.values()) {
      if (u.upTime !== null && t - u.upTime > UI_TOUCH_FORGET_MS) uiTouches.delete(u.id)
    }
    while (uiTouches.size >= UI_TOUCH_MAX) uiTouches.delete(uiTouches.keys().next().value)
    uiTouches.delete(e.pointerId)
    uiTouches.set(e.pointerId, { id: e.pointerId, blocked: penNear(t), upTime: null })
    lastUiTouchId = e.pointerId
  }
  const onUiUp = (e) => track(e, 'up')
  const onUiCancel = (e) => track(e, 'cancel')

  function onUiClick(e) {
    if (!uiTouches.size) return
    let u = null
    if (typeof e.pointerType === 'string') {
      // 크롬 계열: click이 어느 포인터에서 나왔는지 알려 준다. 펜·마우스·키보드의 click은 막지 않는다
      if (e.pointerType === 'touch') u = uiTouches.get(e.pointerId) || null
    } else if (e.detail !== 0 && lastUiTouchId !== null) {
      // 포인터 정보가 없는 브라우저: 마지막으로 누른 것이 손가락이었으면 그 손가락의 click으로 본다 (detail 0은 키보드)
      u = uiTouches.get(lastUiTouchId) || null
    }
    if (!u) return
    uiTouches.delete(u.id) // click까지 왔으면 이 손가락의 일은 끝났다
    const t = clock()
    if (!u.blocked || (u.upTime !== null && t - u.upTime > UI_TOUCH_FORGET_MS)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    st.blockedClicks++
    logLine(t, `block click touch#${u.id}`)
  }

  // ── 휠 ────────────────────────────────────────────────────────────────────
  function onWheel(e) {
    // 스크롤되는 창 안: 브라우저에 맡긴다. 다만 Ctrl+휠은 맡기지 않는다 (브라우저가 화면 전체를 확대해 버린다)
    if (!(e.ctrlKey || e.metaKey) && o.isScrollable && o.isScrollable(e.target)) return
    // 브라우저가 화면 전체를 확대(Ctrl+휠)하거나 넘기지 않게 한다. 쓰는 중이어도 막기는 한다
    if (e.cancelable !== false) e.preventDefault()
    if (contact) return // 펜·마우스가 닿아 있는 동안에는 보기를 바꾸지 않는다
    const view = h.getView?.()
    if (!view) return
    let dx = e.deltaX
    let dy = e.deltaY
    if (e.deltaMode === 1) {
      dx *= WHEEL_LINE_PX
      dy *= WHEEL_LINE_PX
    }
    // Shift+휠은 좌우 이동. 윈도우·리눅스의 크롬은 이미 가로 값으로 바꿔서 주므로, 안 바꿔 준 곳에서만 바꾼다
    if (e.shiftKey && dx === 0) {
      dx = dy
      dy = 0
    }
    if (e.ctrlKey || e.metaKey) {
      const lim = h.getScaleLimits?.()
      const lo = lim && lim.min > 0 ? lim.min : 0
      const hi = lim && lim.max > 0 ? lim.max : Infinity
      const s = Math.min(hi, Math.max(lo, view.s * ZOOM.wheelBase ** -dy))
      if (!(s > 0) || s === view.s) return
      // 포인터 아래에 있던 판의 점이 그대로 포인터 아래에 남게 한다
      const k = s / view.s
      const r = el.getBoundingClientRect()
      const x = e.clientX - r.left
      const y = e.clientY - r.top
      pushView({ s, tx: x - k * (x - view.tx), ty: y - k * (y - view.ty) }, 'wheel')
    } else if (dx !== 0 || dy !== 0) {
      pushView({ s: view.s, tx: view.tx - dx, ty: view.ty - dy }, 'wheel')
    }
  }

  // ── 듣개 달기 ─────────────────────────────────────────────────────────────
  const bound = { el: [], proximity: [], ui: [], wheel: [] }
  function listen(group, target, type, fn, opts) {
    if (!target || typeof target.addEventListener !== 'function') return
    target.addEventListener(type, fn, opts)
    bound[group].push([target, type, fn, opts])
  }
  function unlisten(group) {
    for (const [target, type, fn, opts] of bound[group]) target.removeEventListener(type, fn, opts)
    bound[group].length = 0
  }

  function bindEl() {
    listen('el', el, 'pointerdown', onDown)
    listen('el', el, 'pointermove', onMove)
    listen('el', el, 'pointerup', onUp)
    listen('el', el, 'pointercancel', onCancel)
    listen('el', el, 'lostpointercapture', onLost)
    listen('el', el, 'pointerleave', onLeave)
    listen('el', el, 'contextmenu', stop)
    listen('el', el, 'dragstart', stop)
    listen('el', el, 'selectstart', stop)
    listen('el', el, 'touchstart', stop, { passive: false })
  }
  const trackDown = (e) => track(e, 'down')
  const trackMove = (e) => track(e, 'move')
  const trackUp = (e) => track(e, 'up')
  const trackCancel = (e) => track(e, 'cancel')
  function bindProximity() {
    // capture: 다른 듣개가 전파를 막아도, 그리고 el의 듣개보다 먼저 펜을 본다
    const opts = { capture: true, passive: true }
    listen('proximity', o.proximityTarget, 'pointerdown', trackDown, opts)
    listen('proximity', o.proximityTarget, 'pointermove', trackMove, opts)
    listen('proximity', o.proximityTarget, 'pointerup', trackUp, opts)
    listen('proximity', o.proximityTarget, 'pointercancel', trackCancel, opts)
  }
  function bindUi() {
    const opts = { capture: true, passive: true }
    listen('ui', o.uiRoot, 'pointerdown', onUiDown, opts)
    listen('ui', o.uiRoot, 'pointerup', onUiUp, opts)
    listen('ui', o.uiRoot, 'pointercancel', onUiCancel, opts)
    listen('ui', o.uiRoot, 'click', onUiClick, { capture: true })
  }
  function bindWheel() {
    // passive: false 여야 preventDefault가 듣는다 (React의 onWheel로는 안 된다)
    listen('wheel', o.wheelTarget, 'wheel', onWheel, { passive: false })
  }

  bindEl()
  bindProximity()
  bindUi()
  bindWheel()

  // ── 바깥에 내주는 것 ──────────────────────────────────────────────────────
  function destroy() {
    if (destroyed) return
    destroyed = true
    unlisten('el')
    unlisten('proximity')
    unlisten('ui')
    unlisten('wheel')
    clearHoverTimer()
    const t = clock()
    // 하던 일을 끝낸다: 쓰던 선은 'lost'로, 하던 이동은 gestureEnd로
    if (contact) cancelContact('lost', t)
    const g = gesture
    gesture = null
    fingers.clear()
    live.length = 0
    cancelMark = null
    uiTouches.clear()
    lastTracked = null
    penDown = false
    if (g && g.started) h.gestureEnd?.()
    if (hoverShown) {
      hoverShown = false
      h.hover?.(null)
    }
  }

  function setOptions(partial) {
    if (destroyed || !partial) return
    const before = { proximityTarget: o.proximityTarget, uiRoot: o.uiRoot, wheelTarget: o.wheelTarget }
    // 타이머 함수가 바뀌면, 옛 함수로 건 타이머를 옛 함수로 풀고 새로 건다
    const timerPending = hoverTimer !== null
    clearHoverTimer()
    applyOptions(o, partial)
    if (timerPending && hoverShown) hoverTimer = o.setTimeout(onHoverTimer, Math.max(0, lastPenTime + o.penCooldownMs - clock()))
    if (o.proximityTarget !== before.proximityTarget) {
      unlisten('proximity')
      bindProximity()
    }
    if (o.uiRoot !== before.uiRoot) {
      unlisten('ui')
      uiTouches.clear()
      lastUiTouchId = null
      bindUi()
    }
    if (o.wheelTarget !== before.wheelTarget) {
      unlisten('wheel')
      bindWheel()
    }
  }

  function stats() {
    const t = destroyed ? 0 : clock()
    let downMs = st.penDownMs
    if (contact && contact.mode === 'draw' && contact.pointerType === 'pen') downMs += t - contact.downTime
    const sizeCount = Math.min(st.touchSizeCount, TOUCH_SIZE_SAMPLES)
    let sizeMedian = null
    if (sizeCount) {
      const sorted = Array.from(touchSizes.subarray(0, sizeCount)).sort((a, b) => a - b)
      sizeMedian = round(sorted[sizeCount >> 1], 1)
    }
    const lines = []
    const first = (timelineNext - timelineCount + TIMELINE_SIZE) % TIMELINE_SIZE
    for (let i = 0; i < timelineCount; i++) lines.push(timeline[(first + i) % TIMELINE_SIZE])
    if (run.count) {
      lines.push(runText()) // 아직 줄로 옮기지 않은 pointermove 묶음
      if (lines.length > TIMELINE_SIZE) lines.shift()
    }
    let ignoredDown = 0
    for (const finger of fingers.values()) if (finger.ignored) ignoredDown++
    return {
      penSamples: st.penSamples, // 펜으로 받은 점 (댄 순간의 점 포함)
      penEvents: st.penEvents, // 그 점들을 실어 온 pointermove 수
      samplesPerEvent: {
        avg: st.penEvents ? round(st.penMoveSamples / st.penEvents, 2) : null,
        max: st.maxPerEvent,
      },
      // 초당 점 수 = pointermove로 받은 점 ÷ 펜이 닿아 있던 시간. (댄 순간의 점은 뺀다. 넣으면 짧은 획이 많을수록 부풀려진다)
      samplesPerSecond: downMs >= 50 ? round((st.penMoveSamples * 1000) / downMs, 1) : null,
      penDownMs: round(downMs, 1),
      pressure: {
        min: st.pressureMin <= st.pressureMax ? round(st.pressureMin, 3) : null,
        max: st.pressureMin <= st.pressureMax ? round(st.pressureMax, 3) : null,
      },
      coalescedSupported: st.coalesced,
      ignoredTouches: { ...st.ignored },
      reverts: { ...st.reverts },
      cancelToPen: cancelLog.map((pair) => ({ ...pair })),
      blockedClicks: st.blockedClicks,
      touchSize: { median: sizeMedian, max: sizeCount ? round(st.touchSizeMax, 1) : null, count: st.touchSizeCount },
      penPointerIds: penIds.slice(),
      penPointerIdsMore: penIdsMore,
      pointerTypes: {
        pen: { ...st.types.pen },
        touch: { ...st.types.touch },
        mouse: { ...st.types.mouse },
        other: { ...st.types.other },
      },
      timeline: lines,
      // 지금 상태
      penSeen,
      fingerDraws: o.fingerDraws,
      fingerDrawsNow: fingerDrawsNow(),
      penNear: !destroyed && penNear(t),
      penDown: !destroyed && penIsDown(),
      busy: contact !== null,
      gesture: (gesture !== null && gesture.started) || (contact !== null && contact.mode === 'pan' && contact.started),
      fingers: { down: fingers.size, ignored: ignoredDown },
    }
  }

  return {
    destroy,
    setOptions,
    isPenNear: () => !destroyed && penNear(clock()),
    isPenDown: () => !destroyed && penIsDown(),
    isBusy: () => contact !== null,
    stats,
  }
}
