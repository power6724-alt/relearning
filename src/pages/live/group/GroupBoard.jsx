import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { createBoardEngine } from '../../../board/BoardEngine.js'
import { createRtdbStore } from '../../../board/store/rtdbStore.js'
import { db } from '../../../lib/firebase.js'
import { addExtraBoard, groupNo, groupScope, leadControl, markAuthor, membersOf, setPause, setShareInk } from '../../../lib/groups.js'
import { formatView } from '../../../lib/presence.js'
import BoardPage from '../../board/BoardPage.jsx'
import ConfirmDialog from '../../board/ConfirmDialog.jsx'
import { useLeaveGuard } from '../../board/hooks.js'
import { useBoardState } from '../../board/useBoardState.js'
import GroupCursors from './GroupCursors.jsx'
import { errorText, RULES_MESSAGE } from './groupText.js'
import styles from './group.module.css'

// 모둠 판 (docs/board-design.md 22.2, 22.5 "진행 중", 22.6, 캡처 06-13 · 06-14). 선생님과 모둠원이 같은 부품을 쓴다.
// 저장소는 방의 것과 따로 그 모둠의 자리(scope: gink · group/…/mats · group/…/live)를 읽고 쓴다. 엔진은 쓴 사람 층(authors)으로 만든다:
// 학생은 자기 층에만 쓰고 지우고, 선생님('t')은 모든 층을 지운다. 판은 첨삭 화면처럼 BoardPage를 끼워 넣어 쓴다(embedded, 21.4).
// 쪽은 각자 넘긴다(학생 엔진은 모둠 모드에서 저절로 freeWhenOff). 선생님이 [선생님 따라보기]를 켜면 그 모둠이 선생님을 따른다.
// 옛 보안 규칙에서 모둠 자리를 못 읽으면 판 대신 안내만 띄운다: 수업에서 내보내지 않는다.
// 공유 중(22.5 "공유", share)에는 반 전체가 이 판을 보고 선생님을 따라간다: 위에 "n조 공유 중", 선생님은 [학생 드로잉 허용].
// 커서·쓴 사람 이름표는 GroupCursors가 판의 오버레이 안에 붙인다(22.6).

const MSG_STUDENT_FAILED = '모둠 판을 열지 못했어요. 선생님께 알려 주세요.'
const MSG_LEAVE_UNSAVED = '아직 저장되지 않은 필기가 있어요. 나가면 사라집니다.' // 수업 판(BoardPage)과 같은 말
const askWhenUnsaved = (state) => state.unsaved
const DEV_HANDLE = import.meta.env.DEV
const NONE = []

/** 켜고 끄는 작은 스위치 (role=switch) */
function Switch({ on, label, busy = false, onToggle, ...rest }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      className={`${styles.gbSwitch} ${on ? styles.gbSwitchOn : ''}`}
      disabled={busy}
      onClick={onToggle}
      {...rest}
    >
      <span className={styles.switchKnob} aria-hidden="true" />
      {label}
    </button>
  )
}

/**
 * 판 위 줄: (선생님) [‹ 뒤로 가기] | [n모둠] 주제, 자료 탭(둘일 때), [+ 화이트보드], (선생님) [선생님 따라보기] [쓰기 멈춤] / (학생) 상태 표.
 * 공유 중: 가운데 "n조 공유 중", 선생님은 따라보기·쓰기 멈춤 대신 [학생 드로잉 허용]
 */
