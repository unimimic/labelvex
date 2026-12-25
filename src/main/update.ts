import { app, BrowserWindow, shell } from 'electron'
import {
  autoUpdater,
  type ProgressInfo,
  type UpdateDownloadedEvent,
  type UpdateInfo
} from 'electron-updater'
import { IPC_EVENT_CHANNELS } from '@shared/channels'
import type { AppUpdateState, UpdateActionResult } from '@shared/contracts'
import { logger } from './logger'
import { buildReleaseDownloadUrl } from './updateUrl'

export { buildReleaseDownloadUrl }

/**
 * Plan B hybrid auto-update capability:
 * - Windows (NSIS) and Linux (AppImage) support in-app download + quitAndInstall without code signing.
 * - macOS (unsigned Squirrel.Mac) and non-AppImage Linux (.deb) fall back to opening GitHub Releases.
 */
export function supportsInAppAutoUpdate(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (platform === 'win32') {
    return true
  }
  if (platform === 'linux') {
    return Boolean(env.APPIMAGE)
  }
  return false
}

function getSafeCurrentVersion(): string {
  try {
    return typeof app.getVersion === 'function' ? app.getVersion() : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function normalizeVersion(version?: string): string | undefined {
  if (typeof version !== 'string') {
    return undefined
  }
  const cleaned = version.trim().replace(/^v/i, '')
  return cleaned.length > 0 ? cleaned : undefined
}

function formatUpdateError(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim()
  }
  const text = String(error ?? '').trim()
  return text.length > 0 ? text : '無法連線至更新伺服器，請稍後再試'
}

function createInitialState(): AppUpdateState {
  return {
    status: 'idle',
    canAutoUpdate: supportsInAppAutoUpdate(),
    currentVersion: getSafeCurrentVersion()
  }
}

let updateInitialized = false
let listenersAttached = false
let isManualCheckInProgress = false
let installingUpdate = false
let currentState: AppUpdateState = createInitialState()

function broadcastUpdateState(): void {
  const snapshot: AppUpdateState = { ...currentState }
  const windows =
    typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []
  for (const win of windows) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(IPC_EVENT_CHANNELS.UPDATE_STATE_CHANGED, snapshot)
    }
  }
}

function setUpdateState(next: AppUpdateState): void {
  currentState = next
  broadcastUpdateState()
}

function ensureUpdaterListeners(): void {
  if (listenersAttached) {
    return
  }
  listenersAttached = true

  // Never download or install silently without explicit user action.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.autoRunAppAfterInstall = true

  autoUpdater.on('checking-for-update', () => {
    setUpdateState({
      status: 'checking',
      canAutoUpdate: supportsInAppAutoUpdate(),
      currentVersion: getSafeCurrentVersion()
    })
  })

  autoUpdater.on('update-available', (info: UpdateInfo) => {
    isManualCheckInProgress = false
    const availableVersion = normalizeVersion(info?.version)
    setUpdateState({
      status: 'available',
      canAutoUpdate: supportsInAppAutoUpdate(),
      currentVersion: getSafeCurrentVersion(),
      availableVersion,
      releaseUrl: buildReleaseDownloadUrl(info?.version)
    })
  })

  autoUpdater.on('update-not-available', () => {
    isManualCheckInProgress = false
    setUpdateState({
      status: 'not-available',
      canAutoUpdate: supportsInAppAutoUpdate(),
      currentVersion: getSafeCurrentVersion()
    })
  })

  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    const rawPercent = typeof progress?.percent === 'number' ? progress.percent : 0
    const clampedPercent = Math.max(0, Math.min(100, Math.round(rawPercent)))
    setUpdateState({
      ...currentState,
      status: 'downloading',
      canAutoUpdate: supportsInAppAutoUpdate(),
      currentVersion: getSafeCurrentVersion(),
      downloadPercent: clampedPercent,
      transferredBytes:
        typeof progress?.transferred === 'number' ? progress.transferred : undefined,
      totalBytes: typeof progress?.total === 'number' ? progress.total : undefined,
      bytesPerSecond:
        typeof progress?.bytesPerSecond === 'number' ? progress.bytesPerSecond : undefined,
      error: undefined
    })
  })

  autoUpdater.on('update-downloaded', (info: UpdateDownloadedEvent) => {
    isManualCheckInProgress = false
    const availableVersion = normalizeVersion(info?.version) ?? currentState.availableVersion
    setUpdateState({
      status: 'downloaded',
      canAutoUpdate: supportsInAppAutoUpdate(),
      currentVersion: getSafeCurrentVersion(),
      availableVersion,
      releaseUrl: buildReleaseDownloadUrl(availableVersion),
      downloadPercent: 100
    })
  })

  autoUpdater.on('error', (error: Error) => {
    logger.error('Updater', '更新檢查或下載失敗', error)
    const wasInstalling = installingUpdate
    installingUpdate = false
    const shouldSurfaceError =
      isManualCheckInProgress || currentState.status === 'downloading' || wasInstalling
    isManualCheckInProgress = false

    if (!shouldSurfaceError) {
      // Keep offline background startup checks silent
      if (currentState.status === 'checking') {
        setUpdateState({
          status: 'idle',
          canAutoUpdate: supportsInAppAutoUpdate(),
          currentVersion: getSafeCurrentVersion()
        })
      }
      return
    }

    setUpdateState({
      ...currentState,
      status: 'error',
      canAutoUpdate: supportsInAppAutoUpdate(),
      currentVersion: getSafeCurrentVersion(),
      releaseUrl: currentState.releaseUrl ?? buildReleaseDownloadUrl(currentState.availableVersion),
      error: formatUpdateError(error)
    })
  })
}

