// v1.364 — the pin glyph used by Pin Section / Pin Note and the Pinned list (inline SVG, like every other XPadite icon; follows the text colour unless `color` is given).
export function PinIcon({ size = 14, color }: { size?: number; color?: string }) {
  return (
    <svg data-testid="pin-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke={color ?? 'currentColor'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M12 17v5" /><path d="M9 3h6l-1 6 3 3v2H7v-2l3-3-1-6z" />
    </svg>
  )
}
