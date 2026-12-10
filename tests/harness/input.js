// 입력 모듈(src/board/input/inputController.js)만 따로 올려 보는 시험 화면.
//   - 캔버스 하나, 캔버스 밖의 버튼 하나, 그리고 아주 작은 "보기" 상태(확대·이동)가 있다.
//   - 입력 모듈이 부른 콜백을 window.R에 차례로 적어 둔다. tests/e2e/input.mjs가 그 기록을 읽어 숫자로 확인한다.
//   - 주소 뒤에 ?o={"fingerDraws":"always"} 처럼 옵션(JSON)을, ?panel=1 로 숫자판을 붙일 수 있다.
import { createInputController } from '/src/board/input/inputController.js'

const board = document.getElementById('board')
const root = document.getElementById('root')
const button = document.getElementById('btn')
const panel = document.getElementById('panel')

const params = new URLSearchParams(location.search)
const options = JSON.parse(params.get('o') || '{}')

const R = {
  view: { s: 1, tx: 0, ty: 0 },
  views: [], // setView가 올 때마다: 받은 보기 + 그 순간 손가락들의 중심·벌어진 정도
  strokes: [], // { info, pts, ended, endPoint, cancelled, cancelInfo }
  cur: null,
  cancels: [],
  hovers: 0,
  hoverNulls: 0,
  gestureStarts: 0,
  gestureEnds: 0,
  order: [], // 콜백이 불린 순서
  dragModeCalls: [],
  clicks: [], // 버튼의 click 듣개까지 온 것
  buttonDowns: [], // 버튼에 닿은 포인터 (click의 pointerId와 견줘 본다)
  wheels: [], // 브라우저가 준 휠 값 그대로
  contextMenus: [],
  dragMode: 'draw',
  accept: true,
  limits: { min: 0.1, max: 15 },
}
window.R = R

// 손가락의 실제 자리를 입력 모듈과 따로 적어 둔다 (보기가 손가락을 제대로 따라가는지 견줘 보려고).
// 입력 모듈보다 먼저 달아야 같은 이벤트에서 먼저 불린다.
const rawTouches = new Map()
function trackRaw(e) {
  if (e.pointerType !== 'touch') return
  if (e.type === 'pointerup' || e.type === 'pointercancel') {
    rawTouches.delete(e.pointerId)
    return
  }
  const r = board.getBoundingClientRect()
  rawTouches.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top })
}
for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) board.addEventListener(type, trackRaw)

function rawCentroid() {
  const points = [...rawTouches.values()]
  if (!points.length) return null
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length
  const d = points.reduce((sum, p) => sum + Math.hypot(p.x - cx, p.y - cy), 0) / points.length
  return { cx, cy, d, n: points.length }
}

let dirty = true
const input = createInputController(
  board,
  {
    getView: () => R.view,
    setView: (view, info) => {
      R.view = view
      R.views.push({ ...view, source: info.source, raw: rawCentroid() })
      R.order.push(`setView:${info.source}`)
      dirty = true
    },
    getScaleLimits: () => R.limits,
    getDragMode: (pointerType) => {
      R.dragModeCalls.push(pointerType)
      R.order.push('getDragMode')
      return R.dragMode
    },
    strokeStart: (info, point) => {
      R.order.push('strokeStart')
      if (!R.accept) return false
      R.cur = { info, pts: [point], view: { ...R.view }, ended: false, endPoint: undefined, cancelled: null, cancelInfo: null, events: 0 }
      R.strokes.push(R.cur)
      dirty = true
      return true
    },
    strokePoints: (points) => {
      R.cur.pts.push(...points)
      R.cur.events += 1
      dirty = true
    },
    strokeEnd: (point) => {
      R.order.push('strokeEnd')
      R.cur.ended = true
      R.cur.endPoint = point
    },
    strokeCancel: (reason, info) => {
      R.order.push(`strokeCancel:${reason}`)
      R.cancels.push(reason)
      if (R.cur) {
        R.cur.cancelled = reason
        R.cur.cancelInfo = info
      }
      dirty = true
    },
    gestureStart: () => {
      R.gestureStarts += 1
      R.order.push('gestureStart')
    },
    gestureEnd: () => {
      R.gestureEnds += 1
      R.order.push('gestureEnd')
    },
    hover: (point) => {
      if (point) {
        R.hovers += 1
        R.lastHoverAt = performance.now()
      } else {
        R.hoverNulls += 1
        R.hoverNullAt = performance.now()
      }
      R.hover = point
      dirty = true
    },
  },
  { uiRoot: root, ...options },
)
window.input = input

