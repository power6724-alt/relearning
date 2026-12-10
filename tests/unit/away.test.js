// 화면 벗어남 지켜보기 시험 (docs/board-design.md 17.6). 가짜 화면과 가짜 시계로 한다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { watchAway } from '../../src/lib/away.js'

const eq = assert.deepStrictEqual

/** 가짜 document·window. hide/show/blur/focus가 상태를 바꾸고 사건을 알린다 */
function fakePage({ hidden = false, focused = true } = {}) {
  const state = { hidden, focused }
  const listeners = []
  const target = (name) => ({
    addEventListener: (type, fn) => listeners.push({ name, type, fn }),
    removeEventListener: (type, fn) => {
      const i = listeners.findIndex((l) => l.name === name && l.type === type && l.fn === fn)
      if (i >= 0) listeners.splice(i, 1)
    },
  })
  const emit = (name, type) => {
    for (const l of [...listeners]) if (l.name === name && l.type === type) l.fn({ type })
  }
  const set = (key, value, name, type) => () => {
    state[key] = value
    emit(name, type)
  }
  return {
    doc: {
      ...target('doc'),
      hasFocus: () => state.focused,
      get hidden() {
        return state.hidden
      },
    },
    win: target('win'),
    hide: set('hidden', true, 'doc', 'visibilitychange'),
    show: set('hidden', false, 'doc', 'visibilitychange'),
    blur: set('focused', false, 'win', 'blur'),
    focus: set('focused', true, 'win', 'focus'),
    // 알림 없이 상태만 바꾼다 (삼성 인터넷이 가려질 때)
    quietly: (key, value) => {
      state[key] = value
    },
    listening: () => listeners.map((l) => `${l.name}:${l.type}`).sort(),
  }
}

/** 가짜 시계를 켜고 지켜보기를 시작한다 */
function start(t, pageOptions, options) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const page = fakePage(pageOptions)
  const calls = []
  const watch = watchAway((away) => calls.push(away), { doc: page.doc, win: page.win, ...options })
  return { ...page, calls, watch, tick: (ms) => t.mock.timers.tick(ms) }
}

test('가려지면 바로 벗어남(가려진 탭의 타이머는 태블릿이 멈출 수 있다), 돌아오면 바로', (t) => {
  const p = start(t)
  eq(p.listening(), ['doc:visibilitychange', 'win:blur', 'win:focus'])
  p.hide()
  eq(p.calls, [true])
  p.tick(60000)
  p.blur() // 가려진 채로 창 선택까지 풀려도 다시 알리지 않는다
  p.tick(60000)
  eq(p.calls, [true])
  p.show() // 보이면 돌아온 것이다(창 선택 알림은 태블릿에서 화면을 눌러야 온다)
  eq(p.calls, [true, false], '기다리지 않고 바로')
  p.focus()
  p.tick(60000)
  eq(p.calls, [true, false], '달라질 때만 알린다')
  // 창 선택만 풀려도(다른 창을 누름) 벗어남이다
  p.blur()
  p.tick(3000)
  eq(p.calls, [true, false, true])
  p.watch.stop()
})

test('잠깐 벗어났다 돌아오면 알리지 않고, 이어진 사건은 시간을 새로 재지 않는다', (t) => {
  const p = start(t)
  p.blur()
  p.tick(2000)
  p.focus()
  p.tick(60000)
  eq(p.calls, [])
  p.blur()
  p.tick(2000)
  p.blur() // 벗어난 채로 사건이 또 와도 처음부터 3초
  p.tick(999)
  eq(p.calls, [])
  p.tick(1)
  eq(p.calls, [true])
  p.focus()
  // 선택이 풀려 기다리던 중에 가려지면 기다리지 않는다
  p.blur()
  p.tick(1000)
  p.hide()
  eq(p.calls, [true, false, true])
  p.watch.stop()
})

test('suppress: 파일 고르기 창이 떠 있는 동안은 치지 않는다', (t) => {
  const p = start(t)
  // 창이 떠 있다가 닫힌 뒤 돌아옴: 아무것도 알리지 않는다
  p.watch.suppress(true)
  p.blur()
  p.tick(60000)
  p.focus()
  p.watch.suppress(false)
  p.tick(60000)
  eq(p.calls, [])
  // 기다리던 중에 suppress(true): 취소한다. suppress(false) 때 아직 벗어나 있으면 그때부터 3초
  p.blur()
  p.tick(2000)
  p.watch.suppress(true)
  p.tick(60000)
  eq(p.calls, [])
  p.watch.suppress(false)
  p.tick(2999)
  eq(p.calls, [])
  p.tick(1)
  eq(p.calls, [true])
  // 벗어남을 알린 뒤 suppress 중에 돌아오면, suppress(false) 때 돌아옴을 알린다
  p.watch.suppress(true)
  p.focus()
  eq(p.calls, [true])
  p.watch.suppress(false)
  eq(p.calls, [true, false])
  p.watch.stop()
})

