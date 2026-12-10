// 도구 설정과 화면 설정을 브라우저에 적어 두고 다시 읽는 곳 (docs/board-design.md 8.5).
//
//   도구, 펜 종류, 굵기·색·선 모양, 바로가기, 물건 모양 → sessionStorage (탭마다 따로)
//   툴바 위치, 바로가기 막대 보이기·접기, 필압 반영, 손가락으로 쓰기 → localStorage (기기마다)
//
// 읽은 값은 믿지 않는다: 모양이 틀린 칸은 처음 값으로 되돌린다. 목록에 없는 굵기와 직접 고른 색은 그대로 둔다.
// 저장소가 없거나(시크릿 모드 등) 오류를 내도 판서 화면은 그대로 돌아가야 하므로, 여기의 함수는 오류를 던지지 않는다.
import { STORAGE_PREFIX, DEFAULT_PENS, DEFAULT_FAVORITES } from '../config.js'
import { BASE_TOOLS, PEN_KINDS, FAVORITE_SIZES, DEFAULT_OBJECT_STYLE, isValidWidth, isValidColor, isValidDash, isValidTextSize } from './toolState.js'

export const TOOLS_KEY = `${STORAGE_PREFIX}tools`
export const SETTINGS_KEY = `${STORAGE_PREFIX}settings`
export const TOOLBAR_POSITIONS = Object.freeze(['right', 'left', 'bottom'])
/** 손가락으로 쓰기: 자동(펜이 없어 보이는 기기만) / 켜기 / 끄기 */
export const FINGER_DRAWS = Object.freeze(['auto', 'on', 'off'])
/** 화면의 짧은 변이 이보다 작으면(CSS px) 펜이 없는 기기(휴대폰)로 본다 */
export const PENLESS_SCREEN_PX = 600
export const DEFAULT_SETTINGS = Object.freeze({
  shortcutBar: true,
  shortcutBarFolded: false,
  toolbarPosition: 'right',
  pressure: false, // 필압 반영은 기본으로 끈다 (2026-12-01 사용자 결정: 태블릿에서 써 보고 끄는 쪽이 낫다고 함)
  fingerDraws: 'auto', // 2026-12-05 사용자 결정: 펜이 없는 휴대폰에서는 손가락으로 쓴다
})

