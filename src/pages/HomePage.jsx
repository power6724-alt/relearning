import { Link } from 'react-router'
import Brand from '../components/Brand.jsx'
import Credit from '../components/Credit.jsx'
import { APP_NAME, APP_NAME_MEANING, UPSTREAM_REPO } from '../config/app.js'
import { DEMO } from '../lib/demo.js'
import styles from './HomePage.module.css'

// 처음 화면 (docs/board-design.md 17.7 "홈").
// 학생 입구: .env.local의 VITE_HOME_JOIN(선생님의 입장 코드, 'j' + 7글자)이 있으면 [학생 입장] 단추가 그 반 고르기 화면으로 간다.
// 없으면 "교실의 QR 코드로 들어와요" 안내만 (2026-12-03 사용자 요청: 단톡방에 첫 화면 주소만 보내도 들어오게).
// 선생님 로그인은 작은 글씨 링크로만 둔다(호기심에 구글 로그인을 누르는 학생을 줄인다).
const HOME_JOIN = /^j[a-hjkmnp-z2-9]{7}$/.test(String(import.meta.env.VITE_HOME_JOIN ?? '').trim()) ? String(import.meta.env.VITE_HOME_JOIN).trim() : null

export default function HomePage() {
  return (
    <div className={styles.page}>
      <header>
        <Brand />
      </header>

      <main className={styles.main}>
        <section className={styles.hero}>
          <h1 className={styles.title}>
            {APP_NAME} <span className={styles.titleEn}>{APP_NAME_MEANING}</span>
          </h1>
          <p className={styles.lead}>{DEMO ? '체험판이에요. [판서 연습]에서 펜·형광펜·자료 탭을 써 볼 수 있어요.' : HOME_JOIN ? '학생은 [학생 입장]을 눌러 우리 반을 골라요.' : '학생은 교실의 QR 코드로 들어와요.'}</p>
        </section>

        {HOME_JOIN && !DEMO && (
          <div className={styles.actions}>
            <Link to={`/j/${HOME_JOIN}`} className={styles.practice} data-home-join="">
              학생 입장
            </Link>
            <span className={styles.practiceNote}>선생님이 수업을 열면 번호와 핀번호로 들어갈 수 있어요.</span>
          </div>
        )}

        <div className={styles.actions}>
          <Link to="/board" className={HOME_JOIN ? styles.practicePlain : styles.practice}>
            판서 연습
          </Link>
          <span className={styles.practiceNote}>PDF를 열고 S펜으로 써 보는 화면이에요.</span>
        </div>

        {DEMO && (
          <div className={styles.actions} data-demo-home="">
            <a href={`https://github.com/${UPSTREAM_REPO}/blob/main/docs/install.md`} className={styles.practicePlain} target="_blank" rel="noreferrer">
              내 리러닝 만들기
            </a>
            <span className={styles.practiceNote}>수업에 쓰려면 선생님마다 내 리러닝을 만들어요. 무료이고, 학생 정보는 선생님의 Firebase에만 저장돼요.</span>
          </div>
        )}
      </main>

      <footer className={styles.footer}>
        {!DEMO && (
          <nav className={styles.smallLinks} aria-label="그 밖의 화면">
            <Link to="/t">선생님 로그인</Link>
            <span aria-hidden="true">·</span>
            <Link to="/check">기기 점검</Link>
          </nav>
        )}
        <Credit usage />
      </footer>
    </div>
  )
}
