import type { SessionView } from '../../shared/types'
import { effortName } from './cli'

export function EffortSelect({ id, view, disabled, className, ariaLabel, onChange }: { id: string; view: Pick<SessionView,'effort' | 'effortChoices'>; disabled: boolean; className?: string; ariaLabel?: string; onChange: (value: string | null) => void }) {
  return (
    <select id={id} className={className} aria-label={ariaLabel} value={view.effort ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">기본</option>
      {view.effortChoices.map((c) => <option key={c.value} value={c.value}>{effortName(c)}</option>)}
    </select>
  )
}
