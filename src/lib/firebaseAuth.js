// 로그인 모듈 (docs/board-design.md 17.2, 17.8).
// 교사는 구글 로그인, 학생·게스트는 익명 로그인(이름·이메일 없이 브라우저마다 정해지는 번호)을 쓴다.
// 한 브라우저에는 로그인이 하나뿐이다. 구글로 로그인해 있으면 학생 주소에서도 그 번호를 쓴다.
//
// 로그인 부품은 덩치가 있어서, 로그인이 필요한 화면에서만 불러오도록 firebase.js와 따로 둔다.
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  browserSessionPersistence,
  connectAuthEmulator,
  deleteUser,
  getAuth,
  onAuthStateChanged,
  setPersistence,
  signInAnonymously,
  signInWithCredential,
  signInWithPopup,
  signOut,
} from 'firebase/auth'
import { EMULATOR, firebaseApp, firebaseInitError, missingConfig, usingEmulator } from './firebase.js'

const OFFLINE_MESSAGE = '인터넷에 연결되어 있지 않아요. 연결을 확인하고 다시 시도해 주세요.'

let auth = null // 한 번만 만든다
let state // undefined: 아직 모름 / null: 로그인 없음 / { uid, anonymous, name, email }
let known = null // 처음 상태가 정해지면 풀리는 약속
let pending = null // 진행 중인 익명 로그인
let sessionOnly = false // 이 화면에서 "창을 닫으면 로그아웃"으로 바꿔 두었는가
let reloading = false
const watchers = new Set()

const shape = (user) => ({ uid: user.uid, anonymous: user.isAnonymous === true, name: user.displayName ?? '', email: user.email ?? '' })

// 화면을 새로 연다 (여러 곳에서 불러도 한 번만)
function reload() {
  if (reloading) return
  reloading = true
  globalThis.location?.reload()
}

// 로그인 부품을 준비하고 로그인 상태를 듣기 시작한다. 설정이 없으면 null
function start() {
  if (auth || !firebaseApp) return auth
  auth = getAuth(firebaseApp)
  if (usingEmulator) connectAuthEmulator(auth, `http://${EMULATOR.host}:${EMULATOR.authPort}`, { disableWarnings: true })
  let settle = null
  known = new Promise((resolve) => {
    settle = resolve
  })
  const onUser = (user) => {
    const next = user ? shape(user) : null
    if (state === undefined || state === null) {
      // 처음 상태가 정해졌거나, 로그인이 없다가 생겼다(구글 로그인 버튼, 익명 로그인)
      const first = state === undefined
      state = next
      if (first) settle()
      if (first || next) for (const call of [...watchers]) call(next)
      return
    }
    if (next && next.uid === state.uid) return
    // 로그인한 사람이 달라졌거나 없어졌다(다른 탭에서 로그아웃·로그인, 두 탭이 동시에 익명 계정을 만든 경우).
    // 이 화면이 들고 있던 번호로는 읽기·쓰기가 모두 거절되므로, 화면을 새로 열어 남은 로그인으로 다시 만든다
    reload()
  }
  // 저장해 둔 로그인이 있는지는 첫 알림이 와야 안다. 듣기는 그만두지 않는다
  onAuthStateChanged(auth, onUser, () => onUser(null))
  return auth
}

// 개발 서버 + 에뮬레이터에서만: 주소의 as=이름 (자동 시험용 구글 계정). 배포본에서는 usingEmulator가 늘 거짓이다
function emulatorName() {
  if (!usingEmulator) return null
  const name = new URLSearchParams(globalThis.location?.search ?? '').get('as')
  return name && /^[A-Za-z0-9_-]{1,40}$/.test(name) ? name : null
}

// 카카오톡·네이버 같은 앱 속 브라우저인가. 구글은 이런 곳에서의 로그인을 받아 주지 않는다
const inAppBrowser = () => /KAKAOTALK|NAVER\(inapp|DaumApps|Instagram|FBAN|FBAV|FB_IAB|Line\/|BAND\/|; wv\)/i.test(globalThis.navigator?.userAgent ?? '')

