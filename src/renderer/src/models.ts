import type { ModelChoice } from '../../shared/types'
import type { ModelSettings } from '../../shared/models'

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

export function modelGroups(models: ModelChoice[], search: string) {
  const groups = new Map<string, ModelChoice[]>()
  for (const m of models) {
    const slash = m.value.indexOf('/')
    const name = slash > 0 && slash < m.value.length - 1 ? m.value.slice(0, slash) : ''
    const group = groups.get(name) ?? []
    group.push(m)
    groups.set(name, group)
  }
  const query = search.trim().toLowerCase()
  return Array.from(groups, ([name, all]) => ({
    name, all, matches: all.filter((m) => m.displayName.toLowerCase().includes(query) || m.value.toLowerCase().includes(query)),
  })).filter((group) => group.matches.length)
}
