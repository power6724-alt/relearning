// 수업 설계 시험 (docs/board-design.md 18.4, 18.7 "에뮬레이터"). 진짜 규칙이 걸린 에뮬레이터에서 src/lib/lessons.js와
// rooms.js·classes.js의 고친 부분(차시 수업 열기·끝내기, 방·반 지우기의 정리)을 확인한다.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { deleteClass, readClass } from '../../src/lib/classes.js'
import {
  deleteLesson,
  deleteSubject,
  enterLesson,
  isLessonId,
  isSubjectId,
  readLesson,
  saveBells,
  saveLesson,
  saveSubject,
  setClassSubject,
  setTimetable,
  startLesson,
  watchLessons,
  watchSettings,
  watchWaiting,
} from '../../src/lib/lessons.js'
import { deleteRoom, endLesson, openLesson } from '../../src/lib/rooms.js'
import { kstMs } from '../../src/lib/schedule.js'
import { WHITEBOARD, admin, client, closeAll, requireEmulator, seedClass, seedStudent, uidOf, until } from './kit.js'

await requireEmulator()
after(closeAll)

const eq = assert.deepStrictEqual
const PDF = '{"k":"p","t":"자료","n":3,"o":2,"z":[595.28,841.89],"b":1000}'
const YOUTUBE = '{"k":"y","t":"영상","u":"https://www.youtube.com/watch?v=abcdefghijk","o":3}'
const AT = kstMs('2026-12-07', '10:50')

async function teacher(name) {
  const uid = uidOf(name)
  await admin('PUT', `teachers/${uid}`, true)
  return { uid, db: client(uid) }
}
const person = (name) => {
  const uid = uidOf(name)
  return { uid, db: client(uid) }
}
function collect(watch, ...args) {
  const seen = []
  const errors = []
  watch(...args, (value) => seen.push(value), (error) => errors.push(error))
  return Object.assign(seen, { errors })
}

test('설정: 교시 시각·수업 길이, 과목(만들기·고치기·지우기), 반의 과목·시간표', async () => {
  const t = await teacher('t')
  const other = await teacher('t2')
  const x = person('x')
  const cls = await seedClass(t.uid)
  const settings = collect(watchSettings, t.db, t.uid)
  await until(() => settings.length === 1, '처음 설정')
  eq(settings[0], { bells: [], len: 50, subjects: [] })

  await saveBells(t.db, t.uid, ['9:00', '09:55', '10:50', ''], 45)
  await until(() => settings.at(-1).len === 45, '교시 시각 저장')
  eq(settings.at(-1).bells, ['09:00', '09:55', '10:50'])
  eq(await admin('GET', `mine/${t.uid}/bells`), '09:00,09:55,10:50')
  await assert.rejects(saveBells(t.db, t.uid, ['09:00', '', '10:00'], 50), { code: 'bad-input' })
  await assert.rejects(saveBells(t.db, t.uid, ['09:00'], 5), { code: 'bad-input', message: /10~240분/ })
  await assert.rejects(saveBells(x.db, x.uid, ['09:00'], 50), (error) => error.code === 'denied' && /등록되지 않았/.test(error.message))
  await saveBells(t.db, t.uid, [], 50)
  eq(await admin('GET', `mine/${t.uid}/bells`), null, '모두 비우면 지운다')

  const s2 = await saveSubject(t.db, t.uid, { name: ' 한국사2 ', units: 'Ⅰ. 가\r\n  1. 나' })
  const s1 = await saveSubject(t.db, t.uid, { name: '한국사1' })
  assert.ok(isSubjectId(s1) && isSubjectId(s2))
  await until(() => settings.at(-1).subjects.length === 2, '과목 둘')
  eq(settings.at(-1).subjects, [
    { id: s1, name: '한국사1', units: '' },
    { id: s2, name: '한국사2', units: 'Ⅰ. 가\n  1. 나' },
  ])
  eq(await saveSubject(t.db, t.uid, { id: s1, name: '한국사1', units: 'Ⅱ. 다' }), s1)
  await assert.rejects(saveSubject(t.db, t.uid, { name: '' }), { code: 'bad-input' })
  await assert.rejects(saveSubject(t.db, t.uid, { name: '가', units: 'x'.repeat(30001) }), { code: 'bad-input' })
  await assert.rejects(saveSubject(t.db, t.uid, { id: 'nope', name: '가' }), { code: 'bad-code' })

  await setClassSubject(t.db, cls, s2)
  await setTimetable(t.db, cls, { 3: [5, 2], 1: [3] })
  eq(await readClass(x.db, cls), { ...(await readClass(t.db, cls)), subject: s2, tt: '1:3;3:2,5' })
  await assert.rejects(setTimetable(t.db, cls, { 1: [11] }), { code: 'bad-input' })
  await assert.rejects(setTimetable(other.db, cls, { 1: [1] }), { code: 'denied' })
  await assert.rejects(setClassSubject(other.db, cls, s1), { code: 'denied' })
  await assert.rejects(setClassSubject(t.db, cls, 'bad'), { code: 'bad-code' })
  // 과목을 지우면 그 과목을 고른 내 반의 과목도 지워진다
  await deleteSubject(t.db, t.uid, s2)
  await until(() => settings.at(-1).subjects.length === 1, '과목 지우기')
  eq([(await readClass(t.db, cls)).subject, (await readClass(t.db, cls)).tt], [null, '1:3;3:2,5'])
  await setTimetable(t.db, cls, {})
  eq((await readClass(t.db, cls)).tt, null)
  eq(settings.errors, [])
})

