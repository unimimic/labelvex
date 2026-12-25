import assert from 'node:assert/strict'
import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { IPC_EVENT_CHANNELS, IPC_INVOKE_CHANNELS, IPC_SEND_CHANNELS } from '@shared/channels'
import type {
  ExportDatasetResponse,
  GetLabelResult,
  SaveLabelResult,
  WindowApi
} from '@shared/contracts'

const mockState = vi.hoisted(() => {
  type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown
  type SendListener = (event: unknown, ...args: unknown[]) => void
  type ProtocolHandler = (request: Request) => Promise<Response>

  return {
    invokeHandlers: new Map<string, InvokeHandler>(),
    sendListeners: new Map<string, SendListener[]>(),
    rendererListeners: new Map<string, SendListener[]>(),
    exposedGlobals: new Map<string, unknown>(),
    protocolHandler: null as ProtocolHandler | null,
    privilegedSchemes: [] as unknown[],
    openDialogResult: { canceled: true, filePaths: [] as string[] },
    messageBoxResult: { response: 1 },
    mockWindow: {
      isDestroyed: vi.fn(() => false),
      isMaximized: vi.fn(() => false),
      maximize: vi.fn(),
      unmaximize: vi.fn(),
      minimize: vi.fn(),
      close: vi.fn(),
      webContents: {
        isDestroyed: vi.fn(() => false),
        send: vi.fn()
      }
    },
    netFetch: vi.fn(
      async () =>
        new Response('fake-image-bytes', {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'image/png' }
        })
    ),
    shellOpenExternal: vi.fn(async () => undefined),
    appIsPackaged: false,
    updaterHandlers: new Map<string, (...args: unknown[]) => void>(),
    updaterCheckForUpdates: vi.fn(async () => null),
    updaterDownloadUpdate: vi.fn(async () => []),
    updaterQuitAndInstall: vi.fn(),
    logTransport: {
      file: { level: 'silly' as string, maxSize: 0 },
      console: { level: 'silly' as string }
    },
    logInfo: vi.fn(),
    logWarn: vi.fn(),
    logError: vi.fn()
  }
})

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return mockState.appIsPackaged
    },
    getVersion: vi.fn(() => '0.1.0')
  },
  BrowserWindow: {
    fromWebContents: vi.fn(() => mockState.mockWindow),
    getAllWindows: vi.fn(() => [mockState.mockWindow])
  },
  dialog: {
    showOpenDialog: vi.fn(async () => mockState.openDialogResult),
    showMessageBox: vi.fn(async () => mockState.messageBoxResult)
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      mockState.invokeHandlers.set(channel, handler)
    }),
    on: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      const list = mockState.sendListeners.get(channel) ?? []
      list.push(listener)
      mockState.sendListeners.set(channel, list)
    })
  },
  ipcRenderer: {
    invoke: vi.fn((channel: string, ...args: unknown[]) => ({ invoked: channel, args })),
    send: vi.fn(),
    on: vi.fn((channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
      const list = mockState.rendererListeners.get(channel) ?? []
      list.push(listener)
      mockState.rendererListeners.set(channel, list)
    }),
    removeListener: vi.fn(
      (channel: string, listener: (event: unknown, ...args: unknown[]) => void) => {
        const list = mockState.rendererListeners.get(channel) ?? []
        mockState.rendererListeners.set(
          channel,
          list.filter((fn) => fn !== listener)
        )
      }
    )
  },
  contextBridge: {
    exposeInMainWorld: vi.fn((key: string, value: unknown) => {
      mockState.exposedGlobals.set(key, value)
    })
  },
  protocol: {
    registerSchemesAsPrivileged: vi.fn((schemes: unknown[]) => {
      mockState.privilegedSchemes.push(...schemes)
    }),
    handle: vi.fn((_scheme: string, handler: (request: Request) => Promise<Response>) => {
      mockState.protocolHandler = handler
    })
  },
  net: {
    fetch: mockState.netFetch
  },
  shell: {
    openExternal: mockState.shellOpenExternal
  }
}))

vi.mock('electron-updater', () => ({
  autoUpdater: {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      mockState.updaterHandlers.set(event, cb)
    }),
    checkForUpdates: mockState.updaterCheckForUpdates,
    downloadUpdate: mockState.updaterDownloadUpdate,
    quitAndInstall: mockState.updaterQuitAndInstall
  }
}))

