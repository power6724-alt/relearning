// 에뮬레이터 시험(tests/rtdb)이 같이 쓰는 도구. 시험 파일이 아니다(시험 건수 0).
// 진짜 Firebase SDK로 이 PC 안의 에뮬레이터에 붙는다. 실행: npm run test:rtdb
import { deleteApp, initializeApp, setLogLevel } from 'firebase/app'
import { connectDatabaseEmulator, getDatabase } from 'firebase/database'

export const HOST = '127.0.0.1'
export const PORT = 9000
export const NS = 'demo-relearning-default-rtdb'

// 거절되는 쓰기를 일부러 많이 보낸다. SDK가 그때마다 콘솔에 경고를 찍지 않게 한다
setLogLevel('silent')

const apps = []
let serial = 0

/** 관리자 권한(규칙을 건너뜀)으로 값을 읽거나 쓴다. 시험 준비용 */
export async function admin(method, path, value) {
  const response = await fetch(`http://${HOST}:${PORT}/${path}.json?ns=${NS}`, {
    method,
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: value === undefined ? undefined : JSON.stringify(value),
  })
  if (!response.ok) throw new Error(`admin ${method} ${path}: ${response.status} ${await response.text()}`)
  return response.json()
}

/** 에뮬레이터가 꺼져 있으면 시험이 끝없이 기다리므로, 먼저 확인하고 알기 쉬운 말로 멈춘다 */
export async function requireEmulator() {
  try {
    await fetch(`http://${HOST}:${PORT}/.json?ns=${NS}&shallow=true`, {
      headers: { Authorization: 'Bearer owner' },
      signal: AbortSignal.timeout(3000),
    })
  } catch {
    console.error('에뮬레이터가 꺼져 있어요. "npm run test:rtdb"로 실행해 주세요.')
    process.exit(1)
  }
}

/**
 * 접속 하나(브라우저 하나에 해당)를 만든다.
 * @param {string | null} uid 로그인한 사람의 번호. null이면 로그인하지 않은 접속
 * @returns {import('firebase/database').Database}
 */
export function client(uid) {
  const app = initializeApp({ projectId: 'demo-relearning', databaseURL: `http://${HOST}:${PORT}?ns=${NS}` }, `c${++serial}`)
  apps.push(app)
  const db = getDatabase(app)
  connectDatabaseEmulator(db, HOST, PORT, uid ? { mockUserToken: { sub: uid } } : undefined)
  return db
}

/** 만든 접속을 모두 닫는다 (닫지 않으면 node가 끝나지 않는다) */
export async function closeAll() {
  await Promise.all(apps.splice(0).map((app) => deleteApp(app)))
}

const ROOM_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'
const ID_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz'
const pick = (chars, n) => Array.from({ length: n }, () => chars[Math.floor(Math.random() * chars.length)]).join('')

/** 시험마다 다른 방 코드 (서로의 데이터를 보지 않게) */
export const roomCode = () => `r${pick(ROOM_CHARS, 7)}`
/** 시험마다 다른 사람 번호 */
export const uidOf = (name) => `${name}-${pick(ROOM_CHARS, 6)}`
/** 선 ID (20글자). 앞 글자가 같으면 n이 큰 것이 뒤에 온다 */
export const ID = (n) => `-TestId${String(n).padStart(4, '0')}${pick(ID_CHARS, 9)}`
/** 규칙을 통과하는 선 글자열 (검은 펜, 굵기 값은 아무거나) */
export const STROKE = (tail = 'AA') => `1p------0-${tail}`
/** 화이트보드 자료 글자열 */
export const WHITEBOARD = '{"k":"w","t":"화이트보드","o":1}'

/**
 * 관리자 권한으로 반이 없는 방(3번 때의 방) 하나를 바로 만든다: 주인, 필기 허용, 함께보기, 12시간 뒤까지, 화이트보드 m1.
 * 새 규칙에서는 주인만 읽을 수 있다. 학생·게스트가 있는 수업은 seedClass + seedLesson으로 만든다.
 * @returns {Promise<string>} 방 코드
 */
