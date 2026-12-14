import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { applyLook } from './applyLook'
import './styles.css'

applyLook(window.wwg.look) // 첫 화면부터 고른 테마로 그린다

// 화면을 그리다 오류가 나도 빈 창으로 남지 않게 한다. 세션은 메인 프로세스에 있어서 다시 불러와도 이어진다
class Recover extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null }
  static getDerivedStateFromError(err: unknown) {
    return { error: String(err instanceof Error ? err.message : err) }
  }
  render() {
    if (this.state.error === null) return this.props.children
    return (
      <div className="empty" role="alert">
        <h1>화면을 그리다 문제가 생겼습니다</h1>
        <p>{this.state.error}</p>
        <button className="button button-primary" onClick={() => location.reload()}>화면 다시 불러오기</button>
      </div>
    )
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Recover>
      <App />
    </Recover>
  </StrictMode>,
)
