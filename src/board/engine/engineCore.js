// 판서 엔진의 몸통 (docs/board-design.md 3·4·6장, 8.5).
//
// 입력(펜·손가락) → 선 만들기 → 저장소 → 되돌리기 기록 → 그리는 쪽에 알리기를 엮고,
// 자료·페이지·보기·도구 상태를 "상태 묶음" 하나로 화면(React)에 내준다. 캔버스 픽셀은 직접 건드리지 않는다.
//
// 이 파일은 그리는 쪽·입력·PDF·브라우저 저장소를 모두 deps로 받는다(직접 가져오지 않는다).
// 그래서 가짜 부품을 끼워 Node에서 통째로 시험한다. 진짜 부품을 끼우는 곳은 ../BoardEngine.js 하나뿐이다.
//
// 지키는 것
//   - 명령을 부르면 getState()가 그 자리에서 새 값을 돌려준다. 바뀌지 않은 하위 객체는 같은 객체로 남는다.
//   - 듣는 쪽(subscribe)은 한 프레임에 한 번만 부른다. destroy() 뒤에는 부르지 않는다.
//   - 펜·마우스가 닿아 있는 동안에는 도구·페이지·되돌리기·확대 명령을 받지 않는다(6장).
//   - 저장소에 쓴 뒤 그 결과(Promise)를 기다리지 않고 그린다. 거절되면 그 되돌리기 칸을 빼고 알린다.
//
// 실시간 연결 (16.6)
//   - role: 'solo'(판서 연습) | 'teacher' | 'student'. 자료 목록의 주인은 저장소의 doc('mats')다.
//   - 교사는 자기 자리(live.at)를 내보내고 학생은 따른다: liveSync.js. 쓰는 중인 선: wetStrokes.js.
//   - 학생이 쓸 수 있는가(canWrite)는 여기서 막는다: 화면이 버튼을 숨기는 것만으로는 단축키·늦은 접촉을 못 막는다.
//   - "쓰는 중인 선" 목록(renderer.setLive)은 여기 한 곳에서만 넘긴다: 받은 미리 보기 + 내가 쓰는 선.
//
// 복습 보기 (20.4): role 'review'는 지난 수업의 필기 층 하나(show: 선생님 또는 학생 한 명)만 보여 준다. 아무것도 쓰지 않고
// (canWrite가 늘 거짓이라 모든 쓰기 명령과 접촉이 기존의 "필기 잠김" 길로 막힌다), 함께보기·쓰는 중인 선도 없다.
// 도구는 화면 이동뿐이라 S펜·마우스로 끌면 손가락처럼 화면이 움직인다. setShow로 보이는 층을 그 자리에서 바꾼다.
//
// TV 화면 (21.2): role 'tv'는 선생님 화면을 크게 따라 보는 보기 전용 엔진이다. 교사 층 하나만 보이고 아무것도 쓰지 않으며,
// 입력 장치를 달지 않아 펜·손가락·마우스·휠로 판이 움직이지 않는다. 함께보기와 상관없이 자료·쪽·보기를 언제나 따르고
// (liveSync.js), 쓰는 중인 선을 학생처럼 받는다.
//
// 첨삭 (21.4): role 'coach'는 선생님이 학생 한 명(self)의 판에 써 주는 엔진이다. 교사 층·그 학생 층(읽기만) 위에
// 그 학생의 첨삭 층(f/{self})이 있고, 펜·지우개·물건·되돌리기는 첨삭 층에만 닿는다. 함께보기·쓰는 중인 선·자리 내보내기가 없고
// 쪽·자료 넘김은 이 기기에서만 한다. 필기 허용과 상관없이 늘 쓸 수 있다. 자료를 더하거나 고치지는 못한다.
//
// 모둠 판 (22.2): authors(쓴 사람 키 목록)를 주면 모둠 모드다. scope를 준 실시간 저장소(층 종류 'a')와 함께 쓴다.
// 쓴 사람마다 층 하나가 보이고, 새 글씨는 늘 내 층(선생님은 't')에 쓴다. 학생은 자기 층만 지우고 고치며, 선생님은 모든 층을 지우고 고친다
// (되돌리기는 그 칸이 온 층으로 돌려 넣는다). 쪽 회전·자료 더하기/지우기/옮기기·쓰는 중인 선이 없고, 학생은 "선생님 따라보기"가
// 꺼져 있으면 선생님 자리를 아예 따르지 않는다(liveSync의 freeWhenOff). 화면(커서·이름표)을 위해 onRemoteInk·onPointer를 알린다.
//
// 모둠 수업 자료 (22.2): 자료 종류 'group'은 한 쪽짜리이고 필기 층이 없다(page.status 'group'): 판 자리에 화면이 모둠 화면을 띄운다.
//
// 링크 자료 (18.5): 유튜브·웹 주소 자료는 한 쪽짜리이고 필기 층이 없다. 그 쪽에서는 펜·지우개·물건·되돌리기가 쉬고
// (층을 불러오지도 않는다), 판 자리에는 화면이 영상 틀이나 주소 카드를 띄운다(state.link). 함께보기는 그대로 따른다.
import { BOARD_W, BOARD_H, GRID, INK, OBJECTS, RENDER, LIVE } from '../config.js'
import { parseCssColor, widthToGu, strokeFromData, setPenThinning } from '../ink/stroke.js'
import { createIdSource } from '../ink/ids.js'
import { createMemoryStore } from '../store/memoryStore.js'
import { createScene } from '../store/scene.js'
import { History, invertEntry, entryToOps } from '../store/history.js'
import { layoutPage, contentBounds } from '../view/layout.js'
import { toBoard, scalePercent, visibleRect } from '../view/viewport.js'
import { TOOLS, BASE_TOOLS, OBJECT_TOOLS, PEN_KINDS, applyPenOption, applyObjectStyle, cleanObjectStylePatch } from './toolState.js'
import { isObjectData, objectFromData, encodeObject, cleanObjectText } from '../objects/objectCodec.js'
import { createLayoutCache, objectRect, hitObject, clampObjectToBoard } from '../objects/objectLayout.js'
import { createObjectSession } from './objectSession.js'
import { createObjectEditor } from './objectEditor.js'
import { loadToolState, saveToolState, loadSettings, saveSettings, isValidSetting, fingerDrawsMode } from './persist.js'
import { createViewState } from './viewState.js'
import { createMaterials, pageKey, abortError, isAbortError, formatEntry, parseEntry, isLinkKind, isInkless } from './materials.js'
import { createInkSession } from './inkSession.js'
import { createEraseSession } from './eraseSession.js'
import { createLiveSync } from './liveSync.js'
import { REMOVED_ENTRY, isRemovedEntry } from './materials.js'
import { startWetPublisher, createWetViewer } from './wetStrokes.js'

const MSG_PDF_UNSUPPORTED = '이 브라우저에서는 PDF를 열 수 없어요. 크롬을 최신 버전으로 업데이트해 주세요.'
const MSG_PDF_FAILED = 'PDF를 열지 못했어요. 다시 시도해 주세요.'
const MSG_PAGE_FAILED = '이 페이지를 표시하지 못했어요.'
const MSG_SAVE_FAILED = '저장하지 못했어요. 다시 시도해 주세요.'
const MSG_LOCKED = '선생님이 필기를 잠갔어요'
const MSG_PAGES_DIFFER = '선생님 파일과 쪽수가 달라요. 선생님과 같은 PDF 파일을 열어 주세요.'
const MSG_FILE_DIFFERS = '선생님 파일과 다른 파일일 수 있어요'
const MSG_READ_DENIED = '이 수업의 필기를 읽을 수 없어요. 화면을 새로고침해 주세요.'
const MSG_TEACHER_ONLY = '자료는 선생님만 더할 수 있어요'
const MSG_GROUP_FIXED = '모둠 판에는 자료를 더할 수 없어요'
const MSG_COACH_SAVE_FAILED = '첨삭을 저장하지 못했어요. 보안 규칙을 새로 게시했는지 확인해 주세요.'
const LAYOUT_CACHE_MAX = 64
const ROLES = ['solo', 'teacher', 'student', 'review', 'tv', 'coach']
const PLAIN_OWNER = /^[A-Za-z0-9_-]{1,64}$/

// 복습 보기의 show를 검사해 얼린 새 객체로 돌려준다. 맞지 않으면 null
function cleanShow(show) {
  if (!show || typeof show !== 'object') return null
  if (show.kind === 't') return Object.freeze({ kind: 't' })
  if (show.kind === 's' && typeof show.owner === 'string' && PLAIN_OWNER.test(show.owner)) return Object.freeze({ kind: 's', owner: show.owner })
  return null
}

const noop = () => {}

// 쓴 사람 키 목록을 검사해 얼린 새 배열로 (같은 키는 한 번만). 배열이 아니면 null
function cleanAuthors(list) {
  if (!Array.isArray(list)) return null
  const out = []
  for (const key of list) if (typeof key === 'string' && PLAIN_OWNER.test(key) && !out.includes(key)) out.push(key)
  return Object.freeze(out)
}

// doc이 없는 저장소(시험용 가짜)에서 자료 목록을 담아 둘 곳. 이 엔진만 본다
function localDoc() {
  const values = new Map()
  return {
    get: (key) => values.get(key),
    all: () => Object.fromEntries(values),
    set(key, value) {
      if (value === null || value === undefined) values.delete(key)
      else values.set(key, value)
      return Promise.resolve()
    },
    subscribe: () => noop,
  }
}

// 듣는 쪽 함수가 낸 오류는 숨기지 않고, 하던 일이 끝난 뒤에 다시 던져 콘솔에 드러낸다
function rethrowLater(error) {
  queueMicrotask(() => {
    throw error
  })
}

// 지금 링크 자료의 상태 칸 (바뀌지 않았으면 같은 객체)
function linkState(record, old) {
  if (!record || !isLinkKind(record.kind)) return null
  if (old && old.kind === record.kind && old.title === record.title && old.url === record.url && old.videoId === record.videoId && old.tvOnly === record.tvOnly) return old
  return Object.freeze({ kind: record.kind, title: record.title, url: record.url, videoId: record.videoId, tvOnly: record.tvOnly === true })
}

const clampIndex = (index, count) => Math.min(Math.max(0, index), Math.max(0, count - 1))

/**
 * 판서 엔진을 만든다 (부품을 모두 deps로 받는 판. 앱에서는 BoardEngine.js의 createBoardEngine을 쓴다).
 * @param {Object} options
 * @param {Element | null} [options.rootEl] 판서 화면 전체를 감싸는 요소 (버튼에 얹힌 손바닥의 click을 막는 곳)
 * @param {Element | null} [options.stageEl] 판 영역 (휠을 듣는 곳)
 * @param {HTMLCanvasElement | null} [options.mainCanvas]
 * @param {HTMLCanvasElement | null} [options.liveCanvas] 포인터를 받는 캔버스
 * @param {HTMLElement | null} [options.overlayEl] 판과 함께 움직이는 버튼들을 담는 요소
 * @param {HTMLTextAreaElement | null} [options.editorEl] 물건의 글을 고치는 <textarea data-object-editor> (15.6). 없으면 텍스트·메모를 만들지 않는다
 * @param {object} [options.store] 필기 층 저장소 (기본: 메모리 저장소)
 * @param {'solo' | 'teacher' | 'student' | 'review' | 'tv' | 'coach'} [options.role] 기본 'solo'(판서 연습). 교사·학생은 방이 준비된 뒤에 만든다 (16.6).
 *   'review'는 지난 수업 복습 보기 (20.4): 층 하나만 보여 주고 아무것도 쓰지 않는다.
 *   'tv'는 TV 화면 (21.2): 교사 층만 보이고, 입력이 없고, 언제나 선생님 화면을 따른다
 *   'coach'는 첨삭 (21.4): 교사 층·학생(self) 층을 읽기만 하고 그 학생의 첨삭 층(f/{self})에 쓴다
 * @param {string} [options.self] 학생일 때 내 층의 키, 첨삭일 때 그 학생의 키 (저장소에 준 self와 같은 값)
 * @param {{ material: string, pageIndex: number }} [options.start] 첨삭: 처음 열 자료·쪽 (없거나 모르는 자리면 첫 자료 1쪽)
 * @param {{ kind: 't' } | { kind: 's', owner: string }} [options.show] 복습 보기에서 보여 줄 층 (review에서 꼭. 모둠 모드에서는 쓰지 않는다)
 * @param {string[]} [options.authors] 모둠 판 (22.2): 이 판에 쓴 적이 있는 사람들의 키. 주면 모둠 모드다(role은 teacher·student·review·tv).
 *   보이는 층 = 사람마다 쓴 사람 층 { kind: 'a', owner } (교사·학생은 내 층을 늘 더한다. 교사의 키는 't'). 바꿀 때는 engine.setAuthors
 * @param {{ next: () => string }} [options.ids] 선 ID를 만드는 곳 (기본: 저장소의 시계 store.now()로 만든다)
 * @param {object} options.deps createRenderer, createInput, createPageImages, loadPdfModule, isPdfSupported, clearStrokePaths,
 *   localStorage, sessionStorage, raf, caf, now, maxControlPoints(시험용), measureText(글자 폭: (text, fontPx) → bu),
 *   setTimeout·clearTimeout(편집 창)
 * @returns {object} 설계 8.5의 engine
 */
