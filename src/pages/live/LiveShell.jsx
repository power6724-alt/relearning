import { Link } from 'react-router'
import Brand from '../../components/Brand.jsx'
import Credit from '../../components/Credit.jsx'
import styles from './live.module.css'

/**
 * 판서 화면 밖 화면들(선생님 화면, 학생·게스트 입장, 들어가는 중, 못 들어감)의 공통 틀: 위에 앱 이름, 아래에 제작자.
 * @param {{ children: import('react').ReactNode }} props
 */
export default function LiveShell({ children }) {
  return (
    <div className={styles.page}>
      <header>
        <Link to="/" className={styles.home} aria-label="처음 화면으로">
          <Brand />
        </Link>
      </header>
      <main className={styles.main}>{children}</main>
      <footer className={styles.footer}>
        <Credit />
      </footer>
    </div>
  )
}
