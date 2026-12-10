// 단원 목록 글자열 읽기 → 나무, 수업명 만들기, 개수 세기 (docs/board-design.md 18.2 "단원 목록 글자열", 18.5).
// Firebase도 화면도 모르는 순수 모듈이다.
//
// 글자열: 한 줄에 단원 하나. 들여쓰기(빈칸 2개 또는 탭 1개마다 한 단계)로 대·중·소를 나눈다.
// 앞의 번호(Ⅰ. / 1. / 1) / (1) / 가.)는 보여 줄 때 그대로 두고(label), 수업명을 만들 때는 뗀다(name).
// 선생님이 손으로 고치는 글이라 무엇이 와도 오류를 내지 않는다.

/** 단원 목록 글자열의 최대 길이 (규칙과 같다) */
export const MAX_UNITS_CHARS = 30000
/** 수업명의 최대 길이 (규칙과 같다) */
export const MAX_TITLE_CHARS = 100
/** 단원 경로(u)의 최대 길이 (규칙과 같다) */
export const MAX_PATH_CHARS = 300

// 앞의 번호: 로마 숫자(Ⅰ. 또는 I.), 1. 1) (1), 가. 가), ①
const NUMBER_MARK = /^(?:[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]+\.|[IVX]+\.|[0-9]{1,3}[.)]|\([0-9]{1,3}\)|[가-힣][.)]|[①-⑳])\s*/

/**
 * 단원 이름에서 앞의 번호를 뗀다. 예: 'Ⅰ. 일제 식민 통치' → '일제 식민 통치', '(1) 가' → '가'.
 * @param {string} label 목록에 적힌 그대로
 * @returns {string} 번호를 떼면 아무것도 남지 않으면 label 그대로
 */
export function unitName(label) {
  const text = String(label ?? '').trim()
  return text.replace(NUMBER_MARK, '').trim() || text
}

// 줄 앞의 들여쓰기 → 단계. 탭은 한 단계, 빈칸은 2개마다 한 단계(홀수면 내림)
function levelOf(line) {
  let width = 0
  for (const ch of line) {
    if (ch === '\t') width += 2
    else if (ch === ' ' || ch === '　') width += 1
    else break
  }
  return Math.floor(width / 2)
}

/**
 * 단원 목록 글자열을 나무로 읽는다. 빈 줄은 건너뛴다. 앞 줄보다 두 단계 이상 깊은 줄은 가장 가까운 윗단원 아래에 붙인다.
 * @param {unknown} text
 * @returns {Array<{ label: string, name: string, children: Array<object> }>} label: 적힌 그대로(앞뒤 빈칸만 뗀다), name: 번호를 뗀 이름
 */
export function parseUnits(text) {
  const roots = []
  const stack = [] // stack[n] = 지금 n단계의 단원
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const label = line.trim()
    if (label === '') continue
    const level = Math.min(levelOf(line), stack.length)
    const node = { label, name: unitName(label), children: [] }
    if (level === 0) roots.push(node)
    else stack[level - 1].children.push(node)
    stack.length = level
    stack.push(node)
  }
  return roots
}

/**
 * 대·중·소단원의 개수 (설정 화면의 미리보기). 소단원보다 깊은 것도 소단원으로 센다.
 * @param {Array<{ children: Array<object> }>} tree parseUnits의 결과
 * @returns {{ big: number, mid: number, small: number }}
 */
export function countUnits(tree) {
  const count = { big: 0, mid: 0, small: 0 }
  const walk = (nodes, depth) => {
    for (const node of nodes ?? []) {
      if (depth === 0) count.big += 1
      else if (depth === 1) count.mid += 1
      else count.small += 1
      walk(node.children, depth + 1)
    }
  }
  walk(tree, 0)
  return count
}

/**
 * 고른 단원들을 DB에 넣는 경로 글자열로: ['Ⅰ. 가', '1. 나'] → 'Ⅰ. 가|1. 나'. 뒤쪽의 빈 칸은 버린다.
 * 이름 안의 '|'는 '/'로 바꾼다(경로를 나누는 글자라서).
 * @param {Array<string | null | undefined>} labels 대단원부터 (보통 label을 넣는다: 같은 이름이 있어도 되돌릴 수 있게)
 * @returns {string} 300자를 넘으면 자른다
 */
export function unitPath(labels) {
  const list = (Array.isArray(labels) ? labels : []).map((item) => String(item ?? '').trim().replaceAll('|', '/'))
  while (list.length > 0 && list.at(-1) === '') list.pop()
  return list.join('|').slice(0, MAX_PATH_CHARS)
}

/**
 * 경로 글자열을 나눈다: 'a|b|c' → ['a', 'b', 'c'].
 * @param {unknown} path
 * @returns {string[]} 비었으면 []
 */
export function splitPath(path) {
  if (typeof path !== 'string' || path === '') return []
  return path.split('|')
}

/**
 * 경로를 나무에서 찾아 고른 단원들을 돌려준다 (수업 설계 화면의 드롭다운을 되살릴 때). label로 찾고, 없으면 name으로 찾는다.
 * @param {Array<{ label: string, name: string, children: Array<object> }>} tree
 * @param {string | string[]} path unitPath의 글자열 또는 배열
 * @returns {Array<object>} 찾은 단원들(대단원부터). 목록이 바뀌어 중간에서 못 찾으면 거기까지
 */
export function findPath(tree, path) {
  const out = []
  let nodes = tree ?? []
  for (const part of Array.isArray(path) ? path : splitPath(path)) {
    const found = nodes.find((node) => node.label === part) ?? nodes.find((node) => node.name === unitName(part))
    if (!found) break
    out.push(found)
    nodes = found.children
  }
  return out
}

/**
 * 수업명을 만든다: '한국사2. {가장 깊이 고른 단원 이름(번호 뗌)}'.
 * @param {string} subjectName 과목 이름 (없으면 '')
 * @param {string | Array<string | null | undefined>} path 고른 단원들(label 또는 name) 또는 경로 글자열
 * @returns {string} 단원을 고르지 않았으면 과목 이름만. 100자를 넘으면 자른다
 */
export function unitTitle(subjectName, path) {
  const parts = (Array.isArray(path) ? path : splitPath(path)).map((item) => String(item ?? '').trim()).filter(Boolean)
  const subject = String(subjectName ?? '').trim()
  const unit = parts.length > 0 ? unitName(parts.at(-1)) : ''
  return (subject && unit ? `${subject}. ${unit}` : subject || unit).slice(0, MAX_TITLE_CHARS)
}
