import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { parseOpen, parsePick } from '../../../lib/tools.js'
import BellPicture from './BellPicture.jsx'
import PickStage from './PickStage.jsx'
import { useServerNow, useTool } from './hooks.js'
import styles from './tools.module.css'

const parseBell = (value) => typeof value === 'number'

/**
 * 학생·게스트 화면의 수업 도구 (docs/board-design.md 23.1): 집중벨이 켜지면 화면 전체를 덮고, 선생님이 여는 뽑기·섞기를 함께 본다.
 * 타이머·초시계는 학생 화면에 띄우지 않는다(TV에서 본다).
 * @param {{ room: string }} props
 */
export default function StudentTools({ room }) {
  const bell = useTool(room, 'bell', parseBell)
  const show = useTool(room, 'pick', parsePick)
  const open = useTool(room, 'open')
  const now = useServerNow()
  const covered = bell || Boolean(show)
  // 덮는 동안: 쓰던 글상자를 마치고 화면 키보드를 내린다 (단축키는 data-dialog가 막는다)
  useEffect(() => {
    if (covered && document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }, [covered])
  if (!covered) return null
  return createPortal(
    <>
      {show && <PickStage show={show} open={parseOpen(open, show.count)} now={now} layer="student" />}
      {bell && (
        <div className={styles.bellCover} role="alertdialog" aria-modal="true" aria-label="선생님을 주목해 주세요." data-dialog="" data-bell-cover="">
          <div className={styles.bellCard}>
            <BellPicture />
            <p>선생님을 주목해 주세요.</p>
          </div>
        </div>
      )}
    </>,
    document.body,
  )
}
