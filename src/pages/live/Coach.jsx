import { useCallback, useEffect, useRef, useState } from 'react'
import { createBoardEngine } from '../../board/BoardEngine.js'
import { createRtdbStore } from '../../board/store/rtdbStore.js'
import { db } from '../../lib/firebase.js'
import BoardPage from '../board/BoardPage.jsx'
import { useBoardState } from '../board/useBoardState.js'
import styles from './coach.module.css'

// 첨삭 화면 (docs/board-design.md 21.4, 캡처 04-04): 모니터링 창 안에서 학생 한 명의 판을 크게 열고 선생님이 써 준다.
// 저장소·엔진의 역할이 'coach'라 선생님 층·그 학생 층은 읽기만 하고, 그 학생의 첨삭 층(f/{who})에만 쓴다.
// 수업 화면의 엔진은 밑에 그대로 둔다: 학생과 TV는 선생님이 마지막에 보던 판을 계속 본다(자리를 내보내지 않는다).
// 판은 수업 화면과 같은 BoardPage를 끼워 넣어 쓴다(embedded): 오른쪽 도구, 펜 옵션 막대, 쪽 넘김, 텍스트·메모가 같다.

const MSG_OPEN_FAILED = '학생의 판을 열지 못했어요. 잠시 뒤 다시 눌러 주세요.'
const DEV_HANDLE = import.meta.env.DEV

/** "8번 가나다", "가나다 (게스트)" → "가나다" */
function nameOf(label) {
  return String(label ?? '').replace(/^\d+번\s+/, '').replace(/^\d+\s+/, '').replace(/\s*\(게스트\)$/, '') || '학생'
}

/** 이름 뒤의 "은/는" (받침이 있으면 "은". 숫자로 끝나면 읽는 소리로: 영·일·삼·육·칠·팔은 받침이 있다) */
function topicMark(name) {
  const last = name[name.length - 1] ?? ''
  if (/[0-9]/.test(last)) return '013678'.includes(last) ? '은' : '는'
  const code = last.charCodeAt(0) - 0xac00
  return code >= 0 && code <= 11171 && code % 28 !== 0 ? '은' : '는'
}

const round2 = (n) => Math.round(n * 100) / 100

/** 첨삭 판이 화면에 맞게 놓였는지 재는 한 줄 (태블릿에서 오른쪽 도구가 잘린다는 보고를 짐작 대신 재려고) */
function measureText(headEl) {
  const w = globalThis.window
  const root = headEl?.closest('[data-board-root]')
  const rail = root?.querySelector('[data-tool-rail]')
  const vv = w.visualViewport
  const parts = [
    `창 ${w.innerWidth}×${w.innerHeight}`,
    `화면 ${w.screen?.width}×${w.screen?.height}`,
    `배율 ${round2(w.devicePixelRatio)}`,
    `넓이 ${document.documentElement.scrollWidth}`,
    `판 ${root ? Math.round(root.getBoundingClientRect().width) : '-'}`,
    `도구 ${rail ? Math.round(rail.getBoundingClientRect().right) : '-'}`,
  ]
  // 손으로 화면을 확대해 두었으면(삼성 인터넷 "수동 확대") 보이는 곳이 창보다 좁다: 그 폭과 확대 배율
  if (vv) parts.push(`보기 ${Math.round(vv.width)} ×${round2(vv.scale)}`)
  return parts.join(' · ')
}

/**
 * ?debug=1: 머리 왼쪽 아래의 작은 줄. JS 메모리(MB, performance.memory가 있는 브라우저만. PDF 문서 두 개의 값을 재려고)와
 * 창·화면·판·도구의 크기. 오른쪽 끝이 잘려도 읽히게 왼쪽에 둔다. 1초마다, 그리고 창 크기가 바뀔 때 다시 잰다
 */
