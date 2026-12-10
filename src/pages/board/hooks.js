// 판서 화면의 작은 훅들: 단축키, 페이지 보호(브라우저 확대·당겨서 새로고침 막기), 나갈 때 묻기, 전체화면, 창 닫기.
import { useCallback, useEffect, useRef, useState } from 'react'

/** 글자를 입력하는 곳인가 (그곳에서는 단축키와 막기를 하지 않는다) */
export function isTypingTarget(target) {
  const el = target && target.nodeType === 1 ? target : target?.parentElement
  if (!el) return false
  return Boolean(el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'))
}

/** 최신 콜백을 담아 두는 ref (듣개를 다시 달지 않으려고) */
function useLatest(value) {
  const ref = useRef(value)
  useEffect(() => {
    ref.current = value
  })
  return ref
}

const TOOL_KEYS = { KeyQ: 'pen', KeyW: 'highlighter', KeyE: 'eraser' }

/**
 * 키보드 단축키 (design 9장). 글자는 event.code로 맞춰서 한글 자판·입력기에서도 된다.
 * @param {object | null} engine
 * @param {{ onToolShortcut?: () => void }} [options] 도구 단축키를 썼을 때 (열린 창을 닫는 데 쓴다)
 * @returns {void}
 */
export function useShortcuts(engine, { onToolShortcut, onDeleteSelection } = {}) {
  const onToolRef = useLatest(onToolShortcut)
  const onDeleteRef = useLatest(onDeleteSelection)
  useEffect(() => {
    if (!engine) return undefined
    // 확인 창("모두 삭제할까요?", "나갈까요?")이 떠 있는 동안에는 그 뒤의 판에 단축키가 먹지 않게 한다
    const dialogOpen = () => Boolean(document.querySelector('[data-dialog]'))
    function onKeyDown(e) {
      // 텍스트·메모를 편집하는 중이면 모든 키는 글자다 (Space가 화면 이동을 켜면 안 된다)
      if (isTypingTarget(e.target) || dialogOpen() || engine.getState().editing) return
      const selection = engine.getState().selection
      if (selection && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault()
          onDeleteRef.current?.()
          return
        }
        if (e.key === 'Escape') {
          engine.clearSelection()
          return
        }
      }
      if (e.code === 'Space') {
        e.preventDefault() // 포커스된 버튼이 눌리거나 화면이 내려가지 않게
        if (!e.repeat) engine.setTemporaryPan(true)
        return
      }
      if (e.repeat || e.altKey) return
      if (e.ctrlKey || e.metaKey) {
        if (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey)) {
          e.preventDefault()
          engine.redo()
        } else if (e.code === 'KeyZ') {
          e.preventDefault()
          engine.undo()
        }
        return
      }
      if (e.shiftKey) return
      if (TOOL_KEYS[e.code]) {
        engine.setTool(TOOL_KEYS[e.code])
        onToolRef.current?.()
      } else if (e.code === 'KeyF' || e.code === 'KeyR') {
        engine.fit()
      }
    }
    function onKeyUp(e) {
      if (e.code !== 'Space') return
      if (!isTypingTarget(e.target) && !dialogOpen()) e.preventDefault()
      engine.setTemporaryPan(false)
    }
    const stopPan = () => engine.setTemporaryPan(false)
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') stopPan()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', stopPan)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', stopPan)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [engine, onToolRef, onDeleteRef])
}

/**
 * 판서 화면이 떠 있는 동안 html에 board-active를 걸고, 브라우저 확대(핀치)가 걸리면 board-zoomed를 건다.
 * 판서 화면 안에서는 길게 누르기 메뉴·끌기·글자 선택을 막는다 (입력칸 제외).
 * @param {{ current: HTMLElement | null }} rootRef
 * @returns {null | { scale: number, offsetLeft: number, offsetTop: number, width: number }} 확대되어 있으면 보이는 영역
 */
