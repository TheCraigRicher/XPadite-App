'use client'
// v1.330 — the Planner editor's top-left header burger: Mind Mapping / + Create New / + Create Note.
// Presentation only. "Mind Mapping" opens the EXISTING Mind Mapping canvas (the editor passes its own opener); the two Create actions are routed by the editor
// through its unsaved-changes guard before anything is switched. Lives in its own file so the very large editor component gains no state or effects.
import { useEffect, useRef, useState } from 'react'
import { PinIcon } from './PinIcon'
import type { QuickPin } from './journalPins'

// v1.364 — below the three actions: a divider, a small "Pinned" heading and the user's pins in the order they were pinned (empty until something is pinned). Presentation only:
// the list comes from the editor, and opening an item goes back through the editor (unsaved-changes guard, navigation, scroll-to-section).
export function PlannerHeaderMenu({ onMindMap, onCreateNew, onCreateNote, pins = [], onOpenPin }: { onMindMap: () => void; onCreateNew: () => void; onCreateNote: () => void; pins?: QuickPin[]; onOpenPin?: (pin: QuickPin) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent | TouchEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', outside); document.addEventListener('touchstart', outside)
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('touchstart', outside) }
  }, [open])

  const items = [
    { id: 'mindmap', label: '🧠 Mind Mapping', run: onMindMap },
    { id: 'create-new', label: '+ Create New', run: onCreateNew },
    { id: 'create-note', label: '+ Create Note', run: onCreateNote },
  ]
  return (
    <div ref={ref} style={{ position: 'absolute', left: 6, top: 10, zIndex: 5 }}>
      <button
        onClick={() => setOpen(v => !v)}
        data-testid="editor-burger"
        aria-label="Planner menu" aria-haspopup="menu" aria-expanded={open}
        title="Menu"
        style={{
          width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, cursor: 'pointer',
          background: open ? 'rgba(255,255,255,0.18)' : 'transparent', border: 'none', borderRadius: 8, color: '#fff',
        }}
      >
        <svg width="18" height="14" viewBox="0 0 18 14" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M1 1.5h16M1 7h16M1 12.5h16" />
        </svg>
      </button>
      {open && (
        <div role="menu" data-testid="editor-burger-menu" style={{
          position: 'absolute', top: 38, left: 0, minWidth: 220, maxWidth: 'min(300px, calc(100vw - 20px))', zIndex: 60,
          background: '#160a30', border: '0.5px solid rgba(124,58,237,0.40)', borderRadius: 10,
          boxShadow: '0 8px 32px rgba(0,0,0,0.65)', padding: 4, display: 'flex', flexDirection: 'column', gap: 2,
        }}>
          {items.map(it => (
            <button key={it.id} role="menuitem" data-testid={`editor-menu-${it.id}`}
              onClick={() => { setOpen(false); it.run() }}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '9px 12px', borderRadius: 7, fontSize: 13, cursor: 'pointer', border: 'none',
                background: 'transparent', color: 'rgba(255,255,255,0.88)' }}
              onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(124,58,237,0.16)' }}
              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
            >{it.label}</button>
          ))}
          <div aria-hidden="true" style={{ height: 1, margin: '5px 6px 2px', background: 'rgba(255,255,255,0.12)' }} />
          <div data-testid="editor-pinned-heading" style={{ padding: '4px 12px 3px', fontSize: 11, fontWeight: 700, letterSpacing: '0.04em', color: 'rgba(255,255,255,0.62)' }}>Pinned</div>
          <div data-testid="editor-pinned-list" role="group" aria-label="Pinned" style={{ display: 'flex', flexDirection: 'column', gap: 1, maxHeight: 'min(38vh, 240px)', overflowY: 'auto', overscrollBehavior: 'contain' }}>
            {pins.map(p => (
              <button key={p.id} type="button" role="menuitem" data-testid="pinned-item" data-kind={p.kind} title={p.title}
                onClick={() => { setOpen(false); onOpenPin?.(p) }}
                style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left', padding: '8px 12px', borderRadius: 7, fontSize: 12.5, cursor: 'pointer', border: 'none', background: 'transparent', color: 'rgba(255,255,255,0.88)' }}
                onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = 'rgba(124,58,237,0.16)' }}
                onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent' }}
              ><PinIcon size={13} color="#a78bfa" /><span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</span></button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
