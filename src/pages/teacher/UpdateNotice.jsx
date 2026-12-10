import { useEffect, useState } from 'react'
import { version as CURRENT } from '../../../package.json'
import { UPSTREAM_REPO } from '../../config/app.js'
import { dismissVersion, latestVersion, repoLinks, repoReady, versionToShow } from '../../lib/update.js'
import styles from './teacher.module.css'

// 선생님 첫 화면 위의 "새 버전이 나왔어요" 알림. 원래 리러닝 저장소의 버전 번호만 읽는다(src/lib/update.js).
// 개발 서버에서는 묻지 않는다. 시험은 localStorage 'relearning:update-repo'에 저장소를 적어 켠다.
function whichRepo() {
  if (!import.meta.env.DEV) return UPSTREAM_REPO
  try {
    return localStorage.getItem('relearning:update-repo')
  } catch {
    return null
  }
}

// 화면을 오가도 한 번 연 페이지에서는 한 번만 묻는다
const asked = new Map()
function askOnce(repo) {
  if (!asked.has(repo)) asked.set(repo, latestVersion({ repo }))
  return asked.get(repo)
}

export default function UpdateNotice() {
  const [repo] = useState(whichRepo)
  const [latest, setLatest] = useState(null)

  useEffect(() => {
    if (!repoReady(repo)) return undefined
    let alive = true
    askOnce(repo).then((found) => {
      if (alive) setLatest(versionToShow({ current: CURRENT, latest: found }))
    })
    return () => {
      alive = false
    }
  }, [repo])

  if (!latest) return null
  const links = repoLinks(repo)
  return (
    <div className={styles.updateNotice} role="status" data-update-notice={latest}>
      <p>
        <b>리러닝 새 버전 {latest}</b>이 나왔어요. 지금 쓰는 버전은 {CURRENT}이에요.
      </p>
      <div className={styles.row}>
        <a className={styles.plain} href={links.howTo} target="_blank" rel="noreferrer" data-update-howto="">
          받는 방법
        </a>
        <a className={styles.plain} href={links.changes} target="_blank" rel="noreferrer" data-update-changes="">
          바뀐 점
        </a>
        <button
          type="button"
          className={styles.plain}
          data-update-dismiss=""
          onClick={() => {
            dismissVersion(latest)
            setLatest(null)
          }}
        >
          닫기
        </button>
      </div>
    </div>
  )
}
