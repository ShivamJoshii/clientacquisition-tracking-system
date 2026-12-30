// Notes are required on every setter EOD and every call result, so a manager can always see
// why a call ended the way it did. The question asked depends on what happened.
export const CALL_NOTE: Record<string, string> = {
  closed_won: 'What made them buy?',
  deposit: 'Why a deposit and not the full amount?',
  pitched_not_closed: "Why didn't they close?",
  follow_up_scheduled: "Why didn't they close today, and what is the follow-up for?",
  disqualified: 'What made them a bad fit?',
  no_show: 'What did you do to reach them?',
  cancelled: 'Why did they cancel?',
  rescheduled: 'Why did the call move?',
  completed_not_pitched: "Why weren't they pitched?",
}

export const TRIAGE_NOTE: Record<string, string> = {
  pushed: 'What should the closer know about them?',
  downsell: "Why the downsell and not a closer?",
  dq: 'What made them a bad fit?',
  bad_fit: 'What made them a bad fit?',
  no_show: 'What did you do to reach them?',
  nurture: "They aren't a DQ, so why weren't they pushed to a closer?",
}

export const EOD_NOTE = "What explains today's numbers?"

/** People who were a fit but were not set. Zero when everyone who qualified was booked. */
export const notSet = (qualified: number, sets: number) => Math.max(0, (qualified || 0) - (sets || 0))

export const notSetQuestion = (n: number) =>
  n === 1 ? '1 person was a fit but was not set. Why?' : `${n} people were a fit but were not set. Why?`

export const readNotes = (formData: FormData, key = 'notes') => String(formData.get(key) ?? '').trim().slice(0, 4000) || null
