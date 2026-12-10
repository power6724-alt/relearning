import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { UI } from '../../board/config.js'
import ConfirmDialog from './ConfirmDialog.jsx'
import ConnectionBand from './ConnectionBand.jsx'
import DebugPanel from './DebugPanel.jsx'
import { createEngine as createSoloEngine } from './engineFactory.js'
import EraserPopup from './EraserPopup.jsx'
import LinkDialog from './LinkDialog.jsx'
import LinkView from './LinkView.jsx'
import PendingImages from './PendingImages.jsx'
import { useImageInsert } from './useImageInsert.jsx'
import { useFingerWriteHint, useFullscreen, useLeaveGuard, usePageGuards, usePopupDismiss, useShortcuts } from './hooks.js'
import Icon from './icons.jsx'
import MaterialTabs from './MaterialTabs.jsx'
import PageControls from './PageControls.jsx'
import MorePopup from './MorePopup.jsx'
import PenPopup from './PenPopup.jsx'
import Popover from './Popover.jsx'
import SelectionLayer from './SelectionBox.jsx'
import ShortcutBar from './ShortcutBar.jsx'
import Toast from './Toast.jsx'
import ToolRail from './ToolRail.jsx'
import TopBar from './TopBar.jsx'
import { useBoardState } from './useBoardState.js'
import { useBookFiles } from './useBookFiles.js'
import ZoomBadge from './ZoomBadge.jsx'
import ZoomNotice from './ZoomNotice.jsx'
import styles from './BoardPage.module.css'

// 교재 라이브러리 창은 교재 저장소를 연결한 선생님만 쓴다: 학생 기기는 이 코드를 받지 않게 따로 불러온다.
// React.lazy는 한 번 실패하면 그 실패를 영영 기억하므로, 실패하면 다음에 누를 때 다시 불러오는 작은 불러오기를 쓴다
let libraryModule = null
let libraryLoading = null
function loadLibrary() {
  if (libraryModule) return Promise.resolve(libraryModule)
  if (!libraryLoading) {
    libraryLoading = import('../teacher/Library.jsx').then(
      (module) => (libraryModule = module),
      (error) => {
        libraryLoading = null // 다음에 다시 불러온다
        throw error
      },
    )
  }
  return libraryLoading
}
const LIBRARY_FAILED = '교재 라이브러리를 불러오지 못했어요. 잠시 뒤 다시 눌러 주세요.'

// 판서 화면. 캔버스와 포인터는 엔진이 직접 다루고, 이 화면은 상태를 읽고 명령만 부른다.
// 세 가지로 쓴다: 판서 연습(/board, role 'solo'), 실시간 수업의 교사(/t/방)와 학생·게스트(/c/반, /g/방). 실시간 방은 src/pages/live/LiveRoom.jsx가
// 방을 준비한 뒤 이 화면을 띄운다. 이 파일은 Firebase를 불러오지 않고, 반·학생·접속 현황도 모른다:
// 수업 화면이 넣고 싶은 것은 "끼워 넣는 자리"(topExtra, sidePanel, settingsExtra)로 받는다.
// 설계: docs/board-design.md 8.5(엔진과의 약속), 9장(화면 구성), 10장(다크 모드), 16.7(실시간 화면).

