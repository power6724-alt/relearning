import { useEffect, useRef, useState } from 'react'
import styles from './teacher.module.css'

/**
 * 확인 창 (window.confirm 대신). hooks.js의 useConfirm과 짝으로 쓴다: {confirm.props && <Confirm {...confirm.props} />}
 * @param {{
 *   message: string, detail?: string, okLabel?: string, cancelLabel?: string, danger?: boolean,
 *   mustType?: string, onOk: () => void, onCancel: () => void,
 * }} props
 *   mustType: 이 글자를 그대로 적어야 [확인]을 누를 수 있다(반 지우기처럼 되돌릴 수 없는 일)
 */
export default function Confirm({ message, detail, okLabel = '확인', cancelLabel = '취소', danger = false, mustType, onOk, onCancel }) {
  const [typed, setTyped] = useState('')
  const firstRef = useRef(null)
  const cancelCb = useRef(onCancel)
  useEffect(() => {
    cancelCb.current = onCancel
  })
  useEffect(() => {
    firstRef.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      if (e.key === 'Escape') cancelCb.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const ready = mustType === undefined || typed.trim() === mustType
  return (
    <div
      className={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <form
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={message}
        data-dialog=""
        onSubmit={(e) => {
          e.preventDefault()
          if (ready) onOk()
        }}
      >
        <p className={styles.dialogMessage} data-dialog-message="">
          {message}
        </p>
        {detail && <p>{detail}</p>}
        {mustType !== undefined && (
          <input ref={firstRef} className={styles.input} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={mustType} aria-label="확인하려면 그대로 적기" data-dialog-type="" />
        )}
        <div className={styles.dialogButtons}>
          <button ref={mustType === undefined ? firstRef : undefined} type="button" className={styles.plain} data-dialog-cancel="" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="submit" className={danger ? styles.danger : styles.primary} disabled={!ready} data-dialog-ok="">
            {okLabel}
          </button>
        </div>
      </form>
    </div>
  )
}
