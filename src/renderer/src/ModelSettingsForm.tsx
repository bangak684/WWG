import { useLayoutEffect, useState } from 'react'
import type { ModelSettings } from '../../shared/models'
import type { ModelChoice } from '../../shared/types'
import { modelStatus } from './chatLogic'
import type { CliChoice } from './cli'
import { changeHidden, hiddenModels, modelGroups, modelOptions } from './models'

export type ModelFormProps = {
  clis: CliChoice[]
  settings: ModelSettings
  saving: boolean
  onChange: (settings: ModelSettings) => void
}

export function ModelSettingsForm({ clis, settings, saving, onChange, initialCli = '' }: ModelFormProps & { initialCli?: string }) {
  const [request, setRequest] = useState({ cli: initialCli, force: false })
  const cli = request.cli || clis[0]?.value || ''
  const [result, setResult] = useState<ModelChoice[] | 'error' | null>(null)
  const [search, setSearch] = useState('')
  useLayoutEffect(() => {
    setResult(null)
    if (!cli) return
    let live = true
    window.wwg.cliModels(cli, request.force).then(
      (list) => live && setResult(modelOptions(list)),
      () => live && setResult('error'),
    )
    return () => { live = false }
  }, [cli, request])

  const models = Array.isArray(result) ? result : []
  const hidden = hiddenModels(settings, cli)
  const groups = modelGroups(models, search)
  const off = new Set(hidden)
  const change = (targets: ModelChoice[], enabled: boolean) => {
    const next = { ...settings.hidden, [cli]: changeHidden(hidden, targets, enabled) }
    // 설정 창에서 방금 지운 연결은 저장 요청에서도 뺀다.
    onChange({ hidden: Object.fromEntries(Object.entries(next).filter(([id]) => clis.some((c) => c.value === id))) })
  }
  const status = modelStatus(result)
  if (!cli) return <p className="none">하네스를 켜면 이곳에서 표시할 모델을 선택할 수 있습니다.</p>
  return (
    <div className="form">
      <div className="model-tools">
        <label>
          <span>사용 CLI</span>
          <select value={cli} onChange={(e) => {
            setRequest({ cli: e.target.value, force: false })
            setSearch('')
          }}>
            {clis.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        <button className="button" disabled={!cli || result === null} onClick={() => setRequest({ cli, force: true })}>목록 다시 읽기</button>
      </div>
      {status ? (
        <p className={result === 'error' ? 'notice' : 'none'} role="status">
          {result === null ? status : result === 'error' ? `${status} CLI 설치와 로그인 상태를 확인하세요.` : '이 CLI는 모델 선택 목록을 제공하지 않습니다.'}
        </p>
      ) : (
        <fieldset className="form multi-form" disabled={saving}>
          <div className="model-tools">
            <input type="text" placeholder="모델 찾기" aria-label="모델 찾기" value={search} onChange={(e) => setSearch(e.target.value)} />
            <button className="button" onClick={() => change(models, true)}>전체 켜기</button>
            <button className="button" onClick={() => change(models, false)}>전체 끄기</button>
          </div>
          <small>바로 저장됩니다. 전체를 꺼도 세션에서 지금 쓰는 모델은 선택 상자에 남습니다.</small>
          {search.trim() && <small>검색 결과와 관계없이 전체 또는 묶음의 모든 모델에 적용됩니다.</small>}
          {!groups.length && <p className="none" role="status">찾는 모델이 없습니다.</p>}
          {groups.map(({ name, all, matches }) => (
            <section className="model-group" key={name} aria-label={name || '기타'}>
              {(name || all.length !== models.length) && (
                <div className="model-tools">
                  <strong>{name || '기타'}</strong>
                  <button className="button button-small" onClick={() => change(all, true)}>묶음 켜기</button>
                  <button className="button button-small" onClick={() => change(all, false)}>묶음 끄기</button>
                </div>
              )}
              {matches.map((m) => (
                <label className="check" key={m.value} title={m.value}>
                  <input type="checkbox" checked={!off.has(m.value)} onChange={(e) => change([m], e.target.checked)} />
                  {m.displayName}
                </label>
              ))}
            </section>
          ))}
        </fieldset>
      )}
    </div>
  )
}
