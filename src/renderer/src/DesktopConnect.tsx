import { useEffect, useRef } from 'react'
import { DESKTOP_GUIDE, type DesktopStatus } from '../../shared/desk'
import { Copy } from './Copy'
import { ConfirmButton } from './ConfirmButton'

type Operation = 'connect' | 'remove' | 'check' | 'stop'
export function DesktopConnect({ value, busy, change }: { value: DesktopStatus; busy: boolean; change: (op: Operation) => void }) {
  const checked = useRef(false)
  useEffect(() => {
    if (!checked.current) { checked.current = true; change('check') }
  }, [])
  const stamp = (time: number) => time ? new Date(time).toLocaleString('ko-KR') : '아직 없음'
  return <div className="desk-connect">
    <div className="desk-line"><h2>ChatGPT 데스크톱</h2>
      {value.enabled && <button className="button" disabled={busy} onClick={() => change('stop')}>연결 끄기</button>}
    </div>
    <section>
      <h3>이 Mac에 연결</h3>
      <p>ChatGPT 앱　{value.running ? '실행 중' : value.installed ? '설치됨' : '실행 여부 미확인'}<br />
        MCP 등록　{value.registered ? '등록됨' : '미확인'}　·　WWG 수신　{value.enabled ? '켜짐' : '꺼짐'}<br />
        클라이언트 요청　{stamp(value.lastContact)}<br />대화 수신 확인　{stamp(value.lastPoll)}</p>
      <p>연결하면 ChatGPT 앱과 Codex가 공유하는 MCP 설정에 wwg_desktop을 추가합니다. 연결된 클라이언트는 프로젝트 이름과 역할, 이 연결의 작업과 결과를 공유합니다. 새 CLI 작업, 추가 지시, 취소는 WWG에서 확인합니다.</p>
      <div className="desk-line">
        {(!value.enabled || !value.registered) && <button className="button button-primary" disabled={busy} onClick={() => change('connect')}>이 Mac에 연결</button>}
        <button className="button" disabled={busy} onClick={() => change('check')}>상태 확인</button>
        {value.registered && <ConfirmButton label="WWG의 MCP 등록 해제" onConfirm={() => { if (!busy) change('remove') }}>등록 해제</ConfirmButton>}
      </div>
      {value.issue && <p role="alert" className="desk-error">{value.issue}</p>}
    </section>
    <section><h3>ChatGPT에서 WWG에 맡기기</h3>
      <p>ChatGPT의 설정 → MCP 서버에서 wwg_desktop을 확인하고 필요하면 서버를 재시작하세요. 로컬 도구를 사용할 수 있는 대화에서 다음과 같이 요청하세요.</p>
      <Copy label="작업 요청 예시 복사" text={() => 'wwg_desktop의 list_targets로 프로젝트와 역할을 보여 줘. 내가 선택한 프로젝트에만 dispatch_tasks로 역할별 작업을 맡기고, get_batch_status로 결과를 모아 줘. 승인 대기는 WWG에서 처리할게.'} />
    </section>
    <section><h3>WWG에서 ChatGPT에 보내기</h3>
      <p>ChatGPT에서 아래 안내문으로 수신을 시작하고, WWG의 새 세션에서 ‘ChatGPT 앱’을 고르세요. 대화가 수신 도구를 실행하는 동안만 작업을 가져옵니다. 연결을 끄면 대기 중인 작업은 보관됩니다.</p>
      <Copy text={() => 'wwg_desktop 도구만 사용하세요.\n' + DESKTOP_GUIDE} label="수신 안내문 복사" />
    </section>
  </div>
}