const LEAVE_MESSAGE = '나가면 지금까지 쓴 필기가 사라집니다. 나갈까요?'
const LEAVE_UNSAVED_MESSAGE = '아직 저장되지 않은 필기가 있어요. 나가면 사라집니다.'
// 쓸 수 없게 되면(선생님이 필기를 잠금) 닫아야 하는 창: 붙어 있던 툴바 버튼이 사라진다
const WRITE_POPUPS = ['pen', 'highlighter', 'eraser', 'more']
// 나갈 때 물어야 하는가: 판서 연습은 필기가 있으면(나가면 사라진다), 실시간 방은 서버에 아직 못 보낸 것이 있을 때만
const askWhenInk = (state) => state.hasInk
const askWhenUnsaved = (state) => state.unsaved
const NARROW_PX = 1000 // 아래쪽 툴바에서 확대 버튼 3개를 하나로 접는 폭
const SHORTCUT_BAR_BOTTOM = 10 + UI.shortcutCellPx * UI.shortcutScale // 도구 바로가기 막대의 아래 끝 (px)
const MSG_COACH_NO_FILE = '이 자료의 PDF 파일을 이 기기에서 열어 주세요' // 첨삭 화면: 수업 화면에도 파일이 없는 옛 PDF
const EMBEDDED_STYLE = { position: 'absolute' } // 끼워 넣은 판: 화면 전체가 아니라 감싼 상자를 채운다
const BLOCKED_EVENTS = ['contextmenu', 'dragstart', 'selectstart']

// 오버레이 안의 버튼 크기 등, config의 값을 CSS 변수로 넘긴다
const CSS_VARS = {
  '--active': UI.active,
  '--active-bg': UI.activeBg,
  '--rail-btn': `${UI.toolbarButtonPx}px`,
  '--page-btn': `${UI.pageButtonPx}px`,
  '--cell': `${UI.shortcutCellPx}px`,
  '--shortcut-scale': UI.shortcutScale,
}

/** 위 막대 + 전체 화면 (전체 화면은 판서 화면이 페이지일 때만 다룬다: 끼워 넣은 판이 닫힐 때 전체 화면을 풀면 안 된다) */
function PageTopBar({ onUnsupported, ...props }) {
  const fullscreen = useFullscreen(onUnsupported)
  return <TopBar {...props} fullscreen={fullscreen} />
}

const RAIL_PAD = { right: 'paddingRight', left: 'paddingLeft', bottom: 'paddingBottom' }

/** 모둠 수업 자료를 볼 때 판 자리를 덮는 상자 (LinkView처럼 툴바 쪽은 비운다. 휠은 판으로 넘기지 않는다) */
function GroupSlot({ position, id = null, cover = false, children }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const stop = (e) => e.stopPropagation()
    el.addEventListener('wheel', stop, { passive: true })
    return () => el.removeEventListener('wheel', stop)
  }, [])
  // cover: 모둠 설정 창처럼 툴바까지 덮는다
  const style = cover
    ? { position: 'absolute', inset: 0, zIndex: 25, touchAction: 'auto' }
    : { position: 'absolute', inset: 0, zIndex: 2, background: 'var(--color-bg)', touchAction: 'auto', [RAIL_PAD[position] ?? 'paddingRight']: 'calc(var(--rail-btn, 48px) + 24px)' }
  return (
    <div ref={ref} style={style} data-group-slot={id ?? 'cover'}>
      {children}
    </div>
  )
}

/** 브라우저 확대·길게 누르기 막기 (페이지일 때만: 끼워 넣은 판은 밑의 판서 화면이 이미 막고 있다) */
function PageGuards({ rootRef }) {
  const zoom = usePageGuards(rootRef)
  return zoom ? <ZoomNotice zoom={zoom} /> : null
}

