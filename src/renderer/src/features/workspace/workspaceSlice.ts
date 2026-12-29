import { createSelector, createSlice, type PayloadAction } from '@reduxjs/toolkit'
import type { FileDetailItem, TransferPair } from '@shared/contracts'
import { compileSafeRegExp, type LabelStatusFilter, matchesFileFilter } from '../canvas/filterLogic'
import { removeLabel } from '../settings/settingsSlice'

export interface WorkspaceFileItem {
  repath: string
  path: string
  classes: string[]
  fileName: string
  targetDirPath: string | null
  hasLabelFile?: boolean
  corruptedLabel?: boolean
}

export interface VisibleWorkspaceFile extends WorkspaceFileItem {
  color: string
}

export interface TargetDirItem {
  path: string
  color: string
}

export interface WorkspaceState {
  currentDir: string
  files: WorkspaceFileItem[]
  selectedFilePath: string
  filterByRegExp: string
  filterByLabels: string[]
  filterByLabelStatus: LabelStatusFilter
  targetDirs: TargetDirItem[]
  selectedTargetDirPath: string
  palette: string[]
}

const DEFAULT_PALETTE = [
  '#DFFF00',
  '#FFBF00',
  '#FF7F50',
  '#DE3163',
  '#9FE2BF',
  '#40E0D0',
  '#6495ED',
  '#CCCCFF'
]

const initialState: WorkspaceState = {
  currentDir: '',
  files: [],
  selectedFilePath: '',
  filterByRegExp: '',
  filterByLabels: [],
  filterByLabelStatus: 'all',
  targetDirs: [],
  selectedTargetDirPath: '',
  palette: DEFAULT_PALETTE
}

export function mapFileDetailsToWorkspaceFiles(items: FileDetailItem[]): WorkspaceFileItem[] {
  return items.map((ele) => {
    const classes = Array.isArray(ele.classes) ? ele.classes : []
    return {
      repath: ele.relativePath,
      path: ele.fullpath,
      classes,
      fileName: ele.fileName,
      targetDirPath: null,
      hasLabelFile: Boolean(ele.hasLabelFile) || classes.length > 0,
      corruptedLabel: ele.corruptedLabel
    }
  })
}

function areStringSetsEqual(prev: readonly string[], next: readonly string[]): boolean {
  if (prev.length !== next.length) {
    return false
  }
  if (prev.length === 0) {
    return true
  }
  if (prev.length === 1) {
    return prev[0] === next[0]
  }
  const prevSet = new Set(prev)
  for (let i = 0; i < next.length; i++) {
    if (!prevSet.has(next[i])) {
      return false
    }
  }
  return true
}

export const workspaceSlice = createSlice({
  name: 'workspace',
  initialState,
  reducers: {
    setWorkspaceDirectory: (
      state,
      action: PayloadAction<{ dir: string; files: FileDetailItem[] }>
    ) => {
      state.currentDir = action.payload.dir
      state.files = mapFileDetailsToWorkspaceFiles(action.payload.files)
      state.selectedFilePath = ''
    },
    replaceWorkspaceFiles: (state, action: PayloadAction<FileDetailItem[]>) => {
      state.files = mapFileDetailsToWorkspaceFiles(action.payload)
      const stillExists = state.files.some((f) => f.path === state.selectedFilePath)
      if (!stillExists) {
        state.selectedFilePath = ''
      }
    },
    removeWorkspaceFiles: (state, action: PayloadAction<string[]>) => {
      if (!Array.isArray(action.payload) || action.payload.length === 0) {
        return
      }
      const removedSet = new Set(action.payload)
      state.files = state.files.filter((f) => !removedSet.has(f.path))
      if (state.selectedFilePath && removedSet.has(state.selectedFilePath)) {
        state.selectedFilePath = ''
      }
    },
    setSelectedFilePath: (state, action: PayloadAction<string>) => {
      state.selectedFilePath = action.payload
    },
    updateFileClasses: (
      state,
      action: PayloadAction<{ path: string; classes: string[]; hasLabelFile?: boolean }>
    ) => {
      const target = state.files.find((item) => item.path === action.payload.path)
      if (!target) {
        return
      }
      const nextClasses = Array.from(new Set(action.payload.classes))
      const nextHasLabelFile =
        action.payload.hasLabelFile !== undefined
          ? action.payload.hasLabelFile
          : nextClasses.length > 0
            ? true
            : Boolean(target.hasLabelFile)
      if (
        !target.corruptedLabel &&
        Boolean(target.hasLabelFile) === nextHasLabelFile &&
        areStringSetsEqual(target.classes, nextClasses)
      ) {
        return
      }
      target.classes = nextClasses
      target.hasLabelFile = nextHasLabelFile
      target.corruptedLabel = false
    },
    setFilterByRegExp: (state, action: PayloadAction<string>) => {
      if (state.filterByRegExp !== action.payload) {
        state.filterByRegExp = action.payload
      }
    },
    setFilterByLabelStatus: (state, action: PayloadAction<LabelStatusFilter>) => {
      if (state.filterByLabelStatus !== action.payload) {
        state.filterByLabelStatus = action.payload
      }
    },
    clearWorkspaceFilters: (state) => {
      state.filterByRegExp = ''
      state.filterByLabels = []
      state.filterByLabelStatus = 'all'
    },
    toggleFilterLabel: (
      state,
      action: PayloadAction<{ status: boolean | 'indeterminate'; label: string }>
    ) => {
      const { status, label } = action.payload
      if (status === true) {
        if (!state.filterByLabels.includes(label)) {
          state.filterByLabels.push(label)
        }
      } else {
        state.filterByLabels = state.filterByLabels.filter((item) => item !== label)
      }
    },
    addTargetDirs: (state, action: PayloadAction<string[]>) => {
      if (!Array.isArray(action.payload)) {
        return
      }
      const existingPaths = new Set(state.targetDirs.map((ele) => ele.path))
      const newPaths: string[] = []
      for (const dir of action.payload) {
        if (typeof dir === 'string' && dir.length > 0 && !existingPaths.has(dir)) {
          existingPaths.add(dir)
          newPaths.push(dir)
        }
      }
      const startIndex = state.targetDirs.length
      newPaths.forEach((dirPath, offset) => {
        const color = state.palette[(startIndex + offset) % state.palette.length]
        state.targetDirs.push({ path: dirPath, color })
      })
    },
    setSelectedTargetDirPath: (state, action: PayloadAction<string>) => {
      if (action.payload === '' || state.targetDirs.some((d) => d.path === action.payload)) {
        state.selectedTargetDirPath = action.payload
      }
    },
    assignFileTargetDir: (
      state,
      action: PayloadAction<{ filePath: string; targetDirPath: string }>
    ) => {
      const { filePath, targetDirPath } = action.payload
      if (!filePath || !targetDirPath) {
        return
      }
      if (!state.targetDirs.some((d) => d.path === targetDirPath)) {
        return
      }
      const targetFile = state.files.find((f) => f.path === filePath)
      if (targetFile && targetFile.targetDirPath !== targetDirPath) {
        targetFile.targetDirPath = targetDirPath
      }
    },
    clearFileTargetDir: (state, action: PayloadAction<string>) => {
      const targetFile = state.files.find((f) => f.path === action.payload)
      if (targetFile && targetFile.targetDirPath !== null) {
        targetFile.targetDirPath = null
      }
    }
  },
  extraReducers: (builder) => {
    builder.addCase(removeLabel, (state, action) => {
      if (action.payload) {
        state.filterByLabels = state.filterByLabels.filter((item) => item !== action.payload)
      }
    })
  }
})

