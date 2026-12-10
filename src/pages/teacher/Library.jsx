import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { bookFiles, parseFileRef } from '../../lib/bookFiles.js'
import { MAX_BOOK_BYTES, addBookFromFile, deleteStoreFile, kindOfFile, removeBook } from '../../lib/bookStore.js'
import { db } from '../../lib/firebase.js'
import Confirm from './Confirm.jsx'
import { useConfirm } from './hooks.js'
import styles from './teacher.module.css'
import lib from './library.module.css'

// 교재 라이브러리 창 (docs/board-design.md 19.8, 캡처 03-03).
// 왼쪽: 파일 올리기(끌어다 놓기·[파일 찾기]) + 올리는 줄들(하나씩 차례로). 오른쪽: 내 교재(새것부터), 검색, [미리보기], [지우기],
// 고르는 쓰임(pick)이면 체크와 [선택 항목 추가]. 올리는 동안 닫거나 페이지를 떠나면 먼저 묻는다.

const ACCEPT = '.pdf,.ppt,.pptx,application/pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation'
const RUNNING = new Set(['wait', 'read', 'upload', 'convert', 'fetch', 'save'])
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]):not([type="hidden"]), a[href], textarea, select'

const pad = (n) => String(n).padStart(2, '0')
/** 올린 시각: 이 기기 시각으로 YYYY-MM-DD HH:mm */
function formatAt(at) {
  if (!Number.isFinite(at)) return ''
  const d = new Date(at)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 올리기 전에 거절할 까닭 (없으면 '') */
function rejectOf(file) {
  if (!kindOfFile(file)) return 'PDF·PPT 파일만 올릴 수 있어요.'
  if (!(file.size > 0)) return '빈 파일이에요.'
  if (file.size > MAX_BOOK_BYTES) return '100MB까지 올릴 수 있어요.'
  return ''
}

/** 올리는 줄의 단계 글자 */
function stageText(row) {
  switch (row.state) {
    case 'wait':
      return '기다리는 중'
    case 'read':
      return '읽는 중…'
    case 'upload':
      return `올리는 중 ${Math.floor((row.fraction || 0) * 100)}%`
    case 'convert':
      return 'PDF로 바꾸는 중… 1~2분 걸릴 수 있어요'
    case 'fetch':
      return '쪽수를 읽는 중…'
    case 'save':
      return '목록에 넣는 중…'
    case 'done':
      return '끝'
    default:
      return row.message
  }
}

// 우리말이 아닌 오류 글자는 화면에 크게 보이지 않고 "자세히"로만
const plainMessage = (error, fallback) => (/[가-힣]/.test(error?.message ?? '') ? error.message : fallback)
const detailOf = (error) => String(error?.detail || (/[가-힣]/.test(error?.message ?? '') ? '' : error?.message ?? '')).slice(0, 300)

function FileIcon() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  )
}