export function usePageGuards(rootRef) {
  const [zoom, setZoom] = useState(null)
  useEffect(() => {
    const html = document.documentElement
    html.classList.add('board-active')
    const root = rootRef.current
    const block = (e) => {
      if (!isTypingTarget(e.target)) e.preventDefault()
    }
    const blocked = ['contextmenu', 'dragstart', 'selectstart']
    for (const type of blocked) root?.addEventListener(type, block, true)
    // 판(캔버스)은 터치의 기본 동작을 막아서, 판을 건드려도 입력칸의 포커스가 저절로 풀리지 않는다.
    // 그러면 태블릿의 화면 키보드가 판을 가린 채 남으므로 직접 풀어 준다.
    // 단, 텍스트·메모 편집 창은 엔진이 직접 끝낸다: 여기서 먼저 풀면 편집이 끝난 뒤라 그 펜 접촉이 점을 찍거나 새 상자를 만든다.
    // 손가락(화면 이동)으로는 편집을 끝내지 않는다.
    const blurOnBoard = (e) => {
      const active = document.activeElement
      if (!e.target?.closest?.('[data-live-canvas]') || !active || !root?.contains(active) || !isTypingTarget(active)) return
      if (active.matches('[data-object-editor]')) return
      active.blur()
    }
    root?.addEventListener('pointerdown', blurOnBoard, true)

    const vv = window.visualViewport
    const read = () => {
      if (!vv) return
      const zoomed = vv.scale > 1.01
      html.classList.toggle('board-zoomed', zoomed)
      setZoom(zoomed ? { scale: vv.scale, offsetLeft: vv.offsetLeft, offsetTop: vv.offsetTop, width: vv.width } : null)
    }
    vv?.addEventListener('resize', read)
    vv?.addEventListener('scroll', read)
    read()
    return () => {
      for (const type of blocked) root?.removeEventListener(type, block, true)
      root?.removeEventListener('pointerdown', blurOnBoard, true)
      vv?.removeEventListener('resize', read)
      vv?.removeEventListener('scroll', read)
      html.classList.remove('board-active', 'board-zoomed')
    }
  }, [rootRef])
  return zoom
}

const askWhenInk = (state) => state.hasInk

/** @param {object | null} state history.state @returns {{ idx?: number, key?: string, usr?: unknown }} React Router가 쓰는 값만 */
const routerState = (state) => (state ? { idx: state.idx, key: state.key, usr: state.usr } : {})

/**
 * 필기가 있을 때 나가려 하면 묻는다: 새로고침·창 닫기(브라우저 확인 창), 뒤로 가기(앱의 확인 창).
 *
 * 뒤로 가기를 잡는 법: 처음에 같은 주소의 기록("가드 칸")을 하나 더 쌓아 둔다. 뒤로 가기를 누르면 가드 칸에서
 * 판서 화면 칸으로 내려올 뿐 화면은 그대로다. 그때 필기가 있으면 **앞으로 가기로 가드 칸에 되돌아간 뒤** 묻는다.
 * 그래서 묻는 창이 떠 있는 동안 뒤로 가기를 또 눌러도(안드로이드에서 창을 닫으려고 흔히 누른다) 같은 일이 되풀이될 뿐 나가지 않는다.
 * 기록을 새로 쌓지(pushState) 않고 앞으로 가기를 쓰는 까닭: 크롬은 뒤로 가기 직후에 손대지 않고 쌓은 기록을
 * "건너뛸 칸"으로 표시해서, 다음 뒤로 가기가 그 칸들을 뛰어넘어 버린다.
 * @param {object | null} engine
 * @param {() => Promise<boolean>} confirmLeave true면 나간다
 * @param {() => void} [leaveFallback] 물러날 기록이 없을 때(주소를 직접 쳐서 연 경우) 대신 부른다
 * @param {(state: object) => boolean} [shouldAsk] 물어야 하는가. 기본: 필기가 있으면(판서 연습). 실시간 방은 "아직 저장되지 않은 것이 있으면"
 * @returns {void}
 */
