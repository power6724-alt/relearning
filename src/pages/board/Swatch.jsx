import { useLayoutEffect, useRef } from 'react'
import { UI } from '../../board/config.js'

/**
 * 색 견본. 다크 모드에서 CSS 색이 바뀌지 않게 <canvas>에 직접 칠한다 (design 10장 4번).
 * 흰 바탕 → 1px 테두리 → 안쪽에 색 원.
 * @param {{ color: string, size?: number, className?: string }} props
 */
export default function Swatch({ color, size = 22, className }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas) return undefined
    const paint = () => {
      const dpr = window.devicePixelRatio || 1
      const px = Math.round(size * dpr)
      canvas.width = px
      canvas.height = px
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const r = px / 2
      ctx.clearRect(0, 0, px, px)
      ctx.beginPath()
      ctx.arc(r, r, r, 0, Math.PI * 2)
      ctx.fillStyle = '#FFFFFF'
      ctx.fill()
      ctx.beginPath()
      ctx.arc(r, r, r - dpr / 2, 0, Math.PI * 2)
      ctx.lineWidth = dpr
      ctx.strokeStyle = UI.swatchBorder
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(r, r, r - 3 * dpr, 0, Math.PI * 2)
      ctx.fillStyle = color
      ctx.fill()
    }
    paint()
    // GPU가 죽었다 살아나면(다른 앱에 다녀온 뒤 등) 이 작은 캔버스의 그림도 지워진다. 그때 다시 칠한다
    canvas.addEventListener('contextrestored', paint)
    return () => canvas.removeEventListener('contextrestored', paint)
  }, [color, size])
  return <canvas ref={ref} className={className} style={{ width: size, height: size, display: 'block' }} data-color={color} aria-hidden="true" />
}
