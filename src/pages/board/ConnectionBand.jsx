import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

const BAND_AFTER_MS = 2000 // 잠깐 끊겼다 바로 붙는 것은 알리지 않는다 (design 16.7)

/**
 * 연결이 끊겼을 때 판서 영역 위쪽에 뜨는 띠 (실시간 방에서만). 한 번 연결된 뒤 2초 넘게 끊기면 보인다.
 * 판서 영역의 크기를 바꾸지 않게 위에 겹쳐 놓고, 높이를 알려 주어 도구 바로가기 막대가 그만큼 내려가게 한다.
 * @param {{ engine: object, store: object, onHeight: (px: number) => void }} props store: "저장 대기 N개"를 읽을 저장소
 */
export default function ConnectionBand({ engine, store, onHeight }) {
  const connected = useBoardState(engine, (s) => s.connected)
  const [late, setLate] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (connected !== false) return undefined
    const timer = setTimeout(() => setLate(true), BAND_AFTER_MS)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [connected])
  const subscribe = useCallback((fn) => store.pending.subscribe(fn), [store])
  const waiting = useSyncExternalStore(subscribe, () => store.pending.count)
  const shown = late && connected === false
  useLayoutEffect(() => {
    onHeight(shown && ref.current ? ref.current.offsetHeight : 0)
  })
  if (!shown) return null
  return (
    <div ref={ref} className={styles.band} role="alert" data-band="">
      연결이 끊겼어요. 쓴 것은 다시 연결되면 저장됩니다. 새로고침하지 마세요.
      {waiting > 0 && <span data-band-count=""> (저장 대기 {waiting}개)</span>}
    </div>
  )
}
