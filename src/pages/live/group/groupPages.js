// 모둠 카드의 작은 화면이 보여 줄 쪽 고르기 (순수 함수: docs/board-design.md 22.5 "작은 화면이 보여 주는 쪽").
// 1) 진행 중이면 접속한 모둠원이 가장 많이 보는 쪽, 2) 그런 사람이 없으면 글씨가 가장 많은 쪽(그 모둠 판을 한 번 읽어 센다),
// 3) 그것도 모르면 지난번에 보여 준 쪽, 4) 처음에는 m1의 1쪽.
import { parseEntry } from '../../../board/engine/materials.js'

const FIRST = Object.freeze({ material: 'm1', pageIndex: 0 })
const PAGE_KEY = /^p([0-9]{3})$/
const MAT_KEY = /^m([0-9]{1,4})$/

const pagesOf = (mats, m) => parseEntry(mats?.[m])?.pages ?? 0
const viewKey = (at) => `${at.material}-${at.pageIndex}`

/** 글씨 값 아래의 글자열 수 */
function leaves(value) {
  if (typeof value === 'string') return 1
  if (!value || typeof value !== 'object') return 0
  let n = 0
  for (const child of Object.values(value)) n += leaves(child)
  return n
}

/**
 * 모둠 판 전체의 필기(gink/{방}/{자료}/{모둠})에서 글씨가 가장 많은 쪽. 같으면 앞 자료·앞 쪽. 그 모둠 판에 없는 자료·쪽은 빼고, 글씨가 없으면 null.
 * @param {unknown} value { 판 자료: { 쪽: { 쓴 사람: { ID: 글자열 } } } }
 * @param {{ [m: string]: string }} mats 그 모둠 판의 자료 줄
 * @returns {{ material: string, pageIndex: number } | null}
 */
export function busiestPage(value, mats) {
  if (!value || typeof value !== 'object') return null
  let best = null
  for (const [material, pages] of Object.entries(value)) {
    const mat = MAT_KEY.exec(material)
    if (!mat || !pages || typeof pages !== 'object') continue
    for (const [page, authors] of Object.entries(pages)) {
      const found = PAGE_KEY.exec(page)
      if (!found) continue
      const pageIndex = Number(found[1]) - 1
      if (pageIndex < 0 || pageIndex >= pagesOf(mats, material)) continue
      const n = leaves(authors)
      if (n === 0) continue
      const order = Number(mat[1]) * 1000 + pageIndex
      if (!best || n > best.n || (n === best.n && order < best.order)) best = { material, pageIndex, n, order }
    }
  }
  return best ? { material: best.material, pageIndex: best.pageIndex } : null
}

/**
 * 모둠 하나가 지금 보여 줄 쪽.
 * @param {string[]} members 모둠원 키
 * @param {Map<string, { material: string, pageIndex: number }>} views 접속한 사람 → 보는 곳 (진행 중일 때만 준다)
 * @param {{ [m: string]: string }} mats 그 모둠 판의 자료 줄
 * @param {{ material: string, pageIndex: number } | null} last 지난번에 보여 준 쪽
 * @param {{ material: string, pageIndex: number } | null} [busiest] 글씨가 가장 많은 쪽 (busiestPage)
 * @returns {{ material: string, pageIndex: number }}
 */
export function pickPage(members, views, mats, last, busiest = null) {
  const tally = new Map()
  for (const who of members) {
    const at = views.get(who)
    if (!at || at.pageIndex >= pagesOf(mats, at.material)) continue
    const key = `${at.material}/${String(at.pageIndex).padStart(4, '0')}`
    tally.set(key, { at, n: (tally.get(key)?.n ?? 0) + 1 })
  }
  const ranked = [...tally.entries()].sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))
  if (ranked.length > 0) return { material: ranked[0][1].at.material, pageIndex: ranked[0][1].at.pageIndex }
  if (busiest && busiest.pageIndex < pagesOf(mats, busiest.material)) return busiest
  if (last && last.pageIndex < pagesOf(mats, last.material)) return last
  return FIRST
}

/**
 * 모둠 활동이 시작될 때 모둠원들이 알려 두었던 보는 곳 (수업 판의 자리). 모둠 판이 새 자리를 알려 오기 전까지는 세지 않는다.
 * @param {string[]} people 모둠원 키
 * @param {Map<string, { material: string, pageIndex: number }>} views 지금 알려 온 보는 곳
 * @returns {Map<string, string>} 사람 → 그때의 자리 글자
 */
export function staleViews(people, views) {
  const out = new Map()
  for (const who of people) {
    const at = views.get(who)
    if (at) out.set(who, viewKey(at))
  }
  return out
}

/**
 * 보는 곳에서 아직 모둠 판의 것이 아닌 값(시작할 때의 수업 판 자리와 같은 값)을 뺀다. 한 번이라도 바뀐 사람은 그 뒤로 늘 센다(stale에서 지운다).
 * @param {Map<string, { material: string, pageIndex: number }>} views
 * @param {Map<string, string>} stale staleViews의 값 (이 함수가 고친다)
 * @returns {Map<string, { material: string, pageIndex: number }>}
 */
export function freshViews(views, stale) {
  const out = new Map()
  for (const [who, at] of views) {
    const was = stale.get(who)
    if (was !== undefined) {
      if (was === viewKey(at)) continue
      stale.delete(who)
    }
    out.set(who, at)
  }
  return out
}
