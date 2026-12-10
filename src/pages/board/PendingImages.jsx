import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

/** 올리는 중인 그림의 미리 보기 (오버레이 안, 판 좌표). 넣을 쪽을 보고 있을 때만 */
export default function PendingImages({ engine, pending }) {
  const material = useBoardState(engine, (s) => s.materialId)
  const pageIndex = useBoardState(engine, (s) => s.pageIndex)
  return pending
    .filter(({ spot }) => spot.material === material && spot.pageIndex === pageIndex)
    .map(({ id, url, spot, fraction }) => (
      <div key={id} className={styles.pendingImage} style={{ left: spot.x, top: spot.y, width: spot.w, height: spot.h }} data-pending-image="">
        <img src={url} alt="" />
        <span className={styles.pendingLabel} role="status">
          {fraction < 1 ? `올리는 중… ${Math.round(fraction * 100)}%` : '거의 다 됐어요…'}
        </span>
      </div>
    ))
}
