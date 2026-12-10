import { useEffect, useRef } from 'react'
import styles from './BoardPage.module.css'

/**
 * 앱 안의 확인 창 (window.confirm 대신). 버튼은 click에서만 동작한다(손바닥 규칙).
 * @param {{ message: string, detail?: string, okLabel?: string, cancelLabel?: string, danger?: boolean, onOk: () => void, onCancel: () => void }} props
 */
export default function ConfirmDialog({ message, detail, okLabel = '확인', cancelLabel = '취소', danger = false, onOk, onCancel }) {
  const cancelRef = useRef(null)
  const cancelCb = useRef(onCancel)
  useEffect(() => {
    cancelCb.current = onCancel
  })
  useEffect(() => {
    cancelRef.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      if (e.key === 'Escape') cancelCb.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div
      className={styles.backdrop}
      data-dialog=""
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <div className={styles.dialog} role="alertdialog" aria-modal="true" aria-label={message}>
        <p className={styles.dialogMessage}>{message}</p>
        {detail && <p className={styles.dialogDetail}>{detail}</p>}
        <div className={styles.dialogButtons}>
          <button ref={cancelRef} type="button" className={styles.cancelBtn} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className={danger ? styles.dangerBtn : styles.okBtn} onClick={onOk}>
            {okLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
