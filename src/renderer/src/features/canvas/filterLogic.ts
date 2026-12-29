export type LabelStatusFilter = 'all' | 'unlabeled' | 'empty' | 'labeled'

export interface FilterableImgFile {
  path: string
  classes: string[]
  hasLabelFile?: boolean
  show: boolean
}

export function matchesLabelStatusFilter(
  file: { classes: readonly string[]; hasLabelFile?: boolean },
  statusFilter: LabelStatusFilter
): boolean {
  if (statusFilter === 'all') {
    return true
  }
  const hasObjects = file.classes.length > 0
  const hasFile = Boolean(file.hasLabelFile) || hasObjects
  if (statusFilter === 'labeled') {
    return hasObjects
  }
  if (statusFilter === 'empty') {
    return hasFile && !hasObjects
  }
  return !hasFile && !hasObjects
}

export function hasMatchingLabel(
  selectedLabels: readonly string[],
  fileClasses: readonly string[],
  selectedLabelSet?: ReadonlySet<string> | null
): boolean {
  if (selectedLabels.length === 0) {
    return true
  }
  if (fileClasses.length === 0) {
    return false
  }
  if (selectedLabels.length === 1) {
    return fileClasses.includes(selectedLabels[0])
  }
  if (selectedLabelSet) {
    for (let i = 0; i < fileClasses.length; i++) {
      if (selectedLabelSet.has(fileClasses[i])) {
        return true
      }
    }
    return false
  }
  const classSet = new Set(fileClasses)
  return selectedLabels.some((label) => classSet.has(label))
}

export const MAX_FILTER_REGEXP_LENGTH = 200

// Rejects common nested-quantifier patterns that trigger catastrophic backtracking (ReDoS),
// such as `(a+)+`, `(\w*)*`, `(a+){2,}`, or `(.+)+`.
const NESTED_QUANTIFIER_RE = /\((?:[^()\\]|\\.)*[+*?]\s*(?:\{[^}]*\})?\s*\)\s*(?:[+*]|\{\s*\d+\s*,)/

export function compileSafeRegExp(regexpPattern: string): RegExp | null {
  if (!regexpPattern || regexpPattern.length > MAX_FILTER_REGEXP_LENGTH) {
    return null
  }
  if (NESTED_QUANTIFIER_RE.test(regexpPattern)) {
    return null
  }
  try {
    return new RegExp(regexpPattern)
  } catch {
    return null
  }
}

export function matchesFileFilter(
  file: { path: string; classes: readonly string[]; hasLabelFile?: boolean },
  selectedLabels: readonly string[],
  regex: RegExp | null,
  selectedLabelSet?: ReadonlySet<string> | null,
  labelStatus: LabelStatusFilter = 'all'
): boolean {
  if (regex && !regex.test(file.path)) {
    return false
  }
  if (!matchesLabelStatusFilter(file, labelStatus)) {
    return false
  }
  return hasMatchingLabel(selectedLabels, file.classes, selectedLabelSet)
}

/**
 * Computes visibility (`show`) using AND intersection of RegExp, label status, and selected labels.
 * Invalid regular expressions gracefully fall back to matching all paths without throwing.
 */
export function applyFileFilters<T extends FilterableImgFile>(
  imgFileInfoList: T[],
  selectedLabels: string[],
  regexpPattern: string,
  labelStatus: LabelStatusFilter = 'all'
): void {
  const regex = compileSafeRegExp(regexpPattern)
  const selectedLabelSet = selectedLabels.length > 1 ? new Set(selectedLabels) : null
  for (const file of imgFileInfoList) {
    const nextShow = matchesFileFilter(file, selectedLabels, regex, selectedLabelSet, labelStatus)
    if (file.show !== nextShow) {
      file.show = nextShow
    }
  }
}
