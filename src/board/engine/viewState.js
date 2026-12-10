// 보기(확대·이동)와 "자동 맞춤" 깃발을 맡는 곳 (docs/board-design.md 3장 "확대 규칙").
//
// 엔진이 보기의 주인이다. 여기서 정한 보기를 onChange로 알려 주면 엔진이 그리는 쪽에 넘긴다.
//   - 자동 맞춤(autoFit)이 켜져 있으면 페이지·화면 크기·툴바 위치가 바뀔 때마다 다시 맞춘다.
//     사용자가 직접 이동·확대하면 꺼지고, "화면에 맞춤"·페이지 회전·자료를 처음 열 때 켜진다.
//   - 캔버스 크기를 모를 때(0 × 0)는 보기를 계산하지 않고 적어만 두었다가, 크기를 받으면 맞춘다.
//   - 계산은 모두 view/viewport.js의 함수로 한다. 이 파일은 "언제 무엇을 부를지"만 정한다.
//   - 세 번째 방식 '따라보기'(16.6, 학생): 교사가 보는 사각형을 기억해 두고, 맞춤·다시 맞춤·화면 크기 변화·페이지 넘김이
//     모두 그 사각형을 내 화면에 다시 놓는다(이동 한계와 최소 배율을 적용하지 않는다). 학생이 직접 움직이거나 확대하면
//     지금 보기를 한계 안으로 한 번 넣고 자유 방식(자동 맞춤 꺼짐)이 된다.
import { ZOOM } from '../config.js'
import { clampView, zoomStep, fitRect, fitPadding, recenter, minScale, followRect } from '../view/viewport.js'

const hasSize = (stage) => Boolean(stage) && stage.w > 0 && stage.h > 0 && stage.w < Infinity && stage.h < Infinity

/**
 * 보기 상태를 만든다.
 * @param {Object} options
 * @param {() => { w: number, h: number }} options.getStage 지금 캔버스 크기 (CSS px). 모르면 w = h = 0
 * @param {() => { x: number, y: number, w: number, h: number }} options.getContentRect "화면에 맞춤"이 보여 줄 사각형 (bu)
 * @param {() => string} options.getToolbarPosition 'right' | 'left' | 'bottom'
 * @param {(view: object, info: { scaleChanged: boolean, first: boolean, follow: boolean }) => void} options.onChange
 *   보기가 실제로 달라졌을 때. first: 이 판서 화면에서 처음 정해진 보기인가. follow: 따라보기로 정해진 보기인가
 * @returns {object} get, autoFit, following, ready, fit, refitIfAuto, zoom, fromInput, gestureStart, adoptSnapped, stageChanged,
 *   pageTurned, snapshot, restore, scaleLimits, follow, unfollow
 */
