export const LABEL_COLOR_PALETTE = [
  '#38BDF8', // sky
  '#F43F5E', // rose
  '#22C55E', // green
  '#F59E0B', // amber
  '#A855F7', // purple
  '#14B8A6', // teal
  '#F97316', // orange
  '#EC4899', // pink
  '#6366F1', // indigo
  '#84CC16', // lime
  '#06B6D4', // cyan
  '#EAB308' // yellow
] as const

export function hashLabelName(label: string): number {
  let hash = 2166136261
  for (let i = 0; i < label.length; i++) {
    hash ^= label.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function getLabelColor(label: string): string {
  const normalized = label.trim()
  if (!normalized) {
    return LABEL_COLOR_PALETTE[0]
  }
  const index = hashLabelName(normalized) % LABEL_COLOR_PALETTE.length
  return LABEL_COLOR_PALETTE[index]
}

export function hexToRgba(hex: string, alpha: number): string {
  const cleaned = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `rgba(56, 189, 248, ${alpha})`
  }
  const r = parseInt(cleaned.slice(0, 2), 16)
  const g = parseInt(cleaned.slice(2, 4), 16)
  const b = parseInt(cleaned.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}
