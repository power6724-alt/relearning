import { CREATOR } from '../config/app.js'
import styles from './Credit.module.css'

/**
 * 화면 아래 제작자 표시: "제작 · 원곡고등학교 박종민"
 * usage: 옆에 [이용 안내] 링크를 붙인다 (public/usage.html, 첫 화면에서만)
 */
export default function Credit({ usage = false }) {
  return (
    <p className={styles.credit}>
      제작 · {CREATOR}
      {usage && (
        <>
          {' · '}
          <a href="/usage.html" target="_blank" rel="noreferrer" data-usage-link="">
            이용 안내
          </a>
        </>
      )}
    </p>
  )
}
