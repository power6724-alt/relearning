// 링크 자료의 제목을 알아 온다 (2026-12-03 사용자 요청: 주소를 넣으면 제목이 딸려 오게. 고칠 수 있다).
// - 유튜브: 유튜브의 공개 창구(oEmbed)에 영상 주소를 물어본다. 브라우저에서 바로 된다(유튜브가 허락한다).
// - 그 밖의 웹 주소: 브라우저는 다른 사이트의 글을 읽지 못하게 막아서, 리러닝 사이트의 작은 서버 기능(functions/api/title.js)이 대신 읽는다.
//   개발 서버(npm run dev)에는 이 기능이 없어 제목이 오지 않는다(그때는 사이트 이름이 그대로 쓰인다).
// 학생 정보는 보내지 않는다: 보내는 것은 선생님이 넣은 주소 하나뿐이다.
import { checkWebUrl, youtubeId, youtubeUrl } from './links.js'

const WAIT_MS = 6000

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(WAIT_MS) })
  if (!response.ok) return null
  return response.json()
}

const clean = (title) => {
  const text = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, 100) : ''
  return text || null
}

/**
 * 주소의 제목을 알아 온다. 알 수 없으면 null (오류를 던지지 않는다).
 * @param {'youtube' | 'link'} kind
 * @param {string} address 선생님이 넣은 주소 (모양이 틀리면 null)
 * @returns {Promise<string | null>}
 */
export async function fetchLinkTitle(kind, address) {
  try {
    if (kind === 'youtube') {
      const id = youtubeId(address)
      if (!id) return null
      const data = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(youtubeUrl(id))}`)
      return clean(data?.title)
    }
    const checked = checkWebUrl(address)
    if (!checked.ok) return null
    const data = await getJson(`/api/title?url=${encodeURIComponent(checked.url)}`)
    return clean(data?.title)
  } catch {
    return null
  }
}
