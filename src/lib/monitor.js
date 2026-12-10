// 학생 모니터링의 자료 모으기 (docs/board-design.md 21.3). 화면(React)은 없다: Monitor.jsx가 이것을 듣고 작은 화면을 그린다.
// 학생들이 보는 쪽마다 네 자리를 듣는다 —
//   ink/{방}/t/{자료}/{쪽}        선생님 필기 (통째로)
//   ink/{방}/s/{자료}/{쪽}        학생 층들: child 알림으로 학생(who) 하나씩만 받는다
//   ink/{방}/f/{자료}/{쪽}        첨삭 층들: 위와 같다
//   ink/{방}/pr/{자료}/{쪽}/rot   쪽 회전
// 아무도 안 보는 쪽은 10초 뒤 듣기를 끊는다(곧 돌아오는 학생 때문에 바로 끊지 않는다).
// 듣기가 거절되면(옛 규칙에 f가 없다 등) 그 부분은 빈 것으로 보고 조용히 넘어간다.
// 자료 목록(meta/{방}/mats)도 하나 듣는다: 쪽 그림이 없을 때 빈 쪽을 그 PDF의 쪽 모양(z·zs)으로 그리려고.
// 학생이 알려 온 "보는 곳"(v)은 학생 기기가 적은 값이라 그대로 믿지 않는다: planViews가 고른다.
import { onChildAdded, onChildChanged, onChildRemoved, onValue, ref } from 'firebase/database'
import { isRemovedEntry, parseEntry } from '../board/engine/materials.js'

const FIREBASE = { onChildAdded, onChildChanged, onChildRemoved, onValue, ref }
const TIMERS = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) }
/** 아무도 안 보는 쪽의 듣기를 끊기까지 기다리는 시간 */
export const DROP_MS = 10000
/** 한꺼번에 듣는 쪽의 최대 수 (학생이 많이 보는 쪽부터) */
export const MAX_PAGES = 12

/**
 * 학생마다 작은 화면에 그릴 곳을 고른다. 알려 온 곳이 목록에 없는 자료·지운 자료·없는 쪽이면 선생님이 보는 곳으로 친다.
 * 서로 다른 쪽이 max개를 넘으면 학생이 많이 보는 쪽부터 max개(선생님이 보는 쪽 자리 하나를 남겨 둔다)만 두고, 나머지 학생은 선생님이 보는 곳으로.
 * @param {Array<{ who: string, view: { material: string, pageIndex: number } | null }>} people
 * @param {{ materials: Array<{ id: string, pageCount: number }>, teacherAt: { material: string, pageIndex: number } | null, max?: number }} options
 *   materials: 수업 화면 엔진의 자료 목록 (지운 자료는 들어 있지 않다)
 * @returns {Map<string, { material: string, pageIndex: number } | null>} who → 그릴 곳 (모르면 null)
 */
export function planViews(people, { materials, teacherAt, max = MAX_PAGES }) {
  const counts = new Map(Array.isArray(materials) ? materials.map((m) => [m.id, m.pageCount]) : [])
  const valid = (v) => Boolean(v) && counts.has(v.material) && Number.isInteger(v.pageIndex) && v.pageIndex >= 0 && v.pageIndex < counts.get(v.material)
  const fallback = valid(teacherAt) ? { material: teacherAt.material, pageIndex: teacherAt.pageIndex } : null
  const out = new Map()
  const tally = new Map() // 쪽 → 학생 수 (넣은 순서 = 처음 나온 순서)
  for (const person of people) {
    const at = valid(person.view) ? { material: person.view.material, pageIndex: person.view.pageIndex } : fallback
    out.set(person.who, at)
    if (at) tally.set(keyOf(at.material, at.pageIndex), (tally.get(keyOf(at.material, at.pageIndex)) ?? 0) + 1)
  }
  if (tally.size <= max) return out
  const teacherKey = fallback ? keyOf(fallback.material, fallback.pageIndex) : null
  const ranked = [...tally.entries()].filter(([key]) => key !== teacherKey).sort((a, b) => b[1] - a[1])
  const kept = new Set(ranked.slice(0, teacherKey ? max - 1 : max).map(([key]) => key))
  if (teacherKey) kept.add(teacherKey)
  for (const [who, at] of out) if (at && !kept.has(keyOf(at.material, at.pageIndex))) out.set(who, fallback)
  return out
}
const EMPTY = Object.freeze([])
const NOTHING = Object.freeze({ student: EMPTY, feedback: EMPTY })

