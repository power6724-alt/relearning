import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { APP_NAME } from '../../config/app.js'
import Icon from './icons.jsx'
import SettingsMenu from './SettingsMenu.jsx'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

/** 교사: 화면 공유(함께보기) 표지. 누르면 켜고 끈다. 켜면 학생 화면이 교사의 자료·쪽·보는 곳을 따라온다 */
function FollowSwitch({ engine }) {
  const follow = useBoardState(engine, (s) => s.follow)
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(follow)}
      className={`${styles.shareFlag} ${follow ? '' : styles.shareOff}`}
      data-follow-switch=""
      aria-label="선생님 화면을 함께보기"
      title={follow ? '학생 화면이 선생님 화면을 따라옵니다. 누르면 끕니다' : '누르면 학생 화면이 선생님 화면을 따라옵니다'}
      disabled={!engine}
      onClick={() => engine.setFollow(!follow)}
    >
      <Icon name={follow ? 'screenOn' : 'screenOff'} size={22} />
      {/* 좁은 화면에서는 글을 감추고 아이콘만 남긴다 (이름은 aria-label이 알려 준다) */}
      <span className={styles.shareText}>{follow ? '화면 공유 중' : '화면 공유 꺼짐'}</span>
    </button>
  )
}

/** 학생: 함께보기가 켜져 있는 동안 "선생님 따라보기 중" */
function FollowBadge({ engine }) {
  const follow = useBoardState(engine, (s) => s.follow)
  if (!follow) return null
  return (
    <span className={styles.shareFlag} role="status" data-follow-badge="">
      <Icon name="screenOn" size={22} />
      <span className={styles.shareText}>선생님 따라보기 중</span>
    </span>
  )
}

/** 리러닝 표시 + 수업 이름 */
function Title({ title }) {
  return (
    <div className={styles.titleBox}>
      <svg className={styles.brandMark} viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="9" fill="var(--color-primary)" />
        <path d="M8 21c3-8 6-10 8-6s4 4 8-6" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className={styles.brandName}>{APP_NAME}</span>
      <span className={styles.titleSep} aria-hidden="true" />
      <h1 className={styles.lessonTitle}>{title}</h1>
    </div>
  )
}

/**
 * 위 막대의 메뉴(수업 메뉴·설정)를 띄우는 층. 판서 화면 밖(body)에 그려, 따로 떠 있는 수업 도구 창(타이머 등)에 가리지 않게 한다.
 * 단추(anchor)의 오른쪽 아래 끝에 붙는다. 화면 크기가 바뀌면 자리를 다시 잰다
 */
function MenuLayer({ anchor, children }) {
  const [at, setAt] = useState(null)
  useLayoutEffect(() => {
    const measure = () => {
      const box = anchor.current?.getBoundingClientRect()
      if (box) setAt({ top: box.bottom, right: Math.max(0, window.innerWidth - box.right) })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [anchor])
  if (!at) return null
  return createPortal(
    <div className={styles.menuLayer} style={at}>
      {children}
    </div>,
    document.body,
  )
}

/**
 * [수업 메뉴 ▾]: 수업 화면이 준 줄(게스트, 수업 끝내기 등) + 설정 + 전체화면. 설정을 누르면 같은 자리에 설정 메뉴가 열린다.
 * 항목: { id, label, onClick, icon?, danger?, disabled?, dot?, attr? }  dot: 켜져 있음을 알리는 초록 점. attr: 단추에 붙일 data- 이름(시험이 찾는다)
 */
function LessonMenu({ items, onPick, onSettings, fullscreen }) {
  return (
    <div className={styles.lessonMenu} data-popup="" role="menu" aria-label="수업 메뉴" data-lesson-menu="">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={`${styles.menuItem} ${item.danger ? styles.menuDanger : ''}`}
          disabled={item.disabled}
          data-lesson-menu-item={item.id}
          {...(item.attr ? { [item.attr]: '' } : null)}
          onClick={() => {
            onPick()
            item.onClick()
          }}
        >
          {item.icon && <Icon name={item.icon} size={20} />}
          <span>{item.label}</span>
          {item.dot && <span className={styles.menuDot} title="켜져 있어요" aria-label="켜짐" />}
        </button>
      ))}
      <span className={styles.menuSep} aria-hidden="true" />
      <button type="button" role="menuitem" className={styles.menuItem} aria-label="설정" data-popup-trigger="" onClick={onSettings}>
        <Icon name="gear" size={20} />
        <span>설정</span>
      </button>
      <button
        type="button"
        role="menuitem"
        className={styles.menuItem}
        onClick={() => {
          onPick()
          fullscreen.toggle()
        }}
      >
        <Icon name={fullscreen.active ? 'exitFullscreen' : 'fullscreen'} size={20} />
        <span>{fullscreen.active ? '전체화면 끝내기' : '전체화면'}</span>
      </button>
    </div>
  )
}

