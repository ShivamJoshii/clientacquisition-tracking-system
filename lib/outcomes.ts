export const OUTCOMES = [
  { value: 'closed_won', label: 'Closed Won' },
  { value: 'pitched_not_closed', label: 'Pitched – Not Closed' },
  { value: 'follow_up_scheduled', label: 'Follow-Up Scheduled' },
  { value: 'disqualified', label: 'Disqualified' },
  { value: 'no_show', label: 'No-Show' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'rescheduled', label: 'Rescheduled' },
  { value: 'completed_not_pitched', label: 'Completed – Not Pitched' },
] as const

export const OUTCOME_VALUES: string[] = OUTCOMES.map((o) => o.value)

export function outcomeLabel(value: string | null) {
  if (!value) return 'Pending'
  return OUTCOMES.find((o) => o.value === value)?.label ?? value
}
