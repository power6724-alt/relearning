// 필기 층 저장소 — 메모리에만 두는 판 (docs/board-design.md 4.4).
//
// 3번에서 Firebase Realtime Database(RTDB)에 저장하는 저장소로 바꿔 끼운다. 그때 판서 화면 쪽 코드를
// 고치지 않아도 되도록, 조사에서 확인한 RTDB의 동작을 그대로 따른다.
//   - apply() 한 번 = update() 한 번. 여러 층에 걸쳐도 한꺼번에 반영되고, 듣는 쪽은 중간 상태를 보지 못한다.
//   - 내가 쓴 것은 apply() 안에서 바로(동기) 알려진다. Promise는 서버가 받아들였을 때 풀린다(여기서는 바로).
//   - 이미 있던 선은 subscribe()가 돌아온 "뒤에" 한 묶음으로 온다.
//   - 선 ID의 순서는 글자순(<)이다.
// 층을 가리키는 키 글자열은 이 파일 안에서만 만들고 밖으로 내보내지 않는다.

/**
 * @typedef {Object} LayerRef  층을 가리키는 값. 같은 값이면 같은 층이다
 * @property {string} material 자료 키 (예: 'm1')
 * @property {string} page     페이지 키 (예: 'p001')
 * @property {'t'|'s'|'f'|'g'} kind  t 교사 판서, s 학생, f 피드백, g 모둠
 * @property {string} [owner]  학생·모둠 키 (s, f, g 층에서)
 */
/**
 * @typedef {Object} Change  기록 한 칸, apply, 알림이 모두 이 모양이다
 * @property {Object<string, string>} add     선 ID → 글자열
 * @property {Object<string, string>} remove  선 ID → 지워지기 전의 글자열
 */
/** @typedef {{ layer: Layer, add?: Object<string, string>, remove?: Object<string, string> }} Op  apply에 넣는 한 칸 */
/**
 * @typedef {Object} Layer
 * @property {LayerRef} ref
 * @property {boolean} writable  false면 이 층에 쓰는 apply가 거절된다
 * @property {number} size
 * @property {(id: string) => boolean} has
 * @property {(id: string) => string | undefined} get
 * @property {() => Array<[string, string]>} entries  [[id, data], ...] ID순. 부를 때마다 새 배열
 * @property {(fn: (change: Change, info: { initial: boolean }) => void) => () => void} subscribe
 */
/**
 * @typedef {Object} Props  페이지에 딸린 작은 값들 (페이지 회전 등)
 * @property {{ material: string, page: string }} ref
 * @property {(key: string) => string | number | boolean | undefined} get
 * @property {(key: string, value: string | number | boolean | null | undefined) => Promise<void>} set
 * @property {() => Object<string, string | number | boolean>} all
 * @property {(fn: (key: string, value: string | number | boolean | undefined) => void) => () => void} subscribe
 *   지금 있는 값들을 subscribe()가 돌아온 뒤에 하나씩 알리고, 그 뒤로는 바뀔 때마다 알린다 (지워지면 value가 undefined)
 * @property {boolean} ready  처음 값을 받았는가 (메모리 저장소는 늘 true)
 * @property {() => Promise<void>} whenReady
 */
/** @typedef {Omit<Props, 'ref'>} Doc  수업에 딸린 작은 값 묶음 ('mats' 자료 목록, 'live' 교사의 자리·함께보기·필기 허용). Props와 같은 모양 */

const LAYER_KINDS = ['t', 's', 'f', 'g']
const NO_IDS = Object.freeze([])
const INITIAL = Object.freeze({ initial: true })
const NOT_INITIAL = Object.freeze({ initial: false })
// 한 칸에서 이보다 많은 선이 바뀌면 순서 목록을 통째로 다시 만든다 (하나씩 끼우면 선 수의 제곱만큼 느려진다)
const BULK_IDS = 32

// 글자순으로 늘어놓은 ID 목록에서 id가 들어갈 자리 (id보다 작은 것의 개수)
function lowerBound(ids, id) {
  let lo = 0
  let hi = ids.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (ids[mid] < id) lo = mid + 1
    else hi = mid
  }
  return lo
}

