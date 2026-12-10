import { useCallback, useEffect, useRef, useState } from 'react'
import Icon from './icons.jsx'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

// 순서와 이름은 design 9장. group이 바뀌는 곳에 구분선이 들어간다.
const RAIL_BUTTONS = [
  { id: 'pen', label: '펜', keys: 'Q', icon: 'pen', group: 'write' },
  { id: 'highlighter', label: '형광펜', keys: 'W', icon: 'highlighter', group: 'write' },
  { id: 'eraser', label: '지우개', keys: 'E', icon: 'eraser', group: 'write' },
  { id: 'move', label: '화면 이동', keys: 'Space', icon: 'move', group: 'move' },
  { id: 'zoomIn', label: '화면 확대', icon: 'zoomIn', group: 'zoom' },
  { id: 'fit', label: '화면에 맞춤', keys: 'F, R', icon: 'fit', group: 'zoom' },
  { id: 'zoomOut', label: '화면 축소', icon: 'zoomOut', group: 'zoom' },
  { id: 'more', label: '더 보기', icon: 'more', group: 'more' },
  { id: 'undo', label: '되돌리기', keys: 'Ctrl+Z', icon: 'undo', group: 'history' },
  { id: 'redo', label: '다시하기', keys: 'Ctrl+Y', icon: 'redo', group: 'history' },
]

const ZOOM_IDS = ['zoomIn', 'fit', 'zoomOut']
// 쓸 수 없을 때(선생님이 필기를 잠갔을 때) 남는 버튼 (design 16.7)
const VIEW_ONLY_IDS = ['move', 'zoomIn', 'fit', 'zoomOut', 'zoomGroup']
// 링크 자료를 보는 동안 누를 수 없는 버튼 (필기 층이 없다. design 18.5): 툴바는 그대로 두고 쓰기 도구만 잠근다
const WRITE_IDS = ['pen', 'highlighter', 'eraser', 'more', 'undo', 'redo']
const OBJECT_TOOLS = ['text', 'memo']
const nameOf = (b) => (b.keys ? `${b.label} (${b.keys})` : b.label)

/**
 * 캔버스 위에 떠 있는 그리기 툴바 (버튼 10개). 길어서 넘치면 안에서만 넘기고 양 끝에 화살표를 보인다.
 * @param {{
 *   engine: object, position: 'right' | 'left' | 'bottom', compactZoom: boolean, openPopup: string | null,
 *   onButton: (id: string, el: HTMLElement) => void, linkShown?: boolean,
 * }} props linkShown: 링크 자료(유튜브·웹 주소)를 보는 중이라 쓰기 도구를 잠근다
 */
export default function ToolRail({ engine, position, compactZoom, openPopup, onButton, linkShown = false }) {
  const tool = useBoardState(engine, (s) => s.tool)
  const canUndo = useBoardState(engine, (s) => s.canUndo)
  const canRedo = useBoardState(engine, (s) => s.canRedo)
  const canWrite = useBoardState(engine, (s) => s.canWrite)
  // 펜·형광펜 아이콘 밑의 짧은 줄: 그 도구가 기억하는 지금 색 (펜과 형광펜은 색을 따로 기억한다)
  const penInk = useBoardState(engine, (s) => s.pens.pen.color)
  const highlighterInk = useBoardState(engine, (s) => s.pens.highlighter.color)
  const vertical = position !== 'bottom'
  const scrollRef = useRef(null)
  const [ends, setEnds] = useState({ start: false, end: false })

  // 넘치는지, 어느 쪽 끝에 닿았는지 다시 잰다
  const measure = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const pos = vertical ? el.scrollTop : el.scrollLeft
    const max = vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth
    const next = { start: pos > 1, end: pos < max - 1 }
    setEnds((old) => (old.start === next.start && old.end === next.end ? old : next))
  }, [vertical])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return undefined
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (el.parentElement) ro.observe(el.parentElement.parentElement || el.parentElement)
    return () => ro.disconnect()
  }, [measure, compactZoom, canWrite])

  const scrollBy = (dir) => {
    const el = scrollRef.current
    if (!el) return
    const step = 120 * dir
    el.scrollBy(vertical ? { top: step, behavior: 'smooth' } : { left: step, behavior: 'smooth' })
  }

  let buttons = RAIL_BUTTONS
  if (compactZoom) {
    // 아래쪽 배치 + 좁은 화면: 확대·맞춤·축소를 "화면 확대" 하나로 접는다
    buttons = RAIL_BUTTONS.filter((b) => !ZOOM_IDS.includes(b.id) || b.id === 'zoomIn').map((b) =>
      b.id === 'zoomIn' ? { ...b, id: 'zoomGroup', label: '화면 확대' } : b,
    )
  }

  if (!canWrite) buttons = buttons.filter((b) => VIEW_ONLY_IDS.includes(b.id))

  const items = []
  buttons.forEach((b, i) => {
    if (i > 0 && buttons[i - 1].group !== b.group) items.push(<span key={`sep-${b.id}`} className={styles.railSep} aria-hidden="true" />)
    const isTool = ['pen', 'highlighter', 'eraser', 'move', 'more'].includes(b.id)
    // 더 보기는 텍스트·메모 도구일 때 선택된 모양 (design 15.8)
    const active = isTool && (b.id === 'more' ? OBJECT_TOOLS.includes(tool) : tool === b.id)
    const disabled = (linkShown && WRITE_IDS.includes(b.id)) || (b.id === 'undo' && !canUndo) || (b.id === 'redo' && !canRedo)
    const opensPopup = ['pen', 'highlighter', 'eraser', 'zoomGroup', 'more'].includes(b.id)
    items.push(
      <button
        key={b.id}
        type="button"
        className={`${styles.railBtn} ${active ? styles.selected : ''}`}
        title={nameOf(b)}
        aria-label={nameOf(b)}
        aria-pressed={isTool ? active : undefined}
        aria-expanded={opensPopup ? openPopup === b.id : undefined}
        data-rail={b.id}
        data-popup-trigger={opensPopup ? '' : undefined}
        disabled={disabled}
        onClick={(e) => onButton(b.id, e.currentTarget)}
      >
        <Icon name={b.icon} />
        {(b.id === 'pen' || b.id === 'highlighter') && (
          <span className={styles.toolInk} style={{ background: b.id === 'pen' ? penInk : highlighterInk }} data-tool-ink={b.id} aria-hidden="true" />
        )}
      </button>,
    )
  })

  const cls = position === 'left' ? styles.railLeft : position === 'bottom' ? styles.railBottom : styles.railRight
  return (
    <div className={`${styles.rail} ${cls}`} role="toolbar" aria-label="그리기 도구" data-tool-rail="" aria-orientation={vertical ? 'vertical' : 'horizontal'}>
      {ends.start && (
        <button type="button" className={styles.railArrow} aria-label="앞 도구 보기" onClick={() => scrollBy(-1)}>
          <Icon name={vertical ? 'chevronUp' : 'chevronLeft'} size={18} />
        </button>
      )}
      <div ref={scrollRef} className={styles.railScroll} onScroll={measure}>
        {items}
      </div>
      {ends.end && (
        <button type="button" className={styles.railArrow} aria-label="뒤 도구 보기" onClick={() => scrollBy(1)}>
          <Icon name={vertical ? 'chevronDown' : 'chevronRight'} size={18} />
        </button>
      )}
    </div>
  )
}
