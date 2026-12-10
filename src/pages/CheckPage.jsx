import { Link } from 'react-router'
import Brand from '../components/Brand.jsx'
import Credit from '../components/Credit.jsx'
import DeviceInfo from './check/DeviceInfo.jsx'
import FocusCheck from './check/FocusCheck.jsx'
import PenCheck from './check/PenCheck.jsx'
import RealtimeCheck from './check/RealtimeCheck.jsx'
import styles from './CheckPage.module.css'

// 기기 점검 페이지 (개발용).
// 교사 태블릿, 학생 태블릿, 교실 PC에서 각각 열어 보고, 결과 화면을 캡처해 두면 문제를 찾을 때 쓴다.
export default function CheckPage() {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link to="/" className={styles.homeLink} aria-label="처음 화면으로">
          <Brand />
        </Link>
        <h1 className={styles.title}>기기 점검</h1>
      </header>

      <p className={styles.intro}>
        교사용 갤럭시탭, 학생용 갤럭시탭 S6, 교실 PC에서 이 페이지를 각각 열어 확인해 주세요. 결과 화면을
        캡처해 두면 문제가 생겼을 때 원인을 찾는 데 도움이 됩니다.
      </p>

      <div className={styles.grid}>
        <RealtimeCheck />
        <FocusCheck />
        <DeviceInfo />
        <PenCheck />
      </div>

      <footer className={styles.footer}>
        <Credit />
      </footer>
    </div>
  )
}
