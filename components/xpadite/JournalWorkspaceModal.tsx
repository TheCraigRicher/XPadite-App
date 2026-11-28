'use client'

import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { trackFeature } from '@/lib/analytics/client'
import dynamic from 'next/dynamic'
import { useApp } from './AppContext'
import { parseJournalDoc, mkId } from './journalUtils'
import type { JournalDoc } from './types'
import {
  buildLibraryEntries, extractFirstLine, extraIdOf, extraKey, isExtraKey, mergeDocMeta, docsToUnfile, type LibEntry,
} from './journalDocs'
import { useQuickPins } from './useQuickPins'
import { NotesLibrary, MoveToFolderDialog, DragTray, DeleteFolderDialog, DeleteSelectionDialog, NamePrompt, useFinePointer, folderSelKey, type DragProps } from './LibraryNotesFolders'
import { exportToTxt, exportToPdf, exportToDocx, makeFilename, type ExportEntry } from './journalExport'
import { ColorPickerModal } from './ColorPickerModal'
import { COLOR_PALETTE, normalizeHexColor, hexToRgba } from './utils'
import { useIsDesktop } from './ScheduleSheet'
import { useEmailShare } from './useEmailShare'
import { PlannerHeaderButtons } from './PlannerHeaderButtons'
import { docToEmail } from './emailShare'

const JournalEditorContent = dynamic(
  () => import('./JournalEditorContent').then(m => ({ default: m.JournalEditorContent })),
  { ssr: false }
)

// ─── Constants ────────────────────────────────────────────────────────────────

const QUARTERS = [
  { label: 'Q1', months: [0, 1, 2] },
  { label: 'Q2', months: [3, 4, 5] },
  { label: 'Q3', months: [6, 7, 8] },
  { label: 'Q4', months: [9, 10, 11] },
]

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const DOW_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

// ─── Library organization: labels ──────────────────────────────────────────────
// A LABEL describes what a doc is about (a doc may have several). Built-ins
// are fixed constants — only user-created custom labels need their own
// identity (persisted via AppContext's journalLabels).

interface LibraryCategory { id: string; name: string; color: string }

// Built-in label colors — Important=Red/Coral, Priority=Gold/Orange,
// Reflections=Blue, Planning=XPadite Purple, Goals=Green. This array is the
// single source of truth both the toolbar Labels filter and each document's
// ⋮ → Labels assignment menu read from — never hardcode these elsewhere.
const BUILTIN_CATEGORIES: LibraryCategory[] = [
  { id: 'important',   name: 'Important',   color: '#f87171' },
  { id: 'priority',    name: 'Priority',    color: '#fb923c' },
  { id: 'reflections', name: 'Reflections', color: '#60a5fa' },
  { id: 'planning',    name: 'Planning',    color: '#a78bfa' },
  { id: 'goals',       name: 'Goals',       color: '#4ade80' },
]

// Legacy fixed-key color scheme, kept only so labels created before the
// Activity-Manager-style free-hex picker still resolve to a color (see
// resolveLabelColor below) — new labels always store a real hex string now.
type LabelColorKey = 'purple' | 'yellow' | 'green' | 'pink' | 'blue'

const LABEL_COLOR_HEX: Record<LabelColorKey, string> = {
  purple: '#a78bfa',
  yellow: '#fde047',
  green:  '#4ade80',
  pink:   '#f9a8d4',
  blue:   '#60a5fa',
}

// Custom labels now store a free-form hex color (reusing the same Activity
// Manager preset palette + custom picker) — this resolves either that hex,
// or a color from the older fixed-key scheme, back to a displayable hex.
function resolveLabelColor(color: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color
  return LABEL_COLOR_HEX[color as LabelColorKey] ?? LABEL_COLOR_HEX.purple
}

// ─── Journal entry summary types & helpers ────────────────────────────────────

export interface JournalEntrySummary {
  label: string
  accentColor: string
}

const SECTION_ACCENT: Record<string, string> = {
  blue:     '#60a5fa',
  green:    '#4ade80',
  peach:    '#fb923c',
  pink:     '#f472b6',
  lavender: '#a78bfa',
  teal:     '#7fcfc7',
  rosewood: '#c8a7b9',
}

