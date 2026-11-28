// v1.364 — Planner Pinned quick access + Capitalize Text. The REAL modules (journalPins, journalDocs, journalCapitalize) are compiled and run; the capitalize tests drive a real
// ProseMirror state (same engine as the editor). Wiring is pinned structurally; the browser run covers the UI. No database is touched.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const ROOT = path.resolve(__dirname, '..', '..')
const OUT = path.join(ROOT, 'node_modules', '.cache', 'xpadite-pins-v1364'); fs.mkdirSync(OUT, { recursive: true })
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8').split(String.fromCharCode(13, 10)).join('\n')
for (const n of ['journalPins', 'journalDocs', 'journalCapitalize']) fs.writeFileSync(path.join(OUT, n + '.js'), ts.transpileModule(read(`components/xpadite/${n}.ts`), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText)
const P = require(path.join(OUT, 'journalPins.js'))
const D = require(path.join(OUT, 'journalDocs.js'))
const C = require(path.join(OUT, 'journalCapitalize.js'))

const sec = (id, name, extra = {}) => ({ id, type: 'section', name, content: '', createdAt: 1, updatedAt: 1, ...extra })
const doc = (o = {}) => JSON.stringify({ v: 1, blocks: [sec('b1', 'Today’s Tasks')], ...o })
const extra = (id, kind, raw, dateKey = '2026-11-28') => ({ id, kind, dateKey, raw, rev: null, createdAt: 1 })

// ═══ storage model ═══
test('initially nothing is pinned — no seeding from stars, labels or the Library\'s "Pin to Top"', () => {
  const notes = { '2026-11-28': doc({ title: 'Plan', labelIds: ['important'], pinned: true }), '2026-11-27': doc({ pinned: true }) }
  assert.deepEqual(P.collectQuickPins(notes, [extra('n1', 'note', doc({ pinned: true, title: 'Idea' }))]), [])
  const starred = doc({ blocks: [sec('b1', 'Starred', { important: true })] })
  assert.deepEqual(P.collectQuickPins({ '2026-11-28': starred }, []), [])
})
test('entries, sections and Notes share ONE list, in the order they were pinned (never alphabetical / by date / by type); live titles', () => {
  const notes = {
    '2026-11-28': doc({ title: 'Zebra entry', quickPinAt: 300, blocks: [sec('b1', 'Alpha', { quickPinAt: 100 }), sec('b2', 'Beta')] }),
    '2026-11-20': doc({ title: 'Old entry', blocks: [sec('c1', 'Gamma', { quickPinAt: 500 })] }),
  }
  const extras = [extra('n1', 'note', doc({ title: 'A note', quickPinAt: 200 })), extra('d2', 'doc', doc({ title: 'Second doc', quickPinAt: 400 }))]
  const pins = P.collectQuickPins(notes, extras)
  assert.deepEqual(pins.map(p => [p.kind, p.title, p.at]), [['section', 'Alpha', 100], ['note', 'A note', 200], ['entry', 'Zebra entry', 300], ['entry', 'Second doc', 400], ['section', 'Gamma', 500]])
  assert.deepEqual(pins.map(p => p.key), ['2026-11-28', 'x:n1', '2026-11-28', 'x:d2', '2026-11-20'])
  assert.equal(pins[0].blockId, 'b1'); assert.equal(pins[0].id, '2026-11-28#b1'); assert.equal(new Set(pins.map(p => p.id)).size, 5, 'no duplicates')
})
test('references follow the original: rename updates the title, deleting the content removes the pin, nothing is copied', () => {
  const before = P.collectQuickPins({ d: doc({ title: 'First name', quickPinAt: 5 }) }, [])
  const renamed = P.collectQuickPins({ d: JSON.stringify({ ...JSON.parse(doc({ title: 'Second name', quickPinAt: 5 })) }) }, [])
  assert.deepEqual([before[0].title, renamed[0].title, before[0].at, renamed[0].at], ['First name', 'Second name', 5, 5])
  assert.deepEqual(P.collectQuickPins({}, []), [], 'deleted document → no pin'); assert.deepEqual(P.collectQuickPins({ d: doc({ blocks: [sec('b1', 'x')] }) }, []), [], 'section deleted → no pin')
  assert.equal(P.sectionPinTitle({ name: '  ' }), 'Untitled section'); assert.equal(P.sectionPinTitle({}), 'Untitled section')
})
test('pin stamps: always later than every existing pin, so a re-pin goes to the BOTTOM even with a skewed clock; ties are deterministic', () => {
  assert.equal(P.nextPinAt([], 1000), 1000); assert.equal(P.nextPinAt([{ at: 5000 }, { at: 300 }], 1000), 5001); assert.equal(P.nextPinAt([{ at: 900 }], 1000), 1000)
  const pins = P.sortPins([{ id: 'b', at: 1 }, { id: 'a', at: 1 }, { id: 'c', at: 0.5 }]); assert.deepEqual(pins.map(p => p.id), ['c', 'a', 'b'])
})
test('pin / unpin a whole document: pinning adds the built-in Important label once; unpinning removes ONLY the pin and keeps Important; content untouched', () => {
  const raw = doc({ title: 'T', labelIds: ['goals'] })
  const pinned = JSON.parse(P.withDocQuickPin(raw, 77)); assert.deepEqual([pinned.quickPinAt, pinned.labelIds], [77, ['goals', 'important']])
  assert.deepEqual(JSON.parse(P.withDocQuickPin(P.withDocQuickPin(raw, 77), 99)).labelIds, ['goals', 'important'], 'Important is never added twice')
  const un = JSON.parse(P.withDocQuickPin(P.withDocQuickPin(raw, 77), null)); assert.equal(un.quickPinAt, undefined); assert.deepEqual(un.labelIds, ['goals', 'important']); assert.deepEqual(un.blocks, JSON.parse(raw).blocks)
  const via = P.docWithQuickPin({ labelIds: [] }, 5); assert.deepEqual([via.quickPinAt, via.labelIds], [5, ['important']])
  assert.equal(P.isDocPinned(P.withDocQuickPin(raw, 77)), true); assert.equal(P.isDocPinned(raw), false)
})
test('entry pin and section pin are independent; the open document\'s section pins are taken live from the editor', () => {
  const notes = { d: doc({ quickPinAt: 10, blocks: [sec('b1', 'Stored', { quickPinAt: 20 })] }) }
  const stored = P.collectQuickPins(notes, [])
  const live = P.mergeLiveSectionPins(stored, 'd', [sec('b1', 'Renamed live'), sec('b2', 'Just pinned', { quickPinAt: 30 })])
  assert.deepEqual(live.map(p => [p.kind, p.title]), [['entry', stored[0].title], ['section', 'Just pinned']], 'entry pin kept; the open document section pins are the live ones (b1 was unpinned live)')
  assert.deepEqual(P.mergeLiveSectionPins(stored, 'other', []).length, 2, 'other documents are not touched')
})
test('a copy of a section never inherits the original pin; metadata survives editor autosave (mergeDocMeta keeps quickPinAt)', () => {
  assert.equal(P.withoutQuickPin({ id: 'x', quickPinAt: 5 }).quickPinAt, undefined); const same = { id: 'y' }; assert.equal(P.withoutQuickPin(same), same)
  const stored = doc({ quickPinAt: 42, labelIds: ['important'] }); const incoming = JSON.stringify({ v: 1, blocks: [sec('b1', 'edited')] })
  const merged = JSON.parse(D.mergeDocMeta(incoming, stored)); assert.deepEqual([merged.quickPinAt, merged.labelIds], [42, ['important']])
  const unpinnedStored = doc({}); assert.equal(JSON.parse(D.mergeDocMeta(JSON.stringify({ v: 1, quickPinAt: 9, blocks: [] }), unpinnedStored)).quickPinAt, undefined, 'a stale editor copy cannot resurrect a pin that was removed')
})

// ═══ Capitalize Text (real ProseMirror) ═══
const { Schema } = require('@tiptap/pm/model'); const { EditorState, TextSelection } = require('@tiptap/pm/state')
const schema = new Schema({
  nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'inline*', attrs: { indent: { default: null } }, toDOM: () => ['p', 0] }, bulletList: { group: 'block', content: 'listItem+', toDOM: () => ['ul', 0] }, listItem: { content: 'paragraph+', toDOM: () => ['li', 0] }, text: { group: 'inline' } },
  marks: { bold: { toDOM: () => ['strong', 0] }, italic: { toDOM: () => ['em', 0] }, link: { attrs: { href: {} }, toDOM: m => ['a', { href: m.attrs.href }, 0] }, color: { attrs: { c: {} }, toDOM: m => ['span', { style: 'color:' + m.attrs.c }, 0] } },
})
const mkDoc = (...paras) => schema.node('doc', null, paras)
const para = (...runs) => schema.node('paragraph', { indent: 2 }, runs.map(([text, marks]) => schema.text(text, (marks || []).map(m => schema.marks[m.t].create(m.a)))))
function run(d, from, to) {
  let state = EditorState.create({ schema, doc: d, selection: TextSelection.create(d, from, to) }); const dispatched = []
  const editor = { get state() { return state }, view: { dispatch: tr => { dispatched.push(tr); state = state.apply(tr) } } }
  const changed = C.capitalizeSelection(editor); return { changed, state, n: dispatched.length }
}
const textOf = state => state.doc.textBetween(0, state.doc.content.size, '|', '|')
test('capitalize: only the selected words change ("incredibly stronger" → INCREDIBLY STRONGER); the rest of the sentence is untouched; selection stays', () => {
  const d = mkDoc(para(['This will become incredibly stronger.']))
  const start = 1 + 'This will become '.length; const r = run(d, start, start + 'incredibly stronger'.length)
  assert.equal(r.changed, true); assert.equal(textOf(r.state), 'This will become INCREDIBLY STRONGER.')
  assert.deepEqual([r.state.selection.from, r.state.selection.to], [start, start + 19], 'the selection stays on the converted text')
})
test('capitalize keeps every mark (bold, italic, link, colour) and node attribute (indent); one transaction = one undo step', () => {
  const d = mkDoc(para(['plain ', []], ['bold', [{ t: 'bold' }]], [' and ', []], ['link', [{ t: 'link', a: { href: 'https://x.test' } }, { t: 'color', a: { c: 'red' } }]], [' tail', [{ t: 'italic' }]]))
  const r = run(d, 1, d.content.size - 1)
  assert.equal(textOf(r.state), 'PLAIN BOLD AND LINK TAIL'); assert.equal(r.n, 1, 'a single transaction')
  const runs = []; r.state.doc.forEach(p => { assert.equal(p.attrs.indent, 2, 'indent kept'); p.forEach(t => runs.push([t.text, t.marks.map(m => m.type.name).sort().join('+')])) })
  assert.deepEqual(runs, [['PLAIN ', ''], ['BOLD', 'bold'], [' AND ', ''], ['LINK', 'color+link'], [' TAIL', 'italic']])
  const link = r.state.doc.firstChild.child(3).marks.find(m => m.type.name === 'link'); assert.equal(link.attrs.href, 'https://x.test')
})
test('capitalize across several paragraphs and list items; partial selection; already-upper-case and non-letters are left alone (no transaction)', () => {
  const list = schema.node('bulletList', null, [schema.node('listItem', null, [para(['sub item one'])]), schema.node('listItem', null, [para(['sub item two'])])])
  const d = mkDoc(para(['first line']), list)
  const r = run(d, 3, d.content.size - 3); assert.equal(textOf(r.state), 'fiRST LINE|SUB ITEM ONE|SUB ITEM TWO')
  const upper = run(mkDoc(para(['ALREADY 123 !'])), 1, 14); assert.deepEqual([upper.changed, upper.n], [false, 0]); assert.equal(textOf(upper.state), 'ALREADY 123 !')
  assert.equal(run(mkDoc(para(['abc'])), 2, 2).changed, false, 'a caret with no selection does nothing')
})

