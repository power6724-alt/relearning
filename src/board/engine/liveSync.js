// 함께보기와 필기 허용: 교사는 자기 자리를 내보내고, 학생은 그것을 따른다 (docs/board-design.md 16.6).
//
// doc('live')의 칸
//   at        교사가 보는 곳과 사각형 "m2/p003 x,y,w,h" (bu 정수)
//   follow    함께보기 true / false
//   allowInk  필기 허용 true / false
//   until     학생 쓰기가 허용되는 마지막 시각 (ms)
//
// 교사  자료·페이지가 바뀌면 바로 쓴다. 보기·화면 크기가 바뀌면 0.25초에 한 번 이하 + 멈춘 뒤 마지막 값.
//       함께보기가 꺼져 있어도 보기를 내보낸다(TV 화면이 언제나 따른다: 21.2). start() 전에는 아무것도 쓰지 않는다.
// 학생  함께보기가 켜져 있으면 자료·페이지·보기를 따른다. 자리 변화는 버리지 않고(쓰던 것은
//       엔진이 끝낸다), 보기 변화는 접촉·제스처가 끝날 때까지 미뤘다가 가장 나중 것을 적용한다.
//       함께보기가 꺼져 있으면 선생님 자리를 자료까지 아예 따르지 않는다(2026-12-14 사용자: "화면 공유를 끄는 순간
//       통제를 다 놓아준다". 전에는 자료를 직접 고르지 않은 학생은 선생님이 자료를 바꿀 때 끌려갔다).
//       들어올 때만 선생님이 있는 곳에서 시작한다(그 자료가 아직 목록에 없으면 올 때까지 기다렸다 간다).
// TV    아무것도 쓰지 않고, 함께보기와 상관없이 자료·쪽·보기를 언제나 따른다 (21.2).
// 모둠 판의 학생 (freeWhenOff, 22.2): 위와 같고, 함께보기("선생님 따라보기")가 꺼져 있으면 들어올 때도 첫 자료에서 시작한다.
//
// 이 파일은 "언제 무엇을 할지"만 정한다. 실제로 페이지를 바꾸고 보기를 놓는 일은 엔진(host)이 한다.
import { FOLLOW } from '../config.js'
import { pageKey } from './materials.js'

const AT = /^([A-Za-z][0-9A-Za-z]{0,7})\/p(\d{3}) (-?\d+),(-?\d+),(\d+),(\d+)$/
const noop = () => {}

/**
 * live.at 글자열을 읽는다.
 * @param {unknown} text
 * @returns {{ material: string, pageIndex: number, rect: { x: number, y: number, w: number, h: number } } | null}
 */
export function parseAt(text) {
  const m = typeof text === 'string' ? AT.exec(text) : null
  if (!m) return null
  const pageIndex = Number(m[2]) - 1
  const rect = { x: Number(m[3]), y: Number(m[4]), w: Number(m[5]), h: Number(m[6]) }
  if (pageIndex < 0 || !(rect.w > 0 && rect.h > 0)) return null
  return { material: m[1], pageIndex, rect }
}

/**
 * @param {string} material
 * @param {number} pageIndex
 * @param {{ x: number, y: number, w: number, h: number }} rect bu
 * @returns {string} live.at에 쓸 글자열
 */
export function formatAt(material, pageIndex, rect) {
  const int = (v) => Math.round(v) || 0 // -0을 0으로
  return `${material}/${pageKey(pageIndex)} ${int(rect.x)},${int(rect.y)},${Math.max(1, int(rect.w))},${Math.max(1, int(rect.h))}`
}

