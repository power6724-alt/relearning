import { useEffect, useRef, useState } from 'react'
import Icon from './icons.jsx'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

/**
 * 파일이 없는 PDF 쪽의 가운데에 놓는 안내와 [PDF 파일 열기] (design 16.6, 16.7).
 * 종이 위라서 불투명한 상자에 담는다 (10장). 필기는 그대로 보이고 쓸 수도 있다.
 * 교재 자료(fileRef가 있음)는 저절로 받는 중이면 진행률만, 받지 못했으면 [다시 받기]와 [이 기기의 파일 열기]를 보인다 (19.7).
 */
function NoFileBox({ engine, image, role, onFilePicker, books, noFileText }) {
  const fileRef = useRef(null)
  const pickedFor = useRef(null) // [PDF 파일 열기]를 누른 순간의 자료
  // 파일 고르는 창이 떠 있는 동안을 바깥(수업 화면)에 알린다: 그동안은 "화면을 벗어남"으로 치지 않는다.
  // 창이 닫힌 것은 파일을 골랐을 때(change), 취소했을 때(cancel)로 안다. 둘 다 알려 주지 않는 브라우저도 있어서
  // 화면이 다시 앞에 왔을 때(focus, 다시 보임)에도 조금 뒤 닫힌 것으로 친다
  const pickerRef = useRef(onFilePicker)
  const stopPick = useRef(null)
  useEffect(() => {
    pickerRef.current = onFilePicker
  })
  useEffect(() => () => stopPick.current?.(), [])
  const startPick = () => {
    if (!pickerRef.current || stopPick.current) return
    let timer = 0
    const end = () => stopPick.current?.()
    const onBack = () => {
      if (document.visibilityState !== 'visible') return
      window.clearTimeout(timer)
      timer = window.setTimeout(end, 1000) // 고른 파일(change)이 조금 늦게 올 수 있다
    }
    const input = fileRef.current
    input?.addEventListener('cancel', end)
    window.addEventListener('focus', onBack)
    document.addEventListener('visibilitychange', onBack)
    stopPick.current = () => {
      stopPick.current = null
      window.clearTimeout(timer)
      input?.removeEventListener('cancel', end)
      window.removeEventListener('focus', onBack)
      document.removeEventListener('visibilitychange', onBack)
      pickerRef.current?.(false)
    }
    pickerRef.current(true)
  }
  const materialId = useBoardState(engine, (s) => s.materialId)
  const opening = useBoardState(engine, (s) => s.materials.find((m) => m.id === s.materialId)?.status === 'loading')
  const pdfSupported = useBoardState(engine, (s) => s.pdfSupported)
  const isBook = useBoardState(engine, (s) => Boolean(s.materials.find((m) => m.id === s.materialId)?.fileRef))
  const book = isBook ? (books?.status[materialId] ?? { state: 'loading', fraction: 0 }) : null
  if (book && book.state !== 'error') {
    // 받는 중(또는 받아서 붙이는 중): 단추 없이 진행률만
    const percent = Math.min(100, Math.floor(book.fraction * 100))
    return (
      <div className={styles.noFileBox} style={{ left: image.x + image.w / 2, top: image.y + image.h / 2 }} data-nofile="" data-book-state="loading">
        <p>{book.state === 'ready' ? '교재를 여는 중…' : `교재를 받는 중… ${percent}%`}</p>
        <div className={styles.bookBar} aria-hidden="true">
          <div className={styles.bookBarFill} style={{ width: `${percent}%` }} />
        </div>
      </div>
    )
  }
  return (
    <div className={styles.noFileBox} style={{ left: image.x + image.w / 2, top: image.y + image.h / 2 }} data-nofile="" data-book-state={book ? 'error' : undefined}>
      {book ? (
        <>
          <p>{book.message || '교재를 받지 못했어요'}</p>
          <button type="button" className={styles.noFileBtn} data-book-retry="" onClick={() => books?.retry(materialId)}>
            <Icon name="rotateRight" size={20} />
            다시 받기
          </button>
        </>
      ) : (
        <p>{noFileText ?? (role === 'teacher' ? '이 자료의 PDF 파일을 이 기기에서 다시 열어 주세요' : '선생님과 같은 PDF 파일을 이 기기에서 열어 주세요')}</p>
      )}
      <button type="button" className={book ? styles.noFileBtnPlain : styles.noFileBtn} disabled={opening || !pdfSupported}
        onClick={() => {
          pickedFor.current = materialId
          startPick()
          fileRef.current?.click()
        }}
      >
        <Icon name="file" size={20} />
        {opening ? '여는 중…' : book ? '이 기기의 파일 열기' : 'PDF 파일 열기'}
      </button>
      {!pdfSupported && <p className={styles.noFileNote}>이 브라우저에서는 PDF를 열 수 없어요. 크롬을 최신 버전으로 업데이트해 주세요.</p>}
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        data-attach-input=""
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = '' // 같은 파일을 다시 골라도 열리게
          stopPick.current?.()
          // 결과(쪽수가 다름, 다른 파일일 수 있음)는 엔진이 notice로 알려 준다.
          // 파일을 고르는 동안 선생님이 다른 자료로 옮겼으면 붙이지 않는다 (엔진이 "지금 보는 자료가 아니다"로 거절한다).
          // 그대로 붙이면 다른 자료에 이 파일이 붙어, 선생님 필기가 엉뚱한 쪽 위에 보인다
          if (file) engine.attachPdfFile(pickedFor.current ?? materialId, file)
        }}
      />
    </div>
  )
}

