import { reassign } from '@/lib/actions'

export default function AttributionForm({
  callId,
  field = 'setter_id',
  personId,
  people,
  back,
}: {
  callId: string
  field?: 'setter_id' | 'triager_id'
  personId: string | null
  people: { id: string; name: string }[]
  back: string
}) {
  const label = field === 'triager_id' ? 'Triager responsible' : 'Setter responsible'
  return (
    <form action={reassign} className="inline">
      <input type="hidden" name="call_id" value={callId} />
      <input type="hidden" name="field" value={field} />
      <input type="hidden" name="back" value={back} />
      <select name="person_id" defaultValue={personId ?? ''} aria-label={label}>
        <option value="">{field === 'triager_id' ? 'No triager' : 'Unassigned'}</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <button className="small-btn">Save</button>
    </form>
  )
}
