import { useLayoutEffect, useRef, useState } from 'react'
import styles from './BoardPage.module.css'

/**
 * 툴바 버튼 옆에 뜨는 창의 틀. 버튼(anchor) 옆, 캔버스 쪽에 놓고 판서 영역(container) 밖으로 나가지 않게 한다.
 * @param {{ anchor: HTMLElement | null, container: HTMLElement | null, side: 'left' | 'right' | 'top', label: string, children: any, className?: string }} props
 */
export default function Popover({ anchor, container, side, label, children, className = '' }) {
  const ref = useRef(null)
  const [pos, setPos] = useState(null)

  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current
      if (!el || !anchor || !container) return
      const a = anchor.getBoundingClientRect()
      const c = container.getBoundingClientRect()
      const w = el.offsetWidth
      const h = el.offsetHeight
      const gap = 12
      const margin = 8
      let left
      let top
      if (side === 'top') {
        top = a.top - c.top - gap - h
        left = a.left - c.left + a.width / 2 - w / 2
      } else {
        top = a.top - c.top + a.height / 2 - h / 2
        left = side === 'left' ? a.left - c.left - gap - w : a.right - c.left + gap
      }
      left = Math.max(margin, Math.min(left, c.width - w - margin))
      top = Math.max(margin, Math.min(top, c.height - h - margin))
      setPos((old) => (old && old.left === left && old.top === top ? old : { left, top }))
    }
    place()
    const ro = new ResizeObserver(place)
    if (ref.current) ro.observe(ref.current)
    if (container) ro.observe(container)
    return () => ro.disconnect()
  }, [anchor, container, side])

  return (
    <div
      ref={ref}
      data-popup=""
      role="dialog"
      aria-label={label}
      className={`${styles.popover} ${className}`}
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: 'hidden' }}
    >
      {children}
    </div>
  )
}
