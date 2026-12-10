import { useRef, useState } from 'react'
import { siteName, youtubeThumb } from '../../lib/links.js'
import Icon from './icons.jsx'
import Thumb from './Thumb.jsx'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'
import linkStyles from './LinkView.module.css'

/**
 * 링크 자료의 작은 그림 (design 18.5): 유튜브는 영상 그림(영상 ID만 보낸다), 웹 주소는 링크 표시와 사이트 이름.
 * 영상 그림을 불러오지 못하면 링크 표시로 바꾼다.
 */
function LinkThumb({ material }) {
  const [broken, setBroken] = useState(false)
  if (material.kind === 'youtube' && material.videoId && !broken) {
    return (
      <>
        <img className={linkStyles.thumbImg} src={youtubeThumb(material.videoId)} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} onError={() => setBroken(true)} data-link-thumb="youtube" />
        <span className={linkStyles.thumbPlay}>
          <Icon name="play" size={16} />
        </span>
        {material.tvOnly && (
          <span className={linkStyles.thumbTv} data-tv-badge="">
            TV
          </span>
        )}
      </>
    )
  }
  return (
    <span className={linkStyles.thumbLink} data-link-thumb={material.kind}>
      <Icon name={material.kind === 'youtube' ? 'play' : 'link'} size={26} />
      <span className={linkStyles.thumbSite}>{material.kind === 'youtube' ? '유튜브' : siteName(material.url)}</span>
    </span>
  )
}

const GROUP_STATE = { ready: '준비 중', run: '진행 중', done: '종료됨' }
const TAG_STYLE = { left: 6, top: 6, right: 'auto', bottom: 'auto' } // 상태 표시는 왼쪽 위 (모둠 수는 오른쪽 아래)

/** 모둠 수업 자료의 작은 그림 (design 22.5): 모둠 표시, "n모둠", 상태(준비 중·진행 중·종료됨) */
function GroupThumb({ info }) {
  return (
    <>
      <span className={linkStyles.thumbLink} data-group-thumb-icon="">
        <Icon name="group" size={28} />
        <span className={linkStyles.thumbSite}>모둠/발표</span>
      </span>
      {info && (
        <>
          <span className={styles.pageBadge} data-group-badge="">
            {info.n}모둠
          </span>
          <span className={styles.pageBadge} style={TAG_STYLE} data-group-tag={info.state}>
            {GROUP_STATE[info.state] ?? ''}
          </span>
        </>
      )}
    </>
  )
}

/**
 * 자료함 서랍의 목록 (엔진이 생긴 뒤에만 그린다. 위의 자료 탭과 같은 자료를 작은 그림으로 보여 준다). canEdit: 고른 자료에 ↑ ↓ ✕ (선생님·판서 연습).
 * groupInfo: 모둠 카드의 모둠 수·상태. locked: 있으면 목록이 잠겨 있다(다른 자료를 누르면 이것을 부른다. ↑ ↓ ✕ 없음)
 */
