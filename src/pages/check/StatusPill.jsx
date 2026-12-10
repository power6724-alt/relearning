import styles from './check.module.css'

const TONE_CLASS = {
  ok: styles.pillOk,
  bad: styles.pillBad,
  wait: styles.pillWait,
  idle: '',
}

/** 동그란 점이 붙은 상태 표시. tone: ok(초록) · bad(빨강) · wait(주황) · idle(회색) */
export default function StatusPill({ tone = 'idle', children }) {
  return <span className={`${styles.pill} ${TONE_CLASS[tone] ?? ''}`}>{children}</span>
}
