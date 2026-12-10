// 새 버전 알림: 원래 리러닝 저장소(GitHub)의 버전 번호만 읽어 와서, 내 리러닝보다 높으면 선생님 첫 화면에 알린다.
// 보내는 것은 없다(주소 요청뿐, 어느 사이트에서 왔는지도 숨긴다). 학생 화면에서는 쓰지 않는다.
// 이 파일은 화면 부품에 기대지 않아 단위 시험에서 바로 부를 수 있다.

const CACHE_KEY = 'relearning:update'
const DISMISS_KEY = 'relearning:update-dismissed'
/** 한 번 물어본 결과를 이만큼 쓴다 (12시간) */
export const CHECK_EVERY = 12 * 60 * 60 * 1000

/** 'owner/name' 꼴이어야 쓴다. 아직 정하지 않은 자리(OWNER)면 알림을 끈다 */
export function repoReady(repo) {
  return typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo) && !repo.startsWith('OWNER/')
}

/** '1.2.3' → [1, 2, 3]. 숫자 세 개가 아니면 null */
export function parseVersion(text) {
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)\s*$/.exec(String(text ?? ''))
  return match ? match.slice(1).map(Number) : null
}

/** a가 b보다 새것이면 양수, 같으면 0, 옛것이면 음수. 읽을 수 없는 번호는 비교하지 않는다(0) */
export function compareVersions(a, b) {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) return 0
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

export function repoLinks(repo) {
  const base = `https://github.com/${repo}/blob/main`
  return {
    versionUrl: `https://raw.githubusercontent.com/${repo}/main/package.json`,
    changes: `${base}/CHANGES.md`,
    howTo: `${base}/docs/install.md#${encodeURIComponent('새-버전-받기')}`,
  }
}

function readJson(storage, key) {
  try {
    return JSON.parse(storage?.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

function writeJson(storage, key, value) {
  try {
    storage?.setItem(key, JSON.stringify(value))
  } catch {
    // 저장이 막힌 브라우저: 다음에 또 물어보면 된다
  }
}

/**
 * 원래 저장소의 최신 버전 번호. 12시간 안에 물어본 적이 있으면 그 값을 쓴다. 실패하면 null(조용히 넘어간다).
 * fetchImpl, storage, now는 시험에서 바꿔 끼운다.
 */
export async function latestVersion({ repo, fetchImpl = globalThis.fetch, storage = globalThis.localStorage, now = Date.now() }) {
  if (!repoReady(repo) || typeof fetchImpl !== 'function') return null
  const cached = readJson(storage, CACHE_KEY)
  if (cached && cached.repo === repo && typeof cached.at === 'number' && now - cached.at >= 0 && now - cached.at < CHECK_EVERY) {
    return parseVersion(cached.latest) ? cached.latest : null
  }
  try {
    const response = await fetchImpl(repoLinks(repo).versionUrl, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) {
      writeJson(storage, CACHE_KEY, { repo, at: now, latest: null }) // 아직 없는 저장소 등: 12시간 뒤에 다시
      return null
    }
    const data = await response.json()
    const latest = parseVersion(data?.version) ? data.version.trim() : null
    writeJson(storage, CACHE_KEY, { repo, at: now, latest })
    return latest
  } catch {
    return null // 인터넷이 끊겼거나 GitHub가 느림: 저장하지 않고 다음에 다시
  }
}

/** 알릴 새 버전. 내 것보다 높고, 선생님이 그 버전 알림을 닫지 않았을 때만 */
export function versionToShow({ current, latest, storage = globalThis.localStorage }) {
  if (!latest || compareVersions(latest, current) <= 0) return null
  let dismissed = null
  try {
    dismissed = storage?.getItem(DISMISS_KEY) ?? null
  } catch {
    dismissed = null
  }
  return dismissed && compareVersions(latest, dismissed) <= 0 ? null : latest
}

/** [닫기]: 이 버전은 다시 알리지 않는다(더 새 버전이 나오면 다시 알림) */
export function dismissVersion(version, storage = globalThis.localStorage) {
  try {
    storage?.setItem(DISMISS_KEY, version)
  } catch {
    // 저장이 막힌 브라우저: 이번 화면에서만 닫힌다
  }
}
