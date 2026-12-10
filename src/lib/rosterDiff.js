// 지금 명단과 새 명단(엑셀에서 읽은 것)을 견주어 달라지는 것을 뽑는다 (docs/board-design.md 17.9).
// 그대로인 학생은 건드리지 않아야 핀번호가 유지된다. 이름이 바뀐 번호는 새 학생으로 본다(핀을 0000으로).

/** 이름을 견줄 때는 앞뒤 빈칸과 겹친 빈칸을 무시한다 */
const clean = (name) => (typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '')

/** 학번 순서 (자릿수가 다르면 짧은 것이 앞) */
const bySid = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)

/**
 * 두 명단의 차이.
 * @param {Record<string, string> | null} current 지금 명단 { sid: 이름 } (`rosters/{반}`의 값)
 * @param {Record<string, string> | null} next 새 명단 { sid: 이름 }. 이름이 빈 것은 없는 것으로 본다
 * @returns {{ add: { sid: string, name: string }[], remove: string[], rename: { sid: string, name: string, from: string }[], same: number }}
 *   더할 학생, 뺄 학생, 이름이 바뀌는 학생(from → name), 그대로인 학생 수. 모두 학번 순서이고 이름은 빈칸을 다듬은 것
 */
export function rosterDiff(current, next) {
  const before = current || {}
  const after = next || {}
  const add = []
  const remove = []
  const rename = []
  let same = 0
  for (const sid of Object.keys(after).sort(bySid)) {
    const name = clean(after[sid])
    if (!name) continue
    if (!Object.hasOwn(before, sid)) add.push({ sid, name })
    else if (clean(before[sid]) === name) same++
    else rename.push({ sid, name, from: clean(before[sid]) })
  }
  for (const sid of Object.keys(before).sort(bySid)) {
    if (!Object.hasOwn(after, sid) || !clean(after[sid])) remove.push(sid)
  }
  return { add, remove, rename, same }
}

/**
 * 있던 명단의 절반 넘게 달라지는가. 그러면 멈추고 묻는다("새 학년도라면 반을 지우고 새로 만드는 것이 좋아요").
 * @param {{ remove: unknown[], rename: unknown[] }} diff rosterDiff의 결과
 * @param {number} currentCount 지금 명단의 학생 수
 * @returns {boolean} 지금 학생이 4명 이상이고, 빠지거나 이름이 바뀌는 학생이 절반을 넘으면 참
 */
export function tooDifferent(diff, currentCount) {
  return currentCount >= 4 && diff.rename.length + diff.remove.length > currentCount / 2
}
