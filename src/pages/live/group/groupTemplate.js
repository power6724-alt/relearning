// 수업 설계의 모둠 자료 줄 = 모둠 수업의 "틀" (docs/board-design.md 22.3):
//   {"k":"g","t":주제,"o":순서,"n":모둠 수,"mode":"random"|"name","team":"구성 이름"?,"bk":교재 줄?}
// 설계 화면이 만들고, [수업 입장] 때 방의 자료 목록으로 그대로 복사된다. 선생님이 그 자료를 처음 열면 설정 창이 이 틀로 채워진다.
// 반마다 저장한 구성이 다르므로 구성은 이름으로만 담는다(그 반에 그 이름의 구성이 없으면 랜덤).
// 순수한 함수만 둔다(설계 화면과 수업 화면이 같이 쓴다).
import { MAX_GROUPS } from '../../../lib/groups.js'

const LINE_MAX = 2000 // 자료 줄 하나의 길이 한도 (lessons LIMITS.mat, meta/{방}/mats 규칙과 같다)
const TOPIC_MAX = 60 // 설정 창의 주제 길이와 같다
const TEAM_MAX = 30
const MODES = ['random', 'name']

/** 교재 줄(글자열 또는 객체) → 교재 줄 객체. 교재(f가 있는 PDF)가 아니면 null */
function bookObject(book) {
  let raw = book
  if (typeof book === 'string') {
    try {
      raw = JSON.parse(book)
    } catch {
      return null
    }
  }
  if (!raw || typeof raw !== 'object' || raw.k !== 'p' || typeof raw.f !== 'string' || raw.f === '') return null
  const { o: _o, ...rest } = raw
  return rest
}

/**
 * 설계 화면의 [모둠 수업]이 더할 자료 줄(순서 o는 저장할 때 매긴다).
 * @param {{ topic: string, n: number, mode: 'random' | 'name' | 'team', team?: string, book?: string | object | null }} template
 *   mode 'team'이면 team(저장한 구성 이름)을 담고, 그 구성이 없는 반을 위해 mode는 'random'으로 둔다. book: 교재 줄(bookMatEntry) 또는 없음(화이트보드)
 * @returns {{ k: 'g', t: string, n: number, mode: 'random' | 'name', team?: string, bk?: object }} 틀이 맞지 않으면 code 'bad-input'의 오류
 */
export function templateLine({ topic, n, mode, team, book } = {}) {
  const t = String(topic ?? '').trim().slice(0, TOPIC_MAX)
  if (!t) throw Object.assign(new Error('모둠 수업 주제를 적어 주세요.'), { code: 'bad-input' })
  if (!Number.isInteger(n) || n < 1 || n > MAX_GROUPS) throw Object.assign(new Error(`모둠 수는 1~${MAX_GROUPS} 사이로 골라 주세요.`), { code: 'bad-input' })
  const out = { k: 'g', t, n, mode: mode === 'name' ? 'name' : 'random' }
  if (mode === 'team') {
    const name = String(team ?? '').trim().slice(0, TEAM_MAX)
    if (!name) throw Object.assign(new Error('불러올 구성을 골라 주세요.'), { code: 'bad-input' })
    out.team = name
  }
  const bk = book ? bookObject(book) : null
  if (bk) {
    out.bk = bk
    // 쪽마다 크기(zs)가 길면 줄 한도를 넘는다: 그때는 뺀다(첫 쪽 크기 z로 충분하다. bookMatEntry와 같은 방법)
    if (JSON.stringify({ ...out, o: 9999 }).length > LINE_MAX && bk.zs) {
      const { zs: _zs, ...short } = bk
      out.bk = short
    }
  }
  if (JSON.stringify({ ...out, o: 9999 }).length > LINE_MAX) throw Object.assign(new Error('교재 정보가 너무 길어요. 수업 중 설정에서 교재를 골라 주세요.'), { code: 'bad-input' })
  return out
}

/**
 * 방의 모둠 자료 줄에서 틀을 읽는다. 수업 중에 만든 모둠 자료(틀이 없는 줄)는 null.
 * @param {unknown} line 자료 줄 (글자열 또는 이미 읽은 객체)
 * @returns {{ topic: string, n: number, mode: 'random' | 'name', team: string | null, book: { title: string, line: string } | null } | null}
 *   book.line: 모둠 판의 m1에 넣을 교재 줄(순서 1)
 */
export function readTemplate(line) {
  let raw = line
  if (typeof line === 'string') {
    try {
      raw = JSON.parse(line)
    } catch {
      return null
    }
  }
  if (!raw || typeof raw !== 'object' || raw.k !== 'g') return null
  const n = raw.n
  if (!Number.isInteger(n) || n < 1 || n > MAX_GROUPS) return null
  const bk = bookObject(raw.bk)
  return {
    topic: typeof raw.t === 'string' ? raw.t.slice(0, TOPIC_MAX) : '',
    n,
    mode: MODES.includes(raw.mode) ? raw.mode : 'random',
    team: typeof raw.team === 'string' && raw.team.trim() ? raw.team.trim() : null,
    book: bk ? { title: String(bk.t ?? '교재'), line: JSON.stringify({ ...bk, o: 1 }) } : null,
  }
}

/**
 * 설계 화면 자료 줄의 작은 설명 "모둠 수업 · 2모둠 · 이름순 · 교재 제목".
 * @param {object} raw 모둠 자료 줄 객체
 * @returns {string}
 */
export function templateSummary(raw) {
  const template = readTemplate(raw)
  if (!template) return '모둠 수업'
  const compose = template.team ? `구성 "${template.team}"` : template.mode === 'name' ? '이름순' : '랜덤'
  return ['모둠 수업', `${template.n}모둠`, compose, template.book ? template.book.title : '화이트보드'].join(' · ')
}