test('stop: 듣기를 거두고 기다리던 것도 취소한다', (t) => {
  const p = start(t)
  p.blur()
  p.tick(1000)
  p.watch.stop()
  eq(p.listening(), [])
  p.tick(60000)
  p.hide()
  p.tick(60000)
  p.watch.suppress(false)
  p.tick(60000)
  eq(p.calls, [])
})

test('가려진 채로 시작하면 바로 알린다', (t) => {
  const p = start(t, { hidden: true }, { graceMs: 500 })
  eq(p.calls, [true])
  p.show()
  eq(p.calls, [true, false])
  p.watch.stop()
})

test('선택만 풀린 채로 시작하면 기다린다', (t) => {
  const q = start(t, { focused: false }, { graceMs: 500 })
  q.tick(499)
  eq(q.calls, [])
  q.tick(1)
  eq(q.calls, [true])
  q.watch.stop()
})

test('봐주기(suppress)는 오래가지 않는다: 파일 고르기 창을 띄워 둔 채 다른 앱으로 가면 시간이 지나 벗어남으로 알린다', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const page = fakePage()
  const seen = []
  const watch = watchAway((away) => seen.push(away), { graceMs: 3000, maxSuppressMs: 60000, doc: page.doc, win: page.win })
  watch.suppress(true) // [PDF 파일 열기]를 눌렀다
  page.hide() // 창이 뜨며 화면이 가려진다 → 그대로 다른 앱으로 갔다
  t.mock.timers.tick(59000)
  eq(seen, [], '한계 전에는 봐준다')
  t.mock.timers.tick(1000) // 봐주기가 끝난다 → 가려져 있으므로 바로
  eq(seen, [true])
  page.show()
  eq(seen, [true, false])
  // 창이 제때 닫히면(suppress(false)) 한계 타이머는 남지 않는다
  watch.suppress(true)
  watch.suppress(false)
  t.mock.timers.tick(120000)
  eq(seen, [true, false])
  page.hide()
  eq(seen, [true, false, true])
  watch.stop()
})

test('다른 탭에서 돌아와 화면이 보이면, 창이 아직 선택되지 않았다고 나와도 돌아온 것으로 본다 (안드로이드 크롬·삼성 인터넷)', (t) => {
  const p = start(t)
  // 다른 탭으로 감: 가려지고 선택도 풀린다
  p.blur()
  p.hide()
  eq(p.calls, [true])
  // 돌아옴: 보이기만 하고 focus 알림은 아직 없다(화면을 눌러야 온다)
  p.show()
  eq(p.calls, [true, false])
  p.tick(10000)
  eq(p.calls, [true, false], '그대로 돌아온 상태')
  // 그 뒤 다른 창을 누르면(blur) 다시 벗어남
  p.blur()
  p.tick(3000)
  eq(p.calls, [true, false, true])
  p.focus()
  eq(p.calls, [true, false, true, false])
})

test('알림이 오지 않아도 1초마다 직접 물어서 알아챈다 (삼성 인터넷: 가려질 때 상태만 바뀌고 알림이 없다)', (t) => {
  const p = start(t)
  // 한 번 눌러 선택된 화면에서 다른 탭으로: blur만 오고, 가려졌다는 알림은 오지 않는다
  p.blur()
  p.quietly('hidden', true)
  eq(p.calls, [])
  p.tick(1000)
  eq(p.calls, [true], '1초 안에 알아챈다')
  // 돌아옴: 알림이 오지만(상태는 보임), 화면을 누르지 않아 선택은 풀린 채다
  p.show()
  eq(p.calls, [true, false])
  // 두 번째로 떠남: 이번에는 blur도 오지 않는다
  p.quietly('hidden', true)
  p.tick(999)
  eq(p.calls, [true, false])
  p.tick(1)
  eq(p.calls, [true, false, true], '두 번째도 알아챈다')
  // 돌아오는 알림마저 없어도 1초 안에 돌아온 것으로 본다
  p.quietly('hidden', false)
  p.tick(1000)
  eq(p.calls, [true, false, true, false])
  p.tick(60000)
  eq(p.calls, [true, false, true, false], '보이는 동안은 그대로')
  p.watch.stop()
  p.quietly('hidden', true)
  p.tick(5000)
  eq(p.calls, [true, false, true, false], 'stop 뒤에는 묻지 않는다')
})