export function useLeaveGuard(engine, confirmLeave, leaveFallback, shouldAsk = askWhenInk) {
  const confirmRef = useLatest(confirmLeave)
  const fallbackRef = useLatest(leaveFallback)
  const askRef = useLatest(shouldAsk)
  useEffect(() => {
    if (!engine) return undefined
    const hasInk = () => Boolean(askRef.current(engine.getState()))
    const boardPath = window.location.pathname
    const onBoard = () => window.location.pathname === boardPath
    // StrictMode는 두 번 붙였다 떼므로, 이미 쌓아 둔 기록이 있으면 또 쌓지 않는다
    // 쌓는 칸에는 React Router의 값(idx·key·usr)과 가드 표시만 넣는다: 다른 화면(클래스보드)의 칸 표시가 따라오지 않게
    if (!window.history.state?.boardGuard) window.history.pushState({ ...routerState(window.history.state), boardGuard: true }, '')

    let alive = true
    let leaving = false
    let asking = false
    let timer = 0
    // 기록을 steps칸 물러난다. 물러날 곳이 없으면 아무 일도 일어나지 않으므로, 잠시 뒤에도 그대로면 홈으로 보낸다
    const leave = (steps) => {
      leaving = true
      window.history.go(-steps)
      timer = window.setTimeout(() => {
        if (alive && onBoard()) fallbackRef.current?.()
      }, 500)
    }
    const onBeforeUnload = (e) => {
      if (leaving || !hasInk()) return
      e.preventDefault()
      e.returnValue = ''
    }
    const onPopState = () => {
      // 가드 칸으로 돌아온 것이거나, 이미 다른 화면으로 가는 중이면 할 일이 없다
      if (leaving || !onBoard() || window.history.state?.boardGuard) return
      // 여기는 판서 화면 칸: 뒤로 가기로 가드 칸에서 내려왔다
      if (!hasInk()) {
        leave(1)
        return
      }
      window.history.forward() // 가드 칸으로 되돌아간다 (묻는 동안 뒤로 가기를 또 눌러도 여기로 와서 다시 되돌아간다)
      if (asking) return
      asking = true
      confirmRef.current().then((ok) => {
        asking = false
        if (ok && alive) leave(2) // 가드 칸 + 판서 화면 칸
      })
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('popstate', onPopState)
    return () => {
      alive = false
      window.clearTimeout(timer)
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('popstate', onPopState)
    }
  }, [engine, confirmRef, fallbackRef, askRef])
}

/**
 * 전체화면 켜기·끄기. 안 되는 브라우저면 onUnsupported를 부른다.
 * @param {() => void} onUnsupported
 * @returns {{ active: boolean, toggle: () => Promise<void> }}
 */
export function useFullscreen(onUnsupported) {
  const [active, setActive] = useState(() => Boolean(document.fullscreenElement))
  const failRef = useLatest(onUnsupported)
  useEffect(() => {
    const onChange = () => setActive(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      // 판서 화면을 나가면 전체화면도 푼다 (홈 화면에는 푸는 버튼이 없다)
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    }
  }, [])
  const toggle = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
        return
      }
      const el = document.documentElement
      if (!document.fullscreenEnabled || typeof el.requestFullscreen !== 'function') throw new Error('unsupported')
      await el.requestFullscreen()
    } catch {
      failRef.current?.()
    }
  }, [failRef])
  return { active, toggle }
}

/**
 * 열린 창(펜 설정, 메뉴 등)을 바깥 클릭이나 Escape로 닫는다. 손바닥 규칙 때문에 손가락은 click에서만 닫는다.
 * 다만 판(캔버스)은 터치에서 click이 생기지 않는다. 그래서 펜이나 마우스가 판에 닿으면 그때 바로 닫는다
 * (펜·마우스는 손바닥일 수 없다. 창을 열어 둔 채 글씨를 쓰기 시작해도 창이 판을 가리고 남지 않는다).
 * 창 안쪽은 data-popup, 창을 여는 버튼은 data-popup-trigger를 붙여 둔다(그 버튼은 스스로 열고 닫는다).
 * 확인 창(data-dialog) 안의 누름은 닫지 않는다. 다만 이 판을 품고 있는 창(첨삭 판을 품은 모니터링 창)은 확인 창이 아니므로 센다.
 * @param {boolean} open
 * @param {() => void} close
 * @param {{ current: Element | null }} [rootRef] 이 판서 화면의 맨 바깥 요소
 * @returns {void}
 */
