import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { db } from '../../lib/firebase.js'
import { LIMITS, deleteLesson, lessonStatus, lessonsOfClass, newLessonId, nextNumber, readLesson, saveLesson } from '../../lib/lessons.js'
import { LINK_LIMITS, linkEntry } from '../../lib/links.js'
import { useAutoTitle } from '../../lib/useAutoTitle.js'
import linkStyles from '../board/LinkView.module.css'
import { pdfEntry, readPdfInfo } from '../../lib/pdfInfo.js'
import { kstDate, kstMs, kstParts, kstTime, nextSlot, parseTimetable, periodOf } from '../../lib/schedule.js'
import { findPath, parseUnits, splitPath, unitPath, unitTitle } from '../../lib/units.js'
import { bookMatEntry } from '../../lib/bookStore.js'
import { MAX_GROUPS, watchTeams } from '../../lib/groups.js'
import { templateLine, templateSummary } from '../live/group/groupTemplate.js'
import Confirm from './Confirm.jsx'
import Library from './Library.jsx'
import TeacherGate from './TeacherGate.jsx'
import { useBooks, useBusy, useClassInfos, useConfirm, useDoors, useLessonActions, useLessons, useMine, useNow, useSettings, useStore } from './hooks.js'
import { sortClasses } from './text.js'
import styles from './teacher.module.css'

// 수업 설계 /t/lesson/new, /t/lesson/{차시} (docs/board-design.md 18.5 "수업 설계"):
// 과목 → 대·중·소단원 → 수업명 자동 입력(직접 고친 뒤에는 덮어쓰지 않는다), 차시 번호, 학습주제, 공지,
// 자료(화이트보드·PDF·유튜브·웹 URL, 순서 바꾸기·빼기. 교재 저장소를 연결했으면 [PDF] 대신 [수업 교재] = 교재 라이브러리에서 고르기, 19.8), 배정할 반(체크하면 시간표로 다음 수업 시각을 채운다), [저장], [이 차시 지우기].
// 저장 = saveLesson 한 번. 이 화면은 DB에 직접 쓰지 않는다.

const NONE = []
const KIND_TEXT = { w: '화이트보드', p: 'PDF', y: '유튜브', u: '웹 URL', g: '모둠 수업' }
const ENTERED_TEXT = { live: '진행 중', done: '종료' }
const CUSTOM = 'custom'

const parseMat = (text) => {
  try {
    const raw = JSON.parse(text)
    return raw && typeof raw === 'object' && KIND_TEXT[raw.k] ? raw : null
  } catch {
    return null
  }
}

// 저장 여부를 견줄 때 쓰는 모양 (화면에만 있는 표시는 뺀다)
function comparable(form) {
  const classes = {}
  for (const [id, entry] of Object.entries(form.classes)) classes[id] = kstMs(entry.date, entry.time)
  return JSON.stringify({ s: form.s, u: form.u, title: form.title, no: String(form.no), topic: form.topic, notice: form.notice, mats: form.mats, classes })
}

// 차시(또는 새 차시)로 처음 칸들을 채운다
function initialForm({ lesson, subjects, lessons }) {
  if (!lesson) {
    const s = subjects.length === 1 ? subjects[0].id : ''
    const name = subjects.find((item) => item.id === s)?.name ?? ''
    return { s, u: '', title: name, titleEdited: false, no: String(nextNumber(lessons, s || null)), noEdited: false, topic: '', notice: '', mats: [], classes: {} }
  }
  const name = subjects.find((item) => item.id === lesson.s)?.name ?? ''
  const mats = Object.entries(lesson.mats)
    .map(([key, text]) => ({ key, raw: parseMat(text) }))
    .filter((item) => item.raw)
    .sort((a, b) => (Number(a.raw.o) || 0) - (Number(b.raw.o) || 0))
  const classes = {}
  for (const [id, entry] of Object.entries(lesson.classes)) classes[id] = { date: kstDate(entry.at), time: kstTime(entry.at), custom: false }
  return {
    s: lesson.s ?? '',
    u: lesson.u,
    title: lesson.title,
    titleEdited: lesson.title !== unitTitle(name, lesson.u),
    no: String(lesson.no),
    noEdited: true,
    topic: lesson.topic,
    notice: lesson.notice,
    mats,
    classes,
  }
}

