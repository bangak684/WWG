import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { applyLook } from './applyLook'
import './styles.css'

applyLook(window.wwg.look) // 첫 화면부터 고른 테마로 그린다

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
