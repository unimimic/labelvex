import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import { extractFolderSegmentsFromRelativePath } from '@shared/analysisComposite'
import type {
  AnalysisSummary,
  FileDetailForAnalysis,
  FolderBucketSummary,
  OpenAnalysisDirectoryResponse
} from '@shared/contracts'

const PATH_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export interface AnalysisState {
  selectedDir: string
  dataset: FileDetailForAnalysis[]
  summary: AnalysisSummary | null
  warnings: string[]
  isLoading: boolean
}

function mapToSafeRecord(map: ReadonlyMap<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [key, value] of map.entries()) {
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return out
}

export function computeAnalysisSummary(dataset: readonly FileDetailForAnalysis[]): AnalysisSummary {
  const tagMap = new Map<string, { hasLabelCount: number; noLabelCount: number }>()
  const folderBucketMap = new Map<
    string,
    {
      segments: string[]
      folderKey: string
      imageCount: number
      hasLabelCount: number
      noLabelCount: number
      objectCount: number
      classCounts: Map<string, number>
      classCountsByImg: Map<string, number>
    }
  >()
  const labelSet = new Set<string>()
  const classCountsMap = new Map<string, number>()
  const classCountsByImgMap = new Map<string, number>()

  for (const file of dataset) {
    const uniqueClasses = new Set<string>()
    const fileClassCounts = new Map<string, number>()
    let objectCount = 0

    for (const label of file.classes) {
      if (!label) continue
      objectCount++
      labelSet.add(label)
      classCountsMap.set(label, (classCountsMap.get(label) ?? 0) + 1)
      fileClassCounts.set(label, (fileClassCounts.get(label) ?? 0) + 1)
      uniqueClasses.add(label)
    }

    const hasLabel = objectCount > 0

    for (const label of uniqueClasses) {
      classCountsByImgMap.set(label, (classCountsByImgMap.get(label) ?? 0) + 1)
    }

    for (const tag of file.tags) {
      if (!tag) continue
      const existing = tagMap.get(tag) || { hasLabelCount: 0, noLabelCount: 0 }
      if (hasLabel) {
        existing.hasLabelCount++
      } else {
        existing.noLabelCount++
      }
      tagMap.set(tag, existing)
    }

    const segments = extractFolderSegmentsFromRelativePath(file.relativePath)
    const folderKey = segments.join('/')
    let bucket = folderBucketMap.get(folderKey)
    if (!bucket) {
      bucket = {
        segments,
        folderKey,
        imageCount: 0,
        hasLabelCount: 0,
        noLabelCount: 0,
        objectCount: 0,
        classCounts: new Map<string, number>(),
        classCountsByImg: new Map<string, number>()
      }
      folderBucketMap.set(folderKey, bucket)
    }
    bucket.imageCount++
    if (hasLabel) {
      bucket.hasLabelCount++
    } else {
      bucket.noLabelCount++
    }
    bucket.objectCount += objectCount
    for (const [label, count] of fileClassCounts.entries()) {
      bucket.classCounts.set(label, (bucket.classCounts.get(label) ?? 0) + count)
    }
    for (const label of uniqueClasses) {
      bucket.classCountsByImg.set(label, (bucket.classCountsByImg.get(label) ?? 0) + 1)
    }
  }

  const tagData = Array.from(tagMap.entries())
    .map(([tag, counts]) => ({
      tag,
      hasLabelCount: counts.hasLabelCount,
      noLabelCount: counts.noLabelCount
    }))
    .sort((a, b) => {
      const tagA = Number(a.tag)
      const tagB = Number(b.tag)
      if (!Number.isNaN(tagA) && !Number.isNaN(tagB)) {
        return tagA - tagB
      }
      return PATH_COLLATOR.compare(a.tag, b.tag)
    })

  const folderBuckets: FolderBucketSummary[] = Array.from(folderBucketMap.values())
    .sort((a, b) => PATH_COLLATOR.compare(a.folderKey, b.folderKey))
    .map((bucket) => ({
      segments: bucket.segments,
      folderKey: bucket.folderKey,
      imageCount: bucket.imageCount,
      hasLabelCount: bucket.hasLabelCount,
      noLabelCount: bucket.noLabelCount,
      objectCount: bucket.objectCount,
      classCounts: mapToSafeRecord(bucket.classCounts),
      classCountsByImg: mapToSafeRecord(bucket.classCountsByImg)
    }))

  return {
    totalImages: dataset.length,
    allTagsCount: tagData.length,
    allLabelsCount: labelSet.size,
    classCounts: mapToSafeRecord(classCountsMap),
    classCountsByImg: mapToSafeRecord(classCountsByImgMap),
    yAxisData: tagData.map((item) => item.tag),
    hasLabelData: tagData.map((item) => item.hasLabelCount),
    noLabelData: tagData.map((item) => item.noLabelCount),
    folderBuckets
  }
}

const initialState: AnalysisState = {
  selectedDir: '',
  dataset: [],
  summary: null,
  warnings: [],
  isLoading: false
}

export const loadAnalysisDirectory = createAsyncThunk<
  OpenAnalysisDirectoryResponse,
  void,
  { rejectValue: string }
>('analysis/loadDirectory', async (_arg, { rejectWithValue }) => {
  try {
    return await window.api.openAnalysisDirectory()
  } catch (error) {
    return rejectWithValue(error instanceof Error ? error.message : String(error))
  }
})

export const analysisSlice = createSlice({
  name: 'analysis',
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(loadAnalysisDirectory.pending, (state) => {
        state.isLoading = true
      })
      .addCase(loadAnalysisDirectory.fulfilled, (state, action) => {
        state.isLoading = false
        if (!action.payload.canceled) {
          state.selectedDir = action.payload.dir
          const files = action.payload.files ?? []
          state.dataset = files
          state.summary =
            action.payload.summary ?? (files.length > 0 ? computeAnalysisSummary(files) : null)
          state.warnings = action.payload.warnings
        }
      })
      .addCase(loadAnalysisDirectory.rejected, (state, action) => {
        state.isLoading = false
        state.warnings = [`讀取失敗：${action.payload || action.error.message || '未知錯誤'}`]
      })
  }
})

export default analysisSlice.reducer
