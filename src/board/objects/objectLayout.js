// 물건(텍스트·메모)의 글자 배치 (docs/board-design.md 15.3).
//
// 캔버스에 그리는 쪽과 편집 창이 같은 규칙을 쓴다: 사용자가 넣은 줄바꿈에서 바꾸고, 줄이 폭을 넘으면 넘기 직전의
// 띄어쓰기에서, 띄어쓰기가 없으면(한글 긴 낱말 등) 글자 사이에서 바꾼다.
// 글자 폭은 넘겨받은 measure(text, fontPx)로 잰다(브라우저에서는 캔버스, 시험에서는 가짜). 이 파일은 순수 모듈이다.
import { BOARD_W, BOARD_H, OBJECTS } from '../config.js'

/**
 * @typedef {Object} ObjectLayout
 * @property {ReadonlyArray<string>} lines  줄마다의 글자
 * @property {number} width   상자 폭 (bu) = obj.w
 * @property {number} height  그리는 높이 (bu). 텍스트 = 줄 수 × 줄 높이, 메모 = max(h, 여백 × 2 + 줄 수 × 줄 높이)
 * @property {number} fontPx  글자 크기 (bu)
 * @property {number} lineHeightPx 줄 높이 (bu)
 * @property {number} padding 안쪽 여백 (bu). 텍스트는 0
 */

/**
 * 캔버스·편집 창에 넣을 글꼴 글자열.
 * @param {number} fontPx
 * @returns {string}
 */
export function objectFont(fontPx) {
  return `${fontPx}px ${OBJECTS.fontFamily}`
}

const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff

// 글자 묶음(이모지+피부색, 국기, ZWJ로 이은 이모지 등)의 경계. 그 가운데에서 줄을 바꾸지 않으려고 쓴다
const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
function graphemeEnds(text) {
  if (!segmenter) return null
  const ends = []
  for (const { index, segment } of segmenter.segment(text)) ends.push(index + segment.length)
  return ends
}

