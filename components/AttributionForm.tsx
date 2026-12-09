import { reassignSetter } from '@/lib/actions'

export default function AttributionForm({
  callId,
  setterId,
  setters,
  back,
}: {
  callId: string
  setterId: string | null
  setters: { id: string; name: string }[]
  back: string
}) {
  return (
    <form action={reassignSetter} className="inline">
      <input type="hidden" name="call_id" value={callId} />
      <input type="hidden" name="back" value={back} />
      <select name="setter_id" defaultValue={setterId ?? ''} aria-label="Setter responsible">
        <option value="">Unassigned</option>
        {setters.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <button className="small-btn">Save</button>
    </form>
  )
}
