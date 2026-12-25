import log from 'electron-log/main'
import * as os from 'node:os'
import type { RendererLogPayload } from '@shared/contracts'

const MAX_LOG_FIELD_LENGTH = 2000
const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024

let loggerInitialized = false

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Redacts local OS user home directory segments from log messages and stack traces
 * so exported diagnostic logs do not leak usernames or personal filesystem layouts.
 */
export function redactSensitiveText(input: string, homeDir: string = os.homedir()): string {
  let sanitized = input
  if (homeDir && homeDir.length > 1) {
    const normalizedHome = homeDir.replace(/\\/g, '/')
    const homePatterns = Array.from(new Set([homeDir, normalizedHome]))
    for (const candidate of homePatterns) {
      sanitized = sanitized.replace(new RegExp(escapeRegExp(candidate), 'gi'), '<HOME>')
    }
  }

  // Fallback pattern for any other macOS, Linux, or Windows user home paths
  sanitized = sanitized
    .replace(/(?:\/Users|\/home)\/[^/\s:'"\\]+/g, '<HOME>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s:'"]+/g, '<HOME>')

  return sanitized
}

export function formatErrorForLog(error: unknown): string {
  if (error instanceof Error) {
    const raw = error.stack || `${error.name}: ${error.message}`
    return redactSensitiveText(raw).slice(0, MAX_LOG_FIELD_LENGTH)
  }
  return redactSensitiveText(String(error)).slice(0, MAX_LOG_FIELD_LENGTH)
}

export function initLogger(): void {
  if (loggerInitialized) {
    return
  }
  loggerInitialized = true

  log.transports.file.level = 'info'
  log.transports.file.maxSize = MAX_LOG_FILE_BYTES
  log.transports.console.level = process.env.NODE_ENV === 'production' ? 'warn' : 'info'
}

export const logger = {
  info(scope: string, message: string, detail?: unknown): void {
    const text = `[${scope}] ${redactSensitiveText(message).slice(0, MAX_LOG_FIELD_LENGTH)}`
    if (detail !== undefined) {
      log.info(text, formatErrorForLog(detail))
    } else {
      log.info(text)
    }
  },
  warn(scope: string, message: string, detail?: unknown): void {
    const text = `[${scope}] ${redactSensitiveText(message).slice(0, MAX_LOG_FIELD_LENGTH)}`
    if (detail !== undefined) {
      log.warn(text, formatErrorForLog(detail))
    } else {
      log.warn(text)
    }
  },
  error(scope: string, message: string, error?: unknown): void {
    const text = `[${scope}] ${redactSensitiveText(message).slice(0, MAX_LOG_FIELD_LENGTH)}`
    if (error !== undefined) {
      log.error(text, formatErrorForLog(error))
    } else {
      log.error(text)
    }
  }
}

export function logRendererMessage(payload: RendererLogPayload): void {
  if (!payload || typeof payload !== 'object') {
    return
  }
  const scope =
    typeof payload.scope === 'string' && payload.scope.trim().length > 0
      ? `Renderer:${payload.scope.trim().slice(0, 64)}`
      : 'Renderer'
  const message =
    typeof payload.message === 'string' ? payload.message.slice(0, MAX_LOG_FIELD_LENGTH) : ''
  const detail =
    typeof payload.detail === 'string' && payload.detail.length > 0
      ? payload.detail.slice(0, MAX_LOG_FIELD_LENGTH)
      : undefined

  if (payload.level === 'warn') {
    logger.warn(scope, message, detail)
  } else if (payload.level === 'info') {
    logger.info(scope, message, detail)
  } else {
    logger.error(scope, message, detail)
  }
}
