import styles from './check.module.css'

/** 점검 페이지의 칸 하나: 제목 + 오른쪽 상태 표시 + 내용 */
export default function CheckCard({ title, status, wide = false, children }) {
  return (
    <section className={wide ? `${styles.card} ${styles.wide}` : styles.card}>
      <header className={styles.cardHeader}>
        <h2 className={styles.cardTitle}>{title}</h2>
        {status}
      </header>
      {children}
    </section>
  )
}
