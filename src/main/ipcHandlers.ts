import { BrowserWindow, dialog, ipcMain } from 'electron'
import { IPC_EVENT_CHANNELS, IPC_INVOKE_CHANNELS, IPC_SEND_CHANNELS } from '@shared/channels'
import type {
  AnalysisDrilldownRequest,
  AnalysisDrilldownResponse,
  AnnotationHealthReport,
  AppPreferences,
  AppUpdateState,
  CopyImagesResponse,
  ExportDatasetRequest,
  ExportDatasetResponse,
  GetLabelResult,
  MoveImagesResponse,
  OpenAnalysisDirectoryResponse,
  OpenAnalysisDrilldownInWorkspaceResponse,
  OpenAnalysisFilesInWorkspaceRequest,
  OpenAnalysisFilesInWorkspaceResponse,
  OpenFilesDirectoryResponse,
  RendererLogPayload,
  RunAnalysisHealthCheckRequest,
  SaveLabelResult,
  SaveSettingResult,
  TransferPair,
  UpdateActionResult
} from '@shared/contracts'
import {
  analyzeDirectoryAsync,
  invalidateAnalysisCache,
  queryAnalysisDrilldownAsync
} from './analysis'
import { runAnnotationHealthCheckAsync } from './annotationHealth'
import { runWithConcurrency } from './concurrency'
import { exportDatasetAsync } from './exportDatasetService'
import { atomicWriteFile, transferImagesWithLabels } from './fileOperations'
import {
  getFullFileDetailAsync,
  safeReadLabelFile,
  scanDirectoryWithLabelsAsync,
  SUPPORTED_IMAGE_EXTENSIONS
} from './fileUtils'
import { logRendererMessage } from './logger'
import { buildMediaProtocolUrl } from './mediaProtocol'
import { MAX_LABEL_PAYLOAD_BYTES, pathAccessGuard } from './pathAccessGuard'
import {
  checkForUpdates,
  downloadUpdate,
  getUpdateState,
  installUpdate,
  openUpdateReleasePage
} from './update'
import type { ExportProgress } from './workers/exportWorker'

export interface IpcHandlerDeps {
  getSavedLabels: () => string[]
  saveLabels: (labels: string[]) => void
  getAppPreferences?: () => AppPreferences
  saveAppPreferences?: (preferences: Partial<AppPreferences>) => void
  onAppCloseReady: (win: BrowserWindow) => void
}

let handlersRegistered = false
let isExportInProgress = false
let activeExportController: AbortController | null = null

export function resetIpcHandlersForTest(): void {
  handlersRegistered = false
  isExportInProgress = false
  activeExportController = null
}

