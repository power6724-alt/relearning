// 필기 층 저장소 — Firebase Realtime Database(RTDB)에 두는 판 (docs/board-design.md 16.3, 16.5).
//
// 메모리 저장소(memoryStore.js)와 같은 약속을 지킨다. 엔진은 어느 쪽인지 모르고 쓴다.
//   - 들을 자리(층·자료 목록·live·회전)마다 SDK 듣개는 한 벌이고 이 저장소가 가진다. 값은 표(Map)에 모은다.
//   - 내가 쓴 것은 SDK가 update() 안에서 바로 이벤트로 돌려준다. apply()가 돌아오기 전에 층마다 한 번 알린다.
//   - 남이 쓴 것은 마이크로태스크로 모아 층마다 한 번 알린다.
//   - 서버가 쓰기를 거절하면 SDK가 값을 되돌리는 이벤트를 낸다. 그 반대 알림을 보낸 뒤에 Promise가 거절된다.
// 경로 글자열은 이 파일 안에서만 만든다. 보안 규칙(database.rules.json)과 짝이 맞아야 한다.
import { onChildAdded, onChildChanged, onChildRemoved, onDisconnect, onValue, ref as dbRef, remove, set, update } from 'firebase/database'

/** @typedef {import('./memoryStore.js').LayerRef} LayerRef */
/** @typedef {import('./memoryStore.js').Layer} Layer */
/** @typedef {import('./memoryStore.js').Props} Props */
/** @typedef {import('./memoryStore.js').Doc} Doc */
/** @typedef {import('./memoryStore.js').Op} Op */

// 듣는 사람이 없어도 듣개를 남겨 두는 층의 수 (최근에 쓴 순서). 다시 볼 때 통째로 다시 받지 않게 한다
const KEEP_RECENT = 8
const MAX_CHUNKS = 1000 // 조각 번호는 3자리다 (c000 ~ c999)
const ROOM_PATH = /^[-0-9A-Za-z_]+(\/[-0-9A-Za-z_]+)*$/
const MAT_KEY = /^m\d{1,4}$/
const PAGE_KEY = /^p\d{3}$/
const ID_KEY = /^[-0-9A-Z_a-z]{20}$/
const PLAIN_KEY = /^[-0-9A-Za-z_]{1,128}$/ // 학생 키, 작은 값의 키: 경로에 쓸 수 없는 글자를 막는다
const CHUNK_KEY = /^c\d{3}$/
const DOCS = { mats: true, live: true }
const INITIAL = Object.freeze({ initial: true })
const NOT_INITIAL = Object.freeze({ initial: false })
const NO_IDS = Object.freeze([])
const NO_CHUNKS = Object.freeze([])

function show(value) {
  if (typeof value === 'string') return JSON.stringify(value.length > 20 ? `${value.slice(0, 20)}…` : value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null) return 'null'
  return Array.isArray(value) ? '배열' : typeof value
}

// 듣는 쪽 함수가 낸 오류는 숨기지 않고, 하던 일이 끝난 뒤에 다시 던져 콘솔에 드러나게 한다
function rethrowLater(error) {
  queueMicrotask(() => {
    throw error
  })
}

/** 듣기가 거절된 첨삭 층을 다시 들어 보기까지의 간격 (그사이 새 보안 규칙이 게시됐을 수 있다) */
export const DENIED_RETRY_MS = 30000
const isDenied = (error) => /permission.denied/i.test(`${error?.code ?? ''} ${error?.message ?? ''}`)

// 글자열·숫자·참/거짓만 값으로 친다 (누가 콘솔에서 넣은 객체는 없는 것으로 본다)
function small(value) {
  const type = typeof value
  return type === 'string' || type === 'boolean' || (type === 'number' && Number.isFinite(value)) ? value : undefined
}

function makeChange(add, remove) {
  return Object.freeze({ add: Object.freeze(add), remove: Object.freeze(remove) })
}

function destroyedError(what) {
  return Object.assign(new Error(`${what}: 이미 destroy()한 저장소입니다`), { code: 'destroyed' })
}

function needFunction(fn) {
  if (typeof fn !== 'function') throw new TypeError(`subscribe: 함수를 넣어야 합니다 (받은 값: ${show(fn)})`)
}

function readPageRef(ref, what) {
  if (ref === null || typeof ref !== 'object') throw new TypeError(`${what}: ref는 { material, page, … } 객체여야 합니다 (받은 값: ${show(ref)})`)
  const { material, page } = ref
  if (typeof material !== 'string' || !MAT_KEY.test(material)) {
    throw new TypeError(`${what}: ref.material은 'm' + 숫자 1~4자리여야 합니다 (받은 값: ${show(material)})`)
  }
  if (typeof page !== 'string' || !PAGE_KEY.test(page)) {
    throw new TypeError(`${what}: ref.page는 'p' + 숫자 3자리여야 합니다 (받은 값: ${show(page)})`)
  }
  return { material, page }
}

// 작은 값(Doc, Props)의 키와 값을 검사한다. 돌려주는 값: 지우기면 undefined, 아니면 그 값
function readSmall(what, key, value) {
  if (typeof key !== 'string' || !PLAIN_KEY.test(key)) {
    throw new TypeError(`${what}: 키는 영문·숫자·-·_ 로 된 글자열이어야 합니다 (받은 값: ${show(key)})`)
  }
  if (value === undefined || value === null) return undefined
  if (small(value) === undefined) {
    throw new TypeError(`${what}: 값은 글자열, 숫자, 참/거짓 중 하나여야 합니다 (키 ${show(key)}, 받은 값: ${show(value)})`)
  }
  return value
}

// { id: data } 묶음에서 ID들을 꺼내며 검사한다. needData: 값(글자열)도 검사할 것인가
function readIds(map, what, needData) {
  if (map === undefined || map === null) return NO_IDS
  const proto = typeof map === 'object' ? Object.getPrototypeOf(map) : undefined
  if (proto !== Object.prototype && proto !== null) throw new TypeError(`${what}은(는) { 선 ID: 글자열 } 객체여야 합니다 (받은 값: ${show(map)})`)
  const ids = Object.keys(map)
  for (const id of ids) {
    if (!ID_KEY.test(id)) throw new TypeError(`${what}의 선 ID는 20글자여야 합니다 (받은 값: ${show(id)})`)
    if (needData && (typeof map[id] !== 'string' || map[id] === '')) {
      throw new TypeError(`${what}[${show(id)}]은(는) 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${show(map[id])})`)
    }
  }
  return ids
}

