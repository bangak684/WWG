import { useCallback, useEffect, useRef, useState } from 'react'
import { IMAGE, RATIOS, RATIO_NAMES, type GenerationRequest, type ImageStatus, type Ratio } from '../../shared/image-generation'
import { contextLabels } from '../../shared/context-window'
import { tokenSummary } from '../../shared/turn-tokens'
import { MAX_IMAGE_BYTES, IMAGE_LIMIT } from '../../shared/attachments'
import { type DeskFile, type Job } from '../../shared/desk'
import type { RemoteActions } from './remoteSessions'
import type { Draft } from './chatLogic'
import { Glyph } from './Mark'
import { ResultFile } from './RemoteChat'

export function useImageLink(active: boolean) {
  const [link, setLink] = useState<ImageStatus>()
  const revision = useRef(0)
  const check = useCallback(() => {
    const id = ++revision.current
    setLink(undefined)
    void window.wwg.imageConnection().then(
      (next) => { if (id === revision.current) setLink(next) },
      () => { if (id === revision.current) setLink({ ready: false, message: 'Codex 연결을 확인하지 못했습니다.' }) },
    )
  }, [])
  useEffect(() => {
    if (active) check()
    return () => { revision.current++ }
  }, [active, check])
  return [link, check] as const
}

export async function generationRequest(draft: Draft, ratio: Ratio, thread?: string): Promise<GenerationRequest> {
  const prompt = draft.text.trim()
  if (!prompt || prompt.length > 32000) throw new Error('이미지 설명을 1~32,000자로 입력하세요.')
  const request: GenerationRequest = { type: 'generateImage', thread, prompt, ratio }
  const [ref, ...rest] = draft.files ?? []
  if (rest.length) throw new Error('참고 이미지는 한 장만 선택하세요.')
  if (ref?.fromJob) request.reference = { job: ref.fromJob, file: ref.id }
  else if (ref) {
    if (!ref.upload || ref.upload.size > MAX_IMAGE_BYTES) throw new Error(IMAGE_LIMIT + ' 이하의 참고 이미지를 다시 선택하세요.')
    request.reference = { name: ref.name, bytes: new Uint8Array(await ref.upload.arrayBuffer()) }
  }
  return request
}

const examples = [
  ['앱 아이콘', '짙은 남색 바탕에 빛이 비치는 유리 소재의 W 모양 앱 아이콘. 단정한 정면 구도, 민트색과 보라색 포인트.'],
  ['제품 사진', '아침 햇살이 드는 작업실에서 촬영한 흰색 헤드폰의 제품 사진. 따뜻한 색감과 자연스러운 그림자.'],
  ['포스터', '짙은 파란 산과 주황빛 태양으로 구성된 여행 포스터. 상단에 “제주, 여름”을 한글로 크게 넣어 줘.'],
]
export function ImageStart({ insert }: { insert: (text: string) => void }) {
  return <section className="chat-start image-start" aria-label="GPT 이미지 생성">
    <div className="image-emblem"><Glyph name="photo" size={29} /></div>
    <h2>어떤 이미지를 만들까요?</h2>
    <p className="start-sub">장면을 설명하거나, 이곳에 사진 한 장을 끌어 놓고 수정할 내용을 적어 주세요.</p>
    <div className="image-examples">
      {examples.map(([name, prompt]) => <button key={name} type="button" title={prompt} onClick={() => insert(prompt)}>
        <span>{name}</span><Glyph name="arrowUpRight" size={12} />
      </button>)}
    </div>
    <p className="start-footnote">예시는 입력창에만 채워집니다. 생성하면 Codex 사용 한도에서 차감됩니다.</p>
  </section>
}

export function ImageControls({ ratio, change, locked }: { ratio: Ratio; change: (ratio: Ratio) => void; locked: boolean }) {
  return <label className="image-ratio" title="원하는 구도를 지정합니다. 실제 비율은 결과에 따라 달라질 수 있습니다.">
    <span className={'ratio-icon ratio-' + ratio} />
    <select aria-label="이미지 구도" value={ratio} disabled={locked} onChange={(e) => change(e.target.value as Ratio)}>
      {RATIOS.map((id) => <option key={id} value={id}>{RATIO_NAMES[id]}</option>)}
    </select>
  </label>
}

export function ImageRail({ remote }: { remote: RemoteActions }) {
  const { link, info, connect, open } = remote
  const usage = info.turns[0]?.imageUsage
  const files = info.turns.flatMap((job) => job.artifacts.map((file) => ({ job, file })))
  return <>
    <div className="rail-head"><div className="rail-remote-head"><Glyph name="photo" size={15} /><span>GPT 이미지</span></div></div>
    <div className="rail-summary remote-summary image-summary" aria-label="이미지 정보">
      <section>
        <h3>ChatGPT 계정</h3>
        <div className="image-link" role="status"><span className={link?.ready ? 'rail-conn rail-conn-on' : 'rail-conn'}>
          {link ? link.ready ? '사용 가능' : '확인 필요' : '확인 중'}</span>
          <button className="quiet" disabled={!link} onClick={connect}>다시 확인</button>
        </div>
        <p>{link?.ready ? '이 Mac의 Codex 로그인을 사용합니다. 별도 API 키를 사용하지 않습니다.' : link?.message}</p>
        <p>생성할 때마다 현재 설명과 선택한 참고 이미지 한 장만 보냅니다. 기존 결과를 수정하려면 ‘이 이미지로 수정’을 선택하세요.</p>
        <button className="button button-small" onClick={() => open(IMAGE)}><Glyph name="plus" size={12} />새 이미지 대화</button>
      </section>
      {usage && <section>
        <h3>이번 요청 · Codex 보고</h3>
        <p>{tokenSummary(usage.turn)}</p>
        {usage.context.contextTokens && <p>컨텍스트 {contextLabels(usage.context).title}</p>}
      </section>}
      <section>
        <h3>결과 이미지 <span className="count">{files.length}</span></h3>
        {files.map(({ file, job }) => <ResultFile key={file.id} job={job} file={file} />)}
        <p>완료된 요청과 결과는 WWG에 30일간 보관됩니다. 계속 쓸 이미지는 저장하세요.</p>
      </section>
    </div>
  </>
}

export type EditImage = (job: Job, file: DeskFile) => void