// ═══ wiring ═══
test('wiring: the C button sits right after U with the tooltip "Capitalize Text"; Pin Section / Pin Note live in the planner ⋮ menu, each section ⋮ and the Notes ⋮; the hamburger shows Pinned; no new storage', () => {
  const ed = read('components/xpadite/JournalEditorContent.tsx')
  assert.match(ed, />U<\/button>\s*\n\s*\n\s*\{\/\* C — v1\.364[\s\S]{0,400}title="Capitalize Text"[\s\S]{0,200}capitalizeSelection\(editor\)/)
  assert.match(ed, /data-testid="planner-menu-pin"/); assert.match(ed, /isNote \? 'Unpin Note' : 'Unpin Section'/); assert.match(ed, /data-testid="section-pin"/); assert.match(ed, /block\.quickPinAt \? 'Unpin Section' : 'Pin Section'/)
  assert.match(ed, /quickPinAt: PIN_NOW, important: true/, 'pinning a section marks it Important')
  assert.equal((ed.match(/delete copy\.quickPinAt/g) || []).length, 2, 'duplicate + copy-to-date never inherit a pin')
  assert.match(ed, /pins=\{livePins\}/)
  const hm = read('components/xpadite/PlannerHeaderMenu.tsx')
  assert.match(hm, /editor-pinned-heading[\s\S]{0,200}>Pinned</); assert.match(hm, /maxHeight: 'min\(38vh, 240px\)', overflowY: 'auto'/); assert.match(hm, /textOverflow: 'ellipsis'/); assert.match(hm, /title=\{p\.title\}/)
  assert.ok(!/localStorage|sessionStorage|supabase/.test(hm + read('components/xpadite/useQuickPins.ts') + read('components/xpadite/journalPins.ts')), 'no new storage')
  assert.match(read('components/xpadite/LibraryNotesFolders.tsx'), /'Unpin Note' : 'Pin Note'/)
  assert.match(read('components/xpadite/journalDocs.ts'), /META_KEYS = \['labelIds', 'folderId', 'pinned', 'quickPinAt'\]/)
  assert.ok(!fs.readdirSync(path.join(ROOT, 'supabase/migrations')).some(f => /^03\d/.test(f)), 'no migration')
})
