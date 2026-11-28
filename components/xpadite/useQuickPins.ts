'use client'
// v1.364 — the Workspace's side of the Planner "Pinned" list: derives the list from the stored documents, toggles an entry / Note pin and opens a pin.
// Kept in its own hook so the very large Workspace component gains no state of its own. See journalPins.ts for the storage model (no table, no migration).
import { useMemo, useState } from 'react'
import type { CalendarData, JournalDoc } from './types'
import type { ExtraDoc } from './journalDocs'
import { collectQuickPins, docWithQuickPin, nextPinAt, withoutQuickPin, type QuickPin } from './journalPins'

export function useQuickPins(opts: {
  calData: CalendarData
  extraDocs: ExtraDoc[]
  rawOfKey: (key: string) => string | undefined
  updateEntryDoc: (key: string, fn: (doc: JournalDoc) => JournalDoc) => void
  openDocument: (key: string) => void
  /** the Library key of the document the editor is showing */
  openKey: string
  notify: (msg: string) => void
}) {
  const { calData, extraDocs, rawOfKey, updateEntryDoc, openDocument, openKey, notify } = opts
  const quickPins = useMemo(() => {
    const notes: Record<string, string | undefined> = {}
    for (const [k, d] of Object.entries(calData)) notes[k] = d.notes
    return collectQuickPins(notes, extraDocs)
  }, [calData, extraDocs])
  const pinnedDocKeys = useMemo(() => new Set(quickPins.filter(p => p.kind !== 'section').map(p => p.key)), [quickPins])
  const [scrollTarget, setScrollTarget] = useState<{ blockId: string; seq: number } | null>(null)

  function toggleQuickPin(key: string) {
    const stored = rawOfKey(key)
    if (!stored || !stored.trim()) { notify('Save this entry first, then pin it.'); return }
    const at = pinnedDocKeys.has(key) ? null : nextPinAt(quickPins)     // unpin removes only the number; pinning (again) goes to the bottom of the list
    updateEntryDoc(key, doc => docWithQuickPin(doc, at))                // the same read-modify-write every Library action uses
  }
  // v1.365 — unpin from the Pinned list. Entry / Note: the same toggle the ⋮ menus use (it is pinned, so it unpins). A section: remove just its pin number from its document.
  function unpinQuickPin(pin: QuickPin) {
    if (pin.kind !== 'section' || !pin.blockId) { toggleQuickPin(pin.key); return }
    updateEntryDoc(pin.key, doc => ({ ...doc, blocks: doc.blocks.map(b => (b.id === pin.blockId ? withoutQuickPin(b) : b)) }))
  }
  function openQuickPin(pin: QuickPin) {
    openDocument(pin.key)
    if (pin.blockId) setScrollTarget({ blockId: pin.blockId, seq: Date.now() })
  }
  // everything the editor needs, as ONE object (spread onto <JournalEditorContent>)
  const editorProps = {
    docKey: openKey, quickPins, docQuickPinned: pinnedDocKeys.has(openKey), onToggleDocQuickPin: () => toggleQuickPin(openKey),
    onOpenQuickPin: openQuickPin, onUnpinQuickPin: unpinQuickPin, scrollTarget, onScrollTargetDone: () => setScrollTarget(null),
  }
  return { pinnedDocKeys, toggleQuickPin, editorProps }
}
