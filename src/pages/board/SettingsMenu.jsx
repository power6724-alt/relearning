import { CREATOR } from '../../config/app.js'
import { useBoardState } from './useBoardState.js'
import styles from './BoardPage.module.css'

const POSITIONS = [
  { value: 'right', label: '오른쪽' },
  { value: 'left', label: '왼쪽' },
  { value: 'bottom', label: '아래쪽' },
]
// 손가락으로 쓰기: 자동은 펜이 없는 휴대폰에서만 켠다 (태블릿은 펜을 대기 전의 손바닥이 선을 남기지 않게 끈다)
const FINGER = [
  { value: 'auto', label: '자동', hint: '휴대폰에서는 손가락으로 쓰고, 태블릿·컴퓨터에서는 펜과 마우스로만 씁니다' },
  { value: 'on', label: '켜기', hint: '한 손가락으로 쓰고, 두 손가락으로 화면을 옮기거나 확대합니다' },
  { value: 'off', label: '끄기', hint: '손가락은 화면을 옮기거나 확대하기만 합니다' },
]

/**
 * 설정(⚙) 메뉴: (교사) 필기 허용, 도구 바로가기 켜기·끄기, 드로잉 툴바 위치, 손가락으로 쓰기, 끼워 넣는 줄(extra), 제작자.
 * @param {{ engine: object, role?: 'solo' | 'teacher' | 'student', extra?: import('react').ReactNode }} props
 *   extra: 메뉴 아래쪽에 더할 줄(수업 화면이 학생의 이름과 [로그아웃]을 넣는다)
 */
export default function SettingsMenu({ engine, role = 'solo', extra = null }) {
  const settings = useBoardState(engine, (s) => s.settings)
  const allowInk = useBoardState(engine, (s) => s.allowInk)
  return (
    <div className={styles.settingsMenu} data-popup="" role="dialog" aria-label="설정">
      {role === 'teacher' && (
        <button
          type="button"
          role="switch"
          aria-checked={allowInk}
          className={styles.switchRow}
          data-allow-ink=""
          title="끄면 학생은 보기만 하고 쓰지 못합니다"
          onClick={() => engine.setAllowInk(!allowInk)}
        >
          <span>필기 허용 (학생)</span>
          <span className={`${styles.switchTrack} ${allowInk ? styles.switchOn : ''}`} aria-hidden="true">
            <span className={styles.switchKnob} />
          </span>
        </button>
      )}
      <button
        type="button"
        role="switch"
        aria-checked={settings.shortcutBar}
        className={styles.switchRow}
        onClick={() => engine.setSetting('shortcutBar', !settings.shortcutBar)}
      >
        <span>도구 바로가기</span>
        <span className={`${styles.switchTrack} ${settings.shortcutBar ? styles.switchOn : ''}`} aria-hidden="true">
          <span className={styles.switchKnob} />
        </span>
      </button>
      <p className={styles.menuLabel} id="board-toolbar-position">
        드로잉 툴바 위치
      </p>
      <div className={styles.radioRow} role="radiogroup" aria-labelledby="board-toolbar-position">
        {POSITIONS.map((p) => {
          const on = settings.toolbarPosition === p.value
          return (
            <button
              key={p.value}
              type="button"
              role="radio"
              aria-checked={on}
              className={`${styles.radioBtn} ${on ? styles.selected : ''}`}
              data-position={p.value}
              onClick={() => engine.setSetting('toolbarPosition', p.value)}
            >
              {p.label}
            </button>
          )
        })}
      </div>
      <p className={styles.menuLabel} id="board-finger-draws">
        손가락으로 쓰기
      </p>
      <div className={styles.radioRow} role="radiogroup" aria-labelledby="board-finger-draws">
        {FINGER.map((f) => {
          const on = settings.fingerDraws === f.value
          return (
            <button
              key={f.value}
              type="button"
              role="radio"
              aria-checked={on}
              className={`${styles.radioBtn} ${on ? styles.selected : ''}`}
              data-finger-draws={f.value}
              title={f.hint}
              onClick={() => engine.setSetting('fingerDraws', f.value)}
            >
              {f.label}
            </button>
          )
        })}
      </div>
      {extra && <div className={styles.menuExtra}>{extra}</div>}
      <p className={styles.credit}>제작 · {CREATOR}</p>
    </div>
  )
}