export function getUpdateState(): AppUpdateState {
  return {
    ...currentState,
    canAutoUpdate: supportsInAppAutoUpdate(),
    currentVersion: getSafeCurrentVersion()
  }
}

export function isInstallingUpdate(): boolean {
  return installingUpdate
}

export const initUpdate = (): void => {
  currentState = createInitialState()
  if (!app.isPackaged || updateInitialized) {
    return
  }
  updateInitialized = true
  ensureUpdaterListeners()

  void autoUpdater.checkForUpdates().catch((error) => {
    logger.error('Updater', '啟動更新檢查失敗', error)
    if (currentState.status === 'checking') {
      setUpdateState({
        status: 'idle',
        canAutoUpdate: supportsInAppAutoUpdate(),
        currentVersion: getSafeCurrentVersion()
      })
    }
  })
}

export async function checkForUpdates(options?: { manual?: boolean }): Promise<UpdateActionResult> {
  if (!app.isPackaged) {
    return {
      ok: false,
      state: getUpdateState(),
      error: '僅正式封裝版本支援線上檢查更新'
    }
  }

  if (
    currentState.status === 'checking' ||
    currentState.status === 'downloading' ||
    currentState.status === 'downloaded'
  ) {
    return { ok: true, state: getUpdateState() }
  }

  ensureUpdaterListeners()
  isManualCheckInProgress = Boolean(options?.manual)
  setUpdateState({
    status: 'checking',
    canAutoUpdate: supportsInAppAutoUpdate(),
    currentVersion: getSafeCurrentVersion()
  })

  try {
    const checkResult = await autoUpdater.checkForUpdates()
    const latestState = getUpdateState()
    // Some runtimes (e.g. Linux .deb where AppImageUpdater.isUpdaterActive() is false)
    // resolve to null without emitting any lifecycle events. Avoid getting stuck in 'checking'.
    if (checkResult == null && latestState.status === 'checking') {
      isManualCheckInProgress = false
      setUpdateState({
        status: 'idle',
        canAutoUpdate: supportsInAppAutoUpdate(),
        currentVersion: getSafeCurrentVersion()
      })
      return {
        ok: false,
        state: getUpdateState(),
        error: '目前安裝方式不支援自動檢查更新，請前往 GitHub Releases 查看最新版本'
      }
    }
    isManualCheckInProgress = false
    return {
      ok: latestState.status !== 'error',
      state: latestState,
      error: latestState.error
    }
  } catch (error) {
    logger.error('Updater', '檢查更新失敗', error)
    const message = formatUpdateError(error)
    if (isManualCheckInProgress) {
      setUpdateState({
        status: 'error',
        canAutoUpdate: supportsInAppAutoUpdate(),
        currentVersion: getSafeCurrentVersion(),
        releaseUrl: buildReleaseDownloadUrl(),
        error: message
      })
    } else if (getUpdateState().status === 'checking') {
      setUpdateState({
        status: 'idle',
        canAutoUpdate: supportsInAppAutoUpdate(),
        currentVersion: getSafeCurrentVersion()
      })
    }
    isManualCheckInProgress = false
    return { ok: false, state: getUpdateState(), error: message }
  }
}

