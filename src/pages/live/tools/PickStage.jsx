import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { SHUFFLE_MS, pickScene } from '../../../lib/tools.js'
import styles from './tools.module.css'

// 함께 보는 뽑기·섞기 화면 (docs/board-design.md 23.1). 선생님·학생·TV가 같은 것을 본다: 값은 live/{방}/pick·open,
// 장면(섞는 중 → 하나씩 열림)은 시작한 서버 시각으로 화면마다 계산한다. 단추는 선생님에게만 있다(controls).

const RATIO = 1.15 // 카드 세로 / 가로
const GAP = 12

/**
 * 카드 n장을 w×h 안에 가장 크게 놓는 칸 수와 카드 너비.
 * @returns {{ cols: number, size: number }}
 */
function fitCards(n, w, h) {
  let best = { cols: 1, size: 0 }
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols)
    const size = Math.min((w - GAP * (cols - 1)) / cols, (h - GAP * (rows - 1)) / rows / RATIO, Math.max(260, w * 0.24))
    if (size > best.size + 0.5) best = { cols, size }
  }
  return best
}

function useCardSize(n) {
  const ref = useRef(null)
  const [fit, setFit] = useState({ cols: Math.min(n, 5), size: 100 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const measure = () => setFit(fitCards(n, el.clientWidth, el.clientHeight))
    measure()
    const watcher = new ResizeObserver(measure)
    watcher.observe(el)
    return () => watcher.disconnect()
  }, [n])
  return [ref, fit]
}

const NAME_MAX = 0.165 // 카드 너비에 대한 이름 글자 크기
const NAME_WORD = 0.12 // 낱말을 쪼개지 않으려고 줄이는 것은 여기까지 (더 작으면 TV에서 안 읽힌다)
const NAME_MIN = 0.06
const NAME_TALL = 0.8 // 이름이 차지해도 되는 높이 (카드 너비에 대한 비율)

/** 카드의 이름: 길면 칸 안에 다 들어갈 때까지 글자를 줄인다. 긴 낱말은 조금 줄여 보고, 그래도 넘치면 낱말 가운데에서 줄을 바꾼다 */
function CardName({ name, size }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const el = ref.current
    const fits = (ratio) => {
      el.style.fontSize = `${size * ratio}px`
      return el.scrollWidth <= el.clientWidth && el.offsetHeight <= size * NAME_TALL
    }
    const shrink = (min) => {
      for (let ratio = NAME_MAX; ratio >= min; ratio -= 0.005) if (fits(ratio)) return true
      return false
    }
    el.style.overflowWrap = 'normal'
    if (shrink(NAME_WORD)) return
    el.style.overflowWrap = 'anywhere'
    shrink(NAME_MIN)
  }, [name, size])
  return (
    <span ref={ref} className={styles.cardName} data-card-name="">
      {name}
    </span>
  )
}

/** 시작한 뒤 지난 시간에 맞는 장면 (다음 장면이 될 때만 다시 그린다) */
function useScene(show, now) {
  const [scene, setScene] = useState(null) // { show, phase, shown }
  useEffect(() => {
    if (!show.names) return undefined
    let timer = 0
    const step = () => {
      const elapsed = Math.max(0, now() - show.at)
      const next = show.kind === 'pick' ? pickScene(elapsed, show.count) : { phase: elapsed < SHUFFLE_MS ? 'shuffle' : 'done', shown: 0, next: elapsed < SHUFFLE_MS ? SHUFFLE_MS - elapsed : null }
      setScene({ show, phase: next.phase, shown: next.shown })
      if (next.next !== null) timer = setTimeout(step, Math.min(next.next + 5, 2000))
    }
    step()
    return () => clearTimeout(timer)
  }, [show, now])
  if (!show.names) return { phase: 'wait', shown: 0 }
  return scene?.show === show ? scene : { phase: 'shuffle', shown: 0 }
}

