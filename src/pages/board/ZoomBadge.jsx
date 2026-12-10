import { useEffect, useRef, useState } from 'react'
import { ZOOM } from '../../board/config.js'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

/**
 * 배율이 바뀌면 "NN%"를 잠깐(1.5초) 보여 준다. 캔버스 위라서 불투명한 상자에 담는다.
 * @param {{ engine: object, top: number }} props top: 판서 영역 위에서의 거리(px)
 */
export default function ZoomBadge({ engine, top }) {
  const zoom = useBoardState(engine, (s) => s.zoom)
  const firstSeq = useRef(zoom.seq)
  const [shown, setShown] = useState(null)
  useEffect(() => {
    if (zoom.seq === firstSeq.current) return undefined // 처음 열 때는 보여 주지 않는다
    setShown(zoom.percent)
    const timer = setTimeout(() => setShown(null), ZOOM.badgeMs)
    return () => clearTimeout(timer)
  }, [zoom.seq, zoom.percent])
  if (shown === null) return null
  return (
    <div className={styles.zoomBadge} style={{ top }} role="status" data-zoom-badge="">
      {shown}%
    </div>
  )
}
