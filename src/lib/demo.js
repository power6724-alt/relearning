// 체험판: Firebase 값 없이 만든 리러닝 (예: 도름스에 거는 "써 보기" 주소).
// 판서 연습만 되므로, 첫 화면에서 선생님 로그인 대신 "내 리러닝 만들기" 안내를 보여 준다.
// 개발 서버에서는 체험판이 되지 않는다(시험이 평소 화면을 본다).
const env = import.meta.env ?? {}
export const DEMO = !env.DEV && !String(env.VITE_FIREBASE_DATABASE_URL ?? '').trim()
