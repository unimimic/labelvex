export interface LabelMeShape {
  label: string
  points: number[][]
  group_id: number | null
  shape_type: string
  flags: Record<string, unknown>
  [key: string]: unknown
}

export interface LabelMeDocument {
  version: string
  flags: Record<string, unknown>
  shapes: LabelMeShape[]
  imagePath: string
  imageData: string | null
  imageWidth: number
  imageHeight: number
  [key: string]: unknown
}

export interface FileDetailItem {
  fullpath: string
  classes: string[]
  relativePath: string
  fileName: string
  hasLabelFile?: boolean
  corruptedLabel?: boolean
}

export interface FileDetailForAnalysis {
  fullpath: string
  classes: string[]
  relativePath: string
  fileName: string
  tags: string[]
  corruptedLabel?: boolean
}

export interface FolderBucketSummary {
  segments: string[]
  folderKey: string
  imageCount: number
  hasLabelCount: number
  noLabelCount: number
  objectCount: number
  classCounts: Record<string, number>
  classCountsByImg: Record<string, number>
}

export interface AnalysisSummary {
  totalImages: number
  allTagsCount: number
  allLabelsCount: number
  classCounts: Record<string, number>
  classCountsByImg: Record<string, number>
  yAxisData: string[]
  hasLabelData: number[]
  noLabelData: number[]
  folderBuckets?: FolderBucketSummary[]
}

export type CompositeAxisMode = 'folders' | 'class' | 'labelStatus'

export interface CompositeAxisSpec {
  mode: CompositeAxisMode
  levels: number[]
}

export interface AnalysisDrilldownRequest {
  dir: string
  xAxis: CompositeAxisSpec
  yAxis: CompositeAxisSpec
  xKeyParts: string[]
  yKeyParts: string[]
  filterClass?: string
}

export interface AnalysisDrilldownResponse {
  ok: boolean
  files: FileDetailItem[]
  totalMatched: number
  truncated: boolean
  error?: string
}

export interface OpenAnalysisDrilldownInWorkspaceResponse {
  ok: boolean
  dir: string
  files: FileDetailItem[]
  error?: string
}

export type HealthIssueSeverity = 'error' | 'warning' | 'info'

export type HealthIssueRuleId =
  | 'corrupted_json'
  | 'orphan_json'
  | 'empty_label_file'
  | 'invalid_image_dimensions'
  | 'invalid_geometry'
  | 'out_of_bounds'
  | 'tiny_box'
  | 'extreme_aspect_ratio'
  | 'duplicate_overlap'
  | 'unexpected_shape_type'
  | 'empty_or_whitespace_label'
  | 'unknown_label'
  | 'case_conflict'
  | 'suspected_typo'

export interface HealthCheckOptions {
  minBoxSizePx?: number
  minBoxAreaPx?: number
  maxAspectRatio?: number
  duplicateIouThreshold?: number
  allowedLabels?: string[]
  expectedShapeType?: string
  ignoreEmptyLabelFiles?: boolean
}

export interface RunAnalysisHealthCheckRequest {
  dir: string
  options?: HealthCheckOptions
}

export interface HealthIssueItem {
  id: string
  ruleId: HealthIssueRuleId
  severity: HealthIssueSeverity
  relativePath: string
  fileName: string
  /** Image path when the issue can be opened directly in the labeler; empty for orphan JSON */
  imageFullpath?: string
  labelPath?: string
  shapeIndex?: number
  label?: string
  message: string
}

export interface LabelConsistencyFinding {
  kind: 'case_conflict' | 'suspected_typo' | 'unknown_label'
  labels: string[]
  message: string
}

export interface AnnotationHealthReport {
  ok: boolean
  scannedImages: number
  scannedJsonFiles: number
  affectedImagesCount: number
  errorCount: number
  warningCount: number
  infoCount: number
  countsByRule: Record<string, number>
  consistencyFindings: LabelConsistencyFinding[]
  issues: HealthIssueItem[]
  totalIssues: number
  truncated: boolean
  error?: string
}

export interface OpenAnalysisFilesInWorkspaceRequest {
  dir: string
  fullpaths: string[]
}

export interface OpenAnalysisFilesInWorkspaceResponse {
  ok: boolean
  dir: string
  files: FileDetailItem[]
  error?: string
}

export interface OpenFilesDirectoryResponse {
  canceled: boolean
  dir: string
  files: FileDetailItem[]
  warnings: string[]
}

export interface OpenAnalysisDirectoryResponse {
  canceled: boolean
  dir: string
  files?: FileDetailForAnalysis[]
  summary?: AnalysisSummary
  warnings: string[]
}

