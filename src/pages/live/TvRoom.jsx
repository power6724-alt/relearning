import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { createBoardEngine } from '../../board/BoardEngine.js'
import { UI } from '../../board/config.js'
import { createRtdbStore } from '../../board/store/rtdbStore.js'
import { isTeacherRegistered } from '../../lib/classes.js'
import { db } from '../../lib/firebase.js'
import { watchUser } from '../../lib/firebaseAuth.js'
import { groupNo, groupScope } from '../../lib/groups.js'
import { lookupRoom, watchValue } from '../../lib/rooms.js'
import { keepScreenOn } from '../../lib/wakeLock.js'
import { useFullscreen, usePageGuards } from '../board/hooks.js'
import Icon from '../board/icons.jsx'
import LinkView from '../board/LinkView.jsx'
import PageControls from '../board/PageControls.jsx'
import Toast from '../board/Toast.jsx'
import { useBoardState } from '../board/useBoardState.js'
import { useBookFiles } from '../board/useBookFiles.js'
import boardStyles from '../board/BoardPage.module.css'
import LiveShell from './LiveShell.jsx'
import { GroupTvCard } from './group/GroupCards.jsx'
import { GroupTvGrid } from './group/GroupTv.jsx'
import { useActivity } from './group/useActivity.js'
import groupStyles from './group/group.module.css'
import TvTools from './tools/TvTools.jsx'
import Waiting, { TvJoinQr } from './Waiting.jsx'
import liveStyles from './live.module.css'
import styles from './tv.module.css'

// TV 화면 /t/{방}/tv (docs/board-design.md 21.2): 선생님 노트북을 교실 TV에 연결해 여는 보기 전용 화면.
// 선생님 태블릿(진행하는 화면)의 자료·쪽·확대·쓰는 중인 선을 그대로 따라간다. 판만 꽉 차게 보여 준다.
// 이 화면은 DB에 아무것도 쓰지 않는다: 진행권(live/{방}/host)도, 접속 기록도, 학생 쓰기 마감 시각도 건드리지 않는다.
// 그래서 같은 수업을 TV 화면 여러 개로 열어도 된다. 저장소와 엔진의 역할은 둘 다 'tv'(쓰는 길이 모두 막혀 있다).
// 모둠 수업(22.5 "TV"): 모둠 활동 중에는 모둠 카드 격자와 지난 시간(이름은 띄우지 않는다), 공유 중에는 공유한 모둠의 판(선생님을 따라간다).

const HIDE_MS = 3000 // 마우스가 멈추고 이만큼 지나면 구석 단추와 커서를 숨긴다
const NO_TOASTS = []
const CSS_VARS = {
  '--active': UI.active,
  '--active-bg': UI.activeBg,
  '--rail-btn': `${UI.toolbarButtonPx}px`,
  '--page-btn': `${UI.pageButtonPx}px`,
}

const problem = (kind, cause) => Object.assign(new Error(kind, { cause }), { kind })

/** 지금 로그인한 사람(처음 상태가 정해지면 한 번). 없으면 null */
const firstUser = () =>
  new Promise((resolve) => {
    const stop = watchUser((user) => {
      stop()
      resolve(user)
    })
  })

/**
 * TV 화면의 방: 선생님 확인 → (수업이 아직 열려 있는지) → 저장소 → 자료 목록·수업 값 받기.
 * 수업이 끝나거나(now/{반}이 이 방이 아님) 방이 지워지면 'ended'.
 * @param {string} room
 * @returns {{ phase: 'loading' | 'ready' | 'ended' | 'error', store?: object, classId?: string | null, uid?: string, error?: Error }}
 */
