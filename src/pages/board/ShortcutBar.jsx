import Icon from './icons.jsx'
import { useBoardState } from './useBoardState.js'
import Swatch from './Swatch.jsx'
import DashLine from './DashLine.jsx'
import { DASH_LABELS } from './dash.js'
import styles from './BoardPage.module.css'

const OBJECT_CELLS = [
  { tool: 'text', label: '텍스트' },
  { tool: 'memo', label: '메모' },
]

/**
 * 도구 바로가기: 지금 펜 종류의 최근 굵기 3 │ 선 모양 2 │ 색 3 │ 텍스트·메모 │ 접기. 누르면 그 값으로 바꾸지만 순서는 그대로.
 * @param {{ engine: object }} props
 */
export default function ShortcutBar({ engine }) {
  const settings = useBoardState(engine, (s) => s.settings)
  const penKind = useBoardState(engine, (s) => s.penKind)
  const pen = useBoardState(engine, (s) => s.pens[s.penKind])
  const fav = useBoardState(engine, (s) => s.favorites[s.penKind])
  const tool = useBoardState(engine, (s) => s.tool)
  if (!settings.shortcutBar) return null
  const toggle = () => engine.setSetting('shortcutBarFolded', !settings.shortcutBarFolded)

  if (settings.shortcutBarFolded) {
    return (
      <button
        type="button"
        className={styles.shortcutFolded}
        aria-label="툴바 접기/펼치기"
        aria-expanded="false"
        title="도구 바로가기 펼치기"
        data-shortcut-folded=""
        onClick={toggle}
      >
        <Icon name="chevronLeft" size={18} />
      </button>
    )
  }
  const pick = (patch) => engine.setPenOption(penKind, patch)
  return (
    <div className={styles.shortcutBar} role="toolbar" aria-label="도구 바로가기" data-pen-kind={penKind}>
      {fav.widths.map((w, i) => (
        <button
          key={`w${i}`}
          type="button"
          className={`${styles.cell} ${pen.width === w ? styles.selected : ''}`}
          aria-pressed={pen.width === w}
          aria-label={`굵기 ${w}pt`}
          data-width={w}
          onClick={() => pick({ width: w })}
        >
          <span className={styles.widthDot} style={{ width: Math.min(3 + w, 14), height: Math.min(3 + w, 14) }} />
          <span className={styles.cellText}>{w}pt</span>
        </button>
      ))}
      <span className={styles.barSep} aria-hidden="true" />
      {fav.dashes.map((d, i) => (
        <button
          key={`d${i}`}
          type="button"
          className={`${styles.cell} ${pen.dash === d ? styles.selected : ''}`}
          aria-pressed={pen.dash === d}
          aria-label={DASH_LABELS[d]}
          data-dash={d}
          onClick={() => pick({ dash: d })}
        >
          <DashLine dash={d} />
        </button>
      ))}
      <span className={styles.barSep} aria-hidden="true" />
      {fav.colors.map((c, i) => (
        <button
          key={`c${i}`}
          type="button"
          className={`${styles.cell} ${pen.color === c ? styles.selected : ''}`}
          aria-pressed={pen.color === c}
          aria-label={`색 ${c}`}
          data-color={c}
          onClick={() => pick({ color: c })}
        >
          <Swatch color={c} size={22} />
        </button>
      ))}
      <span className={styles.barSep} aria-hidden="true" />
      {/* 텍스트·메모: 누르면 그 도구 (물건 하나를 놓으면 앞 도구로 돌아간다) */}
      {OBJECT_CELLS.map((c) => (
        <button
          key={c.tool}
          type="button"
          className={`${styles.cell} ${tool === c.tool ? styles.selected : ''}`}
          aria-pressed={tool === c.tool}
          aria-label={c.label}
          title={c.label}
          data-object-tool={c.tool}
          onClick={() => engine.setTool(c.tool)}
        >
          <Icon name={c.tool} size={22} />
        </button>
      ))}
      <span className={styles.barSep} aria-hidden="true" />
      <button type="button" className={styles.foldBtn} aria-label="툴바 접기/펼치기" aria-expanded="true" title="도구 바로가기 접기" onClick={toggle}>
        <Icon name="chevronRight" size={18} />
      </button>
    </div>
  )
}
