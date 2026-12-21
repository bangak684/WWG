import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeskSnapshot } from '../../shared/desk'
import { errorText } from './chatLogic'
import { batchedReads } from './batchedReads'
import type { Notice } from './store'

// 작업 창과 채팅 화면이 같은 스냅샷을 사용한다. 늦게 도착한 조회로 새 답변을 덮지 않는다.
export function useDesk(visible: boolean, notify: (notice: Notice) => void) {
  const [desk, setDesk] = useState<DeskSnapshot>()
  const revision = useRef(0)
  const accept = useCallback((snapshot: DeskSnapshot) => {
    revision.current++
    setDesk(snapshot)
  }, [])
  useEffect(() => {
    const { request, clear } = batchedReads(16,
      async (_key: void) => {
        const token = revision.current
        const snapshot = await window.wwg.desk({ type: 'list' })
        return { token, snapshot }
      },
      ({ token, snapshot }) => { if (token === revision.current) accept(snapshot) },
      (err, retry) => notify({ kind: 'error', text: errorText(err), retry }),
    )
    request()
    const off = window.wwg.onDesk(() => request())
    const timer = visible ? window.setInterval(request, 3500) : undefined
    return () => { revision.current++; clear(); off(); clearInterval(timer) }
  }, [visible, accept, notify])
  return { desk, accept }
}
