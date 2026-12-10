import { useEffect, useRef } from 'react'
import { HIGHLIGHTER_WIDTHS, PEN_COLORS, PEN_WIDTHS } from '../../board/config.js'
import { useBoardState } from './useBoardState.js'
import Swatch from './Swatch.jsx'
import DashLine from './DashLine.jsx'
import { DASH_LABELS } from './dash.js'
import styles from './BoardPage.module.css'

/**
 * 펜·형광펜 설정 창: 굵기, 선 모양, 색(+ 직접 고르기). 고른 값은 도구 바로가기 맨 앞으로 간다(promote).
 * @param {{ engine: object, kind: 'pen' | 'highlighter' }} props
 */
export default function PenPopup({ engine, kind }) {
  const pen = useBoardState(engine, (s) => s.pens[kind])
  const widths = kind === 'pen' ? PEN_WIDTHS : HIGHLIGHTER_WIDTHS
  const choose = (patch) => engine.setPenOption(kind, patch, { promote: true })
  const custom = !PEN_COLORS.includes(pen.color)
  const colorRef = useRef(null)

  // 직접 고르기: 색을 끄는 동안(input)이 아니라 다 고른 뒤(change)에 한 번만 반영한다.
  // 끄는 동안 반영하면 중간 색들이 바로가기의 색을 하나씩 밀어낸다.
  useEffect(() => {
    const input = colorRef.current
    if (!input) return undefined
    const onChange = () => engine.setPenOption(kind, { color: input.value.toUpperCase() }, { promote: true })
    input.addEventListener('change', onChange)
    return () => input.removeEventListener('change', onChange)
  }, [engine, kind])

  return (
    <div className={styles.penPopup} data-pen-popup={kind}>
      <p className={styles.popTitle}>{kind === 'pen' ? '펜' : '형광펜'}</p>

      <p className={styles.popLabel}>굵기</p>
      <div className={styles.popRow} role="group" aria-label="굵기">
        {widths.map((w) => (
          <button
            key={w}
            type="button"
            className={`${styles.widthBtn} ${pen.width === w ? styles.selected : ''}`}
            aria-pressed={pen.width === w}
            aria-label={`굵기 ${w}pt`}
            data-width={w}
            onClick={() => choose({ width: w })}
          >
            <svg viewBox="0 0 40 22" width="40" height="22" aria-hidden="true">
              <line x1="8" y1="11" x2="32" y2="11" stroke="currentColor" strokeWidth={Math.min(w, 16)} strokeLinecap="round" />
            </svg>
            <span>{w}pt</span>
          </button>
        ))}
      </div>

      <p className={styles.popLabel}>선 모양</p>
      <div className={styles.popRow} role="group" aria-label="선 모양">
        {[0, 1, 2].map((d) => (
          <button
            key={d}
            type="button"
            className={`${styles.dashBtn} ${pen.dash === d ? styles.selected : ''}`}
            aria-pressed={pen.dash === d}
            aria-label={DASH_LABELS[d]}
            data-dash={d}
            onClick={() => choose({ dash: d })}
          >
            <DashLine dash={d} />
            <span>{DASH_LABELS[d]}</span>
          </button>
        ))}
      </div>

      <p className={styles.popLabel}>색</p>
      <div className={styles.popRow} role="group" aria-label="색">
        {PEN_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`${styles.colorBtn} ${pen.color === c ? styles.selected : ''}`}
            aria-pressed={pen.color === c}
            aria-label={`색 ${c}`}
            data-color={c}
            onClick={() => choose({ color: c })}
          >
            <Swatch color={c} size={24} />
          </button>
        ))}
        <label className={`${styles.colorBtn} ${styles.customColor} ${custom ? styles.selected : ''}`} title="색 직접 고르기">
          {custom ? <Swatch color={pen.color} size={24} /> : <span className={styles.customMark} aria-hidden="true">+</span>}
          <input ref={colorRef} type="color" className={styles.colorInput} defaultValue={pen.color.toLowerCase()} aria-label="색 직접 고르기" />
        </label>
      </div>
    </div>
  )
}
