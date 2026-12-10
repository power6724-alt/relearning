import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { bookMatEntry } from '../../../lib/bookStore.js'
import { guestWho, isSid } from '../../../lib/codes.js'
import { db } from '../../../lib/firebase.js'
import { MAX_GROUPS, applyTeam, composeByName, composeRandom, deleteTeam, groupKey, groupNo, saveActivity, saveTeam, watchTeams } from '../../../lib/groups.js'
import Library from '../../teacher/Library.jsx'
import { errorText, personName } from './groupText.js'
import { useActivity } from './useActivity.js'
import styles from './group.module.css'

// 모둠/발표 수업 설정 창 (docs/board-design.md 22.5 "만들기", 캡처 06-01 · 06-11). 판 자리를 덮는다: 왼쪽은 설정, 오른쪽은 모둠들.
// 사람 = 반 명단 전체(접속하지 않은 학생 포함) + 지금 들어와 있는 게스트. 이름 칩은 눌러서 집고(밝게) 모둠을 눌러 놓는다:
// 마우스·손가락·S펜 모두 같은 방법으로 된다(마우스는 끌어다 놓기도 된다).
// 진행 중에는 모둠이 없는 사람을 넣는 것만 된다(옮기기·모둠 수·교재는 [모둠 종료] 뒤에).

const TOPIC_MAX = 60
const TEAM_NAME_MAX = 30
const WHITEBOARD_LINE = '{"k":"w","t":"화이트보드","o":1}'
const RUN_LOCKED = '모둠 수업이 진행 중일 때는 모둠을 옮길 수 없어요. [모둠 종료] 뒤에 고쳐 주세요.'
const NO_STORE = '교재 저장소를 연결하면 교재를 넣을 수 있어요. 지금은 화이트보드로 시작해요.'

const groupList = (n) => Array.from({ length: n }, (_, i) => groupKey(i + 1))

/** 모둠 자료 줄(m1)에서 교재 제목을 읽는다. 교재가 아니면(화이트보드) null */
function bookOf(line) {
  try {
    const raw = JSON.parse(line)
    return raw?.k === 'p' && typeof raw.f === 'string' ? { title: String(raw.t ?? '교재'), line } : null
  } catch {
    return null
  }
}

/** 모둠 수를 바꿀 때(직접): 지금 편성을 지키고, 없어진 모둠의 사람은 그때 가장 작은 모둠(같으면 번호가 작은 쪽)으로 */
function resize(assign, people, n) {
  const out = {}
  const sizes = new Array(n + 1).fill(0)
  const moved = []
  for (const { who } of people) {
    const no = groupNo(assign[who])
    if (no === null) continue
    if (no <= n) {
      out[who] = assign[who]
      sizes[no] += 1
    } else moved.push(who)
  }
  for (const who of moved) {
    let best = 1
    for (let g = 2; g <= n; g++) if (sizes[g] < sizes[best]) best = g
    out[who] = groupKey(best)
    sizes[best] += 1
  }
  return out
}

/** 이름 칩 하나 */
function Chip({ person, picked, locked, onTap }) {
  return (
    <button
      type="button"
      className={`${styles.chip} ${picked ? styles.chipPicked : ''} ${locked ? styles.chipLocked : ''}`}
      aria-pressed={picked}
      draggable={!locked}
      data-chip={person.who}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', person.who)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onClick={(e) => {
        e.stopPropagation()
        onTap(person.who)
      }}
    >
      {person.online && <span className={`${styles.dot} ${styles.dotOn}`} title="접속" />}
      {person.name}
      {person.guest && <span className={styles.guestMark}>게스트</span>}
    </button>
  )
}