/**
 * @param {Object} options
 * @param {'teacher' | 'student' | 'tv'} options.role
 * @param {object} options.doc store.doc('live')
 * @param {() => number} options.now 서버 시각에 맞춘 지금 (store.now)
 * @param {(fn: () => void, ms: number) => unknown} options.setTimer
 * @param {(id: unknown) => void} options.clearTimer
 * @param {boolean} [options.freeWhenOff] 학생: 함께보기가 꺼져 있으면 들어올 때도 선생님 자리로 가지 않는다 (모둠 판, 22.2)
 * @param {object} options.host 엔진이 주는 것:
 *   position() → { material, pageIndex }, visibleRect() → bu 사각형 | null(아직 보기가 없음),
 *   hasMaterial(id), goTo(material, pageIndex) (쓰던 것을 끝내고 옮긴다), isBusy() (접촉·제스처 중인가),
 *   followView(rect), unfollowView(), onFlags({ follow, allowInk, canWrite })
 * @returns {object} follow, allowInk, canWrite, at(처음 갈 자리), start, positionChanged, viewChanged, materialsChanged,
 *   idle, setFollow, setAllowInk, destroy
 */
export function createLiveSync({ role, doc, now, setTimer, clearTimer, host, freeWhenOff = false }) {
  const teacher = role === 'teacher'
  const tv = role === 'tv' // 보기 전용: 언제나 따르고 쓰지 않는다
  let destroyed = false
  let started = false
  let follow = doc.get('follow') === true
  let allowInk = doc.get('allowInk') === true
  let until = doc.get('until')
  let atText = doc.get('at')
  let at = parseAt(atText)
  let canWrite = false
  let untilTimer = null
  let off = noop

  // ── 쓸 수 있는가 ──
  function readCanWrite() {
    if (untilTimer !== null) clearTimer(untilTimer)
    untilTimer = null
    if (teacher) return true
    if (tv) return false
    if (!allowInk || typeof until !== 'number') return false
    const left = until - now()
    if (!(left > 0)) return false
    // until이 지나는 순간에 다시 본다
    untilTimer = setTimer(() => {
      untilTimer = null
      flags()
    }, Math.min(left + 50, 0x7fffffff))
    untilTimer?.unref?.()
    return true
  }

  function flags() {
    if (destroyed) return
    canWrite = readCanWrite()
    host.onFlags({ follow, allowInk, canWrite })
  }
  canWrite = readCanWrite()

  function write(key, value) {
    if (destroyed) return
    try {
      const done = doc.set(key, value)
      if (done && typeof done.then === 'function') done.then(null, noop) // 거절되면 저장소가 값을 되돌려 알린다
    } catch {
      // 저장소가 이미 닫혔다
    }
  }

  // ── 교사: 자리 내보내기 ──
  let lastText = typeof atText === 'string' ? atText : ''
  let lastPos = at ? `${at.material}/${pageKey(at.pageIndex)}` : ''
  let cooling = false
  let dirty = false
  let coolTimer = null

  // withView: 자리가 그대로여도 보기를 함께 쓴다
  function publish(withView) {
    if (destroyed || !started || !teacher) return
    const rect = host.visibleRect()
    if (!rect) return // 보기가 아직 없다. 처음 정해질 때 viewChanged가 다시 부른다
    const pos = host.position()
    const posKey = `${pos.material}/${pageKey(pos.pageIndex)}`
    if (!withView && posKey === lastPos) return
    const text = formatAt(pos.material, pos.pageIndex, rect)
    if (text === lastText) return
    lastText = text
    lastPos = posKey
    write('at', text)
  }

  // 보기나 화면 크기가 바뀌었다 → 0.25초에 한 번 이하로 쓰고, 멈추면 마지막 값을 쓴다.
  // 함께보기가 꺼져 있어도 쓴다: 학생은 꺼져 있으면 보기를 따르지 않고, TV는 언제나 따른다 (21.2)
  function viewChanged() {
    if (destroyed || !started || !teacher) return
    if (cooling) {
      dirty = true
      return
    }
    publish(true)
    cooling = true
    coolTimer = setTimer(() => {
      coolTimer = null
      cooling = false
      if (!dirty) return
      dirty = false
      viewChanged()
    }, FOLLOW.publishMs)
  }

  // ── 학생: 따라가기 ──
  let held = null // 접촉·제스처가 끝나면 적용할 교사 사각형
  // 들어올 때 갈 선생님의 자료가 아직 목록에 없어 기다리는 중 (함께보기가 꺼져 있어도 처음 자리까지는 간다)
  let waiting = false

  // 선생님 자리를 따르는가: 학생은 함께보기가 켜져 있을 때, TV는 언제나
  const following = () => follow || tv
  // 모둠 판의 학생: 함께보기가 꺼져 있으면 들어올 때도 선생님 자리로 가지 않는다
  const ignoring = () => freeWhenOff && !teacher && !tv && !follow

  function applyAt() {
    if (destroyed || teacher || !at || ignoring()) return
    if (!following() && !waiting) return // 함께보기가 꺼져 있다: 학생은 자유롭다
    if (!host.hasMaterial(at.material)) return // 목록에 올 때까지 기다린다 (materialsChanged가 다시 부른다)
    waiting = false
    const pos = host.position()
    if (pos.material !== at.material || (following() && pos.pageIndex !== at.pageIndex)) host.goTo(at.material, at.pageIndex)
    if (!following()) return
    if (host.isBusy()) held = at.rect
    else {
      held = null
      host.followView(at.rect)
    }
  }

  function onDoc(key, value) {
    if (destroyed) return
    if (key === 'at') {
      if (value === atText) return
      atText = value
      at = parseAt(value)
      if (!teacher && started) applyAt()
    } else if (key === 'follow') {
      const on = value === true
      if (on === follow) return
      follow = on
      flags()
      if (teacher || tv || !started) return
      if (on) applyAt()
      else {
        held = null
        host.unfollowView()
      }
    } else if (key === 'allowInk') {
      const on = value === true
      if (on === allowInk) return
      allowInk = on
      flags()
    } else if (key === 'until') {
      if (value === until) return
      until = value
      flags()
    }
  }

  return {
    get follow() {
      return follow
    },
    get allowInk() {
      return allowInk
    },
    get canWrite() {
      return canWrite
    },
    /** 엔진을 만들 때 갈 자리 (저장된 교사의 자리). 없거나 읽을 수 없으면 null. 모둠 판의 학생은 함께보기가 꺼져 있으면 null(첫 자료부터) */
    get at() {
      return ignoring() ? null : at
    },

    /** 엔진이 처음 자리에 간 뒤에 부른다. 이때부터 듣고(학생: 따르고), 교사는 내보낸다 */
    start() {
      if (destroyed || started) return
      started = true
      waiting = !teacher && !tv && Boolean(at) && !ignoring() && !host.hasMaterial(at.material)
      off = doc.subscribe(onDoc)
      if (teacher) publish(true)
    },

    /** 교사: 자료·페이지가 바뀌었다 → 바로 쓴다 */
    positionChanged() {
      publish(false)
    },

    /** 교사: 보기나 화면 크기가 바뀌었다 */
    viewChanged,

    /** 학생: 자료 목록이 바뀌었다. 기다리던 자료가 왔으면 그리로 간다 */
    materialsChanged() {
      if (teacher || !started || !at || ignoring() || (!following() && !waiting)) return
      const pos = host.position()
      if (pos.material !== at.material && host.hasMaterial(at.material)) applyAt()
    },

    /** 학생: 접촉·제스처가 끝났다. 미뤄 둔 보기가 있으면 적용한다 */
    idle() {
      if (destroyed || !held || host.isBusy()) return
      const rect = held
      held = null
      if (following()) host.followView(rect)
    },

    /** 교사: 함께보기를 켜고 끈다. 켤 때는 지금 자리와 보기를 먼저 쓴다 */
    setFollow(on) {
      if (destroyed || !teacher) return
      if (on) publish(true)
      write('follow', Boolean(on))
    },

    /** 교사: 필기 허용을 켜고 끈다 */
    setAllowInk(on) {
      if (destroyed || !teacher) return
      write('allowInk', Boolean(on))
    },

    destroy() {
      destroyed = true
      off()
      if (coolTimer !== null) clearTimer(coolTimer)
      if (untilTimer !== null) clearTimer(untilTimer)
      coolTimer = null
      untilTimer = null
    },
  }
}
