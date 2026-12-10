import { useLayoutEffect, useRef } from 'react'

/**
 * 자료의 작은 그림. 다크 모드에서 색이 뒤집히지 않게 <canvas>에 엔진이 직접 그린다 (design 10장 4번).
 * 처음 그릴 때와 thumbSeq가 바뀔 때(썸네일 준비됨) 다시 그린다.
 * @param {{ engine: object, materialId: string, thumbSeq: number, status: string, className?: string }} props
 */
export default function Thumb({ engine, materialId, thumbSeq, status, className }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas || !engine) return undefined
    const paint = () => {
      const dpr = window.devicePixelRatio || 1
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr))
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr))
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      engine.drawThumbnail(materialId, canvas)
    }
    paint()
    // GPU가 죽었다 살아나면 이 캔버스의 그림도 지워진다. 그때 다시 그린다
    canvas.addEventListener('contextrestored', paint)
    return () => canvas.removeEventListener('contextrestored', paint)
  }, [engine, materialId, thumbSeq, status])
  return <canvas ref={ref} className={className} aria-hidden="true" />
}
