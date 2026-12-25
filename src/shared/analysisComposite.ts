import type { AnalysisDrilldownRequest, CompositeAxisSpec } from './contracts'

export const MISSING_FOLDER_SEGMENT = '(未分類)'
export const LABEL_STATUS_LABELED = '已標註'
export const LABEL_STATUS_UNLABELED = '未標註'
export const COMPOSITE_KEY_SEPARATOR = ' / '

/**
 * Splits a relative file path (POSIX or Windows separators) into its parent directory segments.
 * Example: '2026-01/camA/img.jpg' -> ['2026-01', 'camA']; 'img.jpg' -> [].
 */
export function extractFolderSegmentsFromRelativePath(relativePath: string): string[] {
  if (!relativePath) {
    return []
  }
  const normalized = relativePath.replace(/\\/g, '/')
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length <= 1) {
    return []
  }
  return parts.slice(0, -1)
}

export function formatCompositeKey(parts: readonly string[]): string {
  return parts.join(COMPOSITE_KEY_SEPARATOR)
}

export function extractFolderKeyParts(
  segments: readonly string[],
  levels: readonly number[]
): string[] {
  return levels.map((level) =>
    level >= 0 && level < segments.length && segments[level]
      ? segments[level]
      : MISSING_FOLDER_SEGMENT
  )
}

export function sanitizeAxisSpec(spec: unknown): CompositeAxisSpec | null {
  if (!spec || typeof spec !== 'object') {
    return null
  }
  const raw = spec as { mode?: unknown; levels?: unknown }
  if (raw.mode !== 'folders' && raw.mode !== 'class' && raw.mode !== 'labelStatus') {
    return null
  }
  if (raw.mode === 'folders') {
    if (!Array.isArray(raw.levels) || raw.levels.length === 0) {
      return null
    }
    const levels: number[] = []
    const seen = new Set<number>()
    for (const lv of raw.levels) {
      if (typeof lv !== 'number' || !Number.isInteger(lv) || lv < 0 || lv > 64) {
        return null
      }
      if (!seen.has(lv)) {
        seen.add(lv)
        levels.push(lv)
      }
    }
    return { mode: 'folders', levels }
  }
  return { mode: raw.mode, levels: [] }
}

export function matchesSingleAxis(
  segments: readonly string[],
  uniqueClasses: readonly string[],
  axis: CompositeAxisSpec,
  keyParts: readonly string[]
): boolean {
  if (axis.mode === 'folders') {
    if (axis.levels.length !== keyParts.length) {
      return false
    }
    for (let i = 0; i < axis.levels.length; i++) {
      const level = axis.levels[i]
      const actual =
        level >= 0 && level < segments.length && segments[level]
          ? segments[level]
          : MISSING_FOLDER_SEGMENT
      if (actual !== keyParts[i]) {
        return false
      }
    }
    return true
  }

  if (axis.mode === 'labelStatus') {
    if (keyParts.length !== 1) {
      return false
    }
    const status = uniqueClasses.length > 0 ? LABEL_STATUS_LABELED : LABEL_STATUS_UNLABELED
    return status === keyParts[0]
  }

  // axis.mode === 'class'
  if (keyParts.length !== 1) {
    return false
  }
  return uniqueClasses.includes(keyParts[0])
}

export function matchesDrilldownCriteria(
  segments: readonly string[],
  uniqueClasses: readonly string[],
  request: Pick<
    AnalysisDrilldownRequest,
    'xAxis' | 'yAxis' | 'xKeyParts' | 'yKeyParts' | 'filterClass'
  >
): boolean {
  if (!matchesSingleAxis(segments, uniqueClasses, request.xAxis, request.xKeyParts)) {
    return false
  }
  if (!matchesSingleAxis(segments, uniqueClasses, request.yAxis, request.yKeyParts)) {
    return false
  }
  if (
    request.filterClass &&
    request.xAxis.mode !== 'class' &&
    request.yAxis.mode !== 'class' &&
    !uniqueClasses.includes(request.filterClass)
  ) {
    return false
  }
  return true
}
