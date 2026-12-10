import styles from './live.module.css'

/**
 * 선생님 수업 화면의 위 막대에 끼워 넣는 것 (docs/board-design.md 17.7 "판서 화면"):
 * 접속 인원 "👥 3 / 25 + 게스트 2"(누르면 접속 현황 패널) · [학생 모니터링](21.3) · [수업 도구 ▾](23장) · 지난 수업이면 "닫힌 수업".
 * [게스트]·[수업 끝내기]는 위 막대의 [수업 메뉴 ▾] 안에 있다(LiveRoom이 항목을 넘긴다).
 * 반 이름은 위 막대의 제목 자리에 나오고, [나가기]는 판서 화면의 것을 그대로 쓴다(/t로 간다).
 * @param {{
 *   hasClass: boolean, online: number, total: number, guestsOnline: number,
 *   panelOpen: boolean, onTogglePanel: () => void,
 *   onMonitor?: () => void,
 *   tools?: import('react').ReactNode,
 *   open: boolean | undefined,
 * }} props
 *   hasClass: 반이 있는 수업인가(없으면 접속 인원·학생 모니터링을 보여 주지 않는다). onMonitor: [학생 모니터링](없으면 단추가 없다). online / total: 접속 중인 명단 학생 수 / 명단 인원.
 *   open: 이 수업이 지금 열려 있는가(undefined: 아직 모름)
 */
export default function LessonBar({ hasClass, online, total, guestsOnline, panelOpen, onTogglePanel, onMonitor, tools = null, open }) {
  return (
    <div className={styles.bar} data-lesson-bar="">
      {hasClass && (
        <button
          type="button"
          className={`${styles.barBtn} ${panelOpen ? styles.barOn : ''}`}
          aria-expanded={panelOpen}
          aria-label={`접속 ${online}명 / 명단 ${total}명${guestsOnline > 0 ? `, 게스트 ${guestsOnline}명` : ''}. 접속 현황 보기`}
          title="학생 접속 현황"
          data-presence-count=""
          data-online={online}
          data-total={total}
          data-guests-online={guestsOnline}
          onClick={onTogglePanel}
        >
          <svg className={styles.peopleIcon} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="9" cy="8" r="3" />
            <path d="M2.5 20v-1.5a6.5 6.5 0 0113 0V20M16 5a3 3 0 010 6M18 14q3.5 1 3.5 5" />
          </svg>
          <span>
            <b className={online > 0 ? styles.onlineNum : undefined}>{online}</b>
            <span className={styles.totalNum}> / {total}</span>
          </span>
          {guestsOnline > 0 && <span className={styles.barGuests}>+ 게스트 {guestsOnline}</span>}
        </button>
      )}
      {hasClass && <span className={styles.barSep} aria-hidden="true" />}
      {hasClass && onMonitor && (
        <button type="button" className={styles.barBtn} title="학생 모니터링" data-open-monitor="" onClick={onMonitor}>
          <svg className={styles.barIcon} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <rect x="2.5" y="3.5" width="19" height="13" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <circle cx="12" cy="8.6" r="2.3" fill="currentColor" />
            <path d="M8 14.2c.6-1.8 2.1-2.8 4-2.8s3.4 1 4 2.8" fill="currentColor" />
            <path d="M8.5 20.5h7M12 16.5v4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <span className={styles.barLabel}>학생 모니터링</span>
        </button>
      )}
      {tools}
      {open === false && (
        <span className={styles.barClosed} title="학생에게 열려 있지 않은 지난 수업이에요" data-closed-lesson="">
          닫힌 수업
        </span>
      )}
    </div>
  )
}