/**
 * 모둠/발표 수업 설정 창.
 * @param {{
 *   room: string, classId: string | null, act: string | null, engine: object | null, defaultTopic?: string, data: object,
 *   library: { uid: string, store: object, books: Array<object> | null, onOpen?: (open: boolean) => void } | null,
 *   ask: (question: object) => Promise<boolean>, onClose: () => void, onSaved?: (act: string) => void,
 *   initial?: { topic: string, n: number, mode: 'random' | 'name', team: string | null, book: { title: string, line: string } | null } | null,
 * }} props
 *   act: 고칠 모둠 수업 자료의 키(null이면 새로 만든다: 저장할 때 engine.addGroup으로 자료를 더한다).
 *   defaultTopic: 새로 만들 때 주제의 처음 값(수업명). data: useLessonData의 값(명단·접속한 게스트).
 *   library: 교재 저장소를 연결했으면 교재 라이브러리 창(고르기). ask: 확인 창(useConfirm의 ask)
 *   initial: 수업 설계에서 만든 틀(groupTemplate.js readTemplate). 아직 저장한 모둠 수업이 없을 때만 처음 값으로 쓴다:
 *     주제·모둠 수·구성(랜덤·이름순, team이면 이 반에 저장한 같은 이름의 구성을 불러온다. 없으면 랜덤)·모든 모둠의 교재
 */
