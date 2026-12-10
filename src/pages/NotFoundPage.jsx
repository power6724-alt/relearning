import { Link } from 'react-router'
import Credit from '../components/Credit.jsx'
import styles from './NotFoundPage.module.css'

export default function NotFoundPage() {
  return (
    <div className={styles.page}>
      <main className={styles.main}>
        <h1 className={styles.title}>페이지를 찾을 수 없어요</h1>
        <p>주소가 맞는지 확인해 주세요.</p>
        <Link to="/" className={styles.home}>
          처음 화면으로
        </Link>
      </main>
      <footer>
        <Credit />
      </footer>
    </div>
  )
}
