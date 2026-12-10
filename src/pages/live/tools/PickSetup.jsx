import { useEffect, useRef } from 'react'
import { MAX_CARDS } from '../../../lib/tools.js'
import styles from './tools.module.css'

const TABS = [
  ['pick', '학생 뽑기'],
  ['mix', '학생 섞기'],
]

/**
 * 학생 뽑기·섞기 설정 (docs/board-design.md 23.1, 캡처 09-13). 선생님 화면에만 있다: 이름표를 눌러 빼고 넣기, 몇 명, 중복 허용, 뽑은 기록.
 * @param {{
 *   kind: 'pick' | 'mix', onKind: (kind: 'pick' | 'mix') => void,
 *   people: Array<{ key: string, label: string, online: boolean }>,
 *   memory: { off: string[], count: number, repeat: boolean, used: string[] }, setMemory: (fn: (old: object) => object) => void,
 *   pool: string[], chosen: number, label: (key: string) => string, onStart: () => void, onClose: () => void,
 * }} props pool: 지금 뽑을 수 있는 사람, chosen: 넣은 사람 수
 */
export default function PickSetup({ kind, onKind, people, memory, setMemory, pool, chosen, label, onStart, onClose }) {
  const closeRef = useRef(null)
  const closeCb = useRef(onClose)
  useEffect(() => {
    closeCb.current = onClose
  })
  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
    const onKey = (e) => e.key === 'Escape' && closeCb.current()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const picking = kind === 'pick'
  const off = new Set(memory.off)
  const used = new Set(memory.used)
  const set = (values) => setMemory((old) => ({ ...old, ...values }))
  const toggle = (key) => setMemory((old) => ({ ...old, off: old.off.includes(key) ? old.off.filter((k) => k !== key) : [...old.off, key] }))
  const max = memory.repeat ? MAX_CARDS : Math.min(MAX_CARDS, Math.max(1, pool.length))
  const count = Math.min(memory.count, max)
  const empty = picking ? pool.length === 0 : chosen === 0
  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label={picking ? '학생 뽑기' : '학생 섞기'} data-dialog="" data-pick-window={kind}>
      <div className={styles.setup}>
        <header className={styles.setupHead}>
          <div className={styles.tabs} role="tablist">
            {TABS.map(([id, text]) => (
              <button key={id} type="button" role="tab" aria-selected={kind === id} className={`${styles.tab} ${kind === id ? styles.tabOn : ''}`} data-pick-tab={id} onClick={() => onKind(id)}>
                {text}
              </button>
            ))}
          </div>
          <button ref={closeRef} type="button" className={styles.windowClose} aria-label="닫기" data-setup-close="" onClick={onClose}>
            ✕
          </button>
        </header>
        <div className={styles.setupBody}>
          <div className={styles.people}>
            <div className={styles.peopleHead}>
              <p data-chosen={chosen}>
                <strong>{chosen}명</strong> / {people.length}명 · 뺄 학생의 이름을 누르세요
              </p>
              <div className={styles.row}>
                <button type="button" className={styles.small} data-all-on="" onClick={() => set({ off: [] })}>
                  모두 넣기
                </button>
                <button type="button" className={styles.small} data-all-off="" onClick={() => set({ off: people.map((p) => p.key) })}>
                  모두 빼기
                </button>
                <button type="button" className={styles.small} data-only-online="" onClick={() => set({ off: people.filter((p) => !p.online).map((p) => p.key) })}>
                  접속한 학생만
                </button>
              </div>
            </div>
            <div className={styles.chips}>
              {people.map((p) => {
                const out = off.has(p.key)
                const gone = picking && !memory.repeat && used.has(p.key)
                return (
                  <button
                    key={p.key}
                    type="button"
                    className={`${styles.chip} ${out ? styles.chipOut : gone ? styles.chipUsed : ''}`}
                    aria-pressed={!out}
                    data-person={p.key}
                    data-out={out ? '1' : '0'}
                    data-used={gone ? '1' : '0'}
                    onClick={() => toggle(p.key)}
                  >
                    {p.label}
                    {!out && gone && <span className={styles.chipNote}>뽑힘</span>}
                  </button>
                )
              })}
              {people.length === 0 && <p className={styles.windowNote}>명단에 학생이 없고 접속한 게스트도 없어요.</p>}
            </div>
          </div>
          {picking && (
            <div className={styles.options}>
              <p className={styles.optionTitle}>몇 명을 뽑을까요?</p>
              <div className={styles.stepper}>
                <button type="button" className={styles.round} aria-label="한 명 줄이기" disabled={count <= 1} data-count-down="" onClick={() => set({ count: count - 1 })}>
                  −
                </button>
                <span className={styles.count} data-count={count}>
                  {count}
                </span>
                <button type="button" className={styles.round} aria-label="한 명 늘리기" disabled={count >= max} data-count-up="" onClick={() => set({ count: count + 1 })}>
                  +
                </button>
              </div>
              <button type="button" role="switch" aria-checked={memory.repeat} className={styles.switch} data-repeat={memory.repeat ? '1' : '0'} onClick={() => set({ repeat: !memory.repeat })}>
                중복 허용
                <span className={`${styles.track} ${memory.repeat ? styles.trackOn : ''}`} aria-hidden="true">
                  <span className={styles.knob} />
                </span>
              </button>
              <p className={styles.optionNote}>{memory.repeat ? '같은 학생이 여러 번 뽑힐 수 있어요.' : '한 번 뽑힌 학생은 다음 뽑기에서도 빠져요.'}</p>
              {memory.used.length > 0 && (
                <div className={styles.history} data-history={memory.used.length}>
                  <p className={styles.optionTitle}>지금까지 뽑힌 순서</p>
                  <ol className={styles.historyList}>
                    {memory.used.map((key, i) => (
                      <li key={`${i}/${key}`}>{label(key)}</li>
                    ))}
                  </ol>
                  <button type="button" className={styles.small} data-history-clear="" onClick={() => set({ used: [] })}>
                    기록 지우기
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        <footer className={styles.setupFoot}>
          <p className={styles.optionNote}>
            {picking && chosen > 0 && pool.length === 0
              ? '넣은 학생이 모두 뽑혔어요. [기록 지우기]를 누르면 처음부터 다시 뽑을 수 있어요.'
              : '시작하면 학생 화면과 TV에도 함께 보여요.'}
          </p>
          <button type="button" className={styles.primary} disabled={empty} data-setup-start="" onClick={onStart}>
            시작하기
          </button>
        </footer>
      </div>
    </div>
  )
}
