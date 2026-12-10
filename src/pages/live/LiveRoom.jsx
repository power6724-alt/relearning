import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { createBoardEngine } from '../../board/BoardEngine.js'
import { createRtdbStore } from '../../board/store/rtdbStore.js'
import { watchAway } from '../../lib/away.js'
import { isTeacherRegistered, resetPin, unlock } from '../../lib/classes.js'
import { db } from '../../lib/firebase.js'
import { watchUser } from '../../lib/firebaseAuth.js'
import { refreshActivity, shareGroup, stopShare } from '../../lib/groups.js'
import { parseInfo } from '../../lib/lessons.js'
import { formatView, startPresence } from '../../lib/presence.js'
import { claimHost, endLesson, enterAsTeacher, holdHost, isHostOrFree, kickGuest, lookupRoom, refreshUntil, waitConnected, watchHost, watchValue } from '../../lib/rooms.js'
import { keepScreenOn } from '../../lib/wakeLock.js'
import BoardPage from '../board/BoardPage.jsx'
import { useBoardState } from '../board/useBoardState.js'
import Confirm from '../teacher/Confirm.jsx'
import { useBooks, useBusy, useClassInfos, useConfirm, useStore } from '../teacher/hooks.js'
import GuestPopup from './GuestPopup.jsx'
import GroupBoard from './group/GroupBoard.jsx'
import { GroupWait } from './group/GroupCards.jsx'
import GroupStudent from './group/GroupStudent.jsx'
import { readTemplate } from './group/groupTemplate.js'
import { makeLookup } from './group/groupText.js'
import { useActivity, useGroupInfos } from './group/useActivity.js'
import LessonBar from './LessonBar.jsx'
import { useLessonData } from './lessonData.js'
import LiveShell from './LiveShell.jsx'
import PresenceProbe from './PresenceProbe.jsx'
import PresencePanel from './PresencePanel.jsx'
import StudentTools from './tools/StudentTools.jsx'
import Waiting from './Waiting.jsx'
import styles from './live.module.css'

// 학생 모니터링 창(21.3)은 선생님이 처음 열 때 따로 받는다(학생 화면은 받지 않는다)
const Monitor = lazy(() => import('./Monitor.jsx'))
// 모둠 수업(22장)의 선생님 화면(설정 창, 모둠 화면, 위 막대의 시계)도 선생님만 받는다
const GroupStage = lazy(() => import('./group/GroupStage.jsx'))
const GroupBar = lazy(() => import('./group/GroupStage.jsx').then((module) => ({ default: module.GroupBar })))
const GroupSetup = lazy(() => import('./group/GroupSetup.jsx'))
// 수업 도구(23장)의 선생님 쪽(⋯ 메뉴, 타이머·초시계·집중벨 창, 뽑기 설정)도 선생님만 받는다
const TeacherTools = lazy(() => import('./tools/TeacherTools.jsx'))
const MSG_GROUP_LOCK = '모둠 수업 중에는 다른 자료로 갈 수 없어요. 먼저 [모둠 종료]를 눌러 주세요.'
const GROUP_HISTORY = 'groupBoard' // history.state에 넣는 "선생님이 들어간 모둠 판" 표시 (뒤로 가기로 카드 격자에 돌아온다)
const SHARE_HISTORY = 'groupShare' // history.state에 넣는 "공유 중" 표시 (뒤로 가기 = 공유 끝내기 → 결과 격자)

// 실시간 수업의 방 하나. 두 가지로 쓴다 (docs/board-design.md 17.5 ~ 17.7):
//   선생님: 주소 /t/{방}. 방 코드를 주소에서 읽고, 등록된 선생님이 자기 방을 열 때만 들어간다. 한 수업을 "진행"하는 화면은 하나뿐이다(host).
//   학생·게스트: 입장 화면(src/pages/entry)이 표를 확인한 뒤 이 화면을 그 자리에 끼워 넣는다(주소는 바뀌지 않는다).
// design 16.7의 "들어가는 순서"를 이 파일 한 곳에서 한다:
//   (선생님) 로그인·방 확인 → 진행하는 화면 정하기 → 저장소 → 자료 목록·수업 값 받기 → (선생님) 빠진 값 채우기 / (학생) 자료가 생길 때까지 기다리기 → 판서 화면(엔진)
// 엔진은 방이 준비된 뒤에야 만든다(16.6). 화면이 사라질 때는 엔진 → 저장소 순으로 없앤다.
// 차시 수업(18.4)은 두 단계로 연다: 방이 준비돼도 live.started가 false인 동안은 판서 화면(엔진) 대신 대기 화면(Waiting.jsx)을 띄우고,
// 선생님이 [수업 시작]을 눌러 true가 되면(값이 없는 4번까지의 방은 처음부터) 그때 판서 화면을 만든다.

const SLOW_MS = 8000 // 이만큼 지나도 못 들어가면 "연결을 확인해 주세요"를 덧붙인다
const TAB_KEY = 'relearning:tab'
const NONE = []

const problem = (kind, cause) => Object.assign(new Error(kind, { cause }), { kind })

let memoryTab = null
/** 이 화면(탭)의 번호. 새로고침해도 같다(sessionStorage). 한 수업을 진행하는 화면을 가리는 데 쓴다 */
function tabId() {
  try {
    const saved = window.sessionStorage.getItem(TAB_KEY)
    if (saved && /^[a-z0-9]{8,20}$/.test(saved)) return saved
  } catch {
    // 저장할 수 없는 브라우저(개인정보 보호 창 등)에서는 이 화면이 떠 있는 동안만 같은 번호를 쓴다
  }
  memoryTab ??= Array.from({ length: 12 }, () => Math.floor(Math.random() * 36).toString(36)).join('')
  try {
    window.sessionStorage.setItem(TAB_KEY, memoryTab)
  } catch {
    // 위와 같다
  }
  return memoryTab
}