const pageKeyOf = (pageIndex) => `p${String(pageIndex + 1).padStart(3, '0')}`
const keyOf = (material, pageIndex) => `${material}/${pageKeyOf(pageIndex)}`
/** { ID: 글자열 } → [[ID, 글자열], …] ID순 (화면·복습과 같은 그리는 순서) */
function entriesOf(value) {
  if (!value || typeof value !== 'object') return EMPTY
  const list = Object.entries(value).filter(([, data]) => typeof data === 'string')
  list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return list
}

/**
 * 모니터링 자료 모으기를 시작한다.
 * @param {object} options
 * @param {import('firebase/database').Database} options.db
 * @param {string} options.room 방
 * @param {(change: { kind: 'teacher' | 'student' | 'feedback' | 'rotation' | 'mats', material?: string, pageIndex?: number, who?: string }) => void} [options.onChange]
 *   무엇이 바뀌었나. student·feedback은 바뀐 학생(who) 하나를 알려 준다. mats는 자료 목록(쪽 크기)이 바뀌었다
 * @param {object} [options.deps] 시험용으로 바꿔 끼울 firebase/database 함수들 ({ ref, onValue, onChildAdded, onChildChanged, onChildRemoved })
 * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timers] 시험용 타이머
 * @returns {{
 *   setViews(list: Array<{ who: string, material: string, pageIndex: number }>): void,
 *   get(who: string, material: string, pageIndex: number): { student: Array<[string, string]>, feedback: Array<[string, string]> },
 *   teacherEntries(material: string, pageIndex: number): Array<[string, string]>,
 *   rotation(material: string, pageIndex: number): number,
 *   pageSize(material: string, pageIndex: number): { width: number, height: number } | null,
 *   stats(): { pages: number, listeners: number, events: number },
 *   destroy(): void,
 * }} 어떤 함수도 오류를 던지지 않는다
 */
