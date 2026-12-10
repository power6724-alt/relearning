import { useEffect, useRef, useState } from 'react'
import { LINK_LIMITS, linkEntry } from '../../lib/links.js'
import { useAutoTitle } from '../../lib/useAutoTitle.js'
import boardStyles from './BoardPage.module.css'
import styles from './LinkView.module.css'

const TEXT = {
  youtube: { heading: '유튜브 영상 추가', address: '유튜브 주소', placeholder: 'https://youtu.be/…', hint: '유튜브에서 [공유] → [복사]한 주소를 붙여 넣으세요.' },
  link: { heading: '웹 주소 추가', address: '웹 주소', placeholder: 'https://…', hint: 'https://로 시작하는 주소만 쓸 수 있어요. 제목을 알아 오지 못하면 사이트 이름이 돼요.' },
}

/**
 * "+ 자료 추가"의 [유튜브]·[웹 URL]: 주소와 제목(비워도 됨)을 묻는 작은 창 (design 18.5).
 * 주소 검사와 안내 문구는 src/lib/links.js의 것을 그대로 쓴다.
 * @param {{ kind: 'youtube' | 'link', onSubmit: (link: { kind: string, title: string, url: string }) => string | null, onCancel: () => void }} props
 *   onSubmit: 더했으면 null, 못 더했으면 보여 줄 까닭
 */
export default function LinkDialog({ kind, onSubmit, onCancel }) {
  const text = TEXT[kind] ?? TEXT.link
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [error, setError] = useState('')
  const [tvOnly, setTvOnly] = useState(false)
  const autoTitle = useAutoTitle({ kind, url, title, setTitle })
  const addressRef = useRef(null)
  const cancelCb = useRef(onCancel)
  useEffect(() => {
    cancelCb.current = onCancel
  })
  useEffect(() => {
    addressRef.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      if (e.key === 'Escape') cancelCb.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const submit = (e) => {
    e.preventDefault()
    try {
      linkEntry({ kind, title, url }) // 주소 검사만 (맞지 않으면 까닭을 던진다)
    } catch (problem) {
      setError(problem.message)
      return
    }
    const failed = onSubmit({ kind, title: title.trim(), url: url.trim(), tvOnly: kind === 'youtube' && tvOnly })
    if (failed) setError(failed)
  }

  return (
    <div
      className={boardStyles.backdrop}
      data-dialog=""
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel()
      }}
    >
      <form className={`${boardStyles.dialog} ${styles.form}`} role="dialog" aria-modal="true" aria-label={text.heading} data-link-dialog={kind} onSubmit={submit} noValidate>
        <p className={boardStyles.dialogMessage}>{text.heading}</p>
        <label className={styles.label}>
          {text.address}
          <input
            ref={addressRef}
            className={styles.input}
            type="url"
            inputMode="url"
            autoComplete="off"
            placeholder={text.placeholder}
            maxLength={LINK_LIMITS.url + 20}
            value={url}
            data-link-url=""
            onChange={(e) => {
              setUrl(e.target.value)
              setError('')
            }}
          />
        </label>
        <label className={styles.label}>
          제목 (주소를 넣으면 저절로 채워져요. 고쳐도 돼요)
          <input
            className={styles.input}
            type="text"
            maxLength={LINK_LIMITS.title}
            value={title}
            data-link-title=""
            onChange={(e) => {
              autoTitle.edited()
              setTitle(e.target.value)
            }}
          />
        </label>
        {kind === 'youtube' && (
          <label className={styles.tvPick} data-tv-pick="">
            <input type="checkbox" checked={tvOnly} onChange={(e) => setTvOnly(e.target.checked)} data-tv-only-check="" />
            <span>선생님 화면(TV)에서만 재생 — 학생 태블릿에는 "선생님 화면을 보세요"만 보여요</span>
          </label>
        )}
        <p className={styles.hint}>{text.hint}</p>
        {error && (
          <p className={styles.error} role="alert" data-link-error="">
            {error}
          </p>
        )}
        <div className={boardStyles.dialogButtons}>
          <button type="button" className={boardStyles.cancelBtn} onClick={onCancel}>
            취소
          </button>
          <button type="submit" className={boardStyles.okBtn} data-link-submit="">
            추가
          </button>
        </div>
      </form>
    </div>
  )
}
