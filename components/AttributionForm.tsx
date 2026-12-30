import { reassign } from '@/lib/actions'
import { SLOT_LABEL, type Slot } from '@/lib/credit'

export default function AttributionForm({ callId, slot, personId, people, back }: {
  callId: string; slot: Slot; personId: string | null; people: { id: string; name: string }[]; back: string
}) {
  return (
    <form action={reassign} className="inline">
      <input type="hidden" name="call_id" value={callId} />
      <input type="hidden" name="slot" value={slot} />
      <input type="hidden" name="back" value={back} />
      <select name="person_id" defaultValue={personId ?? ''} aria-label={SLOT_LABEL[slot]}>
        <option value="">None</option>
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