/** 자료 하나의 줄: 종류, 제목(링크는 주소), ↑ ↓ 빼기 */
function MatRow({ item, index, total, onMove, onRemove }) {
  const { raw } = item
  const book = raw.k === 'p' && typeof raw.f === 'string' && raw.f !== '' // 교재(저장소에 올린 PDF): 각 기기에서 저절로 열린다
  const kindText = raw.k === 'p' ? (book ? '교재' : 'PDF(각 기기에서 열기)') : KIND_TEXT[raw.k]
  return (
    <li className={styles.matRow} data-mat={item.key} data-mat-kind={raw.k} data-mat-book={book ? '' : undefined}>
      <span className={`${styles.matKind} ${book ? styles.matKindBook : ''}`} data-mat-tag="">
        {kindText}
      </span>
      <span className={styles.matMain}>
        <span className={styles.matTitle}>{raw.t || KIND_TEXT[raw.k]}</span>
        {raw.k === 'p' && <span className={`${styles.muted} ${styles.small}`}>{raw.n}쪽 · {book ? '학생 기기에서 저절로 열려요' : '수업 때 이 파일을 다시 열어요'}</span>}
        {(raw.k === 'y' || raw.k === 'u') && <span className={`${styles.muted} ${styles.small} ${styles.matUrl}`}>{raw.u}</span>}
        {raw.k === 'y' && raw.tv === 1 && <span className={`${styles.muted} ${styles.small}`} data-mat-tv="">선생님 화면(TV)에서만 재생</span>}
        {raw.k === 'g' && (
          <span className={`${styles.muted} ${styles.small}`} data-mat-group="">
            {templateSummary(raw)}
          </span>
        )}
      </span>
      <span className={styles.row}>
        <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={index === 0} aria-label="위로" data-mat-up="" onClick={() => onMove(index, -1)}>
          ↑
        </button>
        <button type="button" className={`${styles.plain} ${styles.mini}`} disabled={index === total - 1} aria-label="아래로" data-mat-down="" onClick={() => onMove(index, 1)}>
          ↓
        </button>
        <button type="button" className={`${styles.plain} ${styles.mini}`} data-mat-remove="" onClick={() => onRemove(index)}>
          빼기
        </button>
      </span>
    </li>
  )
}

/** 유튜브·웹 URL을 더하는 작은 칸: 주소와 제목 */
function LinkForm({ kind, onAdd, onCancel }) {
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [error, setError] = useState('')
  const [tvOnly, setTvOnly] = useState(false)
  const autoTitle = useAutoTitle({ kind, url, title, setTitle })
  const onEnterKey = (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    submit()
  }
  function submit() {
    try {
      onAdd(JSON.parse(linkEntry({ kind, title, url, order: 0, tvOnly: kind === 'youtube' && tvOnly })))
    } catch (problem) {
      setError(problem.message)
    }
  }
  return (
    <div className={styles.linkForm} data-link-form={kind}>
      <label className={`${styles.field} ${styles.grow}`}>
        <span>{kind === 'youtube' ? '유튜브 영상 주소' : '웹 주소 (https://)'}</span>
        <input
          className={styles.input}
          inputMode="url"
          maxLength={LINK_LIMITS.url}
          placeholder={kind === 'youtube' ? 'https://youtu.be/…' : 'https://'}
          value={url}
          data-link-url=""
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={onEnterKey}
        />
      </label>
      <label className={`${styles.field} ${styles.grow}`}>
        <span>제목 (주소를 넣으면 저절로 채워져요. 고쳐도 돼요)</span>
        <input
          className={styles.input}
          maxLength={LINK_LIMITS.title}
          value={title}
          data-link-title=""
          onChange={(e) => {
            autoTitle.edited()
            setTitle(e.target.value)
          }}
          onKeyDown={onEnterKey}
        />
      </label>
        {kind === 'youtube' && (
          <label className={linkStyles.tvPick} data-tv-pick="">
            <input type="checkbox" checked={tvOnly} onChange={(e) => setTvOnly(e.target.checked)} data-tv-only-check="" />
            <span>선생님 화면(TV)에서만 재생 — 학생 태블릿에는 "선생님 화면을 보세요"만 보여요</span>
          </label>
        )}
      <div className={styles.row}>
        <button type="button" className={styles.primary} data-link-add="" onClick={submit}>
          더하기
        </button>
        <button type="button" className={styles.plain} onClick={onCancel}>
          취소
        </button>
      </div>
      {error && (
        <p className={styles.error} role="alert" data-link-error="">
          {error}
        </p>
      )}
    </div>
  )
}

/**
 * 내 반들에 저장한 모둠 구성의 이름들 (같은 이름은 하나로, 반 이름을 함께). 켜져 있을 때만 듣는다.
 * @param {Array<{ id: string, name: string }>} classes 내 반
 * @param {boolean} on
 * @returns {Array<{ name: string, where: string }> | null} 받는 중이면 null
 */
function useTeamNames(classes, on) {
  const [byClass, setByClass] = useState({})
  const ids = classes.map((info) => info.id).join(',')
  useEffect(() => {
    if (!on || !ids) return undefined
    const stops = ids.split(',').map((classId) => {
      const put = (list) => setByClass((old) => ({ ...old, [classId]: list.map((team) => team.name) }))
      try {
        return watchTeams(db, classId, put, () => put([])) // 읽지 못하는 반(옛 보안 규칙)은 빈 목록
      } catch {
        put([])
        return () => {}
      }
    })
    return () => stops.forEach((stop) => stop())
  }, [on, ids])
  if (!on) return null
  if (classes.some((info) => !byClass[info.id])) return null
  const names = new Map()
  for (const info of classes) {
    for (const name of byClass[info.id]) {
      if (!names.has(name)) names.set(name, [])
      if (!names.get(name).includes(info.name)) names.get(name).push(info.name)
    }
  }
  return [...names.entries()].map(([name, where]) => ({ name, where: where.join(', ') })).sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}

