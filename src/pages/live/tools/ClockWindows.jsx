import { useCallback, useState } from 'react'
import { primeSound } from '../../../lib/chime.js'
import { MAX_TIMER_MS, clockText, elapsedText, timerLeft, timerPaused, timerRunning, watchElapsed, watchPaused, watchRunning } from '../../../lib/tools.js'
import BellPicture from './BellPicture.jsx'
import { useDrag, useRunningText, useTimerEnd } from './hooks.js'
import styles from './tools.module.css'

// 선생님 화면의 작은 창들 (docs/board-design.md 23.1, 캡처 09-07 ~ 09-11): 제목 줄을 끌어 옮긴다.

const LAST_KEY = 'relearning:timerLast'

/** 지난번에 맞춘 시간(초). 처음이면 5분 */
function readLast() {
  try {
    const ms = Number(window.localStorage.getItem(LAST_KEY))
    if (ms >= 1000 && ms <= MAX_TIMER_MS) return Math.round(ms / 1000)
  } catch {
    // 저장할 수 없는 브라우저: 늘 5분부터
  }
  return 300
}

function ToolWindow({ title, top, onClose, children, ...rest }) {
  const drag = useDrag({ right: 84, top })
  return (
    <section ref={drag.ref} style={drag.style} className={styles.window} aria-label={title} {...rest}>
      <header className={styles.windowHead} data-window-handle="" {...drag.handle}>
        <h2 className={styles.windowTitle}>{title}</h2>
        {onClose && (
          <button type="button" className={styles.windowClose} aria-label={`${title} 닫기`} data-window-close="" onClick={onClose}>
            ✕
          </button>
        )}
      </header>
      <div className={styles.windowBody}>{children}</div>
    </section>
  )
}

/** 숫자 한 칸: ▲ 값 ▼. 직접 써 넣어도 된다 */
function NumberBox({ value, max, unit, onChange, name }) {
  const step = (d) => onChange((value + d + max + 1) % (max + 1))
  return (
    <div className={styles.number}>
      <button type="button" className={styles.numberBtn} aria-label={`${unit} 늘리기`} data-up={name} onClick={() => step(1)}>
        ▲
      </button>
      <label className={styles.numberField}>
        <input
          className={styles.numberInput}
          inputMode="numeric"
          value={value}
          aria-label={unit}
          data-number={name}
          onFocus={(e) => e.target.select()}
          onChange={(e) => onChange(Math.min(max, Number(e.target.value.replace(/\D/g, '').slice(-2)) || 0))}
        />
        {unit}
      </label>
      <button type="button" className={styles.numberBtn} aria-label={`${unit} 줄이기`} data-down={name} onClick={() => step(-1)}>
        ▼
      </button>
    </div>
  )
}

/** 타이머 창. timer가 없으면 맞추는 화면, 있으면 가는 화면 */
export function TimerWindow({ timer, now, onWrite, onClose }) {
  const [seconds, setSeconds] = useState(readLast)
  const ended = useTimerEnd(timer, now)
  const read = useCallback(() => clockText(timerLeft(timer, now())), [timer, now])
  const textRef = useRunningText(read, 200, Boolean(timer?.run) && !ended)
  const start = () => {
    primeSound()
    try {
      window.localStorage.setItem(LAST_KEY, String(seconds * 1000))
    } catch {
      // 다음에 5분부터 맞추면 된다
    }
    onWrite(timerRunning(seconds * 1000, now() + seconds * 1000))
  }
  const pause = () => onWrite(timerPaused(timer.total, timerLeft(timer, now())))
  const resume = () => {
    primeSound()
    onWrite(timerRunning(timer.total, now() + timer.left))
  }
  return (
    <ToolWindow title="타이머" top={70} onClose={onClose} data-timer-window={!timer ? 'set' : ended ? 'end' : timer.run ? 'run' : 'pause'}>
      {!timer ? (
        <>
          <div className={styles.numbers}>
            <NumberBox name="min" unit="분" max={99} value={Math.floor(seconds / 60)} onChange={(m) => setSeconds(m * 60 + (seconds % 60))} />
            <span className={styles.colon}>:</span>
            <NumberBox name="sec" unit="초" max={59} value={seconds % 60} onChange={(s) => setSeconds(Math.floor(seconds / 60) * 60 + s)} />
          </div>
          <button type="button" className={styles.primary} disabled={seconds === 0} data-timer-start="" onClick={start}>
            시작
          </button>
        </>
      ) : (
        <>
          <span ref={textRef} className={`${styles.digits} ${ended ? styles.last : ''}`} data-timer-text="" />
          {ended && <p className={styles.windowNote}>시간이 다 됐어요</p>}
          <div className={styles.row}>
            {!ended && (
              <button type="button" className={timer.run ? styles.warm : styles.primary} data-timer-pause="" onClick={timer.run ? pause : resume}>
                {timer.run ? '일시정지' : '계속'}
              </button>
            )}
            <button type="button" className={styles.plain} data-timer-reset="" onClick={() => onWrite(null)}>
              리셋하기
            </button>
          </div>
        </>
      )}
    </ToolWindow>
  )
}

/** 초시계 창 */
export function WatchWindow({ watch, now, onWrite, onClose }) {
  const read = useCallback(() => elapsedText(watchElapsed(watch, now())), [watch, now])
  const textRef = useRunningText(read, 100, Boolean(watch?.run))
  return (
    <ToolWindow title="초시계" top={300} onClose={onClose} data-watch-window={!watch ? 'set' : watch.run ? 'run' : 'pause'}>
      <span ref={textRef} className={styles.digits} data-watch-text="" />
      <div className={styles.row}>
        {watch?.run ? (
          <button type="button" className={styles.warm} data-watch-pause="" onClick={() => onWrite(watchPaused(watchElapsed(watch, now())))}>
            일시정지
          </button>
        ) : (
          <button type="button" className={styles.primary} data-watch-start="" onClick={() => onWrite(watchRunning(watch?.base ?? 0, now()))}>
            {watch ? '계속' : '시작'}
          </button>
        )}
        {watch && (
          <button type="button" className={styles.plain} data-watch-reset="" onClick={() => onWrite(null)}>
            리셋하기
          </button>
        )}
      </div>
    </ToolWindow>
  )
}

/** 집중벨 창. 켜져 있는 동안에는 [집중벨 종료]만 */
export function BellWindow({ on, onRing, onStop, onClose }) {
  return (
    <ToolWindow title="집중벨" top={140} onClose={on ? null : onClose} data-bell-window={on ? 'on' : 'off'}>
      <BellPicture size={56} />
      <p className={styles.windowNote}>{on ? '집중벨 동작 중. 학생 화면이 잠겨 있어요.' : '집중벨을 켜면 학생 화면이 잠겨요.'}</p>
      {on ? (
        <button type="button" className={styles.danger} data-bell-stop="" onClick={onStop}>
          집중벨 종료
        </button>
      ) : (
        <button type="button" className={styles.primary} data-bell-start="" onClick={onRing}>
          시작
        </button>
      )}
    </ToolWindow>
  )
}
