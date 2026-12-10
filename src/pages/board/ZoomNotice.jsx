import { createPortal } from 'react-dom'
import styles from './BoardPage.module.css'

/**
 * 화면 전체가 브라우저 확대(핀치)로 커져 있을 때 보이는 띠. 판서 화면 바깥(body 바로 아래)에 붙여서,
 * 이 띠 위에서는 두 손가락으로 오므려 원래 크기로 돌릴 수 있다(touch-action: pinch-zoom).
 * @param {{ zoom: { scale: number, offsetLeft: number, offsetTop: number, width: number } }} props
 */
export default function ZoomNotice({ zoom }) {
  const k = 1 / zoom.scale // 확대된 만큼 글자를 줄여 늘 같은 크기로 보이게
  return createPortal(
    <div
      className={styles.zoomNotice}
      role="alert"
      data-zoom-notice=""
      style={{ left: zoom.offsetLeft, top: zoom.offsetTop, width: zoom.width, fontSize: 15 * k, padding: `${12 * k}px ${16 * k}px` }}
    >
      화면 전체가 확대되어 있습니다. 이 띠를 두 손가락으로 오므려 원래 크기로 돌려 주세요.
    </div>,
    document.body,
  )
}
