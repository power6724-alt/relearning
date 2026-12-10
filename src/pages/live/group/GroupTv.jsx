import { groupKey, groupNo } from '../../../lib/groups.js'
import { useElapsed } from './useActivity.js'
import { useGroupThumbs } from './useGroupThumbs.js'
import styles from './group.module.css'

// TV의 모둠 격자 (docs/board-design.md 22.5 "TV"): 모둠 활동 중에는 모둠마다 카드 하나("n모둠"과 그 모둠 판의 작은 화면)와 지난 시간.
// 교실 TV에 뜨므로 사람 이름은 띄우지 않는다. 작은 화면은 선생님 화면의 카드와 같은 그리기(useGroupThumbs)를 쓴다(수업 엔진 없이).

/**
 * TV의 모둠 격자 (진행 중).
 * @param {{ room: string, act: string, activity: object }} props act: 모둠 수업 자료의 키. activity: watchActivity의 값
 */
export function GroupTvGrid({ room, act, activity }) {
  const thumbRef = useGroupThumbs({ room, act, activity, data: null, engine: null, active: true })
  const clock = useElapsed(activity?.state === 'run' ? activity.t0 : null)
  const groups = Array.from({ length: activity?.cfg?.n ?? 0 }, (_, i) => groupKey(i + 1))
  return (
    <div className={styles.tvGrid} data-tv-group-grid={act}>
      <div className={styles.tvGridHead}>
        <span className={styles.pillDot} aria-hidden="true" />
        <span>모둠 수업 중</span>
        <span className={styles.pillClock} data-tv-group-clock="">
          {clock}
        </span>
        {activity?.cfg?.topic && <span className={styles.cardNote}>{activity.cfg.topic}</span>}
      </div>
      <div className={styles.grid}>
        {groups.map((g) => (
          <div key={g} className={styles.tvGridCard} data-tv-group-card={g}>
            <span className={styles.tvGridName}>{groupNo(g)}모둠</span>
            <div ref={thumbRef(g)} className={styles.thumb} data-group-thumb={g} data-canvas-class={styles.thumbCanvas} />
          </div>
        ))}
      </div>
    </div>
  )
}