/**
 * 위 막대: 리러닝 · 수업 이름, (교사) 화면 공유 표지 / (학생) 따라보기 표시, 끼워 넣는 자리(extra), 설정·전체화면 또는 [수업 메뉴], 나가기.
 * @param {{
 *   engine: object | null, title: string, role: 'solo' | 'teacher' | 'student',
 *   extra?: import('react').ReactNode, settingsExtra?: import('react').ReactNode,
 *   menuItems?: Array<object> | null, menuOpen?: boolean, onToggleMenu?: () => void, onCloseMenu?: () => void,
 *   settingsOpen: boolean, onToggleSettings: () => void,
 *   fullscreen: { active: boolean, toggle: () => void }, onExit: () => void,
 * }} props extra: 화면 공유 표지 옆에 놓을 것(수업 화면이 접속 인원·학생 모니터링 등을 넣는다). settingsExtra: 설정 메뉴에 더할 줄.
 *   menuItems: 있으면(선생님 수업) 설정(⚙)·전체화면 단추 대신 [수업 메뉴 ▾] 하나에 이 줄들과 설정·전체화면을 담는다
 */
export default function TopBar({ engine, title, role, extra = null, settingsExtra = null, menuItems = null, menuOpen = false, onToggleMenu, onCloseMenu, settingsOpen, onToggleSettings, fullscreen, onExit }) {
  const menuRef = useRef(null)
  const gearRef = useRef(null)
  const anchor = menuItems ? menuRef : gearRef
  const settings = settingsOpen && engine && (
    <MenuLayer anchor={anchor}>
      <SettingsMenu engine={engine} role={role} extra={settingsExtra} />
    </MenuLayer>
  )
  return (
    <header className={`${styles.topBar} ${extra ? styles.topBarExtra : ''}`}>
      <Title title={title} />
      <div className={styles.topRight}>
        {role === 'teacher' && <FollowSwitch engine={engine} />}
        {role === 'student' && <FollowBadge engine={engine} />}
        {extra && <div className={styles.topExtra}>{extra}</div>}
        {menuItems ? (
          <div className={styles.settingsWrap}>
            <button
              ref={menuRef}
              type="button"
              className={`${styles.menuBtn} ${menuOpen || settingsOpen ? styles.menuBtnOn : ''}`}
              aria-expanded={menuOpen || settingsOpen}
              aria-haspopup="menu"
              data-popup-trigger=""
              data-lesson-menu-button=""
              onClick={settingsOpen ? onToggleSettings : onToggleMenu}
            >
              <span className={styles.menuBtnText}>수업 메뉴</span>
              <Icon name="chevronDown" size={16} />
            </button>
            {menuOpen && (
              <MenuLayer anchor={menuRef}>
                <LessonMenu items={menuItems} onPick={onCloseMenu} onSettings={onToggleSettings} fullscreen={fullscreen} />
              </MenuLayer>
            )}
            {settings}
          </div>
        ) : (
          <>
            <div className={styles.settingsWrap}>
              <button
                ref={gearRef}
                type="button"
                className={`${styles.topIconBtn} ${settingsOpen ? styles.selected : ''}`}
                aria-label="설정"
                title="설정"
                aria-expanded={settingsOpen}
                data-popup-trigger=""
                onClick={onToggleSettings}
              >
                <Icon name="gear" />
              </button>
              {settings}
            </div>
            <button
              type="button"
              className={styles.topIconBtn}
              aria-label={fullscreen.active ? '전체화면 끝내기' : '전체화면'}
              title={fullscreen.active ? '전체화면 끝내기' : '전체화면'}
              onClick={fullscreen.toggle}
            >
              <Icon name={fullscreen.active ? 'exitFullscreen' : 'fullscreen'} />
            </button>
          </>
        )}
        <button type="button" className={styles.exitBtn} onClick={onExit}>
          <Icon name="exit" size={19} />
          <span>나가기</span>
        </button>
      </div>
    </header>
  )
}
