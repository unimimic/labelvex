export interface ChangelogSection {
  title: string
  items: string[]
}

export interface ChangelogRelease {
  version: string
  date?: string
  isUnreleased: boolean
  sections: ChangelogSection[]
}

export interface InlineToken {
  type: 'text' | 'code'
  value: string
}

export interface ChangelogUpdateCheck {
  hasNewVersion: boolean
  previousVersion: string | null
}

export const CHANGELOG_LAST_SEEN_KEY = 'labelvex:lastSeenChangelogVersion'
export const RELEASES_PAGE_URL = 'https://github.com/unimimic/labelvex/releases'

const RELEASE_HEADING_RE = /^##\s+\[([^\]]+)\](?:\s*-\s*(\S+))?\s*$/
const SECTION_HEADING_RE = /^###\s+(.+?)\s*$/
const LIST_ITEM_RE = /^-\s+(.+)$/
const UNRELEASED_LABELS = new Set(['unreleased', '未發布', '未釋出'])

export function getAppVersion(): string {
  return typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()
    ? __APP_VERSION__.trim()
    : '0.0.0'
}

export function getRawChangelog(): string {
  return typeof __CHANGELOG_RAW__ === 'string' ? __CHANGELOG_RAW__ : ''
}

export function parseChangelog(markdown: string): ChangelogRelease[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const releases: ChangelogRelease[] = []
  let currentRelease: ChangelogRelease | null = null
  let currentSection: ChangelogSection | null = null

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }

    const releaseMatch = RELEASE_HEADING_RE.exec(line)
    if (releaseMatch) {
      const version = releaseMatch[1].trim()
      const date = releaseMatch[2]?.trim()
      const isUnreleased = UNRELEASED_LABELS.has(version.toLowerCase())
      currentRelease = {
        version,
        date: date || undefined,
        isUnreleased,
        sections: []
      }
      releases.push(currentRelease)
      currentSection = null
      continue
    }

    if (!currentRelease) {
      continue
    }

    const sectionMatch = SECTION_HEADING_RE.exec(line)
    if (sectionMatch) {
      currentSection = {
        title: sectionMatch[1].trim(),
        items: []
      }
      currentRelease.sections.push(currentSection)
      continue
    }

    const itemMatch = LIST_ITEM_RE.exec(line)
    if (itemMatch) {
      if (!currentSection) {
        currentSection = { title: '變更', items: [] }
        currentRelease.sections.push(currentSection)
      }
      currentSection.items.push(itemMatch[1].trim())
    }
  }

  return releases.filter((release) => {
    const nonEmptySections = release.sections.filter((section) => section.items.length > 0)
    release.sections = nonEmptySections
    return nonEmptySections.length > 0
  })
}

export function tokenizeInlineCode(text: string): InlineToken[] {
  const tokens: InlineToken[] = []
  const parts = text.split('`')

  if (parts.length === 1 || parts.length % 2 === 0) {
    return [{ type: 'text', value: text }]
  }

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (!part) {
      continue
    }
    tokens.push({
      type: i % 2 === 1 ? 'code' : 'text',
      value: part
    })
  }

  return tokens.length > 0 ? tokens : [{ type: 'text', value: text }]
}

function getSafeStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
  } catch {
    // Ignore restricted storage access
  }
  return null
}

export function checkVersionUpdate(
  currentVersion: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getSafeStorage()
): ChangelogUpdateCheck {
  if (!storage || !currentVersion) {
    return { hasNewVersion: false, previousVersion: null }
  }

  try {
    const stored = storage.getItem(CHANGELOG_LAST_SEEN_KEY)
    if (!stored) {
      // First run on a fresh install: record baseline without interrupting with a modal
      storage.setItem(CHANGELOG_LAST_SEEN_KEY, currentVersion)
      return { hasNewVersion: false, previousVersion: null }
    }
    if (stored !== currentVersion) {
      return { hasNewVersion: true, previousVersion: stored }
    }
  } catch {
    // Ignore storage read/write errors
  }

  return { hasNewVersion: false, previousVersion: null }
}

export function markVersionSeen(
  currentVersion: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = getSafeStorage()
): void {
  if (!storage || !currentVersion) {
    return
  }
  try {
    storage.setItem(CHANGELOG_LAST_SEEN_KEY, currentVersion)
  } catch {
    // Ignore storage write errors
  }
}
