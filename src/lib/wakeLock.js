// 화면 꺼짐 방지 (docs/board-design.md 17.6).
// 태블릿 화면이 꺼지면 서버 연결도 끊기므로 판서 화면과 학생의 기다리는 화면에서 건다.
// https 주소에서만 되고 절전 모드에서는 거절될 수 있다. 안 되면 조용히 넘어간다(없어도 수업은 된다).
// 브라우저는 화면이 가려질 때마다 이 잠금을 풀어 버리므로, 화면이 다시 보일 때 다시 건다.

let users = 0 // 화면을 켜 두라고 한 곳의 수
let lock = null // 브라우저가 내준 잠금
let asking = false

function ask() {
  if (users === 0 || asking) return
  if (lock && !lock.released) return
  lock = null
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return
  if (typeof navigator === 'undefined' || !navigator.wakeLock) return
  asking = true
  let request
  try {
    request = navigator.wakeLock.request('screen')
  } catch {
    asking = false
    return
  }
  Promise.resolve(request)
    .then((got) => {
      asking = false
      if (users === 0) return got.release() // 기다리는 사이에 모두 그만뒀다
      lock = got
      got.addEventListener('release', () => {
        if (lock === got) lock = null
      })
    })
    .catch(() => {
      asking = false
    })
}

/**
 * 화면이 저절로 꺼지지 않게 한다. 여러 곳에서 불러도 되고, 모두가 그만둘 때 풀린다.
 * @returns {() => void} 그만두기. 두 번 불러도 한 번만 센다
 */
export function keepScreenOn() {
  users++
  if (users === 1 && typeof document !== 'undefined') document.addEventListener('visibilitychange', ask)
  ask()
  let done = false
  return () => {
    if (done) return
    done = true
    users--
    if (users > 0) return
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', ask)
    const held = lock
    lock = null
    if (!held) return
    try {
      Promise.resolve(held.release()).catch(() => {})
    } catch {
      // 이미 풀린 잠금이다
    }
  }
}