vi.mock('electron-log/main', () => ({
  default: {
    transports: mockState.logTransport,
    info: mockState.logInfo,
    warn: mockState.logWarn,
    error: mockState.logError
  }
}))

import { ipcRenderer } from 'electron'
import { registerIpcHandlers, resetIpcHandlersForTest } from '../src/main/ipcHandlers'
import {
  formatErrorForLog,
  initLogger,
  logger,
  logRendererMessage,
  redactSensitiveText
} from '../src/main/logger'
import {
  buildMediaProtocolUrl,
  registerMediaProtocolHandler,
  registerMediaProtocolPrivileges,
  resetMediaProtocolForTest
} from '../src/main/mediaProtocol'
import { MAX_LABEL_PAYLOAD_BYTES, pathAccessGuard } from '../src/main/pathAccessGuard'
import {
  checkForUpdates,
  downloadUpdate,
  getUpdateState,
  initUpdate,
  installUpdate,
  isInstallingUpdate,
  openUpdateReleasePage,
  resetUpdateForTest,
  supportsInAppAutoUpdate
} from '../src/main/update'

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-ipc-test-'))
  try {
    await fn(dir)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
}

beforeEach(() => {
  mockState.invokeHandlers.clear()
  mockState.sendListeners.clear()
  mockState.rendererListeners.clear()
  mockState.exposedGlobals.clear()
  mockState.protocolHandler = null
  mockState.privilegedSchemes = []
  mockState.openDialogResult = { canceled: true, filePaths: [] }
  mockState.messageBoxResult = { response: 1 }
  mockState.appIsPackaged = false
  mockState.updaterHandlers.clear()
  vi.clearAllMocks()
  resetIpcHandlersForTest()
  resetMediaProtocolForTest()
  resetUpdateForTest()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Main logger & redaction', () => {
  test('redactSensitiveText masks home dirs on macOS, Linux, and Windows', () => {
    expect(redactSensitiveText('Failed at /Users/alice/Desktop/a.png', '/Users/alice')).toBe(
      'Failed at <HOME>/Desktop/a.png'
    )
    expect(redactSensitiveText('Read /home/bob/data/x.json', '/Users/alice')).toBe(
      'Read <HOME>/data/x.json'
    )
    expect(redactSensitiveText('Open C:\\Users\\carol\\img.jpg', '/Users/alice')).toBe(
      'Open <HOME>\\img.jpg'
    )
  })

  test('initLogger, formatErrorForLog, and logRendererMessage sanitize and route levels', () => {
    initLogger()
    expect(mockState.logTransport.file.level).toBe('info')
    expect(mockState.logTransport.file.maxSize).toBe(5 * 1024 * 1024)

    const longErr = new Error('x'.repeat(5000))
    expect(formatErrorForLog(longErr).length).toBeLessThanOrEqual(2000)

    logger.info('Main', 'started')
    logger.warn('Main', 'warned', 'detail')
    logger.error('Main', 'failed', new Error('boom'))
    expect(mockState.logInfo).toHaveBeenCalledTimes(1)
    expect(mockState.logWarn).toHaveBeenCalledTimes(1)
    expect(mockState.logError).toHaveBeenCalledTimes(1)

    logRendererMessage({
      level: 'warn',
      scope: 'Toolbar',
      message: 'msg at /Users/tester/file.png',
      detail: 'stack'
    })
    logRendererMessage({ level: 'info', scope: '', message: 'hello' })
    logRendererMessage({ level: 'error', scope: 'ErrorBoundary', message: 'crash' })
    expect(mockState.logWarn).toHaveBeenCalledWith(
      '[Renderer:Toolbar] msg at <HOME>/file.png',
      'stack'
    )
    expect(mockState.logInfo).toHaveBeenCalledWith('[Renderer] hello')
    expect(mockState.logError).toHaveBeenCalledWith('[Renderer:ErrorBoundary] crash')
  })
})

