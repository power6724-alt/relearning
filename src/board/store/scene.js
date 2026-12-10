// 화면에 보이는 선 모음 (docs/board-design.md 4.5).
//
// 여러 층(반 전체 판서, 학생, 피드백 …)의 선을 하나로 합쳐 ID순으로 늘어놓는다. ID순이 곧 겹치는 순서다.
// 저장된 글자열을 Stroke로 푸는 곳은 여기 하나뿐이다. 지우개·그리기·"화면에 맞춤"은 모두 strokes()를 본다.
//
// 층이 알려 주는 것만으로 목록을 만든다(RTDB의 child_added / child_removed와 같은 방식).
// 그래서 3번에서 저장소를 바꿔 끼워도 이 파일은 그대로 쓴다.
//
// 목록 배열은 일부러 얼리지(Object.freeze) 않았다. 얼린 배열은 훑는 속도가 3~5배 느린데(선 3,000개로 재 본 값),
// 그리기와 지우개가 이 배열을 가장 자주 훑기 때문이다. 받은 쪽이 배열을 바꾸지 않는다는 약속으로 지킨다.

// 이 개수까지는 한 개씩 제자리에 끼우고(이진 탐색), 더 많으면 목록을 한 번 훑으며 합친다
const SMALL_BATCH = 16

const byStrokeId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function sortById(strokes) {
  // 층은 보통 ID순으로 알려 주므로, 이미 순서대로면 그대로 둔다
  for (let i = 1; i < strokes.length; i++) {
    if (strokes[i - 1].id > strokes[i].id) return strokes.sort(byStrokeId)
  }
  return strokes
}

// ID순 목록에서 id가 들어갈 자리 (id보다 작은 선의 개수)
function lowerBound(list, id) {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (list[mid].id < id) lo = mid + 1
    else hi = mid
  }
  return lo
}

// 옛 목록에서 gone(선 ID 모음)을 빼고 adds(ID순)를 제자리에 끼운 "새 배열"을 만든다. 옛 배열은 건드리지 않는다.
// (그리는 쪽이 배열을 통째로 붙잡아 두므로, 내용이 바뀌면 언제나 새 배열이어야 한다.)
function rebuild(old, gone, adds) {
  if (gone.size === 0) {
    if (adds.length === 0) return old
    // 새 선은 거의 언제나 맨 뒤에 온다
    if (old.length === 0 || adds[0].id > old[old.length - 1].id) return old.concat(adds)
  }
  if (gone.size + adds.length <= SMALL_BATCH) {
    const out = old.slice()
    for (const id of gone) {
      const i = lowerBound(out, id)
      if (i < out.length && out[i].id === id) out.splice(i, 1)
    }
    for (const stroke of adds) out.splice(lowerBound(out, stroke.id), 0, stroke)
    return out
  }
  const out = []
  let j = 0
  for (let i = 0; i < old.length; i++) {
    const stroke = old[i]
    if (gone.size > 0 && gone.has(stroke.id)) continue
    while (j < adds.length && adds[j].id < stroke.id) out.push(adds[j++])
    out.push(stroke)
  }
  while (j < adds.length) out.push(adds[j++])
  return out
}

// 듣는 쪽 함수가 오류를 내도 선 모음과 다른 듣는 쪽은 멈추지 않는다. 오류는 나중에 다시 던져 드러낸다.
function rethrowLater(error) {
  queueMicrotask(() => {
    throw error
  })
}

/**
 * @typedef {Object} SceneEvent  선 목록이 바뀌었다는 알림
 * @property {ReadonlyArray<object>} added    더해진 Stroke들 (ID순). reset이면 지금 보이는 선 전부
 * @property {ReadonlyArray<object>} removed  빠진 Stroke들 (ID순). reset이면 비어 있다
 * @property {boolean} reset                  목록이 통째로 바뀌었는가 (층을 바꿈, 처음 묶음이 옴)
 */

