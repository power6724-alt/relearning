import styles from './tools.module.css'

/** 종 그림 (집중벨). 학생 화면을 덮을 때는 흔들린다 */
export default function BellPicture({ size = 112 }) {
  return (
    <svg className={styles.bellPicture} viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      <path d="M32 8a4 4 0 0 1 4 4v1.5C44.5 15.5 49 22 49 30v10l5 7v3H10v-3l5-7V30c0-8 4.5-14.5 13-16.5V12a4 4 0 0 1 4-4z" fill="#f5b83d" />
      <path d="M10 47h44v3H10z" fill="#d98e1f" />
      <circle cx="32" cy="55" r="5" fill="#d98e1f" />
      <path d="M9 22c1.500-5 4-9 8-12M55 22c-1.500-5-4-9-8-12" fill="none" stroke="#f2668b" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}