/** 지금 로그인한 사람(처음 상태가 정해지면 한 번). 없으면 null */
const firstUser = () =>
  new Promise((resolve) => {
    const stop = watchUser((user) => {
      stop()
      resolve(user)
    })
  })

/** 지금 그 수업을 진행하는 화면의 번호를 한 번 읽는다. 없으면 null */
const firstHost = (room) =>
  new Promise((resolve, reject) => {
    let stop = null
    let done = false
    const finish = (settle, value) => {
      if (done) return
      done = true
      if (stop) stop()
      settle(value)
    }
    stop = watchHost(db, room, (host) => finish(resolve, host), (error) => finish(reject, error))
    if (done) stop()
  })

/**
 * 준비된 방: 저장소와, 그 저장소에 붙은 엔진들을 함께 가진다.
 * 없앨 때 엔진을 먼저, 저장소를 나중에 없애려고 엔진을 여기서 만든다 (React는 바깥 화면의 정리를 안쪽보다 먼저 부른다).
 */
function makeSession({ store, role, self }) {
  const engines = new Set()
  let closed = false
  return {
    store,
    createEngine(elements) {
      const engine = createBoardEngine({ ...elements, store, role, self })
      engines.add(engine)
      return engine
    },
    close() {
      if (closed) return
      closed = true
      for (const engine of engines) engine.destroy() // 여러 번 불러도 된다 (판서 화면도 스스로 부른다)
      store.destroy()
    },
  }
}

const REFRESH_MS = 30 * 60 * 1000

// 교사가 방을 열어 둔 동안, 학생이 쓸 수 있는 시각(until = 지금 + 12시간)을 가끔 새로 쓴다.
// 들어올 때만 쓰면, 전날 열어 둔 탭으로 다음 날 수업할 때 학생 쓰기가 잠기는데 교사 화면에는 "필기 허용"이 켜져 있다.
// 태블릿이 잠든 동안에는 타이머가 돌지 않으므로, 화면이 다시 보일 때와 다시 연결될 때에도 쓴다.
function keepRoomOpen(room) {
  let last = Date.now()
  const refresh = (force) => {
    if (!force && Date.now() - last < 60 * 1000) return // 잇달아 여러 번 쓰지 않는다
    last = Date.now()
    refreshUntil(db, room)
  }
  const timer = window.setInterval(() => refresh(true), REFRESH_MS)
  const onVisible = () => {
    if (document.visibilityState === 'visible') refresh(false)
  }
  document.addEventListener('visibilitychange', onVisible)
  const stopConnected = watchValue(db, '.info/connected', (value) => value === true, (connected) => connected && refresh(false))
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', onVisible)
    stopConnected()
  }
}

/**
 * 방에 들어간다. phase가 'ready'가 된 뒤의 대기 화면/판서 화면 가르기는 Room이 live.started로 한다 (useStarted).
 * @param {{ role: 'teacher' | 'student', room: string, self: string | null, refusedRef: { current: (() => void) | undefined } }} options
 * @returns {[{ phase: 'loading' | 'waiting' | 'ready' | 'hosted' | 'refused' | 'error', session?: object, uid?: string, classId?: string | null, lost?: boolean, error?: Error }, () => void]}
 *   hosted: 다른 화면이 이 수업을 진행하고 있다(선생님). 두 번째 값을 부르면 이 화면이 이어 받는다.
 *   refused: 읽기가 거절됐다(학생·게스트). refusedRef의 함수를 불러 알렸고, 무슨 뜻인지는 입장 화면이 정한다
 */
