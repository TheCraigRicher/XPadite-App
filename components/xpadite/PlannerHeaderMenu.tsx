'use client'
// v1.330 — the Planner editor's top-left header burger: Mind Mapping / + Create New / + Create Note.
// Presentation only. "Mind Mapping" opens the EXISTING Mind Mapping canvas (the editor passes its own opener); the two Create actions are routed by the editor
// through its unsaved-changes guard before anything is switched. Lives in its own file so the very large editor component gains no state or effects.
import { useEffect, useRef, useState } from 'react'
import { PinIcon } from './PinIcon'
import type { QuickPin } from './journalPins'

// v1.364 — below the three actions: a divider, a small "Pinned" heading and the user's pins in the order they were pinned (empty until something is pinned). Presentation only:
// the list comes from the editor, and opening an item goes back through the editor (unsaved-changes guard, navigation, scroll-to-section).
export function PlannerHeaderMenu({ onMindMap, onCreateNew, onCreateNote, pins = [], onOpenPin, onUnpinPin }: { onMindMap: () => void; onCreateNew: () => void; onCreateNote: () => void; pins?: QuickPin[]; onOpenPin?: (pin: QuickPin) => void; onUnpinPin?: (pin: QuickPin) => void }) {
  const [open, setOpen] = useState(false)
  // v1.365 — quick unpin: the pin icon beside a pinned item unpins it (the menu stays open). Animation: the pin tips 30° clockwise (100 ms), then the row slides up, collapses and
  // fades (200 ms) while the rows below move up; the real unpin (the same handler as the ⋮ menus) runs when the animation ends, so the list never jumps.
  const [leaving, setLeaving] = useState<Record<string, 'tip' | 'collapse'>>({})
  function quickUnpin(p: QuickPin) {
    if (leaving[p.id]) return                                     // a second tap on the same pin does nothing
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { onUnpinPin?.(p); return }
    setLeaving(s => ({ ...s, [p.id]: 'tip' }))
    window.setTimeout(() => setLeaving(s => (s[p.id] ? { ...s, [p.id]: 'collapse' } : s)), 100)
    window.setTimeout(() => { onUnpinPin?.(p); setLeaving(s => { const n = { ...s }; delete n[p.id]; return n }) }, 300)
  }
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
      <style>{'.xp-pin-unpin svg { transition: stroke 120ms ease-out } .xp-pin-unpin:hover svg, .xp-pin-unpin:focus-visible svg { stroke: #d8c8ff }'}</style>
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
            {pins.map(p => {
              const st = leaving[p.id], gone = st === 'collapse'
              return (
                <div key={p.id} data-testid="pinned-row" data-leaving={st ?? 'no'} style={{ display: 'grid', gridTemplateRows: gone ? '0fr' : '1fr', opacity: gone ? 0 : 1, transform: gone ? 'translateY(-6px)' : 'none', pointerEvents: st ? 'none' : undefined, transition: 'grid-template-rows 200ms cubic-bezier(0.4, 0, 0.2, 1), opacity 200ms ease-out, transform 200ms ease-out' }}>
                  <div style={{ minHeight: 0, overflow: 'hidden' }}>
                    <div style={{ display: 'flex', alignItems: 'center', borderRadius: 7 }}
                      onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.background = 'rgba(124,58,237,0.16)' }}
                      onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.background = 'transparent' }}>
                      <button type="button" data-testid="pinned-unpin" className="xp-pin-unpin" title="Click to unpin" aria-label={`Unpin ${p.title}`} onClick={() => quickUnpin(p)}
                        style={{ flexShrink: 0, width: 34, minHeight: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, border: 'none', background: 'transparent', cursor: 'pointer', borderRadius: 7 }}>
                        <span style={{ display: 'inline-flex', transform: st ? 'rotate(30deg)' : 'rotate(0deg)', transition: 'transform 100ms ease-out' }}><PinIcon size={13} color="#a78bfa" /></span>
                      </button>
                      <button type="button" role="menuitem" data-testid="pinned-item" data-kind={p.kind} title={p.title}
                        onClick={() => { setOpen(false); onOpenPin?.(p) }}
                        style={{ flex: 1, minWidth: 0, display: 'block', textAlign: 'left', padding: '8px 12px 8px 0', fontSize: 12.5, cursor: 'pointer', border: 'none', background: 'transparent', color: 'rgba(255,255,255,0.88)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >{p.title}</button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