/**
 * 페이지 넘김 버튼(카드 왼쪽·오른쪽 가장자리 가운데)과 카드 아래 줄(좌로 회전, 쪽 번호, 우로 회전).
 * 판 좌표(bu)로 오버레이 안에 놓고, --inv로 확대해도 화면에서 같은 크기를 유지한다.
 * 학생 화면: 회전 버튼이 없고, 함께보기가 켜져 있으면 쪽 번호만 보인다(넘김 버튼·입력칸 없음. design 16.7).
 * @param {{ engine: object, role?: 'solo' | 'teacher' | 'student', onFilePicker?: (open: boolean) => void, books?: ReturnType<typeof import('./useBookFiles.js').useBookFiles>, noFileText?: string, canRotate?: boolean }} props
 *   onFilePicker: [PDF 파일 열기]의 파일 고르는 창이 열릴 때 true, 닫힐 때 false. books: 교재를 받는 상태와 [다시 받기] (useBookFiles)
 *   noFileText: 파일이 없는 PDF 상자의 안내 (주지 않으면 역할에 맞는 기본 문구. 필기 열람 창이 자기 문구를 넣는다)
 *   canRotate: 회전 단추를 보일까 (주지 않으면 학생이 아닐 때. 모둠 판은 쪽 회전이 없어 false를 준다)
 */
export default function PageControls({ engine, role = 'solo', onFilePicker, books, noFileText, canRotate }) {
  const page = useBoardState(engine, (s) => s.page)
  const pageIndex = useBoardState(engine, (s) => s.pageIndex)
  const pageCount = useBoardState(engine, (s) => s.pageCount)
  const follow = useBoardState(engine, (s) => s.follow)
  const [text, setText] = useState(null) // 입력 중인 글자 (null이면 지금 쪽 번호를 보여 준다)
  const student = role === 'student'
  const rotate = canRotate ?? !student
  const fixed = student && follow // 선생님을 따라보는 중: 스스로 넘기지 못한다
  // 입력칸이 사라지면(함께보기가 켜짐) 치다 만 글자를 버린다. 안 그러면 다시 나타났을 때 엉뚱한 쪽 번호가 보인다
  if (fixed && text !== null) setText(null)
  if (!page.layout) return null
  const { card, footer } = page.layout
  const midY = card.y + card.h / 2

  const commit = (input) => {
    const n = Number(text)
    if (text && Number.isInteger(n) && n >= 1 && n <= pageCount && n - 1 !== pageIndex) engine.goToPage(n - 1)
    setText(null)
    input.blur()
  }

  return (
    <>
      {!fixed && pageIndex > 0 && (
        <button
          type="button"
          className={styles.pageBtn}
          style={{ left: card.x, top: midY }}
          aria-label="이전 페이지"
          title="이전 페이지"
          data-page-btn="prev"
          onClick={() => engine.prevPage()}
        >
          <Icon name="chevronLeft" size={28} />
        </button>
      )}
      {!fixed && pageIndex < pageCount - 1 && (
        <button
          type="button"
          className={styles.pageBtn}
          style={{ left: card.x + card.w, top: midY }}
          aria-label="다음 페이지"
          title="다음 페이지"
          data-page-btn="next"
          onClick={() => engine.nextPage()}
        >
          <Icon name="chevronRight" size={28} />
        </button>
      )}
      <div className={styles.footerChip} style={{ left: footer.x + footer.w / 2, top: footer.y + footer.h / 2 }} data-footer-chip="">
        {rotate && (
          <button type="button" className={styles.rotateBtn} aria-label="좌로 회전" title="좌로 회전" onClick={() => engine.rotatePage(-1)}>
            <Icon name="rotateLeft" size={20} />
          </button>
        )}
        {fixed ? (
          <span className={styles.pageNow} aria-label="쪽 번호" data-page-now="">
            {pageIndex + 1}
          </span>
        ) : (
          <input
            className={styles.pageInput}
            inputMode="numeric"
            enterKeyHint="go"
            aria-label="쪽 번호"
            value={text ?? String(pageIndex + 1)}
            // 닿는 순간이 아니라 click에서 포커스를 준다: 손바닥 규칙은 click만 막을 수 있어서, 이렇게 해야
            // 펜으로 쓰는 중에 손바닥이 이 칸에 닿아도 화면 키보드가 올라오지 않는다
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.currentTarget.focus()
              e.currentTarget.select()
            }}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setText(e.target.value.replace(/\D/g, '').slice(0, 4))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit(e.currentTarget)
              else if (e.key === 'Escape') {
                setText(null)
                e.currentTarget.blur()
              }
            }}
            onBlur={() => setText(null)}
          />
        )}
        <span className={styles.pageTotal}>/ {pageCount}</span>
        {rotate && (
          <button type="button" className={styles.rotateBtn} aria-label="우로 회전" title="우로 회전" onClick={() => engine.rotatePage(1)}>
            <Icon name="rotateRight" size={20} />
          </button>
        )}
      </div>
      {page.status === 'nofile' && page.layout.image && <NoFileBox engine={engine} image={page.layout.image} role={role} onFilePicker={onFilePicker} books={books} noFileText={noFileText} />}
    </>
  )
}