export interface GetLabelResult {
  ok: boolean
  mediaUrl?: string
  labelData?: LabelMeDocument | null
  hasExistingLabel?: boolean
  labelError?: string
  error?: string
}

export interface SaveLabelResult {
  ok: boolean
  error?: string
}

export interface SaveSettingResult {
  ok: boolean
  error?: string
}

export interface AppPreferences {
  autoSaveEmptyLabel: boolean
}

export interface TransferPair {
  src: string
  tar: string
}

export interface TransferSummary {
  succeeded: number
  skipped: number
  conflicts: string[]
  failed: { src: string; error: string }[]
  movedSrcPaths?: string[]
}

export interface CopyImagesResponse {
  summary: TransferSummary
}

export interface MoveImagesResponse {
  summary: TransferSummary
  movedSrcPaths?: string[]
  files?: FileDetailItem[]
  warnings?: string[]
}

export interface ExportProgressEvent {
  stage: 'scanning' | 'processing' | 'completed' | 'canceled' | 'error'
  totalFiles: number
  processedFiles: number
  currentFile?: string
  message: string
}

export interface ExportDatasetRequest {
  sourceDir: string
  exportDir: string
  format?: 'yolo'
  preferredLabels?: string[]
}

export interface ExportDatasetResponse {
  success: boolean
  canceled?: boolean
  message?: string
  labelList?: string[]
  labelCount?: number
  processedFiles?: number
  emptyLabelFiles?: number
  skippedFiles?: number
  warnings?: string[]
  error?: string
}

export interface RendererLogPayload {
  level: 'info' | 'warn' | 'error'
  scope: string
  message: string
  detail?: string
}

export type AppUpdateStatus =
  'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'

export interface AppUpdateState {
  status: AppUpdateStatus
  canAutoUpdate: boolean
  currentVersion: string
  availableVersion?: string
  releaseUrl?: string
  downloadPercent?: number
  transferredBytes?: number
  totalBytes?: number
  bytesPerSecond?: number
  error?: string
}

export interface UpdateActionResult {
  ok: boolean
  state?: AppUpdateState
  error?: string
}

export interface WindowApi {
  selectDirectory: () => Promise<string | null>
  selectDirectories: () => Promise<string[] | null>
  openFilesDirectory: () => Promise<OpenFilesDirectoryResponse>
  openAnalysisDirectory: () => Promise<OpenAnalysisDirectoryResponse>
  queryAnalysisDrilldown: (request: AnalysisDrilldownRequest) => Promise<AnalysisDrilldownResponse>
  openAnalysisDrilldownInWorkspace: (
    request: AnalysisDrilldownRequest
  ) => Promise<OpenAnalysisDrilldownInWorkspaceResponse>
  runAnalysisHealthCheck: (
    request: RunAnalysisHealthCheckRequest
  ) => Promise<AnnotationHealthReport>
  openAnalysisFilesInWorkspace: (
    request: OpenAnalysisFilesInWorkspaceRequest
  ) => Promise<OpenAnalysisFilesInWorkspaceResponse>
  getLabel: (imgPath: string) => Promise<GetLabelResult>
  saveLabel: (payload: { targetpath: string; data: string }) => Promise<SaveLabelResult>
  copyImg: (paths: TransferPair[]) => Promise<CopyImagesResponse>
  moveImg: (payload: { paths: TransferPair[]; currentDir: string }) => Promise<MoveImagesResponse>
  getSaveSetting: () => Promise<string[]>
  saveSetting: (labels: string[]) => Promise<SaveSettingResult>
  getAppPreferences: () => Promise<AppPreferences>
  saveAppPreferences: (preferences: Partial<AppPreferences>) => Promise<SaveSettingResult>
  exportDataset: (options: ExportDatasetRequest) => Promise<ExportDatasetResponse>
  cancelExport: () => Promise<{ canceled: boolean }>
  onExportProgress: (callback: (progress: ExportProgressEvent) => void) => () => void
  getUpdateState: () => Promise<AppUpdateState>
  checkForUpdates: () => Promise<UpdateActionResult>
  downloadUpdate: () => Promise<UpdateActionResult>
  installUpdate: () => Promise<UpdateActionResult>
  openUpdateReleasePage: () => Promise<UpdateActionResult>
  onUpdateStateChanged: (callback: (state: AppUpdateState) => void) => () => void
  onBeforeAppClose: (callback: () => void) => () => void
  confirmAppCloseReady: () => void
  closeWindow: () => void
  maximizeWindow: () => void
  minimizeWindow: () => void
  reportLog: (payload: RendererLogPayload) => void
}
