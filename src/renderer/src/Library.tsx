import type { LibraryItem } from '../../shared/types'
import { ConfirmButton } from './ConfirmButton'

const KIND: Record<LibraryItem['kind'], string> = { skill: '스킬', plugin: '플러그인' }

// 설치한 스킬·플러그인. 에이전트에게는 여기 보이는 요약만 가고, 본문은 에이전트가 필요할 때 불러온다
export function Library({ items, onInstall, onRemove }: { items: LibraryItem[]; onInstall: () => void; onRemove: (name: string) => void }) {
  return (
    <>
      <p className="none">설치하면 에이전트가 요약만 기억하고, 필요할 때 본문을 불러옵니다.</p>
      <ul className="provider-list">
        {items.map((item) => {
          const detail = [item.summary, item.whenToUse && `쓸 때: ${item.whenToUse}`, item.items.length > 0 && `항목 ${item.items.length}개: ${item.items.map((i) => i.name).join(', ')}`].filter(Boolean).join('\n')
          return (
            <li key={item.name} title={detail}>
              <span className="provider-name">{item.name}</span>
              <span className="provider-kind">{KIND[item.kind]}{item.summary ? ` · ${item.summary}` : ''}</span>
              <ConfirmButton label={`${item.name} 지우기`} title="WWG에 복사해 둔 것만 지웁니다" onConfirm={() => onRemove(item.name)}>지우기</ConfirmButton>
            </li>
          )
        })}
      </ul>
      <button className="quiet" onClick={onInstall}>+ 스킬·플러그인 설치</button>
    </>
  )
}
