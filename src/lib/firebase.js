// Firebase 연결 준비.
// 설정값은 .env.local 파일(VITE_FIREBASE_...)에서 읽는다. 이 파일은 git에 올리지 않는다.
// 설정이 비었거나 잘못돼도 앱 전체가 멈추지 않게, 실패하면 db를 null로 두고 이유를 남긴다.
import { initializeApp } from 'firebase/app'
import { connectDatabaseEmulator, getDatabase } from 'firebase/database'

const env = import.meta.env

// 개발 중 자동 시험용: 주소에 ?emu=1을 붙이면 이 PC 안의 Firebase 에뮬레이터(시험 서버)에 붙는다.
// 개발 서버(npm run dev)에서만 된다. 한 번 붙이면 그 탭에서는 계속 에뮬레이터를 쓴다(?emu=0으로 푼다).
// 에뮬레이터 켜기: npm run emulators
function wantsEmulator() {
  if (!env.DEV || typeof window === 'undefined') return false
  try {
    const flag = new URLSearchParams(window.location.search).get('emu')
    if (flag === '1') window.sessionStorage.setItem('relearning:emu', '1')
    if (flag === '0') window.sessionStorage.removeItem('relearning:emu')
    return window.sessionStorage.getItem('relearning:emu') === '1'
  } catch {
    return false
  }
}

/** 에뮬레이터(이 PC 안의 시험 서버)에 붙어 있는가 */
export const usingEmulator = wantsEmulator()

export const EMULATOR = { host: '127.0.0.1', databasePort: 9000, authPort: 9099, projectId: 'demo-relearning' }

// 콘솔의 firebaseConfig를 손으로 옮겨 적을 때 흔히 딸려 오는 따옴표와 줄 끝 쉼표를 떼어 낸다.
// 예: "abc", → abc
const clean = (value) =>
  value
    ?.trim()
    .replace(/,$/, '')
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2')
    .trim()

const firebaseConfig = usingEmulator
  ? {
      // 에뮬레이터는 진짜 값이 필요 없다. 'demo-'로 시작하는 프로젝트 이름은 실제 서버에 절대 닿지 않는다
      apiKey: 'demo-key',
      projectId: EMULATOR.projectId,
      appId: 'demo-app',
      databaseURL: `http://${EMULATOR.host}:${EMULATOR.databasePort}?ns=${EMULATOR.projectId}-default-rtdb`,
    }
  : {
      apiKey: clean(env.VITE_FIREBASE_API_KEY),
      authDomain: clean(env.VITE_FIREBASE_AUTH_DOMAIN),
      databaseURL: clean(env.VITE_FIREBASE_DATABASE_URL),
      projectId: clean(env.VITE_FIREBASE_PROJECT_ID),
      storageBucket: clean(env.VITE_FIREBASE_STORAGE_BUCKET),
      messagingSenderId: clean(env.VITE_FIREBASE_MESSAGING_SENDER_ID),
      appId: clean(env.VITE_FIREBASE_APP_ID),
    }

// 실시간 DB에 연결하려면 꼭 있어야 하는 값 → .env.local 에서의 이름
const REQUIRED = {
  apiKey: 'VITE_FIREBASE_API_KEY',
  databaseURL: 'VITE_FIREBASE_DATABASE_URL',
  projectId: 'VITE_FIREBASE_PROJECT_ID',
  appId: 'VITE_FIREBASE_APP_ID',
}

/** 비어 있는 필수 설정 이름들 (예: ['VITE_FIREBASE_DATABASE_URL']). 다 있으면 빈 배열. */
export const missingConfig = Object.entries(REQUIRED)
  .filter(([key]) => !firebaseConfig[key])
  .map(([, envName]) => envName)

let firebaseApp = null
let db = null
let firebaseInitError = null

if (missingConfig.length === 0) {
  try {
    firebaseApp = initializeApp(firebaseConfig)
    db = getDatabase(firebaseApp)
    if (usingEmulator) connectDatabaseEmulator(db, EMULATOR.host, EMULATOR.databasePort)
  } catch (error) {
    firebaseInitError = error
    console.error('[Firebase] 연결 준비 실패:', error)
  }
}

export { db, firebaseApp, firebaseInitError }

/** 실시간 DB 주소 (서버 위치 확인용) */
export const databaseURL = firebaseConfig.databaseURL ?? ''
