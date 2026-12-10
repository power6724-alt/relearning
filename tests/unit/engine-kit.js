// 엔진 시험용 도구: 가짜 부품(그리는 쪽, 입력, 페이지 그림, PDF, 저장소, 프레임)을 끼운 엔진을 만든다.
// 시험은 입력 모듈이 부를 콜백(kit.handlers)을 직접 부르고, 그리는 쪽에 간 호출(kit.calls)을 확인한다.
import { createEngineCore } from '../../src/board/engine/engineCore.js'
import { createMemoryStore } from '../../src/board/store/memoryStore.js'
import { createIdSource } from '../../src/board/ink/ids.js'

/** 미뤄 둔 일(마이크로태스크)을 모두 돌린다 */
export const flush = () => new Promise((resolve) => setImmediate(resolve))

/** 씨앗이 같으면 늘 같은 수열을 주는 난수 (mulberry32) */
export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  }
}

/** 나중에 시험이 직접 풀어 주는 약속 */
export function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/**
 * 가짜 PDF 파일. pages: [{ width, height }, …]
 * extra: { fail: '문구' (열지 못함), gate: deferred() (풀릴 때까지 열리지 않음), ignoreAbort: true (취소돼도 문서를 돌려줌) }
 */
export function makePdfFile(name, pages, extra = {}) {
  return { name, pages, arrayBuffer: async () => new ArrayBuffer(0), ...extra }
}

/** 가짜 글자 폭: 한 글자 = 글자 크기 × 0.5 (bu) */
export const fakeMeasure = (text, fontPx) => text.length * fontPx * 0.5

/**
 * 가짜 편집 창 (<textarea data-object-editor> 대신). focus/blur와 이벤트를 흉내 낸다.
 * el.type('글') = 글을 넣고 input 이벤트, el.dispatch('keydown', { key: 'Escape' }) 등
 */
export function makeEditorEl() {
  const listeners = new Map()
  const el = {
    value: '',
    style: {},
    maxLength: -1,
    hasFocus: false,
    focusCount: 0,
    scrollHeight: 0,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener: (type, fn) => void listeners.get(type)?.delete(fn),
    listenerCount: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    focus() {
      el.hasFocus = true
      el.focusCount += 1
    },
    blur() {
      if (!el.hasFocus) return
      el.hasFocus = false
      el.dispatch('blur')
    },
    setSelectionRange(a, b) {
      el.selection = [a, b]
    },
    dispatch(type, props = {}) {
      const event = { type, target: el, defaultPrevented: false, preventDefault: () => void (event.defaultPrevented = true), ...props }
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
      return event
    },
    type(text) {
      el.value = text
      el.dispatch('input')
    },
  }
  return el
}

/**
 * 가짜 시계: setTimeout / clearTimeout을 대신하고, tick(ms)로 시간을 흘려 보낸다 (때가 된 것을 차례로 부른다).
 * 교사·학생 엔진을 함께 시험할 때는 시계 하나를 같이 쓴다.
 */
export function makeClock() {
  let now = 0
  let seq = 0
  const list = []
  return {
    get pending() {
      return list.length
    },
    setTimeout(fn, ms) {
      list.push({ id: ++seq, at: now + Math.max(0, ms), fn })
      return seq
    },
    clearTimeout(id) {
      const at = list.findIndex((t) => t.id === id)
      if (at >= 0) list.splice(at, 1)
    },
    tick(ms) {
      const end = now + ms
      for (;;) {
        list.sort((a, b) => a.at - b.at || a.id - b.id)
        if (!list.length || list[0].at > end) break
        const timer = list.shift()
        now = timer.at
        timer.fn()
      }
      now = end
    },
  }
}

/**
 * 실시간 방 하나: 메모리 저장소 하나에 교사 엔진과 학생 엔진들을 붙인다 (16.9).
 * 화면(16.7)이 엔진을 만들기 전에 해 두는 일(follow·allowInk·until·m1 채우기)을 여기서 한다.
 * @param {Object} [options] follow(기본 true), allowInk(기본 true), mats: false면 m1을 넣지 않는다
 */