/**
 * @param {{
 *   show: NonNullable<ReturnType<import('../../../lib/tools.js').parsePick>>, open: boolean[], now: () => number,
 *   controls?: { busy: boolean, left: number | null, onStart: () => void, onAgain: () => void, onSetup: () => void, onClose: () => void, onOpen: (index: number) => void, onOpenAll: () => void } | null,
 *   layer?: 'teacher' | 'student' | 'tv',
 * }} props
 *   open: 섞기에서 열린 카드. controls: 선생님의 단추(left: 아직 안 뽑힌 사람 수, 중복 허용이면 null)
 */
export default function PickStage({ show, open, now, controls = null, layer = 'student' }) {
  const mix = show.kind === 'mix'
  const scene = useScene(show, now)
  const [areaRef, fit] = useCardSize(show.count)
  const done = scene.phase === 'done'
  const isOpen = (i) => (mix ? done && open[i] : i < scene.shown)
  const title = mix
    ? done
      ? '순서를 섞었어요'
      : '순서를 섞는 중…'
    : scene.phase === 'wait'
      ? `${show.of}명 중 ${show.count}명을 뽑습니다`
      : done
        ? `${show.count}명을 뽑았어요`
        : '뽑는 중…'
  // 섞기: 지나간 카드만 열린다 (마우스는 지나가기만 해도, 손가락·펜은 대고 있을 때)
  const reveal = (e) => {
    if (!controls || !mix || !done) return
    if (e.type === 'pointermove' && e.pointerType !== 'mouse' && e.buttons === 0) return
    const card = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-card]')
    if (card) controls.onOpen(Number(card.dataset.card))
  }
  const first = show.base - show.before.length + 1

  return (
    <div className={`${styles.stage} ${styles[layer]}`} role="dialog" aria-modal="true" aria-label={mix ? '학생 섞기' : '학생 뽑기'} data-dialog="" data-pick-stage={show.kind} data-pick-phase={scene.phase}>
      {controls && (
        <button type="button" className={styles.stageClose} aria-label="닫기 (학생 화면과 TV에서도 닫혀요)" data-pick-close="" onClick={controls.onClose}>
          ✕
        </button>
      )}
      <h2 className={styles.stageTitle}>{title}</h2>
      <div ref={areaRef} className={styles.cards} onPointerDown={reveal} onPointerMove={reveal} data-cards="">
        <div className={styles.grid} style={{ width: fit.cols * Math.floor(fit.size) + (fit.cols - 1) * GAP, '--card': `${Math.floor(fit.size)}px` }}>
          {Array.from({ length: show.count }, (_, i) => {
            const on = isOpen(i)
            return (
              <div key={i} className={`${styles.card} ${on ? styles.cardOn : ''} ${scene.phase === 'shuffle' ? styles.cardShake : ''}`} style={{ animationDelay: `${(i % 7) * -90}ms` }} data-card={i} data-open={on ? '1' : '0'}>
                {on ? (
                  <>
                    <span className={styles.cardNo}>{show.base + i + 1}번째</span>
                    <CardName name={show.names[i]} size={Math.floor(fit.size)} />
                  </>
                ) : (
                  <span className={styles.cardMark}>?</span>
                )}
              </div>
            )
          })}
        </div>
      </div>
      {show.before.length > 0 && (
        <p className={styles.before} data-pick-before="">
          <strong>앞서 뽑힌 순서</strong>
          {show.before.map((name, i) => (
            <span key={first + i} className={styles.beforeName}>
              {first + i}. {name}
            </span>
          ))}
        </p>
      )}
      {controls && (
        <div className={styles.stageButtons}>
          {scene.phase === 'wait' && (
            <button type="button" className={styles.primary} disabled={controls.busy} data-pick-start="" onClick={controls.onStart}>
              시작하기
            </button>
          )}
          {done && (
            <>
              <button type="button" className={styles.plain} data-pick-setup="" onClick={controls.onSetup}>
                설정으로
              </button>
              {mix && !open.every(Boolean) && (
                <button type="button" className={styles.primary} data-pick-open-all="" onClick={controls.onOpenAll}>
                  동시에 열기
                </button>
              )}
              <button type="button" className={mix ? styles.plain : styles.primary} disabled={controls.busy || controls.left === 0} data-pick-again="" onClick={controls.onAgain}>
                {mix ? '다시 섞기' : controls.left === 0 ? '모두 뽑았어요' : '이어서 뽑기'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
