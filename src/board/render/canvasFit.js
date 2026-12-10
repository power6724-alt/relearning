// 캔버스를 화면의 기기 픽셀에 정확히 맞추는 도우미. 판서 화면과 기기 점검 화면이 함께 쓴다.
//
// 캔버스의 바탕 크기(canvas.width × height)가 화면에서 실제로 차지하는 기기 픽셀 수와 1픽셀이라도 다르면
// 브라우저가 그림 전체를 늘여 붙여서 글씨와 선이 흐려진다. `반올림(CSS 크기 × 배율)`은 상자가 놓인 자리에 따라
// 1픽셀 어긋날 수 있어서(실험: 25가지 배치 중 5가지), 브라우저가 직접 알려 주는 기기 픽셀 크기를 쓴다.
// 규칙과 이유는 docs/board-design.md 5장 "지켜야 하는 한계".
//
// 쓰는 법 (캔버스는 el 안쪽을 꽉 채우게 놓는다: position: absolute; left: 0; top: 0; width: 100%; height: 100%.
// el에는 안쪽 여백(padding)을 두지 않는다):
//
//   const stop = observeDeviceSize(el, (size) => {
//     if (applyCanvasSize(canvas, size, { setCssSize: true })) 다시칠하기()   // 크기가 바뀌면 내용이 지워진다
//     ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0)                        // 이 뒤로는 CSS px 좌표로 그린다
//   })
import { RENDER } from '../config.js'

// 브라우저가 알려 준 기기 픽셀 크기가 "CSS 크기 × 배율"과 이보다 많이 다르면 그 값을 믿지 않는다.
// 픽셀 경계에 맞추느라 생기는 차이는 1px 미만이다(360가지 배치에서 가장 큰 차이 0.975px).
// 개발자 도구나 시험 도구의 "기기 흉내"에서는 배율만 바뀌고 이 크기는 진짜 화면 기준으로 나와서
// 수백 px씩 다르다. 그대로 쓰면 캔버스가 배율과 맞지 않는 크기가 된다.
const BOX_TRUST_PX = 1.5

/**
 * @typedef {Object} DeviceSize
 * @property {number} cssWidth      상자 안쪽 가로 (CSS px, 소수 가능)
 * @property {number} cssHeight     상자 안쪽 세로 (CSS px)
 * @property {number} deviceWidth   캔버스 바탕 가로 (1 이상의 정수)
 * @property {number} deviceHeight  캔버스 바탕 세로 (1 이상의 정수)
 * @property {number} dpr           CSS px 하나에 들어가는 캔버스 픽셀 수. 보통은 화면 배율이고, 크기를 줄였으면 그만큼 작다
 * @property {boolean} exact        브라우저가 알려 준 기기 픽셀 크기 그대로인가 (캔버스가 상자를 꽉 채우면 흐려지지 않는다)
 * @property {boolean} capped       한 변이 RENDER.maxSidePx를 넘어서 낮은 해상도로 줄였는가
 */

/**
 * 상자의 CSS 크기와 화면 배율로 캔버스 바탕 크기를 정한다. (화면을 건드리지 않는 계산)
 * @param {number} cssWidth 상자 안쪽 가로 (CSS px)
 * @param {number} cssHeight 상자 안쪽 세로 (CSS px)
 * @param {number} dpr 화면 배율 (window.devicePixelRatio)
 * @param {{ width: number, height: number } | null} [deviceBox] 브라우저가 알려 준 기기 픽셀 크기. 모르면 null
 * @param {number} [maxSide] 한 변의 상한 (기기 px)
 * @returns {DeviceSize | null} 크기가 0이면 null
 */
