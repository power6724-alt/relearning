import { useEffect, useRef, useState } from 'react'
import { db } from '../../../lib/firebase.js'
import { endActivity, groupKey, groupNo, membersOf, setPause, startActivity } from '../../../lib/groups.js'
import { errorText, makeLookup, stateText } from './groupText.js'
import { useActivity, useElapsed } from './useActivity.js'
import { useGroupThumbs } from './useGroupThumbs.js'
import styles from './group.module.css'

// 선생님의 모둠 수업 화면 (docs/board-design.md 22.5, 캡처 06-03 · 06-12 · 06-15). 판서 화면이 모둠 수업 자료를 고르면 판 자리에 뜬다.
// 시작 전: 모둠 카드와 [모둠 수정] [시작하기]. 진행 중: 카드마다 작은 화면 자리·[쓰기 멈춤], [모두 쓰기 멈춤], 고른 카드의 [입장하기].
// 종료: 결과 카드, [이어하기], 고른 카드의 [공유하기]. 카드의 작은 화면은 useGroupThumbs가 그린다(진행 중·종료 뒤).
// 선생님 화면에서만 쓰므로 따로 불러온다(학생 기기는 받지 않는다).

/**
 * 위 막대의 "● 모둠 수업 중 mm:ss [모둠 종료]" (진행 중일 때만 보인다).
 * @param {{ room: string, act: string, onError?: (message: string) => void }} props
 */
