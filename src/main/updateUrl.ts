const RELEASES_BASE_URL = 'https://github.com/unimimic/labelvex/releases'
const SAFE_SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/**
 * Builds a validated HTTPS GitHub Releases URL for manual download.
 * Falls back to `/releases/latest` if the version string is missing or malformed.
 */
export function buildReleaseDownloadUrl(version?: string): string {
  if (typeof version === 'string') {
    const cleaned = version.trim().replace(/^v/i, '')
    if (SAFE_SEMVER_RE.test(cleaned)) {
      return `${RELEASES_BASE_URL}/tag/v${cleaned}`
    }
  }
  return `${RELEASES_BASE_URL}/latest`
}