function readObject(storage, key) {
  try {
    const raw = storage?.getItem(key)
    if (typeof raw !== 'string') return null
    const value = JSON.parse(raw)
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

function write(storage, key, value) {
  try {
    storage?.setItem(key, JSON.stringify(value))
  } catch {
    // 저장 공간이 없거나 막혀 있다. 설정이 기억되지 않을 뿐이므로 조용히 넘어간다.
  }
}

const field = (obj, key) => (obj !== null && typeof obj === 'object' ? obj[key] : undefined)

function cleanPen(saved, fallback) {
  const width = field(saved, 'width')
  const color = field(saved, 'color')
  const dash = field(saved, 'dash')
  return Object.freeze({
    width: isValidWidth(width) ? width : fallback.width,
    color: isValidColor(color) ? color.toUpperCase() : fallback.color,
    dash: isValidDash(dash) ? dash : fallback.dash,
  })
}

// 길이가 맞고 모든 값이 올바르며 겹치는 값이 없는 목록만 받는다
function cleanList(saved, fallback, size, isValid, normalize = (v) => v) {
  if (!Array.isArray(saved) || saved.length !== size || !saved.every(isValid)) return Object.freeze([...fallback])
  const list = saved.map(normalize)
  return Object.freeze(new Set(list).size === size ? list : [...fallback])
}

function cleanFavorites(saved, fallback) {
  return Object.freeze({
    widths: cleanList(field(saved, 'widths'), fallback.widths, FAVORITE_SIZES.widths, isValidWidth),
    colors: cleanList(field(saved, 'colors'), fallback.colors, FAVORITE_SIZES.colors, isValidColor, (c) => c.toUpperCase()),
    dashes: cleanList(field(saved, 'dashes'), fallback.dashes, FAVORITE_SIZES.dashes, isValidDash),
  })
}

// 물건 모양: 틀린 칸만 처음 값으로
function cleanObjectStyle(saved) {
  const color = (kind) => {
    const value = field(field(saved, kind), 'color')
    return isValidColor(value) ? value.toUpperCase() : DEFAULT_OBJECT_STYLE[kind].color
  }
  const size = field(field(saved, 'text'), 'size')
  return Object.freeze({
    text: Object.freeze({ color: color('text'), size: isValidTextSize(size) ? size : DEFAULT_OBJECT_STYLE.text.size }),
    memo: Object.freeze({ color: color('memo') }),
  })
}

/**
 * 도구 설정을 읽는다. 적어 둔 것이 없거나 망가졌으면 처음 값(펜, 1.5 / #2E3542 / 실선 …)을 돌려준다.
 * @param {{ getItem: (key: string) => string | null } | null | undefined} storage sessionStorage
 * @returns {{ tool: string, penKind: string, pens: object, favorites: object, objectStyle: object }} 얼린 새 객체들
 */
export function loadToolState(storage) {
  const saved = readObject(storage, TOOLS_KEY)
  const pens = {}
  const favorites = {}
  for (const kind of PEN_KINDS) {
    pens[kind] = cleanPen(field(field(saved, 'pens'), kind), DEFAULT_PENS[kind])
    favorites[kind] = cleanFavorites(field(field(saved, 'favorites'), kind), DEFAULT_FAVORITES[kind])
  }
  // 텍스트·메모 도구는 물건 하나를 놓으면 끝나는 도구라 다시 열 때 이어 가지 않는다 (엔진도 그 전 도구를 적어 둔다)
  const tool = BASE_TOOLS.includes(field(saved, 'tool')) ? saved.tool : 'pen'
  let penKind = PEN_KINDS.includes(field(saved, 'penKind')) ? saved.penKind : 'pen'
  if (PEN_KINDS.includes(tool)) penKind = tool
  return { tool, penKind, pens: Object.freeze(pens), favorites: Object.freeze(favorites), objectStyle: cleanObjectStyle(field(saved, 'objectStyle')) }
}

/**
 * 도구 설정을 적어 둔다.
 * @param {{ setItem: (key: string, value: string) => void } | null | undefined} storage sessionStorage
 * @param {{ tool: string, penKind: string, pens: object, favorites: object, objectStyle?: object }} state
 */
export function saveToolState(storage, { tool, penKind, pens, favorites, objectStyle }) {
  write(storage, TOOLS_KEY, { tool, penKind, pens, favorites, objectStyle })
}

/**
 * 설정 한 칸에 넣을 수 있는 값인가.
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean} 모르는 칸이면 false
 */
export function isValidSetting(key, value) {
  if (key === 'toolbarPosition') return TOOLBAR_POSITIONS.includes(value)
  if (key === 'fingerDraws') return FINGER_DRAWS.includes(value)
  return Object.hasOwn(DEFAULT_SETTINGS, key) && typeof value === 'boolean'
}

/**
 * 화면 설정을 읽는다. 모양이 틀린 칸은 처음 값으로 둔다.
 * @param {{ getItem: (key: string) => string | null } | null | undefined} storage localStorage
 * @returns {{ shortcutBar: boolean, shortcutBarFolded: boolean, toolbarPosition: string, pressure: boolean, fingerDraws: string }} 얼린 새 객체
 */
export function loadSettings(storage) {
  const saved = readObject(storage, SETTINGS_KEY)
  const settings = { ...DEFAULT_SETTINGS }
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const value = field(saved, key)
    if (isValidSetting(key, value)) settings[key] = value
  }
  return Object.freeze(settings)
}

/**
 * 화면 설정을 적어 둔다.
 * @param {{ setItem: (key: string, value: string) => void } | null | undefined} storage localStorage
 * @param {object} settings
 */
export function saveSettings(storage, settings) {
  write(storage, SETTINGS_KEY, settings)
}

/**
 * "손가락으로 쓰기" 설정을 입력 장치의 값으로 바꾼다.
 * 자동은 휴대폰(화면의 짧은 변이 600 CSS px 미만)에서만 '펜을 볼 때까지'다. 태블릿·PC는 펜을 닿기 전의 손바닥이 선을 남기지 않게 끈다.
 * @param {string} setting 'auto' | 'on' | 'off' (모르는 값은 'auto')
 * @param {{ width?: number, height?: number } | null | undefined} screen 화면 크기 (CSS px, window.screen). 모르면 펜이 있는 기기로 본다
 * @returns {'off' | 'untilPen' | 'always'}
 */
export function fingerDrawsMode(setting, screen) {
  if (setting === 'on') return 'always'
  if (setting === 'off') return 'off'
  const w = Number(screen?.width)
  const h = Number(screen?.height)
  const short = Math.min(w, h)
  return Number.isFinite(short) && short > 0 && short < PENLESS_SCREEN_PX ? 'untilPen' : 'off'
}