// 한 문단(줄바꿈이 없는 글)을 폭 maxW 안에 들어가게 나눠 out에 넣는다
function wrapParagraph(out, par, maxW, fontPx, measure) {
  let rest = par
  while (rest.length > 0) {
    if (measure(rest, fontPx) <= maxW) {
      out.push(rest)
      return
    }
    // 들어가는 가장 긴 앞부분의 글자 수 (적어도 한 글자. 한 글자도 안 들어가면 한 글자씩 놓는다)
    let n = 1
    let lo = 2
    let hi = rest.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      if (measure(rest.slice(0, mid), fontPx) <= maxW) {
        n = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    // 글자 묶음의 가운데에서 자르지 않는다 (적어도 한 묶음은 놓는다)
    const ends = graphemeEnds(rest)
    if (ends) {
      let cut = ends[0]
      for (const end of ends) {
        if (end > n) break
        cut = end
      }
      n = cut
    } else if (isHighSurrogate(rest.charCodeAt(n - 1))) n = n > 1 ? n - 1 : 2
    // 넘기 직전의 띄어쓰기에서 바꾼다 (넘치는 첫 글자가 띄어쓰기여도 된다).
    // 이어진 띄어쓰기는 편집 창(pre-wrap)처럼 모두 줄 끝에 매달려 사라진다
    const found = rest.lastIndexOf(' ', n)
    let start = found
    while (start > 0 && rest[start - 1] === ' ') start -= 1
    let end = found
    while (end >= 0 && rest[end] === ' ') end += 1
    if (start > 0) {
      // 띄어쓰기 앞까지가 한 줄. 이어진 띄어쓰기는 줄 끝에 매달려 보이지 않는다
      out.push(rest.slice(0, start))
      rest = rest.slice(end)
    } else if (found >= 0 && end < rest.length) {
      // 문단이 띄어쓰기로 시작해 그 띄어쓰기만으로 줄이 넘친다: 편집 창처럼 띄어쓰기만 있는 줄을 두고 다음 줄로
      out.push(rest.slice(0, end))
      rest = rest.slice(end)
    } else {
      out.push(rest.slice(0, n))
      rest = rest.slice(n)
    }
  }
}

/**
 * 글을 폭에 맞춰 줄로 나눈다.
 * @param {string} text
 * @param {number} maxWidth 줄 폭 (bu)
 * @param {number} fontPx
 * @param {(text: string, fontPx: number) => number} measure 글자 폭 (bu)
 * @returns {string[]} 빈 글이면 [''] (편집 창처럼 빈 줄 하나)
 */
export function wrapText(text, maxWidth, fontPx, measure) {
  const out = []
  for (const par of String(text ?? '').split('\n')) {
    if (par === '') out.push('')
    else wrapParagraph(out, par, maxWidth, fontPx, measure)
  }
  return out
}

/**
 * 물건의 글자 배치를 계산한다.
 * @param {{ type: 'text' | 'memo', w: number, h?: number, size?: number, text: string }} obj
 * @param {(text: string, fontPx: number) => number} measure 글자 폭 (bu)
 * @returns {ObjectLayout}
 */
export function layoutObject(obj, measure) {
  if (obj.type === 'image') return { lines: [], width: obj.w, height: obj.h, fontPx: 0, lineHeightPx: 0, padding: 0 } // 그림은 글자가 없다 (25장)
  const memo = obj.type === 'memo'
  const fontPx = memo ? OBJECTS.memoFontSize : obj.size
  const padding = memo ? OBJECTS.memoPadding : 0
  const lineHeightPx = fontPx * OBJECTS.lineHeight
  const lines = wrapText(obj.text, obj.w - 2 * padding, fontPx, measure)
  const textHeight = lines.length * lineHeightPx
  const height = memo ? Math.max(obj.h, 2 * padding + textHeight) : textHeight
  return { lines, width: obj.w, height, fontPx, lineHeightPx, padding }
}

/**
 * 그리는 사각형 (bu).
 * @param {{ x: number, y: number }} obj
 * @param {ObjectLayout} layout
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function objectRect(obj, layout) {
  return { x: obj.x, y: obj.y, w: layout.width, h: layout.height }
}

/**
 * (x, y)를 덮는 맨 위의 물건 (ID가 가장 큰 것).
 * @param {ReadonlyArray<{ id: string }>} objects
 * @param {number} x bu
 * @param {number} y bu
 * @param {(obj: object) => { x: number, y: number, w: number, h: number }} rectOf 물건의 사각형 (bu)
 * @param {number} [pad] 사각형 둘레로 더 봐 주는 거리 (bu)
 * @returns {object | null}
 */
export function hitObject(objects, x, y, rectOf, pad = 0) {
  let best = null
  for (const obj of objects) {
    const r = rectOf(obj)
    if (x < r.x - pad || x > r.x + r.w + pad || y < r.y - pad || y > r.y + r.h + pad) continue
    if (!best || obj.id > best.id) best = obj
  }
  return best
}

/**
 * 물건이 판 밖으로 나가지 않게 자리를 옮긴다(정수로). 판보다 크면 왼쪽 위에 붙인다.
 * @template {{ x: number, y: number }} T
 * @param {T} obj
 * @param {ObjectLayout} layout
 * @returns {T} 옮길 필요가 없으면 받은 객체 그대로, 아니면 x·y만 바꾼 새 객체
 */
export function clampObjectToBoard(obj, layout) {
  const x = Math.min(Math.max(0, Math.round(obj.x)), Math.max(0, BOARD_W - Math.ceil(layout.width)))
  const y = Math.min(Math.max(0, Math.round(obj.y)), Math.max(0, BOARD_H - Math.ceil(layout.height)))
  return x === obj.x && y === obj.y ? obj : { ...obj, x, y }
}

/**
 * 배치를 기억해 두는 곳. 배치에 쓰이는 값(종류, 폭, 높이, 크기, 글)이 같으면 다시 계산하지 않는다
 * (옮기는 중에는 자리만 바뀌므로 다시 재지 않는다). 개수가 max를 넘으면 오래된 것부터 버린다.
 * @param {(text: string, fontPx: number) => number} measure
 * @param {number} [max]
 * @returns {{ get: (obj: object) => ObjectLayout, clear: () => void, readonly size: number }}
 */
export function createLayoutCache(measure, max = 256) {
  const map = new Map()
  const keyOf = (obj) => (obj.type === 'image' ? `i|${obj.w}|${obj.h}` : obj.type === 'memo' ? `m|${obj.w}|${obj.h}|${obj.text}` : `t|${obj.w}|${obj.size}|${obj.text}`)
  return {
    get(obj) {
      const key = keyOf(obj)
      let layout = map.get(key)
      if (layout) return layout
      const made = layoutObject(obj, measure)
      layout = Object.freeze({ ...made, lines: Object.freeze(made.lines) })
      if (map.size >= max) map.delete(map.keys().next().value)
      map.set(key, layout)
      return layout
    },
    clear: () => map.clear(),
    get size() {
      return map.size
    },
  }
}

/**
 * 캔버스 컨텍스트로 글자 폭을 재는 measure를 만든다 (브라우저용. 글꼴은 objectFont).
 * @param {{ font: string, measureText: (text: string) => { width: number } }} ctx
 * @returns {(text: string, fontPx: number) => number}
 */
export function canvasMeasure(ctx) {
  let lastPx = null
  return (text, fontPx) => {
    if (fontPx !== lastPx) {
      ctx.font = objectFont(fontPx)
      lastPx = fontPx
    }
    return ctx.measureText(text).width
  }
}
