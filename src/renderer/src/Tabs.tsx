import { useLayoutEffect, useRef } from 'react'
import type { SessionActivity } from './sessionActivity'
import { Glyph } from './Mark'
import { StateDot } from './SessionList'
import { titleOf, workspaceOf, type AppState } from './store'
import { folderName } from './workspace'

export function Tabs({ state, activity, keys, onSelect, onHome, onHide }: {
  state: AppState; activity?: SessionActivity; keys: string[]; onSelect: (key: string) => void; onHome: () => void; onHide: (key: string) => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = strip.current
    if (!el) return
    const reveal = () => el.querySelector('[aria-current="page"]')?.parentElement?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(el)
    return () => observer.disconnect()
  }, [state.selected, keys])
  return (
    <nav className="session-tabs" aria-label="열린 세션">
      <button className="tab-home" aria-label="작업 공간" title="작업 공간 (⌘L)" onClick={onHome}>
        <Glyph name="home" size={14} />
      </button>
      <div className="tab-strip" ref={strip}>
        {keys.map((key) => {
          const view = state.views[key]
          if (!view) return null
          const title = titleOf(state, view)
          const folder = folderName(workspaceOf(view))
          return (
            <div className="session-tab" key={key}>
              <button aria-current={key === state.selected ? 'page' : undefined} title={folder + ' · ' + title} onClick={() => onSelect(key)}>
                <StateDot state={activity?.state(view) ?? view.state} />
                <span className="row-title">{title === '새 세션' ? folder + ' · ' + view.agent : title}</span>
                {state.unread[key] && <span className="unread" aria-label="새 결과" />}
              </button>
              <button className="tab-close" aria-label={title + ' 탭 숨기기'} title="탭만 숨기기 · 실행 중인 작업과 초안은 유지됩니다" onClick={() => onHide(key)}>
                <Glyph name="close" size={11} />
              </button>
            </div>
          )
        })}
      </div>
    </nav>
  )
}
