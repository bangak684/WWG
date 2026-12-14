import { Component, type ReactNode } from 'react'
import { errorText } from './chatLogic'

export class Recover extends Component<{ children: ReactNode; title?: string }, { error: string | null }> {
  state = { error: null as string | null }

  static getDerivedStateFromError(err: unknown) {
    return { error: errorText(err) }
  }

  render() {
    if (this.state.error === null) return this.props.children
    const { title } = this.props
    return (
      <div className="empty" role="alert">
        <h1>{title ?? '화면을 그리다 문제가 생겼습니다'}</h1>
        <p>{this.state.error}</p>
        <button className="button button-primary" onClick={() => title ? this.setState({ error: null }) : location.reload()}>
          {title ? '다시 시도' : '화면 다시 불러오기'}
        </button>
      </div>
    )
  }
}