const fail = (code, message, cause) => Object.assign(new Error(message, { cause }), { code, friendly: true })

// 설정이 없어서 로그인 부품을 만들지 못했을 때
function noConfig(kind) {
  if (kind !== 'google') return fail('no-config', '앱 설정이 아직 끝나지 않았어요. 선생님께 알려 주세요.')
  const why = missingConfig.length ? 'Firebase 설정(.env.local)이 없어요.' : `Firebase에 연결하지 못했어요. (${firebaseInitError?.message ?? '알 수 없는 오류'})`
  return fail('no-config', `${why} 설치 안내서(docs/install.md)를 확인해 주세요.`)
}

// SDK의 오류를 보여 줄 수 있는 말로 바꾼다. kind 'google': 교사가 보는 말(콘솔 안내를 넣어도 된다) / 'anonymous': 학생도 보는 말
function friendly(error, kind) {
  if (error?.friendly) return error
  const code = String(error?.code ?? '')
  const google = kind === 'google'
  let message = google ? '로그인하지 못했어요. 잠시 뒤 다시 시도해 주세요.' : '들어갈 준비를 하지 못했어요. 잠시 뒤 다시 시도해 주세요.'
  switch (code) {
    case 'auth/network-request-failed':
    case 'auth/timeout':
      message = OFFLINE_MESSAGE
      break
    case 'auth/popup-blocked':
      message = "로그인 창이 막혔어요. 주소 줄에 나오는 '팝업 차단됨' 표시를 눌러 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요."
      break
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      message = '로그인 창이 닫혔어요. 다시 눌러서 계정을 골라 주세요.'
      break
    case 'auth/unauthorized-domain':
      message = /^(\d{1,3}\.){3}\d{1,3}$|:/.test(globalThis.location?.hostname ?? '')
        ? '숫자로 된 주소(192.168…)에서는 구글 로그인을 할 수 없어요. 배포한 주소로 열어 주세요.'
        : `이 주소(${globalThis.location?.hostname ?? ''})에서는 구글 로그인이 허용되어 있지 않아요. Firebase 콘솔 → Authentication → 설정 → 승인된 도메인에 이 주소를 더해 주세요. (설치 안내서(docs/install.md))`
      break
    case 'auth/operation-not-allowed':
    case 'auth/admin-restricted-operation':
    case 'auth/configuration-not-found':
      message = google
        ? "구글 로그인이 아직 켜져 있지 않아요. Firebase 콘솔 → Authentication → 로그인 방법에서 'Google'을 켜 주세요. (설치 안내서(docs/install.md))"
        : '아직 들어올 수 없게 되어 있어요. 선생님께 알려 주세요.'
      break
    case 'auth/auth-domain-config-required':
      message = '로그인 설정값(VITE_FIREBASE_AUTH_DOMAIN)이 비어 있어요. 설치 안내서(docs/install.md)를 확인해 주세요.'
      break
    case 'in-app-browser':
    case 'auth/operation-not-supported-in-this-environment':
      message = '이 앱 안의 브라우저에서는 구글 로그인이 되지 않아요. 크롬이나 삼성 인터넷에서 열어 주세요.'
      break
    case 'auth/web-storage-unsupported':
      message = '이 브라우저에는 로그인 정보를 넣어 둘 수 없어요. 크롬이나 삼성 인터넷의 보통 창에서 열어 주세요.'
      break
    case 'auth/too-many-requests':
      message = '지금은 요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요.'
      break
    case 'auth/user-disabled':
      message = '이 계정은 쓸 수 없게 되어 있어요.'
      break
  }
  return fail(code || 'failed', message, error)
}

/**
 * 로그인한 사람을 계속 듣는다. 처음 상태가 정해진 뒤부터 알린다(그 전에는 부르지 않는다).
 * 알림은 "없음 → 있음"일 때만 다시 온다. 로그인한 사람이 달라지거나 없어지면 이 모듈이 화면을 새로 연다.
 * @param {(user: { uid: string, anonymous: boolean, name: string, email: string } | null) => void} fn
 *   anonymous: 익명 로그인(학생·게스트)인가. 교사 화면은 null과 익명을 "로그인 전"으로 본다. 첫 알림은 늘 이 함수가 돌아간 뒤에 온다
 * @returns {() => void} 해제
 */
