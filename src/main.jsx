import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './styles/global.css' // 공통 스타일을 먼저 불러와야 화면별 스타일이 이길 수 있다
import App from './App.jsx'

// 새 버전을 올리면 옛 파일 이름이 사라질 수 있다. 열려 있던 화면이 판서 화면 코드를 받으려다 실패하면 한 번만 새로 연다
// (docs/board-design.md 17.10). 방금 새로 열었는데 또 실패하면 되풀이하지 않고, 오류 화면의 [새로고침]에 맡긴다.
const RELOADED_KEY = 'relearning:reloaded'
const RELOAD_GAP_MS = 60 * 1000
window.addEventListener('vite:preloadError', (event) => {
  // 수업 중(판서 화면이 떠 있다)이거나 인터넷이 끊겨 있으면 새로 열지 않는다. 판서 화면도 PDF 기능을 나중에 따로 내려받는데,
  // 와이파이가 잠깐 끊겨 그것이 실패했다고 새로 열면 열어 둔 PDF와 아직 보내지 못한 필기가 사라지고, 끊겨 있으면 브라우저의 오류 화면만 남는다.
  // 그때는 기능을 부른 쪽이 스스로 알린다("PDF 기능을 불러오지 못했어요")
  if (navigator.onLine === false || document.querySelector('[data-board-root]')) return
  try {
    const last = Number(window.sessionStorage.getItem(RELOADED_KEY)) || 0
    if (Date.now() - last < RELOAD_GAP_MS) return
    window.sessionStorage.setItem(RELOADED_KEY, String(Date.now()))
  } catch {
    return // 표시를 남길 수 없으면 끝없이 새로 열 수 있으므로 하지 않는다
  }
  event.preventDefault() // 곧 새로 열리므로 오류 화면을 띄우지 않는다
  window.location.reload()
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
