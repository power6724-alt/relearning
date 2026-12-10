import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import CheckPage from './pages/CheckPage.jsx'
import HomePage from './pages/HomePage.jsx'
import NotFoundPage from './pages/NotFoundPage.jsx'

// 판서 화면은 덩치가 커서 그 주소로 들어갈 때만 내려받는다.
const BoardPage = lazy(() => import('./pages/board/BoardPage.jsx'))
// 선생님 화면과 수업 화면(로그인·실시간 DB 부품을 쓴다)도 그 주소로 들어갈 때만 내려받는다. 판서 연습(/board)은 이 부품들을 불러오지 않는다.
const TeacherPage = lazy(() => import('./pages/teacher/TeacherPage.jsx'))
const ClassPage = lazy(() => import('./pages/teacher/ClassPage.jsx'))
const LessonsPage = lazy(() => import('./pages/teacher/LessonsPage.jsx'))
const LessonEditor = lazy(() => import('./pages/teacher/LessonEditor.jsx'))
const OldYearsPage = lazy(() => import('./pages/teacher/OldYearsPage.jsx'))
const SettingsPage = lazy(() => import('./pages/teacher/SettingsPage.jsx'))
const LiveRoom = lazy(() => import('./pages/live/LiveRoom.jsx'))
// TV 화면 (21.2): 선생님 노트북을 TV에 연결해 수업을 크게 따라 보는 보기 전용 화면
const TvRoom = lazy(() => import('./pages/live/TvRoom.jsx'))
// 반의 클래스보드와 수업 하나의 보드(지난 수업 복습). 필기 열람 창은 그 안에서 필요할 때 따로 내려받는다
const TeacherBoardPage = lazy(() => import('./pages/review/TeacherBoardPage.jsx'))
// 학생·게스트 입장 화면. 수업 화면(판서)은 이 안에서 필요할 때 따로 내려받는다
const JoinPage = lazy(() => import('./pages/entry/JoinPage.jsx'))
const EntryPage = lazy(() => import('./pages/entry/EntryPage.jsx'))
const GuestPage = lazy(() => import('./pages/entry/GuestPage.jsx'))

const later = (element, text = '화면을 준비하는 중…') => <Suspense fallback={<p style={{ padding: 24 }}>{text}</p>}>{element}</Suspense>

// 화면 주소(라우팅) 목록. 새 화면을 만들면 여기에 한 줄씩 추가한다.
// 바깥의 ErrorBoundary: 어느 화면에서 오류가 나도 하얀 화면 대신 [새로고침]을 보여 준다.
export default function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/check" element={<CheckPage />} />
        <Route path="/board" element={later(<BoardPage />, '판서 화면을 준비하는 중…')} />
        {/* 선생님: /t (로그인, 내 반) · /t/class/반 (차시 목록, 명단, 지난 수업) · /t/lessons (수업 목록) · /t/lesson/new, /t/lesson/차시 (수업 설계)
            · /t/settings (교시·시간표·과목) · /t/old (지난 학년도) · /t/class/반/board (클래스보드), /t/class/반/board/방 (수업 하나의 보드) · /t/방 (수업의 선생님 화면) · /t/방/tv (TV 화면) */}
        <Route path="/t" element={later(<TeacherPage />)} />
        <Route path="/t/class/:classId" element={later(<ClassPage />)} />
        <Route path="/t/class/:classId/board" element={later(<TeacherBoardPage />)} />
        <Route path="/t/class/:classId/board/:room" element={later(<TeacherBoardPage />)} />
        <Route path="/t/lessons" element={later(<LessonsPage />)} />
        <Route path="/t/lesson/new" element={later(<LessonEditor />)} />
        <Route path="/t/lesson/:id" element={later(<LessonEditor />)} />
        <Route path="/t/settings" element={later(<SettingsPage />)} />
        <Route path="/t/old" element={later(<OldYearsPage />)} />
        <Route path="/t/:room/tv" element={later(<TvRoom />, 'TV 화면을 여는 중…')} />
        <Route path="/t/:room" element={later(<LiveRoom role="teacher" />, '수업에 들어가는 중…')} />
        {/* 학생: /j/입장코드 (반 고르기) → /c/반 (닫힌 화면 · 입장 · 핀 정하기 · 수업) · 게스트: /g/방?k=열쇠 */}
        <Route path="/j/:code" element={later(<JoinPage />)} />
        <Route path="/c/:classId" element={later(<EntryPage />)} />
        <Route path="/g/:room" element={later(<GuestPage />)} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </ErrorBoundary>
  )
}