/**
 * 판서 화면.
 * @param {{
 *   role?: 'solo' | 'teacher' | 'student' | 'coach', title?: string, exitTo?: string,
 *   createEngine?: (elements: object) => object, store?: object | null,
 *   topExtra?: import('react').ReactNode, lessonMenu?: Array<object> | null, sidePanel?: import('react').ReactNode, settingsExtra?: import('react').ReactNode,
 *   onFilePicker?: (open: boolean) => void, library?: { uid: string, store: object, books: Array<object> | null, onOpen?: (open: boolean) => void } | null,
 *   embedded?: boolean, header?: import('react').ReactNode,
 *   groupView?: ((material: { id: string, title: string }) => import('react').ReactNode) | null,
 *   groupInfo?: { [id: string]: { n: number, state: 'ready' | 'run' | 'done' } } | null,
 *   lockMaterials?: string | null, onAddGroup?: (() => void) | null, stageCover?: import('react').ReactNode,
 *   canRotate?: boolean, shortcuts?: boolean, images?: { store: { url: string, key: string } | null } | null,
 * }} props
 *   role: 기본 'solo'(판서 연습). exitTo: [나가기]로 갈 주소. createEngine: 엔진을 만드는 곳(실시간 방은 저장소·역할을 끼워 만든다).
 *   store: 실시간 저장소("저장 대기 N개"를 읽는다. 없애는 것은 방을 준비한 쪽이 한다).
 *   topExtra: 위 막대의 함께보기 옆에 놓을 것. lessonMenu: 있으면 위 막대의 설정·전체화면 대신 [수업 메뉴 ▾] (항목은 TopBar 참고). sidePanel: 판서 영역 오른쪽에 붙일 패널(없으면 자리도 없다). settingsExtra: 설정 메뉴에 더할 줄.
 *   onFilePicker: [PDF 파일 열기]로 파일 고르는 창이 열릴 때 true, 닫힐 때 false (수업 화면이 그동안 "화면 벗어남"을 치지 않는다)
 *   library: 교재 저장소를 연결한 선생님의 수업에서만. 있으면 "+ 자료 추가"의 [PDF 파일 열기]가 [수업 교재](교재 라이브러리 창)가 된다 (design 19.8).
 *     onOpen: 창이 열리고 닫힐 때 (수업 화면이 그동안만 교재 목록을 듣는다)
 *   embedded: 다른 화면 안에 끼워 넣은 판 (첨삭 화면, role 'coach'. design 21.4). 위 막대·자료 목록·점검 숫자판이 없고, 페이지 단위의 일
 *     (나가기 확인, 뒤로 가기 기록, 전체 화면, 문서 전체의 단축키, 브라우저 확대 막기)을 하지 않는다. 감싼 상자(position 있는 것)를 채운다.
 *     교재는 보고 있는 것 하나만 받는다. header: 위 막대 자리에 놓을 것
 *   groupView: 모둠 수업 자료(page.status 'group')를 볼 때 판 자리에 띄울 것 (design 22.5. 링크 자료의 LinkView처럼). 없으면 빈 종이
 *   groupInfo: 자료 목록의 모둠 카드에 쓸 모둠 수·상태 (자료 키 → 값)
 *   lockMaterials: 있으면 자료 목록을 잠근다(다른 자료로 가기·"+ 자료 추가"·자료 빼기 없음). 누르면 이 말을 알림으로 띄운다 (모둠 활동 중)
 *   onAddGroup: 있으면 "+ 자료 추가"에 [모둠/발표 수업]. stageCover: 판 자리를 덮을 것(모둠 설정 창)
 *   canRotate: 쪽 아래 회전 단추를 보일까 (주지 않으면 역할대로. 모둠 판은 false)
 *   shortcuts: 키보드 단축키(되돌리기·도구·지우기)를 받을까. 주지 않으면 페이지일 때만 받는다(끼워 넣은 판은 받지 않는다).
 *     선생님이 모둠 판에 들어가 있는 동안 수업 판은 false를 받는다: 단축키가 그 밑의 수업 판에 가지 않게 (22.6)
 *   images: 있으면 ⊞에 [이미지]가 있고 Ctrl+V로 그림을 붙여 넣는다 (선생님의 수업 판, 25장). store: 연결한 교재 저장소(없으면 null: 연결하라고 알린다)
 */