function Header({ engine, teacher, g, topic, live, lead, onBack, onLead, onPause, busy, share, shareInk, onShareInk, canAddBoard, onAddBoard }) {
  const materials = useBoardState(engine, (s) => s.materials) ?? NONE
  const materialId = useBoardState(engine, (s) => s.materialId)
  const following = live?.follow === true
  const paused = !share && live?.allowInk === false
  // 쓰기 마감(until)이 지났다: 선생님이 멈추지 않았는데 엔진이 쓰기를 막는다 (오래 열어 둔 수업)
  const engineAllow = useBoardState(engine, (s) => s.allowInk)
  const canWrite = useBoardState(engine, (s) => s.canWrite)
  const expired = !teacher && engineAllow !== false && canWrite === false
  // 학생은 선생님을 따라보는 동안 자료를 스스로 바꾸지 못한다
  const tabsLocked = !teacher && following
  return (
    <header className={styles.gbHead} data-group-head="">
      {teacher && (
        <>
          <button type="button" className={styles.gbBack} data-group-back="" onClick={onBack}>
            ‹ 뒤로 가기
          </button>
          <span className={styles.gbSep} aria-hidden="true">
            |
          </span>
        </>
      )}
      <span className={styles.gbTitle}>
        <b>[{groupNo(g)}모둠]</b> {topic}
      </span>
      {materials.length > 1 && (
        <span className={styles.gbTabs} role="tablist" aria-label="모둠 판 자료">
          {materials.map((m, i) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={m.id === materialId}
              className={`${styles.gbTab} ${m.id === materialId ? styles.gbTabOn : ''}`}
              disabled={tabsLocked}
              data-group-tab={m.id}
              onClick={() => engine?.selectMaterial(m.id)}
            >
              자료 {i + 1} · {m.title}
            </button>
          ))}
        </span>
      )}
      {canAddBoard && (
        <button type="button" className={styles.gbAdd} disabled={busy} data-group-add-board="" onClick={onAddBoard}>
          + 화이트보드
        </button>
      )}
      <span className={styles.grow} />
      {share && (
        <span className={styles.gbSharePill} data-group-share-pill={g}>
          {groupNo(g)}조 공유 중
        </span>
      )}
      {teacher && share ? (
        <Switch on={shareInk} label="학생 드로잉 허용" busy={busy} onToggle={onShareInk} data-share-ink={shareInk ? 'on' : 'off'} />
      ) : teacher ? (
        <>
          <Switch on={lead} label="선생님 따라보기" busy={busy} onToggle={onLead} data-group-lead={lead ? 'on' : 'off'} />
          <Switch on={paused} label="쓰기 멈춤" busy={busy} onToggle={onPause} data-group-pause={paused ? 'on' : 'off'} />
        </>
      ) : (
        <>
          {following && (
            <span className={styles.gbBadge} data-group-following="">
              선생님을 따라보는 중
            </span>
          )}
          {paused ? (
            <span className={`${styles.gbBadge} ${styles.gbBadgeStop}`} data-group-paused="">
              선생님이 쓰기를 멈췄어요
            </span>
          ) : (
            expired && (
              <span className={`${styles.gbBadge} ${styles.gbBadgeStop}`} data-group-paused="expired">
                지금은 쓸 수 없어요
              </span>
            )
          )}
        </>
      )}
    </header>
  )
}

