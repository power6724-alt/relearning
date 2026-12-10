// 쓰는 중인 선을 조각으로 보내고(교사) 받아서 미리 보여 주기(학생) (docs/board-design.md 16.8).
//
//   보내는 쪽  0.3초 넘게 긋는 선만, 그때부터 0.2초마다 새로 "확정된 조절점"을 글자로 바꿔 조각 하나로 낸다.
//              확정된 조절점은 뒤에 바뀌지 않으므로, 조각을 차례로 이으면 완성된 선 글자열의 앞부분과 같다.
//              첫 조각 = `선ID 자료/페이지:머리+점들`, 다음 조각 = 이어지는 점들.
//   받는 쪽    조각을 이어 읽을 수 있으면 그 선을 미리 보기로 가진다(선 ID별). 같은 ID의 확정된 선이 오면 빼고,
//              조각만 사라지면 잠깐(0.5초) 더 두었다 뺀다 — 확정된 선과 조각 지우기가 따로, 순서 없이 오기 때문이다.
//
// 끊겨 있을 때 보내지 않기, 조각 번호가 빠졌을 때 거르기는 저장소(store.live)가 한다.
import { LIVE } from '../config.js'
import { StrokeEncoder, StrokeDecoder } from '../ink/codec.js'

const MAX_PRESSURE = 63 // 저장 형식의 필압 한 글자 (codec.js와 같은 값. 거기서 내보내지 않아 여기 적는다)
const HEAD = /^([-0-9A-Z_a-z]+) ([0-9A-Za-z]+\/[0-9A-Za-z]+):/
const MAX_CHUNKS = 1000 // 조각 번호는 3자리 (c000 ~ c999)

/**
 * 선 긋기 한 번(펜을 댔다 뗄 때까지) 동안 조각을 내는 장치를 켠다.
 * @param {Object} options
 * @param {{ publish: (index: number, text: string) => void }} options.live store.live
 * @param {() => boolean} options.isOnline 지금 연결되어 있는가 (끊기면 그 선은 더 보내지 않는다)
 * @param {string} options.where '자료/페이지' (예: 'm2/p003')
 * @param {() => { id: string, style: object, out: number[], n: number }} options.getPiece 지금 긋는 선 (inkSession.piece)
 * @param {(fn: () => void, ms: number) => unknown} options.setTimer
 * @param {(id: unknown) => void} options.clearTimer
 * @returns {{ stop: () => void }} stop: 펜을 뗐거나 선을 버렸다 (조각 지우기는 부른 쪽이 한다)
 */
export function startWetPublisher({ live, isOnline, where, getPiece, setTimer, clearTimer }) {
  let timer = null
  let stopped = false
  let id = '' // 보내고 있는 선
  let encoder = null
  let sent = 0 // 그 선에서 이미 보낸 조절점 수
  let index = 0 // 다음 조각 번호
  let dead = false // 이 선은 더 보내지 않는다 (도중에 끊겼다)

  function publish() {
    const piece = getPiece()
    if (!piece) return
    if (piece.id !== id) {
      // 새 선 (조절점 400개에서 나뉜 다음 선도 c000부터 다시)
      id = piece.id
      encoder = new StrokeEncoder(piece.style)
      sent = 0
      index = 0
      dead = false
    }
    if (dead) return
    if (!isOnline()) {
      dead = true
      return
    }
    if (piece.n <= sent || index >= MAX_CHUNKS) return // 새로 확정된 점이 없으면 이 차례는 건너뛴다
    const { out, style } = piece
    for (let a = sent * 3; a < piece.n * 3; a += 3) {
      encoder.add(out[a], out[a + 1], style.pressure ? Math.round(out[a + 2] * MAX_PRESSURE) : 0)
    }
    sent = piece.n
    const text = encoder.take()
    live.publish(index, index === 0 ? `${id} ${where}:${text}` : text)
    index += 1
  }

  function tick() {
    timer = null
    if (stopped) return
    try {
      publish()
    } catch {
      dead = true // 보낼 수 없는 선: 미리 보기만 없을 뿐, 완성된 선은 그대로 저장된다
    }
    timer = setTimer(tick, LIVE.everyMs)
  }
  timer = setTimer(tick, LIVE.startMs)

  return {
    stop() {
      stopped = true
      if (timer !== null) clearTimer(timer)
      timer = null
    },
  }
}