export function resolveDeviceSize(cssWidth, cssHeight, dpr, deviceBox = null, maxSide = RENDER.maxSidePx) {
  if (!(cssWidth > 0) || !(cssHeight > 0) || !(dpr > 0)) return null

  // 어림값: 브라우저가 기기 픽셀 크기를 알려 주지 않을 때(사파리) 쓴다. 1픽셀 어긋날 수 있다.
  let deviceWidth = Math.round(cssWidth * dpr)
  let deviceHeight = Math.round(cssHeight * dpr)
  let exact = false
  if (
    deviceBox &&
    Math.abs(deviceBox.width - cssWidth * dpr) <= BOX_TRUST_PX &&
    Math.abs(deviceBox.height - cssHeight * dpr) <= BOX_TRUST_PX
  ) {
    deviceWidth = deviceBox.width
    deviceHeight = deviceBox.height
    exact = true
  }
  if (!(deviceWidth >= 1) || !(deviceHeight >= 1)) return null

  // 너무 큰 화면: 가로세로를 같은 비율로 줄인다. 캔버스는 CSS로 늘여서 보여 주게 된다.
  // (안드로이드 13 이하의 크롬은 한 변이 4096을 넘는 캔버스를 조용히 느린 캔버스로 바꾼다.)
  let scale = dpr
  let capped = false
  const longest = Math.max(deviceWidth, deviceHeight)
  if (longest > maxSide) {
    const f = maxSide / longest
    deviceWidth = Math.max(1, Math.round(deviceWidth * f))
    deviceHeight = Math.max(1, Math.round(deviceHeight * f))
    scale = dpr * f
    exact = false
    capped = true
  }
  return { cssWidth, cssHeight, deviceWidth, deviceHeight, dpr: scale, exact, capped }
}

function sameSize(a, b) {
  return (
    a !== null &&
    b !== null &&
    a.cssWidth === b.cssWidth &&
    a.cssHeight === b.cssHeight &&
    a.deviceWidth === b.deviceWidth &&
    a.deviceHeight === b.deviceHeight &&
    a.dpr === b.dpr &&
    a.exact === b.exact &&
    a.capped === b.capped
  )
}

/**
 * el(보통 캔버스를 감싼 상자)의 크기를 지켜보다가, 기기 픽셀 크기나 화면 배율이 바뀌면 알려 준다.
 * - 처음 크기를 알게 되면 한 번 부른다. 크기가 0일 때(숨겨진 상자)와 숫자가 그대로일 때는 부르지 않는다.
 * - onChange는 ResizeObserver 콜백 "안에서" 부른다. 그 안에서 캔버스 크기를 바꾸고 바로 다시 칠해야
 *   빈 화면이 한 번 보이는 일이 없다(다음 프레임으로 미루지 말 것).
 * - size.exact가 false면(사파리, 기기 흉내) applyCanvasSize에 setCssSize: true를 줘야 흐려지지 않는다.
 * @param {Element} el
 * @param {(size: DeviceSize) => void} onChange
 * @returns {() => void} 그만 지켜보기 (듣개를 모두 뗀다. 여러 번 불러도 된다)
 */
