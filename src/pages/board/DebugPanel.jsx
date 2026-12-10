import { useEffect, useState } from 'react'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

/** 중첩된 객체를 "a.b: 값" 줄들로 편다 */
function flatten(value, prefix = '', out = []) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out)
  } else {
    let shown = value
    if (Array.isArray(value)) shown = value.length > 20 ? `[${value.length}개] ${JSON.stringify(value.slice(-20))}` : JSON.stringify(value)
    else if (typeof value === 'number' && !Number.isInteger(value)) shown = Number(value.toFixed(3))
    out.push(`${prefix}: ${shown}`)
  }
  return out
}

/**
 * 점검용 숫자판 (?debug=1). 실제 태블릿에서 펜 점 개수·캔버스 크기 등을 보는 곳.
 * @param {{ engine: object, onToast: (message: string) => void }} props
 */
export default function DebugPanel({ engine, onToast }) {
  const pressure = useBoardState(engine, (s) => s.settings.pressure)
  const [text, setText] = useState('')
  useEffect(() => {
    const read = () => {
      let lines
      try {
        lines = flatten(engine.getDebugStats())
      } catch (err) {
        lines = [`getDebugStats 오류: ${err?.message || err}`]
      }
      setText([`userAgent: ${navigator.userAgent}`, ...lines].join('\n'))
    }
    read()
    const timer = setInterval(read, 500)
    return () => clearInterval(timer)
  }, [engine])

  const copy = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('no clipboard')
      await navigator.clipboard.writeText(text)
      onToast('숫자판 내용을 복사했어요.')
    } catch {
      onToast('이 주소(http)에서는 복사할 수 없어요. https 주소에서 다시 해 주세요.')
    }
  }

  return (
    <div className={styles.debugPanel} data-debug-panel="">
      <div className={styles.debugButtons}>
        <button
          type="button"
          className={`${styles.debugBtn} ${pressure ? styles.selected : ''}`}
          aria-pressed={pressure}
          onClick={() => engine.setSetting('pressure', !pressure)}
        >
          필압 반영 {pressure ? '켬' : '끔'}
        </button>
        <button type="button" className={styles.debugBtn} onClick={copy}>
          복사
        </button>
      </div>
      <pre className={styles.debugText}>{text}</pre>
    </div>
  )
}
