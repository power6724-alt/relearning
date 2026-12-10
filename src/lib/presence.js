// 접속 현황 (docs/board-design.md 17.6). 학생·게스트 화면이 수업에 들어가 있는 동안 자기 칸을 쓰고, 교사 패널이 읽는다.
// "화면을 벗어남(away)"을 정하는 일은 src/lib/away.js가 하고, 여기는 그 결과를 받아 적기만 한다.
import { onDisconnect, onValue, ref, remove, serverTimestamp, set } from 'firebase/database'
import { inTime, watchValue } from './rooms.js'

const FIREBASE = { onDisconnect, onValue, ref, remove, serverTimestamp, set }
// 보는 곳 "m2-p003" (자료-쪽). 규칙과 같은 모양 (rules/build.mjs의 presence v)
const VIEW_SHAPE = /^m[0-9]{1,4}-p[0-9]{3}$/

const noop = () => {}
const MEND_MS = 800 // 내 기록이 지워지거나 덮였을 때, 다시 쓰기까지 기다리는 시간
/** 옛 규칙이 v를 거절한 뒤, v를 다시 실어 보기까지의 간격 (그사이 새 규칙이 게시됐을 수 있다). 다시 연결될 때도 한 번 실어 본다 */
export const VIEW_RETRY_MS = 60000
/** 보고 있는 동안 접속 기록을 새로 쓰는 간격 (심장 박동) */
export const BEAT_MS = 4000
/** 이만큼 소식이 없으면 선생님 화면은 "화면 벗어남"으로 본다. 박동 두 번을 놓치고 조금 더 */
export const STALE_MS = 10000

/**
 * 보는 곳(자료·쪽)을 접속 기록의 v 글자열로 바꾼다 (docs/board-design.md 21.3).
 * @param {string} materialId 자료 ID ('m2')
 * @param {number} pageIndex 쪽 번호 (0부터)
 * @returns {string | null} 'm2-p003'. 모양이 맞지 않으면 null
 */
export function formatView(materialId, pageIndex) {
  if (typeof materialId !== 'string' || !Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex > 998) return null
  const text = `${materialId}-p${String(pageIndex + 1).padStart(3, '0')}`
  return VIEW_SHAPE.test(text) ? text : null
}

/**
 * 접속 기록의 v 글자열을 보는 곳으로 되돌린다.
 * @param {unknown} text 'm2-p003'
 * @returns {{ material: string, pageIndex: number } | null} 모양이 틀리면 null
 */
export function parseView(text) {
  if (typeof text !== 'string' || !VIEW_SHAPE.test(text)) return null
  const [material, page] = text.split('-')
  const pageIndex = Number(page.slice(1)) - 1
  return pageIndex >= 0 ? { material, pageIndex } : null
}

/**
 * 내 접속 기록을 쓰기 시작한다: presence/{방}/{who}/{uid} = { at, away, v? }.
 * 연결될 때마다 "끊기면 지우기"를 서버에 먼저 걸고 그다음에 쓴다(끊길 때마다 서버가 걸어 둔 것을 써 버린다).
 * v(보는 곳, 21.3)가 든 쓰기가 거절되면(규칙을 아직 게시하지 않았다) v 없이 다시 쓰고, 그 뒤로는 v를 빼고 쓴다.
 * 다만 다시 연결될 때와 1분마다 한 번은 v를 실어 본다(수업 중에 새 규칙이 게시되면 화면을 다시 열지 않아도 v가 간다).
 * @param {import('firebase/database').Database} db
 * @param {object} me
 * @param {string} me.room 방
 * @param {string} me.who 내 층의 키: 학생은 학생 키('u10805'), 게스트는 guestWho(uid)
 * @param {string} me.uid 내 번호
 * @param {object} [deps] 시험용으로 바꿔 끼울 firebase/database 함수들 ({ ref, set, onValue, onDisconnect, remove, serverTimestamp })
 * @returns {{ setAway(away: boolean): void, setView(view: string | null): void, beat(): void, stop(): Promise<void> }}
 *   setAway: 화면을 벗어났는가를 적는다. setView: 보는 곳('m2-p003', null: 모름)을 적는다.
 *   stop: 그만 쓰고 내 기록을 지운다(나갈 때 표를 지우기 전에 부른다). 오류 없이 끝난다
 */
