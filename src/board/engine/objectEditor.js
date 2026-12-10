// 물건의 글을 고치는 편집 창 (docs/board-design.md 15.6).
//
// 화면(React)이 오버레이 안에 하나 만들어 두는 <textarea data-object-editor>를 엔진이 직접 다룬다.
// 오버레이가 판과 함께 확대되므로 자리·크기·글꼴은 bu 숫자를 그대로 px로 넣는다.
//   - 연다: 펜을 뗀 그 이벤트 안에서 부른다(사용자 동작 안이라야 태블릿 화면 키보드가 뜬다).
//   - 끝낸다: 포커스가 빠질 때(blur), Escape, Ctrl+Enter. Enter는 줄바꿈이다.
//   - 한글 입력(IME) 조합 중에는 끝내지 않는다. 조합 중에 포커스가 빠지면 compositionend 뒤에(늦어도 0.3초 뒤에) 끝낸다.
// 엔진이 스스로 끝낼 때(페이지 넘김·되돌리기·판을 건드림)는 지금 창에 있는 글 그대로 바로 끝낸다.
import { OBJECTS } from '../config.js'
import { objectFont } from '../objects/objectLayout.js'

const BLUR_WAIT_MS = 300 // 조합 중에 포커스가 빠졌는데 compositionend가 오지 않을 때 기다리는 시간

/**
 * 편집 창을 다루는 도구를 만든다.
 * @param {Object} options
 * @param {HTMLTextAreaElement} options.el
 * @param {() => void} options.onFinish 사용자가 편집을 끝냈다 (blur, Escape, Ctrl+Enter). 엔진이 글을 읽고 close()를 부른다
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimer]
 * @param {(id: unknown) => void} [options.clearTimer]
 * @returns {{ open: Function, restyle: Function, value: () => string, close: () => void, readonly isOpen: boolean, destroy: () => void }}
 */
export function createObjectEditor({ el, onFinish, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id) }) {
  let isOpen = false
  let composing = false
  let waiting = false // 조합 중에 포커스가 빠져 끝내기를 기다리는 중
  let timer = null
  let heightOf = () => 0
  let minHeight = 0

  function stopWaiting() {
    waiting = false
    if (timer !== null) clearTimer(timer)
    timer = null
  }

  function requestFinish() {
    if (!isOpen) return
    stopWaiting()
    onFinish()
  }

  // 글에 맞춰 창의 높이를 바꾼다. 캔버스와 같은 배치 규칙으로 재고, 창 안에서 넘치면(글꼴 차이) 창의 높이를 따른다
  function fitHeight() {
    const h = Math.max(minHeight, heightOf(el.value))
    el.style.height = `${h}px`
    const scroll = el.scrollHeight
    if (typeof scroll === 'number' && scroll > h + 1) el.style.height = `${scroll}px`
  }

  const listeners = {
    input: () => {
      if (!isOpen) return
      // 붙여 넣은 탭은 띄어쓰기로 바꾼다 (편집 창은 탭을 8칸으로, 캔버스는 1칸으로 그려서 마친 뒤 모양이 달라진다)
      if (!composing && typeof el.value === 'string' && el.value.includes('\t')) {
        const at = el.selectionStart
        el.value = el.value.replace(/\t/g, ' ')
        if (typeof at === 'number' && typeof el.setSelectionRange === 'function') el.setSelectionRange(at, at)
      }
      fitHeight()
    },
    blur: () => {
      if (!isOpen) return
      if (!composing) {
        requestFinish()
        return
      }
      waiting = true
      if (timer === null) timer = setTimer(requestFinish, BLUR_WAIT_MS)
    },
    compositionstart: () => {
      composing = true
    },
    compositionend: () => {
      composing = false
      if (waiting) requestFinish()
    },
    keydown: (e) => {
      if (!isOpen || e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault()
        requestFinish()
      }
    },
  }
  for (const [type, fn] of Object.entries(listeners)) el.addEventListener(type, fn)

  // 물건의 모양을 창에 옮긴다
  function applyStyle(draft) {
    const memo = draft.type === 'memo'
    const fontPx = memo ? OBJECTS.memoFontSize : draft.size
    const padding = memo ? OBJECTS.memoPadding : 0
    const s = el.style
    s.position = 'absolute'
    s.left = `${draft.x}px`
    s.top = `${draft.y}px`
    s.width = `${draft.w}px`
    s.margin = '0'
    s.border = '0'
    s.padding = `${padding}px`
    s.boxSizing = 'border-box'
    s.font = objectFont(fontPx)
    s.lineHeight = `${fontPx * OBJECTS.lineHeight}px`
    s.letterSpacing = 'normal'
    s.textAlign = 'left'
    // 캔버스와 같은 줄 바꾸기: 띄어쓰기에서, 띄어쓰기가 없는 긴 낱말은 글자 사이에서
    s.whiteSpace = 'pre-wrap'
    s.wordBreak = 'keep-all'
    s.overflowWrap = 'anywhere'
    s.overflow = 'hidden'
    s.resize = 'none'
    // 안드로이드 크롬이 글자를 저절로 키우지 않게 (캔버스 글자와 크기가 달라진다)
    s.textSizeAdjust = 'none'
    s.webkitTextSizeAdjust = 'none'
    s.color = memo ? OBJECTS.memoTextColor : draft.color
    s.background = memo ? draft.color : 'transparent'
    s.borderRadius = memo ? `${OBJECTS.memoRadius}px` : '0'
    s.pointerEvents = 'auto'
    minHeight = memo ? draft.h : 0
    fitHeight()
  }

  function close() {
    if (!isOpen) return
    isOpen = false
    stopWaiting()
    composing = false
    el.blur()
    el.style.display = 'none'
    el.value = ''
  }

  return {
    /**
     * 창을 열고 포커스를 준다.
     * @param {{ type: 'text' | 'memo', x: number, y: number, w: number, h?: number, color: string, size?: number, text: string }} draft
     * @param {(text: string) => number} measureHeight 글 → 그리는 높이 (bu)
     */
    open(draft, measureHeight) {
      stopWaiting()
      composing = false
      isOpen = true
      heightOf = measureHeight
      el.maxLength = OBJECTS.maxTextChars
      el.value = draft.text
      el.style.display = 'block'
      applyStyle(draft)
      el.focus({ preventScroll: true })
      const end = el.value.length
      el.setSelectionRange?.(end, end)
    },
    /**
     * 열린 채로 모양(색·크기)을 바꾼다.
     * @param {object} draft
     * @param {(text: string) => number} measureHeight
     */
    restyle(draft, measureHeight) {
      if (!isOpen) return
      heightOf = measureHeight
      applyStyle(draft)
    },
    /** @returns {string} 지금 창의 글 (조합 중인 글자 포함) */
    value: () => String(el.value ?? ''),
    /** 창을 닫는다 (포커스를 빼고 숨긴다). 닫으면서 생기는 blur는 끝내기로 치지 않는다 */
    close,
    get isOpen() {
      return isOpen
    },
    destroy() {
      close()
      for (const [type, fn] of Object.entries(listeners)) el.removeEventListener(type, fn)
    },
  }
}
