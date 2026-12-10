import { useEffect } from 'react'
import Icon from './icons.jsx'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

const NOTICE_MS = 5000

/**
 * 알림: 엔진의 notice(닫거나 5초 뒤 사라짐)와 화면에서 띄우는 짧은 알림.
 * @param {{ engine: object | null, toasts: { id: number, message: string }[] }} props
 */
export default function Toast({ engine, toasts }) {
  const notice = useBoardState(engine, (s) => s.notice)
  useEffect(() => {
    if (!notice || !engine) return undefined
    const timer = setTimeout(() => engine.dismissNotice(notice.id), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [engine, notice])
  if (!notice && !toasts.length) return null
  return (
    <div className={styles.toasts} role="status" aria-live="polite">
      {notice && (
        <div className={`${styles.toast} ${notice.kind === 'error' ? styles.toastError : ''}`} data-notice={notice.kind}>
          <span>{notice.message}</span>
          <button type="button" className={styles.toastClose} aria-label="알림 닫기" onClick={() => engine.dismissNotice(notice.id)}>
            <Icon name="close" size={16} />
          </button>
        </div>
      )}
      {toasts.map((t) => (
        <div key={t.id} className={styles.toast} data-toast="">
          <span>{t.message}</span>
        </div>
      ))}
    </div>
  )
}
