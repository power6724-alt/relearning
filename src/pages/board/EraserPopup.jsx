import styles from './BoardPage.module.css'

const UNDO_NOTE = '되돌리기로 복구할 수 있습니다.'

/**
 * 지우개 창: 선택 / My / All. My·All은 한 번 묻고 지운다(지금 페이지만).
 * @param {{ engine: object, onClose: () => void, askConfirm: (opts: object) => Promise<boolean>, allowAll?: boolean }} props
 *   allowAll: All(모두의 필기 지우기)을 보여 줄지. 학생 화면에서는 false (교사만 한다)
 */
export default function EraserPopup({ engine, onClose, askConfirm, allowAll = true }) {
  const clear = async (mine) => {
    onClose()
    const ok = await askConfirm({
      message: mine ? '내가 작성한 내용을 모두 삭제하시겠습니까?' : '작성한 내용을 모두 삭제하시겠습니까?',
      detail: UNDO_NOTE,
      okLabel: '삭제',
      cancelLabel: '취소',
      danger: true,
    })
    if (!ok) return
    if (mine) engine.clearMine()
    else engine.clearAll()
  }
  return (
    <div className={styles.eraserPopup}>
      <p className={styles.popTitle}>지우개</p>
      <div className={styles.popRow}>
        <button type="button" className={styles.eraserBtn} onClick={onClose}>
          선택
        </button>
        <button type="button" className={styles.eraserBtn} onClick={() => clear(true)} title="내가 쓴 필기 모두 지우기">
          My
        </button>
        {allowAll && (
          <button type="button" className={styles.eraserBtn} onClick={() => clear(false)} title="이 페이지의 필기 모두 지우기">
            All
          </button>
        )}
      </div>
    </div>
  )
}