test('차시: 저장(한 번의 쓰기 + 내 목록), 새 기기에서 보기, 남의 반 거절, 고쳐도 방 연결은 그대로, 지우기', async () => {
  const t = await teacher('t')
  const other = await teacher('t2')
  const x = person('x')
  const [c8, c9] = [await seedClass(t.uid, { o: 8 }), await seedClass(t.uid, { p: '109', o: 9 })]
  const theirs = await seedClass(other.uid)
  const design = { s: 'sabcdefg', no: 6, u: 'Ⅰ. 가|3. 나', title: ' 한국사2. 대한민국 임시 정부가 수립되다 ', topic: '임시 정부', notice: '교과서', mats: { m1: WHITEBOARD, m2: PDF }, classes: { [c8]: { at: AT }, [c9]: { at: AT + 86400e3 } } }
  const id = await saveLesson(t.db, t.uid, design)
  assert.ok(isLessonId(id))
  eq(await admin('GET', `mine/${t.uid}/lessons`), { [id]: true })
  const stored = await readLesson(t.db, id)
  assert.ok(Math.abs(stored.created - Date.now()) < 10e3)
  eq(stored, { id, s: 'sabcdefg', no: 6, u: 'Ⅰ. 가|3. 나', title: '한국사2. 대한민국 임시 정부가 수립되다', topic: '임시 정부', notice: '교과서', mats: design.mats, classes: { [c8]: { at: AT }, [c9]: { at: AT + 86400e3 } }, created: stored.created })

  // 새 기기: 목록으로 찾는다. 번호순
  const device = client(t.uid)
  const list = collect(watchLessons, device, t.uid)
  await until(() => list.length === 1 && list[0].length === 1, '새 기기의 차시 목록')
  eq(list[0][0], stored)
  const first = await saveLesson(t.db, t.uid, { no: 1, title: '첫 시간' })
  await until(() => list.at(-1).length === 2, '차시 둘')
  eq(list.at(-1).map((lesson) => lesson.id), [first, id])

  // 남의 것
  eq([await readLesson(other.db, id), await readLesson(x.db, id), await readLesson(t.db, 'lnothere')], [null, null, null])
  await assert.rejects(saveLesson(t.db, t.uid, { no: 2, title: '가', classes: { [theirs]: { at: AT } } }), (error) => error.code === 'denied' && /내 반/.test(error.message))
  await assert.rejects(saveLesson(other.db, other.uid, { ...design, id }), { code: 'bad-code' }) // 남의 차시는 읽히지 않는다 = 없는 차시
  await assert.rejects(saveLesson(x.db, x.uid, { no: 1, title: '가' }), { code: 'not-teacher' })
  await assert.rejects(deleteLesson(other.db, other.uid, id), { code: 'denied' })
  for (const bad of [{ no: 0, title: '가' }, { no: 1, title: '' }, { no: 1, title: '가', topic: '가'.repeat(201) }, { no: 1, title: '가', mats: { x: '{}' } }, { no: 1, title: '가', classes: { [c8]: {} } }, { no: 1, title: '가', s: 'nope' }]) {
    await assert.rejects(saveLesson(t.db, t.uid, bad), { code: 'bad-input' }, JSON.stringify(bad).slice(0, 40))
  }

  // 입장한 뒤 설계 화면(입장 전에 읽은 값)으로 고쳐 저장해도 방 연결·종료 표시는 서버 것이 남는다. 빼 버린 반은 배정에서 빠진다
  const { room } = await enterLesson(t.db, t.uid, id, c8)
  await endLesson(t.db, c8, room)
  await saveLesson(t.db, t.uid, { ...stored, title: '고친 수업명', classes: { [c8]: { at: AT + 60e3 } } })
  const edited = await readLesson(t.db, id)
  eq([edited.title, edited.created, edited.classes], ['고친 수업명', stored.created, { [c8]: { at: AT + 60e3, room, done: true } }])

  await deleteLesson(t.db, t.uid, id)
  await until(() => list.at(-1).length === 1, '지운 차시가 목록에서 빠짐')
  eq([await admin('GET', `lessons/${id}`), await admin('GET', `mine/${t.uid}/lessons/${id}`)], [null, null])
  eq((await admin('GET', `rooms/${room}`)).lesson, id, '이미 수업한 방은 남는다')
  await deleteLesson(t.db, t.uid, id) // 이미 지워진 차시는 조용히 넘어간다
  // 차시가 지워진 방도 이어서 열고 끝낼 수 있다(종료 표시는 쓰지 않는다)
  eq(await openLesson(t.db, t.uid, c8, room), { room, opened: true })
  await endLesson(t.db, c8, room)
  eq([await admin('GET', `now/${c8}`), await admin('GET', `lessons/${id}`)], [null, null])
  eq(list.errors, [])
})