export function makeRoom(options = {}) {
  const store = createMemoryStore({ role: 'teacher' })
  const clock = makeClock()
  const live = store.doc('live')
  const mats = store.doc('mats')
  live.set('follow', options.follow ?? true)
  live.set('allowInk', options.allowInk ?? true)
  live.set('until', Date.now() + 12 * 3600 * 1000)
  if (options.mats !== false) mats.set('m1', '{"k":"w","t":"화이트보드","o":1}')
  let seed = 10
  return {
    store,
    clock,
    live,
    mats,
    teacher: (more = {}) => makeKit({ store, role: 'teacher', clock, seed: seed++, ...more }),
    student: (self = 's1', more = {}) =>
      makeKit({ store: store.as({ role: 'student', self }), role: 'student', self, clock, seed: seed++, ...more }),
    tick: (ms) => clock.tick(ms),
  }
}

/**
 * 모둠 판 하나 (22.2): 메모리 저장소 하나에 교사 엔진과 학생 엔진들을 모둠 모드(authors)로 붙인다.
 * 메모리 저장소는 쓴 사람 층(kind 'a')을 모르므로, 같은 내용을 'g' 층으로 맡기고 writable만 실시간 저장소의 scope 규칙대로 정한다
 * (교사는 모든 층, 학생은 자기 층만). 처음 값: follow 꺼짐, allowInk 켜짐, 화이트보드 m1.
 * @param {{ follow?: boolean, allowInk?: boolean }} [options]
 */
export function makeGroupRoom(options = {}) {
  const base = createMemoryStore()
  const clock = makeClock()
  const live = base.doc('live')
  const mats = base.doc('mats')
  live.set('follow', options.follow ?? false)
  live.set('allowInk', options.allowInk ?? true)
  live.set('until', Date.now() + 12 * 3600 * 1000)
  mats.set('m1', '{"k":"w","t":"화이트보드","o":1}')
  const storeFor = (role, self) => {
    const view = base.as({})
    const writable = (owner) => role === 'teacher' || (role === 'student' && owner === self)
    return { ...view, layer: (ref, opts) => (ref?.kind === 'a' ? view.layer({ ...ref, kind: 'g' }, { writable: writable(ref.owner) }) : view.layer(ref, opts)) }
  }
  let seed = 40
  return {
    base,
    clock,
    live,
    mats,
    teacher: (authors = [], more = {}) => makeKit({ store: storeFor('teacher'), role: 'teacher', authors, clock, seed: seed++, ...more }),
    student: (self, authors = [], more = {}) => makeKit({ store: storeFor('student', self), role: 'student', self, authors, clock, seed: seed++, ...more }),
    /** 쓴 사람 층 (시험이 직접 넣고 읽는다) */
    layer: (owner, material = 'm1', page = 'p001') => base.layer({ material, page, kind: 'g', owner }),
    tick: (ms) => clock.tick(ms),
  }
}

/**
 * @param {Object} [options] store, stage: [w, h] | null, maxControlPoints, pdfSupported, sessionStorage, localStorage,
 *   editorEl (기본: 가짜 편집 창. null이면 편집 창 없음), measureText,
 *   role, self (16.6), authors (모둠 판, 22.2), clock (makeClock(): 엔진의 타이머를 가짜 시계로 바꾼다)
 */