// 오류 문구에 값을 안전하게 넣는다
function show(value) {
  if (typeof value === 'string') return JSON.stringify(value.length > 20 ? `${value.slice(0, 20)}…` : value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null) return 'null'
  return Array.isArray(value) ? '배열' : typeof value
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

// obj[key] = value. 키가 '__proto__'여도 보통 칸으로 들어가게 한다
function setOwn(obj, key, value) {
  if (key === '__proto__') {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
  } else obj[key] = value
}

// 알림에 실어 보낼 묶음. 듣는 쪽 여럿이 같은 객체를 받으므로, 한쪽이 바꾸지 못하게 얼린다
function makeChange(add, remove) {
  return Object.freeze({ add: Object.freeze(add), remove: Object.freeze(remove) })
}

// 듣는 쪽 함수가 오류를 내도 저장소와 다른 듣는 쪽은 멈추지 않는다.
// 오류는 숨기지 않고, 하던 일이 끝난 뒤에 다시 던져서 콘솔(시험에서는 실패)에 드러나게 한다.
function rethrowLater(error) {
  queueMicrotask(() => {
    throw error
  })
}

function readPageRef(ref, what) {
  if (ref === null || typeof ref !== 'object') {
    throw new TypeError(`${what}: ref는 { material, page, … } 객체여야 합니다 (받은 값: ${show(ref)})`)
  }
  const { material, page } = ref
  if (typeof material !== 'string' || material === '') {
    throw new TypeError(`${what}: ref.material은 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${show(material)})`)
  }
  if (typeof page !== 'string' || page === '') {
    throw new TypeError(`${what}: ref.page는 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${show(page)})`)
  }
  return { material, page }
}

function readLayerRef(ref) {
  const out = readPageRef(ref, 'store.layer')
  const { kind, owner } = ref
  if (!LAYER_KINDS.includes(kind)) {
    throw new TypeError(`store.layer: ref.kind는 't', 's', 'f', 'g' 중 하나여야 합니다 (받은 값: ${show(kind)})`)
  }
  out.kind = kind
  if (owner !== undefined && owner !== null) {
    if (typeof owner !== 'string' || owner === '') {
      throw new TypeError(`store.layer: ref.owner는 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${show(owner)})`)
    }
    out.owner = owner
  }
  return out
}

// { id: data } 묶음에서 ID들을 꺼내며 검사한다. needData: 값(글자열)도 검사할 것인가
function readIds(map, what, needData) {
  if (map === undefined || map === null) return NO_IDS
  if (!isPlainObject(map)) throw new TypeError(`${what}은(는) { 선 ID: 글자열 } 객체여야 합니다 (받은 값: ${show(map)})`)
  const ids = Object.keys(map)
  for (const id of ids) {
    if (id === '') throw new TypeError(`${what}에 빈 선 ID가 있습니다`)
    if (needData) {
      const data = map[id]
      if (typeof data !== 'string' || data === '') {
        throw new TypeError(`${what}[${show(id)}]은(는) 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${show(data)})`)
      }
    }
  }
  return ids
}

const NO_CHUNKS = Object.freeze([])
const MAX_CHUNKS = 1000 // 조각 번호는 3자리다 (c000 ~ c999)
const DOC_NAMES = ['mats', 'live']
const ROLES = [undefined, 'solo', 'teacher', 'student']

// 역할에 따라 그 층에 쓸 수 있는가 (실시간 저장소·보안 규칙과 같은 규칙). 역할을 주지 않으면 늘 쓸 수 있다
function writableFor(role, self, ref) {
  if (role === 'teacher') return ref.kind === 't'
  if (role === 'student') return ref.kind === 's' && ref.owner === self
  return true
}

function destroyedError(what) {
  const error = new Error(`${what}: 이미 destroy()한 저장소입니다`)
  error.code = 'destroyed'
  return error
}

function needFunction(fn) {
  if (typeof fn !== 'function') throw new TypeError(`subscribe: 함수를 넣어야 합니다 (받은 값: ${show(fn)})`)
}

/**
 * 메모리 저장소를 만든다. 판서 화면 하나에 하나를 만들어 쓴다. 새로고침하면 내용이 사라진다.
 * 실시간 저장소(rtdbStore.js)와 같은 약속을 지킨다 (docs/board-design.md 16.5): doc·props는 늘 ready,
 * 연결은 늘 이어져 있고, 저장 대기는 늘 0이다.
 * @param {Object} [options]
 * @param {(error: unknown) => void} [options.onListenerError]
 *   듣는 쪽 함수가 낸 오류를 받을 곳 (기본: 나중에 다시 던진다)
 * @param {'solo'|'teacher'|'student'} [options.role]
 *   주면 층의 writable을 실시간 저장소와 같은 규칙으로 정한다 (교사는 't' 층, 학생은 자기 's' 층만). 안 주면 늘 true
 * @param {string} [options.self] 학생일 때 내 층의 키
 * @returns {Object} store — layer, props, apply, doc, live, connection, pending, onError, keepWarm, now, destroy,
 *   그리고 as({ role, self }): 같은 내용을 다른 역할로 보는 저장소 (엔진 시험에서 교사·학생을 한 저장소에 붙일 때)
 */
export function createMemoryStore({ onListenerError = rethrowLater, role, self } = {}) {
  // 내용은 저장소 하나에 한 벌이고, as()로 만든 모든 "보는 쪽"이 같이 쓴다
  const layerStates = new Map() // 층 키 → 층 상태
  const handleOfLayer = new WeakMap() // Layer 객체 → { state, writable, view } (apply에 넘어온 것이 이 저장소의 층인지 확인)
  const propsStates = new Map() // 페이지 키 → 값 묶음 상태
  const docStates = new Map() // 'mats' | 'live' → 값 묶음 상태
  const wet = { chunks: new Map(), shown: NO_CHUNKS, subs: new Set() } // 쓰는 중인 선의 조각 (번호 → 글자)
  // 아직 전하지 못한 알림. 듣는 쪽 하나에 알림 하나가 한 칸이고, 생긴 순서대로 전한다.
  // 듣는 쪽이 알림을 받는 도중에 apply를 또 불러도(겹쳐 부르기) 먼저 생긴 알림이 먼저 간다.
  const queue = []

  function reportListenerError(error) {
    try {
      onListenerError(error)
    } catch (handlerError) {
      rethrowLater(handlerError)
    }
  }

  // 지금 듣고 있는 쪽 모두에게 보낼 알림을 줄에 넣는다 (누구에게 보낼지는 이 순간에 정해진다)
  function enqueue(subs, a, b) {
    for (const sub of subs) if (sub.live) queue.push({ sub, a, b })
  }

  function flush() {
    while (queue.length > 0) {
      const { sub, a, b } = queue.shift()
      if (!sub.active) continue // 그 사이에 듣기를 그만뒀다
      try {
        sub.fn(a, b)
      } catch (error) {
        reportListenerError(error)
      }
    }
  }

  // replay(sub): 지금 가진 내용을 그 듣는 쪽에게 보내는 알림을 줄에 넣는다
  function addSubscriber(view, subs, fn, replay) {
    needFunction(fn)
    if (view.dead) return () => {}
    const sub = { fn, active: true, live: false }
    subs.add(sub)
    const stop = () => {
      sub.active = false
      subs.delete(sub)
      view.stops.delete(stop)
    }
    view.stops.add(stop)
    // RTDB는 이미 있던 내용을 subscribe()가 돌아온 뒤에 준다. 그래서 여기서도 바로 부르지 않는다.
    // 내용은 "전하는 순간"의 것이다. 그 전에 생긴 변화는 이 묶음에 들어 있으므로 따로 알리지 않는다.
    queueMicrotask(() => {
      if (!sub.active) return
      sub.live = true
      replay(sub)
      flush()
    })
    return stop
  }

  // ── 층 ───────────────────────────────────────────────────────────────────

  // 순서 목록(state.order)은 선 ID를 글자순으로 늘어놓은 것이다. 선이 하나둘 바뀔 때는 제자리에 끼우거나 빼서
  // 늘 맞춰 두고, 한꺼번에 많이 바뀔 때는 버렸다가(null) 다음에 필요할 때 한 번 정렬해 다시 만든다.
  function orderedIds(state) {
    // 기본 sort()는 글자열을 < 로 견준다 (RTDB의 키 순서와 같다)
    if (state.order === null) state.order = [...state.data.keys()].sort()
    return state.order
  }

  function putId(state, id, data) {
    const isNew = !state.data.has(id)
    state.data.set(id, data)
    if (!isNew || state.order === null) return
    const order = state.order
    // 새 선은 거의 언제나 맨 뒤에 온다
    if (order.length === 0 || id > order[order.length - 1]) order.push(id)
    else order.splice(lowerBound(order, id), 0, id)
  }

  function removeId(state, id) {
    state.data.delete(id)
    const order = state.order
    if (order === null) return
    if (order[order.length - 1] === id) order.pop()
    else order.splice(lowerBound(order, id), 1)
  }

  // 층의 내용 (역할과 상관없이 하나)
  function layerState(key, clean) {
    let state = layerStates.get(key)
    if (!state) {
      state = {
        ref: Object.freeze(clean),
        data: new Map(), // 선 ID → 글자열
        order: [], // ID순으로 늘어놓은 선 ID. null이면 다음에 필요할 때 다시 만든다
        subs: new Set(),
      }
      layerStates.set(key, state)
    }
    return state
  }

  // 보는 쪽 하나가 받는 Layer 객체. writable만 보는 쪽마다 다르다
  function createLayerApi(view, state, writable) {
    const api = Object.freeze({
      ref: state.ref,
      writable,
      get size() {
        return state.data.size
      },
      has: (id) => state.data.has(id),
      get: (id) => state.data.get(id),
      entries: () => orderedIds(state).map((id) => [id, state.data.get(id)]),
      subscribe: (fn) =>
        addSubscriber(view, state.subs, fn, (sub) => {
          const add = {}
          for (const id of orderedIds(state)) setOwn(add, id, state.data.get(id))
          queue.push({ sub, a: makeChange(add, {}), b: INITIAL })
        }),
    })
    handleOfLayer.set(api, { state, writable, view })
    return api
  }

  // ── 쓰기 ─────────────────────────────────────────────────────────────────

  function readOps(view, ops) {
    if (!Array.isArray(ops)) throw new TypeError(`store.apply: ops는 배열이어야 합니다 (받은 값: ${show(ops)})`)
    const steps = []
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]
      const where = `store.apply: ops[${i}]`
      if (op === null || typeof op !== 'object') {
        throw new TypeError(`${where}은(는) { layer, add, remove } 객체여야 합니다 (받은 값: ${show(op)})`)
      }
      const handle = handleOfLayer.get(op.layer)
      if (!handle || handle.view !== view) throw new TypeError(`${where}.layer는 이 저장소의 store.layer(ref)가 돌려준 층이어야 합니다`)
      steps.push({
        state: handle.state,
        writable: handle.writable,
        removeIds: readIds(op.remove, `${where}.remove`, false),
        addIds: readIds(op.add, `${where}.add`, true),
        add: op.add,
      })
    }
    return steps
  }

  // 검사를 마친 칸들을 반영하고 알린다
  function applySteps(steps) {
    // 반영. 층마다 "이번 쓰기에서 처음 건드리기 전의 값"을 적어 둔다 (없었으면 undefined)
    const touched = new Map() // 층 상태 → Map(선 ID → 전의 값)
    for (const { state, removeIds, addIds, add } of steps) {
      let before = touched.get(state)
      if (!before) {
        before = new Map()
        touched.set(state, before)
      }
      // 한꺼번에 많이 바뀌면(모두 지우기, 그 되돌리기) 순서 목록을 하나씩 고치지 않고 나중에 한 번에 다시 만든다
      if (removeIds.length + addIds.length > BULK_IDS) state.order = null
      for (const id of removeIds) {
        if (!state.data.has(id)) continue
        if (!before.has(id)) before.set(id, state.data.get(id))
        removeId(state, id)
      }
      for (const id of addIds) {
        const data = add[id]
        const current = state.data.get(id)
        if (current === data) continue
        if (!before.has(id)) before.set(id, current)
        putId(state, id, data)
      }
    }

    // 알림. 처음과 끝을 견줘 실제로 달라진 것만 담는다 (ID순)
    for (const [state, before] of touched) {
      const add = {}
      const remove = {}
      let changed = false
      for (const id of [...before.keys()].sort()) {
        const was = before.get(id)
        const now = state.data.get(id)
        if (was === now) continue
        if (was !== undefined) setOwn(remove, id, was)
        if (now !== undefined) setOwn(add, id, now)
        changed = true
      }
      if (changed) enqueue(state.subs, makeChange(add, remove), NOT_INITIAL)
    }
    flush()
  }

  // ── 작은 값 묶음: 페이지에 딸린 값(Props)과 수업에 딸린 값(Doc)이 같은 모양이다 ──

  const newBag = () => ({ values: new Map(), subs: new Set() })

  // what: 오류 문구에 쓸 이름 ('props' | 'doc'). extra: 객체에 더 넣을 칸 (Props의 ref)
  function createBagApi(view, state, what, extra) {
    const sortedKeys = () => [...state.values.keys()].sort()
    return Object.freeze({
      ...extra,
      ready: true, // 메모리 저장소는 기다릴 서버가 없다
      whenReady: () => Promise.resolve(),
      get: (key) => state.values.get(key),
      /**
       * 값을 넣는다. 값이 달라졌으면 그 자리에서 바로 알린다. undefined나 null을 넣으면 지운다.
       * @throws {TypeError} 키가 빈 글자열이거나, 값이 글자열·숫자·참/거짓이 아닐 때
       */
      set(key, value) {
        if (typeof key !== 'string' || key === '') {
          throw new TypeError(`${what}.set: 키는 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${show(key)})`)
        }
        const erase = value === undefined || value === null
        if (!erase) {
          const type = typeof value
          // 작은 값만 받는다. 객체를 받으면 넣은 쪽이 나중에 바꿔도 알 수 없고, RTDB와 동작이 달라진다
          if (!(type === 'string' || type === 'boolean' || (type === 'number' && Number.isFinite(value)))) {
            throw new TypeError(`${what}.set: 값은 글자열, 숫자, 참/거짓 중 하나여야 합니다 (키 ${show(key)}, 받은 값: ${show(value)})`)
          }
        }
        if (view.dead) return Promise.reject(destroyedError(`${what}.set`))
        if (erase) {
          if (!state.values.has(key)) return Promise.resolve()
          state.values.delete(key)
          enqueue(state.subs, key, undefined)
        } else {
          if (state.values.get(key) === value) return Promise.resolve()
          state.values.set(key, value)
          enqueue(state.subs, key, value)
        }
        flush()
        return Promise.resolve()
      },
      all() {
        const out = {}
        for (const key of sortedKeys()) setOwn(out, key, state.values.get(key))
        return out
      },
      // 지금 있는 값들을 fn(key, value)로 하나씩 다시 알려 준다 (층과 같이 subscribe()가 돌아온 뒤에)
      subscribe: (fn) =>
        addSubscriber(view, state.subs, fn, (sub) => {
          for (const key of sortedKeys()) queue.push({ sub, a: key, b: state.values.get(key) })
        }),
    })
  }

  // ── 쓰는 중인 선의 조각 (16.8) ───────────────────────────────────────────

  // 보는 쪽에 주는 조각들: c000부터 빠짐없이 이어진 것만. 첫 조각이 없으면 읽을 수 없으므로 빈 목록이다
  function shownChunks() {
    const out = []
    for (let i = 0; wet.chunks.has(i); i++) out.push(wet.chunks.get(i))
    return out.length > 0 ? Object.freeze(out) : NO_CHUNKS
  }

  function chunksChanged() {
    const next = shownChunks()
    const prev = wet.shown
    if (next.length === prev.length && next.every((text, i) => text === prev[i])) return
    wet.shown = next
    enqueue(wet.subs, next)
    flush()
  }

  // ── 보는 쪽 (역할 하나) ──────────────────────────────────────────────────

  function makeView(viewRole, viewSelf) {
    if (!ROLES.includes(viewRole)) {
      throw new TypeError(`createMemoryStore: role은 'solo', 'teacher', 'student' 중 하나여야 합니다 (받은 값: ${show(viewRole)})`)
    }
    if (viewRole === 'student' && (typeof viewSelf !== 'string' || viewSelf === '')) {
      throw new TypeError(`createMemoryStore: 학생은 self(내 층의 키)가 있어야 합니다 (받은 값: ${show(viewSelf)})`)
    }
    const view = { dead: false, stops: new Set(), layers: new Map(), props: new Map(), docs: new Map() }

    /**
     * 층을 얻는다. 같은 ref(값이 같으면 됨)에는 늘 같은 객체를 돌려준다.
     * @param {LayerRef} ref
     * @param {{ writable?: boolean }} [options] writable: 처음 만들 때 정한다 (기본: 역할을 줬으면 그 규칙, 아니면 true)
     * @returns {Layer}
     */
    function layer(ref, options) {
      const clean = readLayerRef(ref)
      const writable = options === undefined || options === null ? undefined : options.writable
      if (writable !== undefined && typeof writable !== 'boolean') {
        throw new TypeError(`store.layer: writable은 true 또는 false여야 합니다 (받은 값: ${show(writable)})`)
      }
      const key = JSON.stringify([clean.material, clean.page, clean.kind, clean.owner ?? null])
      let api = view.layers.get(key)
      if (!api) {
        const state = layerState(key, clean)
        api = createLayerApi(view, state, writable ?? writableFor(viewRole, viewSelf, state.ref))
        view.layers.set(key, api)
      } else if (writable !== undefined && writable !== api.writable) {
        // 같은 층을 한쪽에서는 쓸 수 있다고, 다른 쪽에서는 없다고 하면 어느 한쪽이 틀린 것이다
        throw new Error(`store.layer: 이 층은 이미 writable: ${api.writable}(으)로 만들어졌습니다. 나중에 바꿀 수 없습니다`)
      }
      return api
    }

    /**
     * 여러 층에 걸친 한 번의 쓰기. 모두 반영되거나 하나도 반영되지 않는다.
     * 칸 순서대로, 칸 안에서는 지우기 → 더하기로 반영한다. 없는 ID 지우기와 같은 값 더하기는 조용히 건너뛴다.
     * 알림은 이 함수 안에서 바로 간다: 층마다 한 번, 실제로 바뀐 것만. 그리기 전에 Promise를 기다리지 말 것.
     * @param {Op[]} ops
     *   remove의 값은 읽지 않는다(무엇이 있었는지 적어 두는 자리). 같은 ID가 remove와 add에 다 있으면 바꾸기다
     * @param {{ clearLive?: boolean }} [options] clearLive: 같은 쓰기에서 쓰는 중인 선의 조각도 지운다 (16.8)
     * @returns {Promise<void>} 받아들여지면 풀린다. 쓸 수 없는 층(writable: false)이 끼어 있으면
     *   아무것도 바꾸지 않고 code가 'PERMISSION_DENIED'인 오류로 거절된다
     * @throws {TypeError} ops의 모양이 틀렸을 때 (바로 던진다. 아무것도 바뀌지 않는다)
     */
    function apply(ops, options) {
      const steps = readOps(view, ops)
      if (view.dead) return Promise.reject(destroyedError('store.apply'))
      for (const { state, writable, removeIds, addIds } of steps) {
        if (!writable && (removeIds.length > 0 || addIds.length > 0)) {
          const error = new Error(`PERMISSION_DENIED: 쓸 수 없는 층입니다 (${JSON.stringify(state.ref)})`)
          error.code = 'PERMISSION_DENIED'
          return Promise.reject(error)
        }
      }
      applySteps(steps)
      if (options && options.clearLive && wet.chunks.size > 0) {
        wet.chunks.clear()
        chunksChanged()
      }
      return Promise.resolve()
    }

    /**
     * 페이지에 딸린 작은 값 묶음(페이지 회전 등)을 얻는다. 같은 자료·페이지에는 늘 같은 객체를 돌려준다.
     * @param {{ material: string, page: string }} ref 층의 ref를 그대로 넣어도 된다(자료와 페이지만 본다)
     * @returns {Props}
     */
    function props(ref) {
      const clean = readPageRef(ref, 'store.props')
      const key = JSON.stringify([clean.material, clean.page])
      let api = view.props.get(key)
      if (!api) {
        let state = propsStates.get(key)
        if (!state) {
          state = { ...newBag(), ref: Object.freeze(clean) }
          propsStates.set(key, state)
        }
        api = createBagApi(view, state, 'props', { ref: state.ref })
        view.props.set(key, api)
      }
      return api
    }

    /**
     * 수업에 딸린 작은 값 묶음을 얻는다. 'mats' = 자료 목록(자료 키 → JSON 글자열), 'live' = at·follow·allowInk·until.
     * @param {'mats'|'live'} name
     * @returns {Doc} Props와 같은 모양 (ready, whenReady, get, all, set, subscribe)
     */
    function doc(name) {
      if (!DOC_NAMES.includes(name)) throw new TypeError(`store.doc: 이름은 'mats' 또는 'live'여야 합니다 (받은 값: ${show(name)})`)
      let api = view.docs.get(name)
      if (!api) {
        let state = docStates.get(name)
        if (!state) {
          state = newBag()
          docStates.set(name, state)
        }
        api = createBagApi(view, state, 'doc', {})
        view.docs.set(name, api)
      }
      return api
    }

    // 쓰는 중인 선의 조각. 같은 저장소를 쓰는 엔진끼리 주고받는다 (교사 엔진이 내고 학생 엔진이 듣는다)
    const live = Object.freeze({
      /** 조각 하나를 낸다. index: 0부터 (c000, c001, …) */
      publish(index, text) {
        if (!Number.isInteger(index) || index < 0 || index >= MAX_CHUNKS) {
          throw new TypeError(`live.publish: 조각 번호는 0~${MAX_CHUNKS - 1}의 정수여야 합니다 (받은 값: ${show(index)})`)
        }
        if (typeof text !== 'string' || text === '') {
          throw new TypeError(`live.publish: 조각은 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${show(text)})`)
        }
        if (view.dead) return
        wet.chunks.set(index, text)
        chunksChanged()
      },
      /** 조각을 모두 지운다 (버린 선) */
      clear() {
        if (view.dead || wet.chunks.size === 0) return
        wet.chunks.clear()
        chunksChanged()
      },
      // 지금 조각이 있으면 subscribe()가 돌아온 뒤에 한 번 알리고, 그 뒤로는 바뀔 때마다 전부를 알린다 (지워지면 빈 배열)
      subscribe: (fn) =>
        addSubscriber(view, wet.subs, fn, (sub) => {
          if (wet.shown.length > 0) queue.push({ sub, a: wet.shown })
        }),
    })

    // 메모리 저장소에서는 바뀌지 않는 것들: 듣기를 받아 주기만 한다
    const never = (fn) => {
      needFunction(fn)
      return () => {}
    }

    return {
      layer,
      props,
      apply,
      doc,
      live,
      connection: Object.freeze({ connected: true, everConnected: true, subscribe: never }),
      pending: Object.freeze({ count: 0, subscribe: never }),
      onError: never,
      keepWarm() {},
      now: () => Date.now(),
      /** 이 보는 쪽의 듣기를 모두 끊는다. 그 뒤의 쓰기는 거절된다 (내용은 저장소에 남는다) */
      destroy() {
        view.dead = true
        for (const stop of [...view.stops]) stop()
      },
      /** 같은 내용을 다른 역할로 보는 저장소를 만든다 */
      as: (options = {}) => makeView(options.role, options.self),
    }
  }

  return makeView(role, self)
}
