import { CREATOR } from '../config/app.js'
import styles from './Credit.module.css'

/** 화면 아래 제작자 표시: "제작 · 원곡고등학교 박종민" */
export default function Credit() {
  return <p className={styles.credit}>제작 · {CREATOR}</p>
}
