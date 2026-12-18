export const OUTCOMES = [
  { value: 'closed_won', label: 'Closed Won' },
  { value: 'deposit', label: 'Deposit Taken' },
  { value: 'pitched_not_closed', label: 'Pitched – Not Closed' },
  { value: 'follow_up_scheduled', label: 'Follow-Up Scheduled' },
  { value: 'disqualified', label: 'Disqualified' },
  { value: 'no_show', label: 'No-Show' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'rescheduled', label: 'Rescheduled' },
  { value: 'completed_not_pitched', label: 'Completed – Not Pitched' },
] as const

// Outcomes where the closer is asked whether the person has been booked again.
export const REBOOK_OUTCOMES: string[] = ['deposit', 'pitched_not_closed', 'no_show', 'cancelled', 'rescheduled', 'completed_not_pitched']

export const OUTCOME_VALUES: string[] = OUTCOMES.map((o) => o.value)

export function outcomeLabel(value: string | null) {
  if (!value) return 'Pending'
  return OUTCOMES.find((o) => o.value === value)?.label ?? value
}

// Outcomes where the call actually happened.
export const COMPLETED_OUTCOMES: string[] = [
  'closed_won', 'deposit', 'pitched_not_closed', 'follow_up_scheduled', 'disqualified', 'completed_not_pitched',
]

// Outcomes that carry money collected on the call.
export const CASH_OUTCOMES: string[] = ['closed_won', 'deposit']
