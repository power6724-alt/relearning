import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createBoardEngine } from '../../board/BoardEngine.js'
import { UI } from '../../board/config.js'
import { isRemovedEntry, parseEntry } from '../../board/engine/materials.js'
import { createRtdbStore } from '../../board/store/rtdbStore.js'
import { db } from '../../lib/firebase.js'
import { groupScope } from '../../lib/groups.js'
import { useFullscreen, usePageGuards } from '../board/hooks.js'
import Icon from '../board/icons.jsx'
import PageControls from '../board/PageControls.jsx'
import Toast from '../board/Toast.jsx'
import { useBoardState } from '../board/useBoardState.js'
import { useBookFiles } from '../board/useBookFiles.js'
import ZoomBadge from '../board/ZoomBadge.jsx'
import boardStyles from '../board/BoardPage.module.css'
import { useHistoryClose } from './historyClose.js'
import styles from './viewer.module.css'

// 필기 열람 (docs/board-design.md 20.4, 캡처 05-03): 지난 수업의 교재 하나를 크게 띄우고 "누구의 필기"를 골라 본다.
// 화면 위에 뜨는 큰 창이다(data-dialog: 아래 화면의 단축키가 쉰다). 판은 엔진이 그리고, 엔진의 역할은 'review'라
// 고른 사람의 층 하나만 보이며 아무것도 쓰지 않는다. 저장소도 'review'라 어디에도 쓰지 않는다.
// [PDF]는 그 사람의 필기를 얹은 PDF를 만들어 내려받는다(src/lib/reviewPdf.js, pdf-lib은 누를 때에야 불러온다).
// 모둠 판(22.5 "클래스보드")이면 저장소가 그 모둠의 자리만 읽고(scope), 엔진이 쓴 사람 모두의 층을 함께 보여 준다:
// "누구의 필기" 고르기가 없고, 자료가 둘(교재·화이트보드 + 더한 화이트보드)이면 위에 자료 탭, [PDF]도 모든 사람의 필기를 얹는다.

const MSG_MISSING = '이 자료를 찾지 못했어요'
const MSG_FAILED = '자료를 열지 못했어요. 잠시 뒤 다시 열어 주세요.'
const MSG_PDF_FAILED = 'PDF를 만들지 못했어요. 다시 해 보세요.'
const MSG_NO_FILE = '이 자료의 PDF 파일을 이 기기에서 열어 주세요' // 교재가 아닌 옛 PDF (20.4)

// 판서 화면과 같은 버튼 크기 등 (오버레이의 쪽 넘김 버튼이 이 값을 쓴다)
const CSS_VARS = {
  '--active': UI.active,
  '--active-bg': UI.activeBg,
  '--rail-btn': `${UI.toolbarButtonPx}px`,
  '--page-btn': `${UI.pageButtonPx}px`,
}

const NO_TOASTS = []
/** 사람 키 → 엔진의 show ('t'는 선생님 층, 그 밖은 그 학생의 층) */
const showOf = (key) => (key === 't' ? { kind: 't' } : { kind: 's', owner: key })

/** 아래 줄의 쪽 넘김: ‹ 3 / 11 › */
function PageNav({ engine }) {
  const pageIndex = useBoardState(engine, (s) => s.pageIndex)
  const pageCount = useBoardState(engine, (s) => s.pageCount)
  return (
    <div className={styles.group}>
      <button type="button" className={styles.arrow} aria-label="이전 쪽" disabled={pageIndex <= 0} data-review-page="prev" onClick={() => engine.prevPage()}>
        <Icon name="chevronLeft" size={22} />
      </button>
      <span className={styles.pageText} data-review-page-text="">
        {pageIndex + 1} / {pageCount}
      </span>
      <button type="button" className={styles.arrow} aria-label="다음 쪽" disabled={pageIndex >= pageCount - 1} data-review-page="next" onClick={() => engine.nextPage()}>
        <Icon name="chevronRight" size={22} />
      </button>
    </div>
  )
}

/** 오른쪽 도구: 이동(늘 골라져 있다), 확대, 화면 맞춤, 축소 */
function ToolColumn({ engine }) {
  return (
    <div className={`${boardStyles.rail} ${boardStyles.railRight}`} data-review-tools="">
      <div className={boardStyles.railScroll}>
        <button type="button" className={`${boardStyles.railBtn} ${boardStyles.selected}`} aria-label="화면 이동" title="화면 이동" aria-pressed="true">
          <Icon name="move" />
        </button>
        <button type="button" className={boardStyles.railBtn} aria-label="화면 확대" title="화면 확대" data-review-zoom="in" onClick={() => engine.zoomIn()}>
          <Icon name="zoomIn" />
        </button>
        <button type="button" className={boardStyles.railBtn} aria-label="화면에 맞춤" title="화면에 맞춤" data-review-zoom="fit" onClick={() => engine.fit()}>
          <Icon name="fit" />
        </button>
        <button type="button" className={boardStyles.railBtn} aria-label="화면 축소" title="화면 축소" data-review-zoom="out" onClick={() => engine.zoomOut()}>
          <Icon name="zoomOut" />
        </button>
      </div>
    </div>
  )
}

