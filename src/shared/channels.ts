export const IPC_INVOKE_CHANNELS = {
  SELECT_DIRECTORY: 'dialog:selectDirectory',
  SELECT_DIRECTORIES: 'dialog:selectDirectories',
  OPEN_FILES_DIRECTORY: 'files:openDirectory',
  OPEN_ANALYSIS_DIRECTORY: 'analysis:openDirectory',
  QUERY_ANALYSIS_DRILLDOWN: 'analysis:queryDrilldown',
  OPEN_ANALYSIS_DRILLDOWN_IN_WORKSPACE: 'analysis:openDrilldownInWorkspace',
  RUN_ANALYSIS_HEALTH_CHECK: 'analysis:runHealthCheck',
  OPEN_ANALYSIS_FILES_IN_WORKSPACE: 'analysis:openFilesInWorkspace',
  GET_LABEL: 'files:getLabel',
  SAVE_LABEL: 'files:saveLabel',
  COPY_IMG: 'files:copyImg',
  MOVE_IMG: 'files:moveImg',
  GET_SAVE_SETTING: 'settings:getLabels',
  SAVE_SETTING: 'settings:saveLabels',
  GET_APP_PREFERENCES: 'settings:getPreferences',
  SAVE_APP_PREFERENCES: 'settings:savePreferences',
  EXPORT_DATASET: 'dataset:export',
  CANCEL_EXPORT: 'dataset:cancelExport',
  GET_UPDATE_STATE: 'update:getState',
  CHECK_FOR_UPDATES: 'update:check',
  DOWNLOAD_UPDATE: 'update:download',
  INSTALL_UPDATE: 'update:install',
  OPEN_UPDATE_RELEASE_PAGE: 'update:openReleasePage'
} as const

export const IPC_SEND_CHANNELS = {
  APP_CLOSE_READY: 'app:closeReady',
  CLOSE_WINDOW: 'CloseWindow',
  MAXIMIZE_WINDOW: 'MaximizeWindow',
  MINIMIZE_WINDOW: 'MinimizeWindow',
  LOG_RENDERER_ERROR: 'app:logRendererError'
} as const

export const IPC_EVENT_CHANNELS = {
  EXPORT_PROGRESS: 'dataset:exportProgress',
  APP_BEFORE_CLOSE: 'app:beforeClose',
  UPDATE_STATE_CHANGED: 'update:stateChanged'
} as const
