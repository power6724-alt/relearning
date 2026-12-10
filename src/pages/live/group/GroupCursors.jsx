import { useEffect, useRef, useState } from 'react'
import { get, limitToLast, orderByKey, query, ref } from 'firebase/database'
import { GRID } from '../../../board/config.js'
import { strokeFromData } from '../../../board/ink/stroke.js'
import { isObjectData, objectFromData } from '../../../board/objects/objectCodec.js'
import { isSid } from '../../../lib/codes.js'
import { db } from '../../../lib/firebase.js'
import { watchCursors, writeCursor } from '../../../lib/groups.js'
import { numberLabel } from './useActivity.js'
import styles from './group.module.css'

// 모둠 판의 커서 이름표와 쓴 사람 이름표 (docs/board-design.md 22.6, 캡처 06-05 · 06-09 · 06-14 · 06-18).
// - 내 커서: 엔진의 onPointer를 gcur/{방}/{자료}/{모둠}/{나}에 0.25초에 한 번까지 쓴다(writeCursor). 판을 닫으면 지운다.
// - 남의 커서: 같은 자료·같은 쪽이면 점 + 이름표. 받는 쪽이 0.2초 동안 부드럽게 잇는다. 5초 동안 소식이 없으면 숨긴다. 내 것은 띄우지 않는다.
// - 쓴 사람 이름표: 남의 새 글씨가 오면(onRemoteInk) 그 자리에 이름을 3초 띄운다.
// - 항상 이름보기(선생님 화면만): 켜 둔 사람은 이 쪽에서 가장 최근에 쓴 자리에 이름표가 계속 남는다.
// - 공유 중(반 전체가 한 판): 학생은 "학생 드로잉 허용"이 켜져 있을 때만 커서를 쓰고, 화면은 선생님 커서와 지금 쓸 수 있는 사람의 커서만 띄운다
//   (반 전체가 쓰고 반 전체가 들으면 쓰기 양이 학생 수의 제곱으로 는다). 듣기는 화면마다 하나 그대로.
// 이름표는 판 위 오버레이 안에 판 단위로 놓고 scale(var(--inv))로 화면에서 같은 크기를 지킨다(SelectionBox와 같은 방법).
// 확대·이동 때 React를 다시 그리지 않도록, 이름표들은 React 밖에서 DOM을 직접 다룬다.

const STALE_MS = 5000 // 이만큼 소식이 없으면 커서를 숨긴다
const FLASH_MS = 3000 // 쓴 사람 이름표를 띄워 두는 시간
const RATE_WINDOW_S = 60 // 점검 줄: 최근 1분 동안의 횟수

const pageOf = (at) => `${at.material}/${at.pageIndex}`

/** 글씨 하나(gink의 값)의 자리: 선은 마지막 점, 물건은 왼쪽 위 (엔진의 onRemoteInk와 같다). 읽을 수 없으면 null */
function inkPoint(id, data) {
  try {
    if (isObjectData(data)) {
      const obj = objectFromData(id, data)
      return obj ? { x: obj.x, y: obj.y } : null
    }
    const stroke = strokeFromData(id, data)
    if (!stroke || !(stroke.n > 0)) return null
    return { x: stroke.pts[(stroke.n - 1) * 3] / GRID, y: stroke.pts[(stroke.n - 1) * 3 + 1] / GRID }
  } catch {
    return null
  }
}

/**
 * 이름표에 쓸 말: 학생 "8번 이름", 게스트 이름, 선생님 "{이름} 선생님".
 * @param {string} who
 * @param {(who: string) => { name: string }} names
 * @param {string} [teacherName] 선생님 이름 (커서 글자열에 실려 온 것)
 * @returns {string}
 */
function labelFor(who, names, teacherName = '') {
  if (who === 't') return teacherName ? `${teacherName} 선생님` : '선생님'
  const name = names(who)?.name ?? ''
  if (isSid(who)) {
    const no = numberLabel(who)
    return name && name !== no ? `${no} ${name}` : no
  }
  return name || '게스트'
}

