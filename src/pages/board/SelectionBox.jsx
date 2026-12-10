import { useEffect, useRef, useState } from 'react'
import { OBJECTS } from '../../board/config.js'
import Icon from './icons.jsx'
import { ColorRow, TextSizeRow } from './MorePopup.jsx'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

/**
 * 고른 물건(텍스트·메모·그림)의 테두리·손잡이·작은 막대 (design 15.8, 그림은 25장: [회전] [삭제]). 오버레이 안에 판 좌표(bu)로 놓는다.
 * 편집하는 동안에는 그리지 않는다 (편집 창이 자기 테두리를 가진다).
 * @param {{ engine: object, stageEl: HTMLElement | null, onDelete: () => void }} props
 */
export default function SelectionLayer({ engine, stageEl, onDelete }) {
  const selection = useBoardState(engine, (s) => s.selection)
  const editing = useBoardState(engine, (s) => s.editing)
  if (!selection || editing) return null
  // 다른 물건을 고르면 열려 있던 색·크기 목록은 닫힌 채로 새로 시작한다
  return <SelectionBox key={selection.id} engine={engine} selection={selection} stageEl={stageEl} onDelete={onDelete} />
}

const KIND_TEXT = { text: '텍스트', memo: '메모', image: '이미지' }
const GAP_PX = 12 // 물건과 막대 사이 (화면 px)
const OUTSET_PX = 3 // 테두리를 물건 밖으로 띄우는 거리 (화면 px)
const PROBE_PX = 64 // 막대 높이 + 틈. 물건 위로 이만큼이 판서 영역 안에 있어야 막대를 위에 둔다