/**
 * 조각들을 이어 미리 보기 하나로 읽는다.
 * @param {ReadonlyArray<string>} chunks c000부터 이어진 조각들
 * @returns {{ id: string, where: string, shape: object } | null} 읽을 수 없으면 null. shape = { kind, color, width, dash, pressure, pts, n }
 */
export function readWetChunks(chunks) {
  if (!chunks || chunks.length === 0 || typeof chunks[0] !== 'string') return null
  const head = HEAD.exec(chunks[0])
  if (!head) return null
  const decoder = new StrokeDecoder()
  try {
    decoder.feed(chunks[0].slice(head[0].length))
    for (let i = 1; i < chunks.length; i++) decoder.feed(chunks[i])
  } catch {
    return null
  }
  const style = decoder.style
  const n = decoder.count // 끝이 점 중간에서 잘려 있어도 다 받은 점까지만 쓴다
  if (!style || n < 1) return null
  const pts = decoder.points.slice()
  for (let i = 2; i < pts.length; i += 3) pts[i] = style.pressure ? pts[i] / MAX_PRESSURE : 0.5
  return { id: head[1], where: head[2], shape: { ...style, pts, n } }
}

/**
 * 교사가 쓰는 중인 선의 미리 보기를 모으는 곳 (학생 쪽).
 * @param {Object} options
 * @param {{ subscribe: (fn: (chunks: ReadonlyArray<string>) => void) => () => void }} options.live store.live
 * @param {(id: string) => boolean} options.isCommitted 그 선이 이미 확정되어 화면에 있는가
 * @param {() => void} options.onChange 보여 줄 미리 보기가 달라졌다
 * @param {(fn: () => void, ms: number) => unknown} options.setTimer
 * @param {(id: unknown) => void} options.clearTimer
 * @returns {{ items: (where: string) => object[], has: (id: string) => boolean, committed: (strokes: ReadonlyArray<{ id: string }>) => boolean, destroy: () => void }}
 */
export function createWetViewer({ live, isCommitted, onChange, setTimer, clearTimer }) {
  const previews = new Map() // 선 ID → { where, shape, timer }
  let fed = null // 지금 조각이 가리키는 선 ID
  let destroyed = false

  function remove(id) {
    const entry = previews.get(id)
    if (!entry) return false
    if (entry.timer !== null) clearTimer(entry.timer)
    previews.delete(id)
    return true
  }

  // 조각이 사라진 선: 확정된 선이 곧 올 수 있으니 잠깐 더 둔다
  function expire(id) {
    const entry = previews.get(id)
    if (!entry || entry.timer !== null) return
    entry.timer = setTimer(() => {
      entry.timer = null
      if (destroyed || previews.get(id) !== entry) return
      previews.delete(id)
      onChange()
    }, LIVE.graceMs)
  }

  const off = live.subscribe((chunks) => {
    if (destroyed) return
    const read = readWetChunks(chunks)
    if (fed !== null && (!read || read.id !== fed)) expire(fed)
    fed = read ? read.id : null
    if (!read) return // 사라졌거나 읽을 수 없는 조각: 그리던 것은 그대로 두고 위의 기한에 맡긴다
    if (isCommitted(read.id)) {
      if (remove(read.id)) onChange()
      return
    }
    const old = previews.get(read.id)
    if (old && old.timer !== null) clearTimer(old.timer)
    previews.set(read.id, { where: read.where, shape: read.shape, timer: null })
    onChange()
  })

  return {
    /** 그 자료/페이지에 그릴 미리 보기들 [{ id, shape }] */
    items(where) {
      const list = []
      for (const [id, entry] of previews) if (entry.where === where) list.push({ id, shape: entry.shape })
      return list
    },
    has: (id) => previews.has(id),
    /** 확정된 선들이 층에 왔다: 같은 ID의 미리 보기를 뺀다. 뺀 것이 있으면 true */
    committed(strokes) {
      let changed = false
      if (previews.size > 0) for (const stroke of strokes) if (remove(stroke.id)) changed = true
      return changed
    },
    destroy() {
      destroyed = true
      off()
      for (const id of [...previews.keys()]) remove(id)
    },
  }
}
