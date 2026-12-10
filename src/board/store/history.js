// 되돌리기 / 다시하기 기록 (docs/board-design.md 4.6).
//
// 캔버스(자료 + 페이지)마다, 사용자마다 하나씩 만든다. 자기가 한 일만 담는다.
// 기록 한 칸(entry)은 JSON으로 옮길 수 있는 평범한 자료이고, 이 파일은 칸의 내용을 절대 바꾸지 않는다.
//   { type: 'ink', ops: [{ layer: ref, add: { 선 ID: 글자열 }, remove: { 선 ID: 글자열 } }] }
//   { type: 'rotate', page: ref, from, to }
// 선은 한 번 만들면 바뀌지 않고 ID도 그대로이므로, 되돌리기는 "반대로 한 번 더 쓰기"면 충분하다(병합이 필요 없다).
import { HISTORY_LIMIT } from '../config.js'

/** @typedef {{ layer: object, add?: Object<string, string>, remove?: Object<string, string> }} InkOp */
/** @typedef {{ type: 'ink', ops: InkOp[] } | { type: 'rotate', page: object, from: number, to: number }} HistoryEntry */

function isObject(value) {
  return value !== null && typeof value === 'object'
}

// 오류 문구에 값을 안전하게 넣는다
function show(value) {
  return typeof value === 'string' || typeof value === 'number' ? JSON.stringify(value) : typeof value
}

function isIdMap(value) {
  return value === undefined || value === null || (isObject(value) && !Array.isArray(value))
}

function hasKeys(map) {
  return isObject(map) && Object.keys(map).length > 0
}

// 칸의 모양을 본다. 틀리면 오류 (되돌리기를 누를 때가 아니라 넣을 때 드러나게)
function checkEntry(entry, where) {
  if (!isObject(entry)) throw new TypeError(`${where}: 기록 칸은 객체여야 합니다`)
  if (entry.type === 'ink') {
    if (!Array.isArray(entry.ops)) throw new TypeError(`${where}: ink 칸에는 ops 배열이 있어야 합니다`)
    for (let i = 0; i < entry.ops.length; i++) {
      const op = entry.ops[i]
      if (!isObject(op) || !isObject(op.layer)) {
        throw new TypeError(`${where}: ops[${i}]은(는) { layer: ref, add, remove } 모양이어야 합니다`)
      }
      if (!isIdMap(op.add) || !isIdMap(op.remove)) {
        throw new TypeError(`${where}: ops[${i}]의 add와 remove는 { 선 ID: 글자열 } 객체여야 합니다`)
      }
    }
  } else if (entry.type === 'rotate') {
    if (!isObject(entry.page)) throw new TypeError(`${where}: rotate 칸에는 page(ref)가 있어야 합니다`)
  } else {
    throw new Error(`${where}: 모르는 기록 종류입니다 (${show(entry.type)})`)
  }
}

// 아무 일도 하지 않는 칸인가 (되돌리기를 눌러도 달라지는 것이 없는 칸은 넣지 않는다)
function isEmptyEntry(entry) {
  if (entry.type === 'ink') return !entry.ops.some((op) => hasKeys(op.add) || hasKeys(op.remove))
  return entry.from === entry.to
}

/** 되돌리기·다시하기 목록. 칸을 적용하는 일(저장소에 쓰기)은 부른 쪽이 한다. */
export class History {
  /**
   * @param {Object} [options]
   * @param {number} [options.limit] 되돌릴 수 있는 칸 수 (기본 HISTORY_LIMIT). 넘치면 가장 오래된 칸을 버린다
   */
  constructor({ limit = HISTORY_LIMIT } = {}) {
    if (!(Number.isInteger(limit) && limit >= 1)) {
      throw new RangeError(`History: limit은 1 이상의 정수여야 합니다 (받은 값: ${show(limit)})`)
    }
    this._limit = limit
    this._undo = [] // 맨 뒤가 가장 최근에 한 일
    this._redo = [] // 맨 뒤가 가장 최근에 되돌린 일
  }

  /**
   * 새로 한 일을 넣는다. 다시하기 목록은 비운다.
   * @param {HistoryEntry} entry
   * @returns {boolean} 넣었으면 true. 빈 칸(더한 것도 지운 것도 없음, 회전이 그대로)은 넣지 않고 false (이때는 다시하기 목록도 그대로)
   * @throws {Error} 칸의 모양이 틀리거나 모르는 종류일 때
   */
  push(entry) {
    checkEntry(entry, 'History.push')
    if (isEmptyEntry(entry)) return false
    this._redo.length = 0
    this._undo.push(entry)
    while (this._undo.length > this._limit) this._undo.shift()
    return true
  }