function useRoomSession({ role, room, self, refusedRef }) {
  const [state, setState] = useState({ phase: 'loading' })
  const [take, setTake] = useState({ n: 0, claim: false }) // [여기서 이어 하기]를 누르면 claim: true로 다시 들어간다
  useEffect(() => {
    const teacher = role === 'teacher'
    let cancelled = false
    let store = null
    let session = null
    let stopHolding = null
    let waitDone = null // 자료를 기다리는 약속을 끝내는 함수
    const stops = [] // 걸어 둔 듣개·타이머를 푸는 함수들

    // 엔진 → 저장소 순으로 없애고, 걸어 둔 것을 모두 푼다
    const shut = () => {
      for (const stop of stops.splice(0)) stop()
      waitDone?.()
      if (session) session.close()
      else store?.destroy()
      session = null
      store = null
    }
    const stopAs = (next) => {
      if (cancelled) return false
      cancelled = true
      shut()
      setState(next)
      return true
    }
    // 읽기가 거절됐다(표가 지워졌다, 자리가 넘어갔다, 수업이 끝났다, 게스트 입장이 끝났다). 까닭은 입장 화면이 DB를 다시 읽어 정한다
    const refuse = () => {
      if (stopAs({ phase: 'refused' })) refusedRef.current?.()
    }
    const fail = (error) => {
      if (!stopAs({ phase: 'error', error })) return
      stopHolding?.()
      stopHolding = null
    }
    // 들어와 있는 동안 방이 지워지면(선생님이 지난 수업 목록에서 지움) 판서 화면을 닫고 알린다.
    // 그대로 두면 자료·설정이 사라진 빈 방에 남아 "선생님이 필기를 잠갔어요"만 보게 된다. 자료를 기다리는 중이어도 여기서 끝낸다
    const watchRoom = () => {
      stops.push(
        watchValue(
          db,
          `rooms/${room}/owner`,
          (value) => typeof value === 'string',
          (exists) => {
            if (exists) return
            if (teacher) fail(problem('closed'))
            else refuse()
          },
          () => {}, // 듣지 못해도 수업은 계속한다
        ),
      )
    }

    const run = async () => {
      let uid = null
      let classId = null
      let tab = null // 이 화면(탭)의 번호 (선생님)
      if (teacher) {
        // 선생님 화면은 구글 로그인이 있어야 한다. 여기서 익명 로그인을 만들지 않는다: 로그인 전이면 /t(로그인 화면)로 보낸다
        const user = await firstUser()
        if (cancelled) return
        if (!user || user.anonymous) throw problem('signed-out')
        uid = user.uid
        const [found, registered] = await Promise.all([lookupRoom(db, room), isTeacherRegistered(db, uid)])
        if (cancelled) return
        if (!registered) throw problem('signed-out') // /t가 등록 방법을 보여 준다
        if (!found.exists) throw problem('no-room')
        if (found.owner !== uid) throw problem('not-owner')
        classId = found.class
        watchRoom()

        // 진행하는 화면 정하기 (17.5). 같은 계정이 여러 기기·탭에서 같은 방을 열 수 있으므로, 화면 하나만 엔진을 만든다
        tab = tabId()
        if (take.claim) {
          await claimHost(db, room, tab)
        } else {
          const host = await firstHost(room)
          if (cancelled) return
          if (host !== null && host !== tab) {
            stopAs({ phase: 'hosted', uid, classId })
            return
          }
        }
        if (cancelled) return
        // host에 내 번호가 적힌 것을 확인한 뒤에 저장소와 엔진을 만든다. 그 사이 다른 화면이 가져가면 onLost가 온다.
        // "내가 물러나야 하는가"는 onLost만 보고 정한다: 끊겨 있는 동안에는 이 화면의 watchHost가 빈 값을 알린다
        const confirmed = new Promise((resolve) => {
          stops.push(watchHost(db, room, (host) => host === tab && resolve(), () => {}))
        })
        stopHolding = holdHost(db, room, tab, () => {
          stopHolding = null
          // 끊긴 동안 넘긴 쪽·확대 같은 값을 들고 있었다면 버린다. 보내면 이어 받은 기기의 수업이 이 기기의 옛 쪽으로 튄다
          store?.discardHeld()
          stopAs({ phase: 'hosted', uid, classId, lost: true })
        })
        await confirmed
        if (cancelled) return
      }

      // 선생님 화면은 끊겼다 돌아왔을 때, 들고 있던 수업 값을 보내기 전에 "아직 내가 진행하는 화면인가"를 서버에 묻는다(17.5)
      store = createRtdbStore({ db, room, role, self: teacher ? uid : self, mayFlushHeld: teacher ? () => isHostOrFree(db, room, tab) : undefined })
      if (!teacher) {
        // 듣던 것이 끊기면(거절) 입장 화면에 알린다. 저장소가 알리는 도중에 저장소를 없애지 않게 한 박자 늦춘다
        stops.push(
          store.onError((event) => {
            if (event?.code === 'denied') Promise.resolve().then(refuse)
          }),
        )
        watchRoom()
      }
      const mats = store.doc('mats')
      try {
        await Promise.all([mats.whenReady(), store.doc('live').whenReady()])
      } catch (error) {
        if (cancelled) return
        if (!teacher) {
          refuse()
          return
        }
        throw problem('denied', error)
      }
      if (cancelled) return
      if (teacher) {
        // 학생이 쓸 수 있는 시각을 새로 쓰고, 빠진 기본값을 채운다
        await enterAsTeacher(db, room)
      } else if (Object.keys(mats.all()).length === 0) {
        // 방은 있는데 자료가 아직 없다(선생님 쪽 준비가 덜 됨). 하나라도 생길 때까지 기다린다
        setState({ phase: 'waiting' })
        await new Promise((resolve) => {
          waitDone = resolve
          stops.push(
            mats.subscribe(() => {
              if (Object.keys(mats.all()).length > 0) resolve()
            }),
          )
        })
        waitDone = null
      }
      if (cancelled) return
      session = makeSession({ store, role, self: teacher ? uid : self })
      setState({ phase: 'ready', session, uid, classId })
      if (teacher) stops.push(keepRoomOpen(room))
    }
    run().catch((error) => fail(error))
    return () => {
      cancelled = true
      shut()
      stopHolding?.() // host가 내 것이면 지운다(다른 기기가 묻지 않고 바로 들어올 수 있게)
    }
  }, [role, room, self, take, refusedRef])
  const takeOver = useCallback(() => {
    setState({ phase: 'loading' })
    setTake((old) => ({ n: old.n + 1, claim: true }))
  }, [])
  return [state, takeOver]
}

/**
 * 수업을 시작했는가 (live.started. 값이 없으면 시작한 것으로 본다: 4번까지의 방과 빈 수업).
 * 한 번 시작한 것을 보면 그 저장소에서는 계속 시작한 것으로 친다(판서 화면을 만든 뒤 대기 화면으로 되돌아가지 않는다).
 * @param {object | null} store 준비된 저장소 (없으면 null을 돌려준다)
 * @returns {boolean | null}
 */
function useStarted(store) {
  const [seen, setSeen] = useState(null) // 시작한 것을 본 저장소
  useEffect(() => {
    if (!store) return undefined
    const live = store.doc('live')
    const read = () => {
      if (live.get('started') !== false) setSeen(store)
    }
    return live.subscribe(read) // 지금 값도 곧바로 한 번 알려 온다
  }, [store])
  if (!store) return null
  return seen === store || store.doc('live').get('started') !== false
}

/**
 * 수업 값(live) 한 칸을 듣는다. 모둠 활동 중이면 live.group에 그 자료의 키가 있다 (22.2).
 * @param {object | null} store 준비된 저장소
 * @param {string} key
 * @returns {any} 없으면 undefined
 */
