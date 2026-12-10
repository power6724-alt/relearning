// 판서 엔진 — 화면(React)이 아는 유일한 입구 (docs/board-design.md 8.5).
//
// 하는 일은 engine/engineCore.js에 있다. 이 파일은 거기에 "진짜 부품"(그리는 쪽, 입력, PDF, 브라우저 저장소)을 끼워 줄 뿐이다.
// 시험에서는 deps로 가짜 부품을 넘겨 바꿔 끼운다.
// pdf.js는 덩치가 커서 여기서 바로 가져오지 않는다. PDF를 처음 열 때 loadPdfModule이 내려받는다.
import { createEngineCore } from './engine/engineCore.js'
import { createBoardRenderer } from './render/boardRenderer.js'
import * as strokePaths from './render/strokePaths.js'
import { createInputController } from './input/inputController.js'
import { createPageImages } from './pdf/pageImages.js'
import { isPdfSupported } from './pdf/pdfSupport.js'
import { canvasMeasure } from './objects/objectLayout.js'

// 시크릿 모드나 저장을 막아 둔 브라우저에서는 저장소를 읽는 것만으로 오류가 난다. 그때는 저장 없이 돈다.
function browserStorage(name) {
  try {
    return globalThis[name] ?? null
  } catch {
    return null
  }
}

// 물건(텍스트·메모)의 글자 폭을 재는 곳. 처음 잴 때 작은 캔버스를 하나 만든다 (그리는 쪽과 같은 글꼴로 잰다)
function textMeasure() {
  let measure = null
  return (text, fontPx) => {
    measure ??= canvasMeasure(globalThis.document.createElement('canvas').getContext('2d'))
    return measure(text, fontPx)
  }
}

function defaultDeps() {
  return {
    createRenderer: createBoardRenderer,
    createInput: createInputController,
    createPageImages,
    loadPdfModule: () => import('./pdf/pdfDoc.js'),
    isPdfSupported,
    // 필압 반영을 켜고 끌 때, 만들어 둔 선의 윤곽을 버린다
    clearStrokePaths: () => strokePaths.clearStrokePaths?.(),
    localStorage: browserStorage('localStorage'),
    sessionStorage: browserStorage('sessionStorage'),
    raf: (fn) => globalThis.requestAnimationFrame(fn),
    caf: (id) => globalThis.cancelAnimationFrame(id),
    now: () => globalThis.performance.now(),
    measureText: textMeasure(),
  }
}

/**
 * 판서 엔진을 만든다. useEffect 안에서 만들고, 정리 함수에서 destroy()를 부른다.
 * @param {Object} options
 * @param {HTMLElement} options.rootEl 판서 화면 전체를 감싸는 요소
 * @param {HTMLElement} options.stageEl 판 영역 (캔버스 두 장을 담은 요소. 휠을 여기서 듣는다)
 * @param {HTMLCanvasElement} options.mainCanvas 바닥·페이지·확정된 필기를 그리는 캔버스
 * @param {HTMLCanvasElement} options.liveCanvas 쓰는 중인 선을 그리고 포인터를 받는 캔버스
 * @param {HTMLElement} options.overlayEl 판과 함께 움직이는 버튼(페이지 넘김 등)을 담는 요소
 * @param {HTMLTextAreaElement | null} [options.editorEl] 오버레이 안의 <textarea data-object-editor> (텍스트·메모 편집 창, 15.6).
 *   엔진이 자리·크기·글꼴·색과 보이기/숨기기(style.display)를 직접 다룬다. 없으면 텍스트·메모를 만들지 않는다
 * @param {object} [options.store] 필기 층 저장소 (기본: 메모리 저장소. 실시간 방에서는 store/rtdbStore.js의 저장소)
 * @param {'solo' | 'teacher' | 'student' | 'review' | 'tv' | 'coach'} [options.role] 기본 'solo'(판서 연습). 교사·학생 엔진은 방이 준비된 뒤에 만든다:
 *   저장소의 doc('mats')·doc('live')가 ready이고, 교사면 빠진 값(follow·allowInk·until·m1)을 채운 뒤 (16.6, 16.7).
 *   'tv'는 TV 화면 (21.2): 교사 층만 보이고, 입력이 없고, 언제나 선생님 화면을 따른다 (저장소도 'tv')
 *   'coach'는 첨삭 (21.4): 교사 층·학생 층을 읽기만 하고 그 학생의 첨삭 층에만 쓴다. 실시간 내보내기가 없다 (저장소도 'coach')
 * @param {string} [options.self] 학생일 때 내 층의 키, 첨삭일 때 그 학생의 키 (저장소에 준 self와 같은 값)
 * @param {{ material: string, pageIndex: number }} [options.start] 첨삭: 처음 열 자료·쪽
 * @param {{ kind: 't' } | { kind: 's', owner: string }} [options.show] 복습 보기(role 'review')에서 보여 줄 층 하나 (20.4). 바꿀 때는 engine.setShow
 * @param {string[]} [options.authors] 모둠 판 (22.2): 이 판에 쓴 적이 있는 사람들의 키. 주면 모둠 모드다(role은 teacher·student·review·tv,
 *   저장소는 createRtdbStore의 scope로 만든 것). 사람마다 쓴 사람 층이 보이고 내 층(교사는 't')에 쓴다. 바꿀 때는 engine.setAuthors.
 *   화면(커서·이름표)은 engine.onRemoteInk·engine.onPointer를 듣는다
 * @param {{ next: () => string }} [options.ids] 선 ID를 만드는 곳 (기본: 저장소의 시계 store.now()로 만든다)
 * @param {object} [options.deps] 시험에서 부품을 가짜로 바꿔 끼우는 자리. 넘긴 칸만 바뀐다
 * @returns {object} engine: subscribe, getState, 명령들 (설계 8.5), isBusy, getDebugStats, destroy
 */
export function createBoardEngine(options = {}) {
  const deps = defaultDeps()
  const given = options.deps ?? {}
  for (const key of Object.keys(given)) {
    if (given[key] !== undefined) deps[key] = given[key]
  }
  return createEngineCore({ ...options, deps })
}
