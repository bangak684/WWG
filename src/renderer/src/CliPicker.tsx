import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IMAGE, IMAGE_TITLE } from '../../shared/image-generation'
import { DESKTOP, type ChatAgent } from '../../shared/desk'
import type { ModelSettings } from '../../shared/models'
import type { ModelChoice, SessionView } from '../../shared/types'
import { errorText, modelStatus } from './chatLogic'
import { EffortSelect } from './EffortSelect'
import { modelOptions } from './models'
import { Glyph } from './Mark'
import { cliValue, needsNewSession, pickerChoices, pickerKey, scheduleModelRead, type CliChoice } from './cli'
import { useBackdropClose } from './useBackdropClose'

export type PickerProps = {
  onManage?: () => void
  onRemote?: (agent: ChatAgent) => void
  clis: CliChoice[]
  settings: ModelSettings
  models: ModelChoice[]
  onPick: (cli: CliChoice, model: string) => Promise<void>
}

type Result = ModelChoice[] | 'error' | null

// 앞부분이 같은 경로·모델 ID도 구별할 수 있도록 좁은 열에서는 중간만 줄인다.
function ChoiceLabel({ name }: { name: string }) {
  const parts = /^(.{8,})(.{10})$/u.exec(name)
  return parts ? <span className="row-title cli-choice-label"><span>{parts[1]}</span><span>{parts[2]}</span></span>
    : <span className="row-title">{name}</span>
}

