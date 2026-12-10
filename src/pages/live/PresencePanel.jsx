import styles from './live.module.css'

const STATE_TEXT = { on: '접속', away: '화면 벗어남', off: '미접속' }
const DOT = { on: styles.dotOn, away: styles.dotAway, off: '' }

/** 상태 점 (초록: 접속, 빨강: 화면을 벗어남, 회색: 미접속). 색만으로 나타내지 않게 글도 같이 둔다 */
function Dot({ state }) {
  return <span className={`${styles.dot} ${DOT[state]}`} role="img" aria-label={STATE_TEXT[state]} title={STATE_TEXT[state]} />
}

function StudentRow({ student, busy, onUnlock, onResetPin }) {
  const { sid, name, no, studentNo, state, locked } = student
  return (
    <li className={styles.personRow} data-presence-row={sid} data-state={state} data-locked={locked ? '1' : '0'}>
      <Dot state={state} />
      <span className={styles.personNo}>{no || studentNo}</span>
      <span className={styles.personName}>{name}</span>
      {state === 'away' && <span className={styles.awayTag}>화면 벗어남</span>}
      {locked && <span className={styles.lockTag}>잠김</span>}
      {(locked || state === 'off') && (
        <span className={styles.personButtons}>
          {locked && (
            <button type="button" className={styles.rowBtn} disabled={busy} data-unlock="" onClick={() => onUnlock(student)}>
              잠금 풀기
            </button>
          )}
          {state === 'off' && (
            <button type="button" className={styles.rowBtn} disabled={busy} data-reset-pin="" onClick={() => onResetPin(student)}>
              핀 0000으로
            </button>
          )}
        </span>
      )}
    </li>
  )
}

/**
 * 접속 현황 패널 (docs/board-design.md 17.6. 판서 화면의 오른쪽에 붙는다).
 * 접속한 학생(초록 점, 화면을 벗어나면 빨간 점) · 미접속 학생 · 게스트. 학생은 번호순.
 * 수업 중에 판서 화면을 떠나지 않고 풀 수 있게, 잠긴 줄에 [잠금 풀기], 미접속 줄에 [핀 0000으로], 게스트 줄에 [내보내기]를 둔다.
 * @param {{
 *   students: Array<{ sid: string, name: string, studentNo: string, no: string, state: 'on' | 'away' | 'off', locked: boolean }>,
 *   guests: Array<{ uid: string, name: string, state: 'on' | 'away' | 'off' }>,
 *   hasClass: boolean, busy: boolean, onClose: () => void,
 *   onUnlock: (student: object) => void, onResetPin: (student: object) => void, onKick: (guest: object) => void,
 * }} props busy: 다른 일을 하는 중이라 버튼을 잠근다
 */
export default function PresencePanel({ students, guests, hasClass, busy, onClose, onUnlock, onResetPin, onKick }) {
  const here = students.filter((student) => student.state !== 'off')
  const absent = students.filter((student) => student.state === 'off')
  return (
    <div className={styles.people} data-presence-panel="">
      <div className={styles.peopleHead}>
        <h2 className={styles.peopleTitle}>학생 접속 현황</h2>
        <button type="button" className={styles.closeBtn} aria-label="접속 현황 닫기" title="닫기" data-close-panel="" onClick={onClose}>
          ✕
        </button>
      </div>
      {hasClass ? (
        <>
          <h3 className={styles.groupTitle}>
            접속한 학생 <span className={styles.groupCount}>({here.length})</span>
          </h3>
          {here.length === 0 ? (
            <p className={styles.groupEmpty}>아직 들어온 학생이 없어요.</p>
          ) : (
            <ul className={styles.personList} data-group="here">
              {here.map((student) => (
                <StudentRow key={student.sid} student={student} busy={busy} onUnlock={onUnlock} onResetPin={onResetPin} />
              ))}
            </ul>
          )}
          <h3 className={styles.groupTitle}>
            미접속 학생 <span className={styles.groupCount}>({absent.length})</span>
          </h3>
          {absent.length > 0 && (
            <ul className={styles.personList} data-group="absent">
              {absent.map((student) => (
                <StudentRow key={student.sid} student={student} busy={busy} onUnlock={onUnlock} onResetPin={onResetPin} />
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className={styles.groupEmpty}>반이 없는 수업이라 명단이 없어요.</p>
      )}
      {guests.length > 0 && (
        <>
          <h3 className={styles.groupTitle}>
            게스트 <span className={styles.groupCount}>({guests.length})</span>
          </h3>
          <ul className={styles.personList} data-group="guests">
            {guests.map((guest) => (
              <li key={guest.uid} className={styles.personRow} data-guest-row={guest.uid} data-guest-name={guest.name} data-state={guest.state}>
                <Dot state={guest.state} />
                <span className={styles.personName}>{guest.name}</span>
                {guest.state === 'away' && <span className={styles.awayTag}>화면 벗어남</span>}
                <span className={styles.personButtons}>
                  <button type="button" className={styles.rowBtn} disabled={busy} data-kick="" onClick={() => onKick(guest)}>
                    내보내기
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
