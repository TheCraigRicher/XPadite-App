// v1.366 — expand / collapse of a Planner section is remembered silently (no Save prompt). The REAL journalCollapse module is run; wiring is pinned structurally.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const ROOT = path.resolve(__dirname, '..', '..')
const OUT = path.join(ROOT, 'node_modules', '.cache', 'xpadite-collapse-v1366'); fs.mkdirSync(OUT, { recursive: true })
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8').split(String.fromCharCode(13, 10)).join('\n')
fs.writeFileSync(path.join(OUT, 'journalCollapse.js'), ts.transpileModule(read('components/xpadite/journalCollapse.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)
const { withBlockCollapsed } = require(path.join(OUT, 'journalCollapse.js'))

test('patching one block\'s collapsed flag changes ONLY that flag: content, titles, other blocks and metadata stay exactly as stored', () => {
  const doc = { v: 1, title: 'T', labelIds: ['important'], quickPinAt: 5, blocks: [{ id: 'a', type: 'section', name: 'A', content: 'STORED-A' }, { id: 'b', type: 'section', name: 'B', content: 'STORED-B', collapsed: true, quickPinAt: 9 }] }
  const out = JSON.parse(withBlockCollapsed(JSON.stringify(doc), 'a', true))
  assert.deepEqual(out.blocks[0], { ...doc.blocks[0], collapsed: true }); assert.deepEqual(out.blocks[1], doc.blocks[1]); assert.deepEqual([out.title, out.labelIds, out.quickPinAt], ['T', ['important'], 5])
  assert.equal(JSON.parse(withBlockCollapsed(JSON.stringify(doc), 'b', false)).blocks[1].collapsed, false)
})
test('anything that is not a stored document / block comes back unchanged (never throws, never invents content)', () => {
  const doc = JSON.stringify({ v: 1, blocks: [{ id: 'a', type: 'section' }] })
  for (const bad of ['', '   ', 'plain text', '{"a":1}', 'null']) assert.equal(withBlockCollapsed(bad, 'a', true), bad)
  assert.equal(withBlockCollapsed(doc, 'missing', true), doc); assert.equal(withBlockCollapsed(null, 'a', true), ''); assert.equal(withBlockCollapsed(undefined, 'a', true), '')
  const same = JSON.stringify({ v: 1, blocks: [{ id: 'a', collapsed: true }] }); assert.equal(withBlockCollapsed(same, 'a', true), same)
})
test('wiring: every expand / collapse goes through setBlockCollapsed, which never marks dirty or schedules a save; Save / Keep Editing logic is untouched', () => {
  const ed = read('components/xpadite/JournalEditorContent.tsx')
  assert.equal((ed.match(/setBlockCollapsed\(/g) || []).length >= 4, true)
  assert.ok(!/updateBlock\([^)]*collapsed/.test(ed), 'no remaining updateBlock({ collapsed })')
  const fn = ed.slice(ed.indexOf('function setBlockCollapsed'), ed.indexOf('function setBlockWidth'))
  assert.ok(!/scheduleSave|isDirtyRef|setIsDirty|onContentChange|pushHistory/.test(fn), 'the toggle never raises the unsaved-changes state')
  assert.match(fn, /savedDocRef\.current = withBlockCollapsed\(savedDocRef\.current/); assert.match(fn, /persistCollapsed\(id, collapsed\)/)
  assert.match(ed, /function guardedNavigate\(action: \(\) => void\) \{\s*if \(!isDirtyRef\.current\) \{ action\(\); return \}\s*pendingNavRef\.current = action\s*setShowExitDialog\(true\)/)
  assert.ok(!fs.readdirSync(path.join(ROOT, 'supabase/migrations')).some(f => /^03\d/.test(f)), 'no migration')
})
