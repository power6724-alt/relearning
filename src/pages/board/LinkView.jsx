import { useEffect, useRef, useState } from 'react'
import { siteName, youtubeEmbed, youtubeTeacherEmbed } from '../../lib/links.js'
import Icon from './icons.jsx'
import { useBoardState } from './useBoardState.js'
import styles from './LinkView.module.css'

const RATIO = 16 / 9

/**
 * 유튜브 영상 틀: 판서 영역 안에 16:9로 가장 크게 놓는다 (재생은 기기마다 따로. 18.5).
 * 전체 화면은 allow의 fullscreen으로 허락한다 (allowFullScreen을 같이 쓰면 크롬이 "allow가 이긴다"고 경고한다).
 */
function VideoFrame({ link, teacher }) {
  const boxRef = useRef(null)
  const [size, setSize] = useState(null) // { w, h } px
  useEffect(() => {
    const box = boxRef.current
    if (!box) return undefined
    const measure = () => {
      const w = Math.floor(Math.min(box.clientWidth, box.clientHeight * RATIO))
      const next = w > 0 ? { w, h: Math.floor(w / RATIO) } : null
      setSize((old) => (old && next && old.w === next.w && old.h === next.h ? old : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(box)
    return () => ro.disconnect()
  }, [])
  return (
    <div ref={boxRef} className={styles.frameBox}>
      {size && (
        <iframe
          key={link.videoId}
          className={styles.frame}
          src={teacher ? youtubeTeacherEmbed(link.videoId) : youtubeEmbed(link.videoId)}
          title={link.title}
          width={size.w}
          height={size.h}
          allow="encrypted-media; picture-in-picture; fullscreen"
          referrerPolicy="strict-origin-when-cross-origin"
          data-youtube-frame={link.videoId}
        />
      )}
    </div>
  )
}

/** 선생님 화면(TV)에서만 트는 유튜브: 학생 태블릿에는 영상 대신 안내만 */
function TvCard({ link }) {
  return (
    <div className={styles.cardBox}>
      <div className={styles.card} data-tv-only="">
        <span className={styles.cardIcon}>
          <Icon name="play" size={30} />
        </span>
        <h2 className={styles.cardTitle}>선생님 화면(TV)을 보세요</h2>
        <p className={styles.cardAddress}>{link.title}</p>
        <p className={styles.cardNote}>이 영상은 교실 TV로 함께 봐요.</p>
      </div>
    </div>
  )
}

/** 웹 주소 카드: 제목, 주소, [새 창에서 열기]. 많은 사이트가 틀 안에 넣는 것을 막아서 틀로 넣지 않는다 (18.5) */
function LinkCard({ link }) {
  return (
    <div className={styles.cardBox}>
      <div className={styles.card} data-link-card="">
        <span className={styles.cardIcon}>
          <Icon name="link" size={30} />
        </span>
        <h2 className={styles.cardTitle}>{link.title}</h2>
        <p className={styles.cardAddress} data-link-address="">
          {link.url}
        </p>
        <button type="button" className={styles.openBtn} data-open-link="" onClick={() => window.open(link.url, '_blank', 'noopener')}>
          <Icon name="external" size={20} />
          새 창에서 열기
        </button>
        <p className={styles.cardNote}>{siteName(link.url)} 화면은 새 창(탭)에서 열려요. 다 보면 이 화면으로 돌아와 주세요.</p>
      </div>
    </div>
  )
}

/**
 * 링크 자료(유튜브·웹 주소)를 볼 때 판서 영역을 덮는 화면 (design 18.5). 그 밖의 자료에서는 아무것도 그리지 않는다.
 * 툴바·띠·알림은 이 위에 그대로 남는다. 펜·지우개는 엔진이 받지 않는다(필기 층이 없다).
 * @param {{ engine: object, position: 'right' | 'left' | 'bottom', role?: 'solo' | 'teacher' | 'student' }} props position: 툴바 위치 (그쪽은 비워 둔다)
 */
export default function LinkView({ engine, position, role = 'solo' }) {
  const link = useBoardState(engine, (s) => s.link)
  const ref = useRef(null)
  // 휠은 판서 영역(엔진)으로 넘기지 않는다: 보이지 않는 판이 확대되지 않게, 카드가 넘치면 카드가 스크롤되게
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const stop = (e) => e.stopPropagation()
    el.addEventListener('wheel', stop, { passive: true })
    return () => el.removeEventListener('wheel', stop)
  }, [link])
  if (!link) return null
  const video = link.kind === 'youtube'
  return (
    <div ref={ref} className={`${styles.view} ${video ? styles.video : ''}`} data-link-view={link.kind} data-rail-side={position}>
      {video ? role === 'student' && link.tvOnly ? <TvCard link={link} /> : <VideoFrame link={link} teacher={role !== 'student'} /> : <LinkCard link={link} />}
    </div>
  )
}
