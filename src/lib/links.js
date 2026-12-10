// 링크 자료(유튜브·웹 주소)를 다루는 순수 함수 (docs/board-design.md 18.2, 18.5).
//   - 유튜브 주소에서 영상 ID(11글자)를 뽑아 표준 주소로 바꾼다. 영상 틀은 쿠키를 덜 쓰는 youtube-nocookie.com으로 연다.
//   - 웹 주소는 https만 받는다(학생 기기에서 열 주소라 암호화되지 않은 주소는 막는다). 500자까지.
//   - 자료 목록 한 줄: 유튜브 {"k":"y","t":제목,"u":표준 주소,"o":순서}, 웹 주소 {"k":"u","t":제목,"u":주소,"o":순서}
// 판서 엔진(src/board/engine/materials.js)과 수업 설계 화면이 같이 쓴다.

/** 주소·제목의 길이 한도 */
export const LINK_LIMITS = Object.freeze({ url: 500, title: 100 })

const ID_RE = /^[A-Za-z0-9_-]{11}$/
const YOUTUBE_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']
// youtube.com/{이 낱말}/{영상 ID} 모양
const PATH_KINDS = ['shorts', 'live', 'embed', 'v', 'e']

// 'https:', 'http:', 'javascript:' 같은 앞머리가 있는가 ('example.com:8080'처럼 쌍점 뒤가 숫자면 앞머리가 아니다)
const hasScheme = (text) => /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)

// 앞에 https://가 없으면 붙여서 읽는다. http:// 등 다른 방식은 null
function toUrl(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > LINK_LIMITS.url) return null
  const withScheme = hasScheme(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`
  let url
  try {
    url = new URL(withScheme)
  } catch {
    return null
  }
  return url.protocol === 'https:' ? url : null
}

/**
 * 유튜브 주소에서 영상 ID를 뽑는다 (watch?v=, youtu.be/, shorts/, live/, embed/, m.youtube.com, 덧붙은 값이 있어도 된다).
 * @param {unknown} url 주소 (앞의 https://는 없어도 된다)
 * @returns {string | null} 11글자 영상 ID. 유튜브 영상 주소가 아니면 null
 */
export function youtubeId(url) {
  const parsed = toUrl(url)
  if (!parsed) return null
  const host = parsed.hostname.toLowerCase()
  const parts = parsed.pathname.split('/').filter(Boolean)
  let id = null
  if (host === 'youtu.be' || host === 'www.youtu.be') id = parts[0] ?? null
  else if (YOUTUBE_HOSTS.includes(host)) {
    if (parts[0] === 'watch') id = parsed.searchParams.get('v')
    else if (PATH_KINDS.includes(parts[0])) id = parts[1] ?? null
  }
  // 'videoseries'는 재생목록 틀의 주소에 들어가는 말이다(영상 ID처럼 11글자다)
  return typeof id === 'string' && ID_RE.test(id) && id !== 'videoseries' ? id : null
}

/**
 * @param {string} id 영상 ID
 * @returns {string} 표준 주소 (자료 목록에 넣는 모양)
 */
export function youtubeUrl(id) {
  return `https://www.youtube.com/watch?v=${id}`
}

/**
 * @param {string} id 영상 ID
 * @returns {string} 판서 화면의 영상 틀에 넣는 주소
 */
export function youtubeEmbed(id) {
  return `https://www.youtube-nocookie.com/embed/${id}`
}

/**
 * @param {string} id 영상 ID
 * @returns {string} 작은 그림(썸네일) 주소. 영상 ID만 보낸다
 */
export function youtubeThumb(id) {
  return `https://i.ytimg.com/vi/${id}/mqdefault.jpg`
}

/**
 * 웹 주소를 검사한다. 앞에 https://가 없으면 붙인다.
 * @param {unknown} text 사람이 적은 주소
 * @returns {{ ok: true, url: string } | { ok: false, message: string }} url: 다듬은 주소. message: 보여 줄 까닭
 */
export function checkWebUrl(text) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (!trimmed) return { ok: false, message: '주소를 적어 주세요.' }
  if (trimmed.length > LINK_LIMITS.url) return { ok: false, message: `주소가 너무 길어요. ${LINK_LIMITS.url}자까지 쓸 수 있어요.` }
  if (hasScheme(trimmed) && !/^https:/i.test(trimmed)) return { ok: false, message: 'https://로 시작하는 주소만 쓸 수 있어요.' }
  const url = toUrl(trimmed)
  // 점이 없는 이름(오타)이나 빈칸이 든 주소는 받지 않는다
  if (!url || !url.hostname.includes('.') || /\s/.test(trimmed)) return { ok: false, message: '주소를 다시 확인해 주세요. 예: https://www.example.com' }
  if (url.href.length > LINK_LIMITS.url) return { ok: false, message: `주소가 너무 길어요. ${LINK_LIMITS.url}자까지 쓸 수 있어요.` }
  return { ok: true, url: url.href }
}

/**
 * 웹 주소의 사이트 이름 (제목을 비웠을 때 대신 쓴다). 예: 'https://www.history.go.kr/…' → 'history.go.kr'
 * @param {string} url
 * @returns {string}
 */
export function siteName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return '웹 주소'
  }
}

const badInput = (message) => Object.assign(new Error(message), { code: 'bad-input' })

/**
 * 선생님 화면의 유튜브 틀 주소. 학생 화면과 달리 쿠키 없는 틀을 쓰지 않는다:
 * 선생님 기기의 브라우저에 유튜브 프리미엄 계정이 로그인돼 있으면 광고 없이 나올 수 있게(그 계정의 혜택은 그 기기에서만이다).
 * @param {string} id
 * @returns {string}
 */
export function youtubeTeacherEmbed(id) {
  return `https://www.youtube.com/embed/${id}`
}

/**
 * 링크 자료의 목록 한 줄(JSON 글자열)을 만든다. 제목을 비우면 유튜브는 '유튜브 영상', 웹 주소는 사이트 이름.
 * @param {{ kind: 'youtube' | 'link', title?: string, url: string, order?: number, tvOnly?: boolean }} item
 *   tvOnly: 유튜브를 선생님 화면(교실 TV)에서만 튼다. 학생 태블릿에는 "선생님 화면을 보세요"만 보인다
 * @returns {string} {"k":"y"|"u","t":…,"u":…,"o":…} (TV에서만이면 "tv":1)
 * @throws {Error} 주소가 맞지 않으면 code 'bad-input'과 보여 줄 message
 */
export function linkEntry({ kind, title = '', url, order = 0, tvOnly = false }) {
  const t = typeof title === 'string' ? title.trim().slice(0, LINK_LIMITS.title) : ''
  const o = Number.isFinite(order) ? order : 0
  if (kind === 'youtube') {
    const id = youtubeId(url)
    if (!id) throw badInput('유튜브 영상 주소를 확인해 주세요. 예: https://youtu.be/…')
    return JSON.stringify({ k: 'y', t: t || '유튜브 영상', u: youtubeUrl(id), o, ...(tvOnly ? { tv: 1 } : {}) })
  }
  if (kind === 'link') {
    const checked = checkWebUrl(url)
    if (!checked.ok) throw badInput(checked.message)
    return JSON.stringify({ k: 'u', t: t || siteName(checked.url), u: checked.url, o })
  }
  throw badInput('자료 종류를 확인해 주세요.')
}
