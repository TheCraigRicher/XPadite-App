// v1.364 — Planner "Pinned" quick access. PURE logic (no React, no Supabase), unit-tested in tests/journal/quickPins364.test.cjs.
//
// ONE system for three kinds of content:  a whole Planner entry · one Planner section · a Note.
//
// STORAGE (no new table, no migration): a pin is a single number — \`quickPinAt\`, the moment it was pinned — written on the pinned thing ITSELF:
//   • entry / Note  → in the document's own JSON (next to labelIds / folderId; mergeDocMeta keeps it through every editor autosave)
//   • section       → on that section's block (next to \`important\`)
// so a pin is a reference to the ORIGINAL by construction: it can never be a stale copy, it follows renames, it disappears when the content is deleted,
// it rides the existing save + cross-device sync + RLS (own account only), duplicates are impossible, and the order everywhere is simply \`quickPinAt\`
// ascending (first pinned = first). Unpin removes the number and nothing else; re-pin gets a NEW number, i.e. goes to the bottom.
//
// This is deliberately separate from the Library's existing "Pin to Top" (\`pinned\`) — that feature is untouched.
import type { JournalBlock } from './types'
import { buildLibraryEntries, type ExtraDoc, type LibEntry } from './journalDocs'

export type QuickPinKind = 'entry' | 'section' | 'note'

export interface QuickPin {
  /** Stable React key: the document's Library key, plus "#blockId" for a section. */
  id: string
  kind: QuickPinKind
  /** Library key of the document (date key for a day's primary document, \`x:<id>\` for an extra document / Note). */
  key: string
  blockId?: string
  /** Live title: the document title or the section title (never stored on the pin). */
  title: string
  at: number
}

type AnyObj = Record<string, unknown>
function parseObj(raw: string | null | undefined): AnyObj | null {
  if (!raw || !raw.trim()) return null
  try { const v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? (v as AnyObj) : null } catch { return null }
}
const validAt = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

export const UNTITLED_SECTION = 'Untitled section'
export const sectionPinTitle = (b: Pick<JournalBlock, 'name'>) => (b.name && b.name.trim()) || UNTITLED_SECTION

/** Every pin in the account, oldest pin first. \`calNotes\` = each day's primary document; \`extras\` = extra documents + Notes. */
export function collectQuickPins(calNotes: Record<string, string | undefined>, extras: ExtraDoc[]): QuickPin[] {
  const rawByKey = new Map<string, string>()
  for (const [k, n] of Object.entries(calNotes)) if (n && n.includes('"quickPinAt"')) rawByKey.set(k, n)
  for (const e of extras) if (e.raw.includes('"quickPinAt"')) rawByKey.set('x:' + e.id, e.raw)
  if (rawByKey.size === 0) return []
  // titles + kinds come from the Library's own entry builder (one definition of "the title of a document")
  const slimNotes: Record<string, string | undefined> = {}
  for (const k of rawByKey.keys()) if (!k.startsWith('x:')) slimNotes[k] = rawByKey.get(k)
  const slimExtras = extras.filter(e => rawByKey.has('x:' + e.id))
  const entries = new Map<string, LibEntry>(buildLibraryEntries(slimNotes, slimExtras, []).map(e => [e.key, e]))
  const out: QuickPin[] = []
  for (const [key, raw] of rawByKey) {
    const entry = entries.get(key); const o = parseObj(raw)
    if (!entry || !o) continue
    if (validAt(o.quickPinAt)) out.push({ id: key, kind: entry.kind === 'note' ? 'note' : 'entry', key, title: entry.title, at: o.quickPinAt })
    for (const b of Array.isArray(o.blocks) ? (o.blocks as JournalBlock[]) : []) {
      if (b && b.type === 'section' && typeof b.id === 'string' && validAt(b.quickPinAt)) out.push({ id: `${key}#${b.id}`, kind: 'section', key, blockId: b.id, title: sectionPinTitle(b), at: b.quickPinAt })
    }
  }
  return sortPins(out)
}

/** Chronological order of pinning (first pinned first); ties (impossible in practice) fall back to the id so the order is still deterministic. */
export function sortPins(pins: QuickPin[]): QuickPin[] { return [...pins].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)) }

/** A stamp for a new pin: now, but always later than every existing pin (so a skewed clock can never put a new pin above an older one). */
export function nextPinAt(existing: Pick<QuickPin, 'at'>[], now = Date.now()): number {
  let max = 0; for (const p of existing) if (p.at > max) max = p.at
  return Math.max(now, max + 1)
}

/** The open document's sections as they are RIGHT NOW in the editor (unsaved pins included) replace that document's stored section pins. */
export function mergeLiveSectionPins(stored: QuickPin[], key: string, liveBlocks: JournalBlock[]): QuickPin[] {
  const rest = stored.filter(p => !(p.kind === 'section' && p.key === key))
  for (const b of liveBlocks) if (b.type === 'section' && validAt(b.quickPinAt)) rest.push({ id: `${key}#${b.id}`, kind: 'section', key, blockId: b.id, title: sectionPinTitle(b), at: b.quickPinAt })
  return sortPins(rest)
}

export const isDocPinned = (raw: string | null | undefined): boolean => validAt(parseObj(raw)?.quickPinAt)

/** Pin (at = a stamp) or unpin (at = null) a whole document. Pinning also marks it with the built-in "important" label; unpinning leaves that label. */
export function withDocQuickPin(raw: string, at: number | null): string {
  const o = parseObj(raw)
  if (!o) return raw
  if (at === null) delete o.quickPinAt
  else {
    o.quickPinAt = at
    const labels = Array.isArray(o.labelIds) ? (o.labelIds as string[]) : []
    if (!labels.includes('important')) o.labelIds = [...labels, 'important']
  }
  return JSON.stringify(o)
}

/** The same as withDocQuickPin, on an already-parsed document (what the Library's read-modify-write helper hands over). */
export function docWithQuickPin<T extends { quickPinAt?: number; labelIds?: string[] }>(doc: T, at: number | null): T {
  const u = { ...doc }
  if (at === null) delete u.quickPinAt
  else { u.quickPinAt = at; const labels = u.labelIds ?? []; if (!labels.includes('important')) u.labelIds = [...labels, 'important'] }
  return u
}

/** A copy of a section must never inherit the original's pin (a pin belongs to ONE section). */
export function withoutQuickPin<T extends { quickPinAt?: number }>(block: T): T {
  if (block.quickPinAt === undefined) return block
  const { quickPinAt: _drop, ...rest } = block
  void _drop
  return rest as T
}
