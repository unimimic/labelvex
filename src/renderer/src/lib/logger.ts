import type { RendererLogPayload } from '@shared/contracts'

function stringifyError(error: unknown): string | undefined {
  if (error === undefined) {
    return undefined
  }
  if (error instanceof Error) {
    return error.stack || `${error.name}: ${error.message}`
  }
  return String(error)
}

export function logRendererEvent(
  level: RendererLogPayload['level'],
  scope: string,
  message: string,
  error?: unknown
): void {
  const detail = stringifyError(error)
  if (typeof window !== 'undefined' && typeof window.api?.reportLog === 'function') {
    window.api.reportLog({ level, scope, message, detail })
    return
  }

  if (level === 'error') {
    console.error(`[${scope}] ${message}`, error ?? '')
  } else if (level === 'warn') {
    console.warn(`[${scope}] ${message}`, error ?? '')
  }
}