function useTvSession(room) {
  const [state, setState] = useState({ phase: 'loading' })
  useEffect(() => {
    let cancelled = false
    let store = null
    const stops = []
    const shut = () => {
      for (const stop of stops.splice(0)) stop()
      store?.destroy()
      store = null
    }
    const finish = (next) => {
      if (cancelled) return
      cancelled = true
      shut()
      setState(next)
    }
    // 듣개를 단다. 다는 도중에 끝났으면 바로 뗀다
    const listen = (stop) => {
      if (cancelled) stop()
      else stops.push(stop)
    }
    const ended = () => finish({ phase: 'ended' })

    const run = async () => {
      // 선생님 화면과 같은 확인 (LiveRoom의 useRoomSession). 진행권은 건드리지 않는다
      const user = await firstUser()
      if (cancelled) return
      if (!user || user.anonymous) throw problem('signed-out')
      const [found, registered] = await Promise.all([lookupRoom(db, room), isTeacherRegistered(db, user.uid)])
      if (cancelled) return
      if (!registered) throw problem('signed-out')
      if (!found.exists) throw problem('no-room')
      if (found.owner !== user.uid) throw problem('not-owner')
      listen(watchValue(db, `rooms/${room}/owner`, (value) => typeof value === 'string', (exists) => !exists && ended(), () => {}))
      if (found.class) {
        // 그 반에 열린 수업이 이 방이 아니면(끝났거나 다른 수업을 열었다) 끝난 것으로 본다. 처음 값을 받은 뒤에 들어간다
        await new Promise((resolve) => {
          listen(
            watchValue(
              db,
              `now/${found.class}/room`,
              (value) => value,
              (value) => {
                if (value !== room) ended()
                resolve()
              },
              () => resolve(), // 듣지 못해도 화면은 보여 준다
            ),
          )
        })
        if (cancelled) return
      }
      store = createRtdbStore({ db, room, role: 'tv' })
      try {
        await Promise.all([store.doc('mats').whenReady(), store.doc('live').whenReady()])
      } catch (error) {
        throw problem('denied', error)
      }
      if (cancelled) return
      setState({ phase: 'ready', store, classId: found.class, uid: user.uid })
    }
    run().catch((error) => finish({ phase: 'error', error }))
    return () => {
      cancelled = true
      shut()
    }
  }, [room])
  return state
}

/**
 * 수업을 시작했는가 (live.started. 값이 없으면 시작한 것). 한 번 시작한 것을 보면 대기 화면으로 되돌아가지 않는다.
 * LiveRoom의 useStarted와 같은 규칙이다.
 * @param {object | null} store
 * @returns {boolean | null}
 */
function useStarted(store) {
  const [seen, setSeen] = useState(null)
  useEffect(() => {
    if (!store) return undefined
    const live = store.doc('live')
    return live.subscribe(() => {
      if (live.get('started') !== false) setSeen(store)
    })
  }, [store])
  if (!store) return null
  return seen === store || store.doc('live').get('started') !== false
}

/**
 * 마우스가 최근에 움직였는가. 움직이면 true, 멈추고 ms가 지나면 false.
 * @param {number} ms
 * @returns {boolean}
 */
function useMouseActive(ms) {
  const [active, setActive] = useState(false)
  useEffect(() => {
    let timer = 0
    const onMove = (e) => {
      if (e.pointerType && e.pointerType !== 'mouse') return
      setActive(true)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setActive(false), ms)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('mousemove', onMove)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('mousemove', onMove)
    }
  }, [ms])
  return active
}

const OFFLINE_AFTER_MS = 2000 // 잠깐 끊겼다 바로 붙는 것은 알리지 않는다 (수업 화면의 끊김 띠와 같다)

/** 연결이 끊겨 따라가지 못하는 동안 TV 위쪽에 뜨는 작은 안내 (엔진의 connected: 수업 화면의 끊김 띠와 같은 값) */
function OfflineChip({ engine }) {
  const connected = useBoardState(engine, (s) => s.connected)
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (connected !== false) return undefined
    const timer = setTimeout(() => setLate(true), OFFLINE_AFTER_MS)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [connected])
  if (!late || connected !== false) return null
  return (
    <div className={styles.offline} role="status" data-tv-offline="">
      연결이 끊겼어요. 다시 연결하는 중…
    </div>
  )
}

/**
 * 모둠 활동 중인 자료의 키 (live.group. 모양이 틀린 값은 없는 것으로 본다)
 * @param {object} store 방의 저장소
 * @returns {string | null}
 */