/** 왼쪽 모둠원 목록 "n모둠 | m명 ▾" (누르면 펼쳐진다. 2026-12-06 사용자 요청: 처음에는 접혀 있다). 선생님은 항상 이름보기(전체·사람마다) */
function MemberPanel({ g, members, names, teacher, always, onAlways }) {
  const [open, setOpen] = useState(false)
  const allOn = members.length > 0 && members.every((who) => always.has(who))
  return (
    <div className={styles.gbPanel} data-group-panel={g}>
      <button type="button" className={styles.gbPanelHead} aria-expanded={open} data-group-panel-toggle="" onClick={() => setOpen((v) => !v)}>
        <b>{groupNo(g)}모둠</b>
        <span className={styles.countSep}>|</span>
        <span data-group-board-size="">{members.length}명</span>
        <span className={styles.grow} />
        <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <div className={styles.gbPanelBody}>
          {teacher && members.length > 0 && (
            <div className={styles.gbAlwaysAll}>
              <span>항상 이름보기</span>
              <Switch on={allOn} label="" onToggle={() => onAlways(allOn ? new Set() : new Set(members))} data-always-all={allOn ? 'on' : 'off'} aria-label="항상 이름보기 (모두)" />
            </div>
          )}
          <ul className={styles.gbMembers} aria-label="모둠원">
            {members.length === 0 && <li className={styles.muted}>아직 아무도 없어요</li>}
            {members.map((who) => {
              const person = names(who)
              const on = always.has(who)
              return (
                <li key={who} data-member={who}>
                  {typeof person.online === 'boolean' && <span className={`${styles.dot} ${person.online ? styles.dotOn : ''}`} title={person.online ? '접속' : '미접속'} />}
                  <span className={styles.gbName}>{person.name}</span>
                  {teacher && (
                    <Switch
                      on={on}
                      label=""
                      aria-label={`${person.name} 항상 이름보기`}
                      data-always={who}
                      onToggle={() => {
                        const next = new Set(always)
                        if (on) next.delete(who)
                        else next.add(who)
                        onAlways(next)
                      }}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

/** 모둠 하나의 판 (모둠이 바뀌면 key로 통째로 새로 만든다: 저장소·엔진도 새로) */
function Board({ room, act, g, role, self, activity, names, onBack, onAlwaysNames, onView, share, teacherName, exitTo }) {
  const teacher = role === 'teacher'
  const me = teacher ? 't' : self
  const [debug] = useState(() => new URLSearchParams(window.location.search).get('debug') === '1')
  const [store, setStore] = useState(null)
  const [failed, setFailed] = useState(false)
  const [engine, setEngine] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [always, setAlways] = useState(() => new Set())
  const [elements, setElements] = useState(null) // 엔진에 준 DOM (커서 이름표를 붙일 오버레이, 처음 쓰기를 알아챌 캔버스)

  // 이 판에 쓴 적이 있는 사람들 + 나 (엔진의 층 계획)
  const listed = activity?.authors?.[g] ?? NONE
  const authorsKey = [...new Set([...listed, me])].sort().join(',')
  const authorsRef = useRef(authorsKey) // 엔진을 만들 때의 목록 (그 뒤로는 setAuthors로 맞춘다)
  useEffect(() => {
    authorsRef.current = authorsKey
  })

  // 저장소: 자료 목록을 받은 뒤에 판을 만든다. 엔진(BoardPage가 없앤다) 다음에 없앤다
  useEffect(() => {
    let made
    try {
      made = createRtdbStore({ db, room, role: teacher ? 'teacher' : 'student', self: teacher ? undefined : self, scope: groupScope(room, act, g) })
    } catch {
      queueMicrotask(() => setFailed(true))
      return undefined
    }
    let alive = true
    // 듣기가 거절되면(옛 보안 규칙) 판 대신 안내. 수업 화면에는 알리지 않는다(내보내지 않는다)
    const offError = made.onError((event) => {
      if (alive && event?.code === 'denied') setFailed(true)
    })
    made.doc('mats').whenReady().then(
      () => alive && setStore(made),
      () => alive && setFailed(true),
    )
    return () => {
      alive = false
      offError?.()
      setStore(null)
      Promise.resolve().then(() => made.destroy()) // 같은 커밋에서 엔진이 먼저 없어지게 한 박자 뒤에
    }
  }, [room, act, g, teacher, self])

  // 판을 열 때 쓴 사람 목록에 나를 올린다 (모둠원의 화면이 내 층을 듣기 시작한다). 거절돼도 판은 그대로 둔다.
  // 공유 중인 학생은 열 때가 아니라 처음 쓰기 시작할 때 올린다: 반 전체가 올라가면 모든 화면이 쓰지도 않은 사람의 층까지 듣는다
  const studentShare = share && !teacher
  useEffect(() => {
    if (!studentShare) markAuthor(db, room, act, g, me).catch(() => {})
  }, [room, act, g, me, studentShare])
  const shareInk = activity?.shareInk === true
  const listedMe = (activity?.authors?.[g] ?? NONE).includes(me)
  useEffect(() => {
    const canvas = elements?.liveCanvas
    if (!studentShare || !shareInk || listedMe || !canvas) return undefined
    let sent = false
    const onDown = () => {
      if (sent) return
      sent = true
      markAuthor(db, room, act, g, me).catch(() => {
        sent = false // 다음에 닿을 때 다시 해 본다
      })
    }
    canvas.addEventListener('pointerdown', onDown, true)
    return () => canvas.removeEventListener('pointerdown', onDown, true)
  }, [elements, studentShare, shareInk, listedMe, room, act, g, me])

  const createEngine = useCallback(
    (elements) => {
      const made = createBoardEngine({ ...elements, store, role: teacher ? 'teacher' : 'student', self: me, authors: authorsRef.current.split(',') })
      setEngine(made)
      setElements(elements)
      if (DEV_HANDLE || debug) window.__group = { engine: made, store, g, role }
      return made
    },
    [store, teacher, me, debug, g, role],
  )
  useEffect(
    () => () => {
      if (window.__group?.g === g) delete window.__group
    },
    [g],
  )

  // 새 모둠원이 쓰기 시작하면 그 사람의 층도 듣는다 (다시 불러오지 않고)
  useEffect(() => {
    if (engine) engine.setAuthors(authorsKey.split(','))
  }, [engine, authorsKey])

  // 학생: 접속 기록의 "보는 곳"(v)을 모둠 판의 자료·쪽으로 (선생님 화면의 작은 화면이 읽는다)
  useEffect(() => {
    if (!engine || !onView) return undefined
    let last = null
    const send = () => {
      const { materialId, pageIndex } = engine.getState()
      const text = formatView(materialId, pageIndex)
      if (text && text !== last) {
        last = text
        onView(text)
      }
    }
    send()
    return engine.subscribe(send)
  }, [engine, onView])

  // 선생님 따라보기: 켜면 끊길 때 꺼지게 걸어 둔다. 판을 나가면(이 화면이 사라지면) 끈다
  const leadRef = useRef(null)
  useEffect(() => {
    if (!teacher) return undefined
    const control = leadControl(db, room, act, g)
    leadRef.current = control
    return () => {
      if (leadRef.current === control) leadRef.current = null
      control.release().catch(() => {})
    }
  }, [teacher, room, act, g])

  const live = activity?.live?.[g] ?? null
  const lead = live?.follow === true
  const run = async (fn) => {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      await fn()
    } catch (error) {
      setMessage(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  const onLead = () => run(() => leadRef.current?.set(!lead))
  const onPause = () => run(() => setPause(db, room, act, g, live?.allowInk !== false))
  const onShareInk = () => run(() => setShareInk(db, room, act, g, !shareInk))
  // [+ 화이트보드] (22.6): 진행 중이고 아직 두 번째 화이트보드가 없을 때, 모둠원과 선생님. 다른 사람이 먼저 더했으면(false) 아무것도 하지 않는다
  const member = teacher || activity?.who?.[me] === g
  const canAddBoard = !share && member && activity?.state === 'run' && !activity?.mats?.[g]?.m2
  const onAddBoard = () => run(() => addExtraBoard(db, room, act, g))

  // 학생: 수업 판과 같은 나가기 보호 (수업 판은 모둠 활동 중에 내려가 있다). 뒤로 가기에 저장되지 않은 필기가 있으면 묻고,
  // 없으면 한 번에 나간다. 수업 판이 쌓아 둔 가드 칸(boardGuard)이 남아 있으면 그 칸을 이어 쓴다
  const navigate = useNavigate()
  const [leaveAsk, setLeaveAsk] = useState(null) // 묻는 중이면 { resolve }
  const confirmLeave = useCallback(() => new Promise((resolve) => setLeaveAsk({ resolve })), [])
  const leaveFallback = useCallback(() => navigate(exitTo ?? '/', { replace: Boolean(window.history.state?.boardGuard) }), [navigate, exitTo])
  useLeaveGuard(teacher ? null : engine, confirmLeave, leaveFallback, askWhenUnsaved)
  const answerLeave = (ok) => {
    leaveAsk?.resolve(ok)
    setLeaveAsk(null)
  }

  const changeAlways = (next) => {
    setAlways(next)
    onAlwaysNames?.(next)
  }

  const members = activity?.who ? (membersOf(activity.who)[g] ?? NONE) : NONE
  const topic = activity?.cfg?.topic ?? ''

  if (failed || !store) {
    return (
      <div className={styles.gbWait} data-group-board-loading={failed ? 'failed' : ''}>
        {teacher && (
          <button type="button" className={styles.gbBackPlain} data-group-back="" onClick={onBack}>
            ‹ 뒤로 가기
          </button>
        )}
        <p role={failed ? 'alert' : 'status'} data-group-board-problem={failed ? '' : undefined}>
          {failed ? (teacher ? RULES_MESSAGE : MSG_STUDENT_FAILED) : '모둠 판을 여는 중…'}
        </p>
      </div>
    )
  }
  return (
    <>
      <BoardPage
        role={teacher ? 'teacher' : 'student'}
        embedded
        createEngine={createEngine}
        store={store}
        canRotate={false}
        shortcuts
        header={
          <Header
            engine={engine}
            teacher={teacher}
            g={g}
            topic={topic}
            live={live}
            lead={lead}
            onBack={onBack}
            onLead={onLead}
            onPause={onPause}
            busy={busy}
            share={share}
            shareInk={shareInk}
            onShareInk={onShareInk}
            canAddBoard={canAddBoard}
            onAddBoard={onAddBoard}
          />
        }
      />
      {engine && elements?.overlayEl && (
        <GroupCursors
          key={`${act}/${g}`}
          engine={engine}
          overlayEl={elements.overlayEl}
          room={room}
          act={act}
          g={g}
          me={me}
          names={names}
          teacherName={teacher ? teacherName : ''}
          always={teacher ? always : null}
          share={share}
          shareInk={shareInk}
          debug={debug}
        />
      )}
      {leaveAsk && <ConfirmDialog message={MSG_LEAVE_UNSAVED} okLabel="나가기" cancelLabel="취소" danger onOk={() => answerLeave(true)} onCancel={() => answerLeave(false)} />}
      <MemberPanel g={g} members={members} names={names} teacher={teacher} always={always} onAlways={changeAlways} />
      {message && (
        <p className={styles.gbError} role="alert" data-group-board-error="">
          {message}
        </p>
      )}
    </>
  )
}

/**
 * 모둠 판 (선생님·학생 모두).
 * @param {{
 *   room: string, act: string, g: string, role: 'teacher' | 'student', self?: string | null,
 *   activity: object | null, names: (who: string) => { name: string, online?: boolean },
 *   onBack?: () => void, onAlwaysNames?: (set: Set<string>) => void, onView?: (view: string) => void,
 *   share?: boolean, teacherName?: string, exitTo?: string,
 * }} props
 *   act: 모둠 수업 자료의 키. g: 모둠 키(g01). self: 학생·게스트 키(선생님은 주지 않는다: 't'로 쓴다).
 *   activity: watchActivity의 값. names: 사람 키 → 보일 이름(과 접속 여부: 있으면 점을 띄운다).
 *   onBack: 선생님의 [‹ 뒤로 가기]. onAlwaysNames: 선생님이 "항상 이름보기"를 바꿀 때 켜진 사람들(다음 단계의 이름표가 읽는다).
 *   onView: 학생 엔진의 자료·쪽이 바뀔 때 "m1-p001" (접속 기록의 v에 싣는다)
 *   share: 공유 중인 판(반 전체가 본다. 선생님은 [학생 드로잉 허용], 학생은 처음 쓸 때 쓴 사람 목록에 오른다).
 *   teacherName: 선생님 화면의 커서 이름표에 실어 보낼 이름(구글 계정의 이름. 없으면 "선생님"으로 보인다)
 *   exitTo: 학생이 뒤로 가기로 나갈 곳(물러날 기록이 없을 때). 학생 판은 수업 판처럼 나가기 전에 묻는다
 */
export default function GroupBoard({ room, act, g, role, self = null, activity, names, onBack, onAlwaysNames, onView, share = false, teacherName = '', exitTo = '/' }) {
  const fallbackNames = useMemo(() => (who) => ({ name: who }), [])
  return (
    <div className={styles.gbRoot} data-group-board={g} data-role={role}>
      <Board
        key={`${act}/${g}`}
        room={room}
        act={act}
        g={g}
        role={role}
        self={self}
        activity={activity}
        names={names ?? fallbackNames}
        onBack={onBack}
        onAlwaysNames={onAlwaysNames}
        onView={onView}
        share={share}
        teacherName={teacherName}
        exitTo={exitTo}
      />
    </div>
  )
}
