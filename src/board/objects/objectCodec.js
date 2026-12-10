// 판 위의 "물건"(텍스트·메모·그림)을 저장하는 글자열 (docs/board-design.md 15.2, 그림은 25장).
//
// 물건은 선과 같은 층에 `ID → 글자열`로 들어간다. 선의 글자열은 '1'로 시작하고, 물건은 'O'로 시작한다.
//   텍스트: 'O1' + {"k":"t","x":정수,"y":정수,"w":정수,"c":"#RRGGBB","s":정수,"t":"글자"}
//   메모  : 'O1' + {"k":"m","x":정수,"y":정수,"w":정수,"h":정수,"c":"#RRGGBB","t":"글자"}
//   그림  : 'O1' + {"k":"i","x":정수,"y":정수,"w":정수,"h":정수,"r":90|180|270,"f":"배포 번호/파일 번호","b":바이트}  (r은 돌렸을 때만)
//     그림은 꼭 'O1{"k":"i",'로 시작해야 한다: 보안 규칙이 이 첫머리로 "그림은 방 주인만"을 지킨다(다른 순서로 쓴 것은 읽지 않는다)
// 읽는 쪽은 모르는 키를 무시한다(나중에 칸을 더해도 옛 앱이 깨지지 않게). 아는 키의 값이 틀리면 읽지 못한 것으로 친다.
// 이 파일은 순수 모듈이다 (DOM을 건드리지 않는다).
import { BOARD_W, BOARD_H, OBJECTS, MAX_OBJECT_CHARS } from '../config.js'
import { parseFileRef } from '../../lib/bookFiles.js'

const PREFIX = 'O1'
const IMAGE_HEAD = 'O1{"k":"i",'
const COLOR = /^#[0-9A-F]{6}$/
/** 글자 크기의 범위 (bu) */
export const TEXT_SIZE_MIN = 10
export const TEXT_SIZE_MAX = 400

/**
 * @typedef {Object} SceneObject  읽은 물건 (얼린 객체)
 * @property {string} id
 * @property {'text' | 'memo' | 'image'} type
 * @property {number} x  왼쪽 위 (bu 정수)
 * @property {number} y
 * @property {number} w  폭 (bu 정수). 텍스트는 이 폭에서 줄을 바꾼다
 * @property {number} [h] 메모만: 높이 (bu 정수). 글이 넘치면 그리는 높이는 더 커진다
 * @property {0 | 90 | 180 | 270} [rot] 그림만: 시계 방향 회전. w·h는 돌린 뒤 화면에 보이는 크기다
 * @property {string} [file] 그림만: 파일 자리 "배포 번호/파일 번호" (lib/bookFiles.js)
 * @property {number} [bytes] 그림만: 파일 바이트 수
 * @property {string} color '#RRGGBB'. 텍스트는 글자색, 메모는 바탕색 (그림에는 없다)
 * @property {number} [size] 텍스트만: 글자 크기 (bu 정수, 10~400)
 * @property {string} text
 * @property {string} data 저장된 글자열 그대로
 */

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max

/**
 * 물건의 글자열인가 ('O'로 시작한다). 선을 모으는 쪽은 이런 글자열을 건너뛴다.
 * @param {unknown} data
 * @returns {boolean}
 */
export function isObjectData(data) {
  return typeof data === 'string' && data.charCodeAt(0) === 79 // 'O'
}

/**
 * 저장된 글자열을 물건으로 푼다. 읽지 못하면(모르는 버전, 틀린 값, 너무 긺) 오류 없이 null.
 * @param {string} id
 * @param {string} data
 * @returns {SceneObject | null}
 */
