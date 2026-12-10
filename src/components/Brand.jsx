import { APP_NAME } from '../config/app.js'
import styles from './Brand.module.css'

/** 리러닝 로고 + 이름 */
export default function Brand() {
  return (
    <span className={styles.brand}>
      <svg className={styles.mark} viewBox="0 0 32 32" aria-hidden="true">
        <rect className={styles.markBg} width="32" height="32" rx="8" />
        <path
          d="M8 21c3-8 6-10 8-6s4 4 8-6"
          fill="none"
          stroke="#fff"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span>{APP_NAME}</span>
    </span>
  )
}