export const {
  setWorkspaceDirectory,
  replaceWorkspaceFiles,
  removeWorkspaceFiles,
  setSelectedFilePath,
  updateFileClasses,
  setFilterByRegExp,
  setFilterByLabelStatus,
  clearWorkspaceFilters,
  toggleFilterLabel,
  addTargetDirs,
  setSelectedTargetDirPath,
  assignFileTargetDir,
  clearFileTargetDir
} = workspaceSlice.actions

type WorkspaceSliceRoot = { workspace: WorkspaceState }

const selectWorkspace = (state: WorkspaceSliceRoot): WorkspaceState => state.workspace
const selectWorkspaceFiles = (state: WorkspaceSliceRoot): WorkspaceFileItem[] =>
  selectWorkspace(state).files
const selectWorkspaceTargetDirs = (state: WorkspaceSliceRoot): TargetDirItem[] =>
  selectWorkspace(state).targetDirs
const selectWorkspaceFilterLabels = (state: WorkspaceSliceRoot): string[] =>
  selectWorkspace(state).filterByLabels
const selectWorkspaceFilterRegExp = (state: WorkspaceSliceRoot): string =>
  selectWorkspace(state).filterByRegExp
const selectWorkspaceFilterLabelStatus = (state: WorkspaceSliceRoot): LabelStatusFilter =>
  selectWorkspace(state).filterByLabelStatus

export const selectTargetDirColorMap = createSelector(
  [selectWorkspaceTargetDirs],
  (targetDirs): Record<string, string> => {
    const map: Record<string, string> = {}
    for (const dir of targetDirs) {
      map[dir.path] = dir.color
    }
    return map
  }
)

export const selectFilteredWorkspaceFiles = createSelector(
  [
    selectWorkspaceFiles,
    selectWorkspaceFilterLabels,
    selectWorkspaceFilterRegExp,
    selectWorkspaceFilterLabelStatus
  ],
  (files, filterByLabels, filterByRegExp, filterByLabelStatus): WorkspaceFileItem[] => {
    const regex = compileSafeRegExp(filterByRegExp)
    const hasFilter = regex !== null || filterByLabels.length > 0 || filterByLabelStatus !== 'all'
    if (!hasFilter) {
      return files
    }
    const selectedLabelSet = filterByLabels.length > 1 ? new Set(filterByLabels) : null
    const visible: WorkspaceFileItem[] = []
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      if (matchesFileFilter(file, filterByLabels, regex, selectedLabelSet, filterByLabelStatus)) {
        visible.push(file)
      }
    }
    return visible
  }
)

export const selectVisibleFiles = createSelector(
  [selectFilteredWorkspaceFiles, selectTargetDirColorMap],
  (files, colorMap): VisibleWorkspaceFile[] => {
    const visible: VisibleWorkspaceFile[] = new Array(files.length)
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      visible[i] = {
        ...file,
        color: file.targetDirPath ? (colorMap[file.targetDirPath] ?? '') : ''
      }
    }
    return visible
  }
)

export const selectTransferPairs = createSelector(
  [selectWorkspaceFiles, selectTargetDirColorMap],
  (files, colorMap): TransferPair[] => {
    const pairs: TransferPair[] = []
    for (const file of files) {
      if (file.path && file.targetDirPath && colorMap[file.targetDirPath] !== undefined) {
        pairs.push({ src: file.path, tar: file.targetDirPath })
      }
    }
    return pairs
  }
)

export default workspaceSlice.reducer