function useLiveGroup(store) {
  const [live, setLive] = useState(null)
  useEffect(() => {
    const doc = store.doc('live')
    return doc.subscribe(() => {
      const value = doc.get('group')
      setLive(typeof value === 'string' && /^m[0-9]{1,4}$/.test(value) ? value : null)
    })
  }, [store])
  return live
}

const NO_AUTHORS = null

/**
 * 판만 꽉 차게: 캔버스 두 장, 링크 자료의 틀, 파일 없는 PDF의 안내, 구석의 [전체 화면] [나가기].
 * 모둠 판(공유 중)에도 쓴다: authors를 주면 엔진이 쓴 사람 층들을 듣고(store는 그 모둠 자리의 저장소), pill을 위 가운데에 띄운다.
 * @param {{ store: object, room: string, authors?: string[] | null, pill?: string | null, liveGroup?: string | null, liveActivity?: object | null }} props
 *   liveGroup·liveActivity: 수업 판일 때 모둠 활동 중인 자료와 그 값 (진행 중이면 모둠 격자, 아니면 안내 카드)
 */
function TvBoard({ store, room, uid = null, authors = NO_AUTHORS, pill = null, liveGroup = null, liveActivity = null }) {
  const navigate = useNavigate()
  // [입장 QR]: 수업 중에도 TV에 학생 입장 QR을 크게 띄운다 (2026-12-06 사용자 요청). 이 TV 화면에만 (DB에 쓰지 않는다)
  const [qrOpen, setQrOpen] = useState(false)
  const rootRef = useRef(null)
  const stageRef = useRef(null)
  const mainRef = useRef(null)
  const liveRef = useRef(null)
  const overlayRef = useRef(null)
  const [engine, setEngine] = useState(null)
  const authorsKey = authors ? authors.join(',') : null
  const authorsRef = useRef(authorsKey) // 엔진을 만들 때의 쓴 사람 목록 (그 뒤로는 setAuthors로 맞춘다)
  useEffect(() => {
    authorsRef.current = authorsKey
  })

  // 엔진은 DOM이 생긴 뒤에 만들고, 화면이 사라질 때 없앤다 (StrictMode에서는 만들기 → 없애기 → 만들기)
  useEffect(() => {
    const created = createBoardEngine({
      rootEl: rootRef.current,
      stageEl: stageRef.current,
      mainCanvas: mainRef.current,
      liveCanvas: liveRef.current,
      overlayEl: overlayRef.current,
      editorEl: null,
      store,
      role: 'tv',
      ...(authorsRef.current !== null ? { authors: authorsRef.current ? authorsRef.current.split(',') : [] } : null),
    })
    setEngine(created)
    // 개발 서버에서만: 브라우저 시험이 엔진 상태를 읽는 손잡이
    if (import.meta.env.DEV) window.__board = { engine: created, store }
    return () => {
      created.destroy()
      setEngine(null)
      if (import.meta.env.DEV && window.__board?.engine === created) delete window.__board
    }
  }, [store])

  // 모둠 판: 새로 쓰기 시작한 사람의 층도 듣는다
  useEffect(() => {
    if (engine && authorsKey !== null) engine.setAuthors(authorsKey ? authorsKey.split(',') : [])
  }, [engine, authorsKey])

  // 교재(f가 있는 PDF)는 저절로 받아 붙인다 (19.7). TV는 미리 저장(warm)하지 않는다
  const books = useBookFiles(engine, { role: 'tv' })
  usePageGuards(rootRef)
  const fullscreen = useFullscreen(() => {})
  const [canFullscreen] = useState(() => Boolean(document.fullscreenEnabled && typeof document.documentElement.requestFullscreen === 'function'))
  const mouse = useMouseActive(HIDE_MS)
  // 모둠 수업 (22.5): 활동 중이면 모둠 격자, 그 밖에 모둠 활동 중이거나 선생님이 모둠 수업 자료를 보고 있으면 안내 카드
  const viewing = useBoardState(engine, (s) => (s.page.status === 'group' ? s.materialId : null)) ?? null
  const groupAct = authors ? null : (liveGroup ?? viewing)
  const grid = Boolean(liveGroup && groupAct === liveGroup && liveActivity?.state === 'run' && liveActivity.cfg)

  return (
    <div ref={rootRef} className={`${boardStyles.board} ${styles.tv} ${mouse ? '' : styles.idle}`} style={CSS_VARS} data-tv-root="">
      <div ref={stageRef} className={`${boardStyles.stage} ${styles.stage}`}>
        <canvas ref={mainRef} className={boardStyles.canvas} />
        <canvas ref={liveRef} className={boardStyles.canvas} data-live-canvas="" />
        <div ref={overlayRef} className={boardStyles.overlay}>
          {/* 학생처럼: 넘김 단추·회전 단추 없이 쪽 번호만 (엔진의 follow가 늘 참). 옛 PDF는 이 기기에서 파일을 한 번 고른다 */}
          {engine && <PageControls engine={engine} role="student" books={books} noFileText="이 기기의 PDF 파일을 열어 주세요" />}
        </div>
        {/* 유튜브는 보통·"TV에서만" 모두 선생님 화면과 같은 틀 (재생은 노트북에서 누른다) */}
        {engine && <LinkView engine={engine} position="none" role="teacher" />}
        {grid ? (
          <GroupTvGrid room={room} act={liveGroup} activity={liveActivity} />
        ) : (
          groupAct && (
            <div className={liveStyles.tvGroup} data-tv-group={groupAct}>
              <GroupTvCard room={room} act={groupAct} />
            </div>
          )
        )}
        {pill && (
          <div className={groupStyles.tvSharePill} data-tv-share-pill="">
            {pill}
          </div>
        )}
        <Toast engine={engine} toasts={NO_TOASTS} />
        {engine && <OfflineChip engine={engine} />}
        {qrOpen && (
          <div className={styles.qrCover} data-tv-qr-cover="" onClick={() => setQrOpen(false)}>
            <TvJoinQr uid={uid} />
          </div>
        )}
      </div>
      {mouse && (
        <div className={styles.corner}>
          {uid && (
            <button type="button" className={styles.cornerBtn} aria-pressed={qrOpen} data-tv-qr-toggle="" onClick={() => setQrOpen((v) => !v)}>
              {qrOpen ? '입장 QR 닫기' : '입장 QR'}
            </button>
          )}
          {canFullscreen && (
            <button type="button" className={styles.cornerBtn} data-tv-fullscreen="" onClick={fullscreen.toggle}>
              <Icon name={fullscreen.active ? 'exitFullscreen' : 'fullscreen'} size={22} />
              {fullscreen.active ? '전체 화면 끝내기' : '전체 화면'}
            </button>
          )}
          <button type="button" className={styles.cornerBtn} data-tv-exit="" onClick={() => navigate('/t')}>
            <Icon name="close" size={22} />
            나가기
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * 공유 중인 모둠의 판 (22.5 "공유"): 그 모둠 자리의 저장소(역할 'tv')로 TvBoard를 띄운다. 선생님을 따라간다(공유 중에는 follow가 켜져 있다).
 * @param {{ room: string, act: string, g: string, activity: object }} props
 */
function TvShared({ room, uid, act, g, activity }) {
  const [store, setStore] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const made = createRtdbStore({ db, room, role: 'tv', scope: groupScope(room, act, g) })
    let alive = true
    made.doc('mats').whenReady().then(
      () => alive && setStore(made),
      () => alive && setFailed(true),
    )
    return () => {
      alive = false
      setStore(null)
      Promise.resolve().then(() => made.destroy()) // 엔진(TvBoard)이 먼저 없어지게 한 박자 뒤에
    }
  }, [room, act, g])
  const authors = activity?.authors?.[g]
  const list = useMemo(() => (authors ? [...authors] : []), [authors])
  if (!store) {
    return (
      <LiveShell>
        <section className={liveStyles.notice} role="status" data-tv-share-loading={failed ? 'failed' : ''}>
          <h1 className={liveStyles.heading}>{failed ? '공유한 모둠 판을 열지 못했어요' : `${groupNo(g)}모둠 판을 여는 중…`}</h1>
        </section>
      </LiveShell>
    )
  }
  return <TvBoard store={store} room={room} uid={uid} authors={list} pill={`${groupNo(g)}조 공유 중`} />
}

/** 방의 판 또는 (공유 중이면) 공유한 모둠의 판 */
function TvMain({ store, room, uid }) {
  const liveGroup = useLiveGroup(store)
  const { activity } = useActivity(room, liveGroup)
  const shared = liveGroup && activity?.state === 'done' && activity.share ? activity.share : null
  return (
    <>
      {shared ? (
        <TvShared key={`${liveGroup}/${shared}`} room={room} uid={uid} act={liveGroup} g={shared} activity={activity} />
      ) : (
        <TvBoard store={store} room={room} uid={uid} liveGroup={liveGroup} liveActivity={activity ?? null} />
      )}
      {/* 수업 도구 (23장): 타이머·초시계, 함께 보는 뽑기·섞기. 판이 바뀌어도(모둠 공유 등) 그대로 떠 있게 판 밖에 둔다 */}
      <TvTools room={room} />
    </>
  )
}

/** 판서 화면 밖의 안내 상자 */
function Notice({ title, children, ...rest }) {
  return (
    <LiveShell>
      <section className={liveStyles.notice} {...rest}>
        <h1 className={liveStyles.heading}>{title}</h1>
        {children}
        <div className={liveStyles.actions}>
          <Link to="/t" className={liveStyles.primaryBtn}>
            내 반으로
          </Link>
        </div>
      </section>
    </LiveShell>
  )
}

/** 못 들어간 까닭 (선생님 화면과 같은 말) */
function explain(error) {
  switch (error.kind) {
    case 'no-room':
      return { title: '수업을 찾을 수 없어요', text: '주소를 다시 확인해 주세요. 지난 수업 목록에서 지운 수업일 수도 있어요.' }
    case 'not-owner':
      return { title: '이 수업은 다른 선생님 계정의 것이에요', text: '수업을 만든 계정으로 로그인하면 열 수 있어요.' }
    case 'denied':
      return { title: '이 수업을 읽을 권한이 없어요', text: '화면을 새로고침해 주세요.' }
    default:
      return { title: 'TV 화면을 열지 못했어요', text: /[가-힣]/.test(error.message ?? '') ? error.message : '잠시 뒤 다시 시도해 주세요.' }
  }
}

function TvSession({ room }) {
  const state = useTvSession(room)
  const store = state.phase === 'ready' ? state.store : null
  const started = useStarted(store)
  // TV 화면이 떠 있는 동안 노트북 화면이 꺼지지 않게 한다
  useEffect(() => keepScreenOn(), [])

  if (state.phase === 'ready' && !started) return <Waiting role="tv" room={room} classId={state.classId} uid={state.uid} />
  if (state.phase === 'ready') return <TvMain store={store} room={room} uid={state.uid} />
  if (state.phase === 'ended') {
    return (
      <Notice title="수업이 끝났어요" data-tv-ended="">
        <p>이 수업은 끝났어요. 다음 수업을 열면 [TV로 보기]로 다시 들어오세요.</p>
      </Notice>
    )
  }
  if (state.phase === 'error') {
    if (state.error.kind === 'signed-out') return <Navigate to="/t" replace />
    const { title, text } = explain(state.error)
    return (
      <Notice title={title} data-room-error={state.error.kind ?? 'failed'}>
        <p>{text}</p>
      </Notice>
    )
  }
  return (
    <LiveShell>
      <section className={liveStyles.notice} role="status" data-room-loading="loading">
        <h1 className={liveStyles.heading}>TV 화면을 여는 중…</h1>
      </section>
    </LiveShell>
  )
}

/** TV 화면. 주소 /t/{방}/tv에서 방 코드를 읽는다 */
export default function TvRoom() {
  const { room = '' } = useParams()
  return <TvSession key={room} room={room} />
}