export async function downloadUpdate(): Promise<UpdateActionResult> {
  if (!app.isPackaged) {
    return {
      ok: false,
      state: getUpdateState(),
      error: '僅正式封裝版本支援下載更新'
    }
  }

  if (!supportsInAppAutoUpdate()) {
    return {
      ok: false,
      state: getUpdateState(),
      error: '目前平台不支援應用程式內自動更新，請前往 GitHub Releases 手動下載'
    }
  }

  if (currentState.status === 'downloading' || currentState.status === 'downloaded') {
    return { ok: true, state: getUpdateState() }
  }

  if (
    (currentState.status !== 'available' && currentState.status !== 'error') ||
    !currentState.availableVersion
  ) {
    return {
      ok: false,
      state: getUpdateState(),
      error: '目前沒有可下載的新版本'
    }
  }

  ensureUpdaterListeners()
  setUpdateState({
    ...currentState,
    status: 'downloading',
    canAutoUpdate: true,
    currentVersion: getSafeCurrentVersion(),
    downloadPercent: 0,
    error: undefined
  })

  try {
    await autoUpdater.downloadUpdate()
    return {
      ok: currentState.status !== 'error',
      state: getUpdateState(),
      error: currentState.error
    }
  } catch (error) {
    logger.error('Updater', '下載更新失敗', error)
    const message = formatUpdateError(error)
    setUpdateState({
      ...currentState,
      status: 'error',
      canAutoUpdate: true,
      currentVersion: getSafeCurrentVersion(),
      releaseUrl: currentState.releaseUrl ?? buildReleaseDownloadUrl(currentState.availableVersion),
      error: message
    })
    return { ok: false, state: getUpdateState(), error: message }
  }
}

export function installUpdate(): UpdateActionResult {
  if (!app.isPackaged) {
    return {
      ok: false,
      state: getUpdateState(),
      error: '僅正式封裝版本支援安裝更新'
    }
  }

  if (!supportsInAppAutoUpdate()) {
    return {
      ok: false,
      state: getUpdateState(),
      error: '目前平台不支援應用程式內自動更新'
    }
  }

  if (currentState.status !== 'downloaded') {
    return {
      ok: false,
      state: getUpdateState(),
      error: '更新檔尚未下載完成'
    }
  }

  installingUpdate = true
  try {
    autoUpdater.quitAndInstall(false, true)
    const latestState = getUpdateState()
    if (latestState.status === 'error') {
      installingUpdate = false
      return { ok: false, state: latestState, error: latestState.error }
    }
    return { ok: true, state: latestState }
  } catch (error) {
    installingUpdate = false
    logger.error('Updater', '重啟安裝更新失敗', error)
    const message = formatUpdateError(error)
    setUpdateState({
      ...currentState,
      status: 'error',
      error: message
    })
    return { ok: false, state: getUpdateState(), error: message }
  }
}

export async function openUpdateReleasePage(): Promise<UpdateActionResult> {
  const downloadUrl = buildReleaseDownloadUrl(currentState.availableVersion)
  try {
    await shell.openExternal(downloadUrl)
    return { ok: true, state: getUpdateState() }
  } catch (error) {
    logger.error('Updater', '開啟 GitHub Releases 頁面失敗', error)
    return {
      ok: false,
      state: getUpdateState(),
      error: formatUpdateError(error)
    }
  }
}

export function resetUpdateForTest(): void {
  updateInitialized = false
  listenersAttached = false
  isManualCheckInProgress = false
  installingUpdate = false
  currentState = createInitialState()
}
