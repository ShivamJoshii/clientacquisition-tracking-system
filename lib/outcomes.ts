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

// Outcomes where the call actually happened, so the closer can judge prospect quality.
export const COMPLETED_OUTCOMES: string[] = [
  'closed_won', 'pitched_not_closed', 'follow_up_scheduled', 'disqualified', 'completed_not_pitched',
]

export const QUALITY = [
  { value: 5, label: '5 – Ideal: qualified, ready, decision-maker' },
  { value: 4, label: '4 – Good fit' },
  { value: 3, label: '3 – Okay: some gaps' },
  { value: 2, label: '2 – Weak: should not have been booked as is' },
  { value: 1, label: '1 – Not a fit at all' },
]
