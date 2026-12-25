import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit'
import type { ExportDatasetResponse, ExportProgressEvent } from '@shared/contracts'
import type { SettingsState } from '../settings/settingsSlice'

export type ExportFormat = 'yolo'

export interface ExportState {
  isExporting: boolean
  isCanceling: boolean
  sourceDir: string
  exportDir: string
  format: ExportFormat
  exportProgress: string
  progressStage: ExportProgressEvent['stage'] | null
  processedFiles: number
  totalFiles: number
  currentFile: string
  exportResult: string
  exportSuccess: boolean | null
}

const initialState: ExportState = {
  isExporting: false,
  isCanceling: false,
  sourceDir: '',
  exportDir: '',
  format: 'yolo',
  exportProgress: '',
  progressStage: null,
  processedFiles: 0,
  totalFiles: 0,
  currentFile: '',
  exportResult: '',
  exportSuccess: null
}

export const runExportDataset = createAsyncThunk<
  ExportDatasetResponse,
  void,
  { state: { export: ExportState; settings: SettingsState }; rejectValue: string }
>(
  'export/runExportDataset',
  async (_arg, { getState, rejectWithValue }) => {
    const { sourceDir, exportDir, format } = getState().export
    const { labelList } = getState().settings
    const trimmedSource = sourceDir.trim()
    const trimmedExport = exportDir.trim()

    if (!trimmedSource || !trimmedExport) {
      return rejectWithValue('請先選擇來源目錄與匯出目錄')
    }

    try {
      return await window.api.exportDataset({
        sourceDir: trimmedSource,
        exportDir: trimmedExport,
        format,
        preferredLabels: labelList
      })
    } catch (error) {
      return rejectWithValue(error instanceof Error ? error.message : String(error))
    }
  },
  {
    condition: (_arg, { getState }) => !getState().export.isExporting
  }
)

export const cancelExportDataset = createAsyncThunk<
  { canceled: boolean },
  void,
  { state: { export: ExportState } }
>(
  'export/cancelExportDataset',
  async () => {
    if (typeof window !== 'undefined' && typeof window.api?.cancelExport === 'function') {
      return await window.api.cancelExport()
    }
    return { canceled: false }
  },
  {
    condition: (_arg, { getState }) =>
      getState().export.isExporting && !getState().export.isCanceling
  }
)

export const exportSlice = createSlice({
  name: 'export',
  initialState,
  reducers: {
    setExportSourceDir: (state, action: PayloadAction<string>) => {
      state.sourceDir = action.payload
    },
    setExportTargetDir: (state, action: PayloadAction<string>) => {
      state.exportDir = action.payload
    },
    setExportFormat: (state, action: PayloadAction<ExportFormat>) => {
      state.format = action.payload
    },
    setExportProgressText: (state, action: PayloadAction<string>) => {
      state.exportProgress = action.payload
    },
    setExportProgressDetail: (state, action: PayloadAction<ExportProgressEvent>) => {
      const progress = action.payload
      state.progressStage = progress.stage
      state.processedFiles = progress.processedFiles
      state.totalFiles = progress.totalFiles
      state.currentFile = progress.currentFile ?? ''
      if (progress.stage === 'scanning') {
        state.exportProgress = '掃描檔案中...'
      } else if (progress.stage === 'canceled') {
        state.exportProgress = '正在取消匯出...'
      } else {
        state.exportProgress =
          progress.message || `處理中... ${progress.processedFiles}/${progress.totalFiles}`
      }
    },
    setExportOutcome: (
      state,
      action: PayloadAction<{ result: string; success: boolean | null }>
    ) => {
      state.exportResult = action.payload.result
      state.exportSuccess = action.payload.success
    }
  },
  extraReducers: (builder) => {
    builder
      .addCase(runExportDataset.pending, (state) => {
        state.isExporting = true
        state.isCanceling = false
        state.exportResult = ''
        state.exportSuccess = null
        state.exportProgress = '開始導出...'
        state.progressStage = 'scanning'
        state.processedFiles = 0
        state.totalFiles = 0
        state.currentFile = ''
      })
      .addCase(runExportDataset.fulfilled, (state, action) => {
        state.isExporting = false
        state.isCanceling = false
        state.exportProgress = ''
        state.progressStage = null
        state.currentFile = ''
        const response = action.payload
        if (response.success) {
          const warningSummary =
            response.warnings && response.warnings.length > 0
              ? `（警告 ${response.warnings.length} 項，例如：${response.warnings[0]}）`
              : ''
          state.exportResult = `${
            response.message || `導出成功！共 ${response.processedFiles ?? 0} 個文件`
          }${warningSummary}`
          state.exportSuccess = true
        } else if (response.canceled) {
          state.exportResult = `匯出已取消（已完成 ${response.processedFiles ?? 0} 個文件）`
          state.exportSuccess = false
        } else {
          state.exportResult = `導出失敗：${response.error || '未知錯誤'}`
          state.exportSuccess = false
        }
      })
      .addCase(runExportDataset.rejected, (state, action) => {
        state.isExporting = false
        state.isCanceling = false
        state.exportProgress = ''
        state.progressStage = null
        state.currentFile = ''
        const errorMsg = action.payload || action.error.message || '未知錯誤'
        state.exportResult = `導出失敗：${errorMsg}`
        state.exportSuccess = false
      })
      .addCase(cancelExportDataset.pending, (state) => {
        state.isCanceling = true
        state.exportProgress = '正在取消匯出...'
      })
      .addCase(cancelExportDataset.fulfilled, (state, action) => {
        if (!action.payload.canceled) {
          state.isCanceling = false
        }
      })
      .addCase(cancelExportDataset.rejected, (state) => {
        state.isCanceling = false
      })
  }
})

export const {
  setExportSourceDir,
  setExportTargetDir,
  setExportFormat,
  setExportProgressText,
  setExportProgressDetail,
  setExportOutcome
} = exportSlice.actions

export default exportSlice.reducer