/**
 * [모둠 수업]의 작은 창: 주제, 모둠 수, 구성(랜덤·이름순·저장한 구성), 교재 하나(또는 화이트보드). 수업 때 처음 열면 이 틀로 설정 창이 채워진다 (22.3).
 * @param {{ defaultTopic: string, classes: Array<{ id: string, name: string }>, hasStore: boolean, book: object | null,
 *   onPickBook: () => void, onClearBook: () => void, onAdd: (raw: object) => void, onCancel: () => void }} props
 *   book: 라이브러리에서 고른 교재 { title, line } (없으면 화이트보드)
 */
function GroupTemplateForm({ defaultTopic, classes, hasStore, book, onPickBook, onClearBook, onAdd, onCancel }) {
  const [topic, setTopic] = useState(() => String(defaultTopic ?? '').slice(0, 60))
  const [n, setN] = useState(2)
  const [mode, setMode] = useState('random')
  const [team, setTeam] = useState('')
  const [error, setError] = useState('')
  const teams = useTeamNames(classes, mode === 'team')
  const submit = () => {
    try {
      onAdd(templateLine({ topic, n, mode, team, book: book?.line ?? null }))
    } catch (problem) {
      setError(problem.message)
    }
  }
  return (
    <div className={`${styles.linkForm} ${styles.templateForm}`} data-group-template-form="">
      <label className={`${styles.field} ${styles.grow}`}>
        <span>모둠/발표 수업 주제</span>
        <input className={styles.input} maxLength={60} value={topic} data-template-topic="" onChange={(e) => setTopic(e.target.value)} />
      </label>
      <label className={styles.field}>
        <span>모둠 수</span>
        <select className={styles.select} value={n} data-template-count="" onChange={(e) => setN(Number(e.target.value))}>
          {Array.from({ length: MAX_GROUPS }, (_, i) => i + 1).map((value) => (
            <option key={value} value={value}>
              {value}모둠
            </option>
          ))}
        </select>
      </label>
      <div className={`${styles.field} ${styles.templateWide}`}>
        <span>모둠 구성</span>
        <div className={styles.row}>
          {[
            ['random', '랜덤'],
            ['name', '이름순'],
            ['team', '저장한 구성'],
          ].map(([value, label]) => (
            <button key={value} type="button" className={mode === value ? styles.primary : styles.plain} aria-pressed={mode === value} data-template-mode={value} onClick={() => setMode(value)}>
              {label}
            </button>
          ))}
          {mode === 'team' &&
            (teams === null ? (
              <span className={`${styles.muted} ${styles.small}`}>구성을 불러오는 중…</span>
            ) : teams.length === 0 ? (
              <span className={`${styles.muted} ${styles.small}`} data-template-no-team="">
                저장한 구성이 없어요. 수업 중 모둠 설정에서 [구성 저장]으로 만들어요.
              </span>
            ) : (
              <select className={styles.select} value={team} aria-label="저장한 구성" data-template-team="" onChange={(e) => setTeam(e.target.value)}>
                <option value="">구성 고르기</option>
                {teams.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name} ({item.where})
                  </option>
                ))}
              </select>
            ))}
        </div>
        {mode === 'team' && <span className={`${styles.muted} ${styles.small}`}>반마다 이 이름의 구성을 불러와요. 그 반에 없으면 랜덤으로 짜요.</span>}
      </div>
      <div className={`${styles.field} ${styles.templateWide}`}>
        <span>교재</span>
        <div className={styles.row}>
          {book ? (
            <>
              <span data-template-book-chosen="">{book.title}</span>
              <button type="button" className={`${styles.plain} ${styles.mini}`} data-template-book-clear="" onClick={onClearBook}>
                빼기
              </button>
            </>
          ) : (
            <span className={styles.muted}>화이트보드</span>
          )}
          {hasStore && !book && (
            <button type="button" className={styles.plain} data-template-book="" onClick={onPickBook}>
              교재 고르기
            </button>
          )}
        </div>
        <span className={`${styles.muted} ${styles.small}`}>모든 모둠이 같은 교재를 써요. 모둠별 교재는 수업 중 설정에서 정해요.</span>
      </div>
      <div className={styles.row}>
        <button type="button" className={styles.primary} data-template-add="" onClick={submit}>
          더하기
        </button>
        <button type="button" className={styles.plain} onClick={onCancel}>
          취소
        </button>
      </div>
      {error && (
        <p className={styles.error} role="alert" data-template-error="">
          {error}
        </p>
      )}
    </div>
  )
}