function accentToBg(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

function getJournalEntrySummaries(notes: string | undefined): JournalEntrySummary[] {
  if (!notes?.trim()) return []
  try {
    const doc = parseJournalDoc(notes)
    const results: JournalEntrySummary[] = []
    for (const block of doc.blocks) {
      if (block.type === 'text') {
        const line = extractFirstLine(block.content)
        if (!line) continue  // skip empty text blocks
        results.push({ label: line, accentColor: '#a78bfa' })
      } else if (block.type === 'section') {
        const line = extractFirstLine(block.content)
        results.push({
          label: line || `Journal ${results.length + 1}`,
          accentColor: SECTION_ACCENT[block.sectionColor ?? 'lavender'] ?? '#a78bfa',
        })
      } else if (block.type === 'drawing') {
        results.push({ label: block.name ?? `Drawing ${results.length + 1}`, accentColor: '#f9a8d4' })
      } else if (block.type === 'image') {
        results.push({ label: block.name ?? `Photo ${results.length + 1}`, accentColor: '#6ee7b7' })
      }
    }
    // Fallback: if doc parsed but produced nothing (e.g. empty tiptap doc migrated), show one entry
    if (results.length === 0 && notes.trim()) {
      results.push({ label: 'Journal', accentColor: '#a78bfa' })
    }
    return results
  } catch {
    return [{ label: 'Journal', accentColor: '#a78bfa' }]
  }
}

// ─── Date helpers ─────────────────────────────────────────────────────────────

function toKey(y: number, m: number, d: number) {
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

function fromKey(key: string): [number, number, number] {
  const [y, m, d] = key.split('-').map(Number)
  return [y, m - 1, d]
}

function buildCells(y: number, m: number): (number | null)[] {
  const firstDow = new Date(y, m, 1).getDay()
  const days     = new Date(y, m + 1, 0).getDate()
  const out: (number | null)[] = Array(firstDow).fill(null)
  for (let d = 1; d <= days; d++) out.push(d)
  while (out.length % 7 !== 0) out.push(null)
  return out
}

function getTodayKey() {
  const n = new Date()
  return toKey(n.getFullYear(), n.getMonth(), n.getDate())
}

function shiftDay(key: string, delta: number): string {
  const [y, m, d] = fromKey(key)
  const t = new Date(y, m, d + delta)
  return toKey(t.getFullYear(), t.getMonth(), t.getDate())
}

// ─── Chevron ─────────────────────────────────────────────────────────────────

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      className="w-3.5 h-3.5 transition-transform duration-200"
      style={{ transform: open ? 'rotate(0deg)' : 'rotate(-90deg)', flexShrink: 0 }}
    >
      <polyline points="6 9 12 15 18 9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

// ─── Journal Month Card ───────────────────────────────────────────────────────

interface JournalMonthCardProps {
  year: number
  month: number
  todayKey: string
  selectedDate: string | null
  getEntrySummaries: (dateKey: string) => JournalEntrySummary[]
  isDark: boolean
  onDayClick: (dateKey: string) => void
  onDayDoubleClick: (dateKey: string) => void
  maxLabels?: number
  embedded?: boolean
}

const MAX_LABELS = 3

// Single source of truth for the 7-column calendar grid.
// Both the DOW header row and the day-cell rows reference this SAME object,
// making column misalignment structurally impossible.
const CAL_GRID: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(7, 1fr)',
  gap: 2,
}

function JournalMonthCard({
  year, month, todayKey, selectedDate, getEntrySummaries, isDark, onDayClick, onDayDoubleClick,
  maxLabels = MAX_LABELS, embedded = false,
}: JournalMonthCardProps) {
  const cells   = useMemo(() => buildCells(year, month), [year, month])
  const acc     = '#7c3aed'
  const txt     = isDark ? '#e2e8f0' : '#1e293b'
  const dowColor = isDark ? 'rgba(167,139,250,0.58)' : 'rgba(109,40,217,0.48)'
  const cardBg  = isDark ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.70)'
  const cardBdr = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'
  const overflowColor = isDark ? 'rgba(255,255,255,0.42)' : 'rgba(0,0,0,0.38)'
  const cardStyle: React.CSSProperties = embedded
    ? { padding: '6px 8px 10px', display: 'flex', flexDirection: 'column', gap: 2 }
    : { background: cardBg, border: `0.5px solid ${cardBdr}`, borderRadius: 10, padding: '10px 8px 8px', display: 'flex', flexDirection: 'column', gap: 2 }

  // Journal cell border/background when the day has entries but is not selected/today
  const journalBdr = isDark ? 'rgba(167,139,250,0.30)' : 'rgba(124,58,237,0.22)'
  const journalBg  = isDark ? 'rgba(167,139,250,0.07)' : 'rgba(124,58,237,0.04)'
  // Hover targets — updated via style attributes in event handlers
  const journalHoverBdr = isDark ? 'rgba(167,139,250,0.55)' : 'rgba(124,58,237,0.45)'
  const journalHoverBg  = isDark ? 'rgba(167,139,250,0.13)' : 'rgba(124,58,237,0.08)'

  return (
    <div style={cardStyle}>
      {/* Month name — hidden in embedded mode (header row already shows it) */}
      {!embedded && (
        <div style={{
          textAlign: 'center', fontSize: 11, fontWeight: 600,
          color: txt, paddingBottom: 4, letterSpacing: '0.02em',
        }}>
          {MONTH_NAMES[month]}
        </div>
      )}

      {/* Single CAL_GRID container: DOW headers and ALL day cells share the exact same
          7-column grid definition. Column alignment is structurally guaranteed. */}
      <div style={CAL_GRID}>
        {DOW_LABELS.map((d, i) => (
          <div key={`dow_${i}`} style={{
            textAlign: 'center', fontSize: 9, fontWeight: 600,
            color: dowColor, paddingBottom: 8,
          }}>
            {d}
          </div>
        ))}
        {cells.map((day, i) => {
          if (day === null) return <div key={`_${i}`} style={{ height: 60 }} />

          const dateKey   = toKey(year, month, day)
          const isToday   = dateKey === todayKey
          const isSel     = selectedDate === dateKey
          const summaries = getEntrySummaries(dateKey)
          const hasJ      = summaries.length > 0
          const visible   = summaries.slice(0, maxLabels)
          const overflow  = summaries.length - maxLabels

          return (
            <button
              key={dateKey}
              onClick={() => onDayClick(dateKey)}
              onDoubleClick={() => onDayDoubleClick(dateKey)}
              title={hasJ
                ? summaries.map(s => s.label).join(' · ')
                : `${MONTH_SHORT[month]} ${day}`
              }
              onMouseEnter={e => {
                if (!hasJ || isSel) return
                const el = e.currentTarget
                el.style.borderColor = isToday ? 'rgba(124,58,237,0.60)' : journalHoverBdr
                el.style.background  = isToday
                  ? (isDark ? 'rgba(124,58,237,0.15)' : 'rgba(124,58,237,0.08)')
                  : journalHoverBg
              }}
              onMouseLeave={e => {
                if (!hasJ || isSel) return
                const el = e.currentTarget
                el.style.borderColor = isToday ? 'rgba(124,58,237,0.40)' : journalBdr
                el.style.background  = isToday
                  ? (isDark ? 'rgba(124,58,237,0.10)' : 'rgba(124,58,237,0.05)')
                  : journalBg
              }}
              style={{
                height: 60,
                display: 'flex', flexDirection: 'column',
                alignItems: 'stretch',
                borderRadius: 7,
                border: isSel
                  ? `1.5px solid ${acc}`
                  : isToday
                  ? `1px solid rgba(124,58,237,0.40)`
                  : hasJ
                  ? `0.5px solid ${journalBdr}`
                  : '1px solid transparent',
                background: isSel
                  ? (isDark ? 'rgba(124,58,237,0.22)' : 'rgba(124,58,237,0.10)')
                  : isToday
                  ? (isDark ? 'rgba(124,58,237,0.10)' : 'rgba(124,58,237,0.05)')
                  : hasJ
                  ? journalBg
                  : 'transparent',
                cursor: 'pointer',
                padding: '4px 3px 3px',
                transition: 'border-color 140ms, background 140ms',
                overflow: 'hidden',
              }}
            >
              {/* Date number — centered horizontally to align with the DOW label above */}
              <span style={{
                fontSize: 11,
                fontWeight: isToday ? 700 : isSel ? 600 : 400,
                color: isToday || isSel ? acc : txt,
                lineHeight: 1,
                textAlign: 'center',
                marginBottom: 2,
                flexShrink: 0,
              }}>
                {day}
              </span>

              {/* Journal mini-labels — only render when entries exist */}
              {hasJ && (
                <div style={{
                  display: 'flex', flexDirection: 'column', gap: 1.5,
                  alignSelf: 'stretch', overflow: 'hidden',
                }}>
                  {visible.map((s, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: 'flex', alignItems: 'center',
                        height: 13, flexShrink: 0,
                        borderLeft: `2px solid ${s.accentColor}`,
                        paddingLeft: 2,
                        borderRadius: '0 3px 3px 0',
                        background: accentToBg(s.accentColor, isDark ? 0.20 : 0.15),
                        overflow: 'hidden',
                        minWidth: 0,
                      }}
                    >
                      <span style={{
                        fontSize: 7.5,
                        lineHeight: '13px',
                        color: isDark ? 'rgba(255,255,255,0.88)' : 'rgba(0,0,0,0.72)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        minWidth: 0,
                        paddingRight: 2,
                        display: 'block',
                      }}>
                        {s.label}
                      </span>
                    </div>
                  ))}
                  {overflow > 0 && (
                    <div style={{
                      fontSize: 6.5, lineHeight: '10px', flexShrink: 0,
                      paddingLeft: 3, color: overflowColor,
                    }}>
                      +{overflow}
                    </div>
                  )}
                </div>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ─── Shared popover chrome helpers (used by DateFilterDropdown + LabelsFilterDropdown) ─
const popoverRowStyle = (isDark: boolean): React.CSSProperties => ({
  display: 'flex', alignItems: 'center', gap: 9,
  width: '100%', padding: '8px 12px',
  background: 'transparent', border: 'none', cursor: 'pointer',
  fontSize: 12.5, fontWeight: 500, textAlign: 'left',
  color: isDark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.75)',
})
const popoverDividerStyle = (isDark: boolean): React.CSSProperties => ({
  height: 1, background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)', margin: '4px 0',
})
function popoverRadio(isDark: boolean, checked: boolean) {
  // Centered via position:absolute + translate(-50%,-50%) rather than flex
  // align/justify-center: with a 14px ring and a 7px dot, flex centering
  // divides an odd remainder (3.5px) that some browsers round asymmetrically,
  // visibly nudging the dot off-center. The transform is computed directly
  // from each box's own center, so it stays exact regardless of the size pairing.
  return (
    <span style={{
      position: 'relative', width: 14, height: 14, borderRadius: '50%', flexShrink: 0,
      border: `1.5px solid ${checked ? '#7c3aed' : isDark ? 'rgba(255,255,255,0.30)' : 'rgba(0,0,0,0.25)'}`,
    }}>
      {checked && (
        <span style={{
          position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)',
          width: 7, height: 7, borderRadius: '50%', background: '#7c3aed',
        }} />
      )}
    </span>
  )
}
function hoverHandlers(isDark: boolean) {
  return {
    onMouseEnter: (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = isDark ? 'rgba(124,58,237,0.14)' : 'rgba(124,58,237,0.07)' },
    onMouseLeave: (e: React.MouseEvent<HTMLButtonElement>) => { e.currentTarget.style.background = 'transparent' },
  }
}

// ─── Responsive toolbar select — MOBILE ONLY custom popover ────────────────────
// Desktop/tablet render is untouched (the same native <select>, same style,
// same value/onChange). On Mobile that native select is hidden and a custom
// XPadite popover — matching the Labels/Date dropdowns' visual language —
// takes over, purely as a presentation swap: same options, same onChange,
// same underlying state. Used for "Default" (view mode) and "New" (sort).
function ResponsiveToolbarSelect<T extends string>({
  isDark, bdr, value, options, onChange, onActivate, style, title,
}: {
  isDark: boolean
  bdr: string
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  /**
   * v1.332: called when the control is pressed / tapped / opened with the keyboard — BEFORE any choice. A native <select> fires no change event when the
   * already-selected option is picked again, so this is how "touching Default or Newer while Notes is showing" always returns to the documents.
   */
  onActivate?: () => void
  style: React.CSSProperties
  title: string
}) {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const WIDTH = 150

  function requestClose() {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) { setOpen(false); return }
    setClosing(true)
    setTimeout(() => { setOpen(false); setClosing(false) }, 150)
  }

  useEffect(() => {
    if (!open) return
    function outside(e: MouseEvent | TouchEvent) {
      if (ref.current?.contains(e.target as Node)) return
      requestClose()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('touchstart', outside)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('touchstart', outside)
    }
  }, [open])

  function handleToggle() {
    onActivate?.()
    if (open) { requestClose(); return }
    const rect = btnRef.current?.getBoundingClientRect()
    if (rect) {
      setPos({
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - WIDTH - 8)),
      })
    }
    setOpen(true)
  }

  const selectedLabel = options.find(o => o.value === value)?.label ?? value
  const rowStyle = popoverRowStyle(isDark)
  const hover = hoverHandlers(isDark)

  return (
    <>
      <style>{`
        @keyframes xp-lib-dd-in  { from { opacity: 0; transform: translateY(-4px) scale(0.98) } to { opacity: 1; transform: translateY(0) scale(1) } }
        @keyframes xp-lib-dd-out { from { opacity: 1; transform: translateY(0) scale(1) } to { opacity: 0; transform: translateY(-4px) scale(0.98) } }
        @media (prefers-reduced-motion: no-preference) {
          .xp-lib-dropdown { animation: xp-lib-dd-in 180ms cubic-bezier(0.16,1,0.3,1) forwards; transform-origin: top left; }
          .xp-lib-dropdown.xp-lib-dropdown-closing { animation: xp-lib-dd-out 150ms ease-in forwards; }
        }
        .xp-lib-native-only { display: inline-block; }
        .xp-lib-mobile-only { display: none; }
        @media (max-width: 640px) {
          .xp-lib-native-only { display: none !important; }
          .xp-lib-mobile-only { display: inline-flex !important; }
        }
      `}</style>

      {/* Desktop/Tablet — the exact same native select as before, untouched */}
      <select
        className="xp-lib-native-only"
        value={value}
        onChange={e => onChange(e.target.value as T)}
        onPointerDown={() => onActivate?.()}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'F4') onActivate?.() }}
        style={style}
        title={title}
      >
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>

      {/* Mobile — custom XPadite popover instead of the native picker sheet */}
      <div ref={ref} className="xp-lib-mobile-only" style={{ position: 'relative', flexShrink: 0 }}>
        <button ref={btnRef} onClick={handleToggle} style={style} title={title}>
          {selectedLabel}
        </button>
        {open && pos && (
          <div
            className={`xp-lib-dropdown${closing ? ' xp-lib-dropdown-closing' : ''}`}
            style={{
              position: 'fixed', top: pos.top, left: pos.left, zIndex: 9999,
              background: isDark ? '#1a1530' : '#ffffff',
              border: `0.5px solid ${bdr}`,
              borderRadius: 12, overflow: 'hidden',
              boxShadow: isDark ? '0 8px 32px rgba(0,0,0,0.50)' : '0 8px 28px rgba(0,0,0,0.18)',
              width: WIDTH,
            }}
          >
            {options.map(o => (
              <button
                key={o.value}
                onClick={() => { onChange(o.value); requestClose() }}
                style={rowStyle}
                {...hover}
              >
                {popoverRadio(isDark, o.value === value)}
                {o.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

// ─── Date filter dropdown — toolbar-level, replaces the native "All ▾" <select> ─
// A custom XPadite popover (never a native <select>, so Mobile never falls
// back to the OS's large native picker sheet) adapting the same month/year
// picker language used elsewhere in XPadite's Expanded Month / Monthly
// Dashboard view (a "jump to X" CTA + a real year row + a month grid) rather
// than a miniature bespoke prev/next strip. Purely date filtering — Folders
// are a separate concept and are never listed here.
function DateFilterDropdown({
  isDark, bdr, filter, onSelectAll, onSelectMonth, returnsToDocuments = false,
}: {
  isDark: boolean
  bdr: string
  filter: { year: number; month: number } | null
  /** v1.332: while the Notes tab is showing, "All Documents" is the way back to the documents, so it stays enabled even when no month is applied. */
  returnsToDocuments?: boolean
  onSelectAll: () => void
  onSelectMonth: (year: number, month: number) => void
}) {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const [browsingYear, setBrowsingYear] = useState(() => filter?.year ?? new Date().getFullYear())
  const ref = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const DROPDOWN_WIDTH = 212

  function requestClose() {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) { setOpen(false); return }
    setClosing(true)
    setTimeout(() => { setOpen(false); setClosing(false) }, 150)
  }

  useEffect(() => {
    if (!open) return
    function outside(e: MouseEvent | TouchEvent) {
      if (ref.current?.contains(e.target as Node)) return
      requestClose()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('touchstart', outside)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('touchstart', outside)
    }
  }, [open])

  function handleToggle() {
    if (open) { requestClose(); return }
    setBrowsingYear(filter?.year ?? new Date().getFullYear())
    const rect = btnRef.current?.getBoundingClientRect()
    if (rect) {
      setPos({
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - DROPDOWN_WIDTH - 8)),
      })
    }
    setOpen(true)
  }

  const realDate  = new Date()
  const realMonth = realDate.getMonth()
  const realYear  = realDate.getFullYear()
  const isAll     = filter === null
  const allInert  = isAll && !returnsToDocuments

  return (
    <div ref={ref} style={{ position: 'relative', flexShrink: 0 }}>
      <style>{`
        @keyframes xp-lib-dd-in  { from { opacity: 0; transform: translateY(-4px) scale(0.98) } to { opacity: 1; transform: translateY(0) scale(1) } }
        @keyframes xp-lib-dd-out { from { opacity: 1; transform: translateY(0) scale(1) } to { opacity: 0; transform: translateY(-4px) scale(0.98) } }
        .xp-lib-month-cell:hover { background: ${isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.06)'}; }
        .xp-lib-month-cell.xp-lib-month-cell-selected:hover { background: #7c3aed; }
        .xp-lib-year-nav:hover { background: ${isDark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.09)'}; }
        .xp-lib-all-docs:not(:disabled):hover { background: #6d28d9 !important; }
        @media (prefers-reduced-motion: no-preference) {
          .xp-lib-month-cell, .xp-lib-year-nav, .xp-lib-all-docs { transition: background 120ms ease; }
          .xp-lib-dropdown { animation: xp-lib-dd-in 180ms cubic-bezier(0.16,1,0.3,1) forwards; transform-origin: top left; }
          .xp-lib-dropdown.xp-lib-dropdown-closing { animation: xp-lib-dd-out 150ms ease-in forwards; }
        }
      `}</style>
      <button
        ref={btnRef}
        onClick={handleToggle}
        style={{
          padding: '4px 6px', borderRadius: 6, fontSize: 11, fontWeight: filter ? 600 : 500,
          cursor: 'pointer', flexShrink: 0, outline: 'none', whiteSpace: 'nowrap',
          border: `0.5px solid ${filter || open ? 'rgba(124,58,237,0.65)' : isDark ? 'rgba(124,58,237,0.32)' : 'rgba(124,58,237,0.28)'}`,
          background: filter || open ? 'rgba(124,58,237,0.22)' : (isDark ? 'rgba(124,58,237,0.12)' : 'rgba(124,58,237,0.06)'),
          color: isDark ? '#c4b5fd' : '#7c3aed',
          maxWidth: 60, overflow: 'hidden', textOverflow: 'ellipsis',
        }}
        title="Filter by date"
      >
        {filter ? `${MONTH_SHORT[filter.month]} ${filter.year}` : 'All'}
      </button>

      {open && pos && (
        <div
          className={`xp-lib-dropdown${closing ? ' xp-lib-dropdown-closing' : ''}`}
          style={{
            position: 'fixed', top: pos.top, left: pos.left, zIndex: 9999,
            background: isDark ? '#1a1530' : '#ffffff',
            border: `0.5px solid ${bdr}`,
            borderRadius: 12,
            boxShadow: isDark ? '0 8px 32px rgba(0,0,0,0.50)' : '0 8px 28px rgba(0,0,0,0.18)',
            width: DROPDOWN_WIDTH, padding: 10,
          }}
        >
          {/* All Documents — a CTA, not a radio row: active/purple when a month is
              currently applied (there's something to clear), dimmed once already showing everything */}
          <button
            className="xp-lib-all-docs"
            onClick={() => { onSelectAll(); requestClose() }}
            disabled={allInert}
            style={{
              width: '100%', padding: '8px 12px', borderRadius: 9, marginBottom: 10,
              fontSize: 11.5, fontWeight: allInert ? 500 : 700, textAlign: 'center',
              cursor: allInert ? 'default' : 'pointer',
              background: allInert ? (isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)') : '#7c3aed',
              border: `0.5px solid ${allInert ? (isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.08)') : 'rgba(124,58,237,0.90)'}`,
              color: allInert ? (isDark ? 'rgba(255,255,255,0.32)' : 'rgba(0,0,0,0.30)') : '#ffffff',
              boxShadow: allInert ? 'none' : '0 2px 12px rgba(124,58,237,0.40)',
            }}
          >
            All Documents
          </button>

          {/* Year — functional prev/next (Library entries can span multiple years) */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 2px 8px' }}>
            <button
              className="xp-lib-year-nav"
              onClick={() => setBrowsingYear(y => y - 1)}
              aria-label="Previous year"
              style={{
                width: 26, height: 26, borderRadius: '50%', border: 'none', cursor: 'pointer',
                background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)',
                color: isDark ? 'rgba(255,255,255,0.65)' : 'rgba(0,0,0,0.55)',
                fontSize: 15, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
            >‹</button>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: isDark ? 'rgba(255,255,255,0.90)' : '#111827' }}>
              {browsingYear}
            </span>
            <button
              className="xp-lib-year-nav"
              onClick={() => setBrowsingYear(y => y + 1)}
              aria-label="Next year"
              style={{
                width: 26, height: 26, borderRadius: '50%', border: 'none', cursor: 'pointer',
                background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)',
                color: isDark ? 'rgba(255,255,255,0.65)' : 'rgba(0,0,0,0.55)',
                fontSize: 15, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
            >›</button>
          </div>

          {/* Month grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
            {MONTH_SHORT.map((label, i) => {
              const selected = filter !== null && filter.month === i && filter.year === browsingYear
              const isRealNow = i === realMonth && browsingYear === realYear && !selected
              return (
                <button
                  key={i}
                  className={`xp-lib-month-cell${selected ? ' xp-lib-month-cell-selected' : ''}`}
                  onClick={() => { onSelectMonth(browsingYear, i); requestClose() }}
                  style={{
                    padding: '7px 2px', borderRadius: 8, fontSize: 11, fontWeight: selected ? 700 : 500,
                    textAlign: 'center', cursor: 'pointer',
                    border: isRealNow ? '1.5px solid rgba(124,58,237,0.55)' : 'none',
                    background: selected ? '#7c3aed' : 'transparent',
                    color: selected ? '#ffffff' : (isDark ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.68)'),
                    boxShadow: selected ? '0 2px 8px rgba(124,58,237,0.40)' : 'none',
                  }}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Labels filter dropdown — toolbar-level, custom XPadite popover ───────────
// Replaces a native <select> for Labels so Mobile never falls back to the
// OS's large native picker sheet. Exclusively for labels — Folders are a
// separate concept and are managed only via each document's ⋮ → Move to
// Folder menu, never from here. "+ New Label" opens the label creation modal.
// Color-aware row backgrounds derive their hover/selected tint from the
// label's own stored hex (via CSS custom properties, set per-row), so a
// user-created label automatically gets the same treatment as a built-in
// one — nothing here is hardcoded to the five default labels. "All Labels"
// and "+ New Label" aren't colored labels, so they use a fixed subtle
// purple tint instead of a per-item color.
function rowTintVars(color: string, isDark: boolean, hoverAlpha: number, selectedAlpha: number): React.CSSProperties {
  return {
    '--row-hover-bg': hexToRgba(color, isDark ? hoverAlpha + 0.06 : hoverAlpha),
    '--row-selected-bg': hexToRgba(color, isDark ? selectedAlpha + 0.06 : selectedAlpha),
  } as React.CSSProperties
}

function CategoryFilterDropdown({
  isDark, bdr, categoryFilter, categories,
  onSelectCategory, onCreateLabel, onActivate,
}: {
  isDark: boolean
  bdr: string
  categoryFilter: string | null
  categories: LibraryCategory[]
  onSelectCategory: (id: string | null) => void
  onCreateLabel: () => void
  /** v1.333: called when the Labels button itself is pressed (before any choice) so it always returns the Library to the document view. */
  onActivate?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const DROPDOWN_WIDTH = 220

  function requestClose() {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) { setOpen(false); return }
    setClosing(true)
    setTimeout(() => { setOpen(false); setClosing(false) }, 150)
  }

  useEffect(() => {
    if (!open) return
    function outside(e: MouseEvent | TouchEvent) {
      if (ref.current?.contains(e.target as Node)) return
      requestClose()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('touchstart', outside)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('touchstart', outside)
    }
  }, [open])

  function handleToggle() {
    onActivate?.()
    if (open) { requestClose(); return }
    const rect = btnRef.current?.getBoundingClientRect()
    if (rect) {
      setPos({
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - DROPDOWN_WIDTH - 8)),
      })
    }
    setOpen(true)
  }

  const activeCat = categoryFilter !== null ? categories.find(c => c.id === categoryFilter) : null
  const rowStyle: React.CSSProperties = { ...popoverRowStyle(isDark), background: undefined }
  const dividerStyle = popoverDividerStyle(isDark)
  const purpleTint = rowTintVars('#7c3aed', isDark, 0.08, 0.12)

  return (
    <div ref={ref} style={{ position: 'relative', flexShrink: 0 }}>
      <style>{`
        .xp-lib-row { background: transparent; }
        .xp-lib-row:hover, .xp-lib-row:active { background: var(--row-hover-bg, transparent); }
        .xp-lib-row.xp-lib-row-selected { background: var(--row-selected-bg, transparent); }
        .xp-lib-row.xp-lib-row-selected:hover, .xp-lib-row.xp-lib-row-selected:active { background: var(--row-selected-bg, transparent); }
        .xp-lib-new-label:hover { color: ${isDark ? '#d8c8ff' : '#6d28d9'} !important; }
        @keyframes xp-lib-dot-pop { 0% { transform: scale(0.85) } 55% { transform: scale(1.1) } 100% { transform: scale(1) } }
        @keyframes xp-lib-dd-in  { from { opacity: 0; transform: translateY(-4px) scale(0.98) } to { opacity: 1; transform: translateY(0) scale(1) } }
        @keyframes xp-lib-dd-out { from { opacity: 1; transform: translateY(0) scale(1) } to { opacity: 0; transform: translateY(-4px) scale(0.98) } }
        @media (prefers-reduced-motion: no-preference) {
          .xp-lib-row { transition: background 170ms ease; }
          .xp-lib-new-label { transition: color 170ms ease; }
          .xp-lib-dot-pop { animation: xp-lib-dot-pop 260ms ease; }
          .xp-lib-dropdown { animation: xp-lib-dd-in 180ms cubic-bezier(0.16,1,0.3,1) forwards; transform-origin: top left; }
          .xp-lib-dropdown.xp-lib-dropdown-closing { animation: xp-lib-dd-out 150ms ease-in forwards; }
        }
      `}</style>
      <button
        ref={btnRef}
        onClick={handleToggle}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 5,
          padding: '4px 6px', borderRadius: 6, fontSize: 11, fontWeight: categoryFilter ? 600 : 500,
          cursor: 'pointer', flexShrink: 0, outline: 'none', whiteSpace: 'nowrap',
          border: `0.5px solid ${categoryFilter || open ? 'rgba(124,58,237,0.65)' : isDark ? 'rgba(124,58,237,0.32)' : 'rgba(124,58,237,0.28)'}`,
          background: categoryFilter || open ? 'rgba(124,58,237,0.22)' : (isDark ? 'rgba(124,58,237,0.12)' : 'rgba(124,58,237,0.06)'),
          color: isDark ? '#c4b5fd' : '#7c3aed',
          maxWidth: 88, overflow: 'hidden',
        }}
        title="Filter by label"
      >
        {activeCat ? (
          <>
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: activeCat.color, flexShrink: 0, display: 'inline-block' }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{activeCat.name}</span>
          </>
        ) : (
          <>🏷 Labels</>
        )}
      </button>

      {open && pos && (
        <div
          className={`xp-lib-dropdown${closing ? ' xp-lib-dropdown-closing' : ''}`}
          style={{
            position: 'fixed', top: pos.top, left: pos.left, zIndex: 9999,
            background: isDark ? '#1a1530' : '#ffffff',
            border: `0.5px solid ${bdr}`,
            borderRadius: 12, overflow: 'hidden',
            boxShadow: isDark ? '0 8px 32px rgba(0,0,0,0.50)' : '0 8px 28px rgba(0,0,0,0.18)',
            width: DROPDOWN_WIDTH, maxHeight: '65vh', overflowY: 'auto',
          }}
        >
          <button
            className={`xp-lib-row${categoryFilter === null ? ' xp-lib-row-selected' : ''}`}
            onClick={() => { onSelectCategory(null); requestClose() }}
            style={{ ...rowStyle, ...purpleTint }}
          >
            {popoverRadio(isDark, categoryFilter === null)}
            🏷 All Labels
          </button>
          <div style={dividerStyle} />
          {categories.map(cat => {
            const checked = categoryFilter === cat.id
            return (
              <button
                key={cat.id}
                className={`xp-lib-row${checked ? ' xp-lib-row-selected' : ''}`}
                onClick={() => { onSelectCategory(cat.id); requestClose() }}
                style={{ ...rowStyle, ...rowTintVars(cat.color, isDark, 0.10, 0.14) }}
              >
                {popoverRadio(isDark, checked)}
                <span
                  key={checked ? 'sel' : 'unsel'}
                  className={checked ? 'xp-lib-dot-pop' : undefined}
                  style={{ width: 8, height: 8, borderRadius: '50%', background: cat.color, flexShrink: 0, display: 'inline-block' }}
                />
                {cat.name}
              </button>
            )
          })}
          <div style={dividerStyle} />
          <button
            className="xp-lib-row xp-lib-new-label"
            onClick={() => { onCreateLabel(); requestClose() }}
            style={{ ...rowStyle, ...purpleTint, color: isDark ? '#c4b5fd' : '#7c3aed', fontWeight: 600 }}
          >
            + New Label
          </button>
        </div>
      )}
    </div>
  )
}

// ─── Library card ⋮ menu — shared across all 4 view modes ─────────────────────
// One implementation reused by compact/detail/tile/thumbnail instead of 4
// duplicated menu blobs. Anchored via its own position:relative wrapper —
// callers control placement (corner-absolute for grid cards, inline for the
// Detail row) by passing `wrapperStyle`.

interface LibraryCardMenuProps {
  isDark: boolean
  bdr: string
  isOpen: boolean
  view: 'main' | 'category'
  onOpenChange: (open: boolean) => void
  onViewChange: (view: 'main' | 'category') => void
  onRename: () => void
  onExport: () => void
  pinned: boolean
  onTogglePin: () => void
  onEmail: () => void
  onDeleteRequest: () => void
  categories: LibraryCategory[]
  activeLabelIds: string[]
  onToggleLabel: (id: string) => void
  onDeleteLabel: (id: string) => void
  onCreateLabel: () => void
  wrapperStyle: React.CSSProperties
}

const PINNED_GROUP = '__pinned__'

function LibraryCardMenu({
  isDark, bdr, isOpen, view, onOpenChange, onViewChange,
  onRename, onExport, pinned, onTogglePin, onEmail, onDeleteRequest,
  categories, activeLabelIds, onToggleLabel, onDeleteLabel, onCreateLabel,
  wrapperStyle,
}: LibraryCardMenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const MENU_WIDTH = 178

  useEffect(() => {
    if (!isOpen) return
    function outside(e: MouseEvent | TouchEvent) {
      if (ref.current?.contains(e.target as Node)) return
      onOpenChange(false)
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('touchstart', outside)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('touchstart', outside)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

  // Viewport-aware positioning: default to hugging the trigger's right edge
  // (matches the original look), then clamp so a far-left card's menu shifts
  // right/inward instead of running off the left edge of the screen, and a
  // far-right card's menu shifts left/inward instead of running off the right.
  function handleToggle() {
    if (isOpen) { onOpenChange(false); return }
    const rect = btnRef.current?.getBoundingClientRect()
    if (rect) {
      const left = Math.max(8, Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8))
      setPos({ top: rect.bottom + 4, left })
    }
    onOpenChange(true)
    onViewChange('main')
  }

  const itemStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 8,
    width: '100%', padding: '9px 12px',
    background: 'transparent', border: 'none', cursor: 'pointer',
    fontSize: 12, fontWeight: 500, textAlign: 'left',
    color: isDark ? 'rgba(255,255,255,0.80)' : 'rgba(0,0,0,0.70)',
  }
  const headerStyle: React.CSSProperties = {
    display: 'flex', alignItems: 'center', gap: 6,
    width: '100%', padding: '8px 12px', cursor: 'pointer',
    background: 'transparent', border: 'none', textAlign: 'left',
    fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em',
    color: isDark ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.42)',
  }
  const dividerStyle: React.CSSProperties = {
    height: 1, background: isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)', margin: '4px 0',
  }
  const xBtnStyle: React.CSSProperties = {
    marginLeft: 'auto', flexShrink: 0, width: 16, height: 16, borderRadius: 4,
    border: 'none', background: 'transparent', cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontSize: 10, color: isDark ? 'rgba(255,255,255,0.30)' : 'rgba(0,0,0,0.28)',
  }

  return (
    <div ref={ref} style={wrapperStyle} onClick={e => e.stopPropagation()} onTouchEnd={e => e.stopPropagation()}>
      {pinned && <span data-testid="pin-mark" role="img" aria-label="Pinned" title="Pinned" style={{ position: 'absolute', right: 26, top: 4, fontSize: 11, lineHeight: 1, opacity: 0.75, pointerEvents: 'none' }}>📌</span>}
      <button
        ref={btnRef}
        onClick={handleToggle}
        title="Document actions"
        aria-label="Document actions"
        style={{
          width: 22, height: 22, borderRadius: 6, border: 'none', cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: isOpen ? (isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.09)') : (isDark ? 'rgba(0,0,0,0.20)' : 'rgba(255,255,255,0.55)'),
          color: isDark ? 'rgba(255,255,255,0.65)' : 'rgba(0,0,0,0.55)',
          fontSize: 13, fontWeight: 700, lineHeight: 1,
        }}
      >⋮</button>

      {isOpen && pos && (
        <div style={{
          position: 'fixed', top: pos.top, left: pos.left, zIndex: 70,
          background: isDark ? '#1a1530' : '#ffffff',
          border: `0.5px solid ${bdr}`,
          borderRadius: 10, overflow: 'hidden',
          boxShadow: '0 4px 24px rgba(0,0,0,0.30)',
          width: MENU_WIDTH,
        }}>
          {view === 'main' && (
            <>
              <button onClick={onRename} style={itemStyle}><span>✏️</span>Rename</button>
              <button data-testid="doc-pin" onClick={onTogglePin} style={itemStyle}><span>📌</span>{pinned ? 'Unpin' : 'Pin to Top'}</button>
              <button onClick={onExport} style={itemStyle}><span>📤</span>Export</button>
              <button data-testid="doc-email" onClick={onEmail} style={itemStyle}><span>✉️</span>Send via Email</button>
              <button onClick={() => onViewChange('category')} style={itemStyle}><span>🏷</span>Labels<span style={{ marginLeft: 'auto', opacity: 0.5 }}>›</span></button>
              <div style={dividerStyle} />
              <button onClick={onDeleteRequest} style={{ ...itemStyle, color: '#f87171' }}><span>🗑</span>Delete</button>
            </>
          )}

          {view === 'category' && (
            <>
              <button onClick={() => onViewChange('main')} style={headerStyle}>‹ Labels</button>
              <div style={{ maxHeight: 220, overflowY: 'auto' }}>
                {categories.map(cat => {
                  const checked = activeLabelIds.includes(cat.id)
                  const isCustom = !BUILTIN_CATEGORIES.some(b => b.id === cat.id)
                  return (
                    <div key={cat.id} style={{ display: 'flex', alignItems: 'center' }}>
                      <button onClick={() => onToggleLabel(cat.id)} style={{ ...itemStyle, flex: 1 }}>
                        <span style={{
                          width: 13, height: 13, borderRadius: 4, flexShrink: 0,
                          border: `1.5px solid ${checked ? cat.color : isDark ? 'rgba(255,255,255,0.30)' : 'rgba(0,0,0,0.25)'}`,
                          background: checked ? cat.color : 'transparent',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                        }}>
                          {checked && <svg width="8" height="8" viewBox="0 0 12 12" fill="none"><polyline points="2,6 5,9 10,3" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                        </span>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: cat.color, flexShrink: 0 }} />
                        {cat.name}
                      </button>
                      {isCustom && (
                        <button onClick={() => onDeleteLabel(cat.id)} title="Delete label" style={{ ...xBtnStyle, marginRight: 8 }}>✕</button>
                      )}
                    </div>
                  )
                })}
              </div>
              <div style={dividerStyle} />
              <button onClick={onCreateLabel} style={itemStyle}><span>+</span>Create Custom Label</button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

interface JournalWorkspaceModalProps {
  onClose: () => void
  mobileNavSpace?: boolean
  onDirtyChange?: (dirty: boolean) => void
  closeIntent?: 'save' | 'discard' | null
  jumpToDate?: string | null
  onJumpConsumed?: () => void
  /** Main menu -> Notes: open Planner Editor -> Library -> Notes. */
  jumpToLibrary?: 'notes' | null
  onLibraryJumpConsumed?: () => void
}

export function JournalWorkspaceModal({ onClose, mobileNavSpace, onDirtyChange, closeIntent, jumpToDate, onJumpConsumed, jumpToLibrary, onLibraryJumpConsumed }: JournalWorkspaceModalProps) {
  const {
    isDark, calData, updateDay,
    journalLabels, addJournalLabel, removeJournalLabel,
    journalFolders, addJournalFolder, removeJournalFolder, updateJournalFolder, journalDocs,
    customColors, addCustomColor, removeCustomColor, setToast,
  } = useApp()

  const todayDate = useMemo(() => new Date(), [])
  const todayKey  = useMemo(getTodayKey, [])
  const { share: shareEmail, dialog: emailDialog } = useEmailShare(setToast, isDark)   // v1.349: Send via Email (Library cards)

  const [view, setView]             = useState<'calendar' | 'editor' | 'library'>('editor')
  // v1.347 — Maximize/Restore of the Planner shell: desktop only (>= 1024px), like My Schedule; smaller screens keep their existing layout. A pure style change (nothing remounts), and only the Editor view is ever maximised.
  const desktop = useIsDesktop()
  const [maxRequested, setMaxRequested] = useState(false)
  const maximized = desktop && maxRequested   // v1.351: the same state for Editor, Library and Journal Calendar — it survives switching tabs
  // v1.330 - Library tabs (Documents = the existing list; Notes; Folders), the folder being browsed, and which document the Editor is on.
  // activeDocId === null -> the editor shows the day's PRIMARY document (calData[editorDate].notes), exactly as before.
  const [libTab, setLibTab]         = useState<'documents' | 'notes'>('documents')
  const [openFolderId, setOpenFolderId] = useState<string | null>(null)
  const [activeDocId, setActiveDocId]   = useState<string | null>(null)
  const [dragKey, setDragKey]           = useState<string | null>(null)
  const [moveKeys, setMoveKeys]         = useState<string[] | null>(null)
  const [moveNewFolder, setMoveNewFolder] = useState(false)
  const [deleteFolderId, setDeleteFolderId] = useState<string | null>(null)
  const [createFolderOpen, setCreateFolderOpen] = useState(false)
  const finePointer = useFinePointer()      // HTML5 drag-and-drop only for a mouse-like pointer; touch uses "Move to Folder"
  const [calYear, setCalYear]       = useState(todayDate.getFullYear())
  const [openQ, setOpenQ]           = useState<Record<string, boolean>>({ Q1: true, Q2: true, Q3: true, Q4: true })
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [editorDate, setEditorDate] = useState(todayKey)
  const [selectedLibEntry, setSelectedLibEntry] = useState<string | null>(null)
  const [renamingEntry, setRenamingEntry]       = useState<string | null>(null)
  const [renameValue, setRenameValue]           = useState('')
  const [isSelectMode, setIsSelectMode]         = useState(false)
  const [selectedKeys, setSelectedKeys]         = useState<Set<string>>(new Set())
  const [deleteConfirmKeys, setDeleteConfirmKeys] = useState<string[] | null>(null)
  const [libViewMode, setLibViewMode]   = useState<'compact' | 'detail' | 'tile' | 'thumbnail'>('compact')
  const [libSortOrder, setLibSortOrder] = useState<'newer' | 'older'>('newer')
  const [openMobileMonths, setOpenMobileMonths] = useState<Set<number>>(
    () => new Set([todayDate.getMonth()])
  )
  const [openMobileQuarters, setOpenMobileQuarters] = useState<Record<string, boolean>>(
    { Q1: true, Q2: true, Q3: true, Q4: true }
  )
  const [libMonthYearFilter, setLibMonthYearFilter]   = useState<{ year: number; month: number } | null>(null)
  const [isExportMode, setIsExportMode]             = useState(false)
  const [showMoreMenu, setShowMoreMenu]             = useState(false)
  const [exportFormatKeys, setExportFormatKeys]     = useState<string[] | null>(null)
  const [isExporting, setIsExporting]               = useState(false)

  // ── Library organization: filters, per-card ⋮ menu, create modals ───────────
  const [libCategoryFilter, setLibCategoryFilter]   = useState<string | null>(null)
  const [cardMenuOpen, setCardMenuOpen]             = useState<string | null>(null)
  const [cardMenuView, setCardMenuView]             = useState<'main' | 'category'>('main')
  const [showCreateLabel, setShowCreateLabel]       = useState(false)
  const [newLabelName, setNewLabelName]             = useState('')
  const [newLabelColor, setNewLabelColor]           = useState<string>(COLOR_PALETTE[0])
  const [showLabelColorPicker, setShowLabelColorPicker] = useState(false)

  const extraDocsList = journalDocs.docs
  // allEntries = every document the Library can hold: a day's primary document, extra same-day documents, and Notes. The Documents tab lists
  // the regular ones (as before, plus extra same-day documents); Notes and Folders have their own views. Each entry's `dateKey` is its unique
  // Library key (the date for a primary document - exactly as before - or `x:<id>` for an extra one) so every existing handler keeps working.
  const allEntries = useMemo<LibEntry[]>(() => {
    const notes: Record<string, string | undefined> = {}
    for (const [k, d] of Object.entries(calData)) notes[k] = d.notes
    return buildLibraryEntries(notes, extraDocsList, journalFolders)
  }, [calData, extraDocsList, journalFolders])
  const noteEntries = useMemo(() => allEntries.filter(e => e.kind === 'note'), [allEntries])
  // ordinary Planner documents that v1.330 allowed into a folder: kept visible inside their folder (never hidden or orphaned), removable but never re-addable
  const filedDocEntries = useMemo(() => allEntries.filter(e => e.kind === 'doc' && e.folderId), [allEntries])
  const libraryEntries = useMemo(() => {
    const entries = allEntries.filter(e => e.kind === 'doc')
    // same date -> keep creation order so several documents on one day stay stable
    const cmp = (a: LibEntry, b: LibEntry) => a.docDate.localeCompare(b.docDate) || a.createdAt - b.createdAt || a.key.localeCompare(b.key)
    return libSortOrder === 'newer' ? entries.sort((a, b) => cmp(b, a)) : entries.sort(cmp)
  }, [allEntries, libSortOrder])

  // Navigate to a specific date when requested externally (e.g. after Send to Planner)
  useEffect(() => {
    if (!jumpToDate) return
    setEditorDate(jumpToDate)
    setView('editor')
    onJumpConsumed?.()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpToDate])

  // Main menu -> Notes: Planner Editor -> Library -> Notes (state is adjusted while rendering, the documented pattern; the parent is told in an effect)
  const [seenLibJump, setSeenLibJump] = useState<string | null>(null)
  if ((jumpToLibrary ?? null) !== seenLibJump) {
    setSeenLibJump(jumpToLibrary ?? null)
    if (jumpToLibrary) { setLibTab('notes'); setOpenFolderId(null); setView('library') }
  }
  useEffect(() => {
    if (jumpToLibrary) onLibraryJumpConsumed?.()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpToLibrary])

  // ── ESC key — calendar view only; editor ESC is owned by JournalEditorContent ─
  const escRef = useRef<() => void>(() => {})
  escRef.current = () => {
    if (view !== 'editor') doClose()
    // editor ESC is intercepted by JournalEditorContent's own capture listener
  }
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') escRef.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Persist ───────────────────────────────────────────────────────────────────
  // The editor owns a document's CONTENT; the Library owns its labels/folder. mergeDocMeta re-attaches the stored labelIds/folderId, so an
  // autosave can no longer erase them (it used to drop labelIds on every edit).
  const persistEntry = useCallback((dateKey: string, content: string) => {
    updateDay(dateKey, prev => ({ ...prev, notes: mergeDocMeta(content, prev.notes) }))
    trackFeature('journal_planner_editor')
  }, [updateDay])
  const saveExtraRaw = journalDocs.saveRaw
  const persistExtra = useCallback((id: string) => (_dateKey: string, content: string) => {
    saveExtraRaw(id, content)
    trackFeature('journal_planner_editor')
  }, [saveExtraRaw])

  // ── Navigation ────────────────────────────────────────────────────────────────
  // NOTE: no flush() on navigation — the child editor owns save/discard via its dirty guard
  function doOpenEditor(key: string) {
    if (isExtraKey(key)) {                                   // an extra document / Note: opens in the SAME Planner editor
      const d = journalDocs.docs.find(x => x.id === extraIdOf(key))
      if (!d) return
      setActiveDocId(d.id); setEditorDate(d.dateKey); setSelectedDate(d.dateKey); setView('editor')
      return
    }
    setActiveDocId(null)
    setEditorDate(key)
    setSelectedDate(key)
    setView('editor')
  }

  const editorFlushRef = useRef<(() => void) | null>(null)

  function doGoCalendar() { setView('calendar') }
  function doClose()      { editorFlushRef.current?.(); onClose() }

  // ── Library rename + open handlers ───────────────────────────────────────────
  // Single click/tap now opens the document directly (doOpenEditor, defined
  // above); rename moved entirely into the ⋮ menu's "Rename" action, which
  // reuses this exact same start/commit pair — no duplicate rename system.
  function handleLibRenameStart(dateKey: string, title: string) {
    setSelectedLibEntry(dateKey)
    setRenamingEntry(dateKey)
    setRenameValue(title)
  }
  // One read-modify-write for ANY Library document (a day's primary document or an extra document / Note). The edit is applied to the
  // document's own JSON; its content blocks are never copied or removed.
  function updateEntryDoc(key: string, fn: (doc: JournalDoc) => JournalDoc) {
    const apply = (raw: string | undefined) => JSON.stringify(fn(parseJournalDoc(raw)))
    const id = extraIdOf(key)
    if (id) journalDocs.updateRaw(id, raw => apply(raw))
    else updateDay(key, prev => ({ ...prev, notes: apply(prev.notes) }))
  }
  const rawOfKey = (key: string): string | undefined => {
    const id = extraIdOf(key)
    return id ? journalDocs.docs.find(d => d.id === id)?.raw : calData[key]?.notes
  }
  function commitLibRename(dateKey: string) {
    const trimmed = renameValue.trim()
    updateEntryDoc(dateKey, doc => { const u = { ...doc }; if (trimmed) u.title = trimmed; else delete u.title; return u })
    setRenamingEntry(null)
  }

  // ── Library organization: label assignment ───────────────────────────────────
  // Read-modify-write against the doc's own JSON, exactly like commitLibRename
  // does for `title` — reuses the existing per-day persistence/RLS/cross-device
  // pipeline (updateDay) with zero new sync code for this relationship.
  // v1.349 — Pin to Top / Unpin: one metadata flag in the document's own JSON (like labelIds / folderId), so it rides the existing save + cross-device sync.
  // Content blocks are never touched; mergeDocMeta (META_KEYS) keeps the flag through every editor autosave.
  function togglePin(key: string) {
    updateEntryDoc(key, doc => { const u = { ...doc }; if (u.pinned) delete u.pinned; else u.pinned = true; return u })
  }
  // v1.349 — Send via Email: the document's title is the subject, its readable text the body. Read-only: nothing is saved, marked or changed.
  function emailEntry(key: string) {
    const e = allEntries.find(x => x.key === key)
    shareEmail(docToEmail(rawOfKey(key), e?.title ?? 'XPadite note'))
  }
  function toggleDocLabel(dateKey: string, labelId: string) {
    updateEntryDoc(dateKey, doc => {
      const current = doc.labelIds ?? []
      return { ...doc, labelIds: current.includes(labelId) ? current.filter(id => id !== labelId) : [...current, labelId] }
    })
  }
  // Deleting a label only removes its definition + the assignment on any
  // document that used it — the document's content is never touched.
  function handleDeleteLabel(labelId: string) {
    removeJournalLabel(labelId)
    for (const e of allEntries) {
      if (e.labelIds.includes(labelId)) updateEntryDoc(e.key, doc => ({ ...doc, labelIds: (doc.labelIds ?? []).filter(id => id !== labelId) }))
    }
    if (libCategoryFilter === labelId) setLibCategoryFilter(null)
  }
  function commitCreateLabel() {
    const name = newLabelName.trim()
    if (!name) return
    addJournalLabel({ id: mkId(), name, color: newLabelColor })
    setShowCreateLabel(false)
    setNewLabelName('')
    setNewLabelColor(COLOR_PALETTE[0])
  }

  function enterSelectMode() {
    setIsSelectMode(true)
    setSelectedKeys(new Set())
    setRenamingEntry(null)
  }

  function exitSelectMode() {
    setIsSelectMode(false)
    setSelectedKeys(new Set())
    setIsExportMode(false)
  }

  function enterExportMode() {
    setIsExportMode(true)
    setIsSelectMode(true)
    setSelectedKeys(new Set())
    setRenamingEntry(null)
  }

  function exitExportMode() {
    setIsExportMode(false)
    setIsSelectMode(false)
    setSelectedKeys(new Set())
  }

  async function handleExport(format: 'pdf' | 'docx' | 'txt') {
    if (!exportFormatKeys || exportFormatKeys.length === 0) return
    setIsExporting(true)
    try {
      const entries: ExportEntry[] = exportFormatKeys.flatMap(key => {
        const e = allEntries.find(x => x.dateKey === key)
        return e ? [{ title: e.title, dateKey: e.docDate, notes: rawOfKey(key), year: e.year, month: e.month, day: e.day }] : []
      })
      if (entries.length === 0) return
      const filename = entries.length === 1
        ? makeFilename(entries[0].title, entries[0].dateKey)
        : `XPadite-Journal-Export-${todayKey}`
      if (format === 'txt')  await exportToTxt(entries, filename)
      else if (format === 'pdf')  await exportToPdf(entries, filename)
      else                        await exportToDocx(entries, filename)
      setExportFormatKeys(null)
      exitExportMode()
    } catch (err) {
      console.error('Export failed:', err)
    } finally {
      setIsExporting(false)
    }
  }

  function toggleSelectKey(key: string) {
    setSelectedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function commitDeleteMany(keys: string[]) {
    const extraIds: string[] = []
    for (const key of keys) {
      const id = extraIdOf(key)
      if (id) extraIds.push(id)
      else updateDay(key, prev => ({ ...prev, notes: '' }))
      if (renamingEntry === key) setRenamingEntry(null)
      if (selectedLibEntry === key) setSelectedLibEntry(null)
    }
    if (extraIds.length) {
      journalDocs.deleteDocs(extraIds).then(ok => { if (!ok) setToast('⚠ Removed on this device, but the cloud delete did not go through - it will retry automatically') })
      if (activeDocId && extraIds.includes(activeDocId)) setActiveDocId(null)
    }
    setDeleteConfirmKeys(null)
    exitSelectMode()
  }

  // v1.333 - "Delete Selected" for the CURRENT view. Documents keep their own confirmation; in Notes a dedicated one counts Notes and folders. Deleting a folder
  // keeps its contents (they are un-filed first - the existing rule); nothing is ever deleted recursively.
  function requestDeleteSelected() {
    if (scopedSelected.length === 0) return
    if (libTab === 'documents') { setDeleteConfirmKeys(scopedSelected); return }
    setDeleteSel({ folders: scopedSelected.filter(k => k.startsWith('folder:')).map(k => k.slice(7)), notes: scopedSelected.filter(k => !k.startsWith('folder:')) })
  }
  function commitDeleteSelection(sel: { notes: string[]; folders: string[] }) {
    // re-check against the live data: an item another device already removed is simply skipped, and reported as such
    const notes = sel.notes.filter(k => noteEntries.some(n => n.key === k && scopeKeys.has(k)))
    const folders = sel.folders.filter(id => journalFolders.some(f => f.id === id))
    const skipped = sel.notes.length + sel.folders.length - notes.length - folders.length
    const folderCloud = folders.map(id => deleteFolderSafely(id))
    const ids = notes.map(extraIdOf).filter((x): x is string => !!x)
    // the items disappear here at once, but "Deleted" is announced ONLY after the server confirms; a failure gets one warning instead (Note deletes are kept and retried)
    const noteCloud = ids.length ? journalDocs.deleteDocs(ids) : Promise.resolve(true)
    if (activeDocId && ids.includes(activeDocId)) setActiveDocId(null)
    setDeleteSel(null)
    exitSelectMode()
    const done = notes.length + folders.length
    Promise.all([noteCloud, ...folderCloud]).then(oks => {
      if (oks.every(Boolean)) setToast(skipped > 0 ? `Deleted ${done} of ${done + skipped} - ${skipped} no longer existed` : `Deleted ${done} ${done === 1 ? 'item' : 'items'}`)
      else setToast(oks[0] === false && ids.length ? '⚠ Removed on this device, but the cloud delete did not go through - it will retry automatically' : FOLDER_DELETE_FAILED)
    })
  }

  // -- v1.330: extra documents, Notes, folders ------------------------------------------------------------------------------------------
  function createExtra(kind: 'doc' | 'note') {
    if (journalDocs.status === 'unavailable') { setToast('Notes and extra documents need a one-time database update first'); return }
    // 'doc' = a NEW independent document on the day being edited (never another section of the current one); 'note' = a new single-section Note.
    const d = journalDocs.createDoc(kind, kind === 'note' ? todayKey : editorDate)
    setActiveDocId(d.id); setEditorDate(d.dateKey); setSelectedDate(d.dateKey); setView('editor')
  }
  function moveDocs(keys: string[], folderId: string | null) {
    // Only the document's folder field changes: no copy is made and no content is touched. A document already there is left alone.
    // Folders organise NOTES only: an ordinary Planner document can be taken OUT of a folder (v1.330 allowed them in) but never moved INTO one.
    let refused = false
    for (const key of keys) {
      const cur = allEntries.find(e => e.key === key)
      if (folderId && cur?.kind !== 'note') { refused = true; continue }
      if ((cur?.folderId ?? null) === folderId) continue
      updateEntryDoc(key, doc => { const u = { ...doc }; if (folderId) u.folderId = folderId; else delete u.folderId; return u })
    }
    setMoveKeys(null)
    if (refused) { setToast('Only Notes can be moved into folders'); return }
    setToast(folderId ? `Moved to \u201C${journalFolders.find(f => f.id === folderId)?.name ?? 'folder'}\u201D` : 'Removed from folder')
  }
  function createFolder(name: string): string {
    const id = mkId()
    addJournalFolder({ id, name, createdAt: Date.now() })
    return id
  }
  function deleteFolderSafely(id: string): Promise<boolean> {
    // Safe deletion: every document in the folder is un-filed FIRST (kept, content untouched); only then is the folder itself removed.
    for (const key of docsToUnfile(allEntries, id)) updateEntryDoc(key, doc => { const u = { ...doc }; delete u.folderId; return u })
    const cloud = removeJournalFolder(id)
    if (openFolderId === id) setOpenFolderId(null)
    setDeleteFolderId(null)
    return cloud
  }
  const FOLDER_DELETE_FAILED = '⚠ Folder removed on this device, but the cloud delete did not go through - it may reappear after a refresh. Your Notes are safe.'
  const dragProps = (key: string): DragProps => !finePointer ? {} : ({
    draggable: true,
    onDragStart: e => { e.dataTransfer.setData('text/xp-doc', key); e.dataTransfer.effectAllowed = 'move'; setDragKey(key) },
    onDragEnd: () => setDragKey(null),
  })
  const onDropOnFolder = (key: string, folderId: string | null) => { setDragKey(null); moveDocs([key], folderId) }
  const dragFooter = (currentFolderId: string | null, bleedX: number, bleedBottom: number) => dragKey
    ? <DragTray isDark={isDark} folders={journalFolders} currentFolderId={currentFolderId} bleedX={bleedX} bleedBottom={bleedBottom} onDrop={fid => onDropOnFolder(dragKey, fid)} />
    : null
  // if the document the editor was on disappears (deleted on another device) the editor simply falls back to the day's own document
  const activeExtra = activeDocId ? journalDocs.docs.find(d => d.id === activeDocId) ?? null : null
  const activeExtraId = activeExtra ? activeExtra.id : null
  // bound to ONE document id (a pending autosave of document A can never land in document B) and stable, so the editor's memoised blocks stay memoised
  const extraPersist = useMemo(() => (activeExtraId ? persistExtra(activeExtraId) : null), [activeExtraId, persistExtra])

  // ── v1.364 — Pinned quick access (entry / section / Note): derived from the stored documents; see journalPins.ts / useQuickPins.ts ──
  const { pinnedDocKeys: quickPinnedDocKeys, toggleQuickPin, editorProps: quickPinEditorProps } = useQuickPins({
    calData, extraDocs: extraDocsList, rawOfKey, updateEntryDoc, openDocument: doOpenEditor, openKey: activeDocId ? extraKey(activeDocId) : editorDate, notify: setToast,
  })

  function navigateDay(delta: number) {
    const key = shiftDay(editorDate, delta)
    setActiveDocId(null)
    setEditorDate(key)
    setSelectedDate(key)
  }

  function navigateToday() {
    setActiveDocId(null)
    setEditorDate(todayKey)
    setSelectedDate(todayKey)
    setCalYear(todayDate.getFullYear())
  }

  function handleDayClick(dateKey: string) {
    if (selectedDate === dateKey) doOpenEditor(dateKey)
    else setSelectedDate(dateKey)
  }

  function handleDayDoubleClick(dateKey: string) { doOpenEditor(dateKey) }

  function toggleQ(label: string) {
    setOpenQ(prev => ({ ...prev, [label]: !prev[label] }))
  }

  function toggleMobileMonth(m: number) {
    setOpenMobileMonths(prev => {
      const next = new Set(prev)
      if (next.has(m)) next.delete(m)
      else next.add(m)
      return next
    })
  }

  function toggleMobileQuarter(label: string) {
    setOpenMobileQuarters(prev => ({ ...prev, [label]: !prev[label] }))
  }

  // Reset mobile month/quarter expansion when the viewed year changes
  useEffect(() => {
    const isCurrentYear = calYear === todayDate.getFullYear()
    setOpenMobileMonths(new Set(isCurrentYear ? [todayDate.getMonth()] : []))
    setOpenMobileQuarters({ Q1: true, Q2: true, Q3: true, Q4: true })
  }, [calYear, todayDate])

  // Close more menu on any outside click
  useEffect(() => {
    if (!showMoreMenu) return
    const close = () => setShowMoreMenu(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [showMoreMenu])

  const getEntrySummaries = useCallback((key: string): JournalEntrySummary[] => {
    const id = extraIdOf(key)
    return getJournalEntrySummaries(id ? extraDocsList.find(d => d.id === id)?.raw : calData[key]?.notes)
  }, [calData, extraDocsList])

  // ── Library entries — all dates with journal content ────────────────────────
  // (allEntries / noteEntries / libraryEntries are declared at the top of the component, before the handlers that use them)

  // Month/Year (from the "All" date filter) AND Labels (independent, from
  // "🏷 Labels ▾") combine — e.g. newer Priority docs in September 2026 —
  // without either resetting the other.
  const filteredLibraryEntries = useMemo(() => {
    return libraryEntries.filter(e => {
      if (libMonthYearFilter !== null && (e.month !== libMonthYearFilter.month || e.year !== libMonthYearFilter.year)) return false
      if (libCategoryFilter !== null && !e.labelIds.includes(libCategoryFilter)) return false
      return true
    })
  }, [libraryEntries, libMonthYearFilter, libCategoryFilter])

  // v1.333 - SELECTION SCOPE. Delete Selected works inside whatever the Library is showing: the documents list, the Notes root (unfiled Notes + folders) or
  // ONE folder (its Notes). A key can only act if it is in the CURRENT scope, so a selection left over from another view can never delete a hidden item.
  const scopeKeys: Set<string> = libTab === 'documents' ? new Set(filteredLibraryEntries.map(e => e.dateKey))
    : openFolderId ? new Set(noteEntries.filter(n => n.folderId === openFolderId).map(n => n.key))
    : new Set([...noteEntries.filter(n => !n.folderId).map(n => n.key), ...journalFolders.map(fo => folderSelKey(fo.id))])
  const scopedSelected = [...selectedKeys].filter(k => scopeKeys.has(k))
  const [deleteSel, setDeleteSel] = useState<{ notes: string[]; folders: string[] } | null>(null)
  const openFolder = libTab === 'notes' && openFolderId ? journalFolders.find(f => f.id === openFolderId) ?? null : null

  // ── Month grouping — same pattern Gallery's own monthGroups/isMonthExpanded/
  // toggleMonth already use (see GalleryModal.tsx), just keyed off each
  // entry's own year/month instead of a createdAt timestamp. idx 0 is always
  // the chronologically latest group regardless of libSortOrder, since groups
  // themselves are always sorted newest-first here independent of how
  // entries within filteredLibraryEntries happen to be ordered.
  const libMonthGroups = useMemo(() => {
    const map = new Map<string, typeof filteredLibraryEntries>()
    filteredLibraryEntries.filter(e => !e.pinned).forEach(e => {
      const k = `${e.year}-${String(e.month).padStart(2, '0')}`
      if (!map.has(k)) map.set(k, [])
      map.get(k)!.push(e)
    })
    const months = [...map.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, entries]) => ({ key, label: `${MONTH_NAMES[entries[0].month]} ${entries[0].year}`, entries }))
    // v1.349: pinned documents (already filtered by the active month/label filters) lead the list as ONE group, each shown once, in the view's own order
    const pinned = filteredLibraryEntries.filter(e => e.pinned)
    return pinned.length > 0 ? [{ key: PINNED_GROUP, label: '📌 Pinned', entries: pinned }, ...months] : months
  }, [filteredLibraryEntries])

  const [libMonthOverrides, setLibMonthOverrides] = useState<Map<string, boolean>>(new Map())
  function isLibMonthExpanded(key: string, idx: number): boolean {
    if (libMonthOverrides.has(key)) return libMonthOverrides.get(key)!
    if (key === PINNED_GROUP) return true
    return idx === (libMonthGroups[0]?.key === PINNED_GROUP ? 1 : 0)   // the latest MONTH stays open by default, with or without the Pinned group above it
  }
  function toggleLibMonth(key: string, idx: number) {
    setLibMonthOverrides(prev => { const next = new Map(prev); next.set(key, !isLibMonthExpanded(key, idx)); return next })
  }

  // Shared month-section header for all 4 Library view modes below — `spanStyle`
  // is the one thing that differs per mode's own layout (a CSS-grid row needs
  // gridColumn:'1/-1' to span full width; a flex-wrap row needs width:'100%'
  // to force a line break; a column flex needs neither).
  function renderLibMonthHeader(group: { key: string; label: string; entries: typeof filteredLibraryEntries }, idx: number, expanded: boolean, spanStyle?: React.CSSProperties) {
    return (
      <button
        key={`lib-month-${group.key}`}
        onClick={() => toggleLibMonth(group.key, idx)}
        style={{
          ...spanStyle,
          display: 'flex', alignItems: 'center', gap: 6,
          padding: '4px 2px', marginBottom: 8, marginTop: idx === 0 ? 0 : 14,
          background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', width: spanStyle?.width ?? '100%',
        }}
      >
        <span style={{ color: isDark ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.45)' }}><Chevron open={expanded} /></span>
        <h3 style={{ fontSize: 13, fontWeight: 600, margin: 0, color: isDark ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.85)' }}>{group.label}</h3>
        <span style={{ fontSize: 10.5, color: muted }}>{group.entries.length} {group.entries.length === 1 ? 'document' : 'documents'}</span>
      </button>
    )
  }

  // All categories (built-in + custom), for rendering dots/checkmarks and
  // resolving a labelId to its display color.
  const allCategories = useMemo<LibraryCategory[]>(() => [
    ...BUILTIN_CATEGORIES,
    ...journalLabels.map(l => ({ id: l.id, name: l.name, color: resolveLabelColor(l.color) })),
  ], [journalLabels])

  // Mirrors ActivityForm's isPreset/isSavedCustom/isCustomColor: the rainbow
  // swatch in the Create Label modal only shows the live color while it's
  // genuinely custom (not already one of the presets or saved custom colors).
  const isCustomLabelColor =
    !COLOR_PALETTE.some(c => normalizeHexColor(c) === normalizeHexColor(newLabelColor)) &&
    !customColors.some(c => normalizeHexColor(c) === normalizeHexColor(newLabelColor))

  // ── Scroll to today's quarter/month on calendar open (and on Today pill click) ─
  const calContentRef  = useRef<HTMLDivElement>(null)
  const calMobileRef   = useRef<HTMLDivElement>(null)
  const scrollToCurrentQuarter = useCallback(() => {
    requestAnimationFrame(() => {
      // Desktop: scroll to today's quarter section
      const q = QUARTERS.find(q => q.months.includes(todayDate.getMonth()))
      if (q) {
        const el = document.getElementById(`xp-j-q-${q.label}`)
        if (el && calContentRef.current) calContentRef.current.scrollTop = el.offsetTop - 12
      }
      // Mobile: scroll so the current month header sits at the top of the scroll area.
      // getBoundingClientRect() is used to avoid offsetParent chain inaccuracies.
      const mEl = document.getElementById(`xp-jcal-mob-m-${todayDate.getMonth()}`)
      const container = calMobileRef.current
      if (mEl && container) {
        const elTop = mEl.getBoundingClientRect().top
        const containerTop = container.getBoundingClientRect().top
        container.scrollTop = container.scrollTop + (elTop - containerTop)
      }
    })
  }, [todayDate])
  useEffect(() => {
    if (view !== 'calendar') return
    scrollToCurrentQuarter()
  }, [view, todayDate, scrollToCurrentQuarter])

  // Journal Calendar TODAY pill — return to the current year and re-sync scroll
  function goToTodayCalendar() {
    setCalYear(todayDate.getFullYear())
    scrollToCurrentQuarter()
  }

  // ── Theme ─────────────────────────────────────────────────────────────────────
  // Match Dashboard exactly: rgba(9,4,22,0.99) dark / var(--xp-bg3) light
  const shellBg = isDark ? 'rgba(9,4,22,0.99)' : 'var(--xp-bg3)'
  const bdr     = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'
  const muted   = isDark ? 'rgba(255,255,255,0.38)' : 'rgba(0,0,0,0.36)'

  // ═══════════════════════════════════════════════════════════════════════════
  // CALENDAR VIEW
  // ═══════════════════════════════════════════════════════════════════════════

  const calendarView = (
    <>
      {/* Header — centered title, Dashboard-style buttons */}
      <div
        className="xp-j-hdr"
        style={{
          height: 52,
          display: 'flex', alignItems: 'center',
          padding: '0 20px',
          flexShrink: 0,
          position: 'relative',
          borderBottom: '0.5px solid rgba(255,255,255,0.06)',
        }}
      >
        {/* Back — hidden on desktop/tablet; mobile only via bottom nav */}
        <button
          onClick={doClose}
          className="hidden items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-medium hover:opacity-80 flex-shrink-0"
          style={{ position: 'absolute', left: 20, background: 'rgba(255,255,255,0.08)', border: '0.5px solid rgba(255,255,255,0.15)', color: 'rgba(255,255,255,0.80)' }}
        >
          ← Back
        </button>

        {/* Centered: XPadite signature triangles flanking the title */}
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <button
              onClick={() => setCalYear(y => y - 1)}
              title="Previous year"
              style={{
                width: 32, height: 32, flexShrink: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'transparent', border: 'none',
                color: '#fff', cursor: 'pointer', padding: 0,
                transition: 'opacity 120ms, transform 80ms',
              }}
              onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.opacity = '0.7' }}
              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.opacity = '1' }}
              onMouseDown={e => { (e.currentTarget as HTMLButtonElement).style.transform = 'scale(0.88)' }}
              onMouseUp={e => { (e.currentTarget as HTMLButtonElement).style.transform = 'scale(1)' }}
            >
              <svg width="9" height="12" viewBox="0 0 9 12" fill="#fff" aria-hidden="true">
                <path d="M9 0 L0 6 L9 12 Z" />
              </svg>
            </button>

            <span style={{ color: '#fff', fontSize: 15, fontWeight: 700, letterSpacing: '-0.01em', lineHeight: 1 }}>
              Planner/Journal {calYear}
            </span>

            <button
              onClick={() => setCalYear(y => y + 1)}
              title="Next year"
              style={{
                width: 32, height: 32, flexShrink: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'transparent', border: 'none',
                color: '#fff', cursor: 'pointer', padding: 0,
                transition: 'opacity 120ms, transform 80ms',
              }}
              onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.opacity = '0.7' }}
              onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.opacity = '1' }}
              onMouseDown={e => { (e.currentTarget as HTMLButtonElement).style.transform = 'scale(0.88)' }}
              onMouseUp={e => { (e.currentTarget as HTMLButtonElement).style.transform = 'scale(1)' }}
            >
              <svg width="9" height="12" viewBox="0 0 9 12" fill="#fff" aria-hidden="true">
                <path d="M0 0 L9 6 L0 12 Z" />
              </svg>
            </button>
          </div>
        </div>

        {/* Right: Today pill (all devices, only when away from current year) + Close (desktop/tablet only) */}
        <div style={{ position: 'absolute', right: 20, display: 'flex', alignItems: 'center', gap: 6 }}>
          {calYear !== todayDate.getFullYear() && (
            <button
              onClick={goToTodayCalendar}
              title="Go to today"
              style={{
                padding: '3px 8px', borderRadius: 20, border: '0.5px solid rgba(255,255,255,0.22)',
                background: 'transparent', color: 'rgba(255,255,255,0.60)',
                fontSize: 11, cursor: 'pointer', flexShrink: 0,
              }}
            >
              Today
            </button>
          )}
          <PlannerHeaderButtons maximized={maximized} onToggleMaximize={desktop ? () => setMaxRequested(m => !m) : undefined} onClose={doClose} />
        </div>
      </div>

      {/* Quarterly calendar content — desktop/tablet only */}
      <div ref={calContentRef} className="xp-jcal-quarters" style={{ flex: 1, overflowY: 'auto', padding: '14px 20px 28px' }}>
        {QUARTERS.map(q => {
          const isOpen = openQ[q.label]
          return (
            <div
              key={q.label}
              id={`xp-j-q-${q.label}`}
              style={{ marginBottom: 12, borderBottom: `0.5px solid ${bdr}`, paddingBottom: 4 }}
            >
              {/* Quarter header — matches CalendarSection.tsx style */}
              <button
                onClick={() => toggleQ(q.label)}
                className="w-full flex items-center gap-2 px-3 py-2 text-left transition-colors"
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--xp-txt2)' }}
              >
                <Chevron open={isOpen} />
                <span className="text-xs font-semibold" style={{ color: 'var(--xp-acc)' }}>
                  {q.label}
                </span>
                <span className="text-[10px]" style={{ color: 'var(--xp-txt3)' }}>
                  {calYear}
                </span>
                <div style={{ flex: 1, height: '0.5px', background: bdr, marginLeft: 4 }} />
              </button>

              {/* Month grid */}
              {isOpen && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, paddingTop: 4, paddingBottom: 8 }}>
                  {q.months.map(m => (
                    <JournalMonthCard
                      key={m}
                      year={calYear}
                      month={m}
                      todayKey={todayKey}
                      selectedDate={selectedDate}
                      getEntrySummaries={getEntrySummaries}
                      isDark={isDark}
                      onDayClick={handleDayClick}
                      onDayDoubleClick={handleDayDoubleClick}
                    />
                  ))}
                </div>
              )}
            </div>
          )
        })}

        <div style={{ textAlign: 'center', paddingTop: 4 }}>
          <span style={{ fontSize: 11, color: muted }}>
            Double-click a date to open the journal editor
          </span>
        </div>
      </div>

      {/* Mobile-only: collapsible Q/month accordion */}
      <div ref={calMobileRef} className="xp-jcal-mobile-grid" style={{ flex: 1, overflowY: 'auto', padding: '6px 12px 20px' }}>
        {QUARTERS.map(q => {
          const isQOpen = openMobileQuarters[q.label]
          return (
          <div key={q.label} style={{ marginBottom: 8 }}>
            {/* Quarter header — collapsible */}
            <button
              onClick={() => toggleMobileQuarter(q.label)}
              style={{
                display: 'flex', alignItems: 'center', gap: 6,
                width: '100%', padding: '8px 2px 5px',
                background: 'none', border: 'none', cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              <svg
                width="9" height="9" viewBox="0 0 10 10"
                style={{
                  flexShrink: 0,
                  transform: isQOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                  transition: 'transform 150ms',
                  color: 'var(--xp-acc)',
                }}
              >
                <polyline points="3,1 8,5 3,9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--xp-acc)', letterSpacing: '0.03em' }}>
                {q.label}
              </span>
              <span style={{ fontSize: 10, color: muted }}>— {calYear}</span>
              <div style={{ flex: 1, height: '0.5px', background: bdr, marginLeft: 2 }} />
            </button>

            {/* Month rows — shown only when quarter is open */}
            {isQOpen && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              {q.months.map(m => {
                const isOpen = openMobileMonths.has(m)
                const isCurrentM = m === todayDate.getMonth() && calYear === todayDate.getFullYear()
                return (
                  <div key={m} id={`xp-jcal-mob-m-${m}`}>
                    {/* Month header row */}
                    <button
                      onClick={() => toggleMobileMonth(m)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 8,
                        width: '100%', padding: '8px 10px',
                        borderRadius: isOpen ? '8px 8px 0 0' : 8,
                        background: isOpen
                          ? (isDark ? 'rgba(124,58,237,0.18)' : 'rgba(124,58,237,0.09)')
                          : (isDark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.65)'),
                        border: `0.5px solid ${isOpen
                          ? 'rgba(124,58,237,0.38)'
                          : (isDark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.09)')}`,
                        ...(isOpen ? { borderBottom: 'none' } : {}),
                        cursor: 'pointer', textAlign: 'left',
                        transition: 'background 120ms',
                      }}
                    >
                      <svg
                        width="10" height="10" viewBox="0 0 10 10"
                        style={{
                          flexShrink: 0,
                          transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
                          transition: 'transform 150ms',
                          color: isOpen ? '#7c3aed' : (isDark ? 'rgba(255,255,255,0.42)' : 'rgba(0,0,0,0.32)'),
                        }}
                      >
                        <polyline points="3,1 8,5 3,9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      <span style={{
                        fontSize: 12, fontWeight: isOpen ? 600 : 400,
                        color: isCurrentM
                          ? '#7c3aed'
                          : isOpen
                          ? (isDark ? '#c4b5fd' : '#5b21b6')
                          : (isDark ? 'rgba(255,255,255,0.78)' : 'rgba(0,0,0,0.65)'),
                        transition: 'color 120ms',
                      }}>
                        {MONTH_NAMES[m]}
                      </span>
                      {isCurrentM && (
                        <span style={{
                          fontSize: 8, fontWeight: 600,
                          color: '#7c3aed',
                          background: isDark ? 'rgba(124,58,237,0.18)' : 'rgba(124,58,237,0.10)',
                          border: '0.5px solid rgba(124,58,237,0.28)',
                          borderRadius: 4, padding: '1px 5px', lineHeight: 1.5,
                          marginLeft: 2,
                        }}>
                          Now
                        </span>
                      )}
                    </button>

                    {/* Expanded calendar */}
                    {isOpen && (
                      <div style={{
                        border: '0.5px solid rgba(124,58,237,0.38)',
                        borderTop: 'none',
                        borderRadius: '0 0 8px 8px',
                        overflow: 'hidden',
                        background: isDark ? 'rgba(124,58,237,0.04)' : 'rgba(248,245,255,0.80)',
                      }}>
                        <JournalMonthCard
                          year={calYear}
                          month={m}
                          todayKey={todayKey}
                          selectedDate={selectedDate}
                          getEntrySummaries={getEntrySummaries}
                          isDark={isDark}
                          onDayClick={handleDayClick}
                          onDayDoubleClick={handleDayDoubleClick}
                          embedded
                        />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            )}
          </div>
          )
        })}
        <div style={{ textAlign: 'center', paddingTop: 8, paddingBottom: 4 }}>
          <span style={{ fontSize: 11, color: muted }}>
            Tap a date to open the journal editor
          </span>
        </div>
      </div>

      {/* ── Bottom view-nav bar ───────────────────────────────────────────── */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
        padding: '10px 16px', flexShrink: 0,
        borderTop: '0.5px solid rgba(124,58,237,0.20)',
        background: 'rgba(8,20,58,0.98)',
        boxShadow: 'inset 0 1px 0 rgba(124,58,237,0.10), 0 -6px 24px rgba(0,0,0,0.40)',
      }}>
        {([
          { key: 'calendar' as const, icon: '📅', label: 'Journal Calendar', action: () => setView('calendar') },
          { key: 'library'  as const, icon: '📚', label: 'Library',          action: () => { setLibTab('documents'); setOpenFolderId(null); setView('library') }  },
          { key: 'editor'   as const, icon: '✏️', label: 'Editor',           action: () => setView('editor')   },
        ]).map(item => {
          const active = view === item.key
          return (
            <button
              key={item.key}
              onClick={item.action}
              className={`xp-jws-nav-btn${active ? ' xp-jws-nav-active' : ''}`}
              style={{
                // Matches the Planner Editor's own nav row exactly (dockBtn()
                // in JournalEditorContent.tsx) — no display:flex/gap box model
                // on the button itself (that was the actual height mismatch;
                // the Editor's buttons just lay out their text content
                // directly), plus the same radius/whiteSpace/flexShrink.
                padding: '5px 11px', borderRadius: 7,
                fontSize: 12, fontWeight: active ? 600 : 400,
                cursor: 'pointer',
                background: active ? 'rgba(124,58,237,0.18)' : 'rgba(124,58,237,0.06)',
                border: `0.5px solid ${active ? 'rgba(124,58,237,0.40)' : 'rgba(124,58,237,0.16)'}`,
                color: active ? '#a78bfa' : 'rgba(255,255,255,0.55)',
                transition: 'all 120ms', flexShrink: 0, whiteSpace: 'nowrap',
              }}
            >
              {item.icon} {item.label}
            </button>
          )
        })}
        {/* Mic slot — mobile only, disabled when not in Editor view */}
        <button
          className="xp-jws-mic-nav xp-jws-nav-btn"
          disabled
          style={{
            padding: '5px 11px', borderRadius: 7,
            fontSize: 12, fontWeight: 400,
            cursor: 'not-allowed',
            background: 'rgba(124,58,237,0.06)',
            border: '0.5px solid rgba(124,58,237,0.16)',
            color: 'rgba(255,255,255,0.55)',
            opacity: 0.35, flexShrink: 0, whiteSpace: 'nowrap',
          }}
          title="Microphone (available in Editor)"
        >🎙 Mic</button>
      </div>
    </>
  )

  // ═══════════════════════════════════════════════════════════════════════════
  // LIBRARY VIEW
  // ═══════════════════════════════════════════════════════════════════════════

  const libraryView = (
    <>
      {/* Header */}
      <div
        className="xp-j-hdr"
        style={{
          height: 52,
          display: 'flex', alignItems: 'center',
          padding: '0 20px',
          flexShrink: 0,
          position: 'relative',
          borderBottom: '0.5px solid rgba(255,255,255,0.06)',
        }}
      >
        <button
          onClick={() => setView('calendar')}
          className="hidden items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg font-medium hover:opacity-80 flex-shrink-0"
          style={{ position: 'absolute', left: 20, background: 'rgba(255,255,255,0.08)', border: '0.5px solid rgba(255,255,255,0.15)', color: 'rgba(255,255,255,0.80)' }}
        >
          ← Back
        </button>

        {/* v1.333 - the ONLY back control inside Notes: from a folder it returns to the Notes root. Hidden everywhere else. */}
        {openFolder && (
          <button
            type="button" data-testid="library-header-back" aria-label="Back to Notes" title="Back to Notes"
            onClick={() => { exitSelectMode(); setOpenFolderId(null) }}
            style={{ position: 'absolute', left: 12, width: 38, height: 38, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0,
              background: 'rgba(255,255,255,0.14)', border: '0.5px solid rgba(255,255,255,0.28)', color: '#fff' }}
          >
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M12 4 6 10l6 6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        )}

        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minWidth: 0, padding: openFolder ? '0 52px' : 0 }}>
          <span style={{ color: '#fff', fontSize: 15, fontWeight: 700, letterSpacing: '-0.01em' }}>
            📚 Library
          </span>
          {openFolder && (
            <span data-testid="library-header-folder" style={{ color: 'rgba(255,255,255,0.78)', fontSize: 11, lineHeight: 1.2, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>📁 {openFolder.name}</span>
          )}
        </div>

        {/* Maximize/Restore + Close — round, same as the Editor tab (Close hidden on mobile: the bottom nav handles it) */}
        <div style={{ position: 'absolute', right: 20 }}>
          <PlannerHeaderButtons maximized={maximized} onToggleMaximize={desktop ? () => setMaxRequested(m => !m) : undefined} onClose={doClose} />
        </div>
      </div>

      {/* Controls bar — wraps to a second line on narrow viewports instead of scrolling,
          so the "⋮ More menu" dropdown (which opens downward, below the bar) never gets
          clipped by a scroll container; this keeps everything on-screen with no page overflow. */}
      <div style={{
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 3,
        padding: '7px 8px', flexShrink: 0, minHeight: 44,
        borderBottom: `0.5px solid ${bdr}`,
        background: isSelectMode
          ? isExportMode
            ? (isDark ? 'rgba(124,58,237,0.08)' : 'rgba(124,58,237,0.04)')
            : (isDark ? 'rgba(239,68,68,0.06)' : 'rgba(239,68,68,0.04)')
          : (isDark ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.02)'),
        transition: 'background 180ms',
      }}>
        {isSelectMode ? (
          /* ── Selection mode (delete or export) ── */
          <>
            <button
              onClick={isExportMode ? exitExportMode : exitSelectMode}
              data-testid="select-cancel"
              style={{
                padding: '5px 12px', borderRadius: 7, fontSize: 12, fontWeight: 500,
                cursor: 'pointer', flexShrink: 0,
                background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)',
                border: `0.5px solid ${isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)'}`,
                color: isDark ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.65)',
              }}
            >Cancel</button>
            <span style={{
              flex: 1, textAlign: 'center', fontSize: 12, fontWeight: 600,
              color: isDark ? 'rgba(255,255,255,0.82)' : 'rgba(0,0,0,0.72)',
            }}>
              {scopedSelected.length} selected
            </span>
            {isExportMode ? (
              <button
                onClick={() => { if (scopedSelected.length > 0) setExportFormatKeys(scopedSelected) }}
                disabled={scopedSelected.length === 0}
                style={{
                  padding: '5px 14px', borderRadius: 7, fontSize: 12, fontWeight: 600,
                  cursor: selectedKeys.size > 0 ? 'pointer' : 'default', flexShrink: 0,
                  background: selectedKeys.size > 0 ? 'rgba(124,58,237,0.88)' : 'rgba(124,58,237,0.14)',
                  border: `0.5px solid ${selectedKeys.size > 0 ? 'rgba(124,58,237,0.60)' : 'rgba(124,58,237,0.22)'}`,
                  color: selectedKeys.size > 0 ? '#fff' : 'rgba(124,58,237,0.38)',
                  transition: 'background 180ms, color 180ms',
                }}
              >Export</button>
            ) : (
              <button
                onClick={requestDeleteSelected}
                disabled={scopedSelected.length === 0}
                data-testid="delete-selected-btn"
                style={{
                  padding: '5px 14px', borderRadius: 7, fontSize: 12, fontWeight: 600,
                  cursor: scopedSelected.length > 0 ? 'pointer' : 'default', flexShrink: 0,
                  background: scopedSelected.length > 0 ? 'rgba(239,68,68,0.88)' : 'rgba(239,68,68,0.14)',
                  border: `0.5px solid ${scopedSelected.length > 0 ? 'rgba(239,68,68,0.60)' : 'rgba(239,68,68,0.22)'}`,
                  color: scopedSelected.length > 0 ? '#fff' : 'rgba(239,68,68,0.38)',
                  transition: 'background 180ms, color 180ms',
                }}
              >Delete Selected</button>
            )}
          </>
        ) : (
          /* ── Normal mode: View | Sort | Month | Delete | ⋮ ── */
          <>
            {/* Shared select style */}
            {(() => {
              const ss: React.CSSProperties = {
                padding: '4px 4px', borderRadius: 6, fontSize: 11, fontWeight: 500,
                cursor: 'pointer', flexShrink: 0, outline: 'none', minWidth: 0,
                border: `0.5px solid ${isDark ? 'rgba(124,58,237,0.32)' : 'rgba(124,58,237,0.28)'}`,
                background: isDark ? 'rgba(124,58,237,0.12)' : 'rgba(124,58,237,0.06)',
                color: isDark ? '#c4b5fd' : '#7c3aed',
              }
              return (
                <>
                  {/* Default/Sort — desktop/tablet keep the exact native <select> as
                      before; Mobile only swaps in a custom XPadite popover (same
                      options, same onChange) so it never opens the OS's native sheet. */}
                  <ResponsiveToolbarSelect
                    isDark={isDark} bdr={bdr}
                    value={libViewMode}
                    onChange={v => { setLibViewMode(v); setLibTab('documents') }}
                    onActivate={() => setLibTab('documents')}
                    style={{ ...ss, maxWidth: 62 }}
                    title="View mode"
                    options={[
                      { value: 'compact', label: 'Default' },
                      { value: 'detail', label: 'Detail' },
                      { value: 'tile', label: 'Tile' },
                      { value: 'thumbnail', label: 'Thumb' },
                    ]}
                  />
                  <ResponsiveToolbarSelect
                    isDark={isDark} bdr={bdr}
                    value={libSortOrder}
                    onChange={v => { setLibSortOrder(v); setLibTab('documents') }}
                    onActivate={() => setLibTab('documents')}
                    style={{ ...ss, maxWidth: 60 }}
                    title="Sort order"
                    options={[
                      { value: 'newer', label: '↓ Newer' },
                      { value: 'older', label: '↑ Older' },
                    ]}
                  />
                  {/* "All" — pure date filtering (All Documents, or a specific month/year
                      via the month-grid picker below), never mixed with Folders. */}
                  <DateFilterDropdown
                    isDark={isDark} bdr={bdr}
                    filter={libMonthYearFilter}
                    returnsToDocuments={libTab === 'notes'}
                    onSelectAll={() => { setLibMonthYearFilter(null); setLibTab('documents') }}
                    onSelectMonth={(year, month) => { setLibMonthYearFilter({ year, month }); setLibTab('documents') }}
                  />

                  {/* 🏷 Labels — FILTERS the Library (finding documents), distinct from the
                      per-document ⋮ → Labels menu which ASSIGNS labels. A custom XPadite
                      popover (not a native <select>) so it looks and behaves the same on every
                      device instead of falling back to the OS's native picker sheet on Mobile.
                      Exclusively for labels — "+ New Label" opens label creation; Folders are
                      never listed here. */}
                  <CategoryFilterDropdown
                    isDark={isDark} bdr={bdr}
                    categoryFilter={libCategoryFilter}
                    categories={allCategories}
                    onActivate={() => { setLibTab('documents'); setOpenFolderId(null) }}
                    onSelectCategory={id => { setLibCategoryFilter(id); setLibTab('documents'); setOpenFolderId(null) }}
                    onCreateLabel={() => setShowCreateLabel(true)}
                  />
                  {/* v1.332 - Notes is a direct Library tab (after Labels): it swaps the content area to the Notes collection (folders + Notes).
                      Choosing Default / Newer / All / Labels (or the Library button below) returns to the documents. */}
                  <button
                    type="button" data-testid="library-notes-tab" aria-pressed={libTab === 'notes'}
                    onClick={() => { setLibTab('notes'); setOpenFolderId(null) }}
                    style={{
                      ...ss, padding: '4px 9px', fontWeight: 700, whiteSpace: 'nowrap',
                      ...(libTab === 'notes'
                        ? { background: '#7c3aed', color: '#ffffff', border: '0.5px solid #a78bfa', boxShadow: '0 0 0 2px rgba(124,58,237,0.28)' }
                        : null),
                    }}
                  >Notes</button>
                </>
              )
            })()}

            <div style={{ flex: 1 }} />

            {/* ONE top-right menu: Create Folder (folders live in the Notes collection), Delete Selected, Export. */}
            <div style={{ position: 'relative', flexShrink: 0, marginLeft: 'auto' }}>
              <button
                onClick={e => { e.stopPropagation(); setShowMoreMenu(v => !v) }}
                data-testid="library-menu-btn"
                aria-haspopup="menu" aria-expanded={showMoreMenu}
                style={{
                  padding: '5px 8px', borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer',
                  background: showMoreMenu ? (isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.07)') : 'transparent',
                  border: `0.5px solid ${isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)'}`,
                  color: isDark ? 'rgba(255,255,255,0.65)' : 'rgba(0,0,0,0.50)',
                }}
                title="Library menu"
                aria-label="Library menu"
              ><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 3.5h12M2 8h12M2 12.5h12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></button>
              {showMoreMenu && (
                <div role="menu" data-testid="library-menu" style={{
                  position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 60,
                  background: isDark ? '#1a1530' : '#ffffff',
                  border: `0.5px solid ${bdr}`,
                  borderRadius: 10, overflow: 'hidden',
                  boxShadow: '0 4px 24px rgba(0,0,0,0.30)',
                  minWidth: 190,
                }}>
                  {([
                    // Create Folder only at the Notes root: folders hold Notes only and are one level (no nesting), so it is off in the documents view and inside a folder
                    { id: 'create-folder', icon: '\uD83D\uDCC1', label: 'Create Folder',    danger: false, disabled: !(libTab === 'notes' && !openFolderId), run: () => setCreateFolderOpen(true) },
                    { id: 'delete',  icon: '\uD83D\uDDD1\uFE0F', label: 'Delete Selected', danger: true,  disabled: false, run: () => enterSelectMode() },
                    { id: 'export',  icon: '\uD83D\uDCE4', label: 'Export documents', danger: false, disabled: false, run: () => { setLibTab('documents'); enterExportMode() } },
                  ]).map(it => (
                    <button
                      key={it.id}
                      role="menuitem"
                      data-testid={`library-menu-${it.id}`}
                      disabled={it.disabled}
                      aria-disabled={it.disabled || undefined}
                      title={it.disabled ? 'Folders are created from the Notes tab' : undefined}
                      onClick={() => { if (it.disabled) return; setShowMoreMenu(false); it.run() }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 8,
                        width: '100%', padding: '10px 14px',
                        background: 'transparent', border: 'none', cursor: it.disabled ? 'not-allowed' : 'pointer', opacity: it.disabled ? 0.38 : 1,
                        fontSize: 12, fontWeight: 500, textAlign: 'left',
                        color: it.danger ? '#f87171' : (isDark ? 'rgba(255,255,255,0.80)' : 'rgba(0,0,0,0.70)'),
                      }}
                    >
                      <span>{it.icon}</span>{it.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Entry list (Documents) / Notes collection */}
      {libTab === 'documents' ? (
      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px' }}>
        {filteredLibraryEntries.length === 0 ? (
          <div style={{ textAlign: 'center', paddingTop: 48, color: muted, fontSize: 13 }}>
            {libraryEntries.length === 0
              ? 'No journal entries yet. Start writing in the Editor.'
              : libMonthYearFilter !== null
                ? `No entries in ${MONTH_NAMES[libMonthYearFilter.month]} ${libMonthYearFilter.year}.`
                : libCategoryFilter !== null
                  ? 'No documents match this filter.'
                  : 'No journal entries yet. Start writing in the Editor.'}
          </div>
        ) : libViewMode === 'compact' ? (
          /* ── Compact/Default mode: desktop-folder style tight grid ────── */
          <div style={{
            display: 'flex', flexWrap: 'wrap',
            gap: 6, alignContent: 'flex-start',
          }}>
            {libMonthGroups.flatMap((group, gi) => {
              const expanded = isLibMonthExpanded(group.key, gi)
              return [
                renderLibMonthHeader(group, gi, expanded, { flexBasis: '100%' }),
                ...(expanded ? group.entries.map(entry => {
              const isSel = selectedLibEntry === entry.dateKey
              const isRen = renamingEntry === entry.dateKey
              const isChecked = selectedKeys.has(entry.dateKey)
              const renInput = (fontSize: number, width?: string) => (
                <input
                  autoFocus
                  type="text"
                  value={renameValue}
                  maxLength={80}
                  onChange={e => setRenameValue(e.target.value)}
                  onBlur={() => commitLibRename(entry.dateKey)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); commitLibRename(entry.dateKey) }
                    if (e.key === 'Escape') { e.stopPropagation(); setRenamingEntry(null) }
                  }}
                  onClick={e => e.stopPropagation()}
                  onTouchEnd={e => e.stopPropagation()}
                  style={{
                    fontSize, fontWeight: 500, lineHeight: 1.3, width: width ?? '100%',
                    background: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.06)',
                    border: '1px solid rgba(124,58,237,0.55)', borderRadius: 4, outline: 'none',
                    color: isDark ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.85)',
                    padding: '1px 5px', boxSizing: 'border-box',
                  }}
                />
              )
              return (
                <div
                  key={entry.dateKey}
                  role="button"
                  tabIndex={0}
                  onClick={isSelectMode ? () => toggleSelectKey(entry.dateKey) : () => doOpenEditor(entry.dateKey)}
                  onKeyDown={e => {
                    if (isSelectMode) { if (e.key === 'Enter' || e.key === ' ') toggleSelectKey(entry.dateKey) }
                    else if (e.key === 'Enter') doOpenEditor(entry.dateKey)
                  }}
                  title={isSelectMode ? entry.title : `${entry.title} — ${MONTH_NAMES[entry.month]} ${entry.day}, ${entry.year}`}
                  style={{
                    width: 110, flexShrink: 0, position: 'relative',
                    display: 'flex', flexDirection: 'column', alignItems: 'center',
                    padding: '10px 8px 8px', borderRadius: 10, textAlign: 'center',
                    cursor: 'pointer', userSelect: 'none',
                    background: isSelectMode
                      ? (isChecked ? (isDark ? 'rgba(124,58,237,0.28)' : 'rgba(124,58,237,0.14)') : 'transparent')
                      : (isSel ? (isDark ? 'rgba(124,58,237,0.28)' : 'rgba(124,58,237,0.14)') : 'transparent'),
                    border: isSelectMode
                      ? `1.5px solid ${isChecked ? 'rgba(124,58,237,0.55)' : 'rgba(124,58,237,0.18)'}`
                      : (isSel ? '1.5px solid rgba(124,58,237,0.55)' : '1.5px solid transparent'),
                    transition: 'background 130ms, border-color 130ms',
                    gap: 5,
                  }}
                >
                  {/* Selection checkbox */}
                  {isSelectMode && (
                    <div style={{
                      position: 'absolute', top: 5, right: 5,
                      width: 17, height: 17, borderRadius: 4,
                      border: `1.5px solid ${isChecked ? '#7c3aed' : isDark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.28)'}`,
                      background: isChecked ? 'rgba(124,58,237,0.88)' : isDark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.80)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      pointerEvents: 'none',
                    }}>
                      {isChecked && <svg width="9" height="9" viewBox="0 0 12 12" fill="none"><polyline points="2,6 5,9 10,3" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                    </div>
                  )}
                  {!isSelectMode && (
                    <LibraryCardMenu
                      isDark={isDark} bdr={bdr}
                      isOpen={cardMenuOpen === entry.dateKey} view={cardMenuView}
                      onOpenChange={open => setCardMenuOpen(open ? entry.dateKey : null)}
                      onViewChange={setCardMenuView}
                      onRename={() => { handleLibRenameStart(entry.dateKey, entry.title); setCardMenuOpen(null) }}
                      onExport={() => { setExportFormatKeys([entry.dateKey]); setCardMenuOpen(null) }}
                      pinned={entry.pinned} onTogglePin={() => { togglePin(entry.dateKey); setCardMenuOpen(null) }} onEmail={() => { emailEntry(entry.dateKey); setCardMenuOpen(null) }}
                      onDeleteRequest={() => { setDeleteConfirmKeys([entry.dateKey]); setCardMenuOpen(null) }}
                      categories={allCategories} activeLabelIds={entry.labelIds}
                      onToggleLabel={id => toggleDocLabel(entry.dateKey, id)}
                      onDeleteLabel={handleDeleteLabel}
                      onCreateLabel={() => { setShowCreateLabel(true); setCardMenuOpen(null) }}
                      wrapperStyle={{ position: 'absolute', top: 5, right: 5 }}
                    />
                  )}
                  <div style={{
                    width: 52, height: 60, borderRadius: 6,
                    background: isSel
                      ? (isDark ? 'rgba(124,58,237,0.30)' : 'rgba(124,58,237,0.15)')
                      : (isDark ? 'rgba(255,255,255,0.06)' : 'rgba(124,58,237,0.07)'),
                    border: `0.5px solid ${isSel ? 'rgba(124,58,237,0.45)' : isDark ? 'rgba(255,255,255,0.10)' : 'rgba(124,58,237,0.14)'}`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 24, flexShrink: 0, position: 'relative',
                  }}>
                    📝
                    <div style={{
                      position: 'absolute', top: 0, right: 0, width: 0, height: 0,
                      borderStyle: 'solid', borderWidth: '0 10px 10px 0',
                      borderColor: `transparent ${isDark ? 'rgba(0,0,0,0.40)' : 'rgba(124,58,237,0.18)'} transparent transparent`,
                    }} />
                  </div>
                  {isRen && !isSelectMode ? renInput(11) : (
                    <span style={{
                      fontSize: 11, fontWeight: 500, lineHeight: 1.3,
                      color: isSel ? (isDark ? '#c4b5fd' : '#7c3aed') : isDark ? 'rgba(255,255,255,0.82)' : 'rgba(0,0,0,0.75)',
                      overflow: 'hidden', textOverflow: 'ellipsis',
                      display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                      width: '100%',
                    }}>{entry.title}</span>
                  )}
                  <span style={{ fontSize: 9, lineHeight: 1.2, color: isSel ? 'rgba(167,139,250,0.75)' : muted }}>
                    {MONTH_SHORT[entry.month]} {entry.day}, {entry.year}
                  </span>
                  {entry.labelIds.length > 0 && (
                    <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', justifyContent: 'center' }}>
                      {entry.labelIds.slice(0, 6).map(id => {
                        const cat = allCategories.find(c => c.id === id)
                        return cat ? <span key={id} style={{ width: 5, height: 5, borderRadius: '50%', background: cat.color, flexShrink: 0 }} /> : null
                      })}
                    </div>
                  )}
                </div>
              )
                }) : [])
              ]
            })}
          </div>
        ) : libViewMode === 'detail' ? (
          /* ── Detail mode: one row per entry ───────────────────────────── */
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {libMonthGroups.flatMap((group, gi) => {
              const expanded = isLibMonthExpanded(group.key, gi)
              return [
                renderLibMonthHeader(group, gi, expanded),
                ...(expanded ? group.entries.map(entry => {
              const isSel = selectedLibEntry === entry.dateKey
              const isRen = renamingEntry === entry.dateKey
              const isChecked = selectedKeys.has(entry.dateKey)
              return (
                <div
                  key={entry.dateKey}
                  role="button"
                  tabIndex={0}
                  onClick={isSelectMode ? () => toggleSelectKey(entry.dateKey) : () => doOpenEditor(entry.dateKey)}
                  onKeyDown={e => {
                    if (isSelectMode) { if (e.key === 'Enter' || e.key === ' ') toggleSelectKey(entry.dateKey) }
                    else if (e.key === 'Enter') doOpenEditor(entry.dateKey)
                  }}
                  title={entry.title}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '12px 16px', borderRadius: 10, textAlign: 'left',
                    cursor: 'pointer', userSelect: 'none',
                    background: isSelectMode
                      ? (isChecked ? (isDark ? 'rgba(124,58,237,0.20)' : 'rgba(124,58,237,0.10)') : (isDark ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.70)'))
                      : (isSel ? (isDark ? 'rgba(124,58,237,0.20)' : 'rgba(124,58,237,0.10)') : (isDark ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.70)')),
                    border: isSelectMode
                      ? `1.5px solid ${isChecked ? 'rgba(124,58,237,0.50)' : isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'}`
                      : (isSel ? '1.5px solid rgba(124,58,237,0.50)' : `0.5px solid ${isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.06)'}`),
                    transition: 'background 140ms, border-color 140ms',
                    minWidth: 0, position: 'relative',
                  }}
                >
                  {/* Selection checkbox */}
                  {isSelectMode && (
                    <div style={{
                      width: 17, height: 17, borderRadius: 4, flexShrink: 0, marginRight: 10,
                      border: `1.5px solid ${isChecked ? '#7c3aed' : isDark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.28)'}`,
                      background: isChecked ? 'rgba(124,58,237,0.88)' : isDark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.80)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      pointerEvents: 'none',
                    }}>
                      {isChecked && <svg width="9" height="9" viewBox="0 0 12 12" fill="none"><polyline points="2,6 5,9 10,3" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                    </div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
                    <span style={{ fontSize: 18, flexShrink: 0 }}>📝</span>
                    {isRen && !isSelectMode ? (
                      <input
                        autoFocus
                        type="text"
                        value={renameValue}
                        maxLength={80}
                        onChange={e => setRenameValue(e.target.value)}
                        onBlur={() => commitLibRename(entry.dateKey)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') { e.preventDefault(); commitLibRename(entry.dateKey) }
                          if (e.key === 'Escape') { e.stopPropagation(); setRenamingEntry(null) }
                        }}
                        onClick={e => e.stopPropagation()}
                        onTouchEnd={e => e.stopPropagation()}
                        style={{
                          flex: 1, minWidth: 0, fontSize: 13, fontWeight: 500,
                          background: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.06)',
                          border: '1px solid rgba(124,58,237,0.55)', borderRadius: 4, outline: 'none',
                          color: isDark ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.85)',
                          padding: '1px 5px', boxSizing: 'border-box',
                        }}
                      />
                    ) : (
                      <span style={{
                        fontSize: 13, fontWeight: 500,
                        color: (isSelectMode ? isChecked : isSel) ? '#a78bfa' : isDark ? 'rgba(255,255,255,0.88)' : 'rgba(0,0,0,0.80)',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        minWidth: 0,
                      }}>{entry.title}</span>
                    )}
                  </div>
                  {entry.labelIds.length > 0 && (
                    <div style={{ display: 'flex', gap: 3, flexShrink: 0, marginLeft: 10 }}>
                      {entry.labelIds.slice(0, 6).map(id => {
                        const cat = allCategories.find(c => c.id === id)
                        return cat ? <span key={id} style={{ width: 5, height: 5, borderRadius: '50%', background: cat.color, flexShrink: 0 }} /> : null
                      })}
                    </div>
                  )}
                  <span style={{
                    fontSize: 11, flexShrink: 0, marginLeft: 12,
                    color: isSel ? 'rgba(167,139,250,0.80)' : muted,
                    whiteSpace: 'nowrap',
                  }}>{MONTH_NAMES[entry.month]} {entry.day}, {entry.year}</span>
                  {!isSelectMode && (
                    <LibraryCardMenu
                      isDark={isDark} bdr={bdr}
                      isOpen={cardMenuOpen === entry.dateKey} view={cardMenuView}
                      onOpenChange={open => setCardMenuOpen(open ? entry.dateKey : null)}
                      onViewChange={setCardMenuView}
                      onRename={() => { handleLibRenameStart(entry.dateKey, entry.title); setCardMenuOpen(null) }}
                      onExport={() => { setExportFormatKeys([entry.dateKey]); setCardMenuOpen(null) }}
                      pinned={entry.pinned} onTogglePin={() => { togglePin(entry.dateKey); setCardMenuOpen(null) }} onEmail={() => { emailEntry(entry.dateKey); setCardMenuOpen(null) }}
                      onDeleteRequest={() => { setDeleteConfirmKeys([entry.dateKey]); setCardMenuOpen(null) }}
                      categories={allCategories} activeLabelIds={entry.labelIds}
                      onToggleLabel={id => toggleDocLabel(entry.dateKey, id)}
                      onDeleteLabel={handleDeleteLabel}
                      onCreateLabel={() => { setShowCreateLabel(true); setCardMenuOpen(null) }}
                      wrapperStyle={{ position: 'relative', flexShrink: 0, marginLeft: 8 }}
                    />
                  )}
                </div>
              )
                }) : [])
              ]
            })}
          </div>
        ) : libViewMode === 'tile' ? (
          /* ── Tile mode: 2-column grid ──────────────────────────────────── */
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
            {libMonthGroups.flatMap((group, gi) => {
              const expanded = isLibMonthExpanded(group.key, gi)
              return [
                renderLibMonthHeader(group, gi, expanded, { gridColumn: '1 / -1' }),
                ...(expanded ? group.entries.map(entry => {
              const isSel = selectedLibEntry === entry.dateKey
              const isRen = renamingEntry === entry.dateKey
              const isChecked = selectedKeys.has(entry.dateKey)
              return (
                <div
                  key={entry.dateKey}
                  role="button"
                  tabIndex={0}
                  onClick={isSelectMode ? () => toggleSelectKey(entry.dateKey) : () => doOpenEditor(entry.dateKey)}
                  onKeyDown={e => {
                    if (isSelectMode) { if (e.key === 'Enter' || e.key === ' ') toggleSelectKey(entry.dateKey) }
                    else if (e.key === 'Enter') doOpenEditor(entry.dateKey)
                  }}
                  title={entry.title}
                  style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'flex-start',
                    padding: '14px 16px', borderRadius: 12, textAlign: 'left', position: 'relative',
                    cursor: 'pointer', userSelect: 'none',
                    background: isSelectMode
                      ? (isChecked ? (isDark ? 'rgba(124,58,237,0.20)' : 'rgba(124,58,237,0.10)') : (isDark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.80)'))
                      : (isSel ? (isDark ? 'rgba(124,58,237,0.20)' : 'rgba(124,58,237,0.10)') : (isDark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.80)')),
                    border: isSelectMode
                      ? `1.5px solid ${isChecked ? 'rgba(124,58,237,0.50)' : isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)'}`
                      : (isSel ? '1.5px solid rgba(124,58,237,0.50)' : `0.5px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)'}`),
                    transition: 'background 140ms, border-color 140ms',
                    gap: 8, minWidth: 0,
                  }}
                >
                  {/* Selection checkbox */}
                  {isSelectMode && (
                    <div style={{
                      position: 'absolute', top: 8, right: 8,
                      width: 17, height: 17, borderRadius: 4,
                      border: `1.5px solid ${isChecked ? '#7c3aed' : isDark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.28)'}`,
                      background: isChecked ? 'rgba(124,58,237,0.88)' : isDark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.80)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      pointerEvents: 'none',
                    }}>
                      {isChecked && <svg width="9" height="9" viewBox="0 0 12 12" fill="none"><polyline points="2,6 5,9 10,3" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                    </div>
                  )}
                  {!isSelectMode && (
                    <LibraryCardMenu
                      isDark={isDark} bdr={bdr}
                      isOpen={cardMenuOpen === entry.dateKey} view={cardMenuView}
                      onOpenChange={open => setCardMenuOpen(open ? entry.dateKey : null)}
                      onViewChange={setCardMenuView}
                      onRename={() => { handleLibRenameStart(entry.dateKey, entry.title); setCardMenuOpen(null) }}
                      onExport={() => { setExportFormatKeys([entry.dateKey]); setCardMenuOpen(null) }}
                      pinned={entry.pinned} onTogglePin={() => { togglePin(entry.dateKey); setCardMenuOpen(null) }} onEmail={() => { emailEntry(entry.dateKey); setCardMenuOpen(null) }}
                      onDeleteRequest={() => { setDeleteConfirmKeys([entry.dateKey]); setCardMenuOpen(null) }}
                      categories={allCategories} activeLabelIds={entry.labelIds}
                      onToggleLabel={id => toggleDocLabel(entry.dateKey, id)}
                      onDeleteLabel={handleDeleteLabel}
                      onCreateLabel={() => { setShowCreateLabel(true); setCardMenuOpen(null) }}
                      wrapperStyle={{ position: 'absolute', top: 8, right: 8 }}
                    />
                  )}
                  <span style={{ fontSize: 22 }}>📝</span>
                  {isRen && !isSelectMode ? (
                    <input
                      autoFocus
                      type="text"
                      value={renameValue}
                      maxLength={80}
                      onChange={e => setRenameValue(e.target.value)}
                      onBlur={() => commitLibRename(entry.dateKey)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); commitLibRename(entry.dateKey) }
                        if (e.key === 'Escape') { e.stopPropagation(); setRenamingEntry(null) }
                      }}
                      onClick={e => e.stopPropagation()}
                      onTouchEnd={e => e.stopPropagation()}
                      style={{
                        width: '100%', fontSize: 13, fontWeight: 600,
                        background: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.06)',
                        border: '1px solid rgba(124,58,237,0.55)', borderRadius: 4, outline: 'none',
                        color: isDark ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.85)',
                        padding: '1px 5px', boxSizing: 'border-box',
                      }}
                    />
                  ) : (
                    <span style={{
                      fontSize: 13, fontWeight: 600, lineHeight: 1.3,
                      color: (isSelectMode ? isChecked : isSel) ? '#a78bfa' : isDark ? 'rgba(255,255,255,0.90)' : 'rgba(0,0,0,0.82)',
                      overflow: 'hidden', textOverflow: 'ellipsis',
                      display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                      width: '100%',
                    }}>{entry.title}</span>
                  )}
                  <span style={{ fontSize: 10, marginTop: 2, color: isSel ? 'rgba(167,139,250,0.80)' : muted }}>
                    {MONTH_NAMES[entry.month]} {entry.day}, {entry.year}
                  </span>
                  {entry.labelIds.length > 0 && (
                    <div style={{ display: 'flex', gap: 3 }}>
                      {entry.labelIds.slice(0, 6).map(id => {
                        const cat = allCategories.find(c => c.id === id)
                        return cat ? <span key={id} style={{ width: 5, height: 5, borderRadius: '50%', background: cat.color, flexShrink: 0 }} /> : null
                      })}
                    </div>
                  )}
                </div>
              )
                }) : [])
              ]
            })}
          </div>
        ) : (
          /* ── Thumbnail mode: 3-column grid, larger cards ───────────────── */
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
            {libMonthGroups.flatMap((group, gi) => {
              const expanded = isLibMonthExpanded(group.key, gi)
              return [
                renderLibMonthHeader(group, gi, expanded, { gridColumn: '1 / -1' }),
                ...(expanded ? group.entries.map(entry => {
              const isSel = selectedLibEntry === entry.dateKey
              const isRen = renamingEntry === entry.dateKey
              const isChecked = selectedKeys.has(entry.dateKey)
              return (
                <div
                  key={entry.dateKey}
                  role="button"
                  tabIndex={0}
                  onClick={isSelectMode ? () => toggleSelectKey(entry.dateKey) : () => doOpenEditor(entry.dateKey)}
                  onKeyDown={e => {
                    if (isSelectMode) { if (e.key === 'Enter' || e.key === ' ') toggleSelectKey(entry.dateKey) }
                    else if (e.key === 'Enter') doOpenEditor(entry.dateKey)
                  }}
                  title={entry.title}
                  style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center',
                    padding: '20px 14px 16px', borderRadius: 14, textAlign: 'center', position: 'relative',
                    cursor: 'pointer', userSelect: 'none',
                    background: isSelectMode
                      ? (isChecked ? (isDark ? 'rgba(124,58,237,0.22)' : 'rgba(124,58,237,0.12)') : (isDark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.85)'))
                      : (isSel ? (isDark ? 'rgba(124,58,237,0.22)' : 'rgba(124,58,237,0.12)') : (isDark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.85)')),
                    border: isSelectMode
                      ? `1.5px solid ${isChecked ? 'rgba(124,58,237,0.55)' : isDark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.07)'}`
                      : (isSel ? '1.5px solid rgba(124,58,237,0.55)' : `0.5px solid ${isDark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.07)'}`),
                    transition: 'background 140ms, border-color 140ms',
                    gap: 10, minWidth: 0,
                  }}
                >
                  {/* Selection checkbox */}
                  {isSelectMode && (
                    <div style={{
                      position: 'absolute', top: 8, right: 8,
                      width: 17, height: 17, borderRadius: 4,
                      border: `1.5px solid ${isChecked ? '#7c3aed' : isDark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.28)'}`,
                      background: isChecked ? 'rgba(124,58,237,0.88)' : isDark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.80)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      pointerEvents: 'none',
                    }}>
                      {isChecked && <svg width="9" height="9" viewBox="0 0 12 12" fill="none"><polyline points="2,6 5,9 10,3" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                    </div>
                  )}
                  {!isSelectMode && (
                    <LibraryCardMenu
                      isDark={isDark} bdr={bdr}
                      isOpen={cardMenuOpen === entry.dateKey} view={cardMenuView}
                      onOpenChange={open => setCardMenuOpen(open ? entry.dateKey : null)}
                      onViewChange={setCardMenuView}
                      onRename={() => { handleLibRenameStart(entry.dateKey, entry.title); setCardMenuOpen(null) }}
                      onExport={() => { setExportFormatKeys([entry.dateKey]); setCardMenuOpen(null) }}
                      pinned={entry.pinned} onTogglePin={() => { togglePin(entry.dateKey); setCardMenuOpen(null) }} onEmail={() => { emailEntry(entry.dateKey); setCardMenuOpen(null) }}
                      onDeleteRequest={() => { setDeleteConfirmKeys([entry.dateKey]); setCardMenuOpen(null) }}
                      categories={allCategories} activeLabelIds={entry.labelIds}
                      onToggleLabel={id => toggleDocLabel(entry.dateKey, id)}
                      onDeleteLabel={handleDeleteLabel}
                      onCreateLabel={() => { setShowCreateLabel(true); setCardMenuOpen(null) }}
                      wrapperStyle={{ position: 'absolute', top: 8, right: 8 }}
                    />
                  )}
                  <div style={{
                    width: '100%', height: 70, borderRadius: 8,
                    background: isSel ? 'rgba(124,58,237,0.15)' : isDark ? 'rgba(124,58,237,0.08)' : 'rgba(124,58,237,0.06)',
                    border: `0.5px solid rgba(124,58,237,0.15)`,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: 28, marginBottom: 2,
                  }}>📝</div>
                  {isRen && !isSelectMode ? (
                    <input
                      autoFocus
                      type="text"
                      value={renameValue}
                      maxLength={80}
                      onChange={e => setRenameValue(e.target.value)}
                      onBlur={() => commitLibRename(entry.dateKey)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); commitLibRename(entry.dateKey) }
                        if (e.key === 'Escape') { e.stopPropagation(); setRenamingEntry(null) }
                      }}
                      onClick={e => e.stopPropagation()}
                      onTouchEnd={e => e.stopPropagation()}
                      style={{
                        width: '100%', fontSize: 12, fontWeight: 600,
                        background: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.06)',
                        border: '1px solid rgba(124,58,237,0.55)', borderRadius: 4, outline: 'none',
                        color: isDark ? 'rgba(255,255,255,0.92)' : 'rgba(0,0,0,0.85)',
                        padding: '1px 5px', boxSizing: 'border-box', textAlign: 'center',
                      }}
                    />
                  ) : (
                    <span style={{
                      fontSize: 12, fontWeight: 600, lineHeight: 1.3,
                      color: (isSelectMode ? isChecked : isSel) ? '#a78bfa' : isDark ? 'rgba(255,255,255,0.90)' : 'rgba(0,0,0,0.82)',
                      overflow: 'hidden', textOverflow: 'ellipsis',
                      display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical',
                      width: '100%',
                    }}>{entry.title}</span>
                  )}
                  <span style={{ fontSize: 10, color: isSel ? 'rgba(167,139,250,0.80)' : muted }}>
                    {MONTH_SHORT[entry.month]} {entry.day}, {entry.year}
                  </span>
                  {entry.labelIds.length > 0 && (
                    <div style={{ display: 'flex', gap: 3 }}>
                      {entry.labelIds.slice(0, 6).map(id => {
                        const cat = allCategories.find(c => c.id === id)
                        return cat ? <span key={id} style={{ width: 5, height: 5, borderRadius: '50%', background: cat.color, flexShrink: 0 }} /> : null
                      })}
                    </div>
                  )}
                </div>
              )
                }) : [])
              ]
            })}
          </div>
        )}
      </div>

      ) : (
        <NotesLibrary
          isDark={isDark} folders={journalFolders} notes={noteEntries} filedDocs={filedDocEntries} openFolderId={openFolderId} unavailable={journalDocs.status === 'unavailable'}
          selectMode={isSelectMode && !isExportMode} selected={selectedKeys} onToggle={toggleSelectKey}
          onOpenFolder={setOpenFolderId} onOpen={doOpenEditor}
          onRename={(key, title) => updateEntryDoc(key, doc => { const u = { ...doc }; if (title.trim()) u.title = title.trim(); else delete u.title; return u })}
          onDelete={key => setDeleteConfirmKeys([key])} onMove={key => setMoveKeys([key])} onUnfile={key => moveDocs([key], null)} onTogglePin={togglePin} onEmail={emailEntry}
          quickPinned={quickPinnedDocKeys} onToggleQuickPin={toggleQuickPin}
          onRenameFolder={(id, name) => { const f = journalFolders.find(x => x.id === id); if (f) updateJournalFolder({ ...f, name }) }} onDeleteFolder={id => setDeleteFolderId(id)}
          onDropOnFolder={(key, fid) => onDropOnFolder(key, fid)} dragProps={dragProps} footer={openFolderId ? dragFooter(openFolderId, 14, 18) : null}
        />
      )}

      {/* ── Delete confirmation dialog ───────────────────────────────────── */}
      {deleteConfirmKeys && deleteConfirmKeys.length > 0 && (
        <div
          style={{
            position: 'absolute', inset: 0, zIndex: 80,
            background: 'rgba(0,0,0,0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 'inherit',
          }}
          onClick={() => setDeleteConfirmKeys(null)}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: isDark ? '#1e1b2e' : '#ffffff',
              border: `1px solid ${isDark ? 'rgba(239,68,68,0.35)' : 'rgba(239,68,68,0.25)'}`,
              borderRadius: 14, padding: '24px 28px', maxWidth: 320, width: '90%',
              boxShadow: '0 8px 40px rgba(0,0,0,0.45)',
              display: 'flex', flexDirection: 'column', gap: 16,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600, color: isDark ? 'rgba(255,255,255,0.90)' : 'rgba(0,0,0,0.85)' }}>
              {deleteConfirmKeys.length === 1
                ? (allEntries.find(e => e.dateKey === deleteConfirmKeys[0])?.kind === 'note' ? 'Delete this note?' : 'Delete this document?')
                : `Delete ${deleteConfirmKeys.length} documents?`}
            </div>
            {deleteConfirmKeys.length === 1 && (() => {
              const entry = allEntries.find(e => e.dateKey === deleteConfirmKeys[0])
              return entry ? (
                <div style={{ fontSize: 13, color: muted, lineHeight: 1.4 }}>
                  <strong style={{ color: isDark ? 'rgba(255,255,255,0.80)' : 'rgba(0,0,0,0.75)' }}>{entry.title}</strong>
                  <br />
                  {MONTH_NAMES[entry.month]} {entry.day}, {entry.year}
                </div>
              ) : null
            })()}
            <div style={{ fontSize: 12, color: muted }}>
              This action cannot be undone.
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => setDeleteConfirmKeys(null)}
                style={{
                  padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 500,
                  cursor: 'pointer',
                  background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)',
                  border: `0.5px solid ${isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)'}`,
                  color: isDark ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.65)',
                }}
              >
                Cancel
              </button>
              <button
                onClick={() => commitDeleteMany(deleteConfirmKeys)}
                style={{
                  padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600,
                  cursor: 'pointer',
                  background: 'rgba(239,68,68,0.88)',
                  border: '0.5px solid rgba(239,68,68,0.60)',
                  color: '#fff',
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteSel && (
        <DeleteSelectionDialog isDark={isDark} notes={deleteSel.notes.length} folders={deleteSel.folders.length}
          keptInFolders={deleteSel.folders.reduce((n, id) => n + docsToUnfile(allEntries, id).length, 0)}
          onConfirm={() => commitDeleteSelection(deleteSel)} onClose={() => setDeleteSel(null)} />
      )}

      {/* -- v1.330: Move to Folder / Delete Folder / create-folder-while-moving ----------------------------------------------------- */}
      {moveKeys && moveKeys.length > 0 && !moveNewFolder && (
        <MoveToFolderDialog
          isDark={isDark} folders={journalFolders} count={moveKeys.length}
          currentFolderId={moveKeys.length === 1 ? (allEntries.find(e => e.key === moveKeys[0])?.folderId ?? null) : null}
          onPick={fid => moveDocs(moveKeys, fid)} onCreate={() => setMoveNewFolder(true)} onClose={() => setMoveKeys(null)}
        />
      )}
      {moveKeys && moveNewFolder && (
        <NamePrompt isDark={isDark} title="Create Folder" initial="" confirmLabel="Create & move"
          onSubmit={name => { const id = createFolder(name); setMoveNewFolder(false); moveDocs(moveKeys, id) }}
          onClose={() => setMoveNewFolder(false)} />
      )}
      {createFolderOpen && (
        <NamePrompt isDark={isDark} title="Create Folder" initial="" confirmLabel="Create"
          onSubmit={name => { createFolder(name); setCreateFolderOpen(false); setLibTab('notes'); setOpenFolderId(null) }}
          onClose={() => setCreateFolderOpen(false)} />
      )}
      {deleteFolderId && (() => {
        const f = journalFolders.find(x => x.id === deleteFolderId)
        return f ? (
          <DeleteFolderDialog isDark={isDark} folder={f} itemCount={docsToUnfile(allEntries, f.id).length}
            onConfirm={() => { deleteFolderSafely(f.id).then(ok => { if (!ok) setToast(FOLDER_DELETE_FAILED) }) }} onClose={() => setDeleteFolderId(null)} />
        ) : null
      })()}

      {/* ── Export format picker ────────────────────────────────────────── */}
      {exportFormatKeys && exportFormatKeys.length > 0 && !isExporting && (
        <div
          style={{
            position: 'absolute', inset: 0, zIndex: 80,
            background: 'rgba(0,0,0,0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 'inherit',
          }}
          onClick={() => setExportFormatKeys(null)}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: isDark ? '#1e1b2e' : '#ffffff',
              border: `1px solid ${isDark ? 'rgba(124,58,237,0.35)' : 'rgba(124,58,237,0.25)'}`,
              borderRadius: 14, padding: '24px 28px', maxWidth: 300, width: '88%',
              boxShadow: '0 8px 40px rgba(0,0,0,0.45)',
              display: 'flex', flexDirection: 'column', gap: 16,
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600, color: isDark ? 'rgba(255,255,255,0.90)' : 'rgba(0,0,0,0.85)' }}>
              Export {exportFormatKeys.length} document{exportFormatKeys.length !== 1 ? 's' : ''} as…
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {([
                { format: 'pdf'  as const, label: 'PDF',           ext: '.pdf',  icon: '📄' },
                { format: 'docx' as const, label: 'Word Document',  ext: '.docx', icon: '📝' },
                { format: 'txt'  as const, label: 'Plain Text',     ext: '.txt',  icon: '📃' },
              ]).map(({ format, label, ext, icon }) => (
                <button
                  key={format}
                  onClick={() => handleExport(format)}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '10px 14px', borderRadius: 9, fontSize: 13, fontWeight: 500,
                    cursor: 'pointer', textAlign: 'left',
                    background: isDark ? 'rgba(124,58,237,0.12)' : 'rgba(124,58,237,0.06)',
                    border: `0.5px solid ${isDark ? 'rgba(124,58,237,0.28)' : 'rgba(124,58,237,0.20)'}`,
                    color: isDark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.78)',
                  }}
                >
                  <span>{icon} {label}</span>
                  <span style={{ fontSize: 11, color: isDark ? '#a78bfa' : '#7c3aed', fontWeight: 600 }}>{ext}</span>
                </button>
              ))}
            </div>
            <button
              onClick={() => setExportFormatKeys(null)}
              style={{
                padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 500,
                cursor: 'pointer', alignSelf: 'flex-end',
                background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)',
                border: `0.5px solid ${isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)'}`,
                color: isDark ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.65)',
              }}
            >Cancel</button>
          </div>
        </div>
      )}

      {/* ── Create Custom Label modal ───────────────────────────────────── */}
      {showCreateLabel && (
        <div
          style={{
            position: 'absolute', inset: 0, zIndex: 85,
            background: 'rgba(0,0,0,0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 'inherit',
          }}
          onClick={() => { setShowCreateLabel(false); setNewLabelName(''); setNewLabelColor(COLOR_PALETTE[0]) }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              background: isDark ? '#1e1b2e' : '#ffffff',
              border: `1px solid ${isDark ? 'rgba(124,58,237,0.35)' : 'rgba(124,58,237,0.25)'}`,
              borderRadius: 14, padding: '22px 24px', maxWidth: 300, width: '88%',
              boxShadow: '0 8px 40px rgba(0,0,0,0.45)',
              display: 'flex', flexDirection: 'column', gap: 14,
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.03em', textTransform: 'uppercase', color: isDark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.78)' }}>
              Create Label
            </div>
            <input
              autoFocus
              value={newLabelName}
              onChange={e => setNewLabelName(e.target.value)}
              placeholder="Label name"
              maxLength={30}
              onKeyDown={e => { if (e.key === 'Enter') commitCreateLabel(); if (e.key === 'Escape') setShowCreateLabel(false) }}
              style={{
                fontSize: 13, padding: '8px 10px', borderRadius: 8, outline: 'none',
                border: `1px solid ${isDark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.14)'}`,
                background: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.03)',
                color: isDark ? '#fff' : '#0f172a',
              }}
            />
            {/* Color — same preset palette + rainbow custom picker + saved custom colors
                as Activity Manager's Add Activity form, reusing the same underlying
                customColors store instead of a separate label-only color system. */}
            <div>
              <div style={{ fontSize: 11, fontWeight: 500, marginBottom: 7, color: muted }}>Color</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {COLOR_PALETTE.map(c => (
                  <button
                    key={c}
                    onClick={() => setNewLabelColor(c)}
                    title={c}
                    style={{
                      width: 24, height: 24, borderRadius: '50%', border: 'none', cursor: 'pointer', padding: 0,
                      background: c,
                      transform: normalizeHexColor(newLabelColor) === normalizeHexColor(c) ? 'scale(1.15)' : 'scale(1)',
                      boxShadow: normalizeHexColor(newLabelColor) === normalizeHexColor(c) ? `0 0 0 2px ${isDark ? '#1e1b2e' : '#ffffff'}, 0 0 0 3.5px ${c}` : 'none',
                      transition: 'transform 120ms',
                    }}
                  />
                ))}
                {/* Custom color — rainbow swatch shows the live custom color when active, otherwise a neutral rainbow trigger */}
                <button
                  onClick={() => setShowLabelColorPicker(true)}
                  title="Custom color"
                  style={{
                    width: 24, height: 24, borderRadius: '50%', border: 'none', cursor: 'pointer', padding: 0,
                    background: isCustomLabelColor
                      ? newLabelColor
                      : 'conic-gradient(from 0deg, #ff0000, #ffff00, #00ff00, #00ffff, #0000ff, #ff00ff, #ff0000)',
                    transform: isCustomLabelColor ? 'scale(1.15)' : 'scale(1)',
                    boxShadow: isCustomLabelColor ? `0 0 0 2px ${isDark ? '#1e1b2e' : '#ffffff'}, 0 0 0 3.5px ${newLabelColor}` : 'none',
                    transition: 'transform 120ms',
                  }}
                />
              </div>
            </div>
            {/* Saved custom colors — the same shared palette used everywhere else in XPadite */}
            {customColors.length > 0 && (
              <div>
                <div style={{ fontSize: 11, fontWeight: 500, marginBottom: 7, color: muted }}>Custom</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {customColors.map(c => {
                    const selected = normalizeHexColor(c) === normalizeHexColor(newLabelColor)
                    return (
                      <button
                        key={c}
                        onClick={() => setNewLabelColor(c)}
                        onContextMenu={e => { e.preventDefault(); removeCustomColor(c) }}
                        title="Click to use — right-click to remove"
                        style={{
                          width: 24, height: 24, borderRadius: '50%', border: 'none', cursor: 'pointer', padding: 0,
                          background: c,
                          transform: selected ? 'scale(1.15)' : 'scale(1)',
                          boxShadow: selected ? `0 0 0 2px ${isDark ? '#1e1b2e' : '#ffffff'}, 0 0 0 3.5px ${c}` : 'none',
                          transition: 'transform 120ms',
                        }}
                      />
                    )
                  })}
                </div>
              </div>
            )}
            {showLabelColorPicker && (
              <ColorPickerModal
                initialColor={newLabelColor}
                onCancel={() => setShowLabelColorPicker(false)}
                onApply={hex => {
                  setNewLabelColor(hex)
                  setShowLabelColorPicker(false)
                  if (!addCustomColor(hex)) {
                    setToast('Custom color limit reached. Remove a saved color to add another.')
                  }
                }}
              />
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => { setShowCreateLabel(false); setNewLabelName(''); setNewLabelColor(COLOR_PALETTE[0]) }}
                style={{
                  padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 500, cursor: 'pointer',
                  background: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.06)',
                  border: `0.5px solid ${isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)'}`,
                  color: isDark ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.65)',
                }}
              >Cancel</button>
              <button
                onClick={commitCreateLabel}
                disabled={!newLabelName.trim()}
                style={{
                  padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600,
                  cursor: newLabelName.trim() ? 'pointer' : 'default',
                  background: newLabelName.trim() ? 'rgba(124,58,237,0.88)' : 'rgba(124,58,237,0.30)',
                  border: '0.5px solid rgba(124,58,237,0.60)',
                  color: '#fff',
                }}
              >Create</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Exporting overlay ────────────────────────────────────────────── */}
      {isExporting && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 80,
          background: 'rgba(0,0,0,0.55)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          borderRadius: 'inherit',
        }}>
          <div style={{
            background: isDark ? '#1e1b2e' : '#ffffff',
            border: `1px solid ${isDark ? 'rgba(124,58,237,0.35)' : 'rgba(124,58,237,0.25)'}`,
            borderRadius: 14, padding: '28px 36px',
            boxShadow: '0 8px 40px rgba(0,0,0,0.45)',
            fontSize: 14, fontWeight: 500,
            color: isDark ? 'rgba(255,255,255,0.80)' : 'rgba(0,0,0,0.70)',
          }}>
            Preparing export…
          </div>
        </div>
      )}

      {/* ── Bottom view-nav bar ───────────────────────────────────────────── */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
        padding: '10px 16px', flexShrink: 0,
        borderTop: '0.5px solid rgba(124,58,237,0.20)',
        background: 'rgba(8,20,58,0.98)',
        boxShadow: 'inset 0 1px 0 rgba(124,58,237,0.10), 0 -6px 24px rgba(0,0,0,0.40)',
      }}>
        {([
          { key: 'calendar' as const, icon: '📅', label: 'Journal Calendar', action: () => { exitSelectMode(); setView('calendar') } },
          { key: 'library'  as const, icon: '📚', label: 'Library',          action: () => { exitSelectMode(); setLibTab('documents'); setOpenFolderId(null); setView('library') }  },
          { key: 'editor'   as const, icon: '✏️', label: 'Editor',           action: () => { exitSelectMode(); setView('editor') }   },
        ]).map(item => {
          const active = view === item.key
          return (
            <button
              key={item.key}
              onClick={item.action}
              className={`xp-jws-nav-btn${active ? ' xp-jws-nav-active' : ''}`}
              style={{
                // Matches the Planner Editor's own nav row exactly (dockBtn()
                // in JournalEditorContent.tsx) — no display:flex/gap box model
                // on the button itself (that was the actual height mismatch;
                // the Editor's buttons just lay out their text content
                // directly), plus the same radius/whiteSpace/flexShrink.
                padding: '5px 11px', borderRadius: 7,
                fontSize: 12, fontWeight: active ? 600 : 400,
                cursor: 'pointer',
                background: active ? 'rgba(124,58,237,0.18)' : 'rgba(124,58,237,0.06)',
                border: `0.5px solid ${active ? 'rgba(124,58,237,0.40)' : 'rgba(124,58,237,0.16)'}`,
                color: active ? '#a78bfa' : 'rgba(255,255,255,0.55)',
                transition: 'all 120ms', flexShrink: 0, whiteSpace: 'nowrap',
              }}
            >
              {item.icon} {item.label}
            </button>
          )
        })}
        {/* Mic slot — mobile only, disabled when not in Editor view */}
        <button
          className="xp-jws-mic-nav xp-jws-nav-btn"
          disabled
          style={{
            padding: '5px 11px', borderRadius: 7,
            fontSize: 12, fontWeight: 400,
            cursor: 'not-allowed',
            background: 'rgba(124,58,237,0.06)',
            border: '0.5px solid rgba(124,58,237,0.16)',
            color: 'rgba(255,255,255,0.55)',
            opacity: 0.35, flexShrink: 0, whiteSpace: 'nowrap',
          }}
          title="Microphone (available in Editor)"
        >🎙 Mic</button>
      </div>
    </>
  )

  // ═══════════════════════════════════════════════════════════════════════════
  // EDITOR VIEW
  // ═══════════════════════════════════════════════════════════════════════════

  const editorView = (
    <JournalEditorContent
      key={activeExtra ? activeExtra.id : 'day'}
      dateKey={activeExtra ? activeExtra.dateKey : editorDate}
      rawContent={activeExtra ? activeExtra.raw : (calData[editorDate]?.notes ?? '')}
      isDark={isDark}
      isEditorOnToday={editorDate === todayKey}
      isNote={activeExtra?.kind === 'note'}
      onCreateNew={() => createExtra('doc')}
      onCreateNote={() => createExtra('note')}
      {...quickPinEditorProps}
      onContentChange={() => {/* child owns all persistence via onPersist */}}
      onPersist={activeExtra && extraPersist ? extraPersist : persistEntry}
      onNavigateDay={navigateDay}
      onNavigateToday={navigateToday}
      onBack={doGoCalendar}
      onClose={doClose}
      attachments={activeExtra ? [] : (calData[editorDate]?.attachments ?? [])}
      onAttachmentsChange={atts => { if (!activeExtra) updateDay(editorDate, prev => ({ ...prev, attachments: atts })) }}
      onJournalCalendar={() => setView('calendar')}
      onLibrary={() => setView('library')}
      onEditor={() => setView('editor')}
      maximized={maximized}
      onToggleMaximize={desktop ? () => setMaxRequested(m => !m) : undefined}
      labelOptions={allCategories}
      onDirtyChange={onDirtyChange}
      closeIntent={closeIntent}
      flushRef={editorFlushRef}
    />
  )

  // ─── Root ─────────────────────────────────────────────────────────────────
  return (
    <>
      {/* Shared animated header — always mounted so editor view can use xp-j-hdr */}
      <style>{`
        @keyframes xpJHdrFlow {
          0%   { background-position: 0%   50%; }
          50%  { background-position: 100% 50%; }
          100% { background-position: 0%   50%; }
        }
        .xp-j-hdr {
          background: linear-gradient(135deg, #4a1a8c 0%, #5b21b6 30%, #7c3aed 65%, #8b5cf6 100%);
          background-size: 300% 300%;
          animation: xpJHdrFlow 14s ease infinite;
        }
        .xp-jws-mic-nav { display: none !important; }
        @media (max-width: 640px) { .xp-jws-mic-nav { display: flex !important; } }
        .xp-jcal-mobile-grid { display: none !important; }
        @media (max-width: 640px) {
          .xp-jcal-quarters { display: none !important; }
          .xp-jcal-mobile-grid { display: block !important; }
        }
        @media (max-width: 640px) {
          .xp-jws-nav-btn {
            padding: 5px 11px !important;
            border-radius: 7px !important;
            background: rgba(255,255,255,0.04) !important;
            border: 0.5px solid rgba(255,255,255,0.09) !important;
            color: rgba(255,255,255,0.60) !important;
            font-size: 12px !important;
            font-weight: 400 !important;
          }
          .xp-jws-nav-active {
            background: rgba(124,58,237,0.28) !important;
            border-color: rgba(124,58,237,0.65) !important;
            color: #c4b5fd !important;
            font-weight: 600 !important;
          }
        }
      `}</style>

      {/* Overlay */}
      <div
        className={mobileNavSpace
          ? "xp-tab-overlay fixed inset-x-0 top-0 bottom-14 sm:inset-0 z-[49] sm:z-[70] flex flex-col sm:flex-row sm:items-start sm:justify-center sm:overflow-y-auto sm:p-4"
          : "xp-tab-overlay fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto p-3 sm:p-4 pt-4"
        }
        style={{ background: isDark ? 'rgba(0,0,0,0.82)' : 'rgba(0,0,0,0.55)', ...(maximized ? { padding: 0 } : null) }}
      >
        {/* Shell */}
        <div
          data-testid="planner-shell" data-maximized={maximized ? 'true' : 'false'}
          className={mobileNavSpace
            ? "xp-tab-shell w-full rounded-none sm:rounded-2xl shadow-2xl overflow-hidden sm:max-w-[640px] lg:max-w-[1296px] xp-j-shell-contained"
            : "xp-tab-shell w-full rounded-2xl shadow-2xl overflow-hidden max-w-[640px] lg:max-w-[1296px]"
          }
          style={{
            background: shellBg,
            border: isDark ? '0.5px solid rgba(124,58,237,0.22)' : '0.5px solid var(--xp-bdr2)',
            boxShadow: isDark
              ? '0 30px 70px rgba(0,0,0,0.75), 0 0 0 0.5px rgba(124,58,237,0.16), inset 0 1px 0 rgba(255,255,255,0.04)'
              : '0 20px 50px rgba(0,0,0,0.12)',
            display: 'flex', flexDirection: 'column',
            ...(mobileNavSpace ? {} : { height: 'calc(100vh - 44px)', maxHeight: 'calc(100vh - 44px)', marginBottom: 24 }),
            // v1.347 maximised (desktop only): true edge-to-edge, whole viewport — the same treatment as My Schedule
            ...(maximized ? { maxWidth: '100%', height: '100dvh', maxHeight: '100dvh', marginBottom: 0, borderRadius: 0, border: 'none', boxShadow: 'none' } : null),
          }}
          onClick={e => e.stopPropagation()}
        >
          {view === 'calendar' ? calendarView : view === 'library' ? libraryView : editorView}
        </div>
      </div>
      {emailDialog}
    </>
  )
}
