// 도구와 펜 설정의 규칙 (docs/board-design.md 8.5, 9장 "도구 바로가기").
//
// 여기는 계산만 한다. 지금 값을 받아 새 값을 돌려주고, 바뀐 것이 없으면 받은 객체를 그대로 돌려준다
// (화면 쪽이 "같은 객체면 다시 그리지 않는다"로 쓰기 때문이다).
// 바로가기 목록(굵기 3, 색 3, 선 모양 2)은 설정 창에서 고른 값만 맨 앞으로 온다. 막대 안에서 누른 값은 순서를 바꾸지 않는다.
import { OBJECTS } from '../config.js'

export const TOOLS = Object.freeze(['pen', 'highlighter', 'eraser', 'move', 'text', 'memo'])
/** 물건(텍스트·메모)을 하나 놓으면 돌아가는 "그 전 도구"가 될 수 있는 도구들 (15.5) */
export const BASE_TOOLS = Object.freeze(['pen', 'highlighter', 'eraser', 'move'])
/** 물건을 만드는 도구 = 물건의 종류 */
export const OBJECT_TOOLS = Object.freeze(['text', 'memo'])
export const PEN_KINDS = Object.freeze(['pen', 'highlighter'])
/** 다음에 만들 물건의 처음 모양 */
export const DEFAULT_OBJECT_STYLE = Object.freeze({
  text: Object.freeze({ color: OBJECTS.textDefaultColor, size: OBJECTS.textDefaultSize }),
  memo: Object.freeze({ color: OBJECTS.memoDefaultColor }),
})
/** 저장 형식의 굵기 상한(4095 gu)을 넘지 않는 가장 큰 굵기 (bu) */
export const MAX_PEN_WIDTH_BU = 127
/** 바로가기 목록의 길이 */
export const FAVORITE_SIZES = Object.freeze({ widths: 3, colors: 3, dashes: 2 })

const COLOR = /^#[0-9a-fA-F]{6}$/

/**
 * 펜 굵기로 쓸 수 있는 값인가 (0보다 크고 127 bu 이하. 목록에 없는 굵기도 된다).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidWidth(value) {
  return typeof value === 'number' && value > 0 && value <= MAX_PEN_WIDTH_BU
}

/**
 * 펜 색으로 쓸 수 있는 값인가 ('#RRGGBB'. 직접 고른 색도 된다).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidColor(value) {
  return typeof value === 'string' && COLOR.test(value)
}

/**
 * 선 모양으로 쓸 수 있는 값인가 (0 실선, 1 점선, 2 파선).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidDash(value) {
  return value === 0 || value === 1 || value === 2
}

/**
 * 펜 설정 조각에서 쓸 수 있는 칸만 남긴다. 색은 대문자로 맞춘다(바로가기에서 같은 색을 두 번 넣지 않게).
 * @param {unknown} patch { width?, color?, dash? }
 * @returns {{ width?: number, color?: string, dash?: 0 | 1 | 2 }}
 */
export function cleanPenPatch(patch) {
  const out = {}
  if (patch === null || typeof patch !== 'object') return out
  if (isValidWidth(patch.width)) out.width = patch.width
  if (isValidColor(patch.color)) out.color = patch.color.toUpperCase()
  if (isValidDash(patch.dash)) out.dash = patch.dash
  return out
}

/**
 * 값을 목록 맨 앞으로 옮긴다. 이미 있으면 자리만 옮기고, 없으면 맨 앞에 넣고 마지막 것을 뺀다. 길이는 그대로다.
 * @template T
 * @param {ReadonlyArray<T>} list
 * @param {T} value
 * @returns {ReadonlyArray<T>} 달라진 것이 없으면 받은 목록 그대로
 */
export function promoteValue(list, value) {
  if (list[0] === value) return list
  const rest = list.filter((item) => item !== value)
  const next = [value, ...rest].slice(0, list.length)
  return Object.freeze(next)
}

/**
 * 펜 설정을 고친다 (setPenOption의 계산 부분).
 * @param {{ pen: object, highlighter: object }} pens
 * @param {{ pen: object, highlighter: object }} favorites
 * @param {'pen' | 'highlighter'} kind
 * @param {unknown} patch { width?, color?, dash? }. 쓸 수 없는 값이 든 칸은 무시한다
 * @param {boolean} promote true면 고친 값을 바로가기 맨 앞으로 옮긴다 (설정 창에서 골랐을 때)
 * @returns {{ pens: object, favorites: object }} 바뀌지 않은 쪽은 받은 객체 그대로
 */
export function applyPenOption(pens, favorites, kind, patch, promote) {
  const clean = cleanPenPatch(patch)
  const pen = pens[kind]
  let nextPens = pens
  if (Object.keys(clean).some((key) => pen[key] !== clean[key])) {
    nextPens = Object.freeze({ ...pens, [kind]: Object.freeze({ ...pen, ...clean }) })
  }
  let nextFavorites = favorites
  if (promote) {
    const fav = favorites[kind]
    const widths = 'width' in clean ? promoteValue(fav.widths, clean.width) : fav.widths
    const colors = 'color' in clean ? promoteValue(fav.colors, clean.color) : fav.colors
    const dashes = 'dash' in clean ? promoteValue(fav.dashes, clean.dash) : fav.dashes
    if (widths !== fav.widths || colors !== fav.colors || dashes !== fav.dashes) {
      nextFavorites = Object.freeze({ ...favorites, [kind]: Object.freeze({ widths, colors, dashes }) })
    }
  }
  return { pens: nextPens, favorites: nextFavorites }
}

/**
 * 텍스트 글자 크기로 쓸 수 있는 값인가 (10~400 정수. 저장 형식의 범위와 같다).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidTextSize(value) {
  return Number.isInteger(value) && value >= 10 && value <= 400
}

/**
 * 물건 모양 조각에서 쓸 수 있는 칸만 남긴다. 텍스트: { color?, size? }, 메모: { color? }. 색은 대문자로.
 * @param {'text' | 'memo'} kind
 * @param {unknown} patch
 * @returns {{ color?: string, size?: number }}
 */
export function cleanObjectStylePatch(kind, patch) {
  const out = {}
  if (patch === null || typeof patch !== 'object') return out
  if (isValidColor(patch.color)) out.color = patch.color.toUpperCase()
  if (kind === 'text' && isValidTextSize(patch.size)) out.size = patch.size
  return out
}

/**
 * 다음에 만들 물건의 모양을 고친다 (setObjectStyle의 계산 부분).
 * @param {{ text: object, memo: object }} style
 * @param {'text' | 'memo'} kind
 * @param {unknown} patch
 * @returns {{ text: object, memo: object }} 바뀐 것이 없으면 받은 객체 그대로
 */
export function applyObjectStyle(style, kind, patch) {
  const clean = cleanObjectStylePatch(kind, patch)
  const now = style[kind]
  if (!Object.keys(clean).some((key) => now[key] !== clean[key])) return style
  return Object.freeze({ ...style, [kind]: Object.freeze({ ...now, ...clean }) })
}