export function objectFromData(id, data) {
  if (typeof id !== 'string' || id === '') return null
  if (typeof data !== 'string' || data.length > MAX_OBJECT_CHARS || !data.startsWith(PREFIX)) return null
  let raw
  try {
    raw = JSON.parse(data.slice(PREFIX.length))
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { k, x, y, w, c, t } = raw
  if (!isInt(x, 0, BOARD_W) || !isInt(y, 0, BOARD_H) || !isInt(w, 1, BOARD_W)) return null
  if (k === 'i') {
    const rot = raw.r ?? 0
    if (!data.startsWith(IMAGE_HEAD) || !isInt(raw.h, 1, BOARD_H) || ![0, 90, 180, 270].includes(rot)) return null
    if (!parseFileRef(raw.f) || !isInt(raw.b, 1, OBJECTS.imageMaxBytes)) return null
    return Object.freeze({ id, type: 'image', x, y, w, h: raw.h, rot, file: raw.f, bytes: raw.b, data })
  }
  if (typeof c !== 'string' || !COLOR.test(c) || typeof t !== 'string') return null
  if (t.length > OBJECTS.maxTextChars) return null
  if (k === 't') {
    if (t.length === 0 || !isInt(raw.s, TEXT_SIZE_MIN, TEXT_SIZE_MAX)) return null
    return Object.freeze({ id, type: 'text', x, y, w, color: c, size: raw.s, text: t, data })
  }
  if (k === 'm') {
    if (!isInt(raw.h, 1, BOARD_H)) return null
    return Object.freeze({ id, type: 'memo', x, y, w, h: raw.h, color: c, text: t, data })
  }
  return null
}

/**
 * 물건을 저장할 글자열로. 좌표·크기는 정수로 반올림하고 색은 대문자로 맞춘다.
 * @param {{ type: 'text' | 'memo' | 'image', x: number, y: number, w: number, h?: number, color?: string, size?: number, text?: string, rot?: number, file?: string, bytes?: number }} obj
 * @returns {string}
 * @throws {RangeError} 맞춰도 읽을 수 없는 값일 때 (빈 텍스트, 판 밖, 글자 수 초과 등)
 */
export function encodeObject(obj) {
  if (obj?.type === 'image') {
    const body = { k: 'i', x: Math.round(obj.x), y: Math.round(obj.y), w: Math.round(obj.w), h: Math.round(obj.h), ...(obj.rot ? { r: obj.rot } : null), f: obj.file, b: obj.bytes }
    const data = PREFIX + JSON.stringify(body)
    if (!objectFromData('check', data)) throw new RangeError(`encodeObject: 저장할 수 없는 그림입니다 (${data.slice(0, 80)})`)
    return data
  }
  if (obj?.type !== 'memo' && obj?.type !== 'text') throw new RangeError(`encodeObject: 모르는 종류입니다 (${String(obj?.type)})`)
  const color = typeof obj.color === 'string' ? obj.color.toUpperCase() : obj.color
  const [x, y, w] = [Math.round(obj.x), Math.round(obj.y), Math.round(obj.w)]
  // 키 순서를 늘 같게 둔다 (같은 물건이면 같은 글자열 → 저장소가 "바뀐 것 없음"으로 건너뛴다)
  const body =
    obj.type === 'memo'
      ? { k: 'm', x, y, w, h: Math.round(obj.h), c: color, t: obj.text }
      : { k: 't', x, y, w, c: color, s: Math.round(obj.size), t: obj.text }
  const data = PREFIX + JSON.stringify(body)
  // 읽는 쪽과 같은 규칙으로 확인한다: 쓴 것을 내가 못 읽는 일이 없게
  if (!objectFromData('check', data)) throw new RangeError(`encodeObject: 저장할 수 없는 값입니다 (${data.slice(0, 80)})`)
  return data
}

/**
 * 편집 창의 글을 저장할 수 있는 모양으로 다듬는다.
 * 줄바꿈은 \n 하나로, 탭은 띄어쓰기로(캔버스는 탭을 한 칸으로 그린다), 줄바꿈 말고 보이지 않는 제어 문자는 빼고, 짝 없는 서로게이트는 �로 바꾸고, 글자 수 상한에서 자른다.
 * (그래서 JSON으로 바꿔도 MAX_OBJECT_CHARS를 넘지 않는다: 한 글자가 많아야 2글자가 된다.)
 * @param {unknown} text
 * @param {number} [max] 글자 수 상한 (기본 OBJECTS.maxTextChars)
 * @returns {string}
 */
export function cleanObjectText(text, max = OBJECTS.maxTextChars) {
  if (typeof text !== 'string') return ''
  let out = text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�')
  if (out.length > max) {
    out = out.slice(0, max)
    // 이모지 같은 두 칸짜리 글자의 가운데에서 자르지 않는다
    const last = out.charCodeAt(out.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1)
  }
  return out
}