export function MaterialList({ engine, canEdit, askConfirm, groupInfo, locked }) {
  const materials = useBoardState(engine, (s) => s.materials)
  const materialId = useBoardState(engine, (s) => s.materialId)
  return (
    <ul className={styles.materialList} aria-label="자료 목록">
      {materials.map((m, index) => {
        const selected = m.id === materialId
        return (
          <li key={m.id}>
            <button
              type="button"
              className={`${styles.material} ${selected ? styles.materialSelected : ''}`}
              aria-current={selected ? 'true' : undefined}
              data-material-card={m.id}
              data-material-kind={m.kind}
              disabled={m.status === 'loading'}
              onClick={() => {
                if (locked) {
                  if (!selected) locked()
                  return
                }
                engine.selectMaterial(m.id)
              }}
            >
              <span className={styles.thumbBox}>
                <Thumb engine={engine} materialId={m.id} thumbSeq={m.thumbSeq} status={m.status} className={styles.thumbCanvas} />
                {(m.kind === 'youtube' || m.kind === 'link') && <LinkThumb material={m} />}
                {m.kind === 'group' && <GroupThumb info={groupInfo?.[m.id] ?? null} />}
                {m.kind === 'pdf' && (m.status === 'ready' || m.status === 'nofile') && <span className={styles.pageBadge}>{m.pageCount}p</span>}
                {/* 목록에는 있지만 이 기기에 파일이 없는 PDF (새로고침한 뒤 등). 고르면 판에 [PDF 파일 열기]가 나온다 */}
                {m.status === 'nofile' && (
                  <span className={styles.loadingChip} data-nofile-mark="">
                    파일 없음
                  </span>
                )}
                {m.status === 'loading' && <span className={styles.loadingChip}>여는 중…</span>}
              </span>
              <span className={styles.materialTitle}>{m.title}</span>
            </button>
            {canEdit && selected && !locked && (
              <span className={styles.materialTools} data-material-tools={m.id}>
                <button type="button" className={styles.materialTool} aria-label="위로" title="위로" disabled={index === 0} data-material-up="" onClick={() => engine.moveMaterial(m.id, -1)}>
                  <Icon name="chevronUp" size={18} />
                </button>
                <button type="button" className={styles.materialTool} aria-label="아래로" title="아래로" disabled={index === materials.length - 1} data-material-down="" onClick={() => engine.moveMaterial(m.id, 1)}>
                  <Icon name="chevronDown" size={18} />
                </button>
                <button
                  type="button"
                  className={`${styles.materialTool} ${styles.materialToolDanger}`}
                  aria-label="자료 지우기"
                  title="자료 지우기"
                  disabled={materials.length < 2}
                  data-material-remove=""
                  onClick={async () => {
                    const ok = askConfirm ? await askConfirm({ message: `"${m.title}" 자료를 목록에서 뺄까요?`, okLabel: '빼기', cancelLabel: '취소', danger: true }) : true
                    if (ok) engine.removeMaterial(m.id)
                  }}
                >
                  <Icon name="close" size={18} />
                </button>
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * "+ 자료 추가" 메뉴: PDF 파일 열기 / 화이트보드 추가 / 유튜브 / 웹 URL (유튜브·웹 URL은 주소를 묻는 작은 창을 연다).
 * onAddBook이 있으면(교재 저장소를 연결한 선생님의 수업) [PDF 파일 열기] 자리에 [수업 교재](교재 라이브러리 창)가 온다 (design 19.8)
 */
export function AddMenu({ engine, onClose, onAddLink, onAddBook, onAddGroup }) {
  const fileRef = useRef(null)
  const pdfSupported = useBoardState(engine, (s) => s.pdfSupported)
  return (
    <div className={styles.addMenu} data-popup="" role="menu" aria-label="자료 추가">
      {onAddBook ? (
        <button type="button" role="menuitem" className={styles.menuItem} disabled={!pdfSupported} data-add-book="" onClick={onAddBook}>
          <Icon name="file" size={20} />
          <span>수업 교재</span>
        </button>
      ) : (
        <button type="button" role="menuitem" className={styles.menuItem} disabled={!pdfSupported} onClick={() => fileRef.current?.click()}>
          <Icon name="file" size={20} />
          <span>PDF 파일 열기</span>
        </button>
      )}
      {!pdfSupported && (
        <p className={styles.menuNote}>이 브라우저에서는 PDF를 열 수 없어요. 크롬을 최신 버전으로 업데이트해 주세요.</p>
      )}
      <button
        type="button"
        role="menuitem"
        className={styles.menuItem}
        onClick={() => {
          onClose()
          engine.addWhiteboard()
        }}
      >
        <Icon name="board" size={20} />
        <span>화이트보드 추가</span>
      </button>
      {onAddLink && (
        <>
          <button type="button" role="menuitem" className={styles.menuItem} data-add-link="youtube" onClick={() => onAddLink('youtube')}>
            <Icon name="play" size={20} />
            <span>유튜브</span>
          </button>
          <button type="button" role="menuitem" className={styles.menuItem} data-add-link="link" onClick={() => onAddLink('link')}>
            <Icon name="link" size={20} />
            <span>웹 URL</span>
          </button>
        </>
      )}
      {onAddGroup && (
        <button type="button" role="menuitem" className={styles.menuItem} data-add-group="" onClick={onAddGroup}>
          <Icon name="group" size={20} />
          <span>모둠/발표 수업</span>
        </button>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        data-pdf-input=""
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = '' // 같은 파일을 다시 골라도 열리게
          onClose()
          // 실패하면 엔진이 notice로 알려 준다. 여기서 또 알리지 않는다
          if (file) engine.addPdfFile(file).catch(() => {})
        }}
      />
    </div>
  )
}
