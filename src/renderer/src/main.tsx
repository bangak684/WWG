import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { restoreDrafts } from './draftShelf'
import { App } from './App'
import { Recover } from './Recover'
import { applyLook } from './applyLook'
import './styles.css'
import './workspace.css'
import './pictures.css'
import './desk.css'

applyLook(window.wwg.look) // 첫 화면부터 고른 테마로 그린다

const root = createRoot(document.getElementById('root')!)
const waiting = window.setTimeout(() => root.render(
  <main className="restore-status" role="status">
    <h1>WWG</h1>
    <p>저장한 초안을 여는 중입니다.</p>
    <p>macOS 키체인 창이 표시되면 요청한 앱이 WWG인지 확인해 주세요.</p>
  </main>
), 650)

void restoreDrafts().then(() => {
  clearTimeout(waiting)
  root.render(
    <StrictMode>
      <Recover>
        <App />
      </Recover>
    </StrictMode>
  )
})