export function createEngineCore(options = {}) {
  const { rootEl = null, stageEl = null, mainCanvas = null, liveCanvas = null, overlayEl = null, editorEl = null } = options
  const deps = options.deps ?? {}
  for (const name of ['createRenderer', 'createInput', 'createPageImages']) {
    if (typeof deps[name] !== 'function') throw new TypeError(`판서 엔진: deps.${name} 함수가 필요합니다`)
  }
  const role = options.role ?? 'solo'
  if (!ROLES.includes(role)) throw new TypeError(`판서 엔진: role은 'solo', 'teacher', 'student', 'review', 'tv', 'coach' 중 하나여야 합니다`)
  const self = options.self
  if ((role === 'student' || role === 'coach') && (typeof self !== 'string' || self === '')) {
    throw new TypeError('판서 엔진: 학생·첨삭은 self(그 학생 층의 키)가 있어야 합니다')
  }
  // 모둠 판 (22.2): 쓴 사람 목록이 있으면 모둠 모드
  let authors = cleanAuthors(options.authors)
  const groupMode = authors !== null
  if (groupMode && (role === 'solo' || role === 'coach')) throw new TypeError("판서 엔진: 모둠 판(authors)은 role 'teacher', 'student', 'review', 'tv'에서만 씁니다")
  const solo = role === 'solo'
  const student = role === 'student'
  const review = role === 'review'
  const tv = role === 'tv'
  const coach = role === 'coach'
  // 자료를 더하거나 고치지 못하는 역할 (학생, 복습 보기, TV, 첨삭)
  const viewer = student || review || tv || coach
  // 자료 목록을 바꾸지 않는 엔진: 위의 역할들과 모둠 판(자료는 모둠 설정이 정한다. 더한 화이트보드는 mats로 온다)
  const fixedMats = viewer || groupMode
  // 모둠 판에서 내 층의 키 (선생님은 't'. 복습·TV는 쓰지 않는다)
  const me = groupMode ? (role === 'teacher' ? 't' : student ? self : null) : null
  // 모둠 판의 선생님은 모든 쓴 사람 층을 지우고 고친다
  const groupTeacher = groupMode && role === 'teacher'
  let show = review && !groupMode ? cleanShow(options.show) : null
  if (review && !groupMode && !show) throw new TypeError("판서 엔진: 복습 보기는 show({ kind: 't' } 또는 { kind: 's', owner })가 있어야 합니다")
  const store = options.store ?? createMemoryStore()
  // 선 ID의 시각은 저장소의 시계로 (16.6: 기기 시계가 달라도 순서가 크게 어긋나지 않게)
  const ids = options.ids ?? createIdSource(typeof store.now === 'function' ? { now: () => store.now() } : undefined)
  const setTimer = typeof deps.setTimeout === 'function' ? deps.setTimeout : (fn, ms) => globalThis.setTimeout(fn, ms)
  const clearTimer = typeof deps.clearTimeout === 'function' ? deps.clearTimeout : (id) => globalThis.clearTimeout(id)
  // 교사가 쓰는 중인 선을 조각으로 내보내는가 (16.8)
  const wetOut = role === 'teacher' && !groupMode && LIVE.enabled && Boolean(store.live)
  const raf = typeof deps.raf === 'function' ? deps.raf : (fn) => setTimeout(fn, 16)
  const caf = typeof deps.caf === 'function' ? deps.caf : (id) => clearTimeout(id)
  const clearStrokePaths = typeof deps.clearStrokePaths === 'function' ? deps.clearStrokePaths : noop
  const loadPdfModule =
    typeof deps.loadPdfModule === 'function'
      ? deps.loadPdfModule
      : () => Promise.reject(new Error('판서 엔진: deps.loadPdfModule이 없어 PDF를 열 수 없습니다'))
  const sessionStore = deps.sessionStorage ?? null
  const localStore = deps.localStorage ?? null
  // 첨삭 엔진은 수업 화면 엔진과 한 화면에 함께 산다: 도구·설정은 처음에 읽어 오기만 하고 저장하지 않으며,
  // 모듈 전체에 걸리는 것(필압 반영, 선 윤곽 기억)은 건드리지 않는다
  const keepSession = coach ? null : sessionStore
  const keepLocal = coach ? null : localStore

  let destroyed = false
  let input = null
  let renderer = null

  // ── 상태 묶음과 알림 ─────────────────────────────────────────────────────
  const listeners = new Set()
  let frameScheduled = false
  let frameId = null
  let state = null

  function notifyLater() {
    if (destroyed || frameScheduled) return
    frameScheduled = true
    frameId = raf(() => {
      frameScheduled = false
      if (destroyed) return
      for (const fn of [...listeners]) {
        if (!listeners.has(fn)) continue
        try {
          fn()
        } catch (error) {
          rethrowLater(error)
        }
      }
    })
  }

  // 달라진 칸이 있을 때만 새 묶음을 만든다 (같은 값이면 getState()가 같은 객체를 돌려준다)
  function patch(changes) {
    let next = null
    for (const key of Object.keys(changes)) {
      if (Object.is(state[key], changes[key])) continue
      next ??= { ...state }
      next[key] = changes[key]
    }
    if (!next) return
    state = Object.freeze(next)
    notifyLater()
  }

  let noticeSeq = 0
  function showNotice(kind, message) {
    noticeSeq += 1
    patch({ notice: Object.freeze({ id: noticeSeq, kind, message }) })
  }

  // ── 부품 ─────────────────────────────────────────────────────────────────
  let pdfSupported = false
  try {
    pdfSupported = typeof deps.isPdfSupported === 'function' && Boolean(deps.isPdfSupported())
  } catch {
    pdfSupported = false
  }
  const toolState = loadToolState(sessionStore)
  const firstSettings = loadSettings(localStore)

  const pageImagesOptions = { onUpdate: onPageImagesUpdate }
  if (typeof deps.now === 'function') pageImagesOptions.now = deps.now
  const pageImages = deps.createPageImages(pageImagesOptions)
  const materials = createMaterials({ pageImages, loadPdfModule, onChange: onMaterialsChange })
  // 선과 물건(텍스트·메모)은 같은 층에 섞여 있다. 글자열의 첫 글자로 갈라 두 모음이 나눠 읽는다 (15.2)
  const scene = createScene({ decode: (id, data) => (isObjectData(data) ? undefined : strokeFromData(id, data)) })
  const objScene = createScene({ decode: (id, data) => (isObjectData(data) ? objectFromData(id, data) : undefined) })
  const measureText = typeof deps.measureText === 'function' ? deps.measureText : (text, fontPx) => text.length * fontPx * 0.6
  const objLayouts = createLayoutCache(measureText)
  const layoutOf = (obj) => objLayouts.get(obj)
  const rectOf = (obj) => objectRect(obj, layoutOf(obj))

  let current = null // 지금 보고 있는 자료 (materials의 기록)
  let pageIndex = 0
  let layers = [] // 지금 페이지에서 보여 주는 층들 (2번에는 하나. 3번에서 학생·피드백 층이 더해진다)
  let target = null // 내가 쓰는 층
  let propsOff = null // 지금 페이지의 회전 값 듣기를 그만두는 함수
  let switching = 0 // 페이지·자료를 바꾸는 중 (그동안에는 중간 상태로 "다시 맞춤"을 하지 않는다)
  let lastPageKey = '' // 그리는 쪽에 마지막으로 넘긴 setPage의 내용
  let lastLayout = null
  let pageSizeKnown = true // 지금 페이지의 실제 크기를 아는가 (모르면 배치가 어림이라 아직 쓰지 못한다)
  let lastStatusText = null
  let temporaryPan = false
  let lastHover = null // 펜이 떠 있는 자리 (3번에서 보낸다)
  let session = null // 지금 닿아 있는 펜의 일: { type: 'ink' | 'erase' | 'object' | 'place', api, history, failed, entry }
  let baseTool = toolState.tool // 텍스트·메모 도구가 물건을 놓은 뒤 돌아갈 도구 (펜·형광펜·지우개·화면 이동 중 마지막)
  let edit = null // 편집 중인 물건: { id (새 물건이면 null), kind, draft, fromTool }
  const hold = { pen: false, gesture: false }
  const histories = new Map() // '자료/페이지' → History
  const written = new Set() // 이 판서 화면에서 내가 쓴 적이 있는 층 (hasInk)
  const layoutCache = new Map() // 가로세로비 → layout (같은 비율이면 같은 객체)
  let canWrite = true // 쓸 수 있는가 (교사·판서 연습은 늘 참. 학생은 필기 허용이 켜져 있고 until이 지나지 않았을 때)
  let toolBeforeLock = null // 필기가 잠겨 화면 이동 도구로 바뀐 동안: 풀리면 돌아갈 도구
  let ownLive = null // 내가 쓰는 중인 선 { id, shape }
  let wetPub = null // 교사: 지금 긋는 선의 조각을 내는 장치
  let wetView = null // 학생: 교사가 쓰는 중인 선의 미리 보기
  let readErrorShown = false // 이 페이지에서 "읽을 수 없어요"를 이미 알렸는가
  const propsWaiting = new Set() // 회전 값을 기다리는 자료 키
  let thumbChain = Promise.resolve() // renderPageThumb를 하나씩 차례로 그린다
  const offs = [] // destroy 때 부를 해제 함수들
  const remoteOffs = new Map() // 모둠 판: 남의 층 → 그 층 듣기를 그만두는 함수 (onRemoteInk)
  const remoteInkFns = new Set() // onRemoteInk로 건 함수들
  const pointerFns = new Set() // onPointer로 건 함수들
  let ownWrite = false // 내 쓰기가 저장소에 들어가는 동안 (그 알림은 "남의 새 글씨"가 아니다)
  let contactType = null // 지금 닿아 있는 포인터의 종류 (손가락이 떼어지면 onPointer에 null을 알린다)

  // ── 자료 목록: 주인은 저장소의 doc('mats')다 (16.6). 판서 연습에서는 메모리 저장소 안에 있다 ──
  const matsDoc = typeof store.doc === 'function' ? store.doc('mats') : localDoc()

  // 자료를 목록에 올린다(교사·판서 연습). 같은 내용이면 다시 쓰지 않는다. Doc.set은 그 자리에서 알리므로 onMats가 바로 이어받는다
  function shareMaterial(record) {
    if (destroyed || fixedMats) return
    const text = formatEntry(record)
    if (text === null || text === record.sharedText) return
    record.sharedText = text
    try {
      const done = matsDoc.set(record.id, text)
      if (done && typeof done.then === 'function') done.then(null, noop) // 거절되면 저장소가 그 줄을 되돌려 알린다 (onMats)
    } catch (error) {
      rethrowLater(error)
    }
  }

  for (const [id, text] of Object.entries(matsDoc.all())) {
    if (isRemovedEntry(text)) {
      materials.reserve(id) // 지운 자료: 번호만 기억한다
      continue
    }
    const record = materials.upsert(id, text)
    if (record) record.sharedText = text
  }
  if (!materials.first()) {
    // 교사·판서 연습은 화이트보드 하나로 시작한다. 학생은 목록에 쓰지 못하므로 목록이 올 때까지 이 기기에만 둔다
    const board = materials.addWhiteboard()
    shareMaterial(board)
  }

  // ── 함께보기·필기 허용 (16.6). 판서 연습에는 없다 ──
  const sync = (solo || review || coach)
    ? null
    : createLiveSync({
        role,
        doc: store.doc('live'),
        now: () => store.now(),
        freeWhenOff: groupMode && student, // 모둠 판의 학생: 따라보기가 꺼져 있으면 선생님 자리를 아예 따르지 않는다
        setTimer,
        clearTimer,
        host: {
          position: () => ({ material: current.id, pageIndex }),
          visibleRect: () => (view.ready() ? visibleRect(view.get(), renderer.stage) : null),
          hasMaterial: (id) => Boolean(materials.get(id)),
          goTo: (id, index) => remoteGoTo(id, index),
          isBusy: () => Boolean(session) || hold.gesture || hold.pen,
          followView: (rect) => view.follow(rect),
          unfollowView: () => view.unfollow(),
          onFlags: (flags) => onFlags(flags),
        },
      })
  if (sync) canWrite = sync.canWrite
  if (review || tv) canWrite = false // 복습 보기·TV는 늘 "잠김": 쓰기 명령과 접촉이 모두 기존의 막는 길로 간다
  if (!canWrite) toolBeforeLock = toolState.tool

  // 연결 상태: 한 번 연결된 뒤 끊겼을 때만 거짓. 저장 대기: 서버가 아직 받지 않은 쓰기가 있는가
  const isConnected = () => solo || !store.connection || !(store.connection.everConnected && !store.connection.connected)
  const isUnsaved = () => !solo && Boolean(store.pending) && store.pending.count > 0

  // 처음 갈 자리: 교사가 보던 곳(새로고침한 교사, 들어온 학생). 모르는 자료·쪽이면 첫 자료 1쪽
  let first = materials.first()
  let firstPage = 0
  const startAt = coach ? options.start : sync?.at // (모둠 판의 학생은 따라보기가 꺼져 있으면 null: 첫 자료부터)
  if (startAt && typeof startAt.material === 'string' && Number.isInteger(startAt.pageIndex)) {
    const record = materials.get(startAt.material)
    if (record && startAt.pageIndex >= 0 && startAt.pageIndex < record.pageCount) {
      first = record
      firstPage = startAt.pageIndex
    }
  }

  state = Object.freeze({
    materials: materials.list(),
    materialId: first.id,
    pageIndex: firstPage,
    pageCount: first.pageCount,
    page: Object.freeze({ rotation: 0, status: 'ready', message: '', layout: null }),
    link: null,
    role,
    show,
    authors: groupMode ? authors : null,
    follow: tv || (sync ? sync.follow : false), // TV는 함께보기와 상관없이 늘 따른다
    allowInk: sync ? sync.allowInk : !review,
    canWrite,
    connected: isConnected(),
    unsaved: isUnsaved(),
    tool: canWrite ? toolState.tool : 'move',
    penKind: toolState.penKind,
    pens: toolState.pens,
    favorites: toolState.favorites,
    objectStyle: toolState.objectStyle,
    selection: null,
    editing: null,
    canUndo: false,
    canRedo: false,
    hasInk: false,
    zoom: Object.freeze({ percent: 100, seq: 0 }),
    settings: firstSettings,
    pdfSupported,
    notice: null,
  })

  renderer = deps.createRenderer({
    stageEl,
    mainCanvas,
    liveCanvas,
    overlayEl,
    pageImages,
    getStrokes: () => scene.strokes(),
    getObjects: () => objScene.strokes(),
    raf,
    caf,
    now: typeof deps.now === 'function' ? deps.now : undefined,
  })

  // 판과 함께 움직이는 버튼 층 (8.5). 변환은 그리는 쪽이 프레임마다 넣는다
  if (overlayEl && overlayEl.style) {
    overlayEl.style.transformOrigin = '0 0'
    overlayEl.style.pointerEvents = 'none'
    overlayEl.style.width = `${BOARD_W}px`
    overlayEl.style.height = `${BOARD_H}px`
  }

  const view = createViewState({
    getStage: () => renderer.stage,
    getContentRect: () => contentBounds(state.page.layout, contentItems()),
    getToolbarPosition: () => state.settings.toolbarPosition,
    onChange(next, { scaleChanged, first: firstView, follow: followed }) {
      renderer.setView(next)
      if (sync) sync.viewChanged() // 교사: 보이는 사각형이 달라졌다
      if (!scaleChanged) return
      // 배율이 바뀌면 "NN%"를 잠깐 보여 준다(seq). 판서 화면을 열 때의 첫 맞춤과 따라보기로 바뀐 것에는 보여 주지 않는다
      const percent = scalePercent(next)
      const seq = state.zoom.seq + (firstView || followed ? 0 : 1)
      if (percent !== state.zoom.percent || seq !== state.zoom.seq) patch({ zoom: Object.freeze({ percent, seq }) })
    },
  })

  // ── 되돌리기 기록, 저장소에 쓰기 ─────────────────────────────────────────
  function historyOf(record, index) {
    const key = `${record.id}/${pageKey(index)}`
    let history = histories.get(key)
    if (!history) histories.set(key, (history = new History()))
    return history
  }

  function syncFlags() {
    if (destroyed || !current) return
    const history = historyOf(current, pageIndex)
    let hasInk = false
    for (const layer of written) {
      if (layer.size > 0) {
        hasInk = true
        break
      }
    }
    patch({ canUndo: history.canUndo, canRedo: history.canRedo, hasInk })
  }

  // 저장소에 쓴다. 결과를 기다리지 않는다. 거절되면(3번: 서버가 받지 않음) onError를 부른다
  function applyOps(ops, onError, options) {
    if (destroyed) return // destroy() 뒤에는 어떤 쓰기도 하지 않는다
    for (const op of ops) written.add(op.layer)
    let promise
    ownWrite = true // 저장소는 내 쓰기의 알림을 apply 안에서 바로 준다 (남의 새 글씨로 알리지 않게)
    try {
      promise = options ? store.apply(ops, options) : store.apply(ops)
    } catch (error) {
      onError(error)
      return
    } finally {
      ownWrite = false
    }
    if (promise && typeof promise.then === 'function') {
      promise.then(null, (error) => {
        if (!destroyed) onError(error)
      })
    }
  }

  // 거절된 쓰기의 기록 칸을 뺀다 (저장소가 화면의 선은 이미 되돌려 놓았다)
  function failEntry(history, entry) {
    if (entry) history.drop(entry)
    // 필기가 잠긴 동안 뒤늦게 온 거절(막 쓴 선을 서버가 받지 않음)은 조용히 넘긴다 (16.6)
    if (canWrite) showNotice('error', coach ? MSG_COACH_SAVE_FAILED : MSG_SAVE_FAILED)
    syncFlags()
  }

  // ── 쓰는 중인 선의 목록 (16.6): 그리는 쪽에 넘기는 곳은 여기 하나다 ─────
  const whereKey = () => `${current.id}/${pageKey(pageIndex)}`
  function pushLive() {
    const list = wetView ? wetView.items(whereKey()) : []
    if (ownLive) list.push(ownLive) // 내 선이 맨 위
    renderer.setLive(list)
  }
  // 선 긋기 모듈(inkSession)에 넘기는 창구: 내 몫만 바꾼다
  const liveSlot = {
    show(item) {
      ownLive = item
      pushLive()
    },
  }
  function stopWet(discard) {
    if (wetPub) wetPub.stop()
    wetPub = null
    if (discard && wetOut && !destroyed) store.live.clear() // 버린 선의 조각을 지운다
  }

  // ── 페이지 ───────────────────────────────────────────────────────────────
  function readRotation(record, index) {
    if (record.kind !== 'pdf') return 0
    const value = store.props({ material: record.id, page: pageKey(index) }).get('rot')
    return value === 90 || value === 180 || value === 270 ? value : 0
  }

  // 그 자료의 회전 값을 받았는가 (실시간 저장소는 자료마다 한 번 받아 온다). 아직이면 받은 뒤에 다시 계산한다
  function rotationKnown(record, index) {
    const props = store.props({ material: record.id, page: pageKey(index) })
    if (props.ready !== false) return true
    if (!propsWaiting.has(record.id) && typeof props.whenReady === 'function') {
      propsWaiting.add(record.id)
      const done = () => {
        propsWaiting.delete(record.id)
        if (!destroyed && record === current) refreshPage()
      }
      props.whenReady().then(done, () => propsWaiting.delete(record.id))
    }
    return false
  }

  // 한 페이지에서 보여 주는 층들 (아래 → 위)과 그중 내가 쓰는 층의 자리 (write: 없으면 -1):
  //   교사·판서 연습: 교사 층에 쓴다 / 학생: 교사 층 + 자기 층(여기에 쓴다) + 받은 첨삭(읽기만)
  //   복습 보기: 선생님을 고르면 교사 층, 학생을 고르면 그 학생 층 + 그 학생의 첨삭 (쓰지 않는다) / TV: 교사 층 (쓰지 않는다)
  //   첨삭: 교사 층 + 그 학생 층(읽기만) + 그 학생의 첨삭 층(여기에 쓴다)
  //   모둠 판: 쓴 사람마다 층 하나(교사·학생은 내 층을 늘 더한다). 내 층에 쓴다 (복습·TV는 쓰지 않는다)
  function pagePlan(material, index) {
    const page = pageKey(index)
    if (groupMode) {
      const owners = me && !authors.includes(me) ? [...authors, me] : authors
      return { refs: owners.map((owner) => ({ material, page, kind: 'a', owner })), write: me ? owners.indexOf(me) : -1 }
    }
    const t = { material, page, kind: 't' }
    const s = (owner) => ({ material, page, kind: 's', owner })
    const f = (owner) => ({ material, page, kind: 'f', owner })
    if (review) return show.kind === 't' ? { refs: [t], write: -1 } : { refs: [s(show.owner), f(show.owner)], write: -1 }
    if (tv) return { refs: [t], write: -1 }
    if (student) return { refs: [t, s(self), f(self)], write: 1 }
    if (coach) return { refs: [t, s(self), f(self)], write: 2 }
    return { refs: [t], write: 0 }
  }
  const layerRefs = (material, index) => pagePlan(material, index).refs

  function layoutFor(aspect) {
    let layout = layoutCache.get(aspect)
    if (!layout) {
      if (layoutCache.size >= LAYOUT_CACHE_MAX) layoutCache.clear()
      const made = layoutPage(aspect)
      layout = Object.freeze({ card: Object.freeze(made.card), image: Object.freeze(made.image), footer: Object.freeze(made.footer) })
      layoutCache.set(aspect, layout)
    }
    return layout
  }

  // 지금 페이지의 모습(회전, 배치, 불러오는 중인가)을 다시 계산해 상태와 그리는 쪽에 알린다.
  // 자료·페이지·회전·페이지 크기·문서·툴바 위치·페이지 그림 중 무엇이 바뀌든 이것 하나를 부른다.
  function refreshPage() {
    if (destroyed || !current) return
    const record = current
    let rotation = 0
    let layout = null
    let status = 'ready'
    let message = ''
    let sizeKnown = true
    const neighbors = []
    if (isLinkKind(record.kind)) {
      status = 'link' // 필기 층이 없는 쪽: 화면이 판 자리에 영상 틀·주소 카드를 띄운다
    } else if (record.kind === 'group') {
      status = 'group' // 모둠 수업 자료: 화면이 판 자리에 모둠 화면을 띄운다 (필기 층 없음)
    } else if (record.kind === 'pdf') {
      rotation = readRotation(record, pageIndex)
      const { aspect, known } = materials.aspect(record, pageIndex, rotation)
      // 회전을 아직 모르면(값을 받는 중) 크기를 모르는 것과 같다: 그 위에 쓰면 회전 값이 왔을 때 필기가 어긋난다
      sizeKnown = known && rotationKnown(record, pageIndex)
      layout = layoutFor(aspect)
      const wanted = [pageIndex]
      for (let d = 1; d <= RENDER.neighborPages; d++) {
        for (const index of [pageIndex + d, pageIndex - d]) {
          if (index < 0 || index >= record.pageCount) continue
          const userRotation = readRotation(record, index)
          // 크기를 아직 모르는 이웃은 가장 가까운 아는 페이지(보통 지금 페이지)의 크기로 어림한다
          neighbors.push({ pageIndex: index, userRotation, aspect: materials.aspect(record, index, userRotation).aspect })
          wanted.push(index)
        }
      }
      materials.requestSizes(record, wanted, onPageSize)
      if (record.openError) {
        status = 'error'
        message = record.openError
      } else if (!record.file) {
        // 이 기기에 파일이 없는 PDF (학생, 새로고침한 교사): 흰 종이만 보이고 필기는 할 수 있다. 화면이 [PDF 파일 열기]를 띄운다
        status = 'nofile'
      } else if (!materials.isOpen(record)) {
        status = 'loading'
      } else {
        const imageStatus = pageImages.status(pageIndex)
        if (imageStatus === 'error') {
          status = 'error'
          message = pageImages.error(pageIndex)?.message || MSG_PAGE_FAILED
        } else if (imageStatus !== 'ready' || !sizeKnown) status = 'loading'
      }
    }
    const old = state.page
    const same = old.rotation === rotation && old.status === status && old.message === message && old.layout === layout
    const page = same ? old : Object.freeze({ rotation, status, message, layout })
    const layoutChanged = layout !== lastLayout
    lastLayout = layout
    pageSizeKnown = sizeKnown
    patch({ materialId: record.id, pageIndex, pageCount: record.pageCount, page, link: linkState(record, state.link) })

    const args = { kind: record.kind, pageIndex, userRotation: rotation, layout, neighbors, toolbarPosition: state.settings.toolbarPosition }
    // 문서가 다시 열리면 내용이 같아도 한 번 더 알린다 (그리는 쪽이 페이지 그림의 목표를 다시 잡아야 한다)
    const key = JSON.stringify([record.id, materials.docVersion, args])
    if (key !== lastPageKey) {
      lastPageKey = key
      renderer.setPage(args)
    }
    // 페이지를 그리지 못했으면 "불러오는 중" 대신 그 까닭을 캔버스에 쓴다 (그리는 쪽에 이 기능이 있을 때)
    // (파일이 없는 PDF는 빈 글자를 넘겨 "불러오는 중"을 지운다: 안내는 화면이 종이 가운데에 띄운다)
    const statusText = status === 'error' ? message : status === 'nofile' ? ' ' : null
    if (statusText !== lastStatusText && typeof renderer.setPageStatusText === 'function') {
      lastStatusText = statusText
      renderer.setPageStatusText(statusText)
    }
    if (sizeKnown && record.needsFirstFit && switching === 0 && !session) {
      // 처음 여는 자료: 어림한 크기로 한 번 맞춰 두었다. 진짜 크기를 알았으니 다시 맞춘다.
      // (그 사이에 손가락으로 화면을 움직여 자동 맞춤이 꺼졌더라도 맞춘다. 안 그러면 어림한 배율 그대로 페이지가 잘려 보인다)
      record.needsFirstFit = false
      view.fit()
    } else if (layoutChanged && switching === 0 && !session) {
      // 페이지의 자리가 달라졌으면(크기를 알게 됨, 다른 곳에서 회전함) 자동 맞춤일 때 다시 맞춘다
      view.refitIfAuto()
    }
    // 교사: 자료·페이지가 달라졌으면 내보낸다 (바꾸는 도중의 중간 상태는 내보내지 않는다)
    if (sync && switching === 0) sync.positionChanged()
  }

  function onPageSize(record, index) {
    if (destroyed) return
    if (index === 0 && record.wantShare) shareNew(record)
    if (record === current) refreshPage()
  }

  // 이 기기에서 연 PDF를 자료 목록에 올린다 (16.6): 1쪽 크기를 알면 바로 쓰고,
  // 그 뒤 뒤에서 모든 쪽의 크기를 읽어 1쪽과 다른 쪽이 있으면 한 번 더 쓴다 (학생 화면의 종이 자리가 맞게).
  // 판서 연습은 보는 사람이 없으므로 모든 쪽을 읽지 않는다
  function shareNew(record) {
    if (viewer || !record.sizes.has(0)) return
    shareMaterial(record)
    if (solo || record.scanning || !materials.isOpen(record)) return
    record.scanning = true
    materials.scanSizes(record, onPageSize).then((done) => {
      record.scanning = false
      if (destroyed || !done) return // 문서가 닫혔다: 다시 열릴 때 이어서 읽는다
      record.wantShare = false
      shareMaterial(record)
    }, noop)
  }

  // 자료 목록(doc 'mats')이 알려 온 한 줄
  function onMats(id, text) {
    if (destroyed) return
    if (isRemovedEntry(text)) materials.reserve(id)
    if (text === undefined || text === null || isRemovedEntry(text)) {
      // 줄이 없어졌거나(거절된 쓰기가 되돌려짐) 선생님이 지웠다. 하나뿐인 자료는 남긴다
      const gone = materials.get(id)
      const next = materials.list().map((m) => materials.get(m.id)).find((r) => r !== gone && !r.adding)
      if (!gone || !next) return
      if (gone === current) switchTo(next)
      materials.remove(gone)
      return
    }
    const known = materials.get(id)
    const record = materials.upsert(id, text)
    if (!record) return
    record.sharedText = text
    if (!known && sync) sync.materialsChanged() // 학생: 기다리던 자료가 왔을 수 있다
  }

  function onPageImagesUpdate() {
    if (destroyed || !renderer) return
    renderer.invalidate()
    refreshPage()
  }

  function onMaterialsChange(what) {
    if (destroyed || !state) return
    if (what === 'list') patch({ materials: materials.list() })
    refreshPage()
  }

  // 지금 (자료, 페이지)의 층을 잡고 그리는 쪽에 알린다. 보기는 부른 쪽이 정한다
  function enterPage() {
    switching += 1
    patch({ selection: null }) // 고르기는 페이지·자료가 바뀌면 풀린다
    try {
      // 링크 자료에는 필기 층이 없다: 층도 회전 값도 듣지 않는다 (쓸 곳이 없으므로 펜·지우개·물건이 쉰다)
      const link = isInkless(current.kind)
      const plan = link ? { refs: [], write: -1 } : pagePlan(current.id, pageIndex)
      const refs = plan.refs
      layers = refs.map((ref) => store.layer(ref))
      target = plan.write >= 0 ? layers[plan.write] : null
      watchRemote(plan)
      readErrorShown = false
      if (propsOff) propsOff()
      // 회전은 페이지의 공유 자료다. 다른 곳(3번: 교사 화면)에서 바꾸면 따라간다
      propsOff = link || refs.length === 0
        ? null
        : store.props(refs[0]).subscribe((key) => {
            if (key === 'rot') refreshPage()
          })
      refreshPage()
      scene.setLayers(layers)
      objScene.setLayers(layers)
      // 앞뒤 쪽의 층을 미리 듣게 한다 (넘기자마자 필기가 보이게)
      if (typeof store.keepWarm === 'function') {
        const warm = []
        for (const index of [pageIndex + 1, pageIndex - 1]) {
          if (!link && index >= 0 && index < current.pageCount) warm.push(...layerRefs(current.id, index))
        }
        store.keepWarm(warm)
      }
      if (wetView) pushLive() // 미리 보기는 지금 자료·페이지의 것만 그린다
    } finally {
      switching -= 1
    }
    syncFlags()
  }

  // 모둠 판: 남의 층(내 층이 아닌 쓴 사람 층)을 따로 듣다가, 처음 묶음 뒤에 더해진 글씨를 onRemoteInk로 알린다 (커서·이름표, 22.6)
  // keep: 쓴 사람 목록만 바뀌었다(같은 쪽). 이미 듣던 층은 그대로 두고, 빠진 층만 그만두고 새 층만 듣는다
  function watchRemote(plan, keep = false) {
    const wanted = new Map()
    if (groupMode) plan.refs.forEach((ref, index) => index !== plan.write && wanted.set(layers[index], ref))
    for (const [layer, off] of [...remoteOffs]) {
      if (keep && wanted.has(layer)) continue
      off()
      remoteOffs.delete(layer)
    }
    for (const [layer, ref] of wanted) {
      if (remoteOffs.has(layer)) continue
      let loaded = false
      remoteOffs.set(
        layer,
        layer.subscribe((change, info) => {
          if (info && info.initial) {
            loaded = true
            return
          }
          if (!loaded || ownWrite || destroyed || remoteInkFns.size === 0) return
          for (const [id, data] of Object.entries((change && change.add) || {})) remoteInk(ref, id, data)
        }),
      )
    }
  }

  // 모둠 판: 쓴 사람 목록이 바뀌었을 때 지금 쪽의 층만 고친다 (22.2). 바뀐 사람의 층만 더하거나 빼고,
  // 고르기·보기·편집 중인 글은 그대로 둔다 (enterPage처럼 쪽에 다시 들어가지 않는다)
  function relayerAuthors() {
    if (!current || isInkless(current.kind)) return
    const plan = pagePlan(current.id, pageIndex)
    layers = plan.refs.map((ref) => store.layer(ref))
    target = plan.write >= 0 ? layers[plan.write] : null
    watchRemote(plan, true)
    scene.setLayers(layers, { keep: true })
    objScene.setLayers(layers, { keep: true })
    if (typeof store.keepWarm === 'function') {
      const warm = []
      for (const index of [pageIndex + 1, pageIndex - 1]) {
        if (index >= 0 && index < current.pageCount) warm.push(...layerRefs(current.id, index))
      }
      store.keepWarm(warm)
    }
    syncFlags()
  }

  // 글씨 하나의 자리(판 단위)를 구해 알린다: 선은 마지막 점, 물건은 왼쪽 위
  function remoteInk(ref, id, data) {
    let x
    let y
    try {
      if (isObjectData(data)) {
        const obj = objectFromData(id, data)
        if (!obj) return
        x = obj.x
        y = obj.y
      } else {
        const stroke = strokeFromData(id, data)
        if (!stroke || !(stroke.n > 0)) return
        x = stroke.pts[(stroke.n - 1) * 3] / GRID
        y = stroke.pts[(stroke.n - 1) * 3 + 1] / GRID
      }
    } catch {
      return // 읽을 수 없는 글자열
    }
    const event = Object.freeze({ owner: ref.owner, material: ref.material, pageIndex: Number(ref.page.slice(1)) - 1, x, y })
    for (const fn of [...remoteInkFns]) {
      try {
        fn(event)
      } catch (error) {
        rethrowLater(error)
      }
    }
  }

  // 포인터 자리(캔버스 css px → 판 단위)를 onPointer로 알린다. null이면 판을 떠났다
  function pointerAt(point) {
    if (destroyed || pointerFns.size === 0) return
    let event = null
    if (point) {
      if (!current || !view.ready()) return
      const b = toBoard(view.get(), point.x, point.y)
      event = Object.freeze({ material: current.id, pageIndex, x: b.x, y: b.y })
    }
    for (const fn of [...pointerFns]) {
      try {
        fn(event)
      } catch (error) {
        rethrowLater(error)
      }
    }
  }

  // ── 자료 ─────────────────────────────────────────────────────────────────
  // 자료의 PDF 문서를 (다시) 연다. 열려 있던 다른 문서는 닫힌다
  function reopen(record) {
    materials.open(record).then(
      () => {
        if (destroyed) return
        materials.requestThumb(record)
        if (current === record) {
          pageIndex = clampIndex(pageIndex, record.pageCount)
          refreshPage()
        } else if (current.kind === 'pdf' && !current.file) {
          // 여는 동안 파일 없는 다른 PDF로 옮겨 갔다. 열린 문서를 그대로 두면 그 자료의 종이 자리에 이 문서의 쪽이 그려진다.
          // 닫아 두고, 이 자료로 돌아오면 다시 연다
          materials.close()
        }
        if (record.wantShare) shareNew(record) // 다 읽지 못한 쪽 크기를 이어서 읽는다
      },
      (error) => {
        if (destroyed || isAbortError(error)) return
        record.openError = (error && error.message) || MSG_PDF_FAILED
        showNotice('error', record.openError)
        if (current === record) refreshPage()
      },
    )
  }

  function switchTo(record) {
    if (record === current) return
    finishContact()
    finishEditing() // 고치던 물건은 떠나는 페이지에 저장한다
    switching += 1
    try {
      if (current) {
        // 아직 진짜 크기에 맞춰 보지 못한 자료의 보기는 기억하지 않는다 (돌아왔을 때 다시 맞춘다).
        // 따라보는 중의 보기도 기억하지 않는다 (16.6)
        if (!view.following) current.saved = current.needsFirstFit ? null : view.snapshot()
        current.pageIndex = pageIndex
      }
      current = record
      pageIndex = clampIndex(record.pageIndex, record.pageCount)
      // PDF 문서는 한 번에 하나만 열어 둔다. 화이트보드로 갈 때는 열린 문서를 그대로 둔다 (파일이 없는 자료는 열 것이 없다)
      if (record.kind === 'pdf' && record.file && !materials.isOpen(record) && materials.opening !== record) reopen(record)
      // 파일이 없는 PDF 자료로 갈 때는 열려 있던 다른 PDF의 문서를 닫는다 (그 문서의 쪽 그림이 이 자료의 종이에 그려지지 않게)
      else if (record.kind === 'pdf' && !record.file && materials.hasDocument) materials.close()
      enterPage()
    } finally {
      switching -= 1
    }
    view.restore(record.saved) // 처음 여는 자료는 화면에 맞춘다
    record.needsFirstFit = !record.saved && !pageSizeKnown
    if (sync) sync.positionChanged()
  }

  // 학생: 교사가 간 자료·페이지로 옮긴다. 쓰던 것을 끝내고(선은 확정, 편집은 저장) 바로 옮긴다 (16.6).
  // "진행 중에는 명령을 받지 않는다"(6장)에 걸리지 않는다
  function remoteGoTo(id, index) {
    const record = materials.get(id)
    if (destroyed || !record) return
    finishContact()
    finishEditing()
    if (record !== current) {
      record.pageIndex = clampIndex(index, record.pageCount)
      switchTo(record)
    } else turnTo(clampIndex(index, record.pageCount))
  }

  // 같은 자료의 다른 페이지로
  function turnTo(next) {
    if (next === pageIndex) return
    finishEditing() // 고치던 물건은 떠나는 페이지에 저장한다
    pageIndex = next
    current.pageIndex = next
    enterPage()
    view.pageTurned()
    if (sync) sync.positionChanged()
  }

  // ── 펜이 닿아 있는 동안 ──────────────────────────────────────────────────
  function setHold(changes) {
    Object.assign(hold, changes)
    renderer.setHold({ pen: hold.pen, gesture: hold.gesture })
  }

  // 접촉 중의 쓰기가 거절됐다: 그 접촉의 기록 칸을 뺀다 (아직 넣기 전이면 넣지 않는다)
  function sessionFailed(record) {
    if (record.discarded) return
    record.failed = true
    failEntry(record.history, record.entry)
    record.entry = null
  }

  function pushContactEntry(record, ops) {
    if (!record.failed) {
      const entry = { type: 'ink', ops }
      if (record.history.push(entry)) record.entry = entry
    }
    syncFlags()
  }

  function finishRecord(record, point, { tap = true } = {}) {
    if (record.type === 'object') {
      endObjectContact(record, point, { tap })
      return
    }
    if (record.type === 'place') {
      if (tap) endPlace(record)
      return
    }
    if (record.type === 'ink') {
      stopWet(false)
      const { pieces } = record.api.end(point)
      // 조각은 확정하는 쓰기가 함께 지운다 (clearLive). 나뉜 직후에 떼어 마지막 선을 넣지 않은 때에는 남은 조각을 여기서 지운다
      if (wetOut) store.live.clear()
      setHold({ pen: false })
      pushContactEntry(record, [{ layer: record.layer.ref, add: pieces, remove: {} }])
    } else {
      pushContactEntry(record, record.api.end(point, { tap }))
    }
  }

  // 엔진이 스스로 페이지를 바꿔야 할 때(자료가 다 열림 등): 쓰던 선을 먼저 확정한다
  function finishContact() {
    if (!session) return
    const record = session
    session = null
    finishRecord(record, null, { tap: false })
  }

  // 접촉을 버린다 (손바닥으로 본 선, 필기가 잠김): 선은 버리고, 옮기던 물건은 제자리로, 지우개는 그때까지 지운 것을 유지한다
  function dropContact(record, { locked = false } = {}) {
    if (record.type === 'ink' && locked) {
      // 필기가 잠기는 순간의 긴 선: 이미 저장된 조각은 남기고(지우는 쓰기도 거절된다) 되돌리기 한 칸으로 넣는다.
      // 쓰던 마지막 조각만 버린다
      const { pieces, count } = record.api.discard({ keep: true })
      stopWet(true)
      setHold({ pen: false })
      if (count > 0) pushContactEntry(record, [{ layer: record.layer.ref, add: pieces, remove: {} }])
      else {
        record.discarded = true
        syncFlags()
      }
      return
    }
    if (record.type === 'object') {
      endObjectContact(record, null, { tap: false, discard: true }) // 끌던 화면은 그대로
      return
    }
    if (record.type === 'place') return
    if (record.type === 'erase') {
      finishRecord(record, null, { tap: false }) // 취소된 접촉을 "톡 누르기"로 보지는 않는다
      return
    }
    record.discarded = true // 버린 접촉의 쓰기가 뒤늦게 거절돼도 알릴 것이 없다
    record.api.discard()
    stopWet(true)
    setHold({ pen: false })
    syncFlags()
  }

  // 접촉·제스처가 끝났다. 학생: 그동안 미뤄 둔 교사의 보기 변화를 적용한다
  function contactDone() {
    if (sync && !destroyed) sync.idle()
  }

  // ── 쓸 수 있는가 (16.6) ─────────────────────────────────────────────────
  // 필기가 잠기는 순간: 쓰던 선은 버리고(확정하면 서버가 거절한다), 옮기던 물건은 제자리로, 고르기는 풀고,
  // 열려 있던 편집 창은 저장하지 않고 닫는다. 도구는 화면 이동이 된다(이 도구는 저장하지 않는다)
  function lockWriting() {
    if (session) {
      const record = session
      session = null
      dropContact(record, { locked: true })
      contactDone() // 그 접촉 동안 미뤄 둔 교사의 보기 변화가 있으면 지금 적용한다
    }
    if (edit) {
      const done = edit
      edit = null
      editor.close()
      if (done.id !== null) renderer.setObjectOverride?.(done.id, undefined)
    }
    toolBeforeLock = OBJECT_TOOLS.includes(state.tool) ? baseTool : state.tool
    patch({ tool: 'move', selection: null, editing: null })
    showNotice('info', MSG_LOCKED)
  }

  function onFlags(flags) {
    if (destroyed) return
    const was = canWrite
    canWrite = flags.canWrite
    if (was && !canWrite) lockWriting()
    patch({ follow: tv || flags.follow, allowInk: flags.allowInk, canWrite })
    if (!was && canWrite) {
      // 다시 쓸 수 있다: 쓰던 도구로 돌아간다
      patch({ tool: toolBeforeLock ?? baseTool })
      toolBeforeLock = null
    }
  }

  // 지금 보는 것이 링크 자료(필기 층이 없는 쪽)인가
  const onLinkPage = () => Boolean(current) && isInkless(current.kind)

  // 지금 페이지의 층을 다 불러왔는가. 지우개·고르기·지우기·되돌리기는 이것을 기다린다 (펜과 새 물건은 기다리지 않는다)
  const loaded = () => scene.ready && objScene.ready
  // 내가 고칠 수 있는 층인가: 내가 쓰는 층 하나뿐이다. 저장소가 쓸 수 있다고 해도 남의 층(학생 화면의 첨삭, 첨삭 화면의 학생 필기)은
  // 지우개·고르기·모두 지우기가 건드리지 않는다
  // 모둠 판의 선생님은 예외: 지금 쪽의 모든 쓴 사람 층을 지우고 고친다 (학생 글씨를 지운다, 22.2)
  const mine = (layer) => Boolean(layer) && Boolean(layer.writable) && (layer === target || (groupTeacher && layers.includes(layer)))
  // 지우개가 보는 선 모음: 내 층의 선만 "쓸 수 있는 층"으로 보인다
  const eraseScene = {
    strokes: () => scene.strokes(),
    layerOf: (id) => {
      const layer = scene.layerOf(id)
      return mine(layer) ? layer : undefined
    },
  }

  // ── 물건 (텍스트·메모, 15장) ───────────────────────────────────────────
  // 쓸 수 있는 층의 물건만 고르고 옮기고 고친다 (3번: 남의 물건은 건드리지 않는다)
  const canTouch = (obj) => canWrite && Boolean(obj) && mine(objScene.layerOf(obj.id))
  const HIT_PAD_PX = 4 // 펜 끝이 물건 가장자리를 조금 빗나가도 잡히게 (화면 px)

  // "화면에 맞춤"의 내용: 선들 + 물건들의 사각형 (layout.js의 contentBounds가 읽는 { bounds } 모양, gu)
  function contentItems() {
    const strokes = scene.strokes()
    const objects = objScene.strokes()
    if (!objects.length) return strokes
    const items = objects.map((obj) => {
      const r = rectOf(obj)
      return { bounds: [r.x * GRID, r.y * GRID, (r.x + r.w) * GRID, (r.y + r.h) * GRID] }
    })
    return strokes.concat(items)
  }

  // (x, y) bu 아래의 맨 위 물건 중 고칠 수 있는 것. written: 글이 있는 물건(텍스트·메모)만 — 텍스트·메모 도구는 그림 위를 눌러도 새 글을 놓는다
  function hitTouchable(b, written = false) {
    const objects = objScene.strokes()
    if (!objects.length) return null
    return hitObject(objects.filter((obj) => canTouch(obj) && !(written && obj.type === 'image')), b.x, b.y, rectOf, HIT_PAD_PX / view.get().s)
  }

  const draftOf = (obj) =>
    obj.type === 'image'
      ? { id: obj.id, type: 'image', x: obj.x, y: obj.y, w: obj.w, h: obj.h, rot: obj.rot, file: obj.file, bytes: obj.bytes }
      : obj.type === 'memo'
      ? { id: obj.id, type: 'memo', x: obj.x, y: obj.y, w: obj.w, h: obj.h, color: obj.color, text: obj.text }
      : { id: obj.id, type: 'text', x: obj.x, y: obj.y, w: obj.w, color: obj.color, size: obj.size, text: obj.text }

  // 상태의 selection (바뀐 것이 없으면 같은 객체)
  function selectionOf(obj) {
    const r = rectOf(obj)
    const old = state.selection
    if (
      old &&
      old.id === obj.id &&
      old.kind === obj.type &&
      old.color === obj.color &&
      old.size === obj.size &&
      old.rect.x === r.x &&
      old.rect.y === r.y &&
      old.rect.w === r.w &&
      old.rect.h === r.h
    ) {
      return old
    }
    const sel = { id: obj.id, kind: obj.type, rect: Object.freeze(r), color: obj.color }
    if (obj.type === 'text') sel.size = obj.size
    return Object.freeze(sel)
  }
  const select = (obj) => patch({ selection: obj ? selectionOf(obj) : null })

  // 고른 물건을 저장된 모습에 맞춘다 (되돌리기·다시하기로 바뀌거나 없어졌을 때). 옮기는 중이면 미리 보기를 그대로 둔다
  function syncSelection() {
    const sel = state.selection
    if (!sel || (session && session.type === 'object' && session.obj && session.obj.id === sel.id)) return
    select(objScene.get(sel.id) ?? null)
  }

  function encodeSafely(obj) {
    try {
      return encodeObject(obj)
    } catch (error) {
      rethrowLater(error)
      return null
    }
  }

  // 물건 하나를 쓴다: 저장소 한 번, 되돌리기 한 칸. before/after는 글자열 (없으면 null). 바뀌면 { 새것 } 더하기 + { 옛것 } 지우기
  function writeObject(layer, id, before, after) {
    if (before === after) return
    const add = after === null ? {} : { [id]: after }
    const remove = before === null ? {} : { [id]: before }
    const history = historyOf(current, pageIndex)
    const entry = { type: 'ink', ops: [{ layer: layer.ref, add, remove }] }
    history.push(entry)
    applyOps([{ layer, add, remove }], () => failEntry(history, entry))
    syncFlags()
  }

  // 있던 물건을 새 모습으로 (판 안으로 넣고, 실제로 달라졌을 때만). changed가 null이면 지운다
  function rewriteObject(obj, changed) {
    const layer = objScene.layerOf(obj.id)
    if (!mine(layer)) return
    let after = null
    if (changed !== null) {
      after = encodeSafely(clampObjectToBoard(changed, layoutOf(changed)))
      if (after === null || after === encodeSafely(draftOf(obj))) return
    }
    writeObject(layer, obj.id, obj.data, after)
  }

  const editHeight = (text) => (edit ? layoutOf({ ...edit.draft, text }).height : 0)

  // 편집 창을 연다 (펜을 뗀 이벤트 안이나 버튼 click 안에서: 화면 키보드). obj가 null이면 새 물건
  function startEdit(obj, draft, fromTool) {
    if (!editor || edit || destroyed || draft.type === 'image') return // 그림에는 고칠 글이 없다
    edit = { id: obj ? obj.id : null, kind: draft.type, draft, fromTool }
    if (obj) renderer.setObjectOverride?.(obj.id, null) // 편집하는 동안은 캔버스에 그리지 않는다
    editor.open(draft, editHeight)
    patch({ editing: Object.freeze({ id: edit.id, kind: edit.kind }) })
  }

  // 텍스트·메모 도구로 빈 곳을 눌렀다: 그 자리(왼쪽 위)에 새 물건을 만들며 편집을 시작한다
  function placeNew(kind, b) {
    const style = state.objectStyle
    let draft
    if (kind === 'memo') {
      draft = { type: 'memo', x: b.x, y: b.y, w: OBJECTS.memoSize, h: OBJECTS.memoSize, color: style.memo.color, text: '' }
    } else {
      // 오른쪽 끝 가까이 누르면 상자를 줄인다 (누른 자리에서 글이 시작되게)
      const w = Math.min(OBJECTS.textDefaultWidth, Math.max(OBJECTS.textMinWidth, Math.floor(BOARD_W - b.x)))
      draft = { type: 'text', x: b.x, y: b.y, w, color: style.text.color, size: style.text.size, text: '' }
    }
    const placed = clampObjectToBoard(draft, layoutOf(draft))
    startEdit(null, { ...placed, x: Math.round(placed.x), y: Math.round(placed.y) }, kind)
  }

  /** 편집을 끝내고 글을 저장한다. 새 텍스트가 비었으면 만들지 않고, 있던 텍스트를 비웠으면 지운다. 메모는 비어도 남는다 */
  function finishEditing() {
    if (!edit) return
    const done = edit
    edit = null
    const text = cleanObjectText(editor.value())
    editor.close()
    const draft = { ...done.draft, text }
    const empty = draft.type === 'text' && text.trim() === ''
    if (done.id === null) {
      if (!empty && target && target.writable) {
        const data = encodeSafely(clampObjectToBoard(draft, layoutOf(draft)))
        if (data) writeObject(target, ids.next(), null, data)
      }
    } else {
      const now = objScene.get(done.id)
      if (now) rewriteObject(now, empty ? null : draft)
      renderer.setObjectOverride?.(done.id, undefined)
    }
    const changes = { editing: null }
    // 텍스트·메모 도구로 놓았거나 고쳤으면 그 전 도구로 돌아간다 (15.5)
    if (OBJECT_TOOLS.includes(done.fromTool) && state.tool === done.fromTool) changes.tool = baseTool
    patch(changes)
    if (changes.tool) persistTools()
    syncSelection()
  }

  const editor = editorEl
    ? createObjectEditor({
        el: editorEl,
        onFinish: () => finishEditing(),
        ...(typeof deps.setTimeout === 'function' ? { setTimer: deps.setTimeout } : {}),
        ...(typeof deps.clearTimeout === 'function' ? { clearTimer: deps.clearTimeout } : {}),
      })
    : null

  // 텍스트·메모 도구의 펜·마우스 접촉. 뗄 때 연다 (끌어도 톡 누르기와 같다)
  function startPlace(info, point) {
    // 손가락은 "손가락으로 쓰기"가 켜졌을 때만 여기 온다: 그때는 펜으로 톡 누를 때와 같다 (꺼져 있으면 손가락 톡은 fingerTap이 받는다)
    if (!editor) return false
    const b = toBoard(view.get(), point.x, point.y)
    session = { type: 'place', kind: state.tool, b, hit: hitTouchable(b, true) }
    return true
  }

  function endPlace(record) {
    const hit = record.hit && objScene.get(record.hit.id)
    if (hit) startEdit(hit, draftOf(hit), record.kind)
    else placeNew(record.kind, record.b)
  }

  // 화면 이동 도구의 펜·마우스 접촉: 고른 물건의 손잡이 → 크기 조절, 물건 위 → 옮기기, 빈 곳 → 화면 이동
  function startMoveContact(point) {
    const v = view.get()
    const b = toBoard(v, point.x, point.y)
    let mode = 'pan'
    let obj = null
    // 물건은 층을 다 불러온 뒤에만 고른다 (그 전에는, 그리고 필기가 잠긴 동안에는 화면만 옮긴다)
    const pick = loaded()
    const selected = pick && state.selection ? (objScene.get(state.selection.id) ?? null) : null
    if (canTouch(selected)) {
      const r = rectOf(selected)
      const cx = (r.x + r.w) * v.s + v.tx
      const cy = (r.y + r.h) * v.s + v.ty
      if (Math.hypot(point.x - cx, point.y - cy) <= OBJECTS.handleHitPx) {
        mode = 'resize'
        obj = selected
      }
    }
    if (!obj && pick) {
      obj = hitTouchable(b)
      if (obj) mode = 'move'
    }
    const record = { type: 'object', mode, obj, b, api: null, panFrom: null }
    record.api = createObjectSession({
      mode,
      obj,
      point,
      getView: view.get,
      layoutOf,
      onPreview(draft) {
        renderer.setObjectOverride?.(draft.id, draft)
        select(draft) // 물건 위에서 끌면 그 물건을 골라 옮긴다
      },
      onPanStart() {
        view.gestureStart() // (따라보는 중이었으면 여기서 나오며 보기가 한계 안으로 들어온다. 그 보기에서 끌기 시작한다)
        record.panFrom = view.get()
        setHold({ gesture: true })
      },
      onPan(dx, dy) {
        const from = record.panFrom
        view.fromInput({ s: from.s, tx: from.tx + dx, ty: from.ty + dy }, 'gesture')
      },
    })
    session = record
    return true
  }

  // tap: 톡 누르기로 볼 수 있는가 (취소·엔진이 끝낸 접촉은 아니다). discard: 옮긴 것을 버린다 (펜 취소)
  function endObjectContact(record, point, { tap = true, discard = false } = {}) {
    const { moved, draft } = record.api.end(discard ? null : point)
    const obj = record.obj
    if (record.mode === 'pan') {
      if (moved) setHold({ gesture: false })
      else if (tap) select(null) // 빈 곳을 톡: 고르기를 푼다
      return
    }
    if (moved) {
      if (!discard) rewriteObject(obj, draft) // 뗄 때 한 번 쓴다 (되돌리기 한 칸)
      renderer.setObjectOverride?.(obj.id, undefined)
      select(objScene.get(obj.id) ?? null)
      return
    }
    if (!tap) return
    // 톡 누름: 고르지 않은 물건이면 고르고, 이미 고른 물건을 또 누르면 편집
    if (record.mode === 'move' && state.selection?.id !== obj.id) {
      select(obj)
      return
    }
    const r = rectOf(obj)
    const inside = record.b.x >= r.x && record.b.x <= r.x + r.w && record.b.y >= r.y && record.b.y <= r.y + r.h
    if (record.mode === 'resize' && !inside) return
    const now = objScene.get(obj.id)
    if (canTouch(now)) startEdit(now, draftOf(now), state.tool)
  }

  const handlers = {
    getView: () => view.get(),
    setView(next, info) {
      // 선을 긋는 동안에는 보기를 바꾸지 않는다 (입력 쪽도 막지만 한 번 더 지킨다)
      if (destroyed || session) return
      view.fromInput(next, info ? info.source : 'gesture')
    },
    getScaleLimits: () => view.scaleLimits(),
    // 손가락으로 톡 (2026-12-01 사용자 요청). 끌기는 지금처럼 화면 이동이고, "톡"만 이렇게 받는다:
    //   편집 중이면 편집을 마친다 (펜으로 판을 누를 때와 같다)
    //   텍스트·메모 도구면 펜으로 톡 누를 때와 같다: 물건 위면 그 물건을 편집, 빈 곳이면 새 물건 (뗌 이벤트 안이라 화면 키보드가 뜬다)
    //   화면 이동 도구면 빈 곳 톡으로 고르기를 푼다 (물건 위의 손가락은 fingerGrab이 받는다)
    fingerTap(point) {
      if (destroyed || session || !point || !view.ready() || onLinkPage()) return
      if (edit) {
        finishEditing()
        return
      }
      if (OBJECT_TOOLS.includes(state.tool)) {
        if (!editor || !canWrite || !target || !target.writable || !pageSizeKnown) return
        const b = toBoard(view.get(), point.x, point.y)
        const hit = hitTouchable(b, true)
        if (hit) startEdit(hit, draftOf(hit), state.tool)
        else placeNew(state.tool, b)
        return
      }
      if (state.tool === 'move' && state.selection) select(null)
    },
    // 화면 이동 도구에서 손가락이 물건(또는 고른 물건의 손잡이) 위에 닿으면 그 물건을 잡는다 (2026-12-01 사용자 요청).
    // 펜·형광펜·지우개일 때는 잡지 않는다: 쓰다가 손바닥이 닿아 물건이 밀리지 않게. 편집 중에는 손가락이 지금처럼 화면을 옮긴다
    fingerGrab(point) {
      if (destroyed || session || edit || temporaryPan || state.tool !== 'move' || !point || !view.ready()) return false
      if (!canWrite || !loaded() || onLinkPage()) return false
      const v = view.get()
      const selected = state.selection ? (objScene.get(state.selection.id) ?? null) : null
      if (canTouch(selected)) {
        const r = rectOf(selected)
        if (Math.hypot(point.x - ((r.x + r.w) * v.s + v.tx), point.y - ((r.y + r.h) * v.s + v.ty)) <= OBJECTS.handleHitPx) return true
      }
      return Boolean(hitTouchable(toBoard(v, point.x, point.y)))
    },
    getDragMode(pointerType) {
      if (temporaryPan) return 'pan'
      // 화면 이동 도구: 손가락은 그대로 이동. 펜·마우스는 엔진이 받아 고르기·옮기기·빈 곳 끌기를 가른다 (15.5)
      if (state.tool === 'move') return pointerType === 'touch' ? 'pan' : 'draw'
      return 'draw'
    },

    strokeStart(info, point) {
      if (destroyed || !point) return false
      contactType = info && info.pointerType ? info.pointerType : null
      pointerAt(point)
      finishContact() // 앞 접촉이 남아 있으면(있어서는 안 되는 일) 확정하고 새로 시작한다
      // 편집 중에 판을 건드리면 편집을 마친다. 그 접촉으로는 아무것도 하지 않는다 (15.6)
      if (edit) {
        finishEditing()
        return false
      }
      if (!view.ready()) return false
      // 링크 자료의 쪽: 쓸 층이 없고, 판 자리는 화면이 띄운 영상 틀·주소 카드다. 아무 접촉도 받지 않는다
      if (onLinkPage()) return false
      // 화면 이동 도구는 판 밖에서 시작해도 된다 (빈 곳이면 화면을 옮긴다)
      if (state.tool === 'move') return startMoveContact(point)
      // 펜·형광펜·새 물건은 내 층이 쓸 수 있는 층이기만 하면 받는다: 층의 처음 묶음을 기다리지 않는다 (16.6.
      // 페이지를 넘기자마자, 끊긴 동안에도 쓸 수 있게). 지우개는 아래에서 층을 다 불러왔는지 본다
      if (!canWrite || !target || !target.writable) return false
      // 페이지 크기(와 회전)를 아직 모르면 배치가 어림값이다. 그 위에 쓰면 진짜 크기를 알았을 때 필기가 페이지와 어긋난다
      if (!pageSizeKnown) return false
      if (OBJECT_TOOLS.includes(state.tool)) return startPlace(info, point)
      // 판 밖에서 시작한 펜·지우개는 무시한다 (3장)
      const b = toBoard(view.get(), point.x, point.y)
      if (!(b.x >= 0 && b.x <= BOARD_W && b.y >= 0 && b.y <= BOARD_H)) return false
      const tool = state.tool
      if (tool === 'eraser' && !loaded()) return false
      const record = { type: '', api: null, layer: target, history: historyOf(current, pageIndex), failed: false, discarded: false, entry: null }
      // 교사: 선을 확정하는 쓰기에 "쓰는 중인 선 조각 지우기"를 함께 넣는다 (16.8)
      const apply = (ops, what) =>
        applyOps(ops, () => sessionFailed(record), wetOut && what === 'commit' ? { clearLive: true } : undefined)
      if (tool === 'pen' || tool === 'highlighter') {
        const pen = state.pens[tool]
        const style = {
          kind: tool === 'pen' ? 'p' : 'h',
          color: parseCssColor(pen.color),
          width: widthToGu(pen.width),
          dash: pen.dash,
          // 필압은 펜으로 쓰는 펜 선에만 (마우스·손가락과 형광펜은 굵기가 일정하다)
          pressure: tool === 'pen' && Boolean(info) && info.pointerType === 'pen',
        }
        record.type = 'ink'
        setHold({ pen: true })
        try {
          record.api = createInkSession({
            style,
            getView: view.get,
            layer: target,
            ids,
            renderer,
            live: liveSlot,
            apply,
            maxControlPoints: deps.maxControlPoints,
            point,
          })
        } catch (error) {
          setHold({ pen: false })
          rethrowLater(error)
          return false
        }
        session = record
        if (wetOut) {
          const api = record.api
          wetPub = startWetPublisher({
            live: store.live,
            isOnline: () => !store.connection || store.connection.connected !== false,
            where: whereKey(),
            getPiece: () => api.piece(),
            setTimer,
            clearTimer,
          })
        }
        return true
      }
      if (tool === 'eraser') {
        record.type = 'erase'
        record.api = createEraseSession({ getView: view.get, scene: eraseScene, apply, point })
        session = record
        return true
      }
      return false
    },

    strokePoints(points) {
      if (destroyed || !points) return
      if (points.length > 0) pointerAt(points[points.length - 1])
      if (!session) return
      session.api?.addPoints(points)
    },

    strokeEnd(point) {
      if (destroyed) return
      if (contactType === 'touch') pointerAt(null) // 손가락을 떼면 판을 떠난 것이다 (펜·마우스는 떠서 움직이는 자리가 이어진다)
      contactType = null
      if (!session) return
      const record = session
      session = null
      finishRecord(record, point ?? null)
      contactDone()
    },

    strokeCancel(reason, info) {
      if (destroyed || !session) return
      const record = session
      session = null
      // 6장 손바닥 규칙 6: 충분히 쓴 선은 살리고, 막 시작한 선(손바닥일 가능성)은 버린다
      const keep =
        record.type === 'ink' && reason !== 'second-finger' && Boolean(info) && (info.ms > INK.cancelKeepMs || info.px > INK.cancelKeepPx)
      if (keep) finishRecord(record, null)
      else dropContact(record)
      contactDone()
    },

    gestureStart() {
      if (destroyed) return
      view.gestureStart()
      setHold({ gesture: true })
    },
    gestureEnd() {
      if (destroyed) return
      setHold({ gesture: false })
      contactDone()
    },
    hover(point) {
      lastHover = point ?? null
      pointerAt(lastHover)
    },
  }

  // ── 그리는 쪽·선 모음과 잇기 ─────────────────────────────────────────────
  renderer.onStageChange(() => {
    if (destroyed) return
    view.stageChanged()
    if (sync) sync.viewChanged() // 교사: 보기가 그대로여도 화면 크기가 바뀌면 보이는 사각형이 달라진다
  })
  renderer.onViewSnapped((snapped) => {
    if (!destroyed) view.adoptSnapped(snapped)
  })
  scene.subscribe((event) => {
    if (destroyed) return
    if (event.reset) {
      renderer.resetInk()
      // 필기는 "화면에 맞춤" 사각형의 일부이고, 처음 묶음은 페이지를 연 조금 뒤에 온다
      if (switching === 0 && !session) view.refitIfAuto()
    } else if (event.added.length || event.removed.length) {
      // 미리 보던 선이 확정되어 왔다: 필기 캐시에 그려질 때까지 화면에서 사라지지 않게 남겨 둔다
      if (wetView) for (const stroke of event.added) if (wetView.has(stroke.id)) renderer.keepOnLive(stroke)
      // (물건만 바뀐 알림은 선 목록에 빈 알림으로 온다: 필기 캐시를 건드리지 않는다)
      renderer.inkChanged({ added: event.added, removed: event.removed })
    }
    // 같은 ID의 확정된 선이 층에 왔으면 그 미리 보기를 뺀다 (16.8)
    if (wetView && wetView.committed(event.added)) pushLive()
    syncFlags()
  })
  objScene.subscribe((event) => {
    if (destroyed || (!event.reset && !event.added.length && !event.removed.length)) return // 선만 바뀐 알림
    renderer.objectsChanged?.()
    if (event.reset && switching === 0 && !session) view.refitIfAuto()
    syncSelection()
  })

  // 손가락으로 쓰기: 설정(자동·켜기·끄기)을 입력 장치의 값으로. 자동은 화면 크기로 정한다 (deps.screen은 시험용)
  function fingerMode() {
    return fingerDrawsMode(state.settings.fingerDraws, deps.screen ?? globalThis.screen)
  }

  // 필압을 굵기에 반영할지 (화면용 값). 이미 만들어 둔 윤곽을 버리고 다시 그리게 한다
  function applyPressure(on, redraw) {
    if (coach) return // 필압 반영은 모듈 전체의 값이다: 밑의 수업 화면 엔진이 정한 것을 그대로 쓴다
    setPenThinning(on ? INK.penThinning : 0)
    clearStrokePaths()
    if (redraw) renderer.resetInk()
  }

  function persistTools() {
    // 텍스트·메모 도구 대신 그 전 도구를 적어 둔다 (다시 열면 그 도구로)
    // 필기가 잠겨 바뀐 화면 이동 도구도 적지 않는다: 잠기기 전의 도구를 적는다
    if (toolBeforeLock) saveToolState(keepSession, { ...state, tool: toolBeforeLock })
    else saveToolState(keepSession, OBJECT_TOOLS.includes(state.tool) ? { ...state, tool: baseTool } : state)
  }

  // 시작: 첫 자료(판서 연습은 화이트보드 하나)를 연다. 교사·학생은 교사가 보던 자리에서 시작한다
  applyPressure(state.settings.pressure, false)
  current = first
  pageIndex = firstPage
  current.pageIndex = firstPage
  enterPage()
  // 학생이 함께보기 중에 들어왔으면 교사가 보는 사각형으로, 아니면 화면에 맞춘다
  // TV는 함께보기가 꺼져 있어도 교사가 보는 사각형으로 간다
  if ((tv || (student && sync.follow)) && sync.at && sync.at.material === current.id && sync.at.pageIndex === pageIndex) view.follow(sync.at.rect)
  else view.fit()
  // 휠이 스크롤되는 창(넘치는 툴바, 설정 창, 점검용 숫자판) 위에 있으면 판을 움직이지 않고 그 창이 스크롤되게 둔다
  function isScrollable(target) {
    const css = globalThis.getComputedStyle
    if (typeof css !== 'function') return false
    for (let el = target; el && el !== stageEl && el.nodeType === 1; el = el.parentElement) {
      const tall = el.scrollHeight > el.clientHeight + 1
      const wide = el.scrollWidth > el.clientWidth + 1
      if (!tall && !wide) continue
      const style = css(el)
      if ((tall && /auto|scroll/.test(style.overflowY)) || (wide && /auto|scroll/.test(style.overflowX))) return true
    }
    return false
  }

  // TV에는 입력 장치를 달지 않는다: 펜·손가락·마우스·휠 어느 것도 판을 움직이지 않는다 (21.2)
  input = tv
    ? { isBusy: () => false, stats: () => ({ none: true }), destroy: noop }
    : deps.createInput(liveCanvas, handlers, {
        proximityTarget: globalThis.window ?? globalThis,
        uiRoot: rootEl,
        wheelTarget: stageEl,
        isScrollable,
        fingerDraws: fingerMode(),
      })

  // 판 위의 마우스 움직임: 입력 모듈은 버튼을 누르지 않은 마우스를 엔진에 알리지 않는다. onPointer(커서 이름표, 22.6)에만 쓴다
  if (!tv && liveCanvas && typeof liveCanvas.addEventListener === 'function') {
    const onMouseMove = (e) => {
      if (e.pointerType !== 'mouse' || e.buttons !== 0 || pointerFns.size === 0) return
      const r = liveCanvas.getBoundingClientRect()
      pointerAt({ x: e.clientX - r.left, y: e.clientY - r.top })
    }
    const onMouseLeave = (e) => {
      if (e.pointerType === 'mouse') pointerAt(null)
    }
    liveCanvas.addEventListener('pointermove', onMouseMove)
    liveCanvas.addEventListener('pointerleave', onMouseLeave)
    offs.push(() => {
      liveCanvas.removeEventListener('pointermove', onMouseMove)
      liveCanvas.removeEventListener('pointerleave', onMouseLeave)
    })
  }

  // 6장 "진행 중에는 명령을 받지 않는다"
  const blocked = () => destroyed || Boolean(input.isBusy())

  // 자료 목록을 듣는다 (처음에 지금 값을 한 번 더 알려 오지만, 같은 내용이면 아무 일도 하지 않는다)
  if (typeof matsDoc.subscribe === 'function') offs.push(matsDoc.subscribe(onMats))
  if (!solo) {
    // 연결 상태, 저장 대기, 저장소가 스스로 알리는 오류(층을 읽을 권한이 없음)
    if (store.connection) offs.push(store.connection.subscribe(() => !destroyed && patch({ connected: isConnected() })))
    if (store.pending) offs.push(store.pending.subscribe(() => !destroyed && patch({ unsaved: isUnsaved() })))
    if (typeof store.onError === 'function') {
      offs.push(
        store.onError((event) => {
          if (destroyed || readErrorShown || !event || event.code !== 'denied') return
          if (event.where !== 'layer' && event.where !== 'props') return
          readErrorShown = true
          showNotice('error', MSG_READ_DENIED)
        }),
      )
    }
    // 학생·TV: 교사가 쓰는 중인 선을 미리 본다 (교사 자신은 듣지 않는다)
    if ((student || tv) && !groupMode && LIVE.enabled && store.live) {
      wetView = createWetViewer({
        live: store.live,
        isCommitted: (id) => Boolean(scene.get(id)),
        onChange: () => !destroyed && pushLive(),
        setTimer,
        clearTimer,
      })
    }
    // 처음 자리에 간 뒤에야 듣고 내보내기 시작한다 (16.6: 새로고침한 교사가 저장된 자리를 덮어쓰지 않게)
    if (sync) sync.start()
  }

  // 회전 값을 저장소에 넣고 지금 페이지에 반영한다. 회전하면 자동 맞춤이 켜진다
  function setRotation(pageRef, value, onError) {
    switching += 1
    try {
      const promise = store.props(pageRef).set('rot', value)
      if (promise && typeof promise.then === 'function') {
        promise.then(null, (error) => {
          if (!destroyed) onError(error)
        })
      }
      refreshPage()
    } catch (error) {
      onError(error)
      return
    } finally {
      switching -= 1
    }
    if (current.id === pageRef.material && pageKey(pageIndex) === pageRef.page) view.fit()
  }

  // 기록 칸을 (다시) 적용한다. entry: 기록에 들어 있는 칸, effective: 실제로 적용할 것(되돌릴 때는 뒤집은 것)
  function applyEntry(history, entry, effective) {
    const fail = () => failEntry(history, entry)
    if (effective.type === 'ink') {
      let ops
      try {
        ops = entryToOps(effective, store)
      } catch {
        fail()
        return
      }
      applyOps(ops, fail)
    } else if (effective.type === 'rotate') {
      setRotation(effective.page, effective.to, fail)
    }
  }

  // 층들의 선을 모두 지운다 (읽지 못해 건너뛴 글자열도 포함). 한 번의 쓰기, 되돌리기 한 칸
  function clearLayers(list) {
    if (blocked() || !canWrite || !loaded()) return
    finishEditing()
    const ops = []
    const entryOps = []
    for (const layer of list) {
      if (!mine(layer)) continue
      const entries = layer.entries()
      if (entries.length === 0) continue
      const remove = Object.fromEntries(entries)
      ops.push({ layer, remove })
      entryOps.push({ layer: layer.ref, add: {}, remove })
    }
    if (ops.length === 0) return
    const history = historyOf(current, pageIndex)
    const entry = { type: 'ink', ops: entryOps }
    history.push(entry)
    applyOps(ops, () => failEntry(history, entry))
    syncFlags()
  }

  function goToPage(index) {
    if (blocked() || typeof index !== 'number' || Number.isNaN(index)) return
    if ((student && state.follow) || tv) return // 함께보기 중인 학생과 TV는 페이지를 넘기지 못한다 (교사를 따른다)
    turnTo(clampIndex(Math.round(index), current.pageCount))
  }

  return {
    /**
     * 상태가 바뀌면 부를 함수를 건다 (프레임당 최대 한 번. 무엇이 바뀌었는지는 getState()로 읽는다).
     * @param {() => void} fn
     * @returns {() => void} 해제 함수
     */
    subscribe(fn) {
      if (typeof fn !== 'function') throw new TypeError('engine.subscribe: 함수를 넣어야 합니다')
      if (destroyed) return noop
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    /** @returns {object} 설계 8.5의 State. 바뀌기 전에는 늘 같은 객체 */
    getState: () => state,
    /** @returns {boolean} 펜·마우스가 닿아 있는가 (이 동안에는 명령을 받지 않는다) */
    isBusy: () => !destroyed && Boolean(input.isBusy()),

    /**
     * PDF 파일을 자료로 더하고, 다 열리면 그 자료를 고른다.
     * @param {File | Blob} file
     * @returns {Promise<string>} 자료 키. 열지 못하면 자료를 만들지 않고 거절하며 notice를 채운다. destroy 뒤에는 AbortError
     */
    addPdfFile(file) {
      if (destroyed) return Promise.reject(abortError('판서 화면이 닫혔습니다'))
      if (viewer) return Promise.reject(new Error(MSG_TEACHER_ONLY)) // 학생은 자료를 더하지 못한다 (16.6)
      if (groupMode) return Promise.reject(new Error(MSG_GROUP_FIXED)) // 모둠 판의 자료는 모둠 설정이 정한다
      if (!state.pdfSupported) {
        showNotice('error', MSG_PDF_UNSUPPORTED)
        return Promise.reject(new Error(MSG_PDF_UNSUPPORTED))
      }
      // 파일을 먼저 이 기기에서 연다. 그동안은 내 목록에만 "여는 중" 줄이 있다 (16.6)
      const record = materials.addPdf(file)
      return materials.open(record).then(
        () => {
          if (destroyed) throw abortError('판서 화면이 닫혔습니다')
          switchTo(record)
          materials.requestThumb(record)
          // 쪽수와 1쪽 크기를 알면 자료 목록에 올린다 (1쪽 크기는 방금 switchTo가 물어 두었다)
          record.wantShare = true
          shareNew(record)
          return record.id
        },
        (error) => {
          materials.remove(record)
          if (!destroyed) {
            if (!isAbortError(error)) showNotice('error', (error && error.message) || MSG_PDF_FAILED)
            // 이 파일을 열려고 보던 PDF의 문서를 닫았다. 다른 것을 여는 중이 아니면 보던 문서를 다시 연다
            if (current.kind === 'pdf' && current.file && !materials.isOpen(current) && !materials.opening) reopen(current)
          }
          throw error
        },
      )
    },

    /**
     * 파일이 없는 PDF 자료(page.status 'nofile')에 이 기기의 파일을 붙인다 (학생, 새로고침한 교사).
     * 쪽수가 선생님 파일과 다르면 붙이지 않고 알린다. 쪽수는 같은데 파일 크기가 다르면 붙이되 알린다.
     * @param {string} materialId
     * @param {File | Blob} file
     * @returns {Promise<boolean>} 붙였으면 true
     */
    attachPdfFile(materialId, file) {
      const record = destroyed ? null : materials.get(materialId)
      // 보고 있는 자료에만 붙인다 (문서는 한 번에 하나만 열어 두기 때문이다)
      if (!record || record !== current || record.kind !== 'pdf' || record.file || materials.opening === record || !file) {
        return Promise.resolve(false)
      }
      if (!state.pdfSupported) {
        showNotice('error', MSG_PDF_UNSUPPORTED)
        return Promise.resolve(false)
      }
      const bytes = record.bytes
      return materials.attach(record, file).then(
        () => {
          if (destroyed) return false
          if (typeof bytes === 'number' && typeof file.size === 'number' && file.size !== bytes) showNotice('info', MSG_FILE_DIFFERS)
          if (current === record) {
            // 교사: 다 적지 못한 쪽 크기가 있으면 이어서 읽어 목록에 적는다 (1쪽 크기를 알면 onPageSize가 부른다)
            record.wantShare = !viewer
            refreshPage()
            materials.requestThumb(record)
            materials.requestSizes(record, [0], onPageSize)
            shareNew(record)
          } else if (current.kind === 'pdf' && current.file) reopen(current)
          else materials.close() // 여는 동안 다른 자료로 옮겨졌다: 문서는 닫아 두고, 돌아오면 다시 연다
          return true
        },
        (error) => {
          if (destroyed || isAbortError(error)) return false
          showNotice('error', error && error.code === 'page-count' ? MSG_PAGES_DIFFER : (error && error.message) || MSG_PDF_FAILED)
          if (current.kind === 'pdf' && current.file && !materials.isOpen(current) && !materials.opening) reopen(current)
          else if (current === record) refreshPage()
          return false
        },
      )
    },

    /** @returns {string | null} 새 화이트보드의 자료 키 (펜이 닿아 있거나 학생이라 받지 않았으면 null) */
    addWhiteboard() {
      if (blocked() || fixedMats) return null
      const record = materials.addWhiteboard()
      shareMaterial(record)
      switchTo(record)
      return record.id
    },

    /**
     * 유튜브·웹 주소 자료를 더하고 그 자료로 간다 (교사·판서 연습. addWhiteboard처럼 자료 목록에 쓴다).
     * @param {{ kind: 'youtube' | 'link', title?: string, url: string }} link 주소는 사람이 적은 그대로 (화면이 links.js로 먼저 검사한다)
     * @returns {string | null} 새 자료 키. 주소가 맞지 않거나, 펜이 닿아 있거나, 학생이면 null
     */
    addLink({ kind, title = '', url, tvOnly = false } = {}) {
      if (blocked() || fixedMats) return null
      const record = materials.addLink(kind, title, url, tvOnly === true)
      if (!record) return null
      shareMaterial(record)
      switchTo(record)
      return record.id
    },

    /**
     * 모둠 수업 자료를 더하고 그 자료로 간다 (교사. addLink처럼 자료 목록에 쓴다. 22.2). 그 쪽의 status는 'group'이다.
     * @param {{ title?: string }} group title: 주제 (비우면 '모둠 수업')
     * @returns {string | null} 새 자료 키. 펜이 닿아 있거나, 학생·TV·복습·첨삭·모둠 판이면 null
     */
    addGroup({ title = '' } = {}) {
      if (blocked() || fixedMats) return null
      const record = materials.addGroup(title)
      shareMaterial(record)
      switchTo(record)
      return record.id
    },

    /**
     * 교재 라이브러리의 교재 하나를 자료 목록에 더하고 그 자료로 간다 (교사. 19.8). 파일은 화면이 받아 붙인다(status 'nofile'로 시작).
     * @param {{ title: string, n: number, z: number[], zs?: object, b?: number, f: string }} book 자료 줄과 같은 칸 (bookMatEntry)
     * @returns {string | null} 새 자료 키. 칸이 맞지 않거나, 펜이 닿아 있거나, 학생이면 null
     */
    addBook({ title = '', n, z, zs, b, f } = {}) {
      if (blocked() || fixedMats) return null
      let entry = null
      try {
        entry = parseEntry(JSON.stringify({ k: 'p', t: typeof title === 'string' ? title.trim() : '', n, o: 0, z, zs, b, f }))
      } catch {
        return null
      }
      if (!entry || entry.kind !== 'pdf' || !entry.fileRef || !entry.z) return null
      const record = materials.addBook(entry)
      shareMaterial(record)
      switchTo(record)
      return record.id
    },

    /**
     * 자료를 지운다 (교사·판서 연습). 하나뿐인 자료는 지우지 않는다. 보고 있던 자료면 이웃 자료로 간다.
     * 그 자료의 필기는 서버에 남지만 보이지 않는다(번호를 다시 쓰지 않는다).
     * @param {string} id
     * @returns {boolean} 지웠는가
     */
    removeMaterial(id) {
      if (blocked() || fixedMats) return false
      const record = materials.get(id)
      const list = materials.list().map((m) => materials.get(m.id))
      if (!record || record.adding || list.length < 2) return false
      const at = list.indexOf(record)
      const next = list[at + 1] ?? list[at - 1]
      if (record === current) switchTo(next)
      try {
        const done = matsDoc.set(id, REMOVED_ENTRY) // onMats가 목록에서 뺀다
        if (done && typeof done.then === 'function') done.then(null, noop)
      } catch (error) {
        rethrowLater(error)
      }
      if (materials.get(id)) {
        materials.reserve(id)
        materials.remove(record)
      }
      return true
    },

    /**
     * 자료의 순서를 한 칸 옮긴다 (교사·판서 연습). 학생 목록도 같은 순서가 된다.
     * @param {string} id
     * @param {-1 | 1} step -1 위로, 1 아래로
     * @returns {boolean} 옮겼는가
     */
    moveMaterial(id, step) {
      if (blocked() || fixedMats || (step !== -1 && step !== 1)) return false
      const list = materials.list().map((m) => materials.get(m.id))
      const record = materials.get(id)
      const other = list[list.indexOf(record) + step]
      if (!record || !other || !materials.swap(record, other)) return false
      shareMaterial(record)
      shareMaterial(other)
      return true
    },

    selectMaterial(id) {
      // 학생은 함께보기가 꺼져 있을 때만 자료를 고른다 (켜져 있으면 교사를 따른다)
      if (blocked() || tv || (student && (!sync || sync.follow))) return
      const record = materials.get(id)
      // 처음 여는 중인 PDF는 아직 고를 수 없다 (다 열리면 저절로 골라진다)
      if (!record || record.adding) return
      if (record === current) {
        // 보고 있는 PDF를 다시 여는 데 실패했을 때: 그 자료를 한 번 더 누르면 다시 열어 본다
        if (record.kind === 'pdf' && record.openError && !materials.isOpen(record) && materials.opening !== record) reopen(record)
        return
      }
      if (student) sync.chose()
      switchTo(record)
    },

    /**
     * 복습 보기에서 보여 줄 층을 그 자리에서 바꾼다 (20.4). 자료·쪽·보기는 그대로 두고 그 층의 필기만 다시 그린다.
     * @param {{ kind: 't' } | { kind: 's', owner: string }} next 선생님 층 또는 학생 한 명의 층
     * @returns {boolean} 바꿨으면 true (복습 보기가 아니거나, 같은 층이거나, 값이 맞지 않으면 false)
     */
    setShow(next) {
      if (destroyed || !review || groupMode) return false
      const clean = cleanShow(next)
      if (!clean || (clean.kind === show.kind && clean.owner === show.owner)) return false
      show = clean
      patch({ show })
      enterPage()
      return true
    },

    /**
     * 모둠 판의 쓴 사람 목록을 그 자리에서 바꾼다 (22.2). 지금 쪽에서 바뀐 사람의 층만 더하고 뺀다:
     * 자료·쪽·보기·고르기·편집 중인 글은 그대로다. 교사·학생의 내 층은 목록에 없어도 늘 보인다.
     * @param {string[]} list 쓴 사람 키들
     * @returns {boolean} 바꿨으면 true (모둠 판이 아니거나, 같은 목록이거나, 배열이 아니면 false)
     */
    setAuthors(list) {
      const clean = cleanAuthors(list)
      if (destroyed || !groupMode || !clean) return false
      if (clean.length === authors.length && clean.every((key, i) => key === authors[i])) return false
      authors = clean
      patch({ authors })
      relayerAuthors()
      return true
    },

    /**
     * 모둠 판: 남(내 층이 아닌 쓴 사람 층)의 새 글씨가 도착할 때마다 알린다 (그 층의 처음 묶음 뒤에만. 내가 쓴 것·지운 것·되돌린 것은 알리지 않는다).
     * 화면은 그 자리에 쓴 사람 이름표를 띄운다 (22.6).
     * @param {(event: { owner: string, material: string, pageIndex: number, x: number, y: number }) => void} fn x, y: 판 단위
     *   (선은 마지막 점, 텍스트·메모는 왼쪽 위)
     * @returns {() => void} 해제
     */
    onRemoteInk(fn) {
      if (typeof fn !== 'function') throw new TypeError('engine.onRemoteInk: 함수를 넣어야 합니다')
      if (destroyed) return noop
      remoteInkFns.add(fn)
      return () => remoteInkFns.delete(fn)
    },

    /**
     * 판 위의 내 포인터 자리를 알린다: 떠 있는 펜, 펜·마우스·손가락(쓰기)의 접촉, 판 위의 마우스 움직임. 판을 떠나면 null.
     * 줄이지 않고 모두 알린다 (커서를 0.25초에 한 번 보내는 것은 화면이 한다, 22.6).
     * @param {(event: { material: string, pageIndex: number, x: number, y: number } | null) => void} fn x, y: 판 단위
     * @returns {() => void} 해제
     */
    onPointer(fn) {
      if (typeof fn !== 'function') throw new TypeError('engine.onPointer: 함수를 넣어야 합니다')
      if (destroyed) return noop
      pointerFns.add(fn)
      return () => pointerFns.delete(fn)
    },

    /**
     * 이 기기에 열어 둔 PDF 자료의 파일 (필기를 얹은 PDF를 만들 때 원래 PDF로 쓴다. 20.5).
     * @param {string} materialId
     * @returns {File | Blob | null} 파일이 없거나 PDF 자료가 아니면 null
     */
    getMaterialFile(materialId) {
      const record = destroyed ? null : materials.get(materialId)
      return record && record.kind === 'pdf' && record.file ? record.file : null
    },

    goToPage,
    nextPage: () => goToPage(pageIndex + 1),
    prevPage: () => goToPage(pageIndex - 1),

    /**
     * 지금 페이지를 90도 돌린다 (PDF 페이지만. 그림만 돌고 필기는 그대로다).
     * @param {number} direction -1 왼쪽으로, +1 오른쪽으로
     */
    rotatePage(direction) {
      const turn = Math.sign(direction) // 0이나 숫자가 아닌 값은 무시한다
      if (blocked() || fixedMats || current.kind !== 'pdf' || !turn) return // 회전은 교사만 (16.6). 모둠 판에는 쪽 회전이 없다
      if (!rotationKnown(current, pageIndex)) return // 지금 회전 값을 아직 받지 못했다
      const from = readRotation(current, pageIndex)
      const to = (from + 90 * turn + 360) % 360
      const pageRef = { material: current.id, page: pageKey(pageIndex) }
      const history = historyOf(current, pageIndex)
      const entry = { type: 'rotate', page: pageRef, from, to }
      history.push(entry)
      setRotation(pageRef, to, () => failEntry(history, entry))
      syncFlags()
    },

    setTool(tool) {
      if (blocked() || !canWrite || !TOOLS.includes(tool)) return // 필기가 잠긴 동안은 화면 이동 도구뿐이다
      finishEditing()
      if (BASE_TOOLS.includes(tool)) baseTool = tool
      // 고르기는 화면 이동 도구에서만 남는다
      patch({ tool, penKind: PEN_KINDS.includes(tool) ? tool : state.penKind, selection: tool === 'move' ? state.selection : null })
      persistTools()
    },

    /**
     * 펜 설정을 고친다. 언제나 도구와 penKind를 그 펜으로 바꾼다.
     * @param {'pen' | 'highlighter'} kind
     * @param {{ width?: number, color?: string, dash?: 0 | 1 | 2 }} changes 쓸 수 없는 값은 무시한다
     * @param {{ promote?: boolean }} [options] promote(설정 창에서 고름)면 그 값을 바로가기 맨 앞으로 옮긴다
     */
    setPenOption(kind, changes, { promote = false } = {}) {
      if (blocked() || !canWrite || !PEN_KINDS.includes(kind)) return
      finishEditing()
      baseTool = kind
      const next = applyPenOption(state.pens, state.favorites, kind, changes, Boolean(promote))
      patch({ pens: next.pens, favorites: next.favorites, tool: kind, penKind: kind, selection: null })
      persistTools()
    },

    undo() {
      if (blocked() || !canWrite || !loaded() || onLinkPage()) return
      finishEditing() // 고치던 글을 먼저 저장한다 (그래서 이 되돌리기는 방금 마친 편집을 되돌린다)
      const history = historyOf(current, pageIndex)
      const entry = history.undo()
      if (entry) applyEntry(history, entry, invertEntry(entry))
      syncFlags()
    },

    redo() {
      if (blocked() || !canWrite || !loaded() || onLinkPage()) return
      finishEditing()
      const history = historyOf(current, pageIndex)
      const entry = history.redo()
      if (entry) applyEntry(history, entry, entry)
      syncFlags()
    },

    /**
     * 다음에 만들 물건의 모양을 고친다. 고른 물건이 그 종류면 그 물건도 바꾼다(되돌리기 한 칸).
     * 그 종류의 물건을 편집하는 중이면 창의 모양을 바로 바꾸고, 편집을 마칠 때 함께 쓴다.
     * @param {'text' | 'memo'} kind
     * @param {{ color?: string, size?: number }} changes 텍스트: 색·크기(10~400 정수), 메모: 색. 쓸 수 없는 값은 무시한다
     */
    setObjectStyle(kind, changes) {
      if (blocked() || !canWrite || !OBJECT_TOOLS.includes(kind)) return
      const next = applyObjectStyle(state.objectStyle, kind, changes)
      if (next !== state.objectStyle) {
        patch({ objectStyle: next })
        persistTools()
      }
      const clean = cleanObjectStylePatch(kind, changes)
      if (!Object.keys(clean).length) return
      if (edit) {
        if (edit.kind === kind) {
          edit.draft = { ...edit.draft, ...clean }
          editor.restyle(edit.draft, editHeight)
        }
        return
      }
      const sel = state.selection
      const obj = sel && sel.kind === kind ? objScene.get(sel.id) : null
      if (canTouch(obj)) rewriteObject(obj, { ...draftOf(obj), ...clean })
    },

    /** 고른 물건의 편집을 시작한다 (버튼의 click 안에서 부른다: 그래야 화면 키보드가 뜬다). */
    editSelection() {
      if (blocked() || !canWrite || edit || !state.selection) return
      const obj = objScene.get(state.selection.id)
      if (canTouch(obj)) startEdit(obj, draftOf(obj), state.tool)
    },

    /**
     * 그림을 넣을 자리 (25장): 지금 쪽의, 화면에 보이는 곳 가운데. 올리는 동안의 미리 보기도 이 자리에 놓는다.
     * @param {number} width 그림의 크기 (px)
     * @param {number} height
     * @returns {{ material: string, pageIndex: number, x: number, y: number, w: number, h: number } | null} 지금 넣을 수 없으면 null
     */
    imageSpot(width, height) {
      if (blocked() || !canWrite || !target || !target.writable || !pageSizeKnown || onLinkPage() || !view.ready() || !(width > 0 && height > 0)) return null
      const seen = visibleRect(view.get(), renderer.stage)
      const left = Math.max(0, seen.x)
      const top = Math.max(0, seen.y)
      const vw = Math.min(BOARD_W, seen.x + seen.w) - left
      const vh = Math.min(BOARD_H, seen.y + seen.h) - top
      if (!(vw > 0 && vh > 0)) return null
      // 보이는 곳의 절반쯤. 작은 그림은 원래 크기보다 크게 늘리지 않는다
      const k = Math.min((vw * 0.5) / width, (vh * 0.6) / height, 1)
      const min = OBJECTS.imageMinSize / Math.min(width, height)
      const scale = Math.min(Math.max(k, min), BOARD_W / width, BOARD_H / height)
      const w = Math.max(1, Math.round(width * scale))
      const h = Math.max(1, Math.round(height * scale))
      const at = clampObjectToBoard({ x: Math.round(left + (vw - w) / 2), y: Math.round(top + (vh - h) / 2) }, { width: w, height: h })
      return { material: current.id, pageIndex, x: at.x, y: at.y, w, h }
    },

    /**
     * 올린 그림을 imageSpot이 준 자리에 넣는다 (되돌리기 한 칸). 그 사이 다른 쪽으로 갔으면 원래 쪽에 조용히 넣는다.
     * 지금 쪽이면 화면 이동 도구로 바꾸고 그림을 고른 상태로 둔다(바로 옮기고 크기를 바꾸게).
     * @param {object} spot
     * @param {{ file: string, bytes: number }} image 저장소의 파일 자리와 바이트 수
     * @returns {boolean} 넣었으면 true (그 자료가 지워졌거나 쓸 수 없게 됐으면 false)
     */
    addImage(spot, { file, bytes }) {
      if (blocked() || !canWrite) return false
      const record = materials.get(spot.material)
      if (!record || isInkless(record.kind) || spot.pageIndex >= record.pageCount) return false
      const data = encodeSafely({ type: 'image', x: spot.x, y: spot.y, w: spot.w, h: spot.h, rot: 0, file, bytes })
      if (data === null) return false
      const here = record === current && spot.pageIndex === pageIndex
      if (here) finishEditing()
      const plan = pagePlan(record.id, spot.pageIndex)
      const layer = here ? target : plan.write >= 0 ? store.layer(plan.refs[plan.write]) : null
      if (!layer || !layer.writable) return false
      const id = ids.next()
      const history = historyOf(record, spot.pageIndex)
      const entry = { type: 'ink', ops: [{ layer: layer.ref, add: { [id]: data }, remove: {} }] }
      history.push(entry)
      applyOps([{ layer, add: { [id]: data }, remove: {} }], () => failEntry(history, entry))
      syncFlags()
      if (here && !session) {
        patch({ tool: 'move', selection: null })
        baseTool = 'move'
        persistTools()
        select(objScene.get(id) ?? null)
      }
      return true
    },

    /** 고른 그림을 시계 방향으로 90도 돌린다 (가운데는 그대로, 되돌리기 한 칸). 판보다 커지면 줄인다 */
    rotateSelection() {
      if (blocked() || !canWrite || !state.selection) return
      const obj = objScene.get(state.selection.id)
      if (!canTouch(obj) || obj.type !== 'image') return
      const k = Math.min(1, BOARD_W / obj.h, BOARD_H / obj.w)
      const w = Math.max(1, Math.round(obj.h * k))
      const h = Math.max(1, Math.round(obj.w * k))
      rewriteObject(obj, { ...draftOf(obj), x: Math.round(obj.x + (obj.w - w) / 2), y: Math.round(obj.y + (obj.h - h) / 2), w, h, rot: (obj.rot + 90) % 360 })
      syncSelection()
    },

    /** 고른 물건을 지운다 (되돌리기 한 칸). "삭제 하시겠습니까?"는 화면이 먼저 묻는다. */
    deleteSelection() {
      if (blocked() || !canWrite || !state.selection) return
      finishEditing()
      const obj = state.selection ? objScene.get(state.selection.id) : null
      if (canTouch(obj)) rewriteObject(obj, null)
      select(null)
    },

    /** 고르기를 푼다. */
    clearSelection() {
      if (!blocked()) select(null)
    },

    /** 지금 페이지에서 내가 쓴 것을 모두 지운다 (되돌리기 한 칸). */
    clearMine: () => clearLayers(target ? [target] : []),
    /** 지금 페이지의 지울 수 있는 필기를 모두 지운다 (되돌리기 한 칸). 교사·판서 연습만: 학생은 clearMine만 쓴다 (16.6). 첨삭은 첨삭 층만. */
    clearAll: () => {
      if (!viewer) clearLayers(layers)
      else if (coach) clearLayers(target ? [target] : [])
    },

    /** 교사: "선생님 화면을 함께보기"를 켜고 끈다 (live.follow). 판서 연습·학생에게는 아무 일도 하지 않는다. */
    setFollow(on) {
      if (!destroyed && sync) sync.setFollow(on)
    },
    /** 교사: "필기 허용"을 켜고 끈다 (live.allowInk). 판서 연습·학생에게는 아무 일도 하지 않는다. */
    setAllowInk(on) {
      if (!destroyed && sync) sync.setAllowInk(on)
    },

    zoomIn() {
      if (!blocked() && !tv) view.zoom(1) // TV는 교사의 보기만 따른다
    },
    zoomOut() {
      if (!blocked() && !tv) view.zoom(-1)
    },
    fit() {
      if (!blocked()) view.fit()
    },

    /** Space를 누르고 있는 동안: 다음에 닿는 펜·마우스는 화면을 끈다. */
    setTemporaryPan(on) {
      if (!destroyed) temporaryPan = Boolean(on)
    },

    setSetting(key, value) {
      if (destroyed || !isValidSetting(key, value) || state.settings[key] === value) return
      patch({ settings: Object.freeze({ ...state.settings, [key]: value }) })
      saveSettings(keepLocal, state.settings)
      if (key === 'toolbarPosition') {
        refreshPage()
        if (!session) view.refitIfAuto()
      } else if (key === 'pressure') applyPressure(value, true)
      else if (key === 'fingerDraws') input.setOptions?.({ fingerDraws: fingerMode() })
    },

    dismissNotice(id) {
      if (!destroyed && state.notice && state.notice.id === id) patch({ notice: null })
    },

    /**
     * 자료의 작은 그림을 캔버스에 그린다 (thumbSeq가 바뀔 때마다 화면 쪽이 다시 부른다).
     * @param {string} materialId
     * @param {HTMLCanvasElement} canvas
     * @returns {boolean} 그렸으면 true. 아직 없으면 종이색만 칠하고 false
     */
    drawThumbnail(materialId, canvas) {
      if (destroyed) return false
      return materials.drawThumbnail(materials.get(materialId), canvas)
    },

    /**
     * 이 엔진이 지금 열어 둔 PDF 문서에서 한 쪽을 작게 새로 그린다 (모니터링의 작은 화면, 21.3). 화면의 그림은 건드리지 않고,
     * 여러 번 불러도 하나씩 차례로 그린다. 쪽 회전(pr)을 화면처럼 적용한다. 받은 캔버스는 부른 쪽의 것이다.
     * @param {string} materialId
     * @param {number} index 쪽 (0부터)
     * @param {number} widthPx 그 방향으로 놓은 쪽의 가로 (기기 px, 대강)
     * @returns {Promise<HTMLCanvasElement | null>} PDF가 아니거나, 그 문서가 열려 있지 않거나, 쪽이 없거나, 엔진이 닫혔으면 null
     */
    renderPageThumb(materialId, index, widthPx) {
      const record = destroyed ? null : materials.get(materialId)
      const fits = (r) => Boolean(r) && r.kind === 'pdf' && materials.isOpen(r) && Number.isInteger(index) && index >= 0 && index < r.pageCount
      if (!fits(record) || !(Number.isFinite(widthPx) && widthPx > 0)) return Promise.resolve(null)
      const run = async () => {
        if (destroyed || !fits(record)) return null
        // 회전 값을 아직 받지 않았으면 받은 뒤에 그린다 (못 받으면 돌리지 않은 채로)
        const props = store.props({ material: record.id, page: pageKey(index) })
        if (props.ready === false && typeof props.whenReady === 'function') await props.whenReady().catch(noop)
        if (destroyed || !fits(record)) return null
        const canvas = await pageImages.renderOnce({ pageIndex: index, userRotation: readRotation(record, index), widthPx }).catch(() => null)
        if (!canvas) return null
        if (destroyed || !materials.isOpen(record)) {
          canvas.width = 0 // 그사이 닫혔다: 버린다
          canvas.height = 0
          return null
        }
        return canvas
      }
      const promise = thumbChain.then(run, run)
      thumbChain = promise.then(noop, noop)
      return promise
    },

    /** @returns {object} 점검용 숫자판(?debug=1)에 보여 줄 값들 */
    getDebugStats() {
      const stage = renderer.stage
      const history = current ? historyOf(current, pageIndex) : null
      const safe = (fn) => {
        try {
          return fn()
        } catch {
          return null
        }
      }
      return {
        input: safe(() => input.stats()),
        render: safe(() => renderer.stats()),
        scene: { strokes: scene.strokes().length, skipped: scene.skipped, ready: scene.ready },
        objects: { count: objScene.strokes().length, skipped: objScene.skipped, layouts: objLayouts.size },
        view: { ...view.get() },
        autoFit: view.autoFit,
        following: view.following,
        stage: stage ? { w: stage.w, h: stage.h, dpr: stage.dpr } : null,
        material: { id: current.id, kind: current.kind, pageIndex, pageCount: current.pageCount },
        pdf: {
          open: materials.hasDocument,
          opening: materials.opening ? materials.opening.id : null,
          status: current.kind === 'pdf' && !destroyed ? pageImages.status(pageIndex) : null,
        },
        history: { undo: Boolean(history && history.canUndo), redo: Boolean(history && history.canRedo) },
        hover: lastHover ? { x: lastHover.x, y: lastHover.y } : null,
      }
    },

    /** 듣개·rAF를 없애고, 열려 있거나 열리는 중인 PDF를 닫는다. 여러 번 불러도 된다. 그 뒤의 명령은 아무 일도 하지 않는다. */
    destroy() {
      if (destroyed) return
      destroyed = true
      session = null
      edit = null
      listeners.clear()
      if (frameScheduled) caf(frameId)
      frameScheduled = false
      if (propsOff) propsOff()
      propsOff = null
      stopWet(false)
      remoteInkFns.clear()
      pointerFns.clear()
      const remote = [...remoteOffs.values()]
      remoteOffs.clear()
      for (const off of [...remote, ...offs.splice(0)]) {
        try {
          off()
        } catch (error) {
          rethrowLater(error)
        }
      }
      for (const part of [sync, wetView, editor, input, scene, objScene, renderer, materials, pageImages]) {
        if (!part) continue
        try {
          part.destroy()
        } catch (error) {
          rethrowLater(error)
        }
      }
    },
  }
}