export default function GroupSetup({ room, classId, act, engine, defaultTopic = '', data, library, ask, onClose, onSaved, initial = null }) {
  const { activity, error: readError } = useActivity(room, act)
  const editing = Boolean(act)
  const running = activity?.state === 'run'
  const [form, setForm] = useState(null) // { topic, bookMode, book, books, mode, n, assign }
  const [dirty, setDirty] = useState(false)
  const [picked, setPicked] = useState(null)
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [libraryFor, setLibraryFor] = useState(null) // 'one' | 모둠 키 | null
  const [teamsOpen, setTeamsOpen] = useState(false)
  const [teams, setTeams] = useState(null)
  const [teamName, setTeamName] = useState(null) // 이름을 묻는 중이면 글자열
  // 틀의 저장한 구성(이름)을 아직 불러오지 않았다: 구성 목록과 명단을 받으면 한 번 불러온다
  const [teamPending, setTeamPending] = useState(() => Boolean(initial?.team && classId))
  // 반 명단을 받기 전에 처음 값을 짰다: 명단이 오면 (아직 손대지 않았으면) 한 번 다시 짠다
  const [rosterPending, setRosterPending] = useState(false)
  // 명단이 왔는가 (반이 없는 수업은 명단이 없다). 명단은 접속하지 않은 학생까지 모두라 반에 학생이 있으면 비어 있지 않다
  const rosterIn = !classId || (data?.students?.length ?? 0) > 0

  // 사람: 반 명단 전체 + 지금 들어와 있는 게스트 + 이미 편성에 있는 사람(나간 게스트도 빠뜨리지 않는다)
  const assignNow = form?.assign
  const people = useMemo(() => {
    const list = []
    const seen = new Set()
    const add = (person) => {
      if (seen.has(person.who)) return
      seen.add(person.who)
      list.push(person)
    }
    for (const s of data?.students ?? []) add({ who: s.sid, name: s.name, online: s.state !== 'off', guest: false })
    const guestNames = {}
    for (const g of data?.guests ?? []) {
      guestNames[guestWho(g.uid)] = g.name
      if (g.state !== 'off') add({ who: guestWho(g.uid), name: g.name, online: true, guest: true })
    }
    const nick = activity?.nick ?? {}
    const known = [...Object.keys(activity?.who ?? {}), ...Object.keys(assignNow ?? {})]
    for (const who of known) {
      if (seen.has(who)) continue
      const guest = !isSid(who)
      add({ who, name: guest ? (guestNames[who] ?? personName(who, {}, nick)) : personName(who, {}, nick), online: false, guest })
    }
    return list
  }, [data, activity, assignNow])

  // 처음 값: 새로 만들 때는 수업명·랜덤 2모둠, 고칠 때는 저장된 값 (렌더 중에 한 번 정한다)
  const ready = editing ? activity !== undefined || readError : true
  const fresh = !activity?.cfg // 아직 저장한 모둠 수업이 없다 (새로 만들기, 또는 설계의 틀로 처음 열기)
  const template = fresh && !readError ? initial : null
  if (!form && ready) {
    if (fresh && !rosterIn) setRosterPending(true)
    if (template) {
      const n = template.n
      const assign = people.length === 0 ? {} : template.mode === 'name' ? composeByName(people, n) : composeRandom(people, n)
      setForm({ topic: (template.topic || defaultTopic).slice(0, TOPIC_MAX), bookMode: 'one', book: template.book, books: {}, mode: template.mode, n, assign })
    } else if (editing && activity?.cfg) {
      const { cfg } = activity
      const n = cfg.n
      const assign = {}
      for (const [who, g] of Object.entries(activity.who)) if (groupNo(g) <= n) assign[who] = g
      const books = {}
      for (const g of groupList(n)) {
        const book = bookOf(activity.mats[g]?.m1)
        if (book) books[g] = book
      }
      setForm({ topic: cfg.topic, bookMode: cfg.bookMode, book: cfg.bookMode === 'one' ? (books.g01 ?? null) : null, books: cfg.bookMode === 'each' ? books : {}, mode: cfg.mode, n, assign })
    } else {
      // 명단이 아직 없으면 모둠 수를 사람 수(게스트만)로 줄이지 않는다: 2모둠으로 두고 명단이 오면 다시 짠다
      const n = rosterIn ? Math.min(2, Math.max(1, people.length)) : 2
      setForm({ topic: defaultTopic.slice(0, TOPIC_MAX), bookMode: 'one', book: null, books: {}, mode: 'random', n, assign: people.length ? composeRandom(people, n) : {} })
    }
  }
  // 명단을 받기 전에 열렸다면, 받은 뒤 (아직 손대지 않았으면) 명단 전체로 한 번 다시 짠다
  if (form && rosterPending && rosterIn) {
    setRosterPending(false)
    if (!dirty && people.length > 0) {
      const n = template ? form.n : Math.min(2, people.length)
      setForm({ ...form, n, assign: form.mode === 'name' ? composeByName(people, n) : composeRandom(people, n) })
    }
  } else if (form && !dirty && fresh && rosterIn && people.length > 0 && Object.keys(form.assign).length === 0) {
    // 아무도 없을 때 열었다가 사람이 들어왔다 (반이 없는 수업의 게스트)
    const n = template ? form.n : Math.min(Math.max(form.n, 1), people.length)
    setForm({ ...form, n, assign: form.mode === 'name' ? composeByName(people, n) : composeRandom(people, n) })
  }
  // 틀의 저장한 구성: 그 이름의 구성(같은 이름이 여럿이면 가장 최근 것)을 오늘 명단 + 들어와 있는 게스트에 맞춘다. 없으면 짠 그대로(랜덤)
  if (form && teamPending && !rosterPending && rosterIn && teams !== null && people.length > 0 && Object.keys(form.assign).length > 0) {
    setTeamPending(false)
    const team = dirty ? null : teams.find((item) => item.name === initial?.team)
    if (team) {
      const n = Math.min(team.n, MAX_GROUPS)
      setForm({ ...form, n, mode: 'manual', assign: applyTeam(people, { n, who: team.who }) })
    }
  }

  // 저장한 구성 목록은 [구성 불러오기]를 열었을 때만 듣는다
  const listenTeams = teamsOpen || teamPending
  useEffect(() => {
    if (!listenTeams || !classId) return undefined
    return watchTeams(db, classId, setTeams, (e) => {
      setTeams([]) // 읽지 못하면 틀의 구성은 건너뛴다(랜덤)
      setMessage(errorText(e))
    })
  }, [listenTeams, classId])

  if (!form) {
    return (
      <div className={styles.setup} data-group-setup="loading">
        <p className={styles.muted} role="status">
          모둠 수업을 불러오는 중…
        </p>
      </div>
    )
  }

  const placedBefore = activity?.who ?? {}
  const maxGroups = Math.max(1, Math.min(MAX_GROUPS, people.length))
  const groups = groupList(form.n)
  const byGroup = Object.fromEntries(groups.map((g) => [g, []]))
  const unplaced = []
  for (const person of people) {
    const g = form.assign[person.who]
    if (g && byGroup[g]) byGroup[g].push(person)
    else unplaced.push(person)
  }

  const change = (patch) => {
    setForm((old) => ({ ...old, ...patch }))
    setDirty(true)
    setMessage('')
  }
  const recompose = (mode, n) => {
    if (mode === 'random') return composeRandom(people, n)
    if (mode === 'name') return composeByName(people, n)
    return resize(form.assign, people, n)
  }
  const setMode = (mode) => change({ mode, assign: recompose(mode, form.n) })
  const setCount = (n) => change({ n, assign: recompose(form.mode, n) })

  // 칩 집기·놓기 (진행 중에는 이미 모둠에 있던 사람은 집지 못한다)
  const lockedPerson = (who) => running && Boolean(placedBefore[who])
  const tapChip = (who) => {
    if (lockedPerson(who)) {
      setPicked(null)
      setMessage(RUN_LOCKED)
      return
    }
    setMessage('')
    if (picked && picked !== who) {
      // 집은 칩이 있으면 누른 칩의 모둠으로 놓는다
      const target = form.assign[who]
      if (target) {
        drop(target, picked)
        return
      }
    }
    setPicked((old) => (old === who ? null : who))
  }
  const drop = (g, who = picked) => {
    if (!who) return
    if (lockedPerson(who)) {
      setMessage(RUN_LOCKED)
      return
    }
    setPicked(null)
    if (g === null) {
      const next = { ...form.assign }
      delete next[who]
      change({ assign: next, mode: 'manual' })
    } else change({ assign: { ...form.assign, [who]: g }, mode: 'manual' })
  }
  const dropProps = (g) => ({
    onClick: () => drop(g),
    onDragOver: (e) => e.preventDefault(),
    onDrop: (e) => {
      e.preventDefault()
      const who = e.dataTransfer.getData('text/plain')
      if (who) drop(g, who)
    },
  })

  const openLibrary = (target) => {
    setLibraryFor(target)
    library?.onOpen?.(true)
  }
  const closeLibrary = () => {
    setLibraryFor(null)
    library?.onOpen?.(false)
  }
  const onPick = (picks) => {
    const book = picks[0]
    if (book) {
      const chosen = { title: book.entry.t, line: bookMatEntry(book, 1) }
      if (libraryFor === 'one') change({ book: chosen })
      else if (libraryFor) change({ books: { ...form.books, [libraryFor]: chosen } })
    }
    closeLibrary()
  }

  const close = async () => {
    if (dirty && !(await ask({ message: '저장하지 않고 닫을까요?', detail: '바꾼 내용은 사라져요.', okLabel: '닫기', cancelLabel: '계속 고치기', danger: true }))) return
    onClose()
  }

  const save = async () => {
    if (saving) return
    const topic = form.topic.trim()
    if (!topic) {
      setMessage('주제를 적어 주세요.')
      return
    }
    const who = {}
    const nick = {}
    for (const person of people) {
      const g = form.assign[person.who]
      if (!g || groupNo(g) > form.n) continue
      who[person.who] = g
      if (person.guest) nick[person.who] = person.name
    }
    const mats = {}
    if (!running) {
      for (const g of groups) {
        const book = form.bookMode === 'one' ? form.book : form.books[g]
        mats[g] = { m1: book?.line ?? WHITEBOARD_LINE }
      }
    }
    const cfg = { topic, n: form.n, mode: form.mode, bookMode: form.bookMode }
    setSaving(true)
    setMessage('')
    let id = act
    try {
      if (!id) {
        id = engine?.addGroup({ title: topic }) ?? null
        if (!id) throw new Error('모둠 수업을 더하지 못했어요. 다시 시도해 주세요.')
        try {
          await saveActivity(db, room, id, { cfg, who, nick, mats })
        } catch (error) {
          engine.removeMaterial(id) // 설정을 못 쓴 빈 카드는 남기지 않는다
          throw error
        }
      } else {
        await saveActivity(db, room, id, { cfg, who, nick, mats })
      }
      setSaving(false)
      onSaved?.(id)
      onClose()
    } catch (error) {
      setSaving(false)
      setMessage(errorText(error))
    }
  }

  const saveTeamNow = async () => {
    const name = (teamName ?? '').trim()
    if (!name) {
      setMessage('구성 이름을 적어 주세요.')
      return
    }
    try {
      await saveTeam(db, classId, { name, n: form.n, who: form.assign })
      setTeamName(null)
      setMessage('')
    } catch (error) {
      setMessage(errorText(error))
    }
  }
  const loadTeam = (team) => {
    const n = Math.min(team.n, MAX_GROUPS)
    change({ n, mode: 'manual', assign: applyTeam(people, { n, who: team.who }) })
    setTeamsOpen(false)
  }
  const removeTeam = async (team) => {
    if (!(await ask({ message: `"${team.name}" 구성을 지울까요?`, okLabel: '지우기', danger: true }))) return
    try {
      await deleteTeam(db, classId, team.id)
    } catch (error) {
      setMessage(errorText(error))
    }
  }

  const lockAll = running || saving
  const noStore = !library
  return (
    <div className={styles.setup} data-group-setup={editing ? 'edit' : 'new'} data-group-template={template ? (teamPending ? 'team-wait' : 'on') : undefined}>
      <section className={styles.setupSide} aria-label="모둠/발표 수업 설정">
        <header className={styles.setupHead}>
          <h2 className={styles.setupTitle}>모둠/발표 수업 설정</h2>
          <button type="button" className={styles.iconBtn} aria-label="닫기" data-group-close="" onClick={close}>
            ✕
          </button>
        </header>
        {running && (
          <p className={styles.noteLine} data-group-running="">
            모둠 수업이 진행 중이라 모둠이 없는 사람을 넣는 것만 할 수 있어요.
          </p>
        )}
        <label className={styles.field}>
          <span className={styles.fieldLabel}>모둠/발표 수업 주제가 어떻게 되나요?</span>
          <input
            className={styles.input}
            value={form.topic}
            maxLength={TOPIC_MAX}
            disabled={lockAll}
            data-group-topic-input=""
            onChange={(e) => change({ topic: e.target.value })}
          />
        </label>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>모둠/발표 수업에서 사용할 교재가 있나요?</span>
          <div className={styles.radios}>
            {[
              ['one', '단일 등록'],
              ['each', '모둠별 등록'],
            ].map(([value, text]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={form.bookMode === value}
                className={`${styles.radio} ${form.bookMode === value ? styles.radioOn : ''}`}
                disabled={lockAll}
                data-book-mode={value}
                onClick={() => change({ bookMode: value })}
              >
                <span className={styles.radioMark} aria-hidden="true" />
                {text}
              </button>
            ))}
          </div>
          {noStore ? (
            <p className={styles.muted} data-book-nostore="">
              {NO_STORE}
            </p>
          ) : form.bookMode === 'one' ? (
            form.book ? (
              <p className={styles.bookLine} data-book-chosen="one">
                <span>{form.book.title}</span>
                <button type="button" className={styles.iconBtn} aria-label="교재 빼기" disabled={lockAll} onClick={() => change({ book: null })}>
                  ✕
                </button>
              </p>
            ) : (
              <button type="button" className={styles.wideBtn} disabled={lockAll} data-book-add="" onClick={() => openLibrary('one')}>
                교재 추가
              </button>
            )
          ) : (
            <p className={styles.muted}>모둠마다 [교재 찾기]로 교재를 골라요. 고르지 않은 모둠은 화이트보드예요.</p>
          )}
        </div>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>모둠 구성을 어떻게 설정할 건가요?</span>
          <div className={styles.segment}>
            {[
              ['random', '랜덤'],
              ['name', '이름순'],
              ['manual', '직접'],
            ].map(([value, text]) => (
              <button
                key={value}
                type="button"
                aria-pressed={form.mode === value}
                className={`${styles.segmentBtn} ${form.mode === value ? styles.segmentOn : ''}`}
                disabled={lockAll}
                data-compose={value}
                onClick={() => setMode(value)}
              >
                {text}
              </button>
            ))}
          </div>
          {form.mode === 'random' && (
            <button type="button" className={styles.wideBtn} disabled={lockAll} data-reshuffle="" onClick={() => setMode('random')}>
              다시 섞기
            </button>
          )}
        </div>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>몇 개의 모둠으로 진행할 건가요?</span>
          <span className={styles.muted}>이름을 누른 뒤 옮길 모둠을 누르면 구성을 바꿀 수 있어요.</span>
          <select className={styles.input} value={form.n} disabled={lockAll} data-group-count="" onChange={(e) => setCount(Number(e.target.value))}>
            {Array.from({ length: Math.max(maxGroups, form.n) }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}모둠
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className={styles.setupMain} aria-label="모둠 구성">
        <div className={styles.setupBar}>
          <span className={styles.muted} data-people-count="">
            모두 {people.length}명
          </span>
          <span className={styles.grow} />
          {classId && (
            <>
              <button type="button" className={styles.plainBtn} disabled={lockAll} data-team-save="" onClick={() => setTeamName(teamName === null ? '' : null)}>
                구성 저장
              </button>
              <button type="button" className={styles.plainBtn} disabled={lockAll} aria-expanded={teamsOpen} data-team-load="" onClick={() => setTeamsOpen((on) => !on)}>
                구성 불러오기
              </button>
            </>
          )}
          <button type="button" className={styles.primaryBtn} disabled={saving} data-group-save="" onClick={save}>
            {saving ? '저장하는 중…' : '모둠/발표 수업 저장'}
          </button>
        </div>
        {teamName !== null && (
          <div className={styles.teamForm} data-team-form="">
            <input
              className={styles.input}
              value={teamName}
              maxLength={TEAM_NAME_MAX}
              placeholder="구성 이름 (예: 1학기 모둠)"
              aria-label="구성 이름"
              data-team-name=""
              onChange={(e) => setTeamName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && saveTeamNow()}
            />
            <button type="button" className={styles.primaryBtn} data-team-save-ok="" onClick={saveTeamNow}>
              저장
            </button>
            <button type="button" className={styles.plainBtn} onClick={() => setTeamName(null)}>
              취소
            </button>
            <span className={styles.muted}>게스트는 구성에 저장하지 않아요.</span>
          </div>
        )}
        {teamsOpen && (
          <div className={styles.teamList} data-team-list="">
            {teams === null && <p className={styles.muted}>불러오는 중…</p>}
            {teams?.length === 0 && <p className={styles.muted}>이 반에 저장한 구성이 없어요.</p>}
            {teams?.map((team) => (
              <div key={team.id} className={styles.teamRow} data-team={team.id}>
                <button type="button" className={styles.teamPick} data-team-apply={team.id} onClick={() => loadTeam(team)}>
                  <b>{team.name}</b>
                  <span>{team.n}모둠</span>
                  <span className={styles.muted}>{team.at ? new Date(team.at).toLocaleDateString('ko-KR') : ''}</span>
                </button>
                <button type="button" className={styles.iconBtn} aria-label={`${team.name} 지우기`} data-team-delete={team.id} onClick={() => removeTeam(team)}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
        {(message || readError) && (
          <p className={styles.errorLine} role="alert" data-group-setup-error="">
            {message || errorText(readError)}
          </p>
        )}
        {(unplaced.length > 0 || picked) && (
          <div className={`${styles.pool} ${picked ? styles.dropReady : ''}`} data-group="none" {...dropProps(null)}>
            <span className={styles.poolLabel}>모둠 없음 {unplaced.length}명</span>
            <div className={styles.chips}>
              {unplaced.map((person) => (
                <Chip key={person.who} person={person} picked={picked === person.who} locked={false} onTap={tapChip} />
              ))}
            </div>
          </div>
        )}
        <div className={styles.columns}>
          {groups.map((g) => (
            <div key={g} className={`${styles.column} ${picked ? styles.dropReady : ''}`} data-group={g} {...dropProps(g)}>
              <div className={styles.columnHead}>
                <b>{groupNo(g)}모둠</b>
                <span className={styles.muted}>{byGroup[g].length}명</span>
                {form.bookMode === 'each' && !noStore && (
                  <span className={styles.columnBook}>
                    {form.books[g] ? (
                      <>
                        <span data-book-chosen={g}>{form.books[g].title}</span>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label="교재 빼기"
                          disabled={lockAll}
                          onClick={(e) => {
                            e.stopPropagation()
                            const books = { ...form.books }
                            delete books[g]
                            change({ books })
                          }}
                        >
                          ✕
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className={styles.smallBtn}
                        disabled={lockAll}
                        data-book-find={g}
                        onClick={(e) => {
                          e.stopPropagation()
                          openLibrary(g)
                        }}
                      >
                        교재 찾기
                      </button>
                    )}
                  </span>
                )}
              </div>
              <div className={styles.chips}>
                {byGroup[g].map((person) => (
                  <Chip key={person.who} person={person} picked={picked === person.who} locked={lockedPerson(person.who)} onTap={tapChip} />
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
      {libraryFor && library &&
        createPortal(<Library uid={library.uid} store={library.store} books={library.books} mode="pick" onClose={closeLibrary} onPick={onPick} />, document.body)}
    </div>
  )
}
