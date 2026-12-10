import { useEffect, useRef, useState } from 'react'
import { get, onValue, ref } from 'firebase/database'
import { isRemovedEntry, parseEntry } from '../../board/engine/materials.js'
import { readClass, watchRoster } from '../../lib/classes.js'
import { isRoomCode } from '../../lib/codes.js'
import { db } from '../../lib/firebase.js'
import { parseInfo } from '../../lib/lessons.js'
import { youtubeThumb } from '../../lib/links.js'
import { parsePast } from '../../lib/past.js'
import { stateText } from '../live/group/groupText.js'
import { useGroupInfos } from '../live/group/useActivity.js'
import { badgeText, peopleOf, timeRange } from './people.js'
import styles from './board.module.css'

// 수업 하나의 보드 (docs/board-design.md 20.4, 캡처 05-01): 위에 날짜·시간, 수업명·차시, 학습주제.
// 아래 열 넷: 교재(PDF·화이트보드: 누르면 필기 열람), 유튜브(새 창), 링크(새 창), 모둠 수업(누르면 모둠 결과 격자, 22.5). 빈 열은 "없어요".
// 필기 열람 창(Viewer)과 결과 격자(GroupResults)는 덩치가 커서(판서 엔진) 카드를 누를 때에야 내려받는다.

// React.lazy는 한 번 실패하면 그 실패를 영영 기억하므로, 실패하면 다음에 누를 때 다시 불러오는 작은 불러오기를 쓴다(BoardPage와 같은 방식)
function lazyLoader(importer) {
  let loaded = null
  let loading = null
  return () => {
    if (loaded) return Promise.resolve(loaded)
    if (!loading) {
      loading = importer().then(
        (module) => (loaded = module),
        (error) => {
          loading = null // 다음에 다시 불러온다
          throw error
        },
      )
    }
    return loading
  }
}
const loadViewer = lazyLoader(() => import('./Viewer.jsx'))
const loadResults = lazyLoader(() => import('./GroupResults.jsx'))
const VIEWER_FAILED = '필기 열람을 불러오지 못했어요. 다시 눌러 주세요.'

// 한 번 읽는다. 없거나 읽지 못하면 null
const read = (path) => get(ref(db, path)).then((snapshot) => snapshot.val(), () => null)

/**
 * 방과 수업 정보를 읽는다: 이 반의 방이 아니거나 없으면 null.
 * 수업명·차시·시각은 지난 수업 줄(past)에서, 없으면 meta/{방}/info와 방의 created에서. 학습주제도 줄에 없으면 info에서.
 */
async function readLesson(classId, room) {
  if (!isRoomCode(room)) return null
  const [roomValue, pastText, infoText] = await Promise.all([read(`rooms/${room}`), read(`past/${classId}/${room}`), read(`meta/${room}/info`)])
  if (!roomValue || roomValue.class !== classId) return null
  const past = parsePast(pastText)
  const info = parseInfo(infoText)
  const no = past ? past.no : info?.no || null
  return {
    title: past?.title || info?.title || '수업',
    no,
    at: past?.at ?? (Number(roomValue.created) || info?.at || null),
    end: past?.end ?? null,
    topic: past?.topic || info?.topic || '',
  }
}

