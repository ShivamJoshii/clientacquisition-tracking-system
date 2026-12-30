// Who gets credit for a call. The rule: a triager and a phone setter are never on the same call,
// and a DM setter can share a call with either of them. In the database setter_id is the phone
// setter, or the DM setter when there is no phone setter; dm_setter_id is only used when both are.
export type Slot = 'phone' | 'dm' | 'triager'
export type Credit = Record<Slot, string | null>
type Stored = { setter_id: string | null; dm_setter_id?: string | null; triager_id: string | null }

export const SLOT_LABEL: Record<Slot, string> = { phone: 'Phone setter', dm: 'DM setter', triager: 'Triager' }
export const RULE = 'A call has a triager or a phone setter, never both. A DM setter can be on it with either.'

export const isDm = (roles: string[] | undefined) => !!roles?.includes('dm_setter')

/** dmIds: everyone with the DM setter role. */
export function fromStored(c: Stored, dmIds: Set<string>): Credit {
  const alone = !!c.setter_id && dmIds.has(c.setter_id)
  return { phone: alone ? null : c.setter_id, dm: c.dm_setter_id ?? (alone ? c.setter_id : null), triager: c.triager_id }
}

export const toStored = (c: Credit): Required<Stored> => ({
  setter_id: c.phone ?? c.dm, dm_setter_id: c.phone ? c.dm : null, triager_id: c.triager,
})
