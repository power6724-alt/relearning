import Icon from '../../board/icons.jsx'
import { useActivity, useElapsed } from './useActivity.js'
import styles from './group.module.css'

// 판 자리에 띄우는 작은 안내 카드들 (docs/board-design.md 22.5). 학생 화면과 TV 화면에 들어가므로 가볍게 둔다.

/** 가운데 놓는 카드 하나 */
function Card({ title, note, children, ...rest }) {
  return (
    <div className={styles.cardBox}>
      <div className={styles.card} {...rest}>
        <span className={styles.cardIcon}>
          <Icon name="group" size={34} />
        </span>
        <h2 className={styles.cardTitle}>{title}</h2>
        {note && <p className={styles.cardNote}>{note}</p>}
        {children}
      </div>
    </div>
  )
}

/**
 * 학생: 선생님이 모둠 수업 자료를 보고 있지만 아직 모둠 활동이 아닐 때 판 자리에 띄운다.
 * @param {{ room: string, act: string, title?: string }} props act: 모둠 수업 자료의 키, title: 자료 제목(주제)
 */
export function GroupWait({ room, act, title = '' }) {
  const { activity } = useActivity(room, act)
  const done = activity?.state === 'done'
  return (
    <Card title={done ? '모둠 활동이 끝났어요' : '모둠 수업을 준비하고 있어요'} note={activity?.cfg?.topic || title} data-group-wait={done ? 'done' : 'ready'} />
  )
}

/**
 * TV: 모둠 수업 자료를 보거나 모둠 활동 중일 때 판 자리에 띄우는 카드 (모둠 격자는 다음에 만든다).
 * @param {{ room: string, act: string }} props
 */
export function GroupTvCard({ room, act }) {
  const { activity } = useActivity(room, act)
  const running = activity?.state === 'run'
  const clock = useElapsed(running ? activity.t0 : null)
  return (
    <Card title="모둠 수업 중" note={activity?.cfg?.topic ?? ''} data-group-tv={activity?.state ?? 'none'}>
      {running && (
        <p className={styles.cardClock} data-group-tv-clock="">
          {clock}
        </p>
      )}
    </Card>
  )
}