/** 오버레이 안의 이름표 층 (React 밖). mount로 오버레이에 붙이고 unmount로 뗀다 */
function createTagLayer() {
  const layer = document.createElement('div')
  layer.className = styles.tagLayer
  layer.dataset.groupTags = ''
  let here = null // 내가 보는 { material, pageIndex }
  const cursors = new Map() // who → { el, tag, at, seen, shown }
  const flashes = new Map() // who → { el, timer }
  const inkAt = new Map() // '자료/쪽' → Map(who → { x, y }) 가장 최근에 쓴 자리 (항상 이름보기)
  const alwaysTags = new Map() // who → { el, tag }
  let always = new Set()
  let labelOf = (who) => who
  let allowed = () => true // 이 사람의 커서를 띄울까 (공유 중: 선생님과 지금 쓸 수 있는 사람만)
  let destroyed = true // 붙어 있지 않다
  let timer = 0

  const onHere = (at) => Boolean(here && at && at.material === here.material && at.pageIndex === here.pageIndex)
  function make(kind, who, withDot) {
    const el = document.createElement('div')
    el.className = withDot ? styles.cursor : styles.inkTag
    el.dataset[kind] = who
    if (withDot) {
      const dot = document.createElement('span')
      dot.className = styles.cursorDot
      el.append(dot)
    }
    const tag = document.createElement('span')
    tag.className = withDot ? styles.cursorTag : styles.nameTag
    el.append(tag)
    layer.append(el)
    return { el, tag }
  }
  function place(el, at) {
    el.style.left = `${at.x}px`
    el.style.top = `${at.y}px`
  }
  // 커서 하나를 지금 쪽·시간에 맞춰 보이거나 숨긴다. 다시 나타날 때는 옛 자리에서 미끄러져 오지 않게 바로 놓는다
  function show(item, now = Date.now()) {
    const visible = allowed(item.who) && onHere(item.at) && now - item.seen < STALE_MS
    if (visible && !item.shown) {
      item.el.style.transition = 'none'
      place(item.el, item.at)
      void item.el.offsetWidth // 바로 놓은 것을 먼저 그리게 한다
      item.el.style.transition = ''
    } else if (visible) {
      place(item.el, item.at)
    }
    item.el.style.display = visible ? '' : 'none'
    item.shown = visible
  }
  function drawAlways() {
    const spots = here ? inkAt.get(pageOf(here)) : null
    for (const [who, item] of alwaysTags) {
      if (always.has(who) && spots?.has(who)) continue
      item.el.remove()
      alwaysTags.delete(who)
    }
    for (const who of always) {
      const at = spots?.get(who)
      if (!at) continue
      let item = alwaysTags.get(who)
      if (!item) {
        item = make('groupAlwaysTag', who, false)
        item.el.classList.add(styles.alwaysTag)
        alwaysTags.set(who, item)
      }
      item.tag.textContent = labelOf(who)
      place(item.el, at)
    }
  }
  function dropFlash(who) {
    const item = flashes.get(who)
    if (!item) return
    clearTimeout(item.timer)
    item.el.remove()
    flashes.delete(who)
  }
  return {
    /** 오버레이에 붙인다 */
    mount(overlayEl) {
      destroyed = false
      overlayEl.append(layer)
      timer = setInterval(() => {
        const now = Date.now()
        for (const item of cursors.values()) if (item.shown) show(item, now)
      }, 1000)
    },
    /** 내가 보는 자료·쪽이 바뀌었다 */
    setHere(at) {
      if (destroyed || (here && at && here.material === at.material && here.pageIndex === at.pageIndex)) return
      here = at
      for (const item of cursors.values()) show(item)
      for (const who of [...flashes.keys()]) dropFlash(who)
      drawAlways()
    },
    /** 이름표의 말을 정하는 함수 (모둠원 이름이 늦게 오면 다시 쓴다) */
    setLabels(fn) {
      labelOf = fn
      for (const [who, item] of cursors) item.tag.textContent = labelOf(who)
      for (const [who, item] of alwaysTags) item.tag.textContent = labelOf(who)
    },
    /** 띄울 커서를 가르는 함수 (공유 중) */
    setAllowed(fn) {
      allowed = fn
      for (const item of cursors.values()) show(item)
    },
    /** 남의 커서 (null이면 지운다) */
    setCursor(who, cursor) {
      if (destroyed) return
      let item = cursors.get(who)
      if (!cursor) {
        item?.el.remove()
        cursors.delete(who)
        return
      }
      if (!item) {
        item = { ...make('groupCursor', who, true), who, at: cursor, seen: 0, shown: false }
        cursors.set(who, item)
      }
      item.at = cursor
      item.seen = Date.now()
      item.tag.textContent = labelOf(who)
      show(item)
    },
    /** 그 사람의 선생님 이름 (커서 글자열에 실려 온 것) */
    nameOf: (who) => cursors.get(who)?.at.name ?? '',
    /** 남의 새 글씨: 그 자리에 이름을 3초 띄우고, 가장 최근에 쓴 자리로 기억한다 */
    ink(who, at) {
      if (destroyed) return
      this.remember(who, at)
      if (!onHere(at)) return
      dropFlash(who)
      const item = make('groupInkTag', who, false)
      item.tag.textContent = labelOf(who)
      place(item.el, at)
      flashes.set(who, { el: item.el, timer: setTimeout(() => dropFlash(who), FLASH_MS) })
    },
    /** 그 사람이 그 쪽에 가장 최근에 쓴 자리 (onlyIfMissing: 이미 알면 그대로 둔다) */
    remember(who, at, onlyIfMissing = false) {
      const key = pageOf(at)
      let spots = inkAt.get(key)
      if (!spots) inkAt.set(key, (spots = new Map()))
      if (onlyIfMissing && spots.has(who)) return
      spots.set(who, { x: at.x, y: at.y })
      if (always.has(who) && onHere(at)) drawAlways()
    },
    /** 이 쪽에서 그 사람이 쓴 자리를 아는가 */
    knows: (who, at) => Boolean(inkAt.get(pageOf(at))?.has(who)),
    /** 항상 이름보기가 켜진 사람들 */
    setAlways(set) {
      always = new Set(set ?? [])
      drawAlways()
    },
    /** 오버레이에서 뗀다 */
    unmount() {
      destroyed = true
      clearInterval(timer)
      for (const who of [...flashes.keys()]) dropFlash(who)
      layer.remove()
    },
  }
}