export default function BoardPage({
  role = 'solo',
  title = '판서 연습',
  exitTo = '/',
  createEngine = createSoloEngine,
  store = null,
  topExtra = null,
  sidePanel = null,
  settingsExtra = null,
  lessonMenu = null,
  onFilePicker,
  library = null,
  embedded = false,
  header = null,
  groupView = null,
  groupInfo = null,
  lockMaterials = null,
  onAddGroup = null,
  stageCover = null,
  canRotate,
  shortcuts,
  images = null,
}) {
  const navigate = useNavigate()
  const rootRef = useRef(null)
  const stageRef = useRef(null)
  const mainRef = useRef(null)
  const liveRef = useRef(null)
  const overlayRef = useRef(null)
  const editorRef = useRef(null)
  const [engine, setEngine] = useState(null)
  const [popupState, setPopup] = useState(null) // { name, anchor, position, narrow } — 열린 창 하나
  const [narrow, setNarrow] = useState(false)
  const [dialog, setDialog] = useState(null)
  const [linkKind, setLinkKind] = useState(null) // 주소를 묻는 창: 'youtube' | 'link' | null (design 18.5)
  const [libraryOpen, setLibraryOpen] = useState(false) // 교재 라이브러리 창 (design 19.8)
  const [LibraryView, setLibraryView] = useState(() => libraryModule?.default ?? null) // 불러온 창 (불러오기 전에는 null)
  const [toasts, setToasts] = useState([])
  const [stageEl, setStageEl] = useState(null) // 창 위치를 잡을 때 쓰는 판서 영역
  const [bandHeight, setBandHeight] = useState(0) // 끊김 알림 띠의 높이 (도구 바로가기 막대를 그만큼 내린다)
  const [debug] = useState(() => new URLSearchParams(window.location.search).get('debug') === '1')

  const attachStage = useCallback((el) => {
    stageRef.current = el
    setStageEl(el)
  }, [])

  // 엔진은 DOM이 생긴 뒤에 만들고, 화면이 사라질 때 없앤다 (StrictMode에서는 만들기 → 없애기 → 만들기)
  useEffect(() => {
    const created = createEngine({
      rootEl: rootRef.current,
      stageEl: stageRef.current,
      mainCanvas: mainRef.current,
      liveCanvas: liveRef.current,
      overlayEl: overlayRef.current,
      editorEl: editorRef.current,
    })
    setEngine(created)
    // 점검용 손잡이 (?debug=1일 때만): 브라우저 시험과 태블릿 점검에서 엔진을 직접 들여다본다 (끼워 넣은 판은 밑의 판서 화면 것을 덮지 않는다)
    if (debug && !embedded) window.__board = { engine: created }
    return () => {
      created.destroy()
      setEngine(null)
      if (window.__board?.engine === created) delete window.__board
    }
  }, [debug, createEngine, embedded])

  // 끼워 넣은 판: 길게 누르기(메뉴)·끌기·글자 고르기만 이 판 안에서 막는다
  useEffect(() => {
    const root = rootRef.current
    if (!embedded || !root) return undefined
    const block = (e) => {
      if (!(e.target instanceof HTMLTextAreaElement)) e.preventDefault()
    }
    for (const type of BLOCKED_EVENTS) root.addEventListener(type, block, true)
    return () => {
      for (const type of BLOCKED_EVENTS) root.removeEventListener(type, block, true)
    }
  }, [embedded])

  // 판서 영역의 폭 (아래쪽 툴바를 접을지 정하는 데만 쓴다)
  useEffect(() => {
    const stage = stageRef.current
    const ro = new ResizeObserver(() => {
      const next = stage.clientWidth < NARROW_PX
      setNarrow(next)
      // 폭이 바뀌어 툴바 모양이 달라지면 툴바 옆의 창은 닫는다 (가려 두기만 하면 폭이 돌아왔을 때 저절로 다시 뜬다)
      setPopup((p) => (p && p.anchor && p.narrow !== next ? null : p))
    })
    ro.observe(stage)
    return () => ro.disconnect()
  }, [])

  const toastSeq = useRef(0)
  const showToast = useCallback((message, ms = UI.noticeMs) => {
    toastSeq.current += 1
    const id = toastSeq.current
    setToasts((list) => [...list.slice(-2), { id, message }])
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), ms)
  }, [])

  const askConfirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        setDialog((old) => {
          old?.resolve(false)
          return { ...options, resolve }
        })
      }),
    [],
  )
  const closeDialog = (result) => {
    dialog?.resolve(result)
    setDialog(null)
  }
  const live = role !== 'solo'
  const shouldAsk = live ? askWhenUnsaved : askWhenInk
  const confirmLeave = useCallback(
    () => askConfirm({ message: live ? LEAVE_UNSAVED_MESSAGE : LEAVE_MESSAGE, okLabel: '나가기', cancelLabel: '취소', danger: true }),
    [askConfirm, live],
  )

  const closePopup = useCallback(() => setPopup(null), [])
  // 교재 저장소를 연결한 선생님이면 쉬는 틈에 라이브러리 창을 미리 불러 둔다 (수업 중에 누르면 바로 뜨게)
  const hasLibrary = Boolean(library)
  useEffect(() => {
    if (!hasLibrary || libraryModule) return undefined
    const load = () => loadLibrary().catch(() => {}) // 실패하면 누를 때 다시 한다
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(load, { timeout: 5000 })
      return () => window.cancelIdleCallback(id)
    }
    const timer = setTimeout(load, 2000)
    return () => clearTimeout(timer)
  }, [hasLibrary])
  const openLibrary = () => {
    closePopup()
    loadLibrary().then(
      (module) => {
        setLibraryView(() => module.default)
        setLibraryOpen(true)
        library?.onOpen?.(true)
      },
      () => showToast(LIBRARY_FAILED),
    )
  }
  // 고른 텍스트·메모 지우기 (삭제 버튼, Delete·Backspace): 한 번 묻는다
  const askDeleteSelection = useCallback(async () => {
    if (!engine?.getState().selection) return
    const ok = await askConfirm({ message: '삭제 하시겠습니까?', detail: '되돌리기로 복구할 수 있습니다.', okLabel: '삭제', cancelLabel: '취소', danger: true })
    if (ok) engine.deleteSelection()
  }, [engine, askConfirm])
  // 교재 자료(f가 있는 PDF)를 저절로 받아 붙인다 (19.7). 판서 연습에는 교재가 없어 아무것도 하지 않는다
  // 끼워 넣은 판(첨삭)은 보고 있는 교재 하나만 받는다
  const viewedMaterial = useBoardState(engine, (s) => s.materialId) ?? null
  const books = useBookFiles(engine, { role, only: embedded ? viewedMaterial : null })
  const settings = useBoardState(engine, (s) => s.settings)
  const position = settings?.toolbarPosition || 'right'
  const canWrite = useBoardState(engine, (s) => s.canWrite) ?? true
  // 링크 자료(유튜브·웹 주소)를 보는 동안은 쓰기 도구가 쉰다 (필기 층이 없다. design 18.5)
  const onLink = useBoardState(engine, (s) => s.link !== null) ?? false
  const following = useBoardState(engine, (s) => s.follow) ?? true
  // 모둠 수업 자료를 보는 동안은 판 자리에 모둠 화면 (design 22.5). 자료 줄의 얼린 객체를 그대로 받는다
  const groupMaterial = useBoardState(engine, (s) => (s.page.status === 'group' ? (s.materials.find((m) => m.id === s.materialId) ?? null) : null)) ?? null
  // 학생: 함께보기가 꺼져 자료 목록이 나타나면 판 자리가 좁아진다. 보던 자리를 그대로 두면 페이지 오른쪽과 넘김 버튼이 도구 막대에 가리므로 화면에 맞춘다
  const studentList = role === 'student' && !following
  useEffect(() => {
    if (!engine || !studentList) return undefined
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => engine.fit()))
    return () => cancelAnimationFrame(frame)
  }, [engine, studentList])
  // 모둠 수업 자료도 필기 층이 없다: 쓰기 도구·바로가기 막대가 쉰다 (design 22.5)
  const onGroupPage = useBoardState(engine, (s) => s.page.status === 'group') ?? false
  const writable = canWrite && !onLink && !onGroupPage
  // 툴바 위치나 폭이 바뀌면 툴바 옆의 창은 닫힌 것으로 본다 (붙어 있던 버튼이 사라졌으므로). 쓸 수 없게 되었을 때도 같다
  // 필기가 잠기면 쓰기 도구의 창은 닫은 것으로 한다. 가려 두기만 하면, 다시 풀릴 때 사라진 버튼 옆(판 왼쪽 위)에 저절로 다시 뜬다
  if (!writable && popupState && WRITE_POPUPS.includes(popupState.name)) setPopup(null)
  const stale =
    popupState &&
    ((popupState.anchor && (popupState.position !== position || popupState.narrow !== narrow)) || (!writable && WRITE_POPUPS.includes(popupState.name)))
  const popup = stale ? null : popupState
  useShortcuts((shortcuts ?? !embedded) ? engine : null, { onToolShortcut: closePopup, onDeleteSelection: askDeleteSelection })
  // 이미지 넣기 (25장): 선생님의 수업 판에서만. 모둠 판에 들어가 있거나 설정 창이 판을 덮은 동안에는 붙여넣기를 받지 않는다
  const imageInsert = useImageInsert({ engine, store: images?.store ?? null, enabled: Boolean(images), paste: writable && !stageCover, showToast })
  // 물러날 기록이 없을 때(판서 화면이 이 탭의 첫 화면일 때) 홈으로 보낸다.
  // 가드 칸 위에 있으면 그 칸을 홈으로 바꾸고, 판서 화면 칸 위에 있으면 홈을 새로 쌓는다(앞에 남은 가드 칸이 지워진다).
  // 어느 쪽이든 기록은 [판서 화면, 홈]이 되어, 다시 돌아오면 가드 칸을 새로 쌓는다. 가드 칸만 홀로 남기면 그다음 뒤로 가기가 묻지 않고 나가 버린다.
  useLeaveGuard(embedded ? null : engine, confirmLeave, () => navigate(exitTo, { replace: Boolean(window.history.state?.boardGuard) }), shouldAsk)
  // 손가락으로 쓰는 기기(휴대폰)에서는 판을 손가락으로 눌러도 열린 창이 닫힌다
  usePopupDismiss(Boolean(popup), closePopup, rootRef, () => engine?.getDebugStats?.().input?.fingerDrawsNow === true)
  useFingerWriteHint(rootRef, engine, showToast) // 태블릿에서 손가락으로 쓰려다 판만 움직였으면 설정을 알려 준다

  const togglePopup = (name, anchor = null) =>
    setPopup((p) => (p?.name === name ? null : { name, anchor, position, narrow }))

  const onRailButton = (id, el) => {
    if (!engine) return
    switch (id) {
      case 'pen':
      case 'highlighter':
      case 'eraser':
        if (popup?.name === id) {
          setPopup(null)
          return
        }
        engine.setTool(id)
        setPopup({ name: id, anchor: el, position, narrow })
        return
      case 'move':
        engine.setTool('move')
        setPopup(null)
        return
      case 'zoomGroup':
        togglePopup('zoomGroup', el)
        return
      case 'zoomIn':
        engine.zoomIn()
        return
      case 'zoomOut':
        engine.zoomOut()
        return
      case 'fit':
        engine.fit()
        return
      case 'more':
        togglePopup('more', el)
        return
      case 'undo':
        engine.undo()
        return
      case 'redo':
        engine.redo()
        return
      default:
    }
  }

  const onExit = async () => {
    if (engine && shouldAsk(engine.getState()) && !(await confirmLeave())) return
    navigate(exitTo)
  }

  const popoverSide = position === 'left' ? 'right' : position === 'bottom' ? 'top' : 'left'
  const anchored = popup && popup.anchor && engine
  return (
    <div
      ref={rootRef}
      className={styles.board}
      style={{ ...CSS_VARS, '--band-h': `${bandHeight}px`, ...(embedded ? EMBEDDED_STYLE : null) }}
      data-board-root=""
      data-role={role}
    >
      {embedded ? (
        header
      ) : (
        <PageTopBar
          engine={engine}
          title={title}
          role={role}
          extra={topExtra}
          settingsExtra={settingsExtra}
          menuItems={lessonMenu}
          menuOpen={popup?.name === 'lessonMenu'}
          onToggleMenu={() => togglePopup('lessonMenu')}
          onCloseMenu={closePopup}
          settingsOpen={popup?.name === 'settings'}
          onToggleSettings={() => togglePopup('settings')}
          onUnsupported={() => showToast('현재 브라우저에서 전체화면을 지원하지 않습니다.')}
          onExit={onExit}
        />
      )}
      {/* 자료 탭. 학생은 함께보기가 꺼져 있을 때만 자료를 보고 고른다(더하지는 못한다). 켜져 있으면 선생님의 자료를 따른다 */}
      {!embedded && (role !== 'student' || !following) && (
        <MaterialTabs
          engine={engine}
          canAdd={role !== 'student'}
          drawerOpen={popup?.name === 'drawer'}
          onToggleDrawer={() => togglePopup('drawer')}
          addOpen={popup?.name === 'add'}
          onToggleAdd={() => togglePopup('add')}
          onCloseAdd={closePopup}
          askConfirm={askConfirm}
          onAddLink={(kind) => {
            closePopup()
            setLinkKind(kind)
          }}
          onAddBook={library ? openLibrary : undefined}
          onAddGroup={
            onAddGroup
              ? () => {
                  closePopup()
                  onAddGroup()
                }
              : undefined
          }
          groupInfo={groupInfo}
          locked={lockMaterials ? () => showToast(lockMaterials) : null}
        />
      )}
      <div className={styles.body}>
        <div ref={attachStage} className={styles.stage}>
          <canvas ref={mainRef} className={styles.canvas} />
          <canvas ref={liveRef} className={styles.canvas} data-live-canvas="" />
          <div ref={overlayRef} className={styles.overlay}>
            {/* 첨삭은 학생 화면처럼 회전 단추가 없다 (함께보기를 따르지 않으므로 쪽은 넘긴다) */}
            {engine && (
              <PageControls
                engine={engine}
                role={role === 'coach' ? 'student' : role}
                onFilePicker={onFilePicker}
                books={books}
                noFileText={role === 'coach' ? MSG_COACH_NO_FILE : undefined}
                canRotate={canRotate}
              />
            )}
            {engine && imageInsert.pending.length > 0 && <PendingImages engine={engine} pending={imageInsert.pending} />}
            {engine && <SelectionLayer engine={engine} stageEl={stageEl} onDelete={askDeleteSelection} />}
            {/* 텍스트·메모 편집 창: 엔진이 자리·글꼴·보이기를 직접 다룬다 (design 15.6) */}
            <textarea
              ref={editorRef}
              className={styles.objectEditor}
              data-object-editor=""
              aria-label="글 입력"
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
            />
          </div>
          {engine && <LinkView engine={engine} position={position} role={role} />}
          {engine && groupMaterial && groupView && (
            <GroupSlot position={position} id={groupMaterial.id}>
              {groupView({ id: groupMaterial.id, title: groupMaterial.title })}
            </GroupSlot>
          )}
          {stageCover && (
            <GroupSlot position={position} cover>
              {stageCover}
            </GroupSlot>
          )}
          {engine && (
            <>
              {live && store && <ConnectionBand engine={engine} store={store} onHeight={setBandHeight} />}
              {/* 쓸 수 없는 동안에는 도구 바로가기 막대도 없다 (design 16.7) */}
              {writable && <ShortcutBar engine={engine} />}
              <ZoomBadge
                engine={engine}
                top={bandHeight + (writable && settings.shortcutBar && !settings.shortcutBarFolded ? SHORTCUT_BAR_BOTTOM + 10 : 12)}
              />
              <ToolRail
                engine={engine}
                position={position}
                linkShown={onLink || onGroupPage}
                compactZoom={position === 'bottom' && narrow}
                openPopup={popup?.name || null}
                onButton={onRailButton}
              />
              {debug && !embedded && <DebugPanel engine={engine} onToast={showToast} />}
            </>
          )}
          {anchored && (
            <Popover
              key={popup.name}
              anchor={popup.anchor}
              container={stageEl}
              side={popoverSide}
              label={{ pen: '펜 설정', highlighter: '형광펜 설정', eraser: '지우개', zoomGroup: '화면 확대', more: '더 보기' }[popup.name]}
            >
              {(popup.name === 'pen' || popup.name === 'highlighter') && <PenPopup engine={engine} kind={popup.name} />}
              {popup.name === 'more' && (
                <MorePopup
                  engine={engine}
                  onImage={
                    images
                      ? () => {
                          closePopup()
                          imageInsert.pick()
                        }
                      : null
                  }
                />
              )}
              {popup.name === 'eraser' && <EraserPopup engine={engine} onClose={closePopup} askConfirm={askConfirm} allowAll={role !== 'student'} />}
              {popup.name === 'zoomGroup' && (
                <div className={styles.zoomGroup}>
                  <button type="button" className={styles.railBtn} aria-label="화면 확대" title="화면 확대" onClick={() => engine.zoomIn()}>
                    <Icon name="zoomIn" />
                  </button>
                  <button type="button" className={styles.railBtn} aria-label="화면에 맞춤 (F, R)" title="화면에 맞춤 (F, R)" onClick={() => engine.fit()}>
                    <Icon name="fit" />
                  </button>
                  <button type="button" className={styles.railBtn} aria-label="화면 축소" title="화면 축소" onClick={() => engine.zoomOut()}>
                    <Icon name="zoomOut" />
                  </button>
                </div>
              )}
            </Popover>
          )}
        </div>
        {sidePanel && <aside className={styles.sidePanel}>{sidePanel}</aside>}
      </div>
      <Toast engine={engine} toasts={toasts} />
      {imageInsert.input}
      {dialog && (
        <ConfirmDialog
          message={dialog.message}
          detail={dialog.detail}
          okLabel={dialog.okLabel}
          cancelLabel={dialog.cancelLabel}
          danger={dialog.danger}
          onOk={() => closeDialog(true)}
          onCancel={() => closeDialog(false)}
        />
      )}
      {linkKind && engine && (
        <LinkDialog
          kind={linkKind}
          onCancel={() => setLinkKind(null)}
          onSubmit={(link) => {
            if (!engine.addLink(link)) return '자료를 더하지 못했어요. 다시 시도해 주세요.'
            setLinkKind(null)
            return null
          }}
        />
      )}
      {/* 교재 라이브러리 창은 판서 화면 밖(body)에 그린다: 판서 화면의 단추 모양 지우기(.board button)가 창의 단추까지 지워 [선택 항목 추가]·[파일 찾기]가 안 보였다 */}
      {libraryOpen && library && engine && LibraryView && createPortal(
        <LibraryView
          uid={library.uid}
          store={library.store}
          books={library.books}
          mode="pick"
          onClose={() => {
            setLibraryOpen(false)
            library.onOpen?.(false)
          }}
          onPick={(picked) => {
            // 고른 교재마다 자료 줄 하나. 엔진이 하나씩 고르므로 마지막 것이 보이게 된다
            for (const book of picked) {
              const entry = book.entry
              if (!engine.addBook({ title: entry.t, n: entry.n, z: entry.z, zs: entry.zs, b: entry.b, f: entry.f })) showToast('교재를 더하지 못했어요. 다시 시도해 주세요.')
            }
            setLibraryOpen(false)
            library.onOpen?.(false)
          }}
        />,
        document.body,
      )}
      {!embedded && <PageGuards rootRef={rootRef} />}
    </div>
  )
}