/**
 * 화면에 보이는 선 모음을 만든다.
 * @param {Object} options
 * @param {(id: string, data: string) => (object | null | undefined)} options.decode
 *   글자열 → Stroke. 읽지 못하면 null (오류를 던져도 된다). 이 모음이 다루지 않는 종류의 글자열이면 undefined
 *   (조용히 건너뛰고 skipped에 세지 않는다). 앱에서는 선 모음과 물건 모음이 같은 층을 나눠 읽는다
 * @param {(error: unknown) => void} [options.onListenerError]
 *   듣는 쪽 함수가 낸 오류를 받을 곳 (기본: 나중에 다시 던진다)
 * @returns {{
 *   setLayers: (layers: Array<object>, options?: { keep?: boolean }) => void,
 *   readonly ready: boolean,
 *   strokes: () => ReadonlyArray<object>,
 *   get: (id: string) => object | undefined,
 *   layerOf: (id: string) => object | undefined,
 *   readonly skipped: number,
 *   subscribe: (fn: (event: SceneEvent) => void) => () => void,
 *   destroy: () => void,
 * }}
 */
export function createScene({ decode, onListenerError = rethrowLater } = {}) {
  if (typeof decode !== 'function') {
    throw new TypeError('createScene: decode(id, data) 함수를 넣어야 합니다 (앱에서는 ink/stroke.js의 strokeFromData)')
  }

  let records = [] // 지금 보여 주는 층마다 하나: { layer, active, ready, ids, skipped, unsubscribe }
  let owners = new Map() // 선 ID → { stroke, record }
  let list = [] // ID순 Stroke[]. 내용이 바뀌면 새 배열로 갈아 끼운다 (있는 배열은 절대 바꾸지 않는다)
  let pending = 0 // 처음 묶음을 아직 받지 못한 층 수
  let generation = 0 // setLayers / destroy 때마다 오른다
  let destroyed = false
  const subscribers = new Set()
  // 아직 전하지 못한 알림. 듣는 쪽 하나에 알림 하나가 한 칸이고, 생긴 순서대로 전한다
  // (듣는 쪽이 알림을 받는 도중에 저장소에 또 써도 순서가 뒤바뀌지 않는다).
  const queue = []

  function reportListenerError(error) {
    try {
      onListenerError(error)
    } catch (handlerError) {
      rethrowLater(handlerError)
    }
  }

  function emit(event) {
    for (const sub of subscribers) queue.push({ sub, event })
    while (queue.length > 0) {
      const job = queue.shift()
      if (!job.sub.active) continue
      try {
        job.sub.fn(job.event)
      } catch (error) {
        reportListenerError(error)
      }
    }
  }

  function emitReset() {
    // 목록이 통째로 바뀌었으니, 아직 전하지 못한 그 앞의 알림은 버린다 (reset 하나가 지금 모습을 다 알려 준다).
    // 듣는 쪽이 알림을 받는 도중에 층을 바꿨을 때, 다른 듣는 쪽이 이미 사라진 선의 알림을 뒤늦게 받지 않게 한다.
    queue.length = 0
    emit({ added: list, removed: [], reset: true })
  }

  function tryDecode(id, data) {
    try {
      const stroke = decode(id, data)
      // undefined는 "이 모음이 다루는 글자열이 아니다"(같은 층의 물건 글자열 등): 읽지 못한 것으로 세지 않고 건너뛴다
      if (stroke === undefined) return undefined
      // ID가 다른 것을 돌려주면 순서를 지킬 수 없으므로 읽지 못한 것으로 친다
      return stroke !== null && typeof stroke === 'object' && stroke.id === id ? stroke : null
    } catch {
      return null
    }
  }

  function onLayerChange(record, change, info) {
    if (!record.active) return // 이미 보여 주지 않는 층에서 뒤늦게 온 알림
    const initial = Boolean(info && info.initial)
    const gone = new Set() // 목록에서 뺄 선 ID
    const removed = []
    const added = []

    const dropStroke = (id) => {
      const owner = owners.get(id)
      owners.delete(id)
      record.ids.delete(id)
      gone.add(id)
      removed.push(owner.stroke)
    }

    if (initial) {
      // 처음 묶음은 "이 층의 전부"다. 저장소가 묶음을 다시 보낸 경우를 위해, 이 층에서 받은 것을 먼저 걷어 낸다
      for (const id of [...record.ids]) dropStroke(id)
      record.skipped.clear()
    }
    const removeMap = (change && change.remove) || {}
    for (const id of Object.keys(removeMap)) {
      if (record.skipped.delete(id)) continue // 건너뛰었던 글자열이 지워졌다
      if (record.ids.has(id)) dropStroke(id)
    }
    const addMap = (change && change.add) || {}
    for (const id of Object.keys(addMap)) {
      const owner = owners.get(id)
      if (owner) {
        if (owner.record !== record) {
          // 같은 ID가 다른 층에 이미 있다(무작위 72비트라 사실상 없는 일). 먼저 온 것을 남기고 이것은 건너뛴다
          record.skipped.add(id)
          continue
        }
        dropStroke(id) // 같은 층에서 값이 바뀌어 왔다: 옛 것을 빼고 새로 넣는다
      }
      record.skipped.delete(id)
      const stroke = tryDecode(id, addMap[id])
      if (stroke === undefined) continue // 다른 종류의 글자열 (skipped에 넣지 않는다)
      if (!stroke) {
        record.skipped.add(id)
        continue
      }
      owners.set(id, { stroke, record })
      record.ids.add(id)
      added.push(stroke)
    }

    sortById(added)
    sortById(removed)
    list = rebuild(list, gone, added)
    if (initial && !record.ready) {
      record.ready = true
      pending -= 1
    }
    if (initial) emitReset()
    else emit({ added, removed, reset: false })
  }

  function detachAll() {
    for (const record of records) {
      record.active = false
      if (record.unsubscribe) record.unsubscribe()
    }
    records = []
    owners = new Map()
    pending = 0
    if (list.length > 0) list = []
  }

  // keep: 두 목록에 다 있는 층은 그대로 두고(다시 받지 않는다), 빠진 층의 선만 빼고(보통 알림), 새 층만 듣는다(처음 묶음이 오면 reset).
  // 모둠 판에서 쓴 사람이 늘거나 줄 때 쓴다: 고르기·편집이 다시 받는 동안 사라지지 않게
  function keepLayers(wanted) {
    const gone = new Set()
    const removed = []
    for (const record of records) {
      if (wanted.includes(record.layer)) continue
      record.active = false
      if (record.unsubscribe) record.unsubscribe()
      if (!record.ready) pending -= 1
      for (const id of record.ids) {
        removed.push(owners.get(id).stroke)
        owners.delete(id)
        gone.add(id)
      }
    }
    const kept = new Map(records.filter((record) => record.active).map((record) => [record.layer, record]))
    const fresh = []
    records = wanted.map((layer) => {
      const old = kept.get(layer)
      if (old) return old
      const record = { layer, active: true, ready: false, ids: new Set(), skipped: new Set(), unsubscribe: null }
      fresh.push(record)
      return record
    })
    pending += fresh.length
    generation += 1
    const mine = generation
    if (removed.length > 0) {
      sortById(removed)
      list = rebuild(list, gone, [])
      emit({ added: [], removed, reset: false })
    }
    for (const record of fresh) {
      const unsubscribe = record.layer.subscribe((change, info) => onLayerChange(record, change, info))
      if (record.active) record.unsubscribe = unsubscribe
      else if (typeof unsubscribe === 'function') unsubscribe()
      if (mine !== generation) return
    }
  }

  /**
   * 보여 줄 층들을 정한다. 앞의 층들은 듣기를 그만두고, 목록을 비운 뒤 새 층들을 처음부터 다시 모은다.
   * 바로 reset 알림(빈 목록)이 한 번 가고, 층마다 처음 묶음이 올 때 reset 알림이 또 간다.
   * @param {Array<object>} layers store.layer(ref)가 돌려준 층들. 빈 배열이면 비우기만 한다
   * @param {{ keep?: boolean }} [options] keep: 두 목록에 다 있는 층은 그대로 두고, 빠진 층만 빼고 새 층만 듣는다 (모둠 판의 쓴 사람)
   */
  function setLayers(layers, { keep = false } = {}) {
    if (destroyed) return
    if (!Array.isArray(layers)) throw new TypeError('scene.setLayers: 층의 배열을 넣어야 합니다')
    for (const layer of layers) {
      if (layer === null || typeof layer !== 'object' || typeof layer.subscribe !== 'function') {
        throw new TypeError('scene.setLayers: store.layer(ref)가 돌려준 층만 넣을 수 있습니다')
      }
    }
    if (keep) {
      keepLayers([...new Set(layers)])
      return
    }
    generation += 1
    const mine = generation
    detachAll()
    // 같은 층이 두 번 들어오면 한 번만 듣는다 (두 번 들으면 모든 선이 "같은 ID"로 걸러진다)
    const created = [...new Set(layers)].map((layer) => ({
      layer,
      active: true,
      ready: false,
      ids: new Set(), // 이 층에서 와서 지금 목록에 있는 선 ID
      skipped: new Set(), // 이 층에 있지만 보여 주지 못하는 선 ID (읽지 못함, 다른 층과 ID가 겹침)
      unsubscribe: null,
    }))
    records = created
    pending = created.length
    for (const record of created) {
      const unsubscribe = record.layer.subscribe((change, info) => onLayerChange(record, change, info))
      // 처음 묶음은 나중에 오는 것이 약속이지만, 바로 주는 저장소에서 듣는 쪽이 층을 또 바꿨을 때를 대비한다
      if (record.active) record.unsubscribe = unsubscribe
      else if (typeof unsubscribe === 'function') unsubscribe()
      if (mine !== generation) return
    }
    emitReset()
  }

  /**
   * 선 목록이 바뀔 때마다 부를 함수를 건다. 층의 알림 하나에 한 번, 그 알림 안에서 바로 부른다.
   * added·removed는 ID순 Stroke[] (바꾸지 말 것). reset이 true면 목록이 통째로 바뀐 것이고(층을 바꿈, 처음 묶음이 옴)
   * 그때 added는 지금 보이는 선 전부(strokes()와 같은 배열), removed는 비어 있다.
   * @param {(event: SceneEvent) => void} fn
   * @returns {() => void} 해제 함수
   */
  function subscribe(fn) {
    if (typeof fn !== 'function') throw new TypeError('scene.subscribe: 함수를 넣어야 합니다')
    if (destroyed) return () => {}
    const sub = { fn, active: true }
    subscribers.add(sub)
    return () => {
      sub.active = false
      subscribers.delete(sub)
    }
  }

  /** 층 듣기를 모두 그만두고 비운다. 그 뒤에는 아무 알림도 가지 않는다. 여러 번 불러도 된다. */
  function destroy() {
    if (destroyed) return
    destroyed = true
    generation += 1
    detachAll()
    for (const sub of subscribers) sub.active = false
    subscribers.clear()
    queue.length = 0
  }

  return {
    setLayers,
    /** 모든 층의 처음 묶음을 받았는가 (층이 하나도 없으면 true) */
    get ready() {
      return !destroyed && pending === 0
    },
    /** 지금 보이는 선들 (ID순). 내용이 바뀌기 전에는 늘 같은 배열 객체이고, 바뀌면 새 배열이다. 돌려받은 배열을 바꾸지 말 것 */
    strokes: () => list,
    get: (id) => owners.get(id)?.stroke,
    /** 그 선이 들어 있는 층 (Layer). 없으면 undefined */
    layerOf: (id) => owners.get(id)?.record.layer,
    /** 지금 보여 주는 층들에 있지만 건너뛴 글자열 수 (읽지 못함, 다른 층과 ID가 겹침) */
    get skipped() {
      let n = 0
      for (const record of records) n += record.skipped.size
      return n
    },
    subscribe,
    destroy,
  }
}