function SelectionBox({ engine, selection, stageEl, onDelete }) {
  const { kind, rect } = selection
  const [menu, setMenu] = useState(null) // 'color' | 'size' | null
  const [below, setBelow] = useState(false)
  const [shift, setShift] = useState(0) // 막대를 옆으로 미는 거리 (화면 px). 판서 영역 왼쪽·오른쪽 밖으로 나가지 않게
  const probeRef = useRef(null)
  const barRef = useRef(null)
  const shiftRef = useRef(0)

  // 막대 자리(물건 바로 위)가 판서 영역 위쪽 밖으로 나가면 막대를 물건 아래에 붙인다.
  // 화면 이동·확대는 React를 거치지 않으므로, 그 자리에 둔 보이지 않는 막대기를 IntersectionObserver로 지켜본다
  useEffect(() => {
    const probe = probeRef.current
    if (!probe || !stageEl || typeof IntersectionObserver !== 'function') return undefined
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1]
        if (!e.rootBounds) return
        setBelow(e.intersectionRatio < 0.999 && e.boundingClientRect.top < e.rootBounds.top + 1)
      },
      { root: stageEl, threshold: [0, 0.5, 0.999, 1] },
    )
    io.observe(probe)
    return () => io.disconnect()
  }, [stageEl])

  // 막대가 판서 영역의 왼쪽·오른쪽 밖으로 잘리면(판 가장자리의 물건) 안쪽으로 민다. 잘리지 않으면 가운데로 돌려놓는다
  useEffect(() => {
    const bar = barRef.current
    if (!bar || !stageEl || typeof IntersectionObserver !== 'function') return undefined
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[entries.length - 1]
        const root = e.rootBounds
        if (!root) return
        const left0 = e.boundingClientRect.left - shiftRef.current
        const right0 = e.boundingClientRect.right - shiftRef.current
        let next = 0
        if (left0 < root.left + 4) next = root.left + 4 - left0
        else if (right0 > root.right - 4) next = root.right - 4 - right0
        next = Math.round(next)
        if (next !== shiftRef.current) {
          shiftRef.current = next
          setShift(next)
        }
      },
      { root: stageEl, threshold: Array.from({ length: 21 }, (_, i) => i / 20) },
    )
    io.observe(bar)
    return () => io.disconnect()
  }, [stageEl])

  const colors = kind === 'text' ? OBJECTS.textColors : OBJECTS.memoColors
  const toggle = (name) => setMenu((m) => (m === name ? null : name))
  // 고르면 목록을 닫는다 (목록이 물건을 가리고 있으므로)
  const pickStyle = (patch) => {
    setMenu(null)
    engine.setObjectStyle(kind, patch)
  }
  // translate는 scale(--inv) 안쪽이라 px가 곧 화면 px다
  const dx = `calc(-50% + ${shift}px)`
  const barStyle = below
    ? { left: rect.x + rect.w / 2, top: rect.y + rect.h, transform: `scale(var(--inv, 1)) translate(${dx}, ${GAP_PX + 6}px)` }
    : { left: rect.x + rect.w / 2, top: rect.y, transform: `scale(var(--inv, 1)) translate(${dx}, calc(-100% - ${GAP_PX}px))` }

  return (
    <>
      {/* 점선 테두리: 물건보다 화면에서 3px 바깥. 선 두께와 점선 간격은 --inv로 화면에서 같다 */}
      <svg
        className={styles.selOutline}
        style={{
          left: `calc(${rect.x}px - ${OUTSET_PX}px * var(--inv, 1))`,
          top: `calc(${rect.y}px - ${OUTSET_PX}px * var(--inv, 1))`,
          width: `calc(${rect.w}px + ${2 * OUTSET_PX}px * var(--inv, 1))`,
          height: `calc(${rect.h}px + ${2 * OUTSET_PX}px * var(--inv, 1))`,
        }}
        data-selection-box={kind}
        aria-hidden="true"
        focusable="false"
      >
        <rect x="0" y="0" width="100%" height="100%" fill="none" stroke="currentColor" className={styles.selOutlineRect} />
      </svg>
      <div
        className={styles.selHandle}
        style={{ left: rect.x + rect.w, top: rect.y + rect.h, width: OBJECTS.handleDrawPx, height: OBJECTS.handleDrawPx }}
        data-selection-handle=""
        aria-hidden="true"
      />
      <div
        ref={probeRef}
        className={styles.selProbe}
        style={{ left: rect.x + rect.w / 2, top: rect.y, height: PROBE_PX }}
        aria-hidden="true"
      />
      <div ref={barRef} className={styles.actionBar} style={barStyle} role="toolbar" aria-label={KIND_TEXT[kind]} data-action-bar={below ? 'below' : 'above'}>
        <div className={styles.actionRow}>
          {kind === 'image' ? (
            <button type="button" className={styles.actionBtn} data-action="rotate" onClick={() => engine.rotateSelection()}>
              <Icon name="rotateRight" size={18} />
              <span>회전</span>
            </button>
          ) : (
            <>
              <button type="button" className={styles.actionBtn} data-action="edit" onClick={() => engine.editSelection()}>
                <Icon name="edit" size={18} />
                <span>편집</span>
              </button>
              <button type="button" className={`${styles.actionBtn} ${menu === 'color' ? styles.selected : ''}`} aria-expanded={menu === 'color'} data-action="color" onClick={() => toggle('color')}>
                <span>색</span>
                <Icon name="caretDown" size={16} />
              </button>
            </>
          )}
          {kind === 'text' && (
            <button type="button" className={`${styles.actionBtn} ${menu === 'size' ? styles.selected : ''}`} aria-expanded={menu === 'size'} data-action="size" onClick={() => toggle('size')}>
              <span>크기</span>
              <Icon name="caretDown" size={16} />
            </button>
          )}
          <button type="button" className={styles.actionBtn} data-action="delete" onClick={onDelete}>
            <Icon name="trash" size={18} />
            <span>삭제</span>
          </button>
        </div>
        {menu === 'color' && (
          <div className={styles.actionMenu} data-action-menu="color">
            <ColorRow colors={colors} value={selection.color} onPick={(color) => pickStyle({ color })} />
          </div>
        )}
        {menu === 'size' && kind === 'text' && (
          <div className={styles.actionMenu} data-action-menu="size">
            <TextSizeRow value={selection.size} onPick={(size) => pickStyle({ size })} />
          </div>
        )}
      </div>
    </>
  )
}
