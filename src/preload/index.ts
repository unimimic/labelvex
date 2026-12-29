import { contextBridge, ipcRenderer } from 'electron'
import { IPC_EVENT_CHANNELS, IPC_INVOKE_CHANNELS, IPC_SEND_CHANNELS } from '@shared/channels'
import type {
  AnalysisDrilldownRequest,
  AppPreferences,
  AppUpdateState,
  ExportDatasetRequest,
  ExportProgressEvent,
  OpenAnalysisFilesInWorkspaceRequest,
  RendererLogPayload,
  RunAnalysisHealthCheckRequest,
  TransferPair,
  WindowApi
} from '@shared/contracts'

const api: WindowApi = {
  selectDirectory: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.SELECT_DIRECTORY),
  selectDirectories: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.SELECT_DIRECTORIES),
  openFilesDirectory: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.OPEN_FILES_DIRECTORY),
  openAnalysisDirectory: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DIRECTORY),
  queryAnalysisDrilldown: (request: AnalysisDrilldownRequest) =>
    ipcRenderer.invoke(IPC_INVOKE_CHANNELS.QUERY_ANALYSIS_DRILLDOWN, request),
  openAnalysisDrilldownInWorkspace: (request: AnalysisDrilldownRequest) =>
    ipcRenderer.invoke(IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DRILLDOWN_IN_WORKSPACE, request),
  runAnalysisHealthCheck: (request: RunAnalysisHealthCheckRequest) =>
    ipcRenderer.invoke(IPC_INVOKE_CHANNELS.RUN_ANALYSIS_HEALTH_CHECK, request),
  openAnalysisFilesInWorkspace: (request: OpenAnalysisFilesInWorkspaceRequest) =>
    ipcRenderer.invoke(IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_FILES_IN_WORKSPACE, request),
  getLabel: (imgPath: string) => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.GET_LABEL, imgPath),
  saveLabel: (payload: { targetpath: string; data: string }) =>
    ipcRenderer.invoke(IPC_INVOKE_CHANNELS.SAVE_LABEL, payload),
  copyImg: (paths: TransferPair[]) => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.COPY_IMG, paths),
  moveImg: (payload: { paths: TransferPair[]; currentDir: string }) =>
    ipcRenderer.invoke(IPC_INVOKE_CHANNELS.MOVE_IMG, payload),
  getSaveSetting: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.GET_SAVE_SETTING),
  saveSetting: (labels: string[]) => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.SAVE_SETTING, labels),
  getAppPreferences: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.GET_APP_PREFERENCES),
  saveAppPreferences: (preferences: Partial<AppPreferences>) =>
    ipcRenderer.invoke(IPC_INVOKE_CHANNELS.SAVE_APP_PREFERENCES, preferences),
  exportDataset: (options: ExportDatasetRequest) =>
    ipcRenderer.invoke(IPC_INVOKE_CHANNELS.EXPORT_DATASET, options),
  cancelExport: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.CANCEL_EXPORT),
  onExportProgress: (callback: (progress: ExportProgressEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: ExportProgressEvent): void => {
      callback(progress)
    }
    ipcRenderer.on(IPC_EVENT_CHANNELS.EXPORT_PROGRESS, listener)
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.EXPORT_PROGRESS, listener)
    }
  },
  getUpdateState: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.GET_UPDATE_STATE),
  checkForUpdates: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.CHECK_FOR_UPDATES),
  downloadUpdate: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.DOWNLOAD_UPDATE),
  installUpdate: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.INSTALL_UPDATE),
  openUpdateReleasePage: () => ipcRenderer.invoke(IPC_INVOKE_CHANNELS.OPEN_UPDATE_RELEASE_PAGE),
  onUpdateStateChanged: (callback: (state: AppUpdateState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: AppUpdateState): void => {
      callback(state)
    }
    ipcRenderer.on(IPC_EVENT_CHANNELS.UPDATE_STATE_CHANGED, listener)
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.UPDATE_STATE_CHANGED, listener)
    }
  },
  onBeforeAppClose: (callback: () => void): (() => void) => {
    const listener = (): void => {
      callback()
    }
    ipcRenderer.on(IPC_EVENT_CHANNELS.APP_BEFORE_CLOSE, listener)
    return () => {
      ipcRenderer.removeListener(IPC_EVENT_CHANNELS.APP_BEFORE_CLOSE, listener)
    }
  },
  confirmAppCloseReady: (): void => {
    ipcRenderer.send(IPC_SEND_CHANNELS.APP_CLOSE_READY)
  },
  closeWindow: (): void => {
    ipcRenderer.send(IPC_SEND_CHANNELS.CLOSE_WINDOW)
  },
  maximizeWindow: (): void => {
    ipcRenderer.send(IPC_SEND_CHANNELS.MAXIMIZE_WINDOW)
  },
  minimizeWindow: (): void => {
    ipcRenderer.send(IPC_SEND_CHANNELS.MINIMIZE_WINDOW)
  },
  reportLog: (payload: RendererLogPayload): void => {
    ipcRenderer.send(IPC_SEND_CHANNELS.LOG_RENDERER_ERROR, payload)
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  ;(window as unknown as { api: WindowApi }).api = api
}