test('화면 나눔: 창이 기기 화면보다 눈에 띄게 작으면 벗어남 (2026-12-03 갤럭시탭에서 잰 값)', async (t) => {
  const { isSplitWindow } = await import('../../src/lib/away.js')
  const screen = { width: 1920, height: 1080, orientation: { type: 'landscape-primary' } }
  const doc = { activeElement: null }
  const win = (w, h, s = screen) => ({ innerWidth: w, innerHeight: h, screen: s })
  assert.equal(isSplitWindow(win(1691, 978), doc), false, '나누지 않음 (세로 90%)')
  assert.equal(isSplitWindow(win(1691, 889), doc), false, '나누지 않음, 탭 줄이 보임 (82%)')
  assert.equal(isSplitWindow(win(1691, 679), doc), true, '아래로 작게 나눔 (63%)')
  assert.equal(isSplitWindow(win(1691, 397), doc), true, '아래로 크게 나눔 (37%)')
  assert.equal(isSplitWindow(win(842, 937), doc), true, '옆으로 나눔 (가로 44%)')
  // 태블릿을 세로로 돌림: 기기 방향을 보고 비교한다 (기기가 1920×1080을 그대로 알려 줘도)
  const portrait = { width: 1920, height: 1080, orientation: { type: 'portrait-primary' } }
  assert.equal(isSplitWindow(win(1000, 1750, portrait), doc), false, '세로로 돌린 전체 화면')
  assert.equal(isSplitWindow(win(1000, 900, portrait), doc), true, '세로에서 아래로 나눔')
  // 아이패드(2026-12-07 사용자 기기의 값): 가로로 들어도 기기 크기는 세로 값이다. 사파리 사이드바를 연 것은 나눔이 아니다
  const ipad = (type) => ({ width: 820, height: 1180, orientation: { type } })
  assert.equal(isSplitWindow(win(1180, 734, ipad('landscape-primary')), doc), false, '아이패드 가로')
  assert.equal(isSplitWindow(win(860, 734, ipad('landscape-primary')), doc), false, '아이패드 가로, 사이드바를 엶 (73%)')
  assert.equal(isSplitWindow(win(782, 734, ipad('landscape-primary')), doc), true, '아이패드 가로, 3분의 2로 나눔 (66%)')
  assert.equal(isSplitWindow(win(585, 734, ipad('landscape-primary')), doc), true, '아이패드 가로, 반으로 나눔')
  assert.equal(isSplitWindow(win(820, 1094, ipad('portrait-primary')), doc), false, '아이패드 세로')
  assert.equal(isSplitWindow(win(1380, 937), doc), true, '갤럭시탭은 그대로 75%')
  // 글을 쓰는 중(화면 키보드)은 보지 않는다
  assert.equal(isSplitWindow(win(1691, 500), { activeElement: { tagName: 'TEXTAREA' } }), false)
  // 정보가 없으면 나눔이 아니다
  assert.equal(isSplitWindow({ innerWidth: 800, innerHeight: 600 }, doc), false)

  // watchAway: 나누면 3초 뒤 벗어남, 되돌리면 바로 돌아옴 (알림이 없어도 1초마다 묻는다)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const page = fakePage()
  const w = { ...page.win, innerWidth: 1691, innerHeight: 978, screen }
  const calls = []
  const watch = watchAway((out) => calls.push(out), { doc: { ...page.doc, activeElement: null, hasFocus: page.doc.hasFocus, get hidden() { return false } }, win: w })
  t.mock.timers.tick(5000)
  assert.deepEqual(calls, [])
  w.innerHeight = 679
  t.mock.timers.tick(1000) // 물어서 알아챔 → 3초 기다림
  t.mock.timers.tick(2999)
  assert.deepEqual(calls, [])
  t.mock.timers.tick(1)
  assert.deepEqual(calls, [true])
  w.innerHeight = 978
  t.mock.timers.tick(1000)
  assert.deepEqual(calls, [true, false])
  watch.stop()
})