describe('Media protocol handler', () => {
  test('enforces GET-only, hostname, path parameter, and workspace authorization', async () => {
    registerMediaProtocolPrivileges()
    expect(mockState.privilegedSchemes.length).toBe(1)

    registerMediaProtocolHandler()
    assert.ok(mockState.protocolHandler)

    const postRes = await mockState.protocolHandler(
      new Request('labelvex-media://local?path=a.png', { method: 'POST' })
    )
    expect(postRes.status).toBe(405)

    const badHostRes = await mockState.protocolHandler(
      new Request('labelvex-media://evil?path=a.png')
    )
    expect(badHostRes.status).toBe(403)

    const missingPathRes = await mockState.protocolHandler(new Request('labelvex-media://local'))
    expect(missingPathRes.status).toBe(403)

    await withTempDir(async (root) => {
      const ws = path.join(root, 'ws')
      const outside = path.join(root, 'outside')
      await fsPromises.mkdir(ws, { recursive: true })
      await fsPromises.mkdir(outside, { recursive: true })
      const okImg = path.join(ws, 'ok.png')
      const secretImg = path.join(outside, 'secret.png')
      await fsPromises.writeFile(okImg, 'png')
      await fsPromises.writeFile(secretImg, 'png')

      await pathAccessGuard.setWorkspaceRoot(ws)

      const unauthRes = await mockState.protocolHandler!(
        new Request(buildMediaProtocolUrl(secretImg))
      )
      expect(unauthRes.status).toBe(403)

      const okRes = await mockState.protocolHandler!(new Request(buildMediaProtocolUrl(okImg)))
      expect(okRes.status).toBe(200)
      expect(okRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(okRes.headers.get('cache-control')).toBe('private, no-store')
      expect(mockState.netFetch).toHaveBeenCalledTimes(1)
    })
  })
})

describe('IPC handlers & window lifecycle', () => {
  test('handles settings, window actions, directory opening, label R/W, transfer, and export', async () => {
    let storedLabels = ['cat']
    const closeReadySpy = vi.fn()
    registerIpcHandlers({
      getSavedLabels: () => storedLabels,
      saveLabels: (labels) => {
        storedLabels = labels
      },
      onAppCloseReady: closeReadySpy
    })

    // Idempotent registration guard
    registerIpcHandlers({
      getSavedLabels: () => [],
      saveLabels: () => undefined,
      onAppCloseReady: () => undefined
    })

    // Settings
    const getSetting = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.GET_SAVE_SETTING)!
    const saveSetting = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.SAVE_SETTING)!
    expect(getSetting({})).toEqual(['cat'])
    expect(saveSetting({}, ['dog', 'dog', '', 'bird'])).toEqual({ ok: true })
    expect(storedLabels).toEqual(['dog', 'bird'])

    // Window controls & renderer log forwarding
    const fakeEvent = { sender: { isDestroyed: () => false, send: vi.fn() } }
    mockState.sendListeners.get(IPC_SEND_CHANNELS.MINIMIZE_WINDOW)![0](fakeEvent)
    expect(mockState.mockWindow.minimize).toHaveBeenCalledTimes(1)

    mockState.sendListeners.get(IPC_SEND_CHANNELS.MAXIMIZE_WINDOW)![0](fakeEvent)
    expect(mockState.mockWindow.maximize).toHaveBeenCalledTimes(1)
    mockState.mockWindow.isMaximized.mockReturnValue(true)
    mockState.sendListeners.get(IPC_SEND_CHANNELS.MAXIMIZE_WINDOW)![0](fakeEvent)
    expect(mockState.mockWindow.unmaximize).toHaveBeenCalledTimes(1)

    mockState.sendListeners.get(IPC_SEND_CHANNELS.CLOSE_WINDOW)![0](fakeEvent)
    expect(mockState.mockWindow.close).toHaveBeenCalledTimes(1)

    mockState.sendListeners.get(IPC_SEND_CHANNELS.APP_CLOSE_READY)![0](fakeEvent)
    expect(closeReadySpy).toHaveBeenCalledWith(mockState.mockWindow)

    mockState.sendListeners.get(IPC_SEND_CHANNELS.LOG_RENDERER_ERROR)![0](fakeEvent, {
      level: 'error',
      scope: 'Test',
      message: 'boom'
    })
    expect(mockState.logError).toHaveBeenCalledWith('[Renderer:Test] boom')

    // Canceled dialogs return null / canceled
    const selectDir = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.SELECT_DIRECTORY)!
    const selectDirs = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.SELECT_DIRECTORIES)!
    expect(await selectDir({})).toBeNull()
    expect(await selectDirs({})).toBeNull()

    await withTempDir(async (root) => {
      const ws = path.join(root, 'workspace')
      const target = path.join(root, 'target')
      const out = path.join(root, 'yolo-out')
      await Promise.all([
        fsPromises.mkdir(ws, { recursive: true }),
        fsPromises.mkdir(target, { recursive: true }),
        fsPromises.mkdir(out, { recursive: true })
      ])
      const img = path.join(ws, 'sample.jpg')
      await fsPromises.writeFile(img, 'jpg-data')

      // Open workspace directory
      mockState.openDialogResult = { canceled: false, filePaths: [ws] }
      const openFiles = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.OPEN_FILES_DIRECTORY)!
      const openRes = (await openFiles({})) as { canceled: boolean; files: { fileName: string }[] }
      expect(openRes.canceled).toBe(false)
      expect(openRes.files).toHaveLength(1)

      // Open analysis directory
      const openAnalysis = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DIRECTORY
      )!
      const analysisRes = (await openAnalysis({})) as {
        canceled: boolean
        summary?: { totalImages: number }
      }
      expect(analysisRes.canceled).toBe(false)
      expect(analysisRes.summary?.totalImages).toBe(1)

      // Get & Save label with validation
      const getLabel = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.GET_LABEL)!
      const saveLabel = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.SAVE_LABEL)!

      const initialLabel = (await getLabel({}, img)) as GetLabelResult
      expect(initialLabel.ok).toBe(true)
      expect(initialLabel.hasExistingLabel).toBe(false)

      const badJsonRes = (await saveLabel(
        {},
        { targetpath: img, data: '{not-json' }
      )) as SaveLabelResult
      expect(badJsonRes.ok).toBe(false)

      const hugeRes = (await saveLabel(
        {},
        { targetpath: img, data: 'a'.repeat(MAX_LABEL_PAYLOAD_BYTES + 10) }
      )) as SaveLabelResult
      expect(hugeRes.ok).toBe(false)

      const validDoc = JSON.stringify({
        version: '4.6.0',
        flags: {},
        shapes: [
          {
            label: 'dog',
            points: [
              [10, 10],
              [50, 50]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          }
        ],
        imagePath: 'sample.jpg',
        imageData: null,
        imageWidth: 100,
        imageHeight: 100
      })
      const saveOk = (await saveLabel({}, { targetpath: img, data: validDoc })) as SaveLabelResult
      expect(saveOk.ok).toBe(true)

      const loadedLabel = (await getLabel({}, img)) as GetLabelResult
      expect(loadedLabel.ok).toBe(true)
      expect(loadedLabel.hasExistingLabel).toBe(true)
      expect(loadedLabel.labelData?.shapes).toHaveLength(1)

      // Authorize export dirs via SELECT_DIRECTORY then export
      const exportHandler = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.EXPORT_DATASET)!
      const unauthExport = (await exportHandler(fakeEvent, {
        sourceDir: ws,
        exportDir: out
      })) as ExportDatasetResponse
      expect(unauthExport.success).toBe(false)

      mockState.openDialogResult = { canceled: false, filePaths: [ws] }
      expect(await selectDir({})).toBe(ws)
      mockState.openDialogResult = { canceled: false, filePaths: [out] }
      expect(await selectDir({})).toBe(out)

      const exportOk = (await exportHandler(fakeEvent, {
        sourceDir: ws,
        exportDir: out,
        preferredLabels: ['dog']
      })) as ExportDatasetResponse
      expect(exportOk.success).toBe(true)
      expect(exportOk.processedFiles).toBe(1)

      // Authorize transfer dir and copy image
      mockState.openDialogResult = { canceled: false, filePaths: [target] }
      expect(await selectDirs({})).toEqual([target])
      const copyImg = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.COPY_IMG)!
      const copyRes = (await copyImg({}, [{ src: img, tar: target }])) as {
        summary: { succeeded: number }
      }
      expect(copyRes.summary.succeeded).toBe(1)
    })
  })
})