function DebugLine({ headRef }) {
  const [mb, setMb] = useState(null)
  const [measure, setMeasure] = useState('')
  useEffect(() => {
    const read = () => {
      const used = globalThis.performance?.memory?.usedJSHeapSize
      setMb(typeof used === 'number' ? Math.round(used / 1048576) : null)
      setMeasure(measureText(headRef.current))
    }
    read()
    const id = setInterval(read, 1000)
    const vv = globalThis.window.visualViewport
    globalThis.window.addEventListener('resize', read)
    vv?.addEventListener('resize', read)
    return () => {
      clearInterval(id)
      globalThis.window.removeEventListener('resize', read)
      vv?.removeEventListener('resize', read)
    }
  }, [headRef])
  return (
    <div className={styles.debugRow}>
      {mb !== null && <span data-coach-debug="">메모리 {mb}MB</span>}
      <span className={styles.measure} data-coach-measure="">
        {measure}
      </span>
    </div>
  )
}

/** 위 줄: [‹ 뒤로 가기] 학생 이름, (학생이 다른 쪽에 있으면) "○○는 지금 n쪽을 보고 있어요 [그 쪽으로]". ?debug=1이면 그 아래 잴 줄 */
function Header({ engine, label, studentView, onBack, debug }) {
  const headRef = useRef(null)
  const materialId = useBoardState(engine, (s) => s.materialId)
  const pageIndex = useBoardState(engine, (s) => s.pageIndex)
  const materials = useBoardState(engine, (s) => s.materials)
  const name = nameOf(label)
  const elsewhere = Boolean(engine && studentView && (studentView.material !== materialId || studentView.pageIndex !== pageIndex))
  const known = elsewhere && materials?.find((m) => m.id === studentView.material)
  const where = known ? `${studentView.material !== materialId && known.title ? `${known.title} ` : ''}${studentView.pageIndex + 1}쪽` : null
  const jump = () => {
    if (!engine || !studentView) return
    if (engine.getState().materialId !== studentView.material) engine.selectMaterial(studentView.material)
    engine.goToPage(studentView.pageIndex)
  }
  return (
    <header ref={headRef} className={`${styles.head} ${debug ? styles.headDebug : ''}`}>
      <button type="button" className={styles.back} data-coach-back="" onClick={onBack}>
        ‹ 뒤로 가기
      </button>
      <span className={styles.label} data-coach-label="">
        {label}
      </span>
      {where && (
        <span className={styles.chip} data-coach-where="">
          <span>
            {name}
            {topicMark(name)} 지금 {where}을 보고 있어요
          </span>
          <button type="button" className={styles.jump} data-coach-jump="" onClick={jump}>
            그 쪽으로
          </button>
        </span>
      )}
      {debug && <DebugLine headRef={headRef} />}
    </header>
  )
}