export function CliPicker({ view, busy, onManage, onRemote, clis, settings, models, onPick, onClose }: PickerProps & { view: SessionView; busy: boolean; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const backdrop = useBackdropClose()
  const current = cliValue(view)
  const [query, setQuery] = useState('')
  const [column, setColumn] = useState<'cli' | 'model'>('cli')
  const [selected, setSelected] = useState(current)
  const [model, setModel] = useState<string | null>()
  const [lists, setLists] = useState(() => new Map<string, Result>(models.length ? [[current, modelOptions(models)]] : []))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const rows = pickerChoices(clis, lists, settings, view, query)
  const left = Math.max(0, rows.findIndex((row) => row.cli.value === selected))
  const row = rows[left]
  const value = row?.cli.value
  const result = lists.get(value)
  const options = result === 'error' ? [...row.models, { value: null, displayName: '다시 읽기' }] : row?.models ?? []
  const right = Math.max(0, options.findIndex((m) => m.value === (model === undefined ? row.current : model)))
  const active = row && `pick-${column}-${column === 'cli' ? left : right}`
  const showEffort = value === current && view.effortChoices.length > 0

  const read = (cli: string, force: boolean) => {
    const save = (list: Result) => setLists((old) => new Map(old).set(cli, list))
    save(null)
    const work = cli === current ? window.wwg.models(view.key) : window.wwg.cliModels(cli, force)
    work.then(list => save(modelOptions(list)), () => save('error'))
  }
  useEffect(() => {
    if (models.length) setLists((old) => new Map(old).set(current, modelOptions(models)))
  }, [current, models])
  useEffect(() => {
    if (!saving) return scheduleModelRead(value, column, result, read)
  }, [value, column, result, saving, current])
  useLayoutEffect(() => {
    box.current?.showModal()
  }, [])
  useEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' })
  }, [active, value])
  const point = (i: number) => {
    setSelected(rows[i].cli.value)
    setColumn('cli')
    setModel(undefined)
  }
  const apply = async (change: () => Promise<void>) => {
    if (saving || busy) return
    setSaving(true)
    setError(null)
    try {
      await change()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }
  const pick = (choice: string | null) => {
    if (!row || saving || busy) return
    if (choice === null) {
      setModel('')
      read(value, true)
      return
    }
    setModel(undefined)
    void apply(() => onPick(row.cli, choice))
  }
  const status = Array.isArray(result) && !result.length ? '이 CLI는 모델 선택 목록을 제공하지 않습니다.' : modelStatus(result ?? null)
  return (
    <dialog ref={box} className="cli-picker" aria-label="사용 CLI와 모델 선택" onClose={onClose} {...backdrop}>
      <div className="cli-search">
        <Glyph name="search" size={14} />
        <input
          type="text" role="combobox" aria-label="CLI 또는 모델 찾기" placeholder="CLI 또는 모델 찾기"
          aria-expanded="true" aria-controls={`pick-${column}`} aria-activedescendant={active}
          value={query} readOnly={saving}
          onChange={(e) => {
            setQuery(e.target.value)
            setColumn('cli')
            setModel(undefined)
          }}
          onKeyDown={(e) => {
            if (e.defaultPrevented || e.nativeEvent.keyCode === 229) return
            if (e.key === 'Tab' && (e.shiftKey || column === 'model')) return
            const action = pickerKey(e.key, column, column === 'cli' ? left : right, column === 'cli' ? rows.length : options.length, e.nativeEvent.isComposing)
            if (action === null) return
            e.preventDefault()
            if (action === 'pick' && e.repeat) return
            if (action === 'close') box.current?.close()
            else if (action === 'pick') void pick(options[right].value)
            else if (typeof action === 'number') {
              if (column === 'cli') point(action)
              else setModel(options[action].value)
            } else setColumn(action)
          }}
        />
      </div>
      {onRemote && (
        <div className="cli-remote">
          <span className="cli-remote-label"><Glyph name="chat" size={13} />새 대화</span>
          {([DESKTOP, IMAGE] as const).map((agent) => (
            <button
              key={agent}
              type="button"
              disabled={busy || saving}
              title="현재 초안은 이 세션에 그대로 둡니다"
              className="button button-small"
              onClick={() => { box.current?.close(); onRemote(agent) }}
            >
              {agent === IMAGE ? IMAGE_TITLE : 'ChatGPT 앱'}
            </button>
          ))}
        </div>
      )}
      <div className="cli-columns" onMouseDown={(e) => e.preventDefault()}>
        <div className="cli-col">
          <div className="cli-col-head">사용 CLI</div>
          <ul id="pick-cli" role="listbox" aria-label="사용 CLI">
            {rows.map(({ cli }, i) => (
              <li
                key={cli.value}
                id={`pick-cli-${i}`}
                role="option"
                title={cli.label}
                aria-selected={i === left}
                aria-current={cli.value === current}
                data-focus={column === 'cli' && i === left}
                onMouseMove={() => point(i)}
                onClick={() => { point(i); setColumn('model') }}
              >
                <ChoiceLabel name={cli.label} />
                {cli.value === current && <span className="cli-check" aria-hidden="true"><Glyph name="check" size={13} /></span>}
                {needsNewSession(view, cli) && <small>새 세션으로 열림</small>}
              </li>
            ))}
          </ul>
        </div>
        <div key={value} className="cli-models" onMouseEnter={() => setColumn('model')}>
          <div className="cli-col-head">모델</div>
          <ul id="pick-model" role="listbox" aria-label="모델">
            {options.map((m, i) => (
              <li
                key={m.value === null ? 'retry' : `model-${m.value}`}
                id={`pick-model-${i}`}
                role="option"
                title={m.displayName}
                aria-label={m.displayName}
                aria-selected={i === right}
                aria-current={value === current && m.value === row.current}
                data-focus={column === 'model' && i === right}
                onMouseMove={() => { setColumn('model'); setModel(m.value) }}
                onClick={() => void pick(m.value)}
              >
                <ChoiceLabel name={m.displayName} />
                {value === current && m.value === row.current && <span className="cli-check" aria-hidden="true"><Glyph name="check" size={13} /></span>}
              </li>
            ))}
          </ul>
          {row && status && <p className="hint" role="status">{status}</p>}
          {!row && <p className="hint" role="status">찾은 CLI나 모델이 없습니다.</p>}
        </div>
      </div>
      <div className="cli-actions">
        {showEffort && (
          <div className="cli-effort">
            <label htmlFor="picker-effort"><Glyph name="sliders" size={13} />추론 강도</label>
            <EffortSelect id="picker-effort" view={view} disabled={busy || saving} onChange={(level) => void apply(() => window.wwg.setEffort(view.key, level))} />
          </div>
        )}
        {onManage && <button type="button" className="button button-small" onClick={() => { box.current?.close(); onManage() }}>하네스 관리</button>}
        <button type="button" className="button button-small" onClick={() => box.current?.close()}>닫기</button>
      </div>
      {(saving || busy) && <p className="cli-status" role="status">{busy ? '실행이 끝난 뒤에 바꿀 수 있습니다' : '적용 중…'}</p>}
      {error && <p className="cli-status cli-status-error" role="alert" tabIndex={0}>{error}</p>}
    </dialog>
  )
}