export function createViewState({ getStage, getContentRect, getToolbarPosition, onChange }) {
  let view = Object.freeze({ s: 1, tx: 0, ty: 0 })
  let hasView = false // 한 번이라도 계산한 보기가 있는가
  let autoFit = true
  let fitPending = true // 크기를 받으면 맞춰야 한다
  let gestureAutoFit = null // 지금(또는 방금 끝난) 제스처가 시작될 때의 autoFit. 되돌릴 때 쓴다
  let lastStage = null // 지금 보기를 계산할 때의 캔버스 크기 (크기가 바뀌면 가운데를 유지하는 데 쓴다)
  let followed = null // 따라보기 방식일 때: 교사가 보는 사각형 (bu). 아니면 null
  let gestureFollowed = null // 지금(또는 방금 끝난) 제스처가 시작될 때 따르던 사각형. 되돌릴 때 쓴다

  function stage() {
    const st = getStage()
    return hasSize(st) ? st : null
  }

  function set(next, st, follow = false) {
    lastStage = { w: st.w, h: st.h }
    if (hasView && next.s === view.s && next.tx === view.tx && next.ty === view.ty) return
    const first = !hasView
    const scaleChanged = first || next.s !== view.s
    view = Object.freeze({ s: next.s, tx: next.tx, ty: next.ty })
    hasView = true
    onChange(view, { scaleChanged, first, follow })
  }

  // 따라보기: 교사 사각형을 내 화면에 다시 놓는다. 따라보는 중이 아니면 false
  function applyFollow() {
    if (!followed) return false
    const st = stage()
    if (!st) fitPending = true
    else {
      fitPending = false
      set(followRect(st, followed), st, true)
    }
    return true
  }

  // 따라보기에서 나온다 (학생이 직접 움직이거나 확대함): 지금 보기를 한계 안으로 한 번 넣고 자유 방식이 된다
  function leaveFollow() {
    if (!followed) return
    followed = null
    autoFit = false
    const st = stage()
    if (st && hasView) set(clampView(view, st), st)
  }

  /** 화면에 맞춘다. 자동 맞춤이 켜진다. (따라보는 중이면 교사 사각형을 다시 놓는다) */
  function fit() {
    if (applyFollow()) return
    autoFit = true
    const st = stage()
    if (!st) {
      fitPending = true
      return
    }
    fitPending = false
    // 카드 옆의 필기까지 맞추면 이동 한계를 조금 벗어날 수 있다. 한계 안으로 넣어야 다음 손가락 이동에서 화면이 튀지 않는다.
    set(clampView(fitRect(st, getContentRect(), fitPadding(getToolbarPosition())), st), st)
  }

  /** 자동 맞춤이 켜져 있을 때만 다시 맞춘다 (필기를 불러옴, 페이지 크기를 알게 됨, 툴바 위치가 바뀜). */
  function refitIfAuto() {
    if (followed || autoFit) fit()
  }

  function reclamp() {
    const st = stage()
    if (st && hasView) set(clampView(view, st), st)
  }

  return {
    /** @returns {{ s: number, tx: number, ty: number }} 지금 보기 (얼린 객체) */
    get: () => view,
    get autoFit() {
      return autoFit
    },
    /** 따라보기 방식인가 */
    get following() {
      return followed !== null
    },
    /**
     * 따라보기 방식으로 들어가(거나 사각형을 바꾸)고 그 사각형을 내 화면에 놓는다.
     * @param {{ x: number, y: number, w: number, h: number }} rect 교사가 보는 사각형 (bu)
     */
    follow(rect) {
      followed = rect
      // 제스처 도중에 교사가 화면을 옮겼다면, 그 제스처를 손바닥으로 보고 되돌릴 때도 이 새 사각형으로 돌아가야 한다
      gestureFollowed = rect
      applyFollow()
    },
    /** 따라보기를 그만둔다 (함께보기가 꺼짐). 보던 자리 그대로 자유 방식이 된다 */
    unfollow() {
      // 함께보기가 꺼졌으면 되돌릴 때 따라보기로 돌아가서도 안 된다 (지금 따라보는 중이 아니어도 지운다)
      gestureFollowed = null
      if (!followed) return
      followed = null
      autoFit = false
    },
    /** 좌표를 바꿔 줄 수 있는 보기가 있는가 (캔버스 크기를 알고, 한 번 맞췄다) */
    ready: () => hasView && stage() !== null,
    fit,
    refitIfAuto,

    /**
     * 확대·축소 버튼. 자동 맞춤이 꺼진다.
     * @param {number} direction +1 확대, -1 축소
     */
    zoom(direction) {
      const st = stage()
      if (!st || !hasView) return
      leaveFollow()
      autoFit = false
      set(zoomStep(view, direction, st), st)
    },

    /**
     * 입력(손가락, 끌어서 이동, 휠, 되돌림)이 정한 보기. 한계 안으로 넣어 받아들인다.
     * @param {{ s: number, tx: number, ty: number }} next
     * @param {'gesture' | 'wheel' | 'revert'} source 'revert'는 손바닥으로 보고 되돌리는 것: 자동 맞춤도 제스처 전으로 돌린다
     */
    fromInput(next, source) {
      const st = stage()
      if (!st || !hasView || !next || !(next.s > 0)) return
      if (source === 'revert') {
        if (gestureFollowed) {
          // 따라보다가 시작한 제스처를 손바닥으로 보고 되돌린다: 다시 따라본다
          followed = gestureFollowed
          applyFollow()
          return
        }
        if (gestureAutoFit !== null) autoFit = gestureAutoFit
      } else {
        leaveFollow()
        autoFit = false
      }
      set(clampView(next, st), st)
    },

    /** 이동·확대 제스처가 시작될 때. 되돌릴 때를 위해 자동 맞춤 값을 적어 둔다. */
    gestureStart() {
      gestureAutoFit = autoFit
      gestureFollowed = followed
      leaveFollow()
    },

    /**
     * 그리는 쪽이 기기 픽셀에 맞춘 보기를 조용히 받아들인다 (변화로 치지 않는다: onChange를 부르지 않는다).
     * @param {{ s: number, tx: number, ty: number }} snapped
     */
    adoptSnapped(snapped) {
      if (!hasView || !snapped || !(snapped.s > 0)) return
      if (!Number.isFinite(snapped.tx) || !Number.isFinite(snapped.ty)) return
      view = Object.freeze({ s: snapped.s, tx: snapped.tx, ty: snapped.ty })
    },

    /** 캔버스 크기가 바뀌었다. 처음 크기이거나 자동 맞춤이면 맞추고, 아니면 보던 가운데를 그대로 둔다. */
    stageChanged() {
      const st = stage()
      if (!st) return // 크기가 0이면 계산하지 않는다. 다시 크기를 받을 때 이어서 한다
      if (applyFollow()) return
      if (!hasView || fitPending || autoFit || !lastStage) fit()
      else set(recenter(view, lastStage, st), st)
    },

    /** 페이지를 넘겼다. 자동 맞춤이면 새 페이지에 맞추고, 아니면 보기를 그대로 둔다. */
    pageTurned() {
      if (followed || autoFit) fit()
      else reclamp()
    },

    /** @returns {{ view: object, autoFit: boolean } | null} 자료마다 기억해 둘 보기. 아직 보기가 없거나 따라보는 중이면 null */
    snapshot: () => (hasView && !followed ? { view, autoFit } : null),

    /**
     * 자료를 바꿨을 때: 그 자료에서 보던 보기로 돌아간다. 기억해 둔 것이 없으면(처음 여는 자료) 화면에 맞춘다.
     * @param {{ view: object, autoFit: boolean } | null} saved
     */
    restore(saved) {
      if (applyFollow()) return
      const st = stage()
      if (!saved || saved.autoFit || !st) {
        fit()
        return
      }
      autoFit = false
      fitPending = false
      set(clampView(saved.view, st), st)
    },

    /** @returns {{ min: number, max: number }} 손가락 확대의 배율 한계 */
    scaleLimits() {
      const st = stage()
      return { min: st ? minScale(st) : 0, max: ZOOM.max }
    },
  }
}