/** meta/{방}/mats → 자료 순서대로 [{ id, ...parseEntry }] (지운 자료와 읽을 수 없는 줄은 뺀다) */
function materialsOf(value) {
  const list = []
  for (const [id, text] of Object.entries(value ?? {})) {
    if (isRemovedEntry(text)) continue
    const entry = parseEntry(text)
    if (entry) list.push({ id, ...entry })
  }
  return list.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/** 열 하나: 머리 글자와 카드들. 카드가 없으면 "없어요" */
function Column({ kind, label, children }) {
  const empty = !children || children.length === 0
  return (
    <div className={styles.column} data-lesson-column={kind}>
      <h2 className={styles.columnHead}>{label}</h2>
      {empty ? (
        <p className={styles.columnEmpty} data-column-empty="">
          없어요
        </p>
      ) : (
        children
      )}
    </div>
  )
}

/**
 * 수업 하나의 보드.
 * @param {{ classId: string, room: string, role: 'teacher' | 'student', uid?: string, self?: string, onBack: () => void }} props
 *   self: 학생 자신의 학생 키(필기 열람의 처음 사람). 선생님은 처음에 '선생님'
 * @returns {import('react').ReactElement}
 */
export default function LessonBoard({ classId, room, role, self, onBack }) {
  const [lesson, setLesson] = useState(undefined) // undefined: 읽는 중, null: 이 반의 수업이 아니다
  const [mats, setMats] = useState(null)
  const [matsFailed, setMatsFailed] = useState(false)
  const [roster, setRoster] = useState(null)
  const [prefix, setPrefix] = useState('')
  const [viewing, setViewing] = useState(null) // { Viewer, mat }
  const [results, setResults] = useState(null) // { GroupResults, mat } 모둠 결과 격자
  const [viewerError, setViewerError] = useState('')
  // ←를 두 번 눌러도 한 번만 물러난다 (기록이 두 칸 물려 클래스보드 밖으로 나가지 않게)
  const backed = useRef(false)
  const goBack = () => {
    if (backed.current) return
    backed.current = true
    onBack()
  }

  useEffect(() => {
    let cancelled = false
    readLesson(classId, room).then((value) => !cancelled && setLesson(value))
    return () => {
      cancelled = true
    }
  }, [classId, room])
  useEffect(() => {
    if (!lesson) return undefined
    return onValue(
      ref(db, `meta/${room}/mats`),
      (snapshot) => setMats(materialsOf(snapshot.val())),
      () => setMatsFailed(true),
    )
  }, [lesson, room])
  // "누구의 필기" 목록: 명단과 반의 앞자리 (학생도 읽을 수 있다, 20.3)
  useEffect(() => (lesson ? watchRoster(db, classId, setRoster, () => setRoster({})) : undefined), [lesson, classId])
  useEffect(() => {
    if (!lesson) return undefined
    let cancelled = false
    readClass(db, classId).then(
      (info) => !cancelled && setPrefix(info?.p ?? ''),
      () => {},
    )
    return () => {
      cancelled = true
    }
  }, [lesson, classId])

  // 모둠 수업 열의 카드: 모둠 수와 상태 (옛 규칙이거나 아직 정하지 않은 모둠 수업은 비어 있다)
  const groupInfo = useGroupInfos(room, (mats ?? []).filter((m) => m.kind === 'group').map((m) => m.id))

  const openResults = (mat) => {
    setViewerError('')
    loadResults().then(
      (module) => setResults({ GroupResults: module.default, mat }),
      () => setViewerError(VIEWER_FAILED),
    )
  }
  const openViewer = (mat) => {
    setViewerError('')
    loadViewer().then(
      (module) => setViewing({ Viewer: module.default, mat }),
      () => setViewerError(VIEWER_FAILED),
    )
  }

  const back = (
    <button type="button" className={styles.backBtn} aria-label="클래스보드로" data-lesson-back="" onClick={goBack}>
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
        <path d="M19 12H6m5-6-6 6 6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  )

  if (lesson === undefined) {
    return (
      <p className={styles.muted} role="status">
        불러오는 중…
      </p>
    )
  }
  if (lesson === null) {
    return (
      <section className={styles.notFound} data-lesson-missing="">
        <h1 className={styles.boardTitle}>이 수업을 찾지 못했어요</h1>
        <button type="button" className={styles.plainBtn} data-lesson-back="" onClick={goBack}>
          클래스보드로 돌아가기
        </button>
      </section>
    )
  }

  const groups = mats?.filter((m) => m.kind === 'group') ?? []
  const books = mats?.filter((m) => m.kind === 'pdf' || m.kind === 'whiteboard') ?? []
  const videos = mats?.filter((m) => m.kind === 'youtube') ?? []
  const links = mats?.filter((m) => m.kind === 'link') ?? []
  const people = peopleOf(roster, prefix)
  const { Viewer } = viewing ?? {}
  const { GroupResults } = results ?? {}

  return (
    <section className={styles.lessonPage} data-lesson-board={room}>
      <header className={styles.lessonHead}>
        {back}
        <div className={styles.lessonHeadText}>
          {lesson.at && (
            <p className={styles.when} data-lesson-when="">
              <span className={styles.clock} aria-hidden="true" />
              {timeRange(lesson.at, lesson.end)}
            </p>
          )}
          <h1 className={styles.lessonName}>
            <span data-lesson-title="">{lesson.title}</span>{' '}
            <span className={styles.noBadge} data-lesson-no="">
              {badgeText(lesson.no)}
            </span>
          </h1>
        </div>
      </header>
      {lesson.topic && (
        <p className={styles.topic} data-lesson-topic="">
          <span className={styles.topicLabel}>학습주제</span> {lesson.topic}
        </p>
      )}
      {viewerError && (
        <p className={styles.error} role="alert" data-viewer-error="">
          {viewerError}
        </p>
      )}
      {matsFailed ? (
        <p className={styles.error} role="alert">
          자료를 불러오지 못했어요. 새로고침해 주세요.
        </p>
      ) : mats === null ? (
        <p className={styles.muted} role="status">
          불러오는 중…
        </p>
      ) : (
        <div className={styles.columns}>
          <Column kind="book" label="교재">
            {books.map((m) => (
              <button key={m.id} type="button" className={styles.matCard} data-lesson-mat={m.id} disabled={roster === null} onClick={() => openViewer(m)}>
                <span className={styles.matTitle}>{m.title}</span>
                <span className={styles.matMeta}>
                  {m.kind === 'pdf' ? `${m.pages}p` : '화이트보드'}
                  {m.kind === 'pdf' && m.fileRef && <span className={styles.bookTag}>교재</span>}
                </span>
              </button>
            ))}
          </Column>
          <Column kind="youtube" label="유튜브">
            {videos.map((m) => (
              <a key={m.id} className={styles.matCard} href={m.url} target="_blank" rel="noopener" data-lesson-mat={m.id}>
                <img className={styles.thumb} src={youtubeThumb(m.videoId)} alt="" loading="lazy" referrerPolicy="no-referrer" />
                <span className={styles.matTitle}>{m.title}</span>
              </a>
            ))}
          </Column>
          <Column kind="link" label="링크">
            {links.map((m) => (
              <a key={m.id} className={styles.matCard} href={m.url} target="_blank" rel="noopener" data-lesson-mat={m.id}>
                <span className={styles.matTitle}>{m.title}</span>
                <span className={styles.matUrl}>{m.url}</span>
              </a>
            ))}
          </Column>
          <Column kind="group" label="모둠 수업">
            {groups.map((m) => (
              <button key={m.id} type="button" className={styles.matCard} data-lesson-mat={m.id} disabled={roster === null} onClick={() => openResults(m)}>
                <span className={styles.matTitle}>{m.title}</span>
                <span className={styles.matMeta}>
                  {groupInfo[m.id] ? <span data-group-count="">{groupInfo[m.id].n}모둠</span> : <span>모둠을 정하지 않았어요</span>}
                  {groupInfo[m.id] && (
                    <span className={styles.groupTag} data-group-state={groupInfo[m.id].state}>
                      {stateText(groupInfo[m.id].state)}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </Column>
        </div>
      )}
      {GroupResults && <GroupResults room={room} act={results.mat.id} title={results.mat.title} people={people} onClose={() => setResults(null)} />}
      {Viewer && (
        <Viewer room={room} materialId={viewing.mat.id} title={viewing.mat.title} people={people} initialPerson={role === 'student' && self ? self : 't'} onClose={() => setViewing(null)} />
      )}
    </section>
  )
}