/** 배정할 반 한 줄: 체크, 날짜, 교시(그 반 시간표의 교시가 앞) 또는 시각. 이미 입장한 반은 상태와 [들어가기], 날짜만 고친다 */
function AssignRow({ info, entry, saved, door, bells, now, canEnter, busy, onToggle, onChange, onGo, onEnter }) {
  const checked = entry !== undefined
  const entered = Boolean(saved?.room || saved?.done)
  const status = saved ? lessonStatus(saved, door?.room ?? null, now) : null
  const at = checked ? kstMs(entry.date, entry.time) : null
  const period = checked && !entry.custom ? periodOf({ bells, at: at ?? NaN }) : null
  const weekday = at !== null ? kstParts(at).weekday : 0
  const mine = parseTimetable(info.tt)[weekday] ?? NONE
  const periods = bells.map((time, i) => ({ n: i + 1, time, mine: mine.includes(i + 1) })).sort((a, b) => Number(b.mine) - Number(a.mine) || a.n - b.n)
  const choice = period ? String(period) : CUSTOM
  return (
    <li className={styles.assignRow} data-assign={info.id} data-assign-on={checked ? '1' : ''}>
      <label className={styles.assignHead}>
        <input type="checkbox" checked={checked} data-assign-check="" onChange={() => onToggle(info, checked, entered)} />
        <span className={styles.cardName}>{info.name}</span>
        {entered && (
          <span className={status === 'live' ? styles.status_live : styles.status_done} data-assign-state={status}>
            {ENTERED_TEXT[status] ?? '입장함'}
          </span>
        )}
      </label>
      {checked && (
        <div className={styles.fields}>
          <label className={styles.field}>
            <span>날짜</span>
            <input type="date" className={styles.input} value={entry.date} data-assign-date="" onChange={(e) => onChange(info.id, { date: e.target.value })} />
          </label>
          <label className={styles.field}>
            <span>교시</span>
            <select
              className={styles.select}
              value={choice}
              disabled={entered}
              data-assign-period=""
              onChange={(e) => onChange(info.id, e.target.value === CUSTOM ? { custom: true } : { time: bells[Number(e.target.value) - 1], custom: false })}
            >
              {periods.map((p) => (
                <option key={p.n} value={String(p.n)}>
                  {p.n}교시 {p.time}
                  {p.mine ? ' (시간표)' : ''}
                </option>
              ))}
              <option value={CUSTOM}>시각 직접 적기</option>
            </select>
          </label>
          {choice === CUSTOM && (
            <label className={styles.field}>
              <span>시각</span>
              <input type="time" step={60} className={styles.input} value={entry.time} disabled={entered} data-assign-time="" onChange={(e) => onChange(info.id, { time: e.target.value, custom: true })} />
            </label>
          )}
          {entered && saved?.room && (
            <a href={`/t/${saved.room}`} className={`${styles.plain} ${styles.mini}`} data-assign-go="" onClick={(e) => {
                e.preventDefault()
                onGo(`/t/${saved.room}`)
              }}>
              들어가기
            </a>
          )}
          {!entered && canEnter && saved && (
            <button type="button" className={`${styles.primary} ${styles.mini}`} disabled={busy !== null || door === undefined} data-assign-enter="" onClick={() => onEnter(info.id)}>
              수업 입장
            </button>
          )}
        </div>
      )}
      {checked && entered && <p className={`${styles.muted} ${styles.small}`}>이미 입장한 반은 날짜만 고칠 수 있어요.</p>}
      {checked && entry.hint && <p className={`${styles.muted} ${styles.small}`} data-assign-hint="">{entry.hint}</p>}
    </li>
  )
}

/** 차시의 내용 지문. 방 연결(room)·종료(done)는 수업하면서 바뀌므로 빼고, 빈 값은 같게 본다 */
function contentSig(lesson) {
  if (!lesson) return ''
  const trim = (v) => String(v ?? '').trim()
  const mats = Object.keys(lesson.mats ?? {})
    .sort()
    .map((key) => [key, lesson.mats[key]])
  const classes = Object.keys(lesson.classes ?? {})
    .sort()
    .map((key) => [key, lesson.classes[key]?.at ?? null])
  return JSON.stringify([lesson.s || null, Number(lesson.no), trim(lesson.u), trim(lesson.title), trim(lesson.topic), trim(lesson.notice), mats, classes])
}

/**
 * 저장하지 않은 내용이 있는 동안 뒤로 가기(태블릿의 손짓·뒤로 가기 키)에도 묻는다.
 * 판서 화면(src/pages/board/hooks.js useLeaveGuard)과 같은 방법: 같은 주소의 "가드 칸"을 하나 쌓아 두고, 뒤로 가기로 그 칸에서 내려오면
 * 다시 앞으로 간 뒤 묻는다. 주소가 같아서 화면(라우터)은 그대로다
 */