export function GroupBar({ room, act, onError }) {
  const { activity } = useActivity(room, act)
  const [busy, setBusy] = useState(false)
  const running = activity?.state === 'run'
  const clock = useElapsed(running ? activity.t0 : null)
  if (!running) return null
  const end = async () => {
    if (busy) return
    setBusy(true)
    try {
      await endActivity(db, room, act)
    } catch (error) {
      onError?.(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className={styles.pill} data-group-bar="">
      <span className={styles.pillDot} aria-hidden="true" />
      <span className={styles.pillText}>모둠 수업 중</span>
      <span className={styles.pillClock} data-group-clock="">
        {clock}
      </span>
      <button type="button" className={styles.pillEnd} disabled={busy} data-group-end="" onClick={end}>
        모둠 종료
      </button>
    </span>
  )
}

/** 모둠 카드 하나 */
function GroupCard({ g, state, members, lookup, live, selected, open, onSelect, onToggle, onPause, onEnter, busy, thumbRef }) {
  const paused = live?.allowInk === false
  return (
    <div
      className={`${styles.groupCard} ${selected ? styles.groupCardOn : ''}`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-group-card={g}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onSelect()
      }}
    >
      <div className={styles.groupHead}>
        <button
          type="button"
          className={styles.countBtn}
          aria-expanded={open}
          data-group-members={g}
          onClick={(e) => {
            e.stopPropagation()
            onToggle()
          }}
        >
          <b>{groupNo(g)}모둠</b>
          <span className={styles.countSep}>|</span>
          <span data-group-size={g}>{members.length}명</span>
          <span aria-hidden="true">{open ? '▴' : '▾'}</span>
        </button>
        {state === 'run' && (
          <button
            type="button"
            role="switch"
            aria-checked={paused}
            className={`${styles.switchBtn} ${paused ? styles.switchOn : ''}`}
            disabled={busy}
            data-pause={g}
            onClick={(e) => {
              e.stopPropagation()
              onPause(!paused)
            }}
          >
            <span className={styles.switchKnob} aria-hidden="true" />
            쓰기 멈춤
          </button>
        )}
      </div>
      {open && (
        <ul className={styles.dropdown} data-group-member-list={g} onClick={(e) => e.stopPropagation()}>
          {members.length === 0 && <li className={styles.muted}>아직 아무도 없어요</li>}
          {members.map((who) => {
            const person = lookup(who)
            return (
              <li key={who} data-member={who}>
                <span className={`${styles.dot} ${person.online ? styles.dotOn : ''}`} title={person.online ? '접속' : '미접속'} />
                {person.name}
              </li>
            )
          })}
        </ul>
      )}
      {state === 'ready' ? (
        <p className={styles.readyText}>모둠/발표 수업을 시작해 주세요.</p>
      ) : (
        <div ref={thumbRef} className={styles.thumb} data-group-thumb={g} data-canvas-class={styles.thumbCanvas}>
          {paused && state === 'run' && <span className={styles.thumbTag}>쓰기 멈춤</span>}
        </div>
      )}
      {state === 'run' && selected && onEnter && (
        <button
          type="button"
          className={styles.enterBtn}
          data-group-enter={g}
          onClick={(e) => {
            e.stopPropagation()
            onEnter(g)
          }}
        >
          입장하기
        </button>
      )}
    </div>
  )
}

/**
 * 선생님의 모둠 수업 화면 (판 자리).
 * @param {{
 *   room: string, act: string, title?: string, data: object,
 *   onEdit: () => void, onEnter?: (g: string) => void, onShare?: (g: string) => void, engine?: object | null, active?: boolean,
 *   onEmpty?: () => void,
 * }} props
 *   act: 모둠 수업 자료의 키. title: 자료 제목(설정이 없을 때 주제로 보인다). data: useLessonData의 값(모둠원 이름·접속 점).
 *   onEdit: [모둠 수정]. onEnter: 고른 카드의 [입장하기](없으면 단추가 없다). onShare: 종료 뒤 [공유하기](없으면 단추가 없다)
 *   engine: 수업 화면의 엔진(작은 화면의 교재 쪽 그림). active: 거짓이면 작은 화면을 그리지도 듣지도 않는다(선생님이 모둠 판에 들어가 있을 때)
 *   onEmpty: 이 자료의 모둠 수업이 아직 없다고 알게 됐을 때 한 번 (수업 설계의 틀로 설정 창을 여는 데 쓴다)
 */
export default function GroupStage({ room, act, title = '', data, onEdit, onEnter, onShare, engine = null, active = true, onEmpty }) {
  const { activity, error } = useActivity(room, act)
  // 아직 없으면 알린다: 비었다고 알게 될 때마다 한 번 (onEmpty가 렌더마다 새 함수여도 다시 부르지 않는다)
  const empty = activity === null && !error
  const onEmptyRef = useRef(onEmpty)
  useEffect(() => {
    onEmptyRef.current = onEmpty
  })
  useEffect(() => {
    if (empty) onEmptyRef.current?.()
  }, [empty, act])
  const thumbRef = useGroupThumbs({ room, act, activity, data, engine, active })
  const [selected, setSelected] = useState(null)
  const [openList, setOpenList] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const run = async (fn) => {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      await fn()
    } catch (e) {
      setMessage(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  if (activity === undefined && !error) {
    return (
      <div className={styles.stage} data-group-stage="loading">
        <p className={styles.muted} role="status">
          모둠 수업을 불러오는 중…
        </p>
      </div>
    )
  }
  if (error || !activity || !activity.cfg) {
    return (
      <div className={styles.stage} data-group-stage={error ? 'error' : 'empty'}>
        <div className={styles.stageHead}>
          <h2 className={styles.topic}>{title}</h2>
          <span className={styles.grow} />
          {!error && (
            <button type="button" className={styles.primaryBtn} data-group-edit="" onClick={onEdit}>
              모둠 수정
            </button>
          )}
        </div>
        <p className={error ? styles.errorLine : styles.muted} role={error ? 'alert' : undefined} data-group-problem="">
          {error ? errorText(error) : '모둠 구성을 아직 저장하지 않았어요. [모둠 수정]에서 모둠을 정해 주세요.'}
        </p>
      </div>
    )
  }

  const { state, cfg } = activity
  const groups = Array.from({ length: cfg.n }, (_, i) => groupKey(i + 1))
  const members = membersOf(activity.who)
  const lookup = makeLookup(data, activity.nick)
  const allPaused = groups.length > 0 && groups.every((g) => activity.live[g]?.allowInk === false)
  const pick = selected && groups.includes(selected) ? selected : null

  return (
    <div className={styles.stage} data-group-stage={state}>
      <div className={styles.stageHead}>
        {state === 'done' && <span className={styles.endTag}>End</span>}
        <h2 className={styles.topic} data-group-topic="">
          {cfg.topic || title}
        </h2>
        <span className={styles.stateTag} data-group-state={state}>
          {stateText(state)}
        </span>
        <span className={styles.grow} />
        {state === 'run' && (
          <button type="button" className={styles.plainBtn} disabled={busy} data-pause-all={allPaused ? 'off' : 'on'} onClick={() => run(() => setPause(db, room, act, 'all', !allPaused))}>
            {allPaused ? '모두 쓰기 풀기' : '모두 쓰기 멈춤'}
          </button>
        )}
        <button type="button" className={styles.plainBtn} disabled={busy} data-group-edit="" onClick={onEdit}>
          모둠 수정
        </button>
        {state === 'ready' && (
          <button type="button" className={styles.primaryBtn} disabled={busy} data-group-start="" onClick={() => run(() => startActivity(db, room, act))}>
            시작하기
          </button>
        )}
        {state === 'done' && (
          <button type="button" className={styles.plainBtn} disabled={busy} data-group-resume="" onClick={() => run(() => startActivity(db, room, act))}>
            이어하기
          </button>
        )}
        {state === 'done' && onShare && (
          <button type="button" className={styles.primaryBtn} disabled={busy || !pick} data-group-share="" onClick={() => pick && onShare(pick)}>
            공유하기
          </button>
        )}
      </div>
      {message && (
        <p className={styles.errorLine} role="alert" data-group-error="">
          {message}
        </p>
      )}
      <div className={styles.grid} data-group-grid="">
        {groups.map((g) => (
          <GroupCard
            key={g}
            g={g}
            state={state}
            members={members[g] ?? []}
            lookup={lookup}
            live={activity.live[g]}
            selected={pick === g}
            open={openList === g}
            busy={busy}
            onSelect={() => setSelected((old) => (old === g ? null : g))}
            onToggle={() => setOpenList((old) => (old === g ? null : g))}
            onPause={(paused) => run(() => setPause(db, room, act, g, paused))}
            onEnter={onEnter}
            thumbRef={thumbRef(g)}
          />
        ))}
      </div>
    </div>
  )
}
