import { useState } from 'react'
import { db } from '../../lib/firebase.js'
import { archiveClass, archiveYearFor, isYear } from '../../lib/years.js'
import { useBusy } from './hooks.js'
import styles from './teacher.module.css'

/**
 * [새 학년도 시작] (docs/board-design.md 24.3): 지금 쓰는 반을 골라 한 번에 보관하고, 다음 할 일을 알려 준다.
 * 반마다 한 번씩 쓴다: 도중에 실패하면 된 반은 된 것이고, 다시 누르면 남은 반만 한다.
 * @param {{
 *   uid: string, classes: Array<{ id: string, name: string }>, doors: { [id: string]: { room: string } | null },
 *   rooms: Array<{ class: string | null, created: number }>, now: number, onClose: () => void,
 * }} props classes: 지금 쓰는 반. doors: 반마다 열린 수업. rooms: 내 수업 목록(학년도의 처음 값을 정한다)
 */
export default function YearStart({ uid, classes, doors, rooms, now, onClose }) {
  const [off, setOff] = useState(() => new Set()) // 계속 쓸 반(체크를 푼 반)
  const [typed, setTyped] = useState(null) // 손으로 고친 학년도 글자
  const [done, setDone] = useState([]) // 보관한 반 이름
  const [step, setStep] = useState(null) // 지금 보관하는 반 이름
  const work = useBusy()
  const chosen = classes.filter((c) => !off.has(c.id))
  const year = typed === null ? archiveYearFor(chosen.map((c) => c.id), rooms, now) : Number(typed)
  const open = chosen.filter((c) => doors[c.id])
  const waiting = chosen.some((c) => doors[c.id] === undefined)
  const running = work.busy !== null
  const finished = done.length > 0 && !running && !work.message

  const toggle = (id) =>
    setOff((old) => {
      const next = new Set(old)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const start = () =>
    work.run('archive', async () => {
      setTyped(String(year)) // 보관한 반이 목록에서 빠져도 학년도가 바뀌지 않게
      try {
        for (const item of chosen) {
          setStep(item.name)
          await archiveClass(db, uid, item.id, year)
          setDone((old) => [...old, item.name])
        }
      } finally {
        setStep(null)
      }
    })

  return (
    <section className={styles.panel} data-year-start={finished ? 'done' : running ? 'run' : 'form'}>
      <div className={styles.topRow}>
        <h2 className={styles.subheading}>새 학년도 시작</h2>
        <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={running} data-year-close="" onClick={onClose}>
          닫기
        </button>
      </div>
      {finished ? (
        <>
          <p className={styles.done} role="status" data-year-done="">
            {year}학년도 반으로 보관했어요: {done.join(', ')}
          </p>
          <p>이제 이렇게 하세요.</p>
          <ol className={styles.yearSteps}>
            <li>내 반 화면의 [명단 올리기]에서 새 학년도 명단 엑셀을 올려 새 반을 만드세요.</li>
            <li>설정의 "반별 시간표와 과목"에서 새 반의 과목과 시간표를 정하세요. 새 과목이면 단원 목록도 넣으세요.</li>
            <li>지난 수업 설계와 교재는 그대로 있어요. 설계를 열어 새 반을 고르면 다시 쓸 수 있어요. 교실의 QR 코드도 그대로예요.</li>
          </ol>
        </>
      ) : (
        <>
          <p>지난 학년도의 반을 보관해요. 자료는 하나도 지워지지 않고, 잘못 눌렀으면 되돌릴 수 있어요.</p>
          <ul className={styles.yearFacts}>
            <li>보관한 반의 학생은 더 들어올 수 없고, 자기 필기도 볼 수 없어요.</li>
            <li>선생님은 [지난 학년도]에서 수업과 필기를 계속 볼 수 있어요.</li>
            <li>계속 쓸 반은 체크를 풀어 주세요.</li>
          </ul>
          <div className={styles.row} data-year-classes="">
            {classes.map((item) => (
              <label key={item.id} className={styles.checkLine} data-year-class={item.id}>
                <input type="checkbox" checked={!off.has(item.id)} disabled={running} onChange={() => toggle(item.id)} />
                {item.name}
              </label>
            ))}
            {classes.length === 0 && !running && <p className={styles.muted}>보관할 반이 없어요.</p>}
          </div>
          <label className={styles.inlineField}>
            <input
              className={`${styles.input} ${styles.inputNo}`}
              inputMode="numeric"
              maxLength={4}
              value={typed ?? String(year)}
              disabled={running}
              aria-label="학년도"
              data-year-input=""
              onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))}
            />
            학년도로 보관
          </label>
          {open.length > 0 && (
            <p className={styles.error} role="alert" data-year-open="">
              {open.map((c) => c.name).join(', ')}의 수업이 열려 있어요. 수업을 먼저 끝내 주세요.
            </p>
          )}
          {work.message && (
            <p className={styles.error} role="alert" data-year-error="">
              {work.message}
              {done.length > 0 && ` (${done.join(', ')}은 보관했어요. 다시 누르면 남은 반만 보관해요.)`}
            </p>
          )}
          <div className={styles.row}>
            <button type="button" className={styles.primary} disabled={running || waiting || chosen.length === 0 || open.length > 0 || !isYear(year)} data-year-go="" onClick={start}>
              {running ? `${step ?? ''} 보관하는 중…` : `${chosen.length}개 반 보관하기`}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
