import { useEffect, useRef, useState } from 'react'
import { groupKey, groupNo, membersOf } from '../../lib/groups.js'
import { errorText, stateText } from '../live/group/groupText.js'
import { numberLabel, useActivity } from '../live/group/useActivity.js'
import { useGroupThumbs } from '../live/group/useGroupThumbs.js'
import { useHistoryClose } from './historyClose.js'
import Viewer from './Viewer.jsx'
import styles from './board.module.css'

// 모둠 수업 결과 격자 (docs/board-design.md 22.5 "클래스보드"): 지난 수업의 모둠 수업 하나를 열면 모둠마다 카드 하나 —
// "n모둠 | m명", 그 모둠 판의 작은 화면(수업 중 선생님 카드와 같은 그리기 useGroupThumbs, 수업 엔진 없이), 아래에 모둠원 이름.
// 카드를 누르면 그 모둠 판의 필기 열람(Viewer의 모둠 판 모드: 모든 사람의 필기, PDF). 그 반의 학생도 모든 모둠을 본다(지난 수업일 때, 규칙이 지킨다).
// 화면 위에 뜨는 창이다: 뒤로 가기로 닫히고, 필기 열람이 위에 뜨면 한 단계씩 물러난다.

const RESULTS_HISTORY = 'groupResults'

/**
 * 모둠 수업 결과 격자.
 * @param {{ room: string, act: string, title?: string, people: Array<{ key: string, label: string }>, onClose: () => void }} props
 *   act: 모둠 수업 자료의 키. title: 자료 제목(주제가 없을 때). people: 명단 이름표("8번 가나다", peopleOf). onClose: [닫기]·Esc·뒤로 가기
 * @returns {import('react').ReactElement}
 */
export default function GroupResults({ room, act, title = '', people = [], onClose }) {
  const { activity, error } = useActivity(room, act)
  const thumbRef = useGroupThumbs({ room, act, activity, data: null, engine: null, active: true })
  const [open, setOpen] = useState(null) // 필기 열람으로 연 모둠 키
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })
  const close = useHistoryClose(closeRef, RESULTS_HISTORY)
  const viewerOpen = open !== null
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || viewerOpen) return // 필기 열람이 떠 있으면 그 창만 닫힌다
      e.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close, viewerOpen])

  const labels = new Map(people.map((p) => [p.key, p.label]))
  const nameOf = (who) => labels.get(who) ?? (who.startsWith('u') ? numberLabel(who) : (activity?.nick?.[who] ?? '게스트'))
  const cfg = activity?.cfg ?? null
  const topic = cfg?.topic || title
  const groups = Array.from({ length: cfg?.n ?? 0 }, (_, i) => groupKey(i + 1))
  const members = membersOf(activity?.who ?? {})
  const firstMat = (g) => Object.keys(activity?.mats?.[g] ?? {}).sort()[0] ?? 'm1'

  return (
    <div className={styles.results} role="dialog" aria-modal="true" aria-label={`${topic} 모둠 결과`} data-dialog="" data-group-results={act}>
      <header className={styles.resultsHead}>
        <h2 className={styles.resultsTitle} data-results-title="">
          {topic}
        </h2>
        {activity?.state && <span className={styles.groupTag}>{stateText(activity.state)}</span>}
        <button type="button" className={styles.resultsClose} aria-label="닫기" title="닫기" data-results-close="" onClick={close}>
          ✕
        </button>
      </header>
      <div className={styles.resultsBody}>
        {activity === undefined && !error ? (
          <p className={styles.muted} role="status">
            불러오는 중…
          </p>
        ) : error || !cfg ? (
          <p className={error ? styles.error : styles.muted} role={error ? 'alert' : undefined} data-results-problem="">
            {error ? (error.code === 'denied' ? '모둠 수업 결과를 볼 수 없어요.' : errorText(error)) : '이 모둠 수업은 모둠을 정하지 않고 끝났어요.'}
          </p>
        ) : (
          <div className={styles.resultsGrid} data-results-grid="">
            {groups.map((g) => {
              const list = members[g] ?? []
              return (
                <div key={g} className={styles.resultCard} data-result-card={g}>
                  <button type="button" className={styles.resultOpen} data-result-open={g} onClick={() => setOpen(g)}>
                    <span>
                      <span className={styles.resultName}>{groupNo(g)}모둠</span>
                      <span className={styles.resultSep}> | </span>
                      <span data-result-size={g}>{list.length}명</span>
                    </span>
                    <span ref={thumbRef(g)} className={styles.resultThumb} data-group-thumb={g} data-canvas-class={styles.resultThumbCanvas} />
                  </button>
                  <ul className={styles.resultMembers} data-result-members={g}>
                    {list.length === 0 && <li>모둠원이 없어요</li>}
                    {list.map((who) => (
                      <li key={who} data-result-member={who}>
                        {nameOf(who)}
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </div>
        )}
      </div>
      {open && activity && (
        <Viewer
          key={`${act}/${open}`}
          room={room}
          materialId={firstMat(open)}
          title={`${topic} · ${groupNo(open)}모둠`}
          group={{ act, g: open, authors: activity.authors?.[open] ?? [], label: `${groupNo(open)}모둠` }}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  )
}