export function createMonitor({ db, room, onChange, deps = FIREBASE, timers = TIMERS }) {
  const fb = { ...FIREBASE, ...deps }
  const pages = new Map() // 'm1/p001' → 쪽 하나의 듣기와 모은 것
  let events = 0
  let destroyed = false
  let sizes = new Map() // 자료 → { z, zs } (PDF 자료의 쪽 크기, pt)
  let matsStop = null

  // 듣는 쪽의 오류는 숨기지 않되, 알림을 보내던 일(firebase의 듣기)은 멈추지 않게 한 박자 뒤에 던진다
  const tell = (change) => {
    if (destroyed || typeof onChange !== 'function') return
    try {
      onChange(change)
    } catch (error) {
      queueMicrotask(() => {
        throw error
      })
    }
  }

  function open(material, pageIndex) {
    const key = keyOf(material, pageIndex)
    const base = `ink/${room}`
    const at = `${material}/${pageKeyOf(pageIndex)}`
    const page = { material, pageIndex, teacher: EMPTY, rot: 0, layers: { s: new Map(), f: new Map() }, stops: [], drop: null }
    const watch = (fn) => {
      try {
        page.stops.push(fn())
      } catch {
        // 듣기를 걸지 못하면 그 부분은 빈 것으로 본다
      }
    }
    // 거절(옛 규칙 등): 그 부분을 비우고 한 번 알린다. 다시 걸지 않는다
    const denied = (clear, kind) => () => {
      if (!pages.has(key) || pages.get(key) !== page) return
      if (clear()) tell({ kind, material, pageIndex })
    }
    watch(() =>
      fb.onValue(
        fb.ref(db, `${base}/t/${at}`),
        (snapshot) => {
          events += 1
          page.teacher = entriesOf(snapshot.val())
          tell({ kind: 'teacher', material, pageIndex })
        },
        denied(() => {
          const had = page.teacher.length > 0
          page.teacher = EMPTY
          return had
        }, 'teacher'),
      ),
    )
    watch(() =>
      fb.onValue(
        fb.ref(db, `${base}/pr/${at}/rot`),
        (snapshot) => {
          events += 1
          const value = snapshot.val()
          page.rot = value === 90 || value === 180 || value === 270 ? value : 0
          tell({ kind: 'rotation', material, pageIndex })
        },
        denied(() => false, 'rotation'),
      ),
    )
    for (const [layer, kind] of [
      ['s', 'student'],
      ['f', 'feedback'],
    ]) {
      const map = page.layers[layer]
      const node = fb.ref(db, `${base}/${layer}/${at}`)
      const put = (snapshot) => {
        events += 1
        map.set(snapshot.key, entriesOf(snapshot.val()))
        tell({ kind, material, pageIndex, who: snapshot.key })
      }
      const gone = (snapshot) => {
        events += 1
        if (map.delete(snapshot.key)) tell({ kind, material, pageIndex, who: snapshot.key })
      }
      // 거절은 세 듣기에 모두 온다: 비우는 일은 한 번만 한다
      const cancel = denied(() => {
        const had = map.size > 0
        map.clear()
        return had
      }, kind)
      watch(() => fb.onChildAdded(node, put, cancel))
      watch(() => fb.onChildChanged(node, put, cancel))
      watch(() => fb.onChildRemoved(node, gone, cancel))
    }
    pages.set(key, page)
    return page
  }

  // 자료 목록: 쪽 크기만 읽는다 (쪽마다의 듣기 수·사건 수에는 넣지 않는다)
  try {
    matsStop = fb.onValue(
      fb.ref(db, `meta/${room}/mats`),
      (snapshot) => {
        const next = new Map()
        const value = snapshot.val()
        for (const [id, text] of Object.entries(value && typeof value === 'object' ? value : {})) {
          if (isRemovedEntry(text)) continue
          const entry = parseEntry(text)
          if (entry && entry.kind === 'pdf' && entry.z) next.set(id, { z: entry.z, zs: entry.zs })
        }
        sizes = next
        tell({ kind: 'mats' })
      },
      () => {
        sizes = new Map() // 읽을 수 없으면 크기를 모르는 채로 둔다
      },
    )
  } catch {
    matsStop = null
  }

  function close(key) {
    const page = pages.get(key)
    if (!page) return
    pages.delete(key)
    if (page.drop !== null) timers.clearTimeout(page.drop)
    for (const stop of page.stops) {
      try {
        if (typeof stop === 'function') stop()
      } catch {
        // 끊다가 난 오류는 넘어간다
      }
    }
  }

  return {
    setViews(list) {
      if (destroyed) return
      const wanted = new Map()
      for (const view of Array.isArray(list) ? list : []) {
        if (!view || typeof view.material !== 'string' || !Number.isInteger(view.pageIndex) || view.pageIndex < 0) continue
        wanted.set(keyOf(view.material, view.pageIndex), view)
      }
      for (const [key, view] of wanted) {
        const page = pages.get(key)
        if (!page) open(view.material, view.pageIndex)
        else if (page.drop !== null) {
          timers.clearTimeout(page.drop)
          page.drop = null
        }
      }
      for (const [key, page] of pages) {
        if (wanted.has(key) || page.drop !== null) continue
        page.drop = timers.setTimeout(() => {
          page.drop = null
          close(key)
        }, DROP_MS)
      }
    },
    get(who, material, pageIndex) {
      const page = pages.get(keyOf(material, pageIndex))
      if (!page) return NOTHING
      return { student: page.layers.s.get(who) ?? EMPTY, feedback: page.layers.f.get(who) ?? EMPTY }
    },
    teacherEntries(material, pageIndex) {
      return pages.get(keyOf(material, pageIndex))?.teacher ?? EMPTY
    },
    rotation(material, pageIndex) {
      return pages.get(keyOf(material, pageIndex))?.rot ?? 0
    },
    pageSize(material, pageIndex) {
      const known = sizes.get(material)
      if (!known) return null
      return known.zs?.get(pageIndex) ?? known.z
    },
    stats() {
      let listeners = 0
      for (const page of pages.values()) listeners += page.stops.length
      return { pages: pages.size, listeners, events }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      for (const key of [...pages.keys()]) close(key)
      try {
        if (typeof matsStop === 'function') matsStop()
      } catch {
        // 끊다가 난 오류는 넘어간다
      }
      matsStop = null
    },
  }
}
