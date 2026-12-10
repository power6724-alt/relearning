import { useEffect, useRef } from 'react'
import Icon from './icons.jsx'
import { AddMenu, MaterialList } from './MaterialList.jsx'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

// 자료 탭 (위 막대 밑의 한 줄): [자료함 n] · 자료마다 탭 하나 · [+ 자료 추가].
// 탭을 누르면 그 자료로 간다. 작은 그림·순서 바꾸기·빼기는 [자료함] 서랍에서 한다 (서랍은 예전의 왼쪽 자료 목록과 같다).

const KIND_ICON = { pdf: 'file', whiteboard: 'board', youtube: 'play', link: 'link', group: 'group' }
const GROUP_STATE = { ready: '준비 중', run: '진행 중', done: '종료됨' }

/** 탭 하나의 작은 표시: 여는 중, 파일 없음, 모둠 상태 */
function TabMark({ material, groupInfo }) {
  if (material.status === 'loading') return <span className={styles.tabMark}>여는 중…</span>
  if (material.status === 'nofile') {
    return (
      <span className={`${styles.tabMark} ${styles.tabMarkWarn}`} data-nofile-mark="">
        파일 없음
      </span>
    )
  }
  const info = material.kind === 'group' ? groupInfo?.[material.id] : null
  if (info && GROUP_STATE[info.state]) {
    return <span className={`${styles.tabMark} ${info.state === 'run' ? styles.tabMarkRun : ''}`}>{GROUP_STATE[info.state]}</span>
  }
  return null
}

/**
 * @param {{
 *   engine: object | null, canAdd: boolean,
 *   drawerOpen: boolean, onToggleDrawer: () => void,
 *   addOpen: boolean, onToggleAdd: () => void, onCloseAdd: () => void,
 *   onAddLink?: (kind: 'youtube' | 'link') => void, onAddBook?: () => void, onAddGroup?: () => void,
 *   groupInfo?: object | null, locked?: (() => void) | null, askConfirm?: (options: object) => Promise<boolean>,
 * }} props
 *   canAdd: [+ 자료 추가]와 서랍의 ↑ ↓ ✕를 둘까 (학생은 고르기만 한다). locked: 있으면 자료가 잠겨 있다(모둠 활동 중). 다른 탭이나 [+ 자료 추가]를 누르면 이것을 부른다
 */
export default function MaterialTabs({ engine, canAdd, drawerOpen, onToggleDrawer, addOpen, onToggleAdd, onCloseAdd, onAddLink, onAddBook, onAddGroup, groupInfo = null, locked = null, askConfirm }) {
  const materials = useBoardState(engine, (s) => s.materials) ?? []
  const materialId = useBoardState(engine, (s) => s.materialId) ?? null
  const tabsRef = useRef(null)

  // 고른 자료의 탭이 줄 밖에 있으면 보이는 곳까지 민다
  useEffect(() => {
    const el = tabsRef.current?.querySelector('[aria-selected="true"]')
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [materialId, materials.length])

  return (
    <nav className={styles.tabStrip} aria-label="자료">
      <div className={styles.drawerWrap}>
        <button
          type="button"
          className={`${styles.drawerBtn} ${drawerOpen ? styles.drawerBtnOn : ''}`}
          aria-expanded={drawerOpen}
          title="자료함: 작은 그림으로 보고 순서를 바꾸거나 뺍니다"
          data-popup-trigger=""
          data-material-drawer-button=""
          disabled={!engine}
          onClick={onToggleDrawer}
        >
          <Icon name="layers" size={20} />
          <span className={styles.drawerLabel}>자료함</span>
          <span className={styles.drawerCount}>{materials.length}</span>
        </button>
        {drawerOpen && engine && (
          <aside className={styles.drawer} data-popup="" aria-label="자료함" data-material-drawer="">
            <MaterialList engine={engine} canEdit={canAdd} askConfirm={askConfirm} groupInfo={groupInfo} locked={locked} />
          </aside>
        )}
      </div>
      <div ref={tabsRef} className={styles.tabs} role="tablist" aria-label="자료 목록">
        {materials.map((m) => {
          const selected = m.id === materialId
          return (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`${styles.tab} ${selected ? styles.tabOn : ''}`}
              title={m.title}
              data-material={m.id}
              data-material-kind={m.kind}
              disabled={m.status === 'loading'}
              onClick={() => {
                if (selected) return
                if (locked) {
                  locked()
                  return
                }
                engine.selectMaterial(m.id)
              }}
            >
              <Icon name={KIND_ICON[m.kind] ?? 'file'} size={17} />
              <span className={styles.tabTitle}>{m.title}</span>
              <TabMark material={m} groupInfo={groupInfo} />
            </button>
          )
        })}
      </div>
      {canAdd && (
        <div className={styles.tabAdd}>
          <button
            type="button"
            className={styles.tabAddBtn}
            aria-expanded={addOpen}
            aria-label="자료 추가"
            title="자료 추가"
            data-popup-trigger=""
            data-add-material=""
            onClick={locked ?? onToggleAdd}
            disabled={!engine}
          >
            <Icon name="plus" size={20} strokeWidth={2.2} />
            <span className={styles.tabAddText}>자료 추가</span>
          </button>
          {engine && addOpen && !locked && <AddMenu engine={engine} onClose={onCloseAdd} onAddLink={onAddLink} onAddBook={onAddBook} onAddGroup={onAddGroup} />}
        </div>
      )}
    </nav>
  )
}