function useLiveKey(store, key) {
  const [value, setValue] = useState(undefined)
  useEffect(() => {
    if (!store) return undefined
    const live = store.doc('live')
    return live.subscribe(() => setValue(live.get(key)))
  }, [store, key])
  return store ? value : undefined
}

/** 모둠 활동 중인 자료의 키 (모양이 틀린 값은 없는 것으로 본다) */
function useLiveGroup(store) {
  const value = useLiveKey(store, 'group')
  return typeof value === 'string' && /^m[0-9]{1,4}$/.test(value) ? value : null
}

/** 수업명(대기 화면 정보의 title). 모둠 수업 주제의 처음 값으로 쓴다 */
function useLessonTitle(room) {
  const [title, setTitle] = useState('')
  useEffect(() => watchValue(db, `meta/${room}/info`, (value) => parseInfo(value)?.title ?? '', setTitle, () => {}), [room])
  return title
}

/** 로그인한 선생님의 이름 (구글 계정. 모둠 판의 커서 이름표 "{이름} 선생님"). 없으면 '' */
function useTeacherName() {
  const [name, setName] = useState('')
  useEffect(() => watchUser((user) => setName(user && !user.anonymous ? (user.name ?? '').trim() : '')), [])
  return name
}

/** 못 들어간 까닭을 화면에 보여 줄 말로 바꾼다 (선생님 화면) */
function explain(error, room) {
  const retry = { label: '다시 시도', reload: true }
  const home = { label: '내 반으로', to: '/t' }
  switch (error.kind) {
    case 'no-room':
      return { title: '수업을 찾을 수 없어요', text: `주소(${room.slice(0, 20)})를 다시 확인해 주세요. 지난 수업 목록에서 지운 수업일 수도 있어요.`, actions: [home] }
    case 'closed':
      return { title: '수업이 끝났어요', text: '이 수업은 지워졌어요. 이 수업의 필기는 더 볼 수 없어요.', actions: [home] }
    case 'not-owner':
      return { title: '이 수업은 다른 선생님 계정의 것이에요', text: '수업을 만든 계정으로 로그인하면 열 수 있어요.', actions: [home] }
    case 'denied':
      return { title: '이 수업을 읽을 권한이 없어요', text: 'Firebase 콘솔에 새 보안 규칙이 게시되었는지 확인해 주세요. (설치 안내서의 "보안 규칙 게시")', actions: [retry] }
    default:
      // src/lib가 던지는 오류는 우리말이라 그대로 보여 준다
      return { title: '수업에 들어가지 못했어요', text: /[가-힣]/.test(error.message ?? '') ? error.message : '', actions: [retry, home] }
  }
}

/** 판서 화면 밖의 안내 상자 (들어가는 중, 못 들어감, 다른 기기에서 진행 중) */
function Notice({ title, children, ...rest }) {
  return (
    <LiveShell>
      <section className={styles.notice} {...rest}>
        <h1 className={styles.heading}>{title}</h1>
        {children}
      </section>
    </LiveShell>
  )
}

/** 선생님이 들어간 모둠 판, 또는 공유 중인 판 (판 자리를 덮는다. 모둠원 이름·접속 점은 명단과 접속 현황에서) */
function TeacherGroup({ room, act, g, data, onBack, share = false, teacherName = '' }) {
  const { activity } = useActivity(room, act)
  const nick = activity?.nick
  const names = useMemo(() => makeLookup(data, nick), [data, nick])
  return <GroupBoard room={room} act={act} g={g} role="teacher" activity={activity ?? null} names={names} onBack={onBack} share={share} teacherName={teacherName} />
}