export function makeKit(options = {}) {
  const calls = [] // 그리는 쪽에 간 호출: [이름, 인자]
  const store = options.store ?? createMemoryStore()
  const random = rng(options.seed ?? 1)
  let clock = 1_700_000_000_000
  const ids = createIdSource({ now: () => clock++, randomBytes: (n) => Array.from({ length: n }, () => Math.floor(random() * 256)) })

  // ── 그리는 쪽 ──
  const renderer = {
    stage: { w: 0, h: 0, dpr: 1 },
    stageFn: null,
    snapFn: null,
    destroyed: 0,
    onStageChange: (fn) => void (renderer.stageFn = fn),
    onViewSnapped: (fn) => void (renderer.snapFn = fn),
    setPage: (page) => void calls.push(['setPage', page]),
    setView: (view) => void calls.push(['setView', view]),
    resetInk: () => void calls.push(['resetInk']),
    inkChanged: (change) => void calls.push(['inkChanged', change]),
    setLive: (list) => void calls.push(['setLive', list]),
    keepOnLive: (stroke) => void calls.push(['keepOnLive', stroke]),
    setHold: (hold) => void calls.push(['setHold', { ...hold }]),
    invalidate: () => void calls.push(['invalidate']),
    overrides: new Map(), // 물건 ID → 대신 그릴 것 (setObjectOverride)
    objectsChanged: () => void calls.push(['objectsChanged']),
    setObjectOverride(id, value) {
      calls.push(['setObjectOverride', [id, value]])
      if (value === undefined) renderer.overrides.delete(id)
      else renderer.overrides.set(id, value)
    },
    stats: () => ({ fake: true }),
    destroy: () => void (renderer.destroyed += 1),
    resize(w, h) {
      const old = renderer.stage
      renderer.stage = { w, h, dpr: 1 }
      renderer.stageFn?.(renderer.stage, old)
    },
  }

  // ── 입력 ──
  const input = { busy: false, destroyed: 0, handlers: null, options: null }
  const createInput = (el, handlers, inputOptions) => {
    input.handlers = handlers
    input.options = inputOptions
    return {
      isBusy: () => input.busy,
      stats: () => ({ fake: true }),
      setOptions: (partial) => void (input.options = { ...input.options, ...partial }),
      destroy: () => void (input.destroyed += 1),
    }
  }

  // ── 프레임 ──
  const frames = []
  let frameSeq = 0
  const raf = (fn) => {
    frames.push({ id: ++frameSeq, fn })
    return frameSeq
  }
  const caf = (id) => {
    const at = frames.findIndex((f) => f.id === id)
    if (at >= 0) frames.splice(at, 1)
  }

  // ── 페이지 그림 ──
  const pageImages = { doc: null, documents: [], statuses: new Map(), errors: new Map(), onUpdate: null, destroyed: 0, onceRequests: [] }
  const createPageImages = ({ onUpdate }) => {
    pageImages.onUpdate = onUpdate
    return {
      setDocument(doc) {
        pageImages.doc = doc
        pageImages.documents.push(doc)
        pageImages.statuses.clear()
      },
      status: (index) => pageImages.statuses.get(index) ?? 'idle',
      error: (index) => pageImages.errors.get(index) ?? null,
      renderOnce(request) {
        pageImages.onceRequests.push(request)
        return pageImages.doc ? Promise.resolve({ width: 320, height: 180, thumbOf: pageImages.doc.name }) : Promise.reject(new Error('문서 없음'))
      },
      destroy: () => void (pageImages.destroyed += 1),
    }
  }
  /** 그 페이지의 그림이 준비됐다고 알린다 */
  pageImages.ready = (index) => {
    pageImages.statuses.set(index, 'ready')
    pageImages.onUpdate({ kind: 'base', pageIndex: index })
  }

  // ── PDF ──
  const pdf = { opens: [], docs: [], signals: [], loads: 0 }
  const openPdfDocument = async (file, { signal } = {}) => {
    pdf.opens.push(file.name)
    pdf.signals.push(signal)
    if (file.gate) await file.gate.promise
    if (file.fail) throw new Error(file.fail)
    if (signal?.aborted && !file.ignoreAbort) {
      const error = new Error('취소')
      error.name = 'AbortError'
      throw error
    }
    const doc = {
      name: file.name,
      pageCount: file.pages.length,
      destroyed: false,
      pageSize: async (index) => file.pages[index],
      destroy: async () => void (doc.destroyed = true),
    }
    pdf.docs.push(doc)
    return doc
  }

  const sessionStorage = options.sessionStorage ?? makeStorage()
  const localStorage = options.localStorage ?? makeStorage()
  const cleared = { count: 0 }
  const editor = options.editorEl === undefined ? makeEditorEl() : options.editorEl
  const engine = createEngineCore({
    rootEl: { tag: 'root' },
    stageEl: { tag: 'stage' },
    mainCanvas: { tag: 'main' },
    liveCanvas: { tag: 'live' },
    overlayEl: { style: {} },
    editorEl: editor,
    store,
    ids: options.ownIds === false ? undefined : ids, // ownIds: false면 엔진이 저장소의 시계로 선 ID를 만든다
    role: options.role,
    self: options.self,
    show: options.show, // 복습 보기(role 'review')에서 보여 줄 층
    authors: options.authors, // 모둠 판(22.2)의 쓴 사람 목록
    start: options.start, // 첨삭(role 'coach')이 처음 열 자리
    deps: {
      ...(options.clock ? { setTimeout: options.clock.setTimeout, clearTimeout: options.clock.clearTimeout } : {}),
      ...(options.screen ? { screen: options.screen } : {}), // 화면 크기 (손가락으로 쓰기의 "자동")
      createRenderer: (args) => {
        renderer.args = args
        return renderer
      },
      createInput,
      createPageImages,
      loadPdfModule:
        options.loadPdfModule ??
        (async () => {
          pdf.loads += 1
          return { openPdfDocument }
        }),
      isPdfSupported: () => options.pdfSupported ?? true,
      clearStrokePaths: () => void (cleared.count += 1),
      sessionStorage,
      localStorage,
      raf,
      caf,
      maxControlPoints: options.maxControlPoints,
      measureText: options.measureText ?? fakeMeasure,
    },
  })
  if (options.stage !== null) renderer.resize(...(options.stage ?? [1620, 790]))

  const kit = {
    engine,
    store,
    calls,
    renderer,
    editor,
    input,
    handlers: input.handlers,
    pageImages,
    pdf,
    sessionStorage,
    localStorage,
    cleared,
    frames,
    flush,
    /** 쌓인 프레임 콜백을 한 번 돌린다 */
    frame() {
      for (const f of frames.splice(0)) f.fn()
    },
    /** 판 좌표(bu) → 지금 보기의 캔버스 좌표 */
    css(x, y, p = 0.5) {
      const v = input.handlers.getView()
      return { x: x * v.s + v.tx, y: y * v.s + v.ty, p, t: 0 }
    },
    names: (from = 0) => calls.slice(from).map((c) => c[0]),
    last: (name) => calls.findLast((c) => c[0] === name)?.[1],
    /** 펜을 댄다 (입력 모듈처럼: 닿아 있는 동안 isBusy가 true). 판 좌표로 넣는다 */
    down(x, y, { pointerType = 'pen', p = 0.5 } = {}) {
      input.busy = true
      return input.handlers.strokeStart({ pointerType, pointerId: 1 }, kit.css(x, y, p))
    },
    move(points, p = 0.5) {
      input.handlers.strokePoints(points.map(([x, y, pp]) => kit.css(x, y, pp ?? p)))
    },
    /** 판 좌표의 한 점을 톡 누른다 (닿고 바로 뗀다) */
    tap(x, y, opts) {
      const accepted = kit.down(x, y, opts)
      kit.up()
      return accepted
    },
    up(point = null) {
      input.handlers.strokeEnd(point ? kit.css(point[0], point[1]) : null)
      input.busy = false
    },
    cancel(reason, info) {
      input.handlers.strokeCancel(reason, info)
      input.busy = false
    },
    /** 판 좌표의 점들을 한 번에 긋는다 */
    draw(points, opts) {
      const accepted = kit.down(points[0][0], points[0][1], opts)
      if (accepted === false) {
        input.busy = false
        return false
      }
      if (points.length > 1) kit.move(points.slice(1), opts?.p)
      kit.up()
      return true
    },
    layer: (material = 'm1', page = 'p001') => store.layer({ material, page, kind: 't' }),
    /** 학생 엔진의 내 층 */
    myLayer: (material = 'm1', page = 'p001') => store.layer({ material, page, kind: 's', owner: options.self }),
    /** 지금 보기가 보여 주는 판의 사각형 (bu, 정수) */
    seen() {
      const v = input.handlers.getView()
      const st = renderer.stage
      return [-v.tx / v.s, -v.ty / v.s, st.w / v.s, st.h / v.s].map((n) => Math.round(n) || 0)
    },
  }
  return kit
}