/**
 * 그 사람이 그 쪽에 마지막으로 쓴 글씨의 자리 (항상 이름보기를 처음 켤 때 한 번 읽는다). 없거나 못 읽으면 null
 * @returns {Promise<{ x: number, y: number } | null>}
 */
async function lastInk(room, act, g, at, who) {
  const page = `p${String(at.pageIndex + 1).padStart(3, '0')}`
  try {
    const snapshot = await get(query(ref(db, `gink/${room}/${act}/${g}/${at.material}/${page}/${who}`), orderByKey(), limitToLast(1)))
    let found = null
    snapshot.forEach((child) => {
      found = inkPoint(child.key, child.val())
    })
    return found
  } catch {
    return null
  }
}

/**
 * 모둠 판의 커서·이름표. 판(BoardPage) 옆에 두면 판의 오버레이 안에 이름표 층을 붙인다.
 * @param {{
 *   engine: object, overlayEl: HTMLElement, room: string, act: string, g: string, me: string,
 *   names: (who: string) => { name: string }, teacherName?: string, always?: Set<string> | null, debug?: boolean,
 *   share?: boolean, shareInk?: boolean,
 * }} props
 *   me: 내 키(선생님 't'). names: 사람 키 → 이름. teacherName: 선생님 화면에서 커서 글자열에 실어 보낼 이름.
 *   always: 선생님 화면의 항상 이름보기가 켜진 사람들(학생 화면은 null). debug: ?debug=1이면 보낸·받은 횟수 줄
 *   share·shareInk: 공유 중인 판과 "학생 드로잉 허용" (학생은 허용일 때만 커서를 쓰고, 화면은 선생님과 쓸 수 있는 사람의 커서만)
 */