test('[수업 입장] → 대기 화면 → [수업 시작] → [수업 끝내기] → 다시 입장하면 이어서', async () => {
  const t = await teacher('t')
  const other = await teacher('t2')
  const cls = await seedClass(t.uid)
  const id = await saveLesson(t.db, t.uid, { no: 6, title: '한국사2. 3·1 운동이 일어나다', topic: '3·1 운동', notice: '모둠 활동', mats: { m2: PDF, m3: YOUTUBE }, classes: { [cls]: { at: AT } } })
  await assert.rejects(enterLesson(t.db, t.uid, id, await seedClass(t.uid)), { code: 'bad-input' }, '배정하지 않은 반')
  await assert.rejects(enterLesson(other.db, other.uid, id, cls), { code: 'bad-code' }, '남의 차시')
  await assert.rejects(enterLesson(t.db, t.uid, 'nope', cls), { code: 'bad-code' })

  const entered = await enterLesson(t.db, t.uid, id, cls)
  const room = entered.room
  eq(entered, { room, resumed: false, opened: true })
  eq((await admin('GET', `rooms/${room}`)).lesson, id)
  eq((await admin('GET', `now/${cls}`)).room, room)
  eq(await admin('GET', `meta/${room}/mats`), { m2: PDF, m3: YOUTUBE }, '설계의 자료를 그대로(화이트보드 m1을 더하지 않는다)')
  eq(JSON.parse(await admin('GET', `meta/${room}/info`)), { t: '한국사2. 3·1 운동이 일어나다', no: 6, topic: '3·1 운동', notice: '모둠 활동', at: AT })
  const live = await admin('GET', `live/${room}`)
  eq([live.started, live.follow, live.allowInk, live.until > Date.now()], [false, true, true, true])
  eq(await admin('GET', `lessons/${id}/classes/${cls}`), { at: AT, room })

  // 학생: 대기 화면을 보고, 선생님이 시작하면 저절로 바뀐다
  const a = person('a')
  await seedStudent(cls, a.uid, 'u10801')
  const waiting = collect(watchWaiting, a.db, room)
  await until(() => waiting.length === 1, '학생의 대기 화면')
  eq(waiting[0], { started: false, info: { title: '한국사2. 3·1 운동이 일어나다', no: 6, topic: '3·1 운동', notice: '모둠 활동', at: AT } })
  await assert.rejects(startLesson(other.db, room), { code: 'denied' })
  await assert.rejects(startLesson(t.db, 'nope'), { code: 'bad-code' })
  await startLesson(t.db, room)
  await until(() => waiting.at(-1).started === true, '수업 시작이 학생에게')

  // 열려 있는 동안 다시 입장 = 같은 방
  eq(await enterLesson(t.db, t.uid, id, cls), { room, resumed: true, opened: true })
  // 끝내기 → 종료 표시. 다시 입장하면 같은 방을 이어서 열고(시작한 수업은 바로 판서) 종료 표시를 지운다
  await endLesson(t.db, cls, room)
  await until(() => waiting.errors.length === 1, '수업이 끝나면 학생의 듣개가 끊긴다')
  eq(await admin('GET', `lessons/${id}/classes/${cls}`), { at: AT, room, done: true })
  eq(await enterLesson(t.db, t.uid, id, cls), { room, resumed: true, opened: true })
  eq([await admin('GET', `lessons/${id}/classes/${cls}`), await admin('GET', `live/${room}/started`), (await admin('GET', `now/${cls}`)).room], [{ at: AT, room }, true, room])

  // 그 반에 다른 수업(빈 수업)이 열려 있으면 아무것도 하지 않고 그 방을 알려 준다
  await endLesson(t.db, cls, room)
  const blank = await openLesson(t.db, t.uid, cls)
  const rooms = Object.keys(await admin('GET', `mine/${t.uid}/rooms`)).length
  eq(await enterLesson(t.db, t.uid, id, cls), { room: blank.room, resumed: false, opened: false })
  eq(Object.keys(await admin('GET', `mine/${t.uid}/rooms`)).length, rooms, '빈 방을 만들지 않는다')
  eq([await admin('GET', `live/${blank.room}/started`), await admin('GET', `meta/${blank.room}/info`), (await admin('GET', `rooms/${blank.room}`)).lesson], [null, null, undefined], '빈 수업은 대기 화면이 없다')
  await endLesson(t.db, cls, blank.room)

  // 자료 없는 설계는 화이트보드 m1로 연다
  const bare = await saveLesson(t.db, t.uid, { no: 7, title: '자료 없음', classes: { [cls]: { at: AT } } })
  const opened = await enterLesson(t.db, t.uid, bare, cls)
  eq(await admin('GET', `meta/${opened.room}/mats`), { m1: WHITEBOARD })
  await endLesson(t.db, cls, opened.room)
  eq(waiting.errors.length, 1)
})