export function watchUser(fn) {
  let active = true
  const call = (user) => {
    if (active) fn(user)
  }
  watchers.add(call)
  // 설정이 없으면 로그인도 없다. 이미 아는 상태는 바로 다음 차례에 알린다
  if (!start()) Promise.resolve().then(() => call(null))
  else if (state !== undefined) Promise.resolve().then(() => call(state))
  return () => {
    active = false
    watchers.delete(call)
  }
}

/**
 * 내 번호(uid)를 돌려준다. 지금 로그인이 없을 때만 익명으로 로그인한다(구글로 로그인해 있으면 그 번호).
 * 학생·게스트 주소와 기기 점검에서만 부른다. 교사 주소(/t…)는 부르지 않는다(익명 계정을 만들지 않는다).
 * @returns {Promise<string>} uid. 실패하면 보여 줄 수 있는 우리말 message와 code를 가진 Error로 거절한다
 */
export function ensureSignedIn() {
  if (!start()) return Promise.reject(noConfig('anonymous'))
  if (state) return Promise.resolve(state.uid)
  if (!pending) {
    // 여러 번 불러도 한 번만 로그인한다
    pending = known
      .then(() => (state ? state.uid : signInAnonymously(auth).then((cred) => cred.user.uid)))
      .catch((error) => {
        pending = null // 다음에 다시 시도할 수 있게
        throw friendly(error, 'anonymous')
      })
  }
  return pending
}

/**
 * 구글 계정으로 로그인한다(팝업). 교사 화면의 [구글로 로그인]이 부른다.
 * 익명으로 들어와 있던 브라우저라면 로그인한 사람이 바뀌므로 화면이 새로 열린다.
 * @param {{ temporary?: boolean }} [options] temporary: 내 기기가 아니다 → 창을 닫으면 로그아웃된다
 * @returns {Promise<{ uid: string, anonymous: boolean, name: string, email: string }>}
 *   실패하면 보여 줄 수 있는 우리말 message와 code를 가진 Error로 거절한다
 */
export async function signInWithGoogle({ temporary = false } = {}) {
  if (!start()) throw noConfig('google')
  try {
    const testName = emulatorName()
    if (!testName && inAppBrowser()) throw Object.assign(new Error('in-app browser'), { code: 'in-app-browser' })
    if (temporary) {
      await setPersistence(auth, browserSessionPersistence)
      sessionOnly = true
    } else if (sessionOnly) {
      await setPersistence(auth, browserLocalPersistence)
      sessionOnly = false
    }
    if (testName) {
      // 에뮬레이터의 시험용 구글 계정: 팝업 없이 들어간다 (자동 시험용)
      const token = JSON.stringify({ sub: testName, email: `${testName}@example.com`, email_verified: true })
      return shape((await signInWithCredential(auth, GoogleAuthProvider.credential(token))).user)
    }
    const provider = new GoogleAuthProvider()
    provider.setCustomParameters({ prompt: 'select_account' }) // 같이 쓰는 기기에서 남의 계정으로 바로 들어가지 않게, 늘 계정을 고르게 한다
    return shape((await signInWithPopup(auth, provider)).user)
  } catch (error) {
    throw friendly(error, 'google')
  }
}

/**
 * 로그아웃하고 화면을 새로 연다.
 * @param {{ forget?: boolean }} [options] forget: 그 계정을 서버의 로그인 목록에서도 지운다(등록되지 않은 사람의 구글 정보를 남기지 않는다)
 * @returns {Promise<void>}
 */
export async function signOutTeacher({ forget = false } = {}) {
  if (start()) {
    try {
      const user = auth.currentUser
      // 지우지 못하면(끊김, 로그인한 지 오래됨) 로그아웃만 한다
      if (forget && user) await deleteUser(user).catch(() => signOut(auth))
      else await signOut(auth)
    } catch (error) {
      console.warn('[로그인] 로그아웃하지 못했어요:', error)
    }
  }
  reload()
}
