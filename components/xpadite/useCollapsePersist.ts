'use client'
// v1.366 — the Planner's expand / collapse persistence: writes ONLY the collapsed flag of one section into the STORED document (the day's document or an extra document / Note),
// through the same updaters every other Planner write uses (so Supabase sync, CAS and cross-device behaviour are unchanged). Like the Calendar's quarter expand / collapse it is
// remembered silently — no Save, no prompt. See journalCollapse.ts.
import { useApp } from './AppContext'
import { withBlockCollapsed } from './journalCollapse'

export function usePersistCollapsed(docKey: string | undefined, dateKey: string) {
  const { updateDay, journalDocs } = useApp()
  return (blockId: string, collapsed: boolean) => {
    const key = docKey ?? dateKey
    if (key.startsWith('x:')) journalDocs.updateRaw(key.slice(2), raw => withBlockCollapsed(raw, blockId, collapsed))
    else updateDay(key, prev => (prev.notes ? { ...prev, notes: withBlockCollapsed(prev.notes, blockId, collapsed) } : prev))
  }
}