export async function seedRoom(ownerUid, extra = {}) {
  const room = roomCode()
  await admin('PUT', `rooms/${room}`, { owner: ownerUid, created: Date.now() })
  await admin('PUT', `live/${room}`, { follow: true, allowInk: true, until: Date.now() + 12 * 3600e3, ...extra })
  await admin('PUT', `meta/${room}/mats/m1`, WHITEBOARD)
  return room
}

/** 시험마다 다른 반 ID */
export const classCode = () => `c${pick(ROOM_CHARS, 7)}`
/** 시험마다 다른 입장 코드 */
export const joinCode = () => `j${pick(ROOM_CHARS, 7)}`

/** 관리자 권한으로 여러 자리를 한 번에 쓴다. updates: { '경로': 값 | null } */
export const adminPatch = (updates) => admin('PATCH', '', updates)

/**
 * 관리자 권한으로 반 하나를 바로 만든다: 주인, 이름, 명단과 핀(주지 않은 학생의 핀은 0000).
 * @returns {Promise<string>} 반 ID
 */
export async function seedClass(ownerUid, { p = '108', o = 8, students = { u10801: '학생01', u10802: '학생02', u10803: '학생03' }, pins = {} } = {}) {
  const id = classCode()
  const updates = { [`classes/${id}`]: { owner: ownerUid, name: `1학년 ${o}반`, p, o }, [`mine/${ownerUid}/classes/${id}`]: true }
  for (const [sid, name] of Object.entries(students)) {
    updates[`rosters/${id}/${sid}`] = name
    updates[`pins/${id}/${sid}`] = pins[sid] ?? '0000'
  }
  await adminPatch(updates)
  return id
}

/**
 * 관리자 권한으로 그 반의 수업(방) 하나를 바로 만든다: 방, 기본값(필기 허용, 함께보기, 12시간 뒤까지, 화이트보드 m1), 열린 수업 표시(now).
 * open: false면 닫힌(지난) 수업으로 만든다. 나머지 값은 live에 덮어쓴다.
 * @returns {Promise<string>} 방 코드
 */
export async function seedLesson(ownerUid, classId, { open = true, ...extra } = {}) {
  const room = roomCode()
  const created = Date.now()
  const updates = {
    [`rooms/${room}`]: { owner: ownerUid, created, class: classId },
    [`mine/${ownerUid}/rooms/${room}`]: { class: classId, created },
    [`live/${room}`]: { follow: true, allowInk: true, until: created + 12 * 3600e3, ...extra },
    [`meta/${room}/mats/m1`]: WHITEBOARD,
  }
  if (open) updates[`now/${classId}`] = { room, at: created }
  await adminPatch(updates)
  return room
}

/** 관리자 권한으로 "들어와 있는 학생"을 만든다: 표(members) + 자리(holder). d: 핀을 바꿔야 하는 표인가, at: 표를 받은 시각 */
export async function seedStudent(classId, uid, sid, { d = false, at = Date.now() } = {}) {
  await adminPatch({ [`members/${classId}/${uid}`]: { sid, at, d }, [`holder/${classId}/${sid}`]: uid })
}

/**
 * 관리자 권한으로 게스트 입장을 켜고 게스트 한 명을 들여보낸다.
 * @returns {Promise<string>} 게스트 열쇠
 */
export async function seedGuest(room, uid, name = '손님', key = 'guestkey2345') {
  await adminPatch({ [`guestkey/${room}`]: key, [`guests/${room}/${uid}`]: { name, k: key } })
  return key
}

/** 다음 매크로태스크까지 기다린다 (마이크로태스크는 모두 지나간다) */
export const tick = () => new Promise((resolve) => setImmediate(resolve))

/** 조건이 참이 될 때까지 기다린다. 너무 오래 걸리면 실패 */
export async function until(check, what = '조건', ms = 5000) {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`기다렸지만 오지 않음: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
