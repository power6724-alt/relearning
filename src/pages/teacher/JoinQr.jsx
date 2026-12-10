import { useMemo, useState } from 'react'
import { qrPath } from '../../lib/qr.js'
import { copyText } from '../board/clipboard.js'
import styles from './teacher.module.css'

/** QR 그림 (흰 바탕에 검은 점) */
function QrImage({ qr, className, label }) {
  return (
    <svg className={className} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="#fff" />
      <path d={qr.d} fill="#000" />
    </svg>
  )
}

/**
 * 학생 입장 QR (docs/board-design.md 17.7): 입장 주소(/j/{입장코드})의 QR, [주소 복사], [크게 보기](인쇄·TV용).
 * 선생님의 모든 반이 같은 주소를 쓴다(학생이 들어와서 반을 고른다).
 * @param {{ code: string }} props code: 내 입장 코드
 */
export default function JoinQr({ code }) {
  const address = `${window.location.origin}/j/${code}`
  const qr = useMemo(() => {
    try {
      return qrPath(address)
    } catch {
      return null // 주소가 너무 길면 그림 없이 주소만 보여 준다
    }
  }, [address])
  const [copied, setCopied] = useState(null) // true: 복사함, false: 복사가 안 되는 곳(주소 칸에서 직접 복사한다)
  const [big, setBig] = useState(false)
  return (
    <section className={styles.panel} data-join-qr="">
      <h2 className={styles.subheading}>학생 입장 QR</h2>
      <div className={styles.qrBox}>
        {qr && <QrImage qr={qr} className={styles.qr} label="학생 입장 QR 코드" />}
        <div className={styles.qrSide}>
          <p>학생은 이 QR 코드를 찍거나 아래 주소를 열어, 반을 고르고 번호와 핀번호로 들어와요. 내 반이 모두 같은 QR을 써요.</p>
          <input className={styles.address} readOnly value={address} aria-label="학생 입장 주소" data-join-address="" onFocus={(e) => e.target.select()} />
          <div className={styles.row}>
            <button type="button" className={styles.plain} data-copy-join="" onClick={async () => setCopied(await copyText(address))}>
              {copied ? '복사했어요' : '주소 복사'}
            </button>
            {qr && (
              <button type="button" className={styles.plain} data-big-qr="" onClick={() => setBig(true)}>
                크게 보기
              </button>
            )}
          </div>
          {copied === false && <p className={`${styles.muted} ${styles.small}`}>여기서는 복사가 안 돼요. 주소 칸을 길게 눌러 복사해 주세요.</p>}
        </div>
      </div>
      {big && qr && (
        <div className={styles.bigQr} role="dialog" aria-modal="true" aria-label="학생 입장 QR 크게 보기" data-big-qr-view="">
          <button type="button" className={`${styles.plain} ${styles.bigClose}`} onClick={() => setBig(false)}>
            닫기
          </button>
          <p className={styles.bigTitle}>QR 코드를 찍고 들어오세요</p>
          <QrImage qr={qr} label="학생 입장 QR 코드" />
          <p className={styles.bigAddress}>{address}</p>
        </div>
      )}
    </section>
  )
}
