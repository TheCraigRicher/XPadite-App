// v1.364 — "C" in the floating formatting toolbar: Capitalize Text.
// Converts the SELECTED characters to upper case — the real characters, not a CSS look — so it survives saving, copying, e-mailing and export. Only text inside the selection
// is touched; every mark on it (bold, italic, underline, colour, highlight, links …) is carried over by re-inserting each text run with its own marks, and nodes (lists,
// checklists, headings, indentation attributes) are never replaced. One transaction = one Undo / Redo step. Text that is already upper case produces no transaction.
import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'

export function capitalizeSelection(editor: Editor): boolean {
  const { state, view } = editor
  const { from, to, empty } = state.selection
  if (empty || from === to) return false
  const edits: { from: number; to: number; text: string; marks: readonly import('@tiptap/pm/model').Mark[] }[] = []
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !node.text) return true
    const s = Math.max(from, pos), e = Math.min(to, pos + node.nodeSize)
    const part = node.text.slice(s - pos, e - pos)
    const up = part.toUpperCase()
    if (up !== part) edits.push({ from: s, to: e, text: up, marks: node.marks })
    return true
  })
  if (edits.length === 0) return false                      // nothing to change (already upper case / no letters)
  const tr = state.tr
  let delta = 0
  for (const ed of [...edits].reverse()) tr.replaceWith(ed.from, ed.to, state.schema.text(ed.text, ed.marks))   // back to front: earlier positions stay valid
  for (const ed of edits) delta += ed.text.length - (ed.to - ed.from)
  if (state.selection instanceof TextSelection) tr.setSelection(TextSelection.create(tr.doc, from, to + delta))   // the selection stays on the converted text
  view.dispatch(tr.scrollIntoView())
  return true
}