/** 학생 한 명의 첨삭 판 (학생이 바뀌면 key로 통째로 새로 만든다: 저장소·엔진도 새로) */
function CoachBoard({ room, who, label, start, studentView, mainEngine, onBack, apiRef }) {
  const [debug] = useState(() => new URLSearchParams(window.location.search).get('debug') === '1')
  const [store, setStore] = useState(null)
  const [failed, setFailed] = useState(false)
  const [engine, setEngine] = useState(null)
  const firstAt = useRef(start) // 처음 여는 곳만 쓴다: 그 뒤로 쪽은 선생님이 넘긴다

  // 저장소: 자료 목록을 받은 뒤에 판을 만든다. 엔진(BoardPage가 없앤다) 다음에 없앤다
  useEffect(() => {
    const made = createRtdbStore({ db, room, role: 'coach', self: who })
    let alive = true
    made.doc('mats').whenReady().then(
      () => alive && setStore(made),
      () => alive && setFailed(true),
    )
    return () => {
      alive = false
      setStore(null)
      Promise.resolve().then(() => made.destroy()) // 같은 커밋에서 엔진이 먼저 없어지게 한 박자 뒤에
    }
  }, [room, who])

  const createEngine = useCallback(
    (elements) => {
      const made = createBoardEngine({ ...elements, store, role: 'coach', self: who, start: firstAt.current ?? undefined })
      setEngine(made)
      if (DEV_HANDLE || debug) window.__coach = { engine: made, store, who }
      return made
    },
    [store, who, debug],
  )
  useEffect(() => () => {
    if (window.__coach?.who === who) delete window.__coach
  }, [who])

  // 모니터링 창이 묻는 것: 끊긴 채 서버에 못 보낸 첨삭이 있는가, 글을 고치는 중인가 (Esc를 판이 쓰게)
  useEffect(() => {
    if (!apiRef) return undefined
    const api = {
      unsaved: () => Boolean(store && store.pending.count > 0 && store.connection.connected === false),
      busy: () => Boolean(engine?.getState().editing),
    }
    apiRef.current = api
    return () => {
      if (apiRef.current === api) apiRef.current = null
    }
  }, [apiRef, store, engine])

  // 교재가 아닌 옛 PDF: 수업 화면의 엔진이 들고 있는 파일을 넘겨받는다 (자료마다 한 번만 해 본다)
  const materialId = useBoardState(engine, (s) => s.materialId)
  const status = useBoardState(engine, (s) => s.page.status)
  const isBook = useBoardState(engine, (s) => Boolean(s.materials.find((m) => m.id === s.materialId)?.fileRef))
  const tried = useRef(new Set())
  useEffect(() => {
    if (!engine || status !== 'nofile' || isBook || !materialId || tried.current.has(materialId)) return
    tried.current.add(materialId)
    const file = mainEngine?.getMaterialFile(materialId)
    if (file) engine.attachPdfFile(materialId, file)
  }, [engine, mainEngine, materialId, status, isBook])

  if (failed || !store) {
    return (
      <div className={styles.wait} data-coach-loading={failed ? 'failed' : ''}>
        <button type="button" className={styles.back} data-coach-back="" onClick={onBack}>
          ‹ 뒤로 가기
        </button>
        <p>{failed ? MSG_OPEN_FAILED : `${label} 학생의 판을 여는 중…`}</p>
      </div>
    )
  }
  return (
    <BoardPage
      role="coach"
      embedded
      createEngine={createEngine}
      store={store}
      header={<Header engine={engine} label={label} studentView={studentView} onBack={onBack} debug={debug} />}
    />
  )
}

/**
 * 첨삭 화면 (모니터링 창의 오른쪽 자리를 채운다).
 * @param {{
 *   room: string, who: string, label: string,
 *   start?: { material: string, pageIndex: number } | null, studentView?: { material: string, pageIndex: number } | null,
 *   mainEngine?: object | null, onBack: () => void, apiRef?: { current: { unsaved: () => boolean, busy: () => boolean } | null },
 * }} props
 *   who: 학생 키(u학번) 또는 게스트 키(g…). label: "8번 가나다". start: 처음 열 곳(학생이 보는 곳, 모르면 선생님이 보는 곳).
 *   studentView: 학생이 지금 보는 곳(모르면 null): 다르면 "그 쪽으로"를 띄운다. mainEngine: 수업 화면의 엔진(옛 PDF의 파일을 꺼낸다)
 *   apiRef: 모니터링 창이 넘겨준 ref. 첨삭 판이 { unsaved(): 끊긴 채 못 보낸 첨삭이 있는가, busy(): 글을 고치는 중인가 }를 채운다
 */
export default function Coach({ room, who, label, start = null, studentView = null, mainEngine = null, onBack, apiRef = null }) {
  return (
    <div className={styles.coach} data-coach={who}>
      <CoachBoard key={who} room={room} who={who} label={label} start={start} studentView={studentView} mainEngine={mainEngine} onBack={onBack} apiRef={apiRef} />
    </div>
  )
}