// 함수 묶음 하나: 연결·저장 대기·오류처럼 "바뀔 때만" 알리는 것들이 쓴다
function createHub(onListenerError) {
  const fns = new Set()
  return {
    add(fn) {
      needFunction(fn)
      const entry = { fn }
      fns.add(entry)
      return () => fns.delete(entry)
    },
    emit(value) {
      for (const entry of [...fns]) {
        if (!fns.has(entry)) continue
        try {
          entry.fn(value)
        } catch (error) {
          onListenerError(error)
        }
      }
    },
    clear: () => fns.clear(),
  }
}

/**
 * 실시간 저장소를 만든다. 방 하나에 하나. 만들면 서버에 연결한다.
 * @param {Object} options
 * @param {import('firebase/database').Database} options.db
 * @param {string} options.room 방 코드 (경로의 앞부분. 5번에서 '{반}/{수업}'이 된다)
 * @param {'teacher'|'student'|'review'|'tv'|'coach'} options.role 'review'는 지난 수업 복습 보기 (20.4), 'tv'는 TV 화면 (21.2):
 *   둘 다 어떤 층도 쓸 수 없고 어디에도 쓰지 않는다 (TV는 학생처럼 수업 값·쓰는 중인 선·교사 층을 듣기만 한다).
 *   'coach'는 첨삭 (21.4): 그 학생(self)의 첨삭 층 f/{자료}/{쪽}/{self}에만 쓴다. 자료 목록·live·회전·쓰는 중인 선에는 쓰지 않는다
 * @param {string} [options.self] 내 층의 키 (학생은 꼭. 3번: uid, 4번: 'u' + 학번). 첨삭은 그 학생의 키 (꼭)
 * @param {(error: unknown) => void} [options.onListenerError] 듣는 쪽 함수가 낸 오류를 받을 곳 (기본: 나중에 다시 던진다)
 * @param {() => boolean | Promise<boolean>} [options.mayFlushHeld] 끊긴 동안 들고 있던 수업 값을 다시 연결됐을 때 보내도 되는가.
 *   false면 버린다(다른 기기가 수업을 이어 받았다: 17.5). 주지 않으면 늘 보낸다
 * @param {() => number} [options.clock] 지금 시각(ms). 시험용 (기본 Date.now)
 * @param {{ ink: string, mats: string, live: string, wet: string | null, props: string | null }} [options.scope] 읽고 쓰는 자리를 바꿔 끼운다
 *   (모둠 판 = 작은 방, 22.2. groups.js의 groupScope). 주면 층 종류는 'a'(쓴 사람 층: `${ink}/{자료}/{쪽}/{owner}`)뿐이고,
 *   wet이 null이면 쓰는 중인 선을 내지도 받지도 않으며, props가 null이면 쪽 회전이 없다(읽으면 "회전 없음", 쓰면 그 자리에서 거절).
 *   쓸 수 있는 층: 교사는 모든 'a' 층(학생 글씨를 지운다), 학생은 owner가 self인 층만, 복습·TV·첨삭은 없음
 * @returns {Object} store — layer, props, apply, doc, live, connection, pending, onError, keepWarm, now, discardHeld, destroy (16.5)
 */