  /**
   * 가장 최근에 한 일을 꺼내 다시하기 목록으로 옮긴다.
   * @returns {HistoryEntry | null} 넣었던 그 객체 그대로. 부른 쪽이 invertEntry(entry)를 적용한다. 없으면 null
   */
  undo() {
    if (this._undo.length === 0) return null
    const entry = this._undo.pop()
    this._redo.push(entry)
    return entry
  }

  /**
   * 가장 최근에 되돌린 일을 꺼내 되돌리기 목록으로 옮긴다.
   * @returns {HistoryEntry | null} 넣었던 그 객체 그대로. 부른 쪽이 그대로 적용한다. 없으면 null
   */
  redo() {
    if (this._redo.length === 0) return null
    const entry = this._redo.pop()
    this._undo.push(entry)
    return entry
  }

  /**
   * 그 칸을 두 목록에서 뺀다 (3번: 서버가 거절한 쓰기).
   * @param {HistoryEntry} entry push에 넣었던 그 객체
   * @returns {boolean} 뺀 것이 있으면 true
   */
  drop(entry) {
    const before = this._undo.length + this._redo.length
    this._undo = this._undo.filter((item) => item !== entry)
    this._redo = this._redo.filter((item) => item !== entry)
    return this._undo.length + this._redo.length < before
  }

  /** 두 목록을 모두 비운다. */
  clear() {
    this._undo.length = 0
    this._redo.length = 0
  }

  /** @returns {boolean} 되돌릴 것이 있는가 */
  get canUndo() {
    return this._undo.length > 0
  }

  /** @returns {boolean} 다시 할 것이 있는가 */
  get canRedo() {
    return this._redo.length > 0
  }
}

/**
 * 칸을 반대로 뒤집는다 (되돌릴 때 적용할 것). 받은 칸은 바꾸지 않고 새 객체를 돌려준다.
 * ink: 칸마다 add ↔ remove, 칸 순서도 뒤집는다. rotate: from ↔ to. 두 번 뒤집으면 처음과 같다.
 * @param {HistoryEntry} entry
 * @returns {HistoryEntry}
 * @throws {Error} 모르는 종류이거나 모양이 틀릴 때
 */
export function invertEntry(entry) {
  checkEntry(entry, 'invertEntry')
  if (entry.type === 'rotate') return { ...entry, from: entry.to, to: entry.from }
  const ops = []
  for (let i = entry.ops.length - 1; i >= 0; i--) {
    const op = entry.ops[i]
    // add나 remove가 아예 없는 칸은 뒤집어도 그 자리가 없게 둔다 (두 번 뒤집으면 처음과 똑같아지도록)
    const { add, remove, ...rest } = op
    const inverted = { ...rest }
    if ('remove' in op) inverted.add = isObject(remove) ? { ...remove } : remove
    if ('add' in op) inverted.remove = isObject(add) ? { ...add } : add
    ops.push(inverted)
  }
  return { ...entry, ops }
}

/**
 * ink 칸을 store.apply에 넣을 모양으로 바꾼다 (층을 가리키는 값 ref → Layer).
 * @param {HistoryEntry} entry type이 'ink'인 칸 (되돌릴 때는 invertEntry를 거친 것)
 * @param {{ layer: (ref: object) => object }} store
 * @returns {Array<{ layer: object, add: Object<string, string>, remove: Object<string, string> }>}
 * @throws {Error} ink 칸이 아닐 때 (회전은 부른 쪽이 store.props로 따로 적용한다)
 */
export function entryToOps(entry, store) {
  checkEntry(entry, 'entryToOps')
  if (entry.type !== 'ink') throw new Error(`entryToOps: ink 칸만 바꿀 수 있습니다 (받은 종류: ${show(entry.type)})`)
  if (!isObject(store) || typeof store.layer !== 'function') {
    throw new TypeError('entryToOps: 저장소(store)를 넣어야 합니다')
  }
  return entry.ops.map((op) => ({ layer: store.layer(op.layer), add: op.add ?? {}, remove: op.remove ?? {} }))
}