/**
 * 필기 열람 창.
 * @param {{
 *   room: string, materialId: string, title?: string,
 *   people: Array<{ key: string, label: string }>, initialPerson?: string, onClose: () => void,
 *   group?: { act: string, g: string, authors: string[], label: string } | null,
 * }} props
 *   room: 방 코드. materialId: 열 교재(PDF·화이트보드) 자료 키. title: 창 위의 제목(없으면 자료 제목).
 *   people: "누구의 필기" 목록. key는 't'(선생님) 또는 학생 층의 키('u' + 학번). 첫 사람이 처음 값(initialPerson이 없을 때).
 *   onClose: [닫기]·Esc
 *   group: 모둠 판을 볼 때 { act: 모둠 수업 자료 키, g: 모둠 키, authors: 쓴 사람 키들, label: "1모둠" }. materialId는 그 모둠 판의 자료(m1·m2)
 */
export default function Viewer({ room, materialId, title = '', people = [], initialPerson, onClose, group = null }) {
  const rootRef = useRef(null)
  const stageRef = useRef(null)
  const mainRef = useRef(null)
  const liveRef = useRef(null)
  const overlayRef = useRef(null)
  const [session, setSession] = useState(null) // { engine, store }
  const [problem, setProblem] = useState('') // 열지 못한 까닭 (사람이 읽는 글)
  const [person, setPerson] = useState(() => (people.some((p) => p.key === initialPerson) ? initialPerson : (people[0]?.key ?? 't')))
  const personRef = useRef(person)
  const [pdf, setPdf] = useState(null) // { done, total, controller } 만드는 중
  const [pdfError, setPdfError] = useState('')
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  const engine = session?.engine ?? null
  const [current, setCurrent] = useState(materialId) // 보는 자료 (모둠 판은 탭으로 바꾼다)
  const [openedId, setOpenedId] = useState(materialId)
  if (openedId !== materialId) {
    setOpenedId(materialId)
    setCurrent(materialId)
  }
  const groupKey = group ? `${group.act}/${group.g}` : ''
  const authorsKey = group ? [...group.authors].sort().join(',') : ''
  const groupRef = useRef(group)
  useEffect(() => {
    groupRef.current = group
  })

  // 저장소 → 자료 목록을 받으면 → 엔진. 닫을 때는 엔진 → 저장소 순으로 없앤다 (StrictMode에서는 만들기 → 없애기 → 만들기)
  useEffect(() => {
    let cancelled = false
    let created = null
    let store = null
    const forGroup = groupRef.current
    try {
      store = createRtdbStore({ db, room, role: 'review', ...(forGroup ? { scope: groupScope(room, forGroup.act, forGroup.g) } : {}) })
    } catch {
      // 방 코드가 맞지 않는다: 알리기만 한다 (그리는 도중에 상태를 바꾸지 않게 한 박자 뒤에)
      Promise.resolve().then(() => !cancelled && setProblem(MSG_FAILED))
      return () => {
        cancelled = true
      }
    }
    const mats = store.doc('mats')
    mats.whenReady().then(
      () => {
        if (cancelled) return
        const text = mats.get(materialId)
        const entry = isRemovedEntry(text) ? null : parseEntry(text)
        // 링크 자료는 여기서 열지 않는다 (수업 보드가 새 창으로 연다)
        if (!entry || (entry.kind !== 'pdf' && entry.kind !== 'whiteboard')) {
          setProblem(MSG_MISSING)
          return
        }
        created = createBoardEngine({
          rootEl: rootRef.current,
          stageEl: stageRef.current,
          mainCanvas: mainRef.current,
          liveCanvas: liveRef.current,
          overlayEl: overlayRef.current,
          editorEl: null,
          store,
          role: 'review',
          ...(forGroup ? { authors: [...forGroup.authors] } : { show: showOf(personRef.current) }),
        })
        created.selectMaterial(materialId)
        setSession({ engine: created, store })
        if (import.meta.env.DEV) window.__reviewViewer = { engine: created, store }
      },
      () => !cancelled && setProblem(MSG_FAILED),
    )
    return () => {
      cancelled = true
      if (created) created.destroy()
      store.destroy()
      setSession(null)
      if (import.meta.env.DEV && window.__reviewViewer?.engine === created) delete window.__reviewViewer
    }
  }, [room, materialId, groupKey])
  // 모둠 판: 쓴 사람 목록이 바뀌면 층을 다시 듣는다
  useEffect(() => {
    if (!engine || !authorsKey) return
    const now = [...(engine.getState().authors ?? [])].sort().join(',')
    if (now !== authorsKey) engine.setAuthors(authorsKey.split(','))
  }, [engine, authorsKey])

  // 교재(f가 있는 PDF)는 저절로 받아 붙인다 (19.7). 연 교재 하나만 받는다(집에서 휴대폰 데이터로 다른 교재까지 받지 않게)
  const books = useBookFiles(engine, { role: 'review', only: current })
  // 판서 틀(board-active)이 페이지 스크롤을 막으면 아래 수업 보드의 스크롤이 맨 위로 간다: 열 때의 자리를 닫은 뒤 되살린다
  useLayoutEffect(() => {
    const y = window.scrollY
    return () => requestAnimationFrame(() => window.scrollTo(0, y))
  }, [])
  usePageGuards(rootRef)
  const close = useHistoryClose(closeRef)
  const fullscreen = useFullscreen(() => {})
  const [canFullscreen] = useState(() => Boolean(document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === 'function'))

  // Esc: 닫는다 (만들던 PDF는 창이 닫힐 때 그만둔다)
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  // 창이 닫히면 만들던 PDF를 그만둔다
  const pdfRef = useRef(null)
  useEffect(() => {
    pdfRef.current = pdf
  })
  useEffect(() => () => pdfRef.current?.controller.abort(), [])

  const choose = useCallback(
    (key) => {
      personRef.current = key
      setPerson(key)
      engine?.setShow(showOf(key))
    },
    [engine],
  )
  const at = Math.max(0, people.findIndex((p) => p.key === person))
  const step = (by) => {
    const next = people[at + by]
    if (next) choose(next.key)
  }

  const material = useBoardState(engine, (s) => s.materials.find((m) => m.id === current))
  // 모둠 판의 자료 탭 (교재·화이트보드가 둘 이상일 때만)
  const tabs = useBoardState(engine, (s) => (group ? s.materials.filter((m) => m.kind === 'pdf' || m.kind === 'whiteboard').map((m) => `${m.id}\t${m.title}`).join('\n') : ''))
  const tabList = tabs ? tabs.split('\n').map((row) => row.split('\t')) : []
  const pickMaterial = (id) => {
    if (!engine || id === current || pdf) return
    setCurrent(id)
    engine.selectMaterial(id)
  }
  // 보는 중에 자료가 지워지면 엔진이 다른 자료로 옮겨 간다: 다른 교재를 보여 주지 않고 "찾지 못했어요"
  const shownId = useBoardState(engine, (s) => s.materialId)
  const gone = Boolean(engine) && shownId !== current
  const coverText = problem || (gone ? MSG_MISSING : '')
  const heading = title || material?.title || ''

  const makePdf = async () => {
    if (!session || !material || pdf || gone) return
    const controller = new AbortController()
    setPdfError('')
    setPdf({ done: 0, total: material.pageCount, controller })
    const label = group ? material.title : (people[at]?.label ?? '')
    try {
      const { exportReviewPdf } = await import('../../lib/reviewPdf.js')
      await exportReviewPdf({
        engine: session.engine,
        store: session.store,
        material,
        show: group ? { kind: 'a', owners: group.authors } : showOf(person),
        fileName: `${heading || '필기'} - ${label}`,
        signal: controller.signal,
        onProgress: (done, total) => !controller.signal.aborted && setPdf((old) => (old && old.controller === controller ? { ...old, done, total } : old)),
      })
    } catch (error) {
      if (error?.name !== 'AbortError' && !controller.signal.aborted) setPdfError(/[가-힣]/.test(error?.message ?? '') ? error.message : MSG_PDF_FAILED)
    } finally {
      setPdf((old) => (old && old.controller === controller ? null : old))
    }
  }

  return (
    <div
      ref={rootRef}
      className={`${boardStyles.board} ${styles.viewer}`}
      style={CSS_VARS}
      role="dialog"
      aria-modal="true"
      aria-label={heading || '필기 열람'}
      data-dialog=""
      data-review-viewer=""
      data-review-group={group ? groupKey : undefined}
    >
      <header className={styles.header}>
        <h2 className={styles.title} data-review-title="">
          {heading}
        </h2>
        {tabList.length > 1 && (
          <div className={styles.tabs} role="tablist" aria-label="자료">
            {tabList.map(([id, name]) => (
              <button key={id} type="button" role="tab" aria-selected={id === current} className={`${styles.tab} ${id === current ? styles.tabOn : ''}`} data-review-mat={id} onClick={() => pickMaterial(id)}>
                {name}
              </button>
            ))}
          </div>
        )}
        {canFullscreen && (
          <button type="button" className={styles.iconBtn} aria-label={fullscreen.active ? '전체 화면 끝내기' : '전체 화면'} title="전체 화면" data-review-fullscreen="" onClick={fullscreen.toggle}>
            <Icon name={fullscreen.active ? 'exitFullscreen' : 'fullscreen'} />
          </button>
        )}
        <button type="button" className={styles.iconBtn} aria-label="닫기" title="닫기" data-review-close="" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div ref={stageRef} className={`${boardStyles.stage} ${styles.stage}`}>
        <canvas ref={mainRef} className={boardStyles.canvas} />
        <canvas ref={liveRef} className={boardStyles.canvas} data-live-canvas="" />
        <div ref={overlayRef} className={boardStyles.overlay}>
          {/* 학생 화면처럼: 쪽 넘김과 쪽 번호만 있고 회전 단추가 없다 (함께보기가 없어 스스로 넘긴다) */}
          {engine && <PageControls engine={engine} role="student" books={books} noFileText={MSG_NO_FILE} />}
        </div>
        {engine && (
          <>
            <ZoomBadge engine={engine} top={12} />
            <ToolColumn engine={engine} />
          </>
        )}
        {(coverText || !engine) && (
          <div className={styles.cover} role={coverText ? 'alert' : 'status'} data-review-problem={coverText ? '' : undefined}>
            {coverText || '여는 중…'}
          </div>
        )}
        <Toast engine={engine} toasts={NO_TOASTS} />
      </div>
      <footer className={styles.footer}>
        {(pdf || pdfError) && (
          <div className={styles.noteRow}>
            <div className={styles.pdfNote} role={pdfError ? 'alert' : 'status'} data-review-pdf-state={pdf ? 'making' : 'error'}>
              <span>{pdf ? `PDF를 만드는 중… ${pdf.done}/${pdf.total}쪽` : pdfError}</span>
              {pdf ? (
                <button type="button" className={styles.noteBtn} data-review-pdf-cancel="" onClick={() => pdf.controller.abort()}>
                  그만두기
                </button>
              ) : (
                <button type="button" className={styles.noteBtn} aria-label="닫기" onClick={() => setPdfError('')}>
                  닫기
                </button>
              )}
            </div>
          </div>
        )}
        {engine && <PageNav engine={engine} />}
        {group ? (
          <span className={styles.whoLabel} data-review-authors="">
            모둠원 모두의 필기
          </span>
        ) : (
          <div className={styles.group}>
            <span className={styles.whoLabel}>누구의 필기</span>
            <button type="button" className={styles.arrow} aria-label="이전 사람" disabled={at <= 0} data-person-prev="" onClick={() => step(-1)}>
              <Icon name="chevronLeft" size={22} />
            </button>
            <select className={styles.select} value={person} aria-label="누구의 필기" data-person-select="" onChange={(e) => choose(e.target.value)}>
              {people.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
            <button type="button" className={styles.arrow} aria-label="다음 사람" disabled={at >= people.length - 1} data-person-next="" onClick={() => step(1)}>
              <Icon name="chevronRight" size={22} />
            </button>
          </div>
        )}
        <button type="button" className={styles.pdfBtn} disabled={!engine || !material || gone || Boolean(pdf)} data-review-pdf="" onClick={makePdf}>
          PDF
        </button>
      </footer>
    </div>
  )
}

// 개발 서버에서만: 브라우저 시험이 이 창을 띄우는 손잡이 (이 창을 여는 화면은 다른 단계에서 만든다. 새 주소는 두지 않는다)
if (import.meta.env.DEV) {
  window.__openReviewViewer = (props) => {
    const el = document.createElement('div')
    document.body.appendChild(el)
    const root = createRoot(el)
    let open = true
    const close = () => {
      if (!open) return
      open = false
      root.unmount()
      el.remove()
    }
    root.render(
      <Viewer
        {...props}
        onClose={() => {
          props?.onClose?.()
          close()
        }}
      />,
    )
    return close
  }
}
