import type { ModelChoice } from '../../shared/types'
import { modelLabel, type ModelSettings } from '../../shared/models'

// CLI에 보낼 값이 같은 항목은 한 번만 고를 수 있다. 다른 이름은 검색과 표시에 남긴다.
// 이름만 같고 값이 다른 모델은 공급자·모델 ID를 함께 표시한다.
export function modelOptions(models: ModelChoice[]): ModelChoice[] {
  const options = new Map<string, { model: ModelChoice; names: Set<string> }>()
  const owner = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const model of models) {
    const { value, displayName } = model
    const name = displayName.normalize('NFC')
    const prior = owner.get(name)
    if (prior !== undefined && prior !== value) ambiguous.add(name)
    owner.set(name, value)
    const entry = options.get(value)
    if (entry) entry.names.add(name)
    else options.set(value, { model, names: new Set([name]) })
  }
  if (!ambiguous.size && options.size === models.length) return models
  return Array.from(options.values(), ({ model, names }) => {
    const labels = [...names]
    if (labels.some(name => ambiguous.has(name))) names.add(modelLabel(model.value) ?? model.value)
    return names.size === 1 ? model : { ...model, displayName: [...names].join(' · ') }
  })
}

export function hiddenModels({ hidden }: ModelSettings, cli: string): string[] {
  return Object.hasOwn(hidden, cli) ? hidden[cli] : []
}

export function visibleModels(models: ModelChoice[], hidden: string[], current: ModelChoice | undefined) {
  if (!hidden.length) return models
  const off = new Set(hidden)
  return models.filter((m) => m.value === current?.value || !off.has(m.value))
}

export function changeHidden(hidden: string[], targets: ModelChoice[], enabled: boolean) {
  const off = new Set(hidden)
  for (const { value } of targets) {
    if (enabled) off.delete(value)
    else off.add(value)
  }
  return [...off]
}

export function matchesModel(model: ModelChoice, query: string) {
  return !query || model.displayName.normalize('NFC').toLowerCase().includes(query) ||
    model.value.normalize('NFC').toLowerCase().includes(query)
}

export function modelGroups(models: ModelChoice[], search: string) {
  const groups = new Map<string, ModelChoice[]>()
  for (const m of models) {
    const slash = m.value.indexOf('/')
    const name = slash > 0 && slash < m.value.length - 1 ? m.value.slice(0, slash) : ''
    const group = groups.get(name) ?? []
    group.push(m)
    groups.set(name, group)
  }
  const query = search.trim().normalize('NFC').toLowerCase()
  return Array.from(groups, ([name, all]) => ({
    name, all, matches: all.filter((m) => matchesModel(m, query)),
  })).filter((group) => group.matches.length)
}
