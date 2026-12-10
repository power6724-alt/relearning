import { useState } from 'react'
import { OBJECTS } from '../../board/config.js'
import Icon from './icons.jsx'
import { useBoardState } from './useBoardState.js'
import Swatch from './Swatch.jsx'
import styles from './BoardPage.module.css'

const KINDS = [
  { kind: 'memo', label: '메모' },
  { kind: 'text', label: '텍스트' },
]

/**
 * 텍스트 크기 버튼 줄. 고른 크기는 "40pt"처럼 보여 준다.
 * @param {{ value: number | undefined, onPick: (size: number) => void }} props
 */
export function TextSizeRow({ value, onPick }) {
  return (
    <div className={styles.popRow} role="group" aria-label="크기">
      {OBJECTS.textSizes.map((size) => (
        <button
          key={size}
          type="button"
          className={`${styles.sizeBtn} ${value === size ? styles.selected : ''}`}
          aria-pressed={value === size}
          aria-label={`크기 ${size}pt`}
          data-text-size={size}
          onClick={() => onPick(size)}
        >
          {size}pt
        </button>
      ))}
    </div>
  )
}

/**
 * 색 견본 버튼 줄 (텍스트 색 또는 메모 바탕색).
 * @param {{ colors: string[], value: string | undefined, onPick: (color: string) => void }} props
 */
export function ColorRow({ colors, value, onPick }) {
  return (
    <div className={styles.popRow} role="group" aria-label="색">
      {colors.map((c) => (
        <button
          key={c}
          type="button"
          className={`${styles.colorBtn} ${value === c ? styles.selected : ''}`}
          aria-pressed={value === c}
          aria-label={`색 ${c}`}
          data-color={c}
          onClick={() => onPick(c)}
        >
          <Swatch color={c} size={24} />
        </button>
      ))}
    </div>
  )
}

/**
 * ⊞ 더 보기 창 (design 15.8): 위에 [메모] [텍스트] (선생님의 수업 판이면 [이미지]도, 25장), 아래에 고른 쪽의 모양(다음에 만들 물건에 쓰인다).
 * @param {{ engine: object, onImage?: (() => void) | null }} props onImage: [이미지]를 눌렀을 때. 없으면 단추가 없다
 */
export default function MorePopup({ engine, onImage = null }) {
  const tool = useBoardState(engine, (s) => s.tool)
  const style = useBoardState(engine, (s) => s.objectStyle)
  // 텍스트·메모 도구가 아닐 때(창만 연 때)는 마지막으로 본 쪽의 모양을 보여 준다
  const [shown, setShown] = useState('text')
  const kind = tool === 'text' || tool === 'memo' ? tool : shown

  const pick = (k) => {
    setShown(k)
    engine.setTool(k)
  }

  return (
    <div className={styles.morePopup} data-more-popup="">
      <div className={styles.popRow}>
        {KINDS.map((k) => (
          <button
            key={k.kind}
            type="button"
            className={`${styles.kindBtn} ${tool === k.kind ? styles.selected : ''}`}
            aria-pressed={tool === k.kind}
            data-object-kind={k.kind}
            onClick={() => pick(k.kind)}
          >
            <Icon name={k.kind} size={22} />
            <span>{k.label}</span>
          </button>
        ))}
        {onImage && (
          <button type="button" className={styles.kindBtn} data-add-image="" onClick={onImage}>
            <Icon name="image" size={22} />
            <span>이미지</span>
          </button>
        )}
      </div>
      {kind === 'text' ? (
        <>
          <p className={styles.popLabel}>크기</p>
          <TextSizeRow value={style.text.size} onPick={(size) => engine.setObjectStyle('text', { size })} />
          <p className={styles.popLabel}>색</p>
          <ColorRow colors={OBJECTS.textColors} value={style.text.color} onPick={(color) => engine.setObjectStyle('text', { color })} />
        </>
      ) : (
        <>
          <p className={styles.popLabel}>메모 색</p>
          <ColorRow colors={OBJECTS.memoColors} value={style.memo.color} onPick={(color) => engine.setObjectStyle('memo', { color })} />
        </>
      )}
    </div>
  )
}