/** 창 안에서 Tab이 밖으로 나가지 않게 한다 */
function trapTab(e, container) {
  if (e.key !== 'Tab' || !container) return
  const items = [...container.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length > 0)
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

/** [미리보기]: 교재를 받아(기기 보관함에 있으면 바로) 한 쪽씩 창에 맞춰 보여 준다. 닫으면 문서를 닫는다 */
function Preview({ book, onClose }) {
  const [phase, setPhase] = useState({ state: 'load', fraction: 0 }) // load | open | ready | error
  const [doc, setDoc] = useState(null)
  const [index, setIndex] = useState(0)
  const [drawn, setDrawn] = useState(-1)
  const boxRef = useRef(null)
  const canvasRef = useRef(null)
  const panelRef = useRef(null)
  const closeRef = useRef(null)
  const pageCount = doc?.pageCount ?? book.entry.n ?? 0
  const latest = useRef({ onClose, pageCount })
  useEffect(() => {
    latest.current = { onClose, pageCount }
  })

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      if (e.key === 'Escape') latest.current.onClose()
      else if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1))
      else if (e.key === 'ArrowRight') setIndex((i) => Math.min(latest.current.pageCount - 1, i + 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 받기 → 열기. 닫으면 받기를 그만두고(다른 곳이 받는 중이면 그쪽은 계속) 문서를 닫는다
  useEffect(() => {
    const controller = new AbortController()
    let live = true
    let opened = null
    ;(async () => {
      try {
        const blob = await bookFiles.fetchBook(book.entry.f, book.entry.b, {
          signal: controller.signal,
          onProgress: (fraction) => live && setPhase({ state: 'load', fraction }),
        })
        if (!live) return
        setPhase({ state: 'open', fraction: 1 })
        const { openPdfDocument } = await import('../../board/pdf/pdfDoc.js')
        const opening = await openPdfDocument(blob, { signal: controller.signal })
        if (!live) {
          opening.destroy()
          return
        }
        opened = opening
        setDoc(opening)
        setPhase({ state: 'ready', fraction: 1 })
      } catch (error) {
        if (live) setPhase({ state: 'error', message: plainMessage(error, '교재를 열지 못했어요.') })
      }
    })()
    return () => {
      live = false
      controller.abort()
      opened?.destroy()
    }
  }, [book])

  // 한 쪽을 창에 맞춰 그린다 (기기 배율만큼 또렷하게)
  useEffect(() => {
    if (!doc) return undefined
    let cancelled = false
    let handle = null
    ;(async () => {
      const size = await doc.pageSize(index)
      const box = boxRef.current
      if (cancelled || !box) return
      const scale = Math.min(box.clientWidth / size.width, box.clientHeight / size.height)
      const cssW = Math.max(1, Math.floor(size.width * scale))
      const cssH = Math.max(1, Math.floor(size.height * scale))
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      handle = doc.render(index, { widthPx: cssW * dpr })
      const pic = await handle.promise
      const canvas = canvasRef.current
      if (cancelled || !canvas) {
        pic.width = 0
        return
      }
      canvas.width = pic.width
      canvas.height = pic.height
      canvas.style.width = `${cssW}px`
      canvas.style.height = `${cssH}px`
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(pic, 0, 0)
      pic.width = 0 // pdf.js가 준 캔버스는 바로 놓아준다
      setDrawn(index)
    })().catch(() => {
      if (!cancelled) setPhase({ state: 'error', message: '이 쪽을 그리지 못했어요.' })
    })
    return () => {
      cancelled = true
      handle?.cancel()
    }
  }, [doc, index])

  const ready = phase.state === 'ready'
  return (
    <div
      className={`${styles.backdrop} ${lib.previewBackdrop}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section ref={panelRef} className={lib.preview} role="dialog" aria-modal="true" aria-label={`미리보기: ${book.name}`} data-book-preview={book.id} data-preview-state={phase.state} onKeyDown={(e) => trapTab(e, panelRef.current)}>
        <header className={lib.head}>
          <h3 className={lib.previewTitle}>{book.name}</h3>
          <button ref={closeRef} type="button" className={lib.closeBtn} aria-label="미리보기 닫기" title="닫기" data-preview-close="" onClick={onClose}>
            ✕
          </button>
        </header>
        <div ref={boxRef} className={lib.previewBox}>
          <canvas ref={canvasRef} className={lib.previewCanvas} hidden={!ready || drawn < 0} data-preview-drawn={drawn} />
          {phase.state === 'load' && (
            <p className={styles.muted} role="status" data-preview-progress="">
              교재를 받는 중… {Math.floor((phase.fraction || 0) * 100)}%
            </p>
          )}
          {phase.state === 'open' && (
            <p className={styles.muted} role="status">
              여는 중…
            </p>
          )}
          {phase.state === 'error' && (
            <p className={styles.error} role="alert" data-preview-error="">
              {phase.message}
            </p>
          )}
        </div>
        <footer className={lib.previewNav}>
          <button type="button" className={styles.plain} aria-label="앞쪽" disabled={!ready || index === 0} data-preview-prev="" onClick={() => setIndex((i) => Math.max(0, i - 1))}>
            ‹
          </button>
          <span className={lib.pageNo} data-preview-page="">
            {index + 1} / {pageCount}
          </span>
          <button type="button" className={styles.plain} aria-label="다음 쪽" disabled={!ready || index >= pageCount - 1} data-preview-next="" onClick={() => setIndex((i) => Math.min(pageCount - 1, i + 1))}>
            ›
          </button>
        </footer>
      </section>
    </div>
  )
}

/** 내 교재 한 줄 */
function BookRow({ book, pick, checked, busy, onToggle, onPreview, onRemove }) {
  return (
    <li
      className={`${lib.bookRow} ${pick ? lib.bookRowPick : ''} ${checked ? lib.bookRowOn : ''}`}
      data-book-row={book.id}
      data-checked={checked ? 'true' : 'false'}
      onClick={(e) => {
        // 줄 어디를 눌러도 체크가 바뀐다 (단추와 체크 상자 자체는 제 일을 한다)
        if (pick && !e.target.closest('button, input')) onToggle(book.id)
      }}
    >
      {pick && <input type="checkbox" className={lib.check} checked={checked} aria-label={`${book.name} 고르기`} data-book-check="" onChange={() => onToggle(book.id)} />}
      <span className={lib.thumb}>{book.th ? <img src={book.th} alt="" draggable={false} /> : <FileIcon />}</span>
      <span className={lib.bookName} data-book-name="">
        {book.name}
      </span>
      <span className={lib.bookPages} data-book-pages="">
        {book.entry.n}p
      </span>
      <span className={lib.bookAt}>{formatAt(book.at)}</span>
      <span className={lib.bookTools}>
        <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={busy} data-book-preview-open="" onClick={() => onPreview(book)}>
          미리보기
        </button>
        <button type="button" className={`${styles.plain} ${styles.mini} ${lib.removeBtn}`} disabled={busy} data-book-remove="" onClick={() => onRemove(book)}>
          지우기
        </button>
      </span>
    </li>
  )
}

/**
 * 교재 라이브러리 창.
 * @param {{
 *   uid: string, store: { key: string, url: string | null } | null | undefined, books: Array<object> | null,
 *   mode?: 'pick' | 'manage', onPick?: (books: Array<object>) => void, onClose: () => void,
 * }} props
 *   store: useStore의 값(url이 없으면 연결 안내만). books: useBooks의 목록(null이면 받는 중).
 *   mode: 'pick'이면 체크와 [선택 항목 추가] → onPick(고른 교재들, 목록 순서). 'manage'면 올리기·미리보기·지우기만
 */
export default function Library({ uid, store, books, mode = 'manage', onPick, onClose }) {
  const pick = mode === 'pick'
  const connected = Boolean(store?.url)
  const confirm = useConfirm()
  const [rows, setRows] = useState([]) // 올리는 줄: { id, file, name, state, fraction, message, detail }
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [previewing, setPreviewing] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [note, setNote] = useState(null) // { text, bad }
  const [dragging, setDragging] = useState(false)
  const running = useRef(null) // { id, controller }
  const queue = useRef([]) // 기다리는 파일 { id, file }
  const latestStore = useRef(store)
  const seq = useRef(0)
  const inputRef = useRef(null)
  const panelRef = useRef(null)
  const closeRef = useRef(null)
  const uploading = rows.some((row) => RUNNING.has(row.state))

  const patchRow = (id, patch) => setRows((old) => old.map((row) => (row.id === id ? { ...row, ...patch } : row)))

  // 기다리는 파일을 하나씩 올린다 (하나가 끝나면 다음 것)
  const pump = () => {
    if (running.current || queue.current.length === 0) return
    const next = queue.current.shift()
    const controller = new AbortController()
    running.current = { id: next.id, controller }
    patchRow(next.id, { state: kindOfFile(next.file) === 'pdf' ? 'read' : 'upload', fraction: 0 })
    addBookFromFile(db, uid, latestStore.current, next.file, {
      signal: controller.signal,
      onStage: ({ stage, fraction }) => !controller.signal.aborted && patchRow(next.id, { state: stage, fraction: fraction ?? 0 }),
    })
      .then(
        () => patchRow(next.id, { state: 'done', fraction: 1 }),
        (error) => {
          if (controller.signal.aborted) return
          patchRow(next.id, { state: 'error', message: plainMessage(error, '올리지 못했어요. 잠시 뒤 다시 해 보세요.'), detail: detailOf(error) })
        },
      )
      .finally(() => {
        running.current = null
        if (!controller.signal.aborted) pump()
      })
  }

  const addFiles = (fileList) => {
    const list = [...(fileList ?? [])].map((file) => {
      seq.current += 1
      const why = rejectOf(file)
      return { id: seq.current, file, name: file.name, state: why ? 'rejected' : 'wait', fraction: 0, message: why, detail: '' }
    })
    if (list.length === 0) return
    setRows((old) => [...old, ...list])
    for (const row of list) if (row.state === 'wait') queue.current.push({ id: row.id, file: row.file })
    pump()
  }

  const retryRow = (row) => {
    patchRow(row.id, { state: 'wait', message: '', detail: '' })
    queue.current.push({ id: row.id, file: row.file })
    pump()
  }

  useEffect(() => {
    latestStore.current = store
  })
  // 창이 사라지면 올리던 것을 그만둔다
  useEffect(
    () => () => {
      queue.current = []
      running.current?.controller.abort()
    },
    [],
  )

  // 올리는 동안 창을 닫거나 새로고침하면 브라우저가 묻는다
  useEffect(() => {
    if (!uploading) return undefined
    const onBeforeUnload = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [uploading])

  // 창이 닫히기 전에(닫기·고르기 모두): 올리는 중이면 묻고, 닫아도 되면 올리던 것을 그만둔다
  const mayLeave = async (okLabel) => {
    if (uploading) {
      const ok = await confirm.ask({ message: '올리는 중인 파일이 있어요.', detail: '지금 닫으면 올리던 파일은 내 교재에 들어가지 않아요.', okLabel, cancelLabel: '계속 올리기', danger: true })
      if (!ok) return false
    }
    queue.current = []
    running.current?.controller.abort()
    return true
  }
  const requestClose = async () => {
    if (await mayLeave('닫기')) onClose()
  }
  // [선택 항목 추가]도 창을 닫으므로 닫기와 같이 묻는다 (고른 것은 묻는 동안 그대로)
  const requestPick = async () => {
    const chosen = picked
    if (chosen.length > 0 && (await mayLeave('추가하고 닫기'))) onPick?.(chosen)
  }

  // Esc: 확인 창·미리보기가 떠 있으면 그쪽이 받는다
  const latest = useRef({ requestClose, blocked: false })
  useEffect(() => {
    latest.current = { requestClose, blocked: Boolean(confirm.props || previewing) }
  })
  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      if (e.key === 'Escape' && !latest.current.blocked) latest.current.requestClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (books ?? []).filter((book) => !q || book.name.toLowerCase().includes(q))
  }, [books, query])
  // 지워진 교재는 고른 것에서도 빠진다
  const picked = (books ?? []).filter((book) => selected.has(book.id))

  const toggle = (id) =>
    setSelected((old) => {
      const next = new Set(old)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const remove = async (book) => {
    if (removing) return
    const ok = await confirm.ask({ message: '이 교재를 지울까요?', detail: '이 교재를 넣어 둔 수업에서는 새로 받을 수 없게 돼요.', okLabel: '지우기', danger: true })
    if (!ok) return
    setRemoving(book.id)
    setNote(null)
    try {
      await removeBook(db, uid, book.id)
      setSelected((old) => {
        const next = new Set(old)
        next.delete(book.id)
        return next
      })
      const ref = parseFileRef(book.entry.f)
      bookFiles.dropBook(book.entry.f)
      try {
        await deleteStoreFile(store, ref?.f)
      } catch {
        setNote({ text: '목록에서는 지웠어요. 드라이브의 파일은 지우지 못했어요.', bad: true })
      }
    } catch (error) {
      setNote({ text: plainMessage(error, '지우지 못했어요. 잠시 뒤 다시 해 보세요.'), bad: true })
    }
    setRemoving(null)
  }

  return (
    <div
      className={styles.backdrop}
      data-dialog=""
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose()
      }}
    >
      <section ref={panelRef} className={lib.window} role="dialog" aria-modal="true" aria-label="교재 라이브러리" data-library={mode} onKeyDown={(e) => trapTab(e, panelRef.current)}>
        <header className={lib.head}>
          <h2 className={lib.title}>교재 라이브러리</h2>
          <button ref={closeRef} type="button" className={lib.closeBtn} aria-label="닫기" title="닫기" data-library-close="" onClick={requestClose}>
            ✕
          </button>
        </header>

        {!connected ? (
          <div className={lib.notConnected} data-library-unconnected="">
            {store === undefined ? (
              <p className={styles.muted} role="status">
                불러오는 중…
              </p>
            ) : (
              <>
                <p>교재 저장소를 먼저 연결해 주세요</p>
                <Link to="/t/settings" className={styles.primary} data-library-settings="">
                  설정으로 가기
                </Link>
              </>
            )}
          </div>
        ) : (
          <div className={lib.body}>
            <div
              className={`${lib.upload} ${dragging ? lib.uploadDrag : ''}`}
              data-upload-zone=""
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                addFiles(e.dataTransfer?.files)
              }}
            >
              <div className={lib.uploadIntro}>
                <span className={lib.uploadIcon}>
                  <FileIcon />
                </span>
                <strong>파일 올리기</strong>
                <span className={styles.small}>파일을 여기로 끌어다 놓거나 [파일 찾기]를 눌러 골라 주세요.</span>
                <button type="button" className={styles.primary} onClick={() => inputRef.current?.click()}>
                  파일 찾기
                </button>
                <input
                  ref={inputRef}
                  type="file"
                  multiple
                  accept={ACCEPT}
                  hidden
                  data-book-input=""
                  onChange={(e) => {
                    addFiles(e.target.files)
                    e.target.value = '' // 같은 파일을 다시 골라도 알 수 있게
                  }}
                />
                <span className={`${styles.muted} ${styles.small}`}>PDF·PPT 파일, 100MB까지</span>
                <span className={`${styles.muted} ${styles.small}`}>PPT는 PDF로 바뀌어요(애니메이션은 빠져요). 글꼴이 달라 보이면 파워포인트에서 PDF로 저장해 올려 주세요.</span>
              </div>
              {rows.length > 0 && (
                <ul className={lib.queue} aria-label="올리는 파일">
                  {rows.map((row) => (
                    <li key={row.id} className={lib.queueRow} data-upload-row="" data-upload-state={row.state}>
                      <span className={lib.queueName}>{row.name}</span>
                      <span className={row.state === 'error' || row.state === 'rejected' ? lib.badText : row.state === 'done' ? lib.okText : styles.muted} data-upload-stage="">
                        {stageText(row)}
                      </span>
                      {row.state === 'upload' && (
                        <span className={lib.bar}>
                          <span className={lib.barFill} style={{ width: `${Math.floor((row.fraction || 0) * 100)}%` }} />
                        </span>
                      )}
                      {row.state === 'error' && (
                        <>
                          {row.detail && <span className={lib.detail}>{row.detail}</span>}
                          <button type="button" className={`${styles.plain} ${styles.mini}`} data-upload-retry="" onClick={() => retryRow(row)}>
                            다시
                          </button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className={lib.mine}>
              <div className={lib.mineHead}>
                <h3 className={lib.mineTitle}>내 교재</h3>
                <input type="search" className={`${styles.input} ${lib.search}`} placeholder="교재 제목 검색" aria-label="교재 제목 검색" value={query} data-book-search="" onChange={(e) => setQuery(e.target.value)} />
              </div>
              {note && (
                <p className={note.bad ? styles.error : styles.done} role="status" data-library-note="">
                  {note.text}
                </p>
              )}
              {books === null ? (
                <p className={styles.muted} role="status">
                  불러오는 중…
                </p>
              ) : books.length === 0 ? (
                <p className={styles.muted} data-library-empty="">
                  아직 올린 교재가 없어요. 왼쪽에서 PDF나 PPT를 올려 보세요.
                </p>
              ) : shown.length === 0 ? (
                <p className={styles.muted}>찾는 교재가 없어요.</p>
              ) : (
                <ul className={lib.books}>
                  {shown.map((book) => (
                    <BookRow key={book.id} book={book} pick={pick} checked={selected.has(book.id)} busy={removing === book.id} onToggle={toggle} onPreview={setPreviewing} onRemove={remove} />
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {pick && connected && (
          <footer className={lib.foot}>
            <span className={`${styles.muted} ${styles.small}`}>{picked.length > 0 ? `${picked.length}개 골랐어요` : ''}</span>
            <button type="button" className={styles.primary} disabled={picked.length === 0} data-book-add="" onClick={requestPick}>
              선택 항목 추가
            </button>
          </footer>
        )}
      </section>
      {previewing && <Preview key={previewing.id} book={previewing} onClose={() => setPreviewing(null)} />}
      {confirm.props && <Confirm {...confirm.props} />}
    </div>
  )
}