describe('Preload bridge & Updater', () => {
  test('preload exposes typed WindowApi and cleans up event listeners', async () => {
    const prevIsolated = process.contextIsolated
    Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true })
    try {
      vi.resetModules()
      await import('../src/preload/index')
      const exposedApi = mockState.exposedGlobals.get('api') as WindowApi | undefined
      assert.ok(exposedApi)

      await exposedApi.getSaveSetting()
      expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC_INVOKE_CHANNELS.GET_SAVE_SETTING)

      exposedApi.closeWindow()
      expect(ipcRenderer.send).toHaveBeenCalledWith(IPC_SEND_CHANNELS.CLOSE_WINDOW)

      exposedApi.reportLog({ level: 'error', scope: 'UI', message: 'oops' })
      expect(ipcRenderer.send).toHaveBeenCalledWith(IPC_SEND_CHANNELS.LOG_RENDERER_ERROR, {
        level: 'error',
        scope: 'UI',
        message: 'oops'
      })

      const unsubProgress = exposedApi.onExportProgress(() => undefined)
      expect(mockState.rendererListeners.get(IPC_EVENT_CHANNELS.EXPORT_PROGRESS)).toHaveLength(1)
      unsubProgress()
      expect(mockState.rendererListeners.get(IPC_EVENT_CHANNELS.EXPORT_PROGRESS)).toHaveLength(0)

      const unsubClose = exposedApi.onBeforeAppClose(() => undefined)
      expect(mockState.rendererListeners.get(IPC_EVENT_CHANNELS.APP_BEFORE_CLOSE)).toHaveLength(1)
      unsubClose()
      expect(mockState.rendererListeners.get(IPC_EVENT_CHANNELS.APP_BEFORE_CLOSE)).toHaveLength(0)

      await exposedApi.getUpdateState()
      expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC_INVOKE_CHANNELS.GET_UPDATE_STATE)

      await exposedApi.checkForUpdates()
      expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC_INVOKE_CHANNELS.CHECK_FOR_UPDATES)

      await exposedApi.downloadUpdate()
      expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC_INVOKE_CHANNELS.DOWNLOAD_UPDATE)

      await exposedApi.installUpdate()
      expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC_INVOKE_CHANNELS.INSTALL_UPDATE)

      await exposedApi.openUpdateReleasePage()
      expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC_INVOKE_CHANNELS.OPEN_UPDATE_RELEASE_PAGE)

      const unsubUpdate = exposedApi.onUpdateStateChanged(() => undefined)
      expect(mockState.rendererListeners.get(IPC_EVENT_CHANNELS.UPDATE_STATE_CHANGED)).toHaveLength(
        1
      )
      unsubUpdate()
      expect(mockState.rendererListeners.get(IPC_EVENT_CHANNELS.UPDATE_STATE_CHANGED)).toHaveLength(
        0
      )
    } finally {
      Object.defineProperty(process, 'contextIsolated', {
        value: prevIsolated,
        configurable: true
      })
    }
  })

  test('supportsInAppAutoUpdate enables Windows and Linux AppImage only', () => {
    expect(supportsInAppAutoUpdate('win32', {})).toBe(true)
    expect(supportsInAppAutoUpdate('linux', { APPIMAGE: '/tmp/LabelVex.AppImage' })).toBe(true)
    expect(supportsInAppAutoUpdate('linux', {})).toBe(false)
    expect(supportsInAppAutoUpdate('darwin', {})).toBe(false)
  })

  test('updater supports in-app download and restart install on Windows and broadcasts state', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      mockState.appIsPackaged = false
      initUpdate()
      expect(mockState.updaterCheckForUpdates).not.toHaveBeenCalled()

      mockState.appIsPackaged = true
      initUpdate()
      expect(mockState.updaterCheckForUpdates).toHaveBeenCalledTimes(1)

      const onUpdateAvailable = mockState.updaterHandlers.get('update-available')
      const onDownloadProgress = mockState.updaterHandlers.get('download-progress')
      const onUpdateDownloaded = mockState.updaterHandlers.get('update-downloaded')
      assert.ok(onUpdateAvailable && onDownloadProgress && onUpdateDownloaded)

      onUpdateAvailable({ version: '0.2.0' })
      expect(getUpdateState()).toMatchObject({
        status: 'available',
        canAutoUpdate: true,
        availableVersion: '0.2.0',
        releaseUrl: 'https://github.com/unimimic/labelvex/releases/tag/v0.2.0'
      })
      expect(mockState.mockWindow.webContents.send).toHaveBeenCalledWith(
        IPC_EVENT_CHANNELS.UPDATE_STATE_CHANGED,
        expect.objectContaining({ status: 'available', availableVersion: '0.2.0' })
      )

      const dlRes = await downloadUpdate()
      expect(dlRes.ok).toBe(true)
      expect(mockState.updaterDownloadUpdate).toHaveBeenCalledTimes(1)

      onDownloadProgress({
        percent: 52.4,
        transferred: 5_000_000,
        total: 10_000_000,
        bytesPerSecond: 1_200_000
      })
      expect(getUpdateState()).toMatchObject({
        status: 'downloading',
        downloadPercent: 52,
        transferredBytes: 5_000_000,
        totalBytes: 10_000_000
      })

      onUpdateDownloaded({ version: '0.2.0' })
      expect(getUpdateState()).toMatchObject({
        status: 'downloaded',
        availableVersion: '0.2.0',
        downloadPercent: 100
      })

      const installRes = installUpdate()
      expect(installRes.ok).toBe(true)
      expect(isInstallingUpdate()).toBe(true)
      expect(mockState.updaterQuitAndInstall).toHaveBeenCalledWith(false, true)
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  test('updater falls back to validated GitHub release page on macOS and keeps startup errors silent', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    try {
      mockState.appIsPackaged = true
      initUpdate()

      const onError = mockState.updaterHandlers.get('error')
      const onChecking = mockState.updaterHandlers.get('checking-for-update')
      const onUpdateAvailable = mockState.updaterHandlers.get('update-available')
      assert.ok(onError && onChecking && onUpdateAvailable)

      // Silent background startup check failure returns to idle without error state
      onChecking()
      onError(new Error('net::ERR_INTERNET_DISCONNECTED'))
      expect(getUpdateState().status).toBe('idle')

      // Manual check failure surfaces error state
      mockState.updaterCheckForUpdates.mockRejectedValueOnce(new Error('offline'))
      const manualFail = await checkForUpdates({ manual: true })
      expect(manualFail.ok).toBe(false)
      expect(getUpdateState().status).toBe('error')

      // Available update on macOS rejects in-app download and opens release page safely
      onUpdateAvailable({ version: '0.2.0' })
      expect(getUpdateState().canAutoUpdate).toBe(false)
      const dlBlocked = await downloadUpdate()
      expect(dlBlocked.ok).toBe(false)
      expect(mockState.updaterDownloadUpdate).not.toHaveBeenCalled()

      const openRes = await openUpdateReleasePage()
      expect(openRes.ok).toBe(true)
      expect(mockState.shellOpenExternal).toHaveBeenCalledWith(
        'https://github.com/unimimic/labelvex/releases/tag/v0.2.0'
      )
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })

  test('updater handles inactive runtime null check, error without availableVersion, and failed quitAndInstall safely', async () => {
    const originalPlatform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      mockState.appIsPackaged = true
      mockState.updaterCheckForUpdates.mockResolvedValueOnce(null)

      // Null result without lifecycle events (e.g. Linux .deb) must not hang in 'checking'
      const inactiveRes = await checkForUpdates({ manual: true })
      expect(inactiveRes.ok).toBe(false)
      expect(getUpdateState().status).toBe('idle')

      // Manual check error without availableVersion must not allow downloadUpdate()
      mockState.updaterCheckForUpdates.mockRejectedValueOnce(new Error('network error'))
      const errRes = await checkForUpdates({ manual: true })
      expect(errRes.ok).toBe(false)
      expect(getUpdateState().status).toBe('error')

      const dlNoVer = await downloadUpdate()
      expect(dlNoVer.ok).toBe(false)
      expect(mockState.updaterDownloadUpdate).not.toHaveBeenCalled()

      // If quitAndInstall synchronously dispatches an error event, isInstallingUpdate must reset to false
      const onUpdateDownloaded = mockState.updaterHandlers.get('update-downloaded')
      const onError = mockState.updaterHandlers.get('error')
      assert.ok(onUpdateDownloaded && onError)
      onUpdateDownloaded({ version: '0.2.0' })
      mockState.updaterQuitAndInstall.mockImplementationOnce(() => {
        onError(new Error('installer file missing'))
      })

      const installFail = installUpdate()
      expect(installFail.ok).toBe(false)
      expect(isInstallingUpdate()).toBe(false)
      expect(getUpdateState().status).toBe('error')
    } finally {
      Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
    }
  })
})
