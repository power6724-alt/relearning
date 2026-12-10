// 학생이 수업 화면을 벗어났는지 본다 (docs/board-design.md 17.6).
// 벗어남 = 화면이 가려졌을 때(다른 탭·다른 앱·화면 꺼짐: 바로), 또는 화면은 보이는데 창이 선택되어 있지 않은 채로 3초가 이어질 때.
// 알림 창이나 주소창을 잠깐 건드린 것까지 빨간 점으로 뜨지 않게 그때만 3초를 기다린다. 돌아오면 바로 알린다.
// 화면을 반으로 나눠 다른 앱을 보는 것은 잡지 못한다.
//
// 브라우저의 알림(visibilitychange)만 믿지 않고 1초마다 직접 묻는다. 삼성 인터넷은 탭이 가려질 때 상태(document.hidden)는 바꾸면서
// 알림을 보내지 않는다(돌아올 때만 보낸다). 2026-12-02 갤럭시탭에서 기기 점검 화면의 "1초마다 기록"으로 확인했다:
// 뒤로 간 탭은 얼지 않고, 타이머가 1초에 한 번은 돌며, 그때 물으면 "숨김"이라고 답한다.

/**
 * 화면을 벗어남·돌아옴을 지켜본다. 처음에는 "벗어나지 않음"으로 보고, 달라질 때만 알린다.
 * @param {(away: boolean) => void} onChange 벗어나면 true(가려지면 바로, 선택만 풀리면 3초 뒤), 돌아오면 false(바로)
 * @param {{ graceMs?: number, maxSuppressMs?: number, pollMs?: number, doc?: Document, win?: Window }} [options]
 *   graceMs: 선택만 풀렸을 때 기다리는 시간. maxSuppressMs: 봐주기의 한계. pollMs: 상태를 직접 묻는 간격
 * @returns {{ suppress: (on: boolean) => void, stop: () => void }}
 *   suppress(true): 우리 앱이 연 파일 고르기 창이 떠 있는 동안 — 기다리던 것을 취소하고 아무것도 알리지 않는다.
 *   suppress(false): 다시 지켜본다(그때의 상태부터 새로 잰다). stop(): 그만 지켜본다
 */
/**
 * 화면을 나눠 쓰는 중인가: 창이 기기 화면보다 눈에 띄게 작다 (세로·가로 75% 미만).
 * 삼성 인터넷은 화면을 나눈 채 옆 앱(유튜브)을 써도 브라우저에 아무것도 알리지 않는다(2026-12-03 갤럭시탭, 수업 화면 점검 상자로 확인:
 * 옆 앱을 눌러도 "보임·포커스" 그대로). 창 크기는 바뀐다: 나누지 않았을 때 1691×978 / 기기 1920×1080(세로 약 90%),
 * 브라우저 탭 줄이 보이면 나누지 않아도 1691×889(82%. 그래서 기준을 80%에서 75%로 낮췄다), 아래로 작게 나눈 때 1691×679(63%), 크게 나눈 때 1691×397(37%), 옆으로 나눈 때 842×937(가로 44%).
 * 아이패드 가로: 사파리의 왼쪽 사이드바(탭·북마크)를 열면 나누지 않아도 창이 좁아진다(2026-12-07 아이패드에서 확인: 1180×734 → 860×734 / 기기 1180×820, 가로 73%).
 * 그래서 아이패드 가로만 가로 기준을 68%로 낮춘다(앱을 나란히 띄우면 큰 쪽도 3분의 2쯤이라 그 아래다). 아이패드인지는 "가로로 들었는데 기기 크기를 세로 값으로 알려 준다"로 안다.
 * 기기 방향은 screen.orientation으로 본다(태블릿을 세로로 돌려도 헷갈리지 않게). 글을 쓰는 동안(화면 키보드가 창을 줄일 수 있다)은 보지 않는다.
 * @param {Window} win
 * @param {Document} doc
 * @returns {boolean}
 */
export function isSplitWindow(win, doc) {
  const s = win.screen
  const w = Number(win.innerWidth)
  const h = Number(win.innerHeight)
  if (!s || !(w > 0) || !(h > 0) || !(s.width > 0) || !(s.height > 0)) return false
  const tag = doc.activeElement?.tagName
  if (tag === 'TEXTAREA' || tag === 'INPUT' || doc.activeElement?.isContentEditable) return false
  const type = String(s.orientation?.type ?? '')
  const landscape = type ? type.startsWith('landscape') : s.width >= s.height
  const big = Math.max(s.width, s.height)
  const small = Math.min(s.width, s.height)
  const deviceW = landscape ? big : small
  const deviceH = landscape ? small : big
  const ipadLandscape = type.startsWith('landscape') && s.width < s.height
  return h < deviceH * 0.75 || w < deviceW * (ipadLandscape ? 0.68 : 0.75)
}