/** 선생님의 판서 화면: 위 막대(접속 인원·게스트·수업 끝내기), 접속 현황 패널, 게스트 창, (교재 저장소를 연결했으면) 수업 교재를 붙인다 */
function TeacherBoard({ session, room, classId, uid }) {
  const navigate = useNavigate()
  const info = useClassInfos(classId ? [classId] : NONE)[classId]
  const data = useLessonData(room, classId, info?.p ?? '')
  const [panelOpen, setPanelOpen] = useState(false)
  const [guestOpen, setGuestOpen] = useState(false)
  const work = useBusy()
  const confirm = useConfirm()
  const hasClass = Boolean(classId)
  const open = data.door === undefined ? undefined : data.door?.room === room
  const who = (student) => `${student.name}(${student.studentNo})`
  // 교재 저장소를 연결했으면 "+ 자료 추가"에 [수업 교재] (19.8). 교재 목록은 라이브러리 창이 열려 있을 때만 듣는다
  const store = useStore(uid)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const { books } = useBooks(libraryOpen && store?.url ? uid : null)
  const library = store?.url ? { uid, store, books, onOpen: setLibraryOpen } : null
  // 이미지 넣기(25장): 그림 파일도 교재 저장소에 둔다
  const images = useMemo(() => ({ store: store?.url ? store : null }), [store])
  // 학생 모니터링(21.3): 창에 수업 화면의 엔진을 넘겨준다(쪽 그림, 선생님이 보는 곳)
  const [monitorOpen, setMonitorOpen] = useState(false)
  const [boardEngine, setBoardEngine] = useState(null)
  const createTeacherEngine = useCallback(
    (elements) => {
      const made = session.createEngine(elements)
      setBoardEngine(made)
      return made
    },
    [session],
  )

  const onEnd = () =>
    work.run('end', async () => {
      if (!(await confirm.ask({ message: '수업을 끝낼까요?', detail: '학생들이 모두 나가집니다. 필기는 남아요.', okLabel: '수업 끝내기', danger: true }))) return
      await endLesson(db, classId, room)
      navigate('/t')
    })
  const onUnlock = (student) => work.run(`unlock:${student.sid}`, () => unlock(db, classId, student.sid))
  const onResetPin = (student) =>
    work.run(`pin:${student.sid}`, async () => {
      const question = { message: `${who(student)} 학생의 핀번호를 0000으로 되돌릴까요?`, detail: '0000으로 들어와서 새 핀번호를 다시 정하게 돼요. 틀린 횟수도 지워져요.', okLabel: '0000으로 되돌리기' }
      if (await confirm.ask(question)) await resetPin(db, classId, student.sid)
    })
  const onKick = (guest) => work.run(`kick:${guest.uid}`, () => kickGuest(db, room, guest.uid))

  // 모둠 수업 (22.5): 설정 창, 판 자리의 모둠 화면, 자료 목록의 모둠 카드, 활동 중 자료 잠금
  const liveGroup = useLiveGroup(session.store)
  // 들어올 때 모둠 활동(진행 중·공유 중)이 이어지고 있으면, 모둠 판의 학생 쓰기 마감(until)을 새로 쓴다:
  // 몇 시간 뒤 다시 연 수업에서 학생의 펜이 죽어 있지 않게 (방의 until을 새로 쓰는 enterAsTeacher와 같은 뜻).
  // 수업 값(live)은 판서 화면을 만들기 전에 이미 받아 두었으므로 바로 읽는다
  useEffect(() => {
    const act = session.store.doc('live').get('group')
    if (typeof act !== 'string' || !/^m[0-9]{1,4}$/.test(act)) return
    refreshActivity(db, room, act).catch(() => {}) // 거절돼도(옛 규칙) 수업은 그대로
  }, [session, room])
  const lessonTitle = useLessonTitle(room)
  const [setup, setSetup] = useState(null) // { act: 자료 키 | null(새로 만들기), initial?: 수업 설계의 틀 }
  // 수업 설계에서 만든 모둠 자료(틀이 있는 줄): 아직 모둠 수업이 없을 때 처음 고르면 설정 창을 그 틀로 연다 (22.3). 자료마다 한 번만 저절로
  const templateOf = useCallback((id) => readTemplate(session.store.doc('mats').get(id)), [session])
  const autoOpened = useRef(new Set())
  const materials = useBoardState(boardEngine, (s) => s.materials) ?? NONE
  const groupIds = materials.filter((m) => m.kind === 'group').map((m) => m.id)
  const groupInfo = useGroupInfos(room, groupIds)

  // 모둠 판에 들어가기 (22.5): 판 자리를 모둠 판이 덮는다. 들어갈 때 기록 한 칸을 쌓아, 태블릿의 뒤로 가기 몸짓이 카드 격자로 돌아오게 한다.
  // 그 칸에도 수업 화면의 가드 표시(boardGuard)를 넣는다: 수업 화면의 "나갈까요?"가 이 칸으로의 이동에 반응하지 않게 (Monitor.jsx와 같은 방식)
  const [entered, setEntered] = useState(null) // { act, g } | null
  const groupNavigating = useRef(false) // 기록을 물리는 중 (popstate가 올 때까지 두 번 누름을 막는다)
  const enterGroup = useCallback((act, g) => {
    setEntered({ act, g })
    if (!window.history.state?.[GROUP_HISTORY]) window.history.pushState({ ...window.history.state, boardGuard: true, [GROUP_HISTORY]: g }, '')
  }, [])
  // 쌓아 둔 칸을 물린다 (닫는 일은 popstate가 한다)
  const popGroupEntry = useCallback(() => {
    if (groupNavigating.current) return
    groupNavigating.current = true
    setTimeout(() => (groupNavigating.current = false), 1000) // popstate가 오지 않는 브라우저를 위한 안전판
    window.history.back()
  }, [])
  const leaveGroup = useCallback(() => {
    if (window.history.state?.[GROUP_HISTORY]) popGroupEntry()
    else setEntered(null)
  }, [popGroupEntry])
  useEffect(() => {
    const onPop = () => {
      groupNavigating.current = false
      if (!window.history.state?.[GROUP_HISTORY]) setEntered(null)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  // 모둠 활동이 끝나면(live.group이 바뀌면) 모둠 판을 닫는다
  useEffect(() => {
    if (!entered || liveGroup === entered.act) return
    if (window.history.state?.[GROUP_HISTORY]) popGroupEntry()
    else queueMicrotask(() => setEntered(null))
  }, [entered, liveGroup, popGroupEntry])
  const inGroup = Boolean(entered && liveGroup === entered.act)

  // 공유 (22.5 "공유"): 끝난 모둠 수업에서 고른 모둠의 판을 반 전체에 보여 준다. 공유 중인지는 DB(share)로 정한다(새로고침해도 이어진다).
  // [공유하기] 때 기록 한 칸을 쌓아, 뒤로 가기 몸짓 = [뒤로 가기] = 공유 끝내기 → 결과 격자
  const teacherName = useTeacherName()
  const { activity: liveActivity } = useActivity(room, liveGroup)
  const sharedG = liveGroup && liveActivity?.state === 'done' && liveActivity.share ? liveActivity.share : null
  const runWork = work.run
  const sharingRef = useRef(null) // { act, g } 공유 중 (popstate가 읽는다)
  useEffect(() => {
    sharingRef.current = sharedG ? { act: liveGroup, g: sharedG } : null
  })
  const shareNow = useCallback(
    (act, g) =>
      runWork('share', async () => {
        await shareGroup(db, room, act, g)
        if (!window.history.state?.[SHARE_HISTORY]) window.history.pushState({ ...window.history.state, boardGuard: true, [SHARE_HISTORY]: g }, '')
      }),
    [runWork, room],
  )
  const endShare = useCallback(() => {
    const now = sharingRef.current
    if (now) runWork('share', () => stopShare(db, room, now.act))
  }, [runWork, room])
  const stopSharing = useCallback(() => {
    if (window.history.state?.[SHARE_HISTORY]) popGroupEntry() // 공유를 끝내는 일은 popstate가 한다
    else endShare()
  }, [popGroupEntry, endShare])
  useEffect(() => {
    const onPop = () => {
      if (!window.history.state?.[SHARE_HISTORY] && sharingRef.current) endShare()
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [endShare])
  // 공유가 다른 까닭으로 끝났으면(다른 기기, 이어하기) 쌓아 둔 칸을 물린다
  useEffect(() => {
    if (!sharedG && window.history.state?.[SHARE_HISTORY]) popGroupEntry()
  }, [sharedG, popGroupEntry])

  const groupView = useCallback(
    (material) => (
      <Suspense fallback={null}>
        <GroupStage
          room={room}
          act={material.id}
          title={material.title}
          data={data}
          engine={boardEngine}
          active={!entered && !sharedG}
          onEdit={() => setSetup({ act: material.id, initial: templateOf(material.id) })}
          onEnter={(g) => enterGroup(material.id, g)}
          onShare={(g) => shareNow(material.id, g)}
          onEmpty={() => {
            const initial = templateOf(material.id)
            if (!initial || autoOpened.current.has(material.id)) return
            autoOpened.current.add(material.id)
            setSetup((old) => old ?? { act: material.id, initial })
          }}
        />
      </Suspense>
    ),
    [room, data, boardEngine, entered, enterGroup, sharedG, shareNow, templateOf],
  )

  return (
    <>
      <BoardPage
        role="teacher"
        title={info?.name ?? '수업'}
        exitTo="/t"
        createEngine={createTeacherEngine}
        store={session.store}
        library={library}
        images={images}
        groupView={groupView}
        groupInfo={groupInfo}
        lockMaterials={liveGroup ? MSG_GROUP_LOCK : null}
        onAddGroup={() => setSetup({ act: null })}
        shortcuts={!inGroup && !sharedG}
        lessonMenu={[
          { id: 'guest', label: '게스트', icon: 'users', attr: 'data-guest-button', dot: typeof data.guestKey === 'string', onClick: () => setGuestOpen(true) },
          ...(open === true ? [{ id: 'end', label: work.busy === 'end' ? '끝내는 중…' : '수업 끝내기', icon: 'exit', attr: 'data-end-lesson', danger: true, disabled: work.busy === 'end', onClick: onEnd }] : []),
        ]}
        stageCover={
          setup ? (
            <Suspense fallback={null}>
              <GroupSetup
                room={room}
                classId={classId}
                act={setup.act}
                initial={setup.initial ?? null}
                engine={boardEngine}
                defaultTopic={lessonTitle || info?.name || '모둠 수업'}
                data={data}
                library={library}
                ask={confirm.ask}
                onClose={() => setSetup(null)}
              />
            </Suspense>
          ) : sharedG ? (
            <TeacherGroup key={`share/${sharedG}`} room={room} act={liveGroup} g={sharedG} data={data} onBack={stopSharing} share teacherName={teacherName} />
          ) : inGroup ? (
            <TeacherGroup room={room} act={entered.act} g={entered.g} data={data} onBack={leaveGroup} teacherName={teacherName} />
          ) : null
        }
        topExtra={
          <>
          {liveGroup && (
            <Suspense fallback={null}>
              <GroupBar room={room} act={liveGroup} onError={work.setMessage} />
            </Suspense>
          )}
          <LessonBar
            hasClass={hasClass}
            online={data.online}
            total={data.total}
            guestsOnline={data.guestsOnline}
            panelOpen={panelOpen}
            onTogglePanel={() => setPanelOpen((on) => !on)}
            onMonitor={() => setMonitorOpen(true)}
            tools={
              <Suspense fallback={null}>
                <TeacherTools room={room} data={data} onError={work.setMessage} />
              </Suspense>
            }
            open={open}
          />
          </>
        }
        sidePanel={
          panelOpen ? (
            <PresencePanel students={data.students} guests={data.guests} hasClass={hasClass} busy={work.busy !== null} onClose={() => setPanelOpen(false)} onUnlock={onUnlock} onResetPin={onResetPin} onKick={onKick} />
          ) : null
        }
      />
      {guestOpen && <GuestPopup room={room} guestKey={data.guestKey} guestCount={data.guests.length} work={work} ask={confirm.ask} onClose={() => setGuestOpen(false)} />}
      {monitorOpen && (
        <Suspense fallback={null}>
          <Monitor room={room} engine={boardEngine} data={data} materials={boardEngine?.getState().materials ?? NONE} groupMode={Boolean(liveGroup)} onClose={() => setMonitorOpen(false)} />
        </Suspense>
      )}
      {work.message && (
        <p className={styles.floatError} role="alert" data-lesson-error="">
          <span>{work.message}</span>
          <button type="button" className={styles.closeBtn} aria-label="닫기" onClick={() => work.setMessage('')}>
            ✕
          </button>
        </p>
      )}
      {confirm.props && <Confirm {...confirm.props} />}
    </>
  )
}

function Room({ role, room, self, uid, exitTo, title, label, onRefused, onLogout }) {
  const teacher = role === 'teacher'
  const refusedRef = useRef(onRefused)
  useEffect(() => {
    refusedRef.current = onRefused
  })
  const [state, takeOver] = useRoomSession({ role, room, self, refusedRef })
  const started = useStarted(state.phase === 'ready' ? state.session.store : null)
  const [slow, setSlow] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [leaveNote, setLeaveNote] = useState('') // 로그아웃하지 못한 까닭
  const [presenceTurn, setPresenceTurn] = useState(0) // 접속 기록을 다시 쓰기 시작하게 할 때 올린다
  const loading = state.phase === 'loading'
  // 점검 표시: 학생 수업 화면 주소 끝에 ?debug=1 (화면 벗어남을 실제 기기에서 재려고)
  const [probe] = useState(() => !teacher && new URLSearchParams(window.location.search).get('debug') === '1')
  useEffect(() => {
    if (!loading) return undefined
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    return () => clearTimeout(timer)
  }, [loading])

  // 수업 화면이 떠 있는 동안 화면이 꺼지지 않게 한다 (꺼지면 서버 연결도 끊긴다)
  useEffect(() => keepScreenOn(), [])

  // 접속 현황 (학생·게스트): 이 화면이 떠 있는 동안 내 접속 기록을 쓰고, 화면을 벗어나면(3초) 알린다
  const presenceRef = useRef(null)
  const awayRef = useRef(null)
  useEffect(() => {
    if (teacher) return undefined
    const presence = startPresence(db, { room, who: self, uid })
    const away = watchAway((out) => presence.setAway(out))
    presenceRef.current = presence
    awayRef.current = away
    // 얼었던 탭이 돌아오면(삼성 인터넷) 박동을 바로 한 번. 늦게 도착한 알림들도 모두 여기로 온다
    const onBack = () => {
      if (document.visibilityState === 'visible') presence.beat()
    }
    document.addEventListener('visibilitychange', onBack)
    window.addEventListener('focus', onBack)
    window.addEventListener('pageshow', onBack)
    document.addEventListener('resume', onBack)
    return () => {
      document.removeEventListener('visibilitychange', onBack)
      window.removeEventListener('focus', onBack)
      window.removeEventListener('pageshow', onBack)
      document.removeEventListener('resume', onBack)
      away.stop()
      presence.stop()
      presenceRef.current = null
      awayRef.current = null
    }
  }, [teacher, room, self, uid, presenceTurn])
  // 우리 앱이 연 파일 고르기 창([PDF 파일 열기])이 떠 있는 동안은 "화면을 벗어남"으로 치지 않는다
  const onFilePicker = useCallback((open) => awayRef.current?.suppress(open), [])

  // 학생이 보는 곳(21.3): 판서 화면 엔진의 자료·쪽을 접속 기록에 싣는다 (대기 화면에는 엔진이 없어 싣지 않는다)
  const [studentEngine, setStudentEngine] = useState(null)
  const studentSession = !teacher && state.phase === 'ready' ? state.session : null
  const createStudentEngine = useCallback(
    (elements) => {
      const made = studentSession.createEngine(elements)
      setStudentEngine(made)
      return made
    },
    [studentSession],
  )
  useEffect(() => {
    if (!studentEngine) return undefined
    const send = () => {
      const { materialId, pageIndex } = studentEngine.getState()
      presenceRef.current?.setView(formatView(materialId, pageIndex))
    }
    send()
    return studentEngine.subscribe(send)
  }, [studentEngine, presenceTurn])

  // [로그아웃]: 접속 기록을 먼저 지우고(표를 지운 뒤에는 "끊기면 지우기"가 거절될 수 있다), 그다음에 입장 화면이 표·자리를 지운다
  const logout = async () => {
    if (leaving) return
    setLeaving(true)
    setLeaveNote('')
    try {
      // 끊겨 있으면 시작하지 않는다: 표는 지우지 못하는데 접속 기록만 지워지고, 학생은 나간 줄 알고 자리를 뜬다
      if (!(await waitConnected(db, 2000))) {
        setLeaveNote('연결이 끊겨 있어서 로그아웃하지 못했어요. 연결된 뒤 다시 눌러 주세요.')
        return
      }
      awayRef.current?.stop()
      await presenceRef.current?.stop()
      await onLogout?.()
      // 여기까지 왔는데 이 화면이 남아 있다면 나가지 못한 것이다. 접속 기록을 다시 쓰기 시작한다
      setPresenceTurn((n) => n + 1)
    } finally {
      setLeaving(false)
    }
  }

  // 모둠 활동 중(22.5): 학생·게스트는 수업 판(엔진)을 내리고 모둠 화면을 띄운다. 끝나면 수업 판을 다시 만든다(필기는 저장소에서 다시 받는다)
  const params = useParams()
  const liveGroup = useLiveGroup(studentSession?.store ?? null)
  const studentGroupView = useCallback((material) => <GroupWait room={room} act={material.id} title={material.title} />, [room])
  // 모둠 판에서 보는 자료·쪽을 접속 기록의 v에 싣는다 (선생님 화면의 모둠 카드 작은 화면이 읽는다)
  const setGroupView = useCallback((view) => presenceRef.current?.setView(view), [])

  // 시작 전(18.4): 엔진을 만들지 않고 대기 화면. 접속 기록·화면 켜 두기·진행하는 화면(host)은 판서 화면일 때와 똑같이 돈다
  if (state.phase === 'ready' && !started) {
    return teacher ? (
      <Waiting role="teacher" room={room} classId={state.classId} uid={state.uid} />
    ) : (
      <Waiting role="student" room={room} title={title} label={label} onLogout={onLogout ? logout : null} leaving={leaving} leaveNote={leaveNote} />
    )
  }
  if (state.phase === 'ready') {
    const { session } = state
    if (teacher) return <TeacherBoard session={session} room={room} classId={state.classId} uid={state.uid} />
    if (liveGroup) {
      return (
        <>
          {probe && <PresenceProbe room={room} who={self} uid={uid} />}
          <StudentTools room={room} />
          <GroupStudent
            room={room}
            act={liveGroup}
            who={self}
            classId={params.classId ?? null}
            title={title}
            label={label}
            onLogout={onLogout ? logout : null}
            leaving={leaving}
            leaveNote={leaveNote}
            onView={setGroupView}
            exitTo={exitTo}
          />
        </>
      )
    }
    return (
      <>
      {probe && <PresenceProbe room={room} who={self} uid={uid} />}
      <StudentTools room={room} />
      <BoardPage
        role="student"
        title={title}
        exitTo={exitTo}
        createEngine={createStudentEngine}
        store={session.store}
        onFilePicker={onFilePicker}
        groupView={studentGroupView}
        topExtra={
          label ? (
            <span className={styles.who} data-who="">
              {label}
            </span>
          ) : null
        }
        settingsExtra={
          onLogout ? (
            <div className={styles.menuRows}>
              {label && <p className={styles.menuWho}>{label}</p>}
              <button type="button" className={styles.menuBtn} disabled={leaving} data-logout="" onClick={logout}>
                {leaving ? '나가는 중…' : '로그아웃'}
              </button>
              {leaveNote && (
                <p className={styles.menuNote} role="alert" data-logout-note="">
                  {leaveNote}
                </p>
              )}
            </div>
          ) : null
        }
      />
      </>
    )
  }
  if (state.phase === 'hosted') {
    return (
      <Notice title="이 수업은 다른 기기(탭)에서 진행 중이에요" data-host-panel={state.lost ? 'lost' : 'busy'}>
        {state.lost && <p>다른 기기(탭)가 이 수업을 이어 받아서 이 화면은 멈췄어요.</p>}
        <p>여기서 이어 하면 그 기기의 화면이 멈추고, 이 화면에서 수업을 진행해요. 필기는 그대로 남아 있어요.</p>
        <p>이 기기를 TV에 연결했다면 [TV로 보기]로 선생님 화면을 크게 따라 볼 수 있어요.</p>
        <div className={styles.actions}>
          <button type="button" className={styles.primaryBtn} data-take-over="" onClick={takeOver}>
            여기서 이어 하기
          </button>
          {/* TV 화면 (21.2): 진행권을 건드리지 않고 보기만 한다 */}
          <Link to={`/t/${room}/tv`} className={styles.plainBtn} data-tv-open="">
            TV로 보기
          </Link>
          <Link to="/t" className={styles.plainBtn}>
            나가기
          </Link>
        </div>
      </Notice>
    )
  }
  if (state.phase === 'error') {
    // 로그인 전(또는 익명·등록되지 않은 계정)에 선생님 주소를 열었다 → 로그인 화면으로
    if (state.error.kind === 'signed-out') return <Navigate to="/t" replace />
    // 학생·게스트에게는 개발자용 말을 보여 주지 않는다
    const { title: heading, text, actions } = teacher
      ? explain(state.error, room)
      : { title: '수업에 들어가지 못했어요', text: '잠시 뒤 다시 시도해 주세요. 계속 안 되면 선생님께 알려 주세요.', actions: [{ label: '다시 시도', reload: true }] }
    return (
      <Notice title={heading} data-room-error={state.error.kind ?? 'failed'}>
        {text && <p>{text}</p>}
        <div className={styles.actions}>
          {actions.map((action) =>
            action.reload ? (
              <button key={action.label} type="button" className={styles.primaryBtn} onClick={() => window.location.reload()}>
                {action.label}
              </button>
            ) : (
              <Link key={action.label} to={action.to} className={styles.primaryBtn}>
                {action.label}
              </Link>
            ),
          )}
        </div>
      </Notice>
    )
  }
  const waiting = state.phase === 'waiting'
  return (
    <Notice title={waiting ? '선생님이 수업을 준비하고 있어요…' : state.phase === 'refused' ? '확인하는 중…' : '수업에 들어가는 중…'} role="status" data-room-loading={state.phase}>
      {waiting && <p>준비가 끝나면 저절로 들어갑니다.</p>}
      {loading && slow && <p>시간이 오래 걸리네요. 인터넷 연결을 확인해 주세요.</p>}
    </Notice>
  )
}

/**
 * 실시간 수업의 방.
 * 선생님: <LiveRoom role="teacher" /> — 주소 /t/{방}에서 방 코드를 읽는다. 다른 값은 주지 않는다.
 * 학생·게스트: <LiveRoom role="student" room self uid … /> — 입장 화면이 표(또는 게스트 입장)를 확인한 뒤 끼워 넣는다.
 * @param {{
 *   role: 'teacher' | 'student', room?: string, self?: string, uid?: string, exitTo?: string,
 *   title?: string, label?: import('react').ReactNode,
 *   onRefused?: () => void, onLogout?: () => Promise<void> | void,
 * }} props
 *   room: 방 코드. self: 내 필기 층의 키(학생 'u10805', 게스트 'g' + uid). uid: 내 번호(접속 기록에 쓴다).
 *   exitTo: [나가기]로 갈 주소. title: 위 막대의 제목(반 이름). label: 위 막대와 설정 메뉴에 보일 내 이름("10805 이름").
 *   onRefused: 수업을 더 읽을 수 없게 됐을 때(표·자리·수업·게스트 입장이 사라짐). 이 화면은 멈추고, 까닭은 부른 쪽이 DB를 다시 읽어 정한다.
 *   onLogout: 설정의 [로그아웃]. 접속 기록을 지운 뒤에 부른다(여기서 표·자리를 지운다). 주지 않으면 [로그아웃]이 없다
 */
export default function LiveRoom({ role, room, self = null, uid = null, exitTo = '/', title = '수업', label = null, onRefused, onLogout }) {
  const params = useParams()
  const code = role === 'teacher' ? (params.room ?? '') : (room ?? '')
  // 방(또는 나)이 바뀌면 처음부터 다시 들어간다
  return <Room key={`${role}/${code}/${self ?? ''}`} role={role} room={code} self={self} uid={uid} exitTo={exitTo} title={title} label={label} onRefused={onRefused} onLogout={onLogout} />
}