export function registerIpcHandlers(deps: IpcHandlerDeps): void {
  if (handlersRegistered) {
    return
  }
  handlersRegistered = true

  ipcMain.handle(IPC_INVOKE_CHANNELS.GET_SAVE_SETTING, (): string[] => {
    const saved = deps.getSavedLabels()
    return Array.isArray(saved) ? saved : []
  })

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.SAVE_SETTING,
    (_event, labels: string[]): SaveSettingResult => {
      try {
        const sanitized = Array.isArray(labels)
          ? Array.from(
              new Set(
                labels.filter((item): item is string => typeof item === 'string' && item.length > 0)
              )
            )
          : []
        deps.saveLabels(sanitized)
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(IPC_INVOKE_CHANNELS.GET_APP_PREFERENCES, (): AppPreferences => {
    const prefs = deps.getAppPreferences?.()
    return {
      autoSaveEmptyLabel: Boolean(prefs?.autoSaveEmptyLabel)
    }
  })

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.SAVE_APP_PREFERENCES,
    (_event, preferences: Partial<AppPreferences>): SaveSettingResult => {
      try {
        const sanitized: Partial<AppPreferences> = {}
        if (preferences && typeof preferences === 'object') {
          if (typeof preferences.autoSaveEmptyLabel === 'boolean') {
            sanitized.autoSaveEmptyLabel = preferences.autoSaveEmptyLabel
          }
        }
        deps.saveAppPreferences?.(sanitized)
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.on(IPC_SEND_CHANNELS.CLOSE_WINDOW, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      win.close()
    }
  })

  ipcMain.on(IPC_SEND_CHANNELS.MAXIMIZE_WINDOW, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) {
      return
    }
    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  })

  ipcMain.on(IPC_SEND_CHANNELS.MINIMIZE_WINDOW, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      win.minimize()
    }
  })

  ipcMain.on(IPC_SEND_CHANNELS.APP_CLOSE_READY, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) {
      deps.onAppCloseReady(win)
    }
  })

  ipcMain.on(IPC_SEND_CHANNELS.LOG_RENDERER_ERROR, (_event, payload: RendererLogPayload) => {
    logRendererMessage(payload)
  })

  ipcMain.handle(IPC_INVOKE_CHANNELS.SELECT_DIRECTORY, async (): Promise<string | null> => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    const selectedDir = result.filePaths[0]
    await pathAccessGuard.authorizeExportDir(selectedDir)
    return selectedDir
  })

  ipcMain.handle(IPC_INVOKE_CHANNELS.SELECT_DIRECTORIES, async (): Promise<string[] | null> => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'multiSelections']
    })
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    await Promise.all(
      result.filePaths.map((dir) => pathAccessGuard.authorizeTransferTargetDir(dir))
    )
    return result.filePaths
  })

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.OPEN_FILES_DIRECTORY,
    async (): Promise<OpenFilesDirectoryResponse> => {
      const result = await dialog.showOpenDialog({
        properties: ['openDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true, dir: '', files: [], warnings: [] }
      }
      const selectedDir = result.filePaths[0]
      await pathAccessGuard.setWorkspaceRoot(selectedDir)
      const scanned = await scanDirectoryWithLabelsAsync(selectedDir, SUPPORTED_IMAGE_EXTENSIONS)
      const detailed = await getFullFileDetailAsync(
        selectedDir,
        scanned.imageFiles,
        scanned.jsonFileSet,
        scanned.jsonFileByLowerKey
      )
      return {
        canceled: false,
        dir: selectedDir,
        files: detailed.details,
        warnings: [...scanned.warnings, ...detailed.warnings]
      }
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DIRECTORY,
    async (): Promise<OpenAnalysisDirectoryResponse> => {
      const result = await dialog.showOpenDialog({
        properties: ['openDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true, dir: '', warnings: [] }
      }
      const selectedDir = result.filePaths[0]
      const realDir = (await pathAccessGuard.setAnalysisRoot(selectedDir)) ?? selectedDir
      const analyzed = await analyzeDirectoryAsync(realDir)
      return {
        canceled: false,
        dir: selectedDir,
        summary: analyzed.summary,
        warnings: analyzed.warnings
      }
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.QUERY_ANALYSIS_DRILLDOWN,
    async (_event, request: AnalysisDrilldownRequest): Promise<AnalysisDrilldownResponse> => {
      try {
        const checked = await pathAccessGuard.validateAuthorizedAnalysisDir(request?.dir ?? '')
        if (!checked.ok) {
          return {
            ok: false,
            files: [],
            totalMatched: 0,
            truncated: false,
            error: checked.error
          }
        }
        return await queryAnalysisDrilldownAsync(checked.value, request)
      } catch (error) {
        return {
          ok: false,
          files: [],
          totalMatched: 0,
          truncated: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DRILLDOWN_IN_WORKSPACE,
    async (
      _event,
      request: AnalysisDrilldownRequest
    ): Promise<OpenAnalysisDrilldownInWorkspaceResponse> => {
      try {
        const checked = await pathAccessGuard.validateAuthorizedAnalysisDir(request?.dir ?? '')
        if (!checked.ok) {
          return {
            ok: false,
            dir: '',
            files: [],
            error: checked.error
          }
        }
        const drilldown = await queryAnalysisDrilldownAsync(checked.value, request, 0)
        if (!drilldown.ok) {
          return {
            ok: false,
            dir: '',
            files: [],
            error: drilldown.error
          }
        }
        await pathAccessGuard.setWorkspaceRoot(checked.value)
        return {
          ok: true,
          dir: checked.value,
          files: drilldown.files
        }
      } catch (error) {
        return {
          ok: false,
          dir: '',
          files: [],
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.RUN_ANALYSIS_HEALTH_CHECK,
    async (_event, request: RunAnalysisHealthCheckRequest): Promise<AnnotationHealthReport> => {
      try {
        const checked = await pathAccessGuard.validateAuthorizedAnalysisDir(request?.dir ?? '')
        if (!checked.ok) {
          return {
            ok: false,
            scannedImages: 0,
            scannedJsonFiles: 0,
            affectedImagesCount: 0,
            errorCount: 0,
            warningCount: 0,
            infoCount: 0,
            countsByRule: {},
            consistencyFindings: [],
            issues: [],
            totalIssues: 0,
            truncated: false,
            error: checked.error
          }
        }
        return await runAnnotationHealthCheckAsync(checked.value, request?.options)
      } catch (error) {
        return {
          ok: false,
          scannedImages: 0,
          scannedJsonFiles: 0,
          affectedImagesCount: 0,
          errorCount: 0,
          warningCount: 0,
          infoCount: 0,
          countsByRule: {},
          consistencyFindings: [],
          issues: [],
          totalIssues: 0,
          truncated: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_FILES_IN_WORKSPACE,
    async (
      _event,
      request: OpenAnalysisFilesInWorkspaceRequest
    ): Promise<OpenAnalysisFilesInWorkspaceResponse> => {
      try {
        const checked = await pathAccessGuard.validateAuthorizedAnalysisDir(request?.dir ?? '')
        if (!checked.ok) {
          return {
            ok: false,
            dir: '',
            files: [],
            error: checked.error
          }
        }
        if (!Array.isArray(request?.fullpaths) || request.fullpaths.length === 0) {
          return {
            ok: false,
            dir: '',
            files: [],
            error: '沒有可開啟的圖片檔案'
          }
        }

        const uniqueRequested = Array.from(
          new Set(
            request.fullpaths.filter(
              (item): item is string => typeof item === 'string' && item.length > 0
            )
          )
        )
        const resolvedList = await runWithConcurrency(uniqueRequested, 16, (filePath) =>
          pathAccessGuard.resolveAuthorizedAnalysisImage(filePath)
        )
        const authorizedFiles = resolvedList.filter((item): item is string => Boolean(item))
        if (authorizedFiles.length === 0) {
          return {
            ok: false,
            dir: '',
            files: [],
            error: '找不到位於授權分析目錄內的有效圖片檔案'
          }
        }

        const detailed = await getFullFileDetailAsync(checked.value, authorizedFiles)
        await pathAccessGuard.setWorkspaceRoot(checked.value)
        return {
          ok: true,
          dir: checked.value,
          files: detailed.details
        }
      } catch (error) {
        return {
          ok: false,
          dir: '',
          files: [],
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.GET_LABEL,
    async (_event, imgPath: string): Promise<GetLabelResult> => {
      try {
        if (!imgPath || typeof imgPath !== 'string') {
          return { ok: false, error: '無效的圖片路徑' }
        }
        const checked = await pathAccessGuard.resolveAuthorizedCompanionLabelPath(imgPath)
        if (!checked.ok) {
          return { ok: false, error: checked.error }
        }
        const labelRead = await safeReadLabelFile(checked.value.labelPath)

        return {
          ok: true,
          mediaUrl: buildMediaProtocolUrl(checked.value.realImagePath),
          labelData: labelRead.ok ? labelRead.data : null,
          hasExistingLabel: labelRead.exists,
          labelError: !labelRead.ok ? labelRead.error : undefined
        }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.SAVE_LABEL,
    async (_event, payload: { targetpath: string; data: string }): Promise<SaveLabelResult> => {
      try {
        if (!payload?.targetpath || typeof payload.targetpath !== 'string') {
          return { ok: false, error: '無效的目標圖片路徑' }
        }
        if (typeof payload.data !== 'string') {
          return { ok: false, error: '無效的標註內容' }
        }
        if (Buffer.byteLength(payload.data, 'utf-8') > MAX_LABEL_PAYLOAD_BYTES) {
          return { ok: false, error: '標註檔案大小超過上限 (10 MB)' }
        }
        const checked = await pathAccessGuard.resolveAuthorizedCompanionLabelPath(
          payload.targetpath
        )
        if (!checked.ok) {
          return { ok: false, error: checked.error }
        }
        // Validate JSON before writing to disk so malformed payloads never corrupt files
        JSON.parse(payload.data)
        await atomicWriteFile(checked.value.labelPath, payload.data)
        invalidateAnalysisCache()
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )

  const authorizeTransferPairs = async (
    paths: TransferPair[]
  ): Promise<{
    authorizedPairs: TransferPair[]
    realToOriginalSrc: Map<string, string>
    preFailed: { src: string; error: string }[]
  }> => {
    const checks = await runWithConcurrency(paths, 16, async (pair) => ({
      pair,
      checked: await pathAccessGuard.resolveAuthorizedTransferPair(pair)
    }))

    const authorizedPairs: TransferPair[] = []
    const realToOriginalSrc = new Map<string, string>()
    const preFailed: { src: string; error: string }[] = []

    for (const { pair, checked } of checks) {
      if (checked.ok) {
        authorizedPairs.push({ src: checked.value.realSrc, tar: checked.value.realTar })
        realToOriginalSrc.set(checked.value.realSrc, pair.src)
      } else {
        preFailed.push({ src: pair?.src ?? '', error: checked.error })
      }
    }

    return { authorizedPairs, realToOriginalSrc, preFailed }
  }

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.COPY_IMG,
    async (_event, paths: TransferPair[]): Promise<CopyImagesResponse> => {
      if (!Array.isArray(paths) || paths.length === 0) {
        return {
          summary: { succeeded: 0, skipped: 0, conflicts: [], failed: [] }
        }
      }
      const { authorizedPairs, preFailed } = await authorizeTransferPairs(paths)

      const summary =
        authorizedPairs.length > 0
          ? await transferImagesWithLabels(authorizedPairs, 'copy')
          : { succeeded: 0, skipped: 0, conflicts: [], failed: [] }
      if (preFailed.length > 0) {
        summary.failed.push(...preFailed)
      }
      if (summary.succeeded > 0) {
        invalidateAnalysisCache()
      }
      return { summary }
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.MOVE_IMG,
    async (
      _event,
      payload: { paths: TransferPair[]; currentDir: string }
    ): Promise<MoveImagesResponse> => {
      const paths = payload?.paths
      if (!Array.isArray(paths) || paths.length === 0) {
        return {
          summary: { succeeded: 0, skipped: 0, conflicts: [], failed: [], movedSrcPaths: [] },
          movedSrcPaths: []
        }
      }

      const { authorizedPairs, realToOriginalSrc, preFailed } = await authorizeTransferPairs(paths)

      const summary =
        authorizedPairs.length > 0
          ? await transferImagesWithLabels(authorizedPairs, 'move')
          : { succeeded: 0, skipped: 0, conflicts: [], failed: [], movedSrcPaths: [] }
      if (preFailed.length > 0) {
        summary.failed.push(...preFailed)
      }
      if (summary.succeeded > 0) {
        invalidateAnalysisCache()
      }

      // Map canonical moved paths back to the renderer's original paths for O(N) incremental UI removal
      const movedSrcPaths = (summary.movedSrcPaths ?? []).map(
        (moved) => realToOriginalSrc.get(moved) ?? moved
      )
      summary.movedSrcPaths = movedSrcPaths

      return {
        summary,
        movedSrcPaths
      }
    }
  )

  ipcMain.handle(IPC_INVOKE_CHANNELS.CANCEL_EXPORT, (): { canceled: boolean } => {
    if (activeExportController && !activeExportController.signal.aborted) {
      activeExportController.abort()
      return { canceled: true }
    }
    return { canceled: false }
  })

  ipcMain.handle(IPC_INVOKE_CHANNELS.GET_UPDATE_STATE, (): AppUpdateState => {
    return getUpdateState()
  })

  ipcMain.handle(IPC_INVOKE_CHANNELS.CHECK_FOR_UPDATES, async (): Promise<UpdateActionResult> => {
    return checkForUpdates({ manual: true })
  })

  ipcMain.handle(IPC_INVOKE_CHANNELS.DOWNLOAD_UPDATE, async (): Promise<UpdateActionResult> => {
    return downloadUpdate()
  })

  ipcMain.handle(IPC_INVOKE_CHANNELS.INSTALL_UPDATE, (): UpdateActionResult => {
    if (isExportInProgress) {
      return {
        ok: false,
        state: getUpdateState(),
        error: '目前有匯出任務正在執行中，請等待完成或取消後再重啟更新'
      }
    }
    return installUpdate()
  })

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.OPEN_UPDATE_RELEASE_PAGE,
    async (): Promise<UpdateActionResult> => {
      return openUpdateReleasePage()
    }
  )

  ipcMain.handle(
    IPC_INVOKE_CHANNELS.EXPORT_DATASET,
    async (event, options: ExportDatasetRequest): Promise<ExportDatasetResponse> => {
      if (isExportInProgress) {
        return {
          success: false,
          error: '目前已有匯出任務正在執行中，請等待完成後再試'
        }
      }

      isExportInProgress = true
      const exportController = new AbortController()
      activeExportController = exportController
      try {
        const sourceDir = typeof options?.sourceDir === 'string' ? options.sourceDir.trim() : ''
        const exportDir = typeof options?.exportDir === 'string' ? options.exportDir.trim() : ''

        const dirCheck = await pathAccessGuard.validateAuthorizedExportDirs(sourceDir, exportDir)
        if (!dirCheck.ok) {
          return {
            success: false,
            error: dirCheck.error
          }
        }

        const onProgress = (progress: ExportProgress): void => {
          if (!event.sender.isDestroyed()) {
            const message =
              progress.stage === 'scanning'
                ? '掃描檔案中...'
                : progress.stage === 'canceled'
                  ? '已取消匯出'
                  : `處理中... ${progress.processedFiles}/${progress.totalFiles}`
            event.sender.send(IPC_EVENT_CHANNELS.EXPORT_PROGRESS, {
              stage: progress.stage,
              totalFiles: progress.totalFiles,
              processedFiles: progress.processedFiles,
              currentFile: progress.currentFile,
              message
            })
          }
        }

        const result = await exportDatasetAsync({
          sourceDir: dirCheck.value.realSourceDir,
          exportDir: dirCheck.value.realExportDir,
          preferredLabels: Array.isArray(options?.preferredLabels) ? options.preferredLabels : [],
          onProgress,
          signal: exportController.signal
        })

        if (result.success) {
          const emptySummary =
            result.emptyLabelFiles > 0 ? `，含 ${result.emptyLabelFiles} 張無物件正常圖` : ''
          return {
            success: true,
            message: `成功導出 ${result.processedFiles} 個文件（共 ${result.labelList.length} 個類別${emptySummary}）`,
            labelList: result.labelList,
            labelCount: result.labelList.length,
            processedFiles: result.processedFiles,
            emptyLabelFiles: result.emptyLabelFiles,
            skippedFiles: result.skippedFiles,
            warnings: result.warnings
          }
        }

        return {
          success: false,
          canceled: result.canceled,
          error: result.error,
          processedFiles: result.processedFiles,
          skippedFiles: result.skippedFiles,
          warnings: result.warnings
        }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error)
        }
      } finally {
        if (activeExportController === exportController) {
          activeExportController = null
        }
        isExportInProgress = false
      }
    }
  )
}