export function watchAway(onChange, { graceMs = 3000, maxSuppressMs = 60000, pollMs = 1000, doc = document, win = window } = {}) {
  let away = false // 마지막으로 알린 상태
  let timer = null
  let suppressed = false
  let stopped = false
  let cap = null // 봐주기(suppress)를 끝내는 타이머

  // 창이 선택되어 있지 않음은 "다른 창을 눌렀다"는 알림(blur)이 온 뒤에만 센다.
  // 안드로이드 크롬·삼성 인터넷은 다른 탭이나 앱에서 돌아와도, 화면을 한 번 누를 때까지 hasFocus()가 거짓으로 남는다
  // (2026-12-02 갤럭시탭에서 확인: 돌아왔는데도 빨간 점이 남았다). 그래서 화면이 다시 보이면 돌아온 것으로 본다
  let blurred = !doc.hasFocus()
  // 화면 나눔은 창이 선택된 채로도 벗어난 것으로 본다(3초 기다린 뒤: 돌리는 중·주소창이 잠깐 접히는 것으로 빨개지지 않게)
  const isOut = () => Boolean(doc.hidden) || (blurred && !doc.hasFocus()) || isSplitWindow(win, doc)
  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  const check = () => {
    if (stopped || suppressed) return
    if (!isOut()) {
      cancel()
      if (away) {
        away = false
        onChange(false)
      }
      return
    }
    // 화면이 가려졌다(다른 탭·다른 앱·화면 꺼짐): 바로 알린다. 가려진 탭의 타이머는 안드로이드 크롬이 늦추거나 멈춰서
    // (여러 번 오가면 더 심해진다), 3초를 기다리면 돌아올 때까지 알리지 못한다(2026-12-02 갤럭시탭에서 확인)
    if (doc.hidden) {
      cancel()
      if (!away) {
        away = true
        onChange(true)
      }
      return
    }
    // 보이는 채 창 선택만 풀렸다(알림창, 주소창): 3초 이어질 때만. 이미 기다리는 중이면 처음 벗어난 때부터 잰다
    if (away || timer !== null) return
    timer = setTimeout(() => {
      timer = null
      if (stopped || suppressed || !isOut()) return
      away = true
      onChange(true)
    }, graceMs)
  }

  // 화면 상태를 본다: 알림이 왔을 때와 1초마다. 가려졌다가 다시 보이게 된 순간에는 "선택 풀림"을 지운다(돌아온 것이다)
  let wasHidden = Boolean(doc.hidden)
  const onVisibility = () => {
    const hidden = Boolean(doc.hidden)
    if (!hidden) blurred = false
    wasHidden = hidden
    check()
  }
  let poll = null
  const look = () => {
    poll = setTimeout(() => {
      poll = null
      if (stopped) return
      const hidden = Boolean(doc.hidden)
      if (wasHidden && !hidden) blurred = false // 알림 없이 돌아왔다
      wasHidden = hidden
      check()
      look()
    }, pollMs)
  }
  const onFocus = () => {
    blurred = false
    check()
  }
  const onBlur = () => {
    blurred = true
    check()
  }
  doc.addEventListener('visibilitychange', onVisibility)
  win.addEventListener('focus', onFocus)
  win.addEventListener('blur', onBlur)
  check() // 가려진 채로 열린 화면도 알린다
  look()

  return {
    suppress(on) {
      suppressed = Boolean(on)
      if (cap !== null) clearTimeout(cap)
      cap = null
      if (!suppressed) {
        check()
        return
      }
      cancel()
      // 파일 고르기 창을 띄워 둔 채 다른 앱으로 가면 창이 닫혔다는 알림이 오지 않는다. 오래 걸리면 그만 봐준다
      // (파일을 1분 넘게 찾으면 한 번 "벗어남"으로 보일 수 있다)
      cap = setTimeout(() => {
        cap = null
        suppressed = false
        check()
      }, maxSuppressMs)
    },
    stop() {
      stopped = true
      if (cap !== null) clearTimeout(cap)
      cap = null
      if (poll !== null) clearTimeout(poll)
      poll = null
      cancel()
      doc.removeEventListener('visibilitychange', onVisibility)
      win.removeEventListener('focus', onFocus)
      win.removeEventListener('blur', onBlur)
    },
  }
}
