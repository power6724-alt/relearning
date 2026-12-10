import { useEffect, useMemo, useRef, useState } from 'react'
import { db } from '../../lib/firebase.js'
import { qrPath } from '../../lib/qr.js'
import { closeGuestDoor, openGuestDoor, rotateGuestKey } from '../../lib/rooms.js'
import { copyText } from '../board/clipboard.js'
import styles from './live.module.css'

/**
 * 게스트 창 (docs/board-design.md 17.7): "게스트 입장 받기" 스위치, 게스트 주소(/g/{방}?k=열쇠)의 QR과 [주소 복사], [새 주소 만들기].
 * 게스트 입장은 선생님이 켤 때만 열린다. 끄거나 주소를 새로 만들면 들어와 있던 게스트는 그 순간 나가진다.
 * @param {{
 *   room: string, guestKey: string | null | undefined, guestCount: number,
 *   work: { busy: string | null, run: (key: string, fn: () => Promise<void>) => Promise<void> },
 *   ask: (options: object) => Promise<boolean>, onClose: () => void,
 * }} props guestKey: 지금의 열쇠(null: 꺼짐, undefined: 아직 모름). guestCount: 들어와 있는 게스트 수(끄기 전에 알려 준다)
 */
export default function GuestPopup({ room, guestKey, guestCount, work, ask, onClose }) {
  const [copied, setCopied] = useState(null) // true: 복사함, false: 복사가 안 되는 곳(주소 칸에서 직접 복사한다)
  const closeRef = useRef(null)
  const on = typeof guestKey === 'string'
  const address = on ? `${window.location.origin}/g/${room}?k=${guestKey}` : ''
  const qr = useMemo(() => {
    if (!address) return null
    try {
      return qrPath(address)
    } catch {
      return null // 주소가 너무 길면 그림 없이 주소만 보여 준다
    }
  }, [address])
  const cancelCb = useRef(onClose)
  useEffect(() => {
    cancelCb.current = onClose
  })
  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
    const onKey = (e) => {
      // 확인 창이 떠 있으면 그 창이 Escape를 받는다
      if (e.key === 'Escape' && !document.querySelector('[data-dialog]')) cancelCb.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const locked = work.busy !== null || guestKey === undefined
  const leaving = guestCount > 0 ? ` 지금 들어와 있는 게스트 ${guestCount}명은 나가집니다.` : ''
  const toggle = () =>
    work.run('guest-door', async () => {
      setCopied(null)
      if (!on) {
        await openGuestDoor(db, room)
        return
      }
      if (guestCount > 0 && !(await ask({ message: '게스트 입장을 끌까요?', detail: `지금의 주소와 QR은 더 쓸 수 없어요.${leaving}`, okLabel: '끄기', danger: true }))) return
      await closeGuestDoor(db, room)
    })
  const rotate = () =>
    work.run('guest-rotate', async () => {
      if (!(await ask({ message: '게스트 주소를 새로 만들까요?', detail: `지금의 주소와 QR은 더 쓸 수 없어요.${leaving}`, okLabel: '새 주소 만들기', danger: true }))) return
      setCopied(null)
      await rotateGuestKey(db, room)
    })

  return (
    <div
      className={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section className={styles.popup} role="dialog" aria-modal="true" aria-label="게스트 입장" data-guest-popup="" data-guest-on={on ? '1' : '0'}>
        <div className={styles.popupHead}>
          <h2 className={styles.popupTitle}>게스트 입장</h2>
          <button ref={closeRef} type="button" className={styles.closeBtn} aria-label="닫기" title="닫기" data-close-guest="" onClick={onClose}>
            ✕
          </button>
        </div>
        <button type="button" role="switch" aria-checked={on} className={styles.switchRow} disabled={locked} data-guest-switch="" onClick={toggle}>
          <span>게스트 입장 받기</span>
          <span className={`${styles.track} ${on ? styles.trackOn : ''}`} aria-hidden="true">
            <span className={styles.knob} />
          </span>
        </button>
        {on ? (
          <>
            {qr && (
              <svg className={styles.guestQr} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="게스트 입장 QR 코드" shapeRendering="crispEdges" data-guest-qr="">
                <rect width={qr.size} height={qr.size} fill="#fff" />
                <path d={qr.d} fill="#000" />
              </svg>
            )}
            <p className={styles.muted}>이 QR 코드를 찍거나 아래 주소를 열면, 이름만 적고 들어와 학생처럼 자기 필기를 할 수 있어요. 참관하는 분이나 교실 TV에 쓰세요.</p>
            <input className={styles.addressInput} readOnly value={address} aria-label="게스트 입장 주소" data-guest-address="" onFocus={(e) => e.target.select()} />
            <div className={styles.actions}>
              <button type="button" className={styles.primaryBtn} data-copy-guest="" onClick={async () => setCopied(await copyText(address))}>
                {copied ? '복사했어요' : '주소 복사'}
              </button>
              <button type="button" className={styles.plainBtn} disabled={locked} data-rotate-guest="" onClick={rotate}>
                새 주소 만들기
              </button>
            </div>
            {copied === false && <p className={styles.muted}>여기서는 복사가 안 돼요. 주소 칸을 길게 눌러 복사해 주세요.</p>}
          </>
        ) : (
          <p className={styles.muted}>
            {guestKey === undefined ? '확인하는 중…' : '지금은 게스트가 들어올 수 없어요. 켜면 게스트용 주소와 QR 코드가 만들어져요. 수업을 끝내면 저절로 꺼져요.'}
          </p>
        )}
      </section>
    </div>
  )
}
