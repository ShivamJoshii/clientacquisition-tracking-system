'use client'
import { useState } from 'react'
import { RULE, type Credit } from '@/lib/credit'

export type Person = { id: string; name: string }
export type Team = { phone: Person[]; dm: Person[]; triager: Person[] }

// Who brought the prospect in. Picking a triager closes the phone setter box and the other way
// round, because the two are never on the same call.
export default function CreditFields({ team, credit, locked }: { team: Team; credit: Credit; locked?: boolean }) {
  const [phone, setPhone] = useState(credit.phone ?? '')
  const [triager, setTriager] = useState(credit.triager ?? '')
  if (locked) {
    const name = (people: Person[], id: string | null) => people.find((p) => p.id === id)?.name
    const rows = [['Triager', name(team.triager, credit.triager)], ['Phone setter', name(team.phone, credit.phone)], ['DM setter', name(team.dm, credit.dm)]].filter(([, n]) => n)
    return (
      <>
        {(rows.length ? rows : [['Brought in by', 'Nobody credited']]).map(([label, n]) => (
          <label key={label}>{label}<input value={n} disabled data-credit={label} /></label>
        ))}
        <span className="small muted">Only a manager can change who brought this prospect in.</span>
      </>
    )
  }
  const options = (people: Person[]) => people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)
  return (
    <>
      <label>
        Triager
        <select name="triager_id" value={triager} onChange={(e) => setTriager(e.target.value)} disabled={!!phone}>
          <option value="">No triager</option>
          {options(team.triager)}
        </select>
      </label>
      <label>
        Phone setter
        <select name="setter_id" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={!!triager}>
          <option value="">No phone setter</option>
          {options(team.phone)}
        </select>
      </label>
      <label>
        DM setter
        <select name="dm_setter_id" defaultValue={credit.dm ?? ''}>
          <option value="">No DM setter</option>
          {options(team.dm)}
        </select>
        <span className="small muted">{RULE}</span>
      </label>
    </>
  )
}