function useBackGuard(dirty, ask) {
  const askRef = useRef(ask)
  useEffect(() => {
    askRef.current = ask
  })
  useEffect(() => {
    if (!dirty) return undefined
    const path = window.location.pathname
    if (!window.history.state?.editorGuard) window.history.pushState({ ...window.history.state, editorGuard: true }, '')
    let asking = false
    let leaving = false
    const onPopState = () => {
      if (leaving || window.location.pathname !== path || window.history.state?.editorGuard) return
      window.history.forward() // 가드 칸으로 되돌아간다
      if (asking) return
      asking = true
      askRef.current().then((ok) => {
        asking = false
        if (!ok) return
        leaving = true
        window.history.go(-2) // 가드 칸 + 이 화면 칸
      })
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [dirty])
}

function Editor({ user, id, lesson, settings, lessons, classes, ids, savedNote }) {
  const navigate = useNavigate()
  const now = useNow()
  const work = useBusy()
  const confirm = useConfirm()
  const doors = useDoors(ids)
  const actions = useLessonActions({ uid: user.uid, classes, doors, work, ask: confirm.ask, navigate })
  const [form, setForm] = useState(() => initialForm({ lesson, subjects: settings.subjects, lessons }))
  const [baseline, setBaseline] = useState(() => comparable(form))
  const [linkKind, setLinkKind] = useState(null) // 'youtube' | 'link' | 'group'(모둠 수업 틀) | null
  const [libraryOpen, setLibraryOpen] = useState(false) // false | 'mats'(자료로 더하기) | 'template'(모둠 수업 틀의 교재)
  const [templateBook, setTemplateBook] = useState(null) // 모둠 수업 틀에서 고른 교재 { title, line }
  const store = useStore(user.uid)
  const hasStore = Boolean(store?.url) // 교재 저장소를 연결했으면 [PDF] 대신 [수업 교재]
  const { books } = useBooks(libraryOpen && hasStore ? user.uid : null) // 교재 목록은 창을 열었을 때만 듣는다
  const [note, setNote] = useState(savedNote ? '저장했어요.' : '')
  const fileRef = useRef(null)
  const newId = useRef(null) // 새 설계의 키: 처음 저장할 때 한 번 만들고, 다시 눌러도 같은 키를 쓴다
  const baseSig = useRef(contentSig(lesson)) // 이 화면이 불러온(또는 마지막으로 저장한) 내용
  const dirty = comparable(form) !== baseline
  const live = lessons.find((item) => item.id === id) ?? null // 입장·종료 상태는 실시간으로 본다
  const subject = settings.subjects.find((item) => item.id === form.s) ?? null
  const tree = parseUnits(subject?.units ?? '')
  const chosen = findPath(tree, form.u)
  const lostPath = splitPath(form.u).length > chosen.length // 단원 목록이 바뀌어 저장된 단원을 다 찾지 못했다
  const { bells } = settings

  // 저장하지 않고 창을 닫거나 새로고침하면 브라우저가 묻는다
  useEffect(() => {
    if (!dirty) return undefined
    const onBeforeUnload = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const update = (patch) => {
    setNote('')
    setForm((old) => ({ ...old, ...(typeof patch === 'function' ? patch(old) : patch) }))
  }
  // 수업명은 직접 고치기 전까지 과목·단원을 따라간다
  const autoTitle = (old, s, u) => (old.titleEdited ? {} : { title: unitTitle(settings.subjects.find((item) => item.id === s)?.name ?? '', u) })

  const pickSubject = (s) =>
    update((old) => ({ s, u: '', ...autoTitle(old, s, ''), ...(id || old.noEdited ? {} : { no: String(nextNumber(lessons, s || null)) }) }))
  const pickUnit = (level, label) =>
    update((old) => {
      const labels = findPath(tree, old.u)
        .map((node) => node.label)
        .slice(0, level)
      if (label) labels.push(label)
      const u = unitPath(labels)
      return { u, ...autoTitle(old, old.s, u) }
    })

  // 자료
  const nextKey = (mats) => `m${Math.min(9999, Math.max(0, ...mats.map((item) => Number(item.key.slice(1)) || 0)) + 1)}`
  const addMat = (raw) => update((old) => ({ mats: [...old.mats, { key: nextKey(old.mats), raw }] }))
  const moveMat = (index, step) =>
    update((old) => {
      const mats = [...old.mats]
      const [item] = mats.splice(index, 1)
      mats.splice(index + step, 0, item)
      return { mats }
    })
  const removeMat = (index) => update((old) => ({ mats: old.mats.filter((_, i) => i !== index) }))
  // 라이브러리에서 고른 교재들을 차례로 자료 끝에 더한다 (순서 o는 저장할 때 매긴다)
  const addBooks = (picked) => {
    if (libraryOpen === 'template') {
      const book = picked[0]
      if (book) setTemplateBook({ title: book.entry.t, line: bookMatEntry(book, 1) })
    } else {
      for (const book of picked) addMat(JSON.parse(bookMatEntry(book, 0)))
    }
    setLibraryOpen(false)
  }
  const openLink = (kind) => {
    setLinkKind(kind)
    setTemplateBook(null)
  }
  const onPdf = (e) => {
    const file = e.target.files?.[0]
    e.target.value = '' // 같은 파일을 다시 골라도 알 수 있게
    if (!file) return
    work.run('pdf', async () => {
      const info = await readPdfInfo(file)
      addMat(JSON.parse(pdfEntry(info, 0)))
    })
  }

  // 배정할 반
  const toggleClass = (info, checked, entered) =>
    work.run(`assign:${info.id}`, async () => {
      if (checked) {
        if (entered && !(await confirm.ask({ message: `${info.name} 배정을 뺄까요?`, detail: '이미 한 수업은 반 화면의 "지난 수업"에 남아요. [저장]을 눌러야 빠져요.', okLabel: '빼기' }))) return
        update((old) => {
          const rest = { ...old.classes }
          delete rest[info.id]
          return { classes: rest }
        })
        return
      }
      // 체크하면 그 반 시간표로 다음 빈 수업 시각을 채운다 (다른 차시에 이미 배정된 시각 뒤)
      const taken = lessonsOfClass(
        lessons.filter((item) => item.id !== id),
        info.id,
      ).map((row) => row.entry.at)
      const slot = nextSlot({ tt: info.tt, bells, after: Date.now(), taken })
      const entry =
        slot !== null
          ? { date: kstDate(slot), time: kstTime(slot), custom: false }
          : {
              date: kstDate(Date.now()),
              time: bells[0] ?? '09:00',
              custom: bells.length === 0,
              hint: bells.length === 0 ? '교시 시작 시각이 없어 날짜와 시각을 직접 정해 주세요. (설정에서 넣을 수 있어요)' : '이 반의 시간표가 없어 날짜와 교시를 직접 정해 주세요. (설정에서 넣을 수 있어요)',
            }
      update((old) => ({ classes: { ...old.classes, [info.id]: entry } }))
    })
  const changeClass = (classId, patch) => update((old) => ({ classes: { ...old.classes, [classId]: { ...old.classes[classId], ...patch, hint: '' } } }))

  // 저장하지 않은 것이 있으면 한 번 묻고 다른 화면으로 간다 (뒤로 가기도 같은 물음)
  const askLeave = () => confirm.ask({ message: '저장하지 않은 내용이 있어요.', detail: '저장하지 않고 나가면 고친 내용이 사라져요.', okLabel: '저장하지 않고 나가기', cancelLabel: '계속 고치기', danger: true })
  useBackGuard(dirty, askLeave)
  const go = (to) =>
    work.run('leave', async () => {
      if (dirty && !(await askLeave())) return
      navigate(to)
    })
  const guard = (to) => (e) => {
    e.preventDefault()
    go(to)
  }

  const save = () =>
    work.run('save', async () => {
      const assigned = {}
      for (const [classId, entry] of Object.entries(form.classes)) {
        const at = kstMs(entry.date, entry.time)
        if (at === null) throw new Error(`${classes.find((c) => c.id === classId)?.name ?? '배정한 반'}의 날짜와 시각을 다시 확인해 주세요.`)
        assigned[classId] = { at }
      }
      const mats = {}
      form.mats.forEach((item, index) => {
        mats[item.key] = JSON.stringify({ ...item.raw, o: index + 1 })
      })
      // 이 화면을 연 뒤 다른 기기에서 이 설계를 고쳤으면, 덮어쓰기 전에 묻는다(그쪽에서 더한 자료·반 배정이 사라지므로)
      if (id && live && contentSig(live) !== baseSig.current) {
        const ok = await confirm.ask({
          message: '다른 기기에서 이 수업 설계를 고쳤어요.',
          detail: '지금 저장하면 다른 기기에서 고친 내용(자료, 반 배정 등)이 이 화면의 내용으로 바뀌어요. 그쪽 내용을 보려면 [취소]를 누른 뒤 새로고침하세요.',
          okLabel: '이 화면 내용으로 저장',
          danger: true,
        })
        if (!ok) return
      }
      if (!id && !newId.current) newId.current = newLessonId()
      const saved = await saveLesson(db, user.uid, {
        id: id ?? newId.current,
        create: !id,
        s: form.s || null,
        no: Number(form.no),
        u: form.u,
        title: form.title,
        topic: form.topic,
        notice: form.notice,
        mats,
        classes: assigned,
      })
      setBaseline(comparable(form))
      baseSig.current = contentSig({ s: form.s || null, no: Number(form.no), u: form.u, title: form.title, topic: form.topic, notice: form.notice, mats, classes: assigned })
      setNote('저장했어요.')
      if (!id) navigate(`/t/lesson/${saved}`, { replace: true, state: { saved: true } })
    })

  const remove = () =>
    work.run('delete', async () => {
      if (!(await confirm.ask({ message: `${form.no}차시 "${form.title}"를 지울까요?`, detail: '이 수업 설계와 반 배정이 지워져요. 이미 수업한 반의 판서와 필기는 반 화면의 "지난 수업"에 남아요.', okLabel: '지우기', danger: true }))) return
      await deleteLesson(db, user.uid, id)
      navigate('/t/lessons', { replace: true })
    })

  const locked = work.busy !== null

  return (
    <>
      <section className={styles.section} data-lesson-editor={id ?? 'new'} data-dirty={dirty ? '1' : ''}>
        <a href="/t/lessons" className={styles.linkBtn} data-back="" onClick={guard('/t/lessons')}>
          ← 수업 목록
        </a>
        <h1 className={styles.heading}>{id ? '수업 설계 고치기' : '새 수업 설계'}</h1>
      </section>

      <section className={styles.panel} data-lesson-basics="">
        <div className={styles.formRow}>
          <span className={styles.formLabel}>과목</span>
          <div className={styles.formBody}>
            {settings.subjects.length === 0 ? (
              <p className={styles.muted} data-no-subject="">
                과목이 없어요.{' '}
                <a href="/t/settings" onClick={guard('/t/settings')}>
                  설정에서 과목을 먼저 만드세요
                </a>
                . 과목 없이도 저장할 수 있어요.
              </p>
            ) : (
              <select className={styles.select} value={form.s} data-lesson-subject="" onChange={(e) => pickSubject(e.target.value)}>
                <option value="">과목 없음</option>
                {settings.subjects.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
                {form.s && !subject && <option value={form.s}>지운 과목</option>}
              </select>
            )}
          </div>
        </div>

        {subject && (
          <div className={styles.formRow}>
            <span className={styles.formLabel}>단원</span>
            <div className={styles.formBody}>
              {tree.length === 0 ? (
                <p className={`${styles.muted} ${styles.small}`}>
                  이 과목에 단원 목록이 없어요.{' '}
                  <a href="/t/settings" onClick={guard('/t/settings')}>
                    설정
                  </a>
                  에서 넣을 수 있어요.
                </p>
              ) : (
                <div className={styles.unitPicks}>
                  {[
                    { level: 0, label: '대단원', options: tree },
                    { level: 1, label: '중단원', options: chosen[0]?.children ?? NONE },
                    { level: 2, label: '소단원', options: chosen[1]?.children ?? NONE },
                  ].map(({ level, label, options }) =>
                    level > 0 && options.length === 0 ? null : (
                      <select key={level} className={`${styles.select} ${styles.unitSelect}`} value={chosen[level]?.label ?? ''} aria-label={label} data-unit={level + 1} onChange={(e) => pickUnit(level, e.target.value)}>
                        <option value="">{label}</option>
                        {options.map((node, i) => (
                          <option key={`${i}:${node.label}`} value={node.label}>
                            {node.label}
                          </option>
                        ))}
                      </select>
                    ),
                  )}
                </div>
              )}
              {lostPath && <p className={`${styles.muted} ${styles.small}`}>저장된 단원: {splitPath(form.u).join(' > ')} (단원 목록에서 찾지 못했어요)</p>}
            </div>
          </div>
        )}

        <label className={styles.formRow}>
          <span className={styles.formLabel}>수업명</span>
          <span className={styles.formBody}>
            <input className={styles.input} maxLength={LIMITS.title} value={form.title} placeholder="단원을 고르면 채워져요" data-lesson-title="" onChange={(e) => update({ title: e.target.value, titleEdited: true })} />
          </span>
        </label>

        <label className={styles.formRow}>
          <span className={styles.formLabel}>차시 번호</span>
          <span className={styles.formBody}>
            <input type="number" inputMode="numeric" min={1} max={999} className={`${styles.input} ${styles.inputNo}`} value={form.no} data-lesson-no="" onChange={(e) => update({ no: e.target.value, noEdited: true })} />
          </span>
        </label>

        <label className={styles.formRow}>
          <span className={styles.formLabel}>학습주제</span>
          <span className={styles.formBody}>
            <input className={styles.input} maxLength={LIMITS.topic} value={form.topic} data-lesson-topic="" onChange={(e) => update({ topic: e.target.value })} />
          </span>
        </label>

        <label className={styles.formRow}>
          <span className={styles.formLabel}>공지</span>
          <span className={styles.formBody}>
            <textarea className={styles.textarea} rows={3} maxLength={LIMITS.notice} value={form.notice} placeholder="대기 화면에 학생에게 보여요" data-lesson-notice="" onChange={(e) => update({ notice: e.target.value })} />
          </span>
        </label>
      </section>

      <section className={styles.panel} data-lesson-mats="">
        <h2 className={styles.subheading}>자료</h2>
        <div className={styles.row}>
          <button type="button" className={styles.plain} disabled={locked} data-add-mat="w" onClick={() => addMat({ k: 'w', t: '화이트보드' })}>
            화이트보드
          </button>
          {hasStore ? (
            <button type="button" className={styles.plain} disabled={locked} data-add-book="" onClick={() => setLibraryOpen('mats')}>
              수업 교재
            </button>
          ) : (
            <button type="button" className={styles.plain} disabled={locked} data-add-mat="p" onClick={() => fileRef.current?.click()}>
              {work.busy === 'pdf' ? 'PDF를 읽는 중…' : 'PDF'}
            </button>
          )}
          <button type="button" className={styles.plain} disabled={locked} data-add-mat="y" onClick={() => openLink('youtube')}>
            유튜브
          </button>
          <button type="button" className={styles.plain} disabled={locked} data-add-mat="u" onClick={() => openLink('link')}>
            웹 URL
          </button>
          <button type="button" className={styles.plain} disabled={locked} data-add-group-template="" onClick={() => openLink('group')}>
            모둠 수업
          </button>
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" hidden data-pdf-pick="" onChange={onPdf} />
        </div>
        {linkKind === 'group' && (
          <GroupTemplateForm
            defaultTopic={form.title}
            classes={classes}
            hasStore={hasStore}
            book={templateBook}
            onPickBook={() => setLibraryOpen('template')}
            onClearBook={() => setTemplateBook(null)}
            onAdd={(raw) => {
              addMat(raw)
              setLinkKind(null)
              setTemplateBook(null)
            }}
            onCancel={() => setLinkKind(null)}
          />
        )}
        {(linkKind === 'youtube' || linkKind === 'link') && (
          <LinkForm
            key={linkKind}
            kind={linkKind}
            onAdd={(raw) => {
              addMat(raw)
              setLinkKind(null)
            }}
            onCancel={() => setLinkKind(null)}
          />
        )}
        {form.mats.length === 0 ? (
          <p className={`${styles.muted} ${styles.small}`} data-no-mats="">
            자료가 없으면 화이트보드 한 장으로 시작해요.
          </p>
        ) : (
          <ol className={styles.list}>
            {form.mats.map((item, index) => (
              <MatRow key={item.key} item={item} index={index} total={form.mats.length} onMove={moveMat} onRemove={removeMat} />
            ))}
          </ol>
        )}
        {hasStore ? (
          <p className={`${styles.muted} ${styles.small}`} data-mats-hint="book">
            수업 교재는 학생 기기에서 저절로 열려요.
          </p>
        ) : (
          <>
            <p className={`${styles.muted} ${styles.small}`}>PDF는 이 기기에서 쪽수와 크기만 읽어요(파일은 올리지 않아요). 수업 때 각 기기에서 같은 파일을 열어 주세요.</p>
            {store !== undefined && (
              <p className={`${styles.muted} ${styles.small}`} data-mats-hint="store">
                <a href="/t/settings" onClick={guard('/t/settings')} data-store-link="">
                  설정에서 교재 저장소를 연결하면
                </a>{' '}
                학생 기기에서 저절로 열려요.
              </p>
            )}
          </>
        )}
      </section>

      <section className={styles.panel} data-lesson-classes="">
        <h2 className={styles.subheading}>배정할 반</h2>
        {classes.length === 0 ? (
          <p className={styles.muted}>아직 반이 없어요. 내 반 화면에서 명단을 올리면 반이 만들어져요.</p>
        ) : (
          <ul className={styles.list}>
            {classes.map((info) => (
              <AssignRow
                key={info.id}
                info={info}
                entry={form.classes[info.id]}
                saved={live?.classes[info.id]}
                door={doors[info.id]}
                bells={bells}
                now={now}
                canEnter={Boolean(id) && !dirty}
                busy={work.busy}
                onToggle={toggleClass}
                onChange={changeClass}
                onGo={go}
                onEnter={(classId) => actions.enter(id, classId)}
              />
            ))}
          </ul>
        )}
      </section>

      <section className={`${styles.panel} ${styles.saveBar}`} data-save-bar="">
        {work.message && (
          <p className={styles.error} role="alert" data-editor-error="">
            {work.message}
          </p>
        )}
        {note && !dirty && !work.message && (
          <p className={styles.done} role="status" data-editor-saved="">
            {note}
          </p>
        )}
        <div className={styles.row}>
          <button type="button" className={styles.primary} disabled={locked} data-save-lesson="" onClick={save}>
            {work.busy === 'save' ? '저장하는 중…' : '저장'}
          </button>
          {dirty && <span className={`${styles.muted} ${styles.small}`}>저장하지 않은 내용이 있어요</span>}
          {id && (
            <button type="button" className={`${styles.danger} ${styles.pushRight}`} disabled={locked} data-delete-plan="" onClick={remove}>
              {work.busy === 'delete' ? '지우는 중…' : '이 차시 지우기'}
            </button>
          )}
        </div>
      </section>
      {libraryOpen && <Library uid={user.uid} store={store} books={books} mode="pick" onPick={addBooks} onClose={() => setLibraryOpen(false)} />}
      {confirm.props && <Confirm {...confirm.props} />}
    </>
  )
}

/** 설정·차시 목록·반·(고칠 때) 차시를 다 받은 뒤 편집 화면을 연다 */
function EditorLoader({ user, id }) {
  const location = useLocation()
  const { settings, failed: settingsFailed } = useSettings(user.uid)
  const { lessons, failed: lessonsFailed } = useLessons(user.uid)
  const { mine, failed: mineFailed } = useMine(user.uid)
  const ids = mine?.classes ?? NONE
  const infos = useClassInfos(ids)
  const classes = sortClasses(ids, infos)
  const [found, setFound] = useState(id ? undefined : null) // undefined: 읽는 중 / null: 새 차시 또는 없음 / { message }: 읽지 못함 / 차시
  useEffect(() => {
    if (!id) return undefined
    let cancelled = false
    readLesson(db, id).then(
      (lesson) => !cancelled && setFound(lesson),
      (error) => !cancelled && setFound({ message: error.message }),
    )
    return () => {
      cancelled = true
    }
  }, [id])

  if (settingsFailed || lessonsFailed || mineFailed || found?.message) {
    return (
      <section className={styles.panel}>
        <h1 className={styles.heading}>수업 설계를 불러오지 못했어요</h1>
        <p>{found?.message ?? '잠시 뒤 새로고침해 주세요.'}</p>
      </section>
    )
  }
  const classesReady = mine !== null && classes.length >= ids.filter((c) => infos[c] !== null).length
  if (!settings || !lessons || !classesReady || found === undefined) {
    return (
      <p className={styles.muted} role="status">
        수업 설계를 불러오는 중…
      </p>
    )
  }
  if (id && !found) {
    return (
      <section className={styles.panel} data-no-such-lesson="">
        <h1 className={styles.heading}>수업 설계를 찾을 수 없어요</h1>
        <p>지워졌거나, 다른 선생님 계정의 수업 설계예요.</p>
        <div className={styles.row}>
          <Link to="/t/lessons" className={styles.primary}>
            수업 목록으로
          </Link>
        </div>
      </section>
    )
  }
  return <Editor user={user} id={id} lesson={found} settings={settings} lessons={lessons} classes={classes} ids={ids} savedNote={Boolean(location.state?.saved)} />
}

/** 수업 설계 (/t/lesson/new, /t/lesson/:id) */
export default function LessonEditor() {
  const { id = null } = useParams()
  return <TeacherGate>{(user) => <EditorLoader key={id ?? 'new'} user={user} id={id} />}</TeacherGate>
}
