// 학생·게스트 입장 화면들이 같이 쓰는 것: 내 번호 받기(익명 로그인), 가려진 화면의 연결 아끼기, 수업 화면 코드 미리 받기.
import { goOffline, goOnline } from 'firebase/database'
import { useEffect, useState } from 'react'
import { db } from '../../lib/firebase.js'
import { ensureSignedIn } from '../../lib/firebaseAuth.js'

const HIDDEN_MS = 60 * 1000 // 화면이 이만큼 가려져 있으면 서버 연결을 끊는다

/**
 * 내 번호(uid)를 받는다. 로그인이 없으면 익명으로 로그인한다(이름·이메일 없이 브라우저마다 정해지는 번호).
 * @returns {{ uid: string | null, problem: string }} uid: 아직 받는 중이면 null. problem: 받지 못했을 때 보여 줄 말
 */
export function useUid() {
  const [uid, setUid] = useState(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let cancelled = false
    ensureSignedIn().then(
      (id) => !cancelled && setUid(id),
      (error) => !cancelled && setProblem(error?.message || '들어갈 준비를 하지 못했어요. 잠시 뒤 다시 시도해 주세요.'),
    )
    return () => {
      cancelled = true
    }
  }, [])
  return { uid, problem }
}

/**
 * 기다리는 화면(닫힌 화면, 입장 화면)이 1분 넘게 가려져 있으면 서버 연결을 끊고, 다시 보이면 잇는다 (docs/board-design.md 17.7).
 * 무료 한도(동시 접속 100)를 아끼려는 것이다. 수업 화면에서는 끊지 않는다(active를 false로 준다).
 * @param {boolean} active 지금 화면이 연결을 끊어도 되는 화면인가
 * @returns {void}
 */
export function useSleepWhenHidden(active) {
  useEffect(() => {
    if (!active || !db) return undefined
    let timer = 0
    let asleep = false
    const wake = () => {
      window.clearTimeout(timer)
      timer = 0
      if (!asleep) return
      asleep = false
      goOnline(db)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        wake()
      } else if (!timer && !asleep) {
        timer = window.setTimeout(() => {
          timer = 0
          asleep = true
          goOffline(db)
        }, HIDDEN_MS)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    onVisibility() // 가려진 채로 열린 화면도 센다
    // 삼성 인터넷은 가려질 때 알림을 보내지 않는다(상태만 바뀐다). 가끔 직접 묻는다
    const poll = window.setInterval(onVisibility, 5000)
    return () => {
      window.clearInterval(poll)
      document.removeEventListener('visibilitychange', onVisibility)
      wake() // 수업 화면으로 넘어가거나 화면을 떠날 때는 꼭 이어 둔다
    }
  }, [active])
}

/**
 * 수업 화면(판서 화면) 코드를 미리 내려받는다. 수업이 열리는 순간 기다리지 않게, 기다리는 화면이 뜨면 부른다.
 * 새 버전을 올린 직후라 받지 못하면, 앱 전체의 처리(src/main.jsx)가 화면을 한 번 새로 연다.
 * @returns {Promise<unknown>}
 */
export function preloadRoom() {
  return import('../live/LiveRoom.jsx').catch(() => {})
}