button.addEventListener('pointerdown', (e) => R.buttonDowns.push({ pointerType: e.pointerType, pointerId: e.pointerId }))
button.addEventListener('click', (e) => R.clicks.push({ pointerType: e.pointerType, pointerId: e.pointerId, detail: e.detail }))
// 입력 모듈이 막았는지 보려고, 캔버스보다 바깥(root)에서 결과를 적는다
root.addEventListener('contextmenu', (e) => R.contextMenus.push({ prevented: e.defaultPrevented }))
root.addEventListener('wheel', (e) => R.wheels.push({ deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, prevented: e.defaultPrevented }), { passive: true })

// 시험 코드가 한 번에 읽어 갈 묶음 (JSON으로 옮길 수 있는 값만)
window.snapshot = () =>
  JSON.parse(
    JSON.stringify({
      ...R,
      cur: null,
      stats: input.stats(),
      state: { busy: input.isBusy(), penNear: input.isPenNear(), penDown: input.isPenDown() },
      page: { scale: window.visualViewport ? window.visualViewport.scale : 1, dpr: window.devicePixelRatio, innerWidth: window.innerWidth },
    }),
  )

// ── 눈으로 볼 그림: 판의 격자와 쓴 선 (숫자 확인과는 상관없다) ─────────────
const ctx = board.getContext('2d')
function fitCanvas() {
  const dpr = window.devicePixelRatio || 1
  const w = Math.max(1, Math.round(board.clientWidth * dpr))
  const h = Math.max(1, Math.round(board.clientHeight * dpr))
  if (board.width !== w || board.height !== h) {
    board.width = w
    board.height = h
  }
  dirty = true
}
function draw() {
  const dpr = window.devicePixelRatio || 1
  const { s, tx, ty } = R.view
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = '#e9eff0'
  ctx.fillRect(0, 0, board.width, board.height)
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * tx, dpr * ty)
  ctx.fillStyle = '#f9fafb'
  ctx.fillRect(0, 0, 1920, 1080)
  ctx.strokeStyle = '#c5c9d0'
  ctx.lineWidth = 1 / s
  ctx.beginPath()
  for (let x = 0; x <= 1920; x += 120) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x, 1080)
  }
  for (let y = 0; y <= 1080; y += 120) {
    ctx.moveTo(0, y)
    ctx.lineTo(1920, y)
  }
  ctx.stroke()
  // 선은 쓴 순간의 보기로 판 좌표에 옮겨 그린다 (확대·이동해도 판에 붙어 있다)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const stroke of R.strokes) {
    if (stroke.cancelled === 'second-finger') continue
    const v = stroke.view
    ctx.strokeStyle = stroke.info.pointerType === 'pen' ? '#2e3542' : stroke.info.pointerType === 'mouse' ? '#0a99ff' : '#ff508b'
    ctx.lineWidth = 3 / v.s
    ctx.beginPath()
    stroke.pts.forEach((p, i) => {
      const x = (p.x - v.tx) / v.s
      const y = (p.y - v.ty) / v.s
      if (i) ctx.lineTo(x, y)
      else ctx.moveTo(x, y)
    })
    if (stroke.pts.length === 1) ctx.lineTo((stroke.pts[0].x - v.tx) / v.s + 0.01, (stroke.pts[0].y - v.ty) / v.s)
    ctx.stroke()
  }
  if (R.hover) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.strokeStyle = '#00a5a1'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(R.hover.x, R.hover.y, 8, 0, Math.PI * 2)
    ctx.stroke()
  }
}
function frame() {
  if (dirty) {
    dirty = false
    draw()
  }
  requestAnimationFrame(frame)
}
new ResizeObserver(fitCanvas).observe(board)
fitCanvas()
requestAnimationFrame(frame)

if (params.get('panel')) {
  panel.hidden = false
  setInterval(() => {
    const s = input.stats()
    const { timeline, ...numbers } = s
    panel.textContent = `${JSON.stringify(numbers, null, 1)}\n${timeline.slice(-12).join('\n')}`
  }, 500)
}

window.ready = true