test('방 지우기는 배정의 room만, 반 지우기는 그 반의 배정을 지운다. 다른 반의 배정은 그대로', async () => {
  const t = await teacher('t')
  const [c8, c9] = [await seedClass(t.uid, { o: 8 }), await seedClass(t.uid, { p: '109', o: 9 })]
  const one = await saveLesson(t.db, t.uid, { no: 1, title: '하나', classes: { [c8]: { at: AT }, [c9]: { at: AT } } })
  const two = await saveLesson(t.db, t.uid, { no: 2, title: '둘', classes: { [c8]: { at: AT + 60e3 } } })
  const { room } = await enterLesson(t.db, t.uid, one, c8)
  await endLesson(t.db, c8, room)
  await deleteRoom(t.db, t.uid, room)
  eq(await admin('GET', `lessons/${one}/classes/${c8}`), { at: AT, done: true }, '방 지우기: room만 지우고 배정과 종료 표시는 남는다')
  const again = await enterLesson(t.db, t.uid, one, c8)
  assert.notEqual(again.room, room)
  eq([again.resumed, await admin('GET', `lessons/${one}/classes/${c8}`)], [false, { at: AT, room: again.room }], '방이 없으면 새 방, 종료 표시는 지운다')
  // 열려 있는 수업의 방을 지워도 같다 (열린 수업 표시도 함께 지운다)
  await deleteRoom(t.db, t.uid, again.room)
  eq([await admin('GET', `now/${c8}`), await admin('GET', `lessons/${one}/classes/${c8}`)], [null, { at: AT }])

  await enterLesson(t.db, t.uid, two, c8)
  await deleteClass(t.db, t.uid, c8)
  eq(await admin('GET', `lessons/${one}/classes`), { [c9]: { at: AT } })
  eq(await admin('GET', `lessons/${two}/classes`), null)
  eq((await readLesson(t.db, two)).title, '둘', '차시 자체는 남는다')
})

