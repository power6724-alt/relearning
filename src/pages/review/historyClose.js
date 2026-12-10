// 클래스보드 위에 뜨는 창(필기 열람, 모둠 결과 격자)을 뒤로 가기로 닫는 훅 (docs/board-design.md 20.8: 한 단계씩 돌아온다).
import { useCallback, useEffect, useRef } from 'react'

const HISTORY_KEY = 'reviewViewer' // 필기 열람 창이 쌓는 기록 칸의 표시 (기본값)
const openCounts = new Map() // 기록 칸 표시 → 떠 있는 창 수 (StrictMode의 떼었다 붙이기와 진짜 닫힘을 가린다)

/**
 * 뒤로 가기로 창을 닫는다: 열 때 같은 주소의 기록을 하나 쌓고, 뒤로 가기로 그 칸에서 내려오면 닫는다.
 * [닫기]·Esc는 그 칸을 직접 물린다(뒤로 가기 한 번). 두 번 눌러도 한 번만 물린다.
 * 쌓는 칸은 지금 칸의 값을 이어받는다(수업 보드의 칸 표시가 그대로 남아, 닫으면 수업 보드로 돌아온다).
 * 모둠 결과 격자(GroupResults)도 자기 표시로 같은 방법을 쓴다: 격자 위에 필기 열람이 뜨면 칸이 둘 쌓이고 하나씩 물러난다.
 * @param {import('react').MutableRefObject<(() => void) | undefined>} closeRef 진짜로 닫는 함수
 * @param {string} [key] 기록 칸의 표시 (창 종류마다 다르게)
 * @returns {() => void} [닫기]·Esc가 부를 함수
 */
export function useHistoryClose(closeRef, key = HISTORY_KEY) {
  const closing = useRef(false)
  useEffect(() => {
    openCounts.set(key, (openCounts.get(key) ?? 0) + 1)
    if (!window.history.state?.[key]) window.history.pushState({ ...window.history.state, [key]: true }, '')
    const onPopState = () => {
      if (window.history.state?.[key] || closing.current === 'done') return
      closing.current = 'done'
      closeRef.current?.()
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      openCounts.set(key, openCounts.get(key) - 1)
      window.removeEventListener('popstate', onPopState)
      // 뒤로 가기 없이 사라졌다(화면이 통째로 바뀌었다): 남은 칸 표시만 지운다. StrictMode의 다시 붙이기면 그대로 둔다
      setTimeout(() => {
        if (openCounts.get(key) > 0 || !window.history.state?.[key]) return
        const { [key]: _mine, ...rest } = window.history.state
        window.history.replaceState(rest, '')
      }, 0)
    }
  }, [closeRef, key])
  return useCallback(() => {
    if (closing.current) return
    if (window.history.state?.[key]) {
      closing.current = 'popping'
      window.history.back() // popstate가 닫는다
      return
    }
    closing.current = 'done'
    closeRef.current?.()
  }, [closeRef, key])
}

