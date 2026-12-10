import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router'
import { readJoin } from '../../lib/entry.js'
import { db } from '../../lib/firebase.js'
import LiveShell from '../live/LiveShell.jsx'
import { useUid } from './hooks.js'
import styles from './entry.module.css'

/**
 * 반 고르기 (/j/{입장코드}. docs/board-design.md 17.7): 교실 QR을 찍으면 오는 곳. 그 선생님의 반 목록에서 내 반을 고르면 /c/{반}으로 간다.
 */
export default function JoinPage() {
  const { code = '' } = useParams()
  const { uid, problem } = useUid()
  const [seq, setSeq] = useState(0) // [다시 시도]를 누르면 다시 읽는다
  const [answer, setAnswer] = useState(null) // { key, join } | { key, message }
  const key = `${code}/${seq}`
  useEffect(() => {
    if (!uid) return undefined
    let cancelled = false
    readJoin(db, code).then(
      (join) => !cancelled && setAnswer({ key, join }),
      (error) => !cancelled && setAnswer({ key, message: error?.message || '반 목록을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.' }),
    )
    return () => {
      cancelled = true
    }
  }, [uid, code, key])
  const now = answer && answer.key === key ? answer : null

  let body
  if (problem || now?.message) {
    body = (
      <>
        <h1 className={styles.title}>{problem ? '들어갈 준비를 하지 못했어요' : '반 목록을 불러오지 못했어요'}</h1>
        <p data-join-error="">{problem || now.message}</p>
        <button type="button" className={styles.submit} onClick={() => (problem ? window.location.reload() : setSeq((n) => n + 1))}>
          다시 시도
        </button>
      </>
    )
  } else if (!now) {
    body = (
      <h1 className={styles.title} role="status">
        반 목록을 불러오는 중…
      </h1>
    )
  } else if (!now.join) {
    body = (
      <div data-join-unknown="">
        <h1 className={styles.title}>주소를 다시 확인해 주세요</h1>
        <p>이 주소로는 반을 찾을 수 없어요. 교실의 QR 코드를 다시 찍어 주세요.</p>
      </div>
    )
  } else if (now.join.classes.length === 0) {
    body = (
      <>
        <h1 className={styles.title}>아직 반이 없어요</h1>
        <p>선생님이 반을 만들면 여기에 나와요.</p>
      </>
    )
  } else {
    body = (
      <>
        <h1 className={styles.title}>우리 반을 골라 주세요</h1>
        <ul className={styles.classList}>
          {now.join.classes.map((item) => (
            <li key={item.id}>
              <Link to={`/c/${item.id}`} className={styles.classBtn} data-class-pick={item.id}>
                {item.name}
              </Link>
            </li>
          ))}
        </ul>
      </>
    )
  }
  return (
    <LiveShell>
      <section className={styles.card} data-join-page="">
        {body}
      </section>
    </LiveShell>
  )
}