export function createRtdbStore({ db, room, role, self, scope, onListenerError = rethrowLater, mayFlushHeld, clock = Date.now } = {}) {
  if (!db || typeof db !== 'object') throw new TypeError('createRtdbStore: db(Firebase Database)가 있어야 합니다')
  if (typeof room !== 'string' || !ROOM_PATH.test(room)) throw new TypeError(`createRtdbStore: room이 올바르지 않습니다 (받은 값: ${show(room)})`)
  if (role !== 'teacher' && role !== 'student' && role !== 'review' && role !== 'tv' && role !== 'coach') {
    throw new TypeError(`createRtdbStore: role은 'teacher', 'student', 'review', 'tv', 'coach' 중 하나여야 합니다 (받은 값: ${show(role)})`)
  }
  // 복습 보기·TV: 쓰는 길(apply, doc.set, props.set)을 모두 그 자리에서 거절한다
  const readOnly = role === 'review' || role === 'tv'
  const readOnlyError = (what) => Object.assign(new Error(`PERMISSION_DENIED: 보기 전용 화면에서는 쓸 수 없습니다 (${what})`), { code: 'PERMISSION_DENIED' })
  // 첨삭: 필기 층(첨삭 층) 말고는 아무 데도 쓰지 않는다 (자료 목록·live·회전)
  const docsReadOnly = readOnly || role === 'coach'
  if ((role === 'student' || role === 'coach') && (typeof self !== 'string' || !PLAIN_KEY.test(self))) {
    throw new TypeError(`createRtdbStore: 학생·첨삭은 self(그 학생 층의 키)가 있어야 합니다 (받은 값: ${show(self)})`)
  }

  const scoped = scope !== undefined && scope !== null
  if (scoped) {
    const okPath = (value, nullable) => (nullable && value === null) || (typeof value === 'string' && ROOM_PATH.test(value))
    if (typeof scope !== 'object' || !okPath(scope.ink) || !okPath(scope.mats) || !okPath(scope.live) || !okPath(scope.wet, true) || !okPath(scope.props, true)) {
      throw new TypeError(`createRtdbStore: scope는 { ink, mats, live, wet, props } 자리 글자열이어야 합니다 (받은 값: ${show(scope)})`)
    }
  }
  // 모둠 판(scope)은 방의 자리 대신 그 모둠의 자리를 읽고 쓴다. wet·props가 null이면 그 기능이 없다
  const paths = scoped
    ? { ink: scope.ink, mats: scope.mats, live: scope.live, wet: scope.wet, props: scope.props }
    : { ink: `ink/${room}`, mats: `meta/${room}/mats`, live: `live/${room}`, wet: `wet/${room}/t`, props: `ink/${room}/pr` }
  const at = (path) => dbRef(db, path)
  let dead = false

  function reportListenerError(error) {
    try {
      onListenerError(error)
    } catch (handlerError) {
      rethrowLater(handlerError)
    }
  }

  // ── 알림 줄 ──────────────────────────────────────────────────────────────
  // 아직 전하지 못한 알림. 생긴 순서대로 전한다. 듣는 쪽이 알림을 받는 도중에 apply를 또 불러도 먼저 생긴 것이 먼저 간다.
  const queue = []

  function drain() {
    while (queue.length > 0) {
      const { sub, a, b } = queue.shift()
      if (dead || !sub.active) continue
      try {
        sub.fn(a, b)
      } catch (error) {
        reportListenerError(error)
      }
    }
  }

  // 듣는 쪽 하나를 더한다. replay(sub): subscribe()가 돌아온 뒤(마이크로태스크)에 할 일
  function addSub(subs, fn, replay, onStop) {
    needFunction(fn)
    if (dead) return () => {}
    const sub = { fn, active: true, live: false, ripe: false }
    subs.add(sub)
    queueMicrotask(() => {
      if (dead || !sub.active) return
      sub.ripe = true
      replay(sub)
      drain()
    })
    return () => {
      if (!sub.active) return
      sub.active = false
      subs.delete(sub)
      if (onStop) onStop()
    }
  }

  // 자리 하나에 듣개 한 벌을 단다: 자식이 생김·바뀜·사라짐 + "처음 것을 다 받았다"(한 번짜리 값 듣개).
  // 값 이벤트는 자식 이벤트 뒤에 온다. 빈 자리도 온다. 끊겨 있으면 다시 연결될 때까지 오지 않는다.
  function watch(path, onPut, onGone, onLoaded, onCancel) {
    const node = at(path)
    const stops = []
    let over = false
    const stop = () => {
      over = true
      for (const off of stops.splice(0)) off()
    }
    // 듣기가 거절되면 듣개 넷이 저마다 알려 온다. 한 번만 전한다
    const cancel = (error) => {
      if (over) return
      stop()
      onCancel(error)
    }
    stops.push(onChildAdded(node, onPut, cancel))
    stops.push(onChildChanged(node, onPut, cancel))
    stops.push(onChildRemoved(node, onGone, cancel))
    stops.push(onValue(node, () => onLoaded(), cancel, { onlyOnce: true }))
    if (over) stop()
    return stop
  }

  // ── 연결·저장 대기·오류 ──────────────────────────────────────────────────
  let connected = false
  let everConnected = false
  let offset = 0 // 서버 시각 - 기기 시각 (연결된 뒤에야 안다)
  let pendingCount = 0
  const connectionHub = createHub(reportListenerError)
  const pendingHub = createHub(reportListenerError)
  const errorHub = createHub(reportListenerError)

  function report(where, error, extra) {
    if (dead) return
    errorHub.emit({ code: isDenied(error) ? 'denied' : 'failed', where, error, ...extra })
  }

  function bumpPending(by) {
    pendingCount += by
    if (!dead) pendingHub.emit(pendingCount)
  }

  // 서버가 받을 때까지를 "저장 대기"로 센다. 거절되면 되돌림 알림을 먼저 내보낸 뒤에 부른 쪽이 알게 한다
  function track(promise) {
    bumpPending(1)
    return promise.then(
      () => bumpPending(-1),
      (error) => {
        flushLayers()
        bumpPending(-1)
        if (isDenied(error) && !error.code) error.code = 'PERMISSION_DENIED'
        throw error
      },
    )
  }

  // 준비(처음 값을 받음)를 기다리는 것들: Doc, 자료별 회전
  function whenReady(holder) {
    if (holder.ready) return Promise.resolve()
    if (holder.failed) return Promise.reject(holder.failed)
    return new Promise((resolve, reject) => holder.waiters.push({ resolve, reject }))
  }
  function becameReady(holder) {
    holder.ready = true
    for (const waiter of holder.waiters.splice(0)) waiter.resolve()
  }
  function becameFailed(holder, error) {
    holder.failed = error
    for (const waiter of holder.waiters.splice(0)) waiter.reject(error)
  }

  // ── 층 ───────────────────────────────────────────────────────────────────
  const layers = new Map() // 'm1/p001/t' 같은 키 → 층 상태
  const stateOf = new WeakMap() // Layer 객체 → 층 상태
  const recent = [] // 듣개를 단 층들, 오래 안 쓴 것이 앞
  let warm = new Set() // keepWarm으로 받은 층들
  const dirty = new Set() // 알릴 것이 생긴 층들
  let scheduled = false
  let applying = false // update()가 도는 동안 (이때 오는 이벤트는 내 쓰기다)

  function mark(state) {
    dirty.add(state)
    if (applying || scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      flushLayers()
    })
  }

  function orderedIds(state) {
    if (state.order === null) state.order = [...state.data.keys()].sort()
    return state.order
  }

  // SDK가 알려 준 선 하나의 새 값(없어졌으면 undefined)을 표에 넣고, 알림에 쓸 "전의 값"을 적어 둔다
  function record(state, id, value) {
    const was = state.data.get(id)
    if (was === value) return
    if (!state.acc) state.acc = new Map()
    if (!state.acc.has(id)) state.acc.set(id, was)
    if (value === undefined) {
      state.data.delete(id)
      state.order = null
    } else {
      state.data.set(id, value)
      if (was === undefined && state.order !== null) {
        const order = state.order
        // 새 선은 거의 언제나 맨 뒤에 온다. 아니면 다음에 필요할 때 다시 정렬한다
        if (order.length === 0 || id > order[order.length - 1]) order.push(id)
        else state.order = null
      }
    }
    mark(state)
  }

  function fullChange(state) {
    const add = {}
    for (const id of orderedIds(state)) add[id] = state.data.get(id)
    return makeChange(add, {})
  }

  // 층 하나의 알림을 줄에 넣는다: 처음 묶음을 받은 쪽에는 달라진 것만, 아직 못 받은 쪽에는
  // (다 불러왔으면) 처음 묶음을, (아직이면) 그동안 내가 쓴 것을 보통 알림으로 준다
  function emitLayer(state) {
    const acc = state.acc
    state.acc = null
    let change = null
    if (acc) {
      const add = {}
      const remove = {}
      let changed = false
      for (const id of [...acc.keys()].sort()) {
        const was = acc.get(id)
        const now = state.data.get(id)
        if (was === now) continue
        if (was !== undefined) remove[id] = was
        if (now !== undefined) add[id] = now
        changed = true
      }
      if (changed) change = makeChange(add, remove)
    }
    let full = null
    for (const sub of state.subs) {
      if (sub.live) {
        if (change) queue.push({ sub, a: change, b: NOT_INITIAL })
      } else if (state.loaded) {
        // subscribe()가 돌아오기 전에는 주지 않는다 (그 듣는 쪽의 마이크로태스크가 준다)
        if (!sub.ripe) continue
        sub.live = true
        full ??= fullChange(state)
        queue.push({ sub, a: full, b: INITIAL })
      } else if (change) {
        queue.push({ sub, a: change, b: NOT_INITIAL })
      }
    }
  }

  function flushLayers() {
    if (dirty.size === 0) return
    const list = [...dirty]
    dirty.clear()
    for (const state of list) emitLayer(state)
    drain()
  }

  function attach(state) {
    if (state.attached || dead) return
    state.attached = true
    if (state.denied) {
      // 거절된 첨삭 층: 서버에 다시 묻지 않고 빈 층을 "다 불러왔다"로 준다
      state.loaded = true
      mark(state)
      return
    }
    state.stop = watch(
      state.path,
      (snapshot) => {
        const value = snapshot.val()
        record(state, snapshot.key, typeof value === 'string' && value !== '' ? value : undefined)
      },
      (snapshot) => record(state, snapshot.key, undefined),
      () => {
        if (state.loaded) return
        state.loaded = true
        mark(state)
      },
      (error) => {
        if (state.ref.kind === 'f' && isDenied(error)) {
          // 첨삭 층을 읽을 수 없다(옛 보안 규칙): 빈 층으로 본다. 학생 화면이 "자리를 잃었다"로 보지 않게 오류로 알리지 않는다 (21.4).
          // 30초가 지난 뒤 누가 이 층을 다시 찾으면(subscribe·keepWarm·apply) 한 번 더 들어 본다(retryDenied)
          detach(state)
          state.denied = true
          state.deniedAt = clock()
          attach(state)
          return
        }
        // 듣기가 거절됐다. 이 층은 처음 묶음을 받지 못한 채 남고, 다음 subscribe 때 다시 단다
        detach(state)
        report('layer', error, { ref: state.ref })
      },
    )
  }

  // 거절된 첨삭 층을 다시 들어 볼 때가 됐으면(30초, force면 바로) 빈 층 표시를 거두고 진짜 듣개를 달 수 있게 한다.
  // 듣는 쪽은 처음 묶음을 다시 받는다(되면 진짜 내용, 또 거절되면 빈 층). 옛 규칙에서도 쪽마다 30초에 한 번만 묻는다
  function retryDenied(state, force = false) {
    if (!state.denied || dead) return
    if (!force && clock() - state.deniedAt < DENIED_RETRY_MS) return
    state.denied = false
    state.attached = false
    state.loaded = false
    for (const sub of state.subs) sub.live = false
  }

  function detach(state) {
    if (state.stop) state.stop()
    state.stop = null
    state.attached = false
    state.loaded = false
    state.data.clear()
    state.order = []
    state.acc = null
    for (const sub of state.subs) sub.live = false
  }

  function touch(state) {
    const index = recent.indexOf(state)
    if (index >= 0) recent.splice(index, 1)
    recent.push(state)
  }

  // 듣는 사람도 없고 keepWarm에도 없는 층은 최근 것 KEEP_RECENT개만 남기고 듣개를 뗀다 (뗀 층의 표는 비운다)
  function trim() {
    let spare = 0
    for (let i = recent.length - 1; i >= 0; i--) {
      const state = recent[i]
      if (state.attached && (state.subs.size > 0 || warm.has(state))) continue
      if (state.attached && ++spare <= KEEP_RECENT) continue
      if (state.attached) detach(state)
      recent.splice(i, 1)
    }
  }

  /**
   * 층을 얻는다. 같은 ref(값이 같으면 됨)에는 늘 같은 객체를 돌려준다.
   * writable: 교사는 't' 층, 학생은 owner가 self인 's' 층, 첨삭은 owner가 self인 'f' 층만 true.
   * scope를 준 저장소(모둠 판)에서는 종류가 'a'(쓴 사람 층)뿐이다: 교사는 모든 'a' 층, 학생은 owner가 self인 층만 true.
   * 'f'(첨삭 층) 듣기가 거절되면(보안 규칙을 아직 새로 게시하지 않음) 빈 층으로 보고 오류로 알리지 않는다.
   * 30초가 지난 뒤 다시 subscribe·keepWarm·apply하면 한 번 더 들어 본다. 그 층에 쓴 것이 서버에 받아들여지면 바로 다시 듣는다.
   * 듣개를 떼어 둔 층(아무도 듣지 않는 오래된 층)의 size·get·entries는 비어 있다.
   * @param {LayerRef} ref kind는 't', 's', 'f' (scope가 있으면 'a'). 't' 말고는 owner가 있어야 한다
   * @returns {Layer}
   */
  function layer(ref) {
    const { material, page } = readPageRef(ref, 'store.layer')
    const { kind, owner } = ref
    if (scoped ? kind !== 'a' : kind !== 't' && kind !== 's' && kind !== 'f') {
      throw new TypeError(`store.layer: ref.kind는 ${scoped ? "'a'" : "'t', 's', 'f' 중 하나"}여야 합니다 (받은 값: ${show(kind)})`)
    }
    if (kind !== 't' && (typeof owner !== 'string' || !PLAIN_KEY.test(owner))) {
      throw new TypeError(`store.layer: 학생 층·첨삭 층·쓴 사람 층은 ref.owner가 있어야 합니다 (받은 값: ${show(owner)})`)
    }
    // 쓴 사람 층(모둠 판)은 종류 글자 없이 ${scope.ink}/{자료}/{쪽}/{쓴 사람}
    const tail = kind === 't' ? `t/${material}/${page}` : kind === 'a' ? `${material}/${page}/${owner}` : `${kind}/${material}/${page}/${owner}`
    let state = layers.get(tail)
    if (state) return state.api
    const clean = Object.freeze(kind === 't' ? { material, page, kind } : { material, page, kind, owner })
    state = {
      ref: clean,
      path: `${paths.ink}/${tail}`,
      writable: scoped
        ? role === 'teacher' || (role === 'student' && owner === self)
        : role === 'teacher' ? kind === 't' : role === 'student' ? kind === 's' && owner === self : role === 'coach' && kind === 'f' && owner === self,
      denied: false, // 첨삭 층 듣기가 거절됐다 (빈 층으로 본다. deniedAt부터 30초 뒤에 다시 들어 본다)
      deniedAt: 0,
      data: new Map(), // 선 ID → 글자열
      order: [], // ID순. null이면 다음에 필요할 때 다시 만든다
      acc: null, // 지난 알림 뒤로 바뀐 선 ID → 그 전의 값
      subs: new Set(),
      attached: false,
      loaded: false, // 처음 묶음을 다 받았는가
      stop: null,
      api: null,
    }
    state.api = Object.freeze({
      ref: clean,
      writable: state.writable,
      get size() {
        return state.data.size
      },
      has: (id) => state.data.has(id),
      get: (id) => state.data.get(id),
      entries: () => orderedIds(state).map((id) => [id, state.data.get(id)]),
      subscribe(fn) {
        const stop = addSub(
          state.subs,
          fn,
          (sub) => {
            // 그 사이에 모인 남의 변화가 있으면 먼저 내보낸다 (처음 묶음에 든 것을 또 알리지 않게)
            flushLayers()
            if (sub.live) return
            if (!state.loaded) {
              // 아직 처음 묶음을 받지 못한 층(끊긴 동안 연 페이지)에도 내가 쓴 것은 표에 있다.
              // 그 페이지를 떠났다 돌아온 듣는 쪽에게 그것을 보통 알림으로 알려 준다 (안 그러면 방금 쓴 필기가 화면에서 사라진다).
              // 나중에 처음 묶음이 오면 전부가 다시 담겨 온다
              if (state.data.size > 0) queue.push({ sub, a: fullChange(state), b: NOT_INITIAL })
              return
            }
            sub.live = true
            queue.push({ sub, a: fullChange(state), b: INITIAL })
          },
          trim,
        )
        if (!dead) {
          touch(state)
          retryDenied(state)
          attach(state) // SDK가 이미 가진 내용이면 여기서 바로(동기) 이벤트가 온다. 모으기만 한다
        }
        return stop
      },
    })
    layers.set(tail, state)
    stateOf.set(state.api, state)
    return state.api
  }

  /**
   * 곧 볼 층들(지금 쪽의 앞뒤)을 미리 듣게 한다. 부를 때마다 앞서 준 목록을 갈아 끼운다.
   * @param {Array<LayerRef | Layer>} refs
   */
  function keepWarm(refs) {
    if (!Array.isArray(refs)) throw new TypeError(`store.keepWarm: 층 ref의 배열이어야 합니다 (받은 값: ${show(refs)})`)
    if (dead) return
    warm = new Set(refs.map((item) => stateOf.get(item) ?? stateOf.get(layer(item))))
    for (const state of warm) {
      touch(state)
      retryDenied(state)
      attach(state)
    }
    trim()
  }

  // ── 쓰는 중인 선의 조각 (16.8). 교사가 내고 학생이 듣는다 ────────────────
  const wet = { chunks: new Map(), shown: NO_CHUNKS, subs: new Set(), stop: null, scheduled: false }
  let wetNext = 0 // 다음에 올 조각 번호
  let wetBroken = false // 이 선은 더 보내지 않는다 (끊겼거나 번호가 건너뜀)
  let wetDirty = false // 서버에 조각을 보낸 적이 있다 (지울 것이 있다)

  const wetFailed = (error) => report('wet', error)

  function wetChanged() {
    if (wet.scheduled) return
    wet.scheduled = true
    // 조각 여러 개가 한꺼번에 오면(늦게 들어온 학생) 한 번만 알린다
    queueMicrotask(() => {
      wet.scheduled = false
      // c000부터 빠짐없이 이어진 것만 준다. 첫 조각이 없으면 읽을 수 없으므로 빈 목록이다
      const next = []
      for (let i = 0; i < MAX_CHUNKS; i++) {
        const text = wet.chunks.get(`c${String(i).padStart(3, '0')}`)
        if (text === undefined) break
        next.push(text)
      }
      const prev = wet.shown
      if (next.length === prev.length && next.every((text, i) => text === prev[i])) return
      wet.shown = next.length > 0 ? Object.freeze(next) : NO_CHUNKS
      for (const sub of wet.subs) if (sub.live) queue.push({ sub, a: wet.shown })
      drain()
    })
  }

  const live = Object.freeze({
    /**
     * 조각 하나를 낸다 (교사만). 끊겨 있으면 내지 않고, 한 번 못 낸 선은 끝까지 내지 않는다.
     * @param {number} index 0부터. 0은 새 선의 첫 조각이다 (남아 있던 조각은 같이 지워진다)
     * @param {string} text
     */
    publish(index, text) {
      if (!Number.isInteger(index) || index < 0 || index >= MAX_CHUNKS) {
        throw new TypeError(`live.publish: 조각 번호는 0~${MAX_CHUNKS - 1}의 정수여야 합니다 (받은 값: ${show(index)})`)
      }
      if (typeof text !== 'string' || text === '') {
        throw new TypeError(`live.publish: 조각은 빈 글자열이 아닌 글자열이어야 합니다 (받은 값: ${show(text)})`)
      }
      if (dead || role !== 'teacher' || !paths.wet) return
      if (index === 0) wetBroken = false
      if (!connected || wetBroken || (index > 0 && index !== wetNext)) {
        wetBroken = true
        return
      }
      wetNext = index + 1
      wetDirty = true
      const write = index === 0 ? set(at(paths.wet), { c000: text }) : set(at(`${paths.wet}/c${String(index).padStart(3, '0')}`), text)
      write.catch(wetFailed)
    },
    /** 조각을 모두 지운다 (버린 선). 완성된 선은 apply(ops, { clearLive: true })로 한 번에 한다 */
    clear() {
      if (dead || role !== 'teacher' || !paths.wet) return
      wetNext = 0
      wetBroken = false
      if (!wetDirty) return
      wetDirty = false
      remove(at(paths.wet)).catch(wetFailed)
    },
    /**
     * 조각들을 듣는다. 지금 조각이 있으면 한 번 알리고, 그 뒤로는 바뀔 때마다 전부를 알린다 (지워지면 빈 배열).
     * @param {(chunks: readonly string[]) => void} fn
     * @returns {() => void}
     */
    subscribe(fn) {
      const stop = addSub(wet.subs, fn, (sub) => {
        sub.live = true
        if (wet.shown.length > 0) queue.push({ sub, a: wet.shown })
      })
      if (!dead && !wet.stop && paths.wet) {
        const put = (snapshot) => {
          const value = snapshot.val()
          if (!CHUNK_KEY.test(snapshot.key) || typeof value !== 'string') return
          wet.chunks.set(snapshot.key, value)
          wetChanged()
        }
        const gone = (snapshot) => {
          if (wet.chunks.delete(snapshot.key)) wetChanged()
        }
        wet.stop = watch(paths.wet, put, gone, () => {}, (error) => {
          wet.stop = null
          wet.chunks.clear()
          report('wet', error)
        })
      }
      return stop
    },
  })

  // ── 쓰기 ─────────────────────────────────────────────────────────────────

  function readOps(ops) {
    if (!Array.isArray(ops)) throw new TypeError(`store.apply: ops는 배열이어야 합니다 (받은 값: ${show(ops)})`)
    const steps = []
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]
      const where = `store.apply: ops[${i}]`
      if (op === null || typeof op !== 'object') {
        throw new TypeError(`${where}은(는) { layer, add, remove } 객체여야 합니다 (받은 값: ${show(op)})`)
      }
      const state = stateOf.get(op.layer)
      if (!state) throw new TypeError(`${where}.layer는 이 저장소의 store.layer(ref)가 돌려준 층이어야 합니다`)
      steps.push({
        state,
        removeIds: readIds(op.remove, `${where}.remove`, false),
        addIds: readIds(op.add, `${where}.add`, true),
        add: op.add,
      })
    }
    return steps
  }

  /**
   * 여러 층에 걸친 한 번의 쓰기 = update() 한 번. 서버와 쓴 사람에게는 모두 반영되거나 하나도 반영되지 않는다.
   * 칸 순서대로, 칸 안에서는 지우기 → 더하기. 알림은 이 함수 안에서 바로 간다: 층마다 한 번, 실제로 바뀐 것만.
   * 처음 묶음을 받기 전의 층에도 쓸 수 있다 (끊겨 있어도 된다. 다시 연결되면 보낸다).
   * @param {Op[]} ops
   * @param {{ clearLive?: boolean }} [options] clearLive: 같은 쓰기에서 쓰는 중인 선의 조각도 지운다 (교사만)
   * @returns {Promise<void>} 서버가 받으면 풀린다. 거절되면 되돌리는 알림이 먼저 가고 code 'PERMISSION_DENIED'로 거절된다.
   *   쓸 수 없는 층(writable: false)이 끼어 있으면 서버에 보내지 않고 바로 거절된다
   * @throws {TypeError} ops의 모양이 틀렸을 때 (아무것도 바뀌지 않는다)
   */
  function apply(ops, options) {
    const steps = readOps(ops)
    if (dead) return Promise.reject(destroyedError('store.apply'))
    if (readOnly) return Promise.reject(readOnlyError('store.apply'))
    for (const { state, removeIds, addIds } of steps) {
      if (!state.writable && (removeIds.length > 0 || addIds.length > 0)) {
        return Promise.reject(Object.assign(new Error(`PERMISSION_DENIED: 쓸 수 없는 층입니다 (${JSON.stringify(state.ref)})`), { code: 'PERMISSION_DENIED' }))
      }
    }
    // 경로마다 마지막에 남을 값을 구한다 (뒤 칸이 앞 칸을 덮는다)
    const last = new Map() // 경로 → { state, id, value(null이면 지우기) }
    for (const { state, removeIds, addIds, add } of steps) {
      for (const id of removeIds) last.set(`${state.path}/${id}`, { state, id, value: null })
      for (const id of addIds) last.set(`${state.path}/${id}`, { state, id, value: add[id] })
    }
    const updates = {}
    const touched = new Set()
    for (const [path, { state, id, value }] of last) {
      // 다 불러온 층이면 바뀌지 않는 것(없는 ID 지우기, 같은 값 더하기)은 보내지 않는다
      if (state.loaded && (state.data.get(id) ?? null) === value) continue
      updates[path] = value
      touched.add(state)
    }
    if (options && options.clearLive && role === 'teacher' && paths.wet) {
      wetNext = 0
      wetBroken = false
      if (wetDirty) {
        wetDirty = false
        updates[paths.wet] = null
      }
    }
    if (Object.keys(updates).length === 0) return Promise.resolve()

    flushLayers() // 기다리던 남의 묶음을 먼저 내보낸다
    for (const state of touched) {
      touch(state)
      retryDenied(state)
      attach(state) // 듣개가 있어야 SDK가 내 쓰기를 이벤트로 돌려준다
    }
    let promise
    applying = true
    try {
      promise = update(at('/'), updates)
    } finally {
      applying = false
    }
    flushLayers() // 내 쓰기의 알림: 돌아가기 전에 층마다 한 번
    trim()
    // 거절된 첨삭 층에 쓴 것이 받아들여졌다 = 새 규칙이 게시됐다: 30초를 기다리지 않고 바로 다시 듣는다
    // (듣개가 없으면 방금 쓴 선이 화면에 남지 않고 되돌리기도 닿지 않는다)
    const denied = [...touched].filter((state) => state.denied)
    if (denied.length > 0) {
      promise.then(
        () => {
          for (const state of denied) {
            retryDenied(state, true)
            attach(state)
          }
        },
        () => {},
      )
    }
    return track(promise)
  }

  // ── 수업에 딸린 작은 값 묶음 (자료 목록, live) ───────────────────────────
  const docs = new Map()

  function createDoc(name) {
    const path = name === 'mats' ? paths.mats : paths.live
    // live는 끊긴 동안의 쓰기를 칸마다 마지막 값만 기억했다가 다시 연결되면 한 번에 쓴다
    // (SDK에 맡기면 끊긴 동안의 보기 변화가 하나하나 다시 재생된다)
    const coalesce = name === 'live'
    const state = { values: new Map(), subs: new Set(), ready: false, failed: null, waiters: [], held: new Map(), heldDone: null, stop: null }

    function put(key, value) {
      if (state.values.get(key) === value) return
      if (value === undefined) state.values.delete(key)
      else state.values.set(key, value)
      for (const sub of state.subs) if (sub.live) queue.push({ sub, a: key, b: value })
      drain()
    }

    function listen() {
      state.failed = null
      state.stop = watch(
        path,
        (snapshot) => {
          // 아직 보내지 못한 내 값이 있는 칸은 내 값이 이긴다
          if (!state.held.has(snapshot.key)) put(snapshot.key, small(snapshot.val()))
        },
        (snapshot) => {
          if (!state.held.has(snapshot.key)) put(snapshot.key, undefined)
        },
        () => becameReady(state),
        (error) => {
          state.stop = null
          becameFailed(state, error)
          report(`doc:${name}`, error)
        },
      )
    }

    function flushHeld() {
      if (state.held.size === 0) return
      const updates = Object.fromEntries(state.held)
      const done = state.heldDone
      state.held = new Map()
      state.heldDone = null
      try {
        update(at(path), updates).then(done.resolve, done.reject)
      } catch (error) {
        done.reject(error)
      }
    }

    // 들고 있던 값을 보내지 않고 버린다 (다른 기기가 이 수업의 진행을 가져갔다). 기다리던 쪽에는 끝났다고 알린다
    function dropHeld() {
      if (state.held.size === 0) return
      const done = state.heldDone
      state.held = new Map()
      state.heldDone = null
      done.resolve()
    }

    const api = Object.freeze({
      get ready() {
        return state.ready
      },
      whenReady: () => whenReady(state),
      get: (key) => state.values.get(key),
      all() {
        const out = {}
        for (const key of [...state.values.keys()].sort()) out[key] = state.values.get(key)
        return out
      },
      /**
       * 값을 넣는다(null이면 지운다). 내 값과 내 듣는 쪽은 그 자리에서 바뀐다.
       * @throws {Error} 처음 값을 받기 전(ready가 아님)에 부르면. 받기 전에 덮어쓰는 실수를 막는다
       */
      set(key, value) {
        const next = readSmall('doc.set', key, value)
        if (!state.ready) throw new Error(`store.doc('${name}').set: 처음 값을 받기 전에는 쓸 수 없습니다 (whenReady()를 기다릴 것)`)
        if (dead) return Promise.reject(destroyedError('doc.set'))
        if (docsReadOnly) return Promise.reject(readOnlyError('doc.set'))
        if (state.values.get(key) === next) return Promise.resolve()
        if (coalesce && !connected) {
          state.held.set(key, next ?? null)
          if (!state.heldDone) {
            const done = {}
            done.promise = track(
              new Promise((resolve, reject) => {
                done.resolve = resolve
                done.reject = reject
              }),
            )
            state.heldDone = done
          }
          const { promise } = state.heldDone
          put(key, next)
          return promise
        }
        const promise = set(at(`${path}/${key}`), next ?? null) // SDK가 이 안에서 바로 이벤트를 낸다 → put
        put(key, next)
        return track(promise)
      },
      // 지금 있는 값들을 subscribe()가 돌아온 뒤에 하나씩 알리고, 그 뒤로는 바뀔 때마다 알린다
      subscribe: (fn) =>
        addSub(state.subs, fn, (sub) => {
          sub.live = true
          for (const key of [...state.values.keys()].sort()) queue.push({ sub, a: key, b: state.values.get(key) })
        }),
    })
    listen()
    return { state, api, listen, flushHeld, dropHeld }
  }

  /**
   * 수업에 딸린 작은 값 묶음. 'mats' = 자료 목록(자료 키 → JSON 글자열), 'live' = at·follow·allowInk·until.
   * @param {'mats'|'live'} name
   * @returns {Doc}
   */
  function doc(name) {
    if (!Object.hasOwn(DOCS, name)) throw new TypeError(`store.doc: 이름은 'mats' 또는 'live'여야 합니다 (받은 값: ${show(name)})`)
    let entry = docs.get(name)
    if (!entry) {
      entry = createDoc(name)
      docs.set(name, entry)
    } else if (entry.state.failed && !dead) {
      entry.listen() // 지난번에 듣기가 거절됐으면 다시 달아 본다
    }
    return entry.api
  }

  // ── 페이지에 딸린 작은 값 (회전). 자료마다 듣개 하나 ─────────────────────
  const rotations = new Map() // 자료 키 → { ready, failed, waiters, pages: Map(페이지 키 → { values, subs, api }), stop }

  function pageOf(mat, page) {
    let entry = mat.pages.get(page)
    if (!entry) {
      entry = { values: new Map(), subs: new Set(), api: null }
      mat.pages.set(page, entry)
    }
    return entry
  }

  function putProp(entry, key, value) {
    if (entry.values.get(key) === value) return
    if (value === undefined) entry.values.delete(key)
    else entry.values.set(key, value)
    for (const sub of entry.subs) if (sub.live) queue.push({ sub, a: key, b: value })
  }

  // 페이지 하나의 값들이 통째로 온다 ({ rot: 90 }). 표와 견줘 달라진 칸만 알린다
  function putPage(mat, page, value) {
    const entry = pageOf(mat, page)
    const next = value !== null && typeof value === 'object' ? value : {}
    for (const key of [...new Set([...entry.values.keys(), ...Object.keys(next)])].sort()) putProp(entry, key, small(next[key]))
    drain()
  }

  function listenRotations(mat, material) {
    mat.failed = null
    mat.stop = watch(
      `${paths.props}/${material}`,
      (snapshot) => putPage(mat, snapshot.key, snapshot.val()),
      (snapshot) => putPage(mat, snapshot.key, null),
      () => becameReady(mat),
      (error) => {
        mat.stop = null
        becameFailed(mat, error)
        report('props', error, { ref: { material } })
      },
    )
  }

  /**
   * 페이지에 딸린 작은 값 묶음(회전). 같은 자료·페이지에는 늘 같은 객체를 돌려준다.
   * ready가 될 때까지 그 자료의 회전은 "모름"이다 (get이 undefined여도 0이라는 뜻이 아니다).
   * @param {{ material: string, page: string }} ref
   * @returns {Props}
   */
  function props(ref) {
    const { material, page } = readPageRef(ref, 'store.props')
    let mat = rotations.get(material)
    if (!mat) {
      // 쪽 회전이 없는 판(scope.props가 null): 듣지 않고 처음부터 "회전 없음"으로 준비된 것으로 본다
      mat = { ready: !paths.props, failed: null, waiters: [], pages: new Map(), stop: null }
      rotations.set(material, mat)
      if (!dead && paths.props) listenRotations(mat, material)
    } else if (mat.failed && !dead) {
      listenRotations(mat, material)
    }
    const entry = pageOf(mat, page)
    if (entry.api) return entry.api
    entry.api = Object.freeze({
      ref: Object.freeze({ material, page }),
      get ready() {
        return mat.ready
      },
      whenReady: () => whenReady(mat),
      get: (key) => entry.values.get(key),
      all() {
        const out = {}
        for (const key of [...entry.values.keys()].sort()) out[key] = entry.values.get(key)
        return out
      },
      /** 값을 넣는다(null이면 지운다). get은 그 자리에서 바뀐다 */
      set(key, value) {
        const next = readSmall('props.set', key, value)
        if (dead) return Promise.reject(destroyedError('props.set'))
        if (docsReadOnly) return Promise.reject(readOnlyError('props.set'))
        if (!paths.props) {
          return Promise.reject(Object.assign(new Error('PERMISSION_DENIED: 쪽 회전이 없는 판입니다 (props.set)'), { code: 'PERMISSION_DENIED' }))
        }
        if (mat.ready && entry.values.get(key) === next) return Promise.resolve()
        const promise = set(at(`${paths.props}/${material}/${page}/${key}`), next ?? null) // 이 안에서 바로 이벤트 → putPage
        putProp(entry, key, next)
        drain()
        return track(promise)
      },
      subscribe: (fn) =>
        addSub(entry.subs, fn, (sub) => {
          sub.live = true
          for (const key of [...entry.values.keys()].sort()) queue.push({ sub, a: key, b: entry.values.get(key) })
        }),
    })
    return entry.api
  }

  // ── 연결 상태와 서버 시각 ────────────────────────────────────────────────

  // 끊긴 동안 들고 있던 수업 값(보는 자리, 함께보기, 필기 허용)을 보낸다.
  // 같은 선생님이 다른 기기에서 수업을 이어 받았을 수 있다(design 17.5). 그때 이 값을 보내면 반 전체가 이 기기의 옛 쪽으로 튄다.
  // 그래서 보내기 전에 "아직 보내도 되는가"를 묻는다(mayFlushHeld). 물을 수 없으면(오류) 보낸다
  function sendHeld() {
    const liveDoc = docs.get('live')
    if (!liveDoc || liveDoc.state.held.size === 0) return
    if (typeof mayFlushHeld !== 'function') {
      liveDoc.flushHeld()
      return
    }
    Promise.resolve()
      .then(mayFlushHeld)
      .then(
        (ok) => (ok === false ? liveDoc.dropHeld() : liveDoc.flushHeld()),
        () => liveDoc.flushHeld(),
      )
  }

  function setConnected(value) {
    if (dead || value === connected) return
    connected = value
    if (value) {
      everConnected = true
      // 교사 기기가 끊기면 쓰던 선의 조각이 서버에 남는다. 연결될 때마다 "끊기면 지워 달라"고 맡겨 둔다
      if (role === 'teacher' && paths.wet) onDisconnect(at(paths.wet)).remove().catch(wetFailed)
      sendHeld()
    } else if (wetNext > 0) {
      wetBroken = true // 긋는 도중에 끊긴 선은 더 보내지 않는다
    }
    connectionHub.emit(connected)
  }

  const infoStops = [
    onValue(at('.info/connected'), (snapshot) => setConnected(snapshot.val() === true)),
    onValue(at('.info/serverTimeOffset'), (snapshot) => {
      const value = snapshot.val()
      if (typeof value === 'number' && Number.isFinite(value)) offset = value
    }),
  ]

  /** 듣개만 뗀다. 연결과 보내는 중인 쓰기는 건드리지 않는다. 그 뒤의 알림은 버리고, 그 뒤의 쓰기는 거절한다 */
  function destroy() {
    if (dead) return
    dead = true
    // 끊긴 동안 바꾼 수업 값(필기 허용, 함께보기, 보는 자리)은 다시 연결될 때 쓰려고 들고 있었다.
    // 저장소를 없애기 전에 SDK의 보낼 줄에 넣는다 (끊긴 동안 쓴 필기와 똑같이, 다시 연결되면 나간다).
    // 안 그러면 교사 화면에서는 잠갔는데 서버에는 가지 않은 채 남는다.
    // 보내도 되는지 물어야 하는 저장소(교사)가 끊긴 채 없어질 때는, 다시 연결되는 순간에 묻고 보낸다(그 사이 다른 기기가 이어 받았을 수 있다)
    if (typeof mayFlushHeld === 'function' && !connected && docs.get('live')?.state.held.size) {
      const stopWaiting = onValue(at('.info/connected'), (snapshot) => {
        if (snapshot.val() !== true) return
        Promise.resolve().then(() => stopWaiting()) // 듣개가 알리는 도중에 떼지 않는다
        sendHeld()
      })
    } else {
      docs.get('live')?.flushHeld()
    }
    for (const state of layers.values()) if (state.stop) state.stop()
    for (const entry of docs.values()) if (entry.state.stop) entry.state.stop()
    for (const mat of rotations.values()) if (mat.stop) mat.stop()
    if (wet.stop) wet.stop()
    for (const stop of infoStops) stop()
    queue.length = 0
    dirty.clear()
    connectionHub.clear()
    pendingHub.clear()
    errorHub.clear()
  }

  return {
    layer,
    props,
    apply,
    doc,
    live,
    connection: Object.freeze({
      get connected() {
        return connected
      },
      get everConnected() {
        return everConnected
      },
      /** 연결 상태가 바뀔 때마다 fn(connected) (처음 값은 알리지 않는다. connected를 읽을 것) */
      subscribe: (fn) => connectionHub.add(fn),
    }),
    pending: Object.freeze({
      get count() {
        return pendingCount
      },
      /** 저장 대기 수가 바뀔 때마다 fn(count) */
      subscribe: (fn) => pendingHub.add(fn),
    }),
    /** 듣기가 거절되는 등 저장소가 스스로 알릴 오류: fn({ code: 'denied' | 'failed', where, error, ref? }) */
    onError: (fn) => errorHub.add(fn),
    keepWarm,
    /** 서버 시각에 맞춘 지금 (ms). 서버와의 차이를 아직 모르면 기기 시각 */
    now: () => Date.now() + offset,
    /** 끊긴 동안 들고 있던 수업 값을 보내지 않고 버린다 (이 화면이 수업의 진행을 잃었을 때, 없애기 전에 부른다) */
    discardHeld: () => docs.get('live')?.dropHeld(),
    destroy,
  }
}