export function startPresence(db, { room, who, uid }, deps = FIREBASE) {
  const { onDisconnect, onValue, ref, remove, serverTimestamp, set } = { ...FIREBASE, ...deps }
  const mine = ref(db, `presence/${room}/${who}/${uid}`)
  let away = false
  let view = null // 보는 곳 'm2-p003' (null: 모름)
  let viewOk = true // 옛 규칙이 v를 거절하면 false: 그 뒤로는 v 없이 쓴다 (viewRetryAt이 지나면 한 번 실어 본다)
  let viewRetryAt = 0 // 이 시각(Date.now) 뒤의 쓰기에는 v를 다시 실어 본다
  let connected = false
  let stopped = false
  let writing = 0 // 서버의 답을 기다리는 쓰기 수
  let refused = false // 쓰기가 거절됐다(표가 없어졌다, 수업이 끝났다). 다시 연결될 때까지 다시 쓰려 들지 않는다
  let viewWorked = false // v가 든 쓰기가 받아들여진 적이 있다(= 규칙이 새것이다)
  let last // 마지막으로 본 내 칸의 값 (undefined: 아직 모름)
  // 같은 브라우저의 다른 탭(같은 번호)도 이 칸을 쓴다: 그 탭이 닫히면 서버가 이 칸을 지우고, 그 탭이 가려지면 "벗어남"으로 덮어쓴다.
  // 그래서 내 칸을 듣고 있다가, 없어졌거나 내가 보고 있는데 "벗어남"으로 적혀 있으면 다시 쓴다.
  // (가려진 탭은 "보고 있음"을 덮어쓰지 않으므로 두 탭이 다투지 않는다. 학생이 보고 있는 탭이 이긴다.)
  const wrong = () => last === null || (last.away === true && !away)
  let mending = null // 다시 쓰기를 기다리는 타이머
  // 바로 다시 쓰지 않고 잠깐 기다린다. 수업이 끝나거나 자리를 잃을 때도 이 칸이 지워지는데(선생님이 지운다),
  // 그때는 곧 이 화면이 닫히며 stop()이 불린다. 기다리지 않으면 거절될 쓰기를 한 번 보내게 된다
  const check = () => {
    if (stopped || !connected || refused || writing > 0 || last === undefined || mending !== null || !wrong()) return
    mending = setTimeout(() => {
      mending = null
      if (stopped || !connected || refused || writing > 0 || !wrong()) return
      write()
    }, MEND_MS)
  }
  // 거절되면 조용히 넘어간다. 화면은 필기 듣개가 끊기는 것으로 알아챈다.
  // 거절된 쓰기는 "되돌림" 알림을 먼저 내고 그다음에 실패한다: 답을 기다리는 동안에는 다시 쓰지 않아야 끝없이 돌지 않는다
  function write() {
    writing += 1
    const withView = view !== null && (viewOk || Date.now() >= viewRetryAt)
    set(mine, withView ? { at: serverTimestamp(), away, v: view } : { at: serverTimestamp(), away }).then(
      () => {
        writing -= 1
        if (withView) {
          viewWorked = true
          viewOk = true
        }
        check()
      },
      () => {
        writing -= 1
        // v가 든 쓰기가 거절됐다: 옛 규칙일 수 있다. v를 그만 보내고 v 없이 다시 쓴다(그것마저 거절되면 그때 "거절").
        // v가 든 쓰기가 한 번이라도 됐다면 규칙 탓이 아니다(표가 없어졌다, 수업이 끝났다): 다시 쓰지 않는다 — 거절될 쓰기를 한 번 더 보내지 않게
        if (withView && !viewWorked) {
          viewOk = false
          viewRetryAt = Date.now() + VIEW_RETRY_MS
          if (!stopped && connected) write()
          return
        }
        refused = true
      },
    )
  }
  const stopConnection = onValue(ref(db, '.info/connected'), (snapshot) => {
    connected = snapshot.val() === true
    if (!connected || stopped) return
    refused = false
    viewRetryAt = 0 // 옛 규칙이었다면, 다시 연결된 김에 v를 한 번 실어 본다
    onDisconnect(mine).remove().catch(noop)
    write()
  })
  // 심장 박동: 보고 있는 동안(away가 아닐 때) 4초마다 다시 쓴다. 삼성 인터넷은 탭을 떠날 때 아무 알림 없이 그 탭을 얼려서
  // (2026-12-02 갤럭시탭에서 확인) "벗어남"을 쓸 틈이 없다. 얼면 박동이 멈추고, 선생님 화면은 소식이 끊긴 것을 보고 빨간 점으로 본다(STALE_MS)
  const beatTimer = setInterval(() => {
    if (!stopped && connected && !refused && writing === 0 && !away) write()
  }, BEAT_MS)
  const stopMine = onValue(
    mine,
    (snapshot) => {
      last = snapshot.val()
      check()
    },
    noop,
  )
  return {
    /** 지금 바로 다시 쓴다 (얼었던 탭이 돌아왔을 때: 화면이 다시 보이면 부른다) */
    beat() {
      if (!stopped && connected && !refused && writing === 0) write()
    },
    setAway(value) {
      const next = value === true
      if (next === away) return
      away = next
      if (connected && !stopped) write() // 끊겨 있으면 다시 연결될 때 지금 값으로 쓴다
    },
    setView(value) {
      const next = typeof value === 'string' && VIEW_SHAPE.test(value) ? value : null
      if (next === view) return
      view = next
      // 옛 규칙이면 보낼 것이 없다(다시 실어 볼 때가 되면 박동이 실어 간다). 거절된 뒤(refused)에는 다시 연결될 때까지 쓰지 않는다
      if ((viewOk || Date.now() >= viewRetryAt) && connected && !stopped && !refused) write()
    },
    stop() {
      if (stopped) return Promise.resolve()
      stopped = true
      clearInterval(beatTimer)
      stopConnection()
      stopMine()
      if (mending !== null) clearTimeout(mending)
      mending = null
      // 서버에 걸어 둔 "끊기면 지우기"는 풀지 않는다: 이 지우기가 닿지 못해도 끊길 때 서버가 지운다.
      // (풀면 안 된다: 같은 화면이 곧바로 다시 쓰기 시작했을 때(같은 접속) 그쪽이 건 것까지 풀려, 창을 닫아도 기록이 남는다.)
      // 이 탭이 나중에 끊기며 다른 탭의 기록을 지워도, 그 탭이 위의 "다시 쓰기"로 되살린다
      return inTime(remove(mine), 5000).catch(noop)
    },
  }
}

