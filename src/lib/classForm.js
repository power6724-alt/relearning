// 엑셀 없이 반 만들기와 이름 붙여 넣기 (2026-12-13 사용자 요청: "리러닝 안에서 학급 수를 조절").
// 화면과 상관없는 계산만 둔다. 서버에 쓰는 것은 classes.js의 createClass·applyRoster.
import { sidOf } from './codes.js'

export const MAX_CLASS_NO = 99 // 학번의 반 자리는 두 자리
const MAX_NAME = 40 // 학생 이름 (classes.js cleanName과 같다)
const MAX_LINES = 200 // 한 번에 붙여 넣을 수 있는 줄

const oneSpace = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/**
 * 만들 반의 정보. 잘못된 것이 있으면 화면에 그대로 보여 줄 수 있는 말과 함께 실패한다.
 * @param {{ kind: 'number' | 'sid', grade?: string | number, no?: string | number, name?: string }} form
 *   kind 'number': 학년·반 (학생은 반을 고른 뒤 번호로 들어온다. 학번 = 학년 + 반 두 자리 + 번호 두 자리). no는 '8'이나 '8반'
 *   kind 'sid': 학번으로 들어오는 반 (선택과목·동아리처럼 여러 반 학생이 섞일 때. 학생은 학번을 통째로 넣는다)
 * @param {Array<{ name: string, p: string }>} classes 지금 내 반들 (같은 반을 또 만들지 않게)
 * @returns {{ name: string, p: string, o: number }} createClass에 넘길 값
 */
export function classPlan(form, classes = []) {
  if (form?.kind === 'sid') {
    const name = oneSpace(form.name)
    if (name.length < 1 || name.length > 20) throw new Error('반 이름은 1~20자로 적어 주세요.')
    if (classes.some((c) => oneSpace(c.name) === name)) throw new Error(`'${name}' 반이 이미 있어요. 다른 이름으로 적어 주세요.`)
    return { name, p: '', o: 0 }
  }
  const grade = Number(form?.grade)
  const typed = String(form?.no ?? '').replace(/\s+/g, '').replace(/반$/, '') // '8', '8반', '8 반' 모두
  const no = Number(typed)
  if (!Number.isInteger(grade) || grade < 1 || grade > 6) throw new Error('학년을 골라 주세요.')
  if (!/^[0-9]{1,2}$/.test(typed) || no < 1 || no > MAX_CLASS_NO) throw new Error(`반은 1부터 ${MAX_CLASS_NO}까지의 숫자로 적어 주세요.`)
  const p = `${grade}${String(no).padStart(2, '0')}`
  const name = `${grade}학년 ${no}반`
  if (classes.some((c) => c.p === p)) throw new Error(`${name}이 이미 있어요. 내 반 목록에서 그 반을 열어 주세요.`)
  return { name, p, o: no }
}

/**
 * 붙여 넣은 글에서 학생을 읽는다. 한 줄에 한 명:
 *   '이름'만 있으면 지금 명단의 마지막 번호 다음부터 차례로 번호를 붙인다(학년·반 반에서만).
 *   '번호 이름'·'번호(탭)이름'(엑셀에서 두 칸을 복사한 것)이면 적힌 번호대로. 학번 반에서는 번호 자리에 학번을 적는다.
 * @param {string} text
 * @param {string} p 반의 학번 앞자리 ('' = 학번 반)
 * @param {{ [sid: string]: string }} roster 지금 명단 (이미 있는 번호는 받지 않는다)
 * @returns {{ add: Array<{ sid: string, no: string, name: string }>, problems: string[] }}
 *   add: 더할 학생(학번 순). problems: 받지 않은 줄의 까닭(사람이 읽는 말). problems가 있으면 넣지 않는다
 */
export function parsePasted(text, p, roster = {}) {
  const whole = p === ''
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line, index) => ({ line: line.trim(), at: index + 1 }))
    .filter(({ line }) => line !== '')
  const problems = []
  const add = []
  if (lines.length > MAX_LINES) return { add, problems: [`한 번에 ${MAX_LINES}명까지 넣을 수 있어요. 나눠서 붙여 넣어 주세요.`] }

  const taken = new Set(Object.keys(roster ?? {}))
  // 이름만 적은 줄에 붙일 다음 번호: 지금 명단의 가장 큰 번호 다음
  let next = 1
  if (!whole) for (const sid of taken) if (sid.startsWith(`u${p}`)) next = Math.max(next, Number(sid.slice(1 + p.length)) + 1)

  for (const { line, at } of lines) {
    const match = /^([0-9]+)[\s.,)번]*\s*(.*)$/.exec(line)
    let number
    let name
    if (match) {
      number = match[1]
      name = oneSpace(match[2])
    } else if (whole) {
      problems.push(`${at}번째 줄: 학번을 이름 앞에 적어 주세요. (예: 10805 홍길동)`)
      continue
    } else {
      number = String(next)
      name = oneSpace(line)
    }
    if (!name) {
      problems.push(`${at}번째 줄: 이름이 없어요.`)
      continue
    }
    if (name.length > MAX_NAME) {
      problems.push(`${at}번째 줄: 이름은 ${MAX_NAME}자까지예요.`)
      continue
    }
    const sid = sidOf(p, number)
    if (!sid) {
      problems.push(whole ? `${at}번째 줄: 학번은 숫자 3~8자리로 적어 주세요.` : `${at}번째 줄: 번호는 1부터 99까지예요.`)
      continue
    }
    if (taken.has(sid)) {
      const shown = whole ? sid.slice(1) : `${Number(sid.slice(1 + p.length))}번`
      problems.push(`${at}번째 줄: 이미 명단에 있는 ${whole ? '학번이에요' : '번호예요'}(${shown}).`)
      continue
    }
    taken.add(sid)
    if (!whole) next = Math.max(next, Number(sid.slice(1 + p.length)) + 1)
    add.push({ sid, no: whole ? sid.slice(1) : String(Number(sid.slice(1 + p.length))), name })
  }
  add.sort((a, b) => a.sid.length - b.sid.length || (a.sid < b.sid ? -1 : 1))
  return { add, problems }
}