export function observeDeviceSize(el, onChange) {
  const win = el.ownerDocument?.defaultView ?? window
  let stopped = false
  let last = null // 마지막으로 알린 크기
  let media = null // 지금 배율을 지켜보는 MediaQueryList
  let watchedDpr = 0 // media가 지켜보는 배율
  let deviceBoxOption = true // 브라우저가 device-pixel-content-box를 받아 주는가

  const currentDpr = () => win.devicePixelRatio || 1

  // 배율 지켜보기: "지금 배율과 같다"는 조건이 깨지면 알려 준다. 한 번 깨지면 끝이라, 그때마다 새 배율로 다시 건다.
  const watchDpr = () => {
    media?.removeEventListener?.('change', onDprChange)
    watchedDpr = currentDpr()
    media = typeof win.matchMedia === 'function' ? win.matchMedia(`(resolution: ${watchedDpr}dppx)`) : null
    media?.addEventListener?.('change', onDprChange)
  }

  const observer = new win.ResizeObserver((entries) => {
    if (stopped) return
    if (currentDpr() !== watchedDpr) watchDpr()
    const entry = entries[entries.length - 1]
    // inlineSize·blockSize는 가로쓰기에서 가로·세로다. (세로쓰기 상자라면 아래 검사에 걸려 어림값을 쓰게 된다)
    const box = entry.devicePixelContentBoxSize?.[0]
    const size = resolveDeviceSize(
      entry.contentRect.width,
      entry.contentRect.height,
      currentDpr(),
      box ? { width: box.inlineSize, height: box.blockSize } : null,
    )
    if (!size || sameSize(size, last)) return
    last = size
    onChange(size)
  })

  const observe = () => {
    if (deviceBoxOption) {
      try {
        observer.observe(el, { box: 'device-pixel-content-box' })
        return
      } catch {
        deviceBoxOption = false // 이 값을 모르는 브라우저(사파리)는 오류를 낸다. 보통 방식으로 지켜본다
      }
    }
    observer.observe(el)
  }

  // 배율만 바뀌고 상자의 크기는 그대로일 수 있다(브라우저 확대·축소: CSS 크기는 줄고 기기 픽셀 수는 같음,
  // 사파리: 다른 모니터로 옮김). 그러면 ResizeObserver는 조용하다. 지켜보기를 끊었다 다시 걸면 브라우저가
  // 같은 프레임 안에서(화면을 칠하기 전에) 지금 크기로 콜백을 한 번 더 부른다. 숫자가 그대로면 알리지 않는다.
  // (같은 box로 observe()만 다시 부르면 크롬은 아무 일도 하지 않는다.)
  const remeasure = () => {
    observer.unobserve(el)
    observe()
  }

  function onDprChange() {
    if (stopped) return
    watchDpr()
    remeasure()
  }

  // 한 겹 더: 배율 조건을 모르는 브라우저를 위해, 창 크기가 바뀔 때도 배율을 확인한다
  const onWindowResize = () => {
    if (currentDpr() !== watchedDpr) onDprChange()
  }

  watchDpr()
  win.addEventListener('resize', onWindowResize)
  observe()

  return () => {
    if (stopped) return
    stopped = true
    observer.disconnect()
    media?.removeEventListener?.('change', onDprChange)
    media = null
    win.removeEventListener('resize', onWindowResize)
  }
}

/**
 * 캔버스의 바탕 크기를 size에 맞춘다. 바뀌면 캔버스 내용이 지워지므로, true가 돌아오면 부른 쪽이
 * 같은 호출 안에서 다시 칠해야 한다.
 * setCssSize: true면 화면에 보이는 크기(CSS)도 맞춘다: 정확한 크기이거나 줄인 크기면 상자를 꽉 채우고(100%),
 * 어림값이면 "바탕 ÷ 배율" px로 넣어 브라우저가 그림을 늘이지 않게 한다.
 * @param {HTMLCanvasElement} canvas
 * @param {DeviceSize} size observeDeviceSize가 알려 준 크기
 * @param {{ setCssSize?: boolean }} [options]
 * @returns {boolean} 바탕 크기가 바뀌었으면 true
 */
export function applyCanvasSize(canvas, size, { setCssSize = false } = {}) {
  const width = Math.max(1, Math.round(size.deviceWidth) || 0)
  const height = Math.max(1, Math.round(size.deviceHeight) || 0)
  let changed = false
  // 같은 값이라도 다시 넣으면 내용이 지워진다. 다를 때만 넣는다.
  if (canvas.width !== width) {
    canvas.width = width
    changed = true
  }
  if (canvas.height !== height) {
    canvas.height = height
    changed = true
  }
  if (setCssSize && canvas.style) {
    const fill = size.exact || size.capped
    canvas.style.width = fill ? '100%' : `${width / size.dpr}px`
    canvas.style.height = fill ? '100%' : `${height / size.dpr}px`
  }
  return changed
}