// ── 독립 검토(2026-12)에서 찾은 것들 ─────────────────────────────

test('있는 차시는 칸마다 저장한다: 그 사이 다른 기기의 입장(방 연결)·끝내기가 지워지지 않고, 지운 반의 배정은 버리고, 지워진 차시는 되살리지 않는다', async () => {
  const t = await teacher('t')
  const [c8, c9] = [await seedClass(t.uid, { o: 8 }), await seedClass(t.uid, { p: '109', o: 9 })]
  const id = await saveLesson(t.db, t.uid, { no: 1, title: '수업', mats: { m1: WHITEBOARD }, classes: { [c8]: { at: AT }, [c9]: { at: AT + 1 } } })
  // 편집 화면이 연 옛 내용(방 연결 없음)으로, 다른 기기가 입장한 뒤에 저장한다
  const stale = await readLesson(t.db, id)
  const tablet = client(t.uid)
  const entered = await enterLesson(tablet, t.uid, id, c8)
  await saveLesson(t.db, t.uid, { ...stale, notice: '고친 공지' })
  const after = await readLesson(t.db, id)
  eq([after.notice, after.classes[c8].room], ['고친 공지', entered.room], '방 연결이 남는다')
  // 반을 지운 뒤에도 옛 화면(그 반 배정이 남은 내용)으로 저장할 수 있고, 그 반의 배정은 버린다
  await deleteClass(t.db, t.uid, c9)
  await saveLesson(t.db, t.uid, { ...stale, classes: { [c8]: { at: AT }, [c9]: { at: AT + 1 } } })
  eq(Object.keys((await readLesson(t.db, id)).classes), [c8])
  // 배정을 뺀 반은 지운다(방 연결과 함께)
  await saveLesson(t.db, t.uid, { ...stale, classes: {} })
  eq((await readLesson(t.db, id)).classes, {})
  // 다른 기기에서 지운 차시: 옛 화면으로 저장하면 되살리지 않고 알린다
  await deleteLesson(t.db, t.uid, id)
  await assert.rejects(saveLesson(t.db, t.uid, { ...stale }), (error) => error.code === 'bad-code')
  eq(await admin('GET', `lessons/${id}`), null)
  // 설계 화면이 미리 만든 키로 처음 저장(create)하면 새로 만든다. 같은 키로 두 번 눌러도 하나다
  const fresh = 'l' + id.slice(1, 4) + 'zzzz'
  await saveLesson(t.db, t.uid, { id: fresh, create: true, no: 2, title: '새 수업' })
  await saveLesson(t.db, t.uid, { id: fresh, create: true, no: 2, title: '새 수업' })
  eq(Object.keys(await admin('GET', `mine/${t.uid}/lessons`)).filter((key) => key === fresh).length, 1)
})
