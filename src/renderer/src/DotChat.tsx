import { useEffect, useState } from 'react'
import { DESKTOP, DOT, STATUSES, type DeskAction, type DeskFile, type DeskSnapshot, type Job } from '../../shared/desk'
import { errorText } from './chatLogic'
import { Glyph } from './Mark'
import type { EditImage } from './ImageChat'
import { Picture } from './Picture'
import { remoteName, type RemoteActions } from './remoteSessions'

type Action = (action: DeskAction) => Promise<DeskSnapshot | undefined>
const bytes = (size: number) => size < 1024 ? size + ' B' : size < 1048576 ? Math.ceil(size / 1024) + ' KB' : (size / 1048576).toFixed(1) + ' MB'
export function ResultFile({ job, file, act, auto, edit }: { job: Job; file: DeskFile; act?: Action; auto?: boolean; edit?: EditImage }) {
  const [image, setImage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!auto) return
    let live = true
    void window.wwg.deskPicture(job.id, file.id).then((data) => { if (live) setImage(data) },
      (e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [auto, job.id, file.id])
  const toggle = async () => {
    if (image) return setImage('')
    try {
      setError('')
      setImage(await window.wwg.deskPicture(job.id, file.id))
    } catch (err) { setError(errorText(err)) }
  }
  return <>
    <div className="desk-file">
      <Glyph name="file" size={13} />
      <strong>{file.name}</strong>
      <small>{bytes(file.size)}</small>
      {/\.(png|jpe?g|gif|webp)$/i.test(file.name) && <button className="quiet" onClick={toggle}>{image ? '접기' : '미리 보기'}</button>}
      {edit && <button className="quiet edit-result" onClick={() => edit(job, file)}>이 이미지로 수정</button>}
      <button className="button button-small" onClick={() => void (act ?? window.wwg.desk)({ type: 'save', id: job.id, file: file.id }).catch((e) => setError(errorText(e)))}>저장</button>
    </div>
    {error && <p className="notice" role="alert">{error}</p>}
    {image && <Picture src={image} alt={file.name}
      result={job.agent === '@image' && job.thread ? { thread: job.thread, job: job.id, file } : undefined} />}
  </>
}

export function RemoteRail({ remote }: { remote: RemoteActions }) {
  const { agent, turns, connected, poll } = remote.info
  const last = turns[0]
  const files = turns.flatMap((job) => job.artifacts.map((file) => ({ job, file })))
  return (
    <>
      <div className="rail-head">
        <div className="rail-remote-head">
          <Glyph name="chat" size={14} />
          <span>{remoteName(agent)}</span>
          <span className={connected ? 'rail-conn rail-conn-on' : 'rail-conn'}>{connected ? '연결됨' : '꺼짐'}</span>
        </div>
      </div>
      <div className="rail-summary remote-summary" aria-label="대화 요약">
        <details open>
          <summary>
            <Glyph name="target" size={13} />
            <span>목표</span>
            <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
          </summary>
          <p className="goal goal-open">{turns.at(-1)?.prompt.slice(0, 350) || '첫 메시지를 보내면 여기에 표시됩니다.'}</p>
        </details>
        <details open>
          <summary>
            <Glyph name="sliders" size={13} />
            <span>정보</span>
            <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
          </summary>
          <dl className="info">
            <dt>에이전트</dt><dd>{remoteName(agent)}</dd>
            <dt>상태</dt><dd>{last ? STATUSES[last.status] : '새 세션'}</dd>
            <dt>모델</dt><dd>{last?.usedModel || '자동'}</dd>
            {last?.usedEffort && <><dt>추론 강도</dt><dd>{last.usedEffort}</dd></>}
            <dt>최근 수신</dt><dd>{!connected ? '연결 꺼짐' : poll ? new Date(poll).toLocaleString('ko-KR') : '수신 대기'}</dd>
          </dl>
          <button className="button button-small" onClick={remote.connect}>연결 설정</button>
        </details>
        <details open>
          <summary>
            <Glyph name="file" size={13} />
            <span>결과 파일</span>
            <span className="count">{files.length}</span>
            <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
          </summary>
          {files.length ? files.map(({ job, file }) => <ResultFile key={file.id} job={job} file={file} />) : <p className="none">결과 파일 없음</p>}
        </details>
        <details open>
          <summary>
            <Glyph name="plus" size={13} />
            <span>새 세션</span>
            <span className="rail-chevron" aria-hidden="true"><Glyph name="chevronRight" size={12} /></span>
          </summary>
          <div className="remote-new">
            {([DOT, DESKTOP] as const).map((id) => (
              <button key={id} className="button button-small" onClick={() => remote.open(id)}>
                <Glyph name="plus" size={12} />
                <span>{remoteName(id)}</span>
              </button>
            ))}
          </div>
          <p>보낸 글과 첨부만 전달됩니다. 완료된 메시지와 첨부는 30일간 보관합니다.</p>
        </details>
      </div>
    </>
  )
}