export function usePopupDismiss(open, close, rootRef, fingerWrites) {
  const closeRef = useLatest(close)
  const fingerWritesRef = useLatest(fingerWrites)
  useEffect(() => {
    if (!open) return undefined
    const onClick = (e) => {
      const el = e.target && e.target.nodeType === 1 ? e.target : e.target?.parentElement
      if (!el || el.closest('[data-popup], [data-popup-trigger]')) return
      const dialog = el.closest('[data-dialog]')
      if (dialog && !(rootRef?.current && dialog.contains(rootRef.current))) return
      closeRef.current()
    }
    const onKey = (e) => {
      if (e.key === 'Escape') closeRef.current()
    }
    const onPointerDown = (e) => {
      if (!e.target?.closest?.('[data-live-canvas]')) return
      // 펜·마우스는 손바닥일 수 없다: 닫고 그대로 쓰기 시작한다(창을 열어 둔 채 쓰기 시작해도 창이 판을 가리지 않게).
      if (e.pointerType !== 'touch') {
        closeRef.current()
        return
      }
      // 손가락은 "손가락으로 쓰기"가 켜져 있을 때만 닫는다(2026-12-05 휴대폰에서 판을 눌러도 펜 창이 안 닫혔다).
      // 이 손가락은 창을 닫는 데만 쓰고 판에는 보내지 않는다(닫으려고 누른 자리에 점이 찍히지 않게)
      if (fingerWritesRef.current?.() === true) {
        e.stopPropagation()
        closeRef.current()
      }
    }
    document.addEventListener('click', onClick)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', onClick)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, closeRef, rootRef, fingerWritesRef])
}

/**
 * 손가락으로 쓰기 안내 (2026-12-07 사용자 요청): "손가락으로 쓰기"가 자동이라 손가락으로는 쓰지 않는 기기(태블릿·PC)에서
 * 펜·형광펜 도구로 한 손가락을 끌면(= 쓰려다 판이 움직였다) 안내를 한 번 띄운다. 손바닥 자국 막기는 그대로 둔다.
 * 한 탭(세션)에 한 번만.
 * @param {{ current: HTMLElement | null }} rootRef 판서 화면 뿌리
 * @param {object | null} engine
 * @param {(message: string, ms?: number) => void} showToast
 */
export function useFingerWriteHint(rootRef, engine, showToast) {
  const toastRef = useLatest(showToast)
  useEffect(() => {
    const root = rootRef.current
    if (!root || !engine) return undefined
    const KEY = 'relearning:fingerHintShown'
    const shown = () => {
      try {
        return window.sessionStorage.getItem(KEY) === '1'
      } catch {
        return false
      }
    }
    const touches = new Map() // 판에 닿아 있는 손가락: id → { x, y, far }
    let multi = false // 이번 접촉에 손가락이 둘 이상 닿았다(확대·이동)
    const eligible = () => {
      const state = engine.getState?.()
      const input = engine.getDebugStats?.().input
      return Boolean(state && state.settings?.fingerDraws === 'auto' && input && input.fingerDrawsNow === false &&
        state.canWrite && (state.tool === 'pen' || state.tool === 'highlighter'))
    }
    const onDown = (e) => {
      if (e.pointerType !== 'touch' || !e.target?.closest?.('[data-live-canvas]')) return
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY, far: false })
      if (touches.size > 1) multi = true
    }
    const onMove = (e) => {
      const t = touches.get(e.pointerId)
      if (t && Math.hypot(e.clientX - t.x, e.clientY - t.y) > 40) t.far = true
    }
    const onUp = (e) => {
      const t = touches.get(e.pointerId)
      if (!t) return
      touches.delete(e.pointerId)
      const single = !multi
      if (touches.size === 0) multi = false
      if (!single || !t.far || shown() || !eligible()) return
      try {
        window.sessionStorage.setItem(KEY, '1')
      } catch {
        // 적어 두지 못해도 안내는 한 번 띄운다
      }
      toastRef.current?.('손가락으로 쓰려면 설정(톱니) → "손가락으로 쓰기" → 켜기를 골라 주세요.', 6000)
    }
    root.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      root.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }, [rootRef, engine, toastRef])
}
