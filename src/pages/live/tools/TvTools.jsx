import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { playBell, primeSound, soundReady } from '../../../lib/chime.js'
import { clockText, elapsedText, parseOpen, parsePick, parseTimer, parseWatch, timerLeft, watchElapsed } from '../../../lib/tools.js'
import PickStage from './PickStage.jsx'
import { useDrag, useRunningText, useServerNow, useTimerEnd, useTool } from './hooks.js'
import styles from './tools.module.css'

const LAST_MS = 10000 // 이만큼 남으면 빨간 글자

/** 노트북 브라우저가 소리를 낼 수 있는가. 사람이 화면을 한 번 누르면 된다 */
function useSound() {
  const [ready, setReady] = useState(true)
  useEffect(() => {
    primeSound()
    const look = () => setReady(soundReady())
    const first = setTimeout(look, 400)
    const onPress = () => {
      primeSound()
      setTimeout(look, 200)
    }
    window.addEventListener('pointerdown', onPress)
    window.addEventListener('keydown', onPress)
    return () => {
      clearTimeout(first)
      window.removeEventListener('pointerdown', onPress)
      window.removeEventListener('keydown', onPress)
    }
  }, [])
  return ready
}

function TvTimer({ timer, now, sound }) {
  const drag = useDrag({ right: 24, top: 24 })
  const ended = useTimerEnd(timer, now)
  const read = useCallback(() => clockText(timerLeft(timer, now())), [timer, now])
  const textRef = useRunningText(read, 200, timer.run && !ended, (el) => el.classList.toggle(styles.last, timerLeft(timer, now()) <= LAST_MS))
  return (
    <div ref={drag.ref} style={drag.style} className={`${styles.tvClock} ${ended ? styles.tvEnded : ''}`} data-tv-timer={ended ? 'end' : timer.run ? 'run' : 'pause'} {...drag.handle}>
      <span ref={textRef} className={styles.tvDigits} data-tv-timer-text="" />
      {ended ? <span className={styles.tvNote}>시간이 다 됐어요</span> : !timer.run ? <span className={styles.tvNote}>일시정지</span> : null}
      {!sound && !ended && <span className={styles.tvNote}>화면을 한 번 누르면 끝날 때 소리가 나요</span>}
    </div>
  )
}

function TvWatch({ watch, now, below }) {
  const drag = useDrag({ right: 24, top: below ? 'calc(40px + 13vw)' : 24 })
  const read = useCallback(() => elapsedText(watchElapsed(watch, now())), [watch, now])
  const textRef = useRunningText(read, 100, watch.run)
  return (
    <div ref={drag.ref} style={drag.style} className={styles.tvClock} data-tv-watch={watch.run ? 'run' : 'pause'} {...drag.handle}>
      <span ref={textRef} className={styles.tvDigits} data-tv-watch-text="" />
    </div>
  )
}

/**
 * TV 화면의 수업 도구 (docs/board-design.md 23.1): 크게 보이는 타이머·초시계(끌어 옮긴다), 함께 보는 뽑기·섞기, 집중벨 소리.
 * 읽기만 한다(TV는 DB에 쓰지 않는다). 집중벨은 소리만 내고 판을 덮지 않는다.
 * @param {{ room: string }} props
 */
export default function TvTools({ room }) {
  const timer = useTool(room, 'timer', parseTimer)
  const watch = useTool(room, 'watch', parseWatch)
  const bell = useTool(room, 'bell')
  const show = useTool(room, 'pick', parsePick)
  const open = useTool(room, 'open')
  const now = useServerNow()
  const sound = useSound()
  useEffect(() => {
    if (typeof bell !== 'number' || now() - bell > 3000) return undefined // 켜진 지 오래된 벨(방금 연 화면)은 울리지 않는다
    return playBell()
  }, [bell, now])
  if (!timer && !watch && !show) return null
  return createPortal(
    <>
      {timer && <TvTimer timer={timer} now={now} sound={sound} />}
      {watch && <TvWatch watch={watch} now={now} below={Boolean(timer)} />}
      {show && <PickStage show={show} open={parseOpen(open, show.count)} now={now} layer="tv" />}
    </>,
    document.body,
  )
}