export default function GroupCursors({ engine, overlayEl, room, act, g, me, names, teacherName = '', always = null, debug = false, share = false, shareInk = false }) {
  const [layer] = useState(createTagLayer)
  const [here, setHere] = useState(null)
  const counts = useRef({ sent: 0, received: 0 })
  const writerSent = useRef(() => 0) // 지금 쓰는 곳이 보낸 수 (점검 줄)

  // 이름표 층을 오버레이에 붙인다 (오버레이가 바뀌면 부르는 쪽이 key로 새로 만든다)
  useEffect(() => {
    layer.mount(overlayEl)
    return () => layer.unmount()
  }, [layer, overlayEl])

  // 이름표의 말 (모둠원 이름이 바뀌면 다시 쓴다)
  useEffect(() => {
    layer.setLabels((who) => labelFor(who, names, who === 't' ? layer.nameOf('t') : ''))
  }, [layer, names])

  // 내가 보는 자료·쪽
  useEffect(() => {
    const read = () => {
      const { materialId, pageIndex } = engine.getState()
      setHere((old) => (old && old.material === materialId && old.pageIndex === pageIndex ? old : materialId ? { material: materialId, pageIndex } : null))
    }
    read()
    return engine.subscribe(read)
  }, [engine])
  useEffect(() => {
    layer.setHere(here)
  }, [layer, here])

  // 공유 중: 선생님 커서와, 학생 드로잉 허용이 켜져 있으면 모두의 커서
  useEffect(() => {
    layer.setAllowed(share ? (who) => who === 't' || shareInk : () => true)
  }, [layer, share, shareInk])

  // 내 커서를 쓴다 (판이 닫히면 지운다). 공유 중인 학생은 학생 드로잉 허용일 때만
  const publish = !share || me === 't' || shareInk
  useEffect(() => {
    if (!publish) return undefined
    const tally = counts.current
    const writer = writeCursor(db, room, act, g, me, { name: me === 't' ? teacherName : '' })
    const off = engine.onPointer((at) => writer.move(at))
    writerSent.current = () => writer.stats().sent
    return () => {
      off()
      writer.close()
      tally.sent += writer.stats().sent
      writerSent.current = () => 0
    }
  }, [engine, room, act, g, me, teacherName, publish])

  // 남의 커서를 듣는다 (이 판이 열려 있는 동안만)
  useEffect(() => {
    return watchCursors(
      db,
      room,
      act,
      g,
      (who, cursor) => {
        if (who === me) return
        counts.current.received += 1
        layer.setCursor(who, cursor)
      },
      () => {}, // 옛 보안 규칙이면 커서만 없다
    )
  }, [layer, room, act, g, me])

  // 남의 새 글씨 → 쓴 사람 이름표
  useEffect(() => {
    return engine.onRemoteInk((event) => layer.ink(event.owner, event))
  }, [engine, layer])

  // 항상 이름보기 (선생님): 켜진 사람 중 이 쪽에서 쓴 자리를 모르는 사람은 마지막 글씨를 한 번 읽어 온다
  const alwaysKey = always ? [...always].sort().join(',') : ''
  const asked = useRef(new Set())
  useEffect(() => {
    const set = new Set(alwaysKey ? alwaysKey.split(',') : [])
    layer.setAlways(set)
    if (!here) return
    for (const who of set) {
      const key = `${pageOf(here)}/${who}`
      if (layer.knows(who, here) || asked.current.has(key)) continue
      asked.current.add(key)
      lastInk(room, act, g, here, who).then((point) => {
        if (point) layer.remember(who, { ...here, ...point }, true)
      })
    }
  }, [layer, alwaysKey, here, room, act, g])

  // 점검 줄 (?debug=1): 최근 1분 동안 보낸·받은 커서 수
  const [rate, setRate] = useState(null)
  useEffect(() => {
    if (!debug) return undefined
    const history = []
    const tick = () => {
      const now = { sent: counts.current.sent + writerSent.current(), received: counts.current.received }
      history.push(now)
      if (history.length > RATE_WINDOW_S + 1) history.shift()
      const first = history[0]
      setRate({ sent: now.sent - first.sent, received: now.received - first.received, totalSent: now.sent, totalReceived: now.received })
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [debug])

  if (!debug || !rate) return null
  return (
    <p className={styles.gbDebug} data-group-debug="" data-sent={rate.totalSent} data-received={rate.totalReceived}>
      커서 보냄 {rate.sent}/분 · 받음 {rate.received}/분
    </p>
  )
}