/**
 * 방의 접속 현황을 계속 듣는다. 방의 주인만 읽을 수 있다.
 * @param {import('firebase/database').Database} db
 * @param {string} room
 * @param {(presence: { [who: string]: { [uid: string]: { at: number, away: boolean, v?: string } } }) => void} fn
 *   who: 학생 키 또는 게스트 키. 한 who 아래에 여러 uid가 있을 수 있다(밀려난 기기의 기록). 화면은 자리(holder)의 uid 것만 친다.
 *   v: 보는 곳('m2-p003'). 모양이 맞을 때만 있다(옛 화면은 쓰지 않는다)
 * @param {(error: Error) => void} [onError]
 * @returns {() => void} 해제
 */
export function watchPresence(db, room, fn, onError) {
  const shape = (value) => {
    const out = {}
    for (const [who, entries] of Object.entries(value ?? {})) {
      for (const [uid, entry] of Object.entries(entries ?? {})) {
        if (!entry || typeof entry !== 'object') continue
        out[who] ??= {}
        out[who][uid] = { at: Number(entry.at) || 0, away: entry.away === true }
        if (typeof entry.v === 'string' && VIEW_SHAPE.test(entry.v)) out[who][uid].v = entry.v
      }
    }
    return out
  }
  return watchValue(db, `presence/${room}`, shape, fn, onError)
}
