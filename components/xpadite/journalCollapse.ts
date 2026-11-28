// v1.366 — expanding / collapsing a Planner section is a VIEW preference, not an edit. It must never raise the "unsaved changes" prompt and must never save anything else.
// `withBlockCollapsed` patches ONE flag on ONE block of an already-stored document and leaves every other character of it exactly as stored (content, titles, other blocks, metadata),
// so persisting a toggle can neither save an unfinished edit nor clear one. If the document or block is not in the stored text (e.g. a brand-new section that was never saved)
// it returns the text unchanged — the in-memory state still carries the flag and it is stored together with that section when it is saved.
export function withBlockCollapsed(raw: string | null | undefined, blockId: string, collapsed: boolean): string {
  const text = raw ?? ''
  if (!text.trim()) return text
  try {
    const doc = JSON.parse(text)
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.blocks)) return text
    let hit = false
    const blocks = doc.blocks.map((b: { id?: string; collapsed?: boolean }) => {
      if (b && b.id === blockId) { hit = true; return b.collapsed === collapsed ? b : { ...b, collapsed } }
      return b
    })
    if (!hit) return text
    return JSON.stringify({ ...doc, blocks })
  } catch { return text }
}
