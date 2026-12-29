import * as path from 'path'
import {
  extractFolderSegmentsFromRelativePath,
  matchesDrilldownCriteria,
  sanitizeAxisSpec
} from '@shared/analysisComposite'
import type {
  AnalysisDrilldownRequest,
  AnalysisDrilldownResponse,
  AnalysisSummary,
  FileDetailForAnalysis,
  FileDetailItem,
  FolderBucketSummary
} from '@shared/contracts'
import { runWithConcurrency } from './concurrency'
import {
  buildJsonLowerKeyMap,
  PATH_COLLATOR,
  resolveCompanionJsonPath,
  safeReadLabelFile,
  scanDirectoryWithLabelsAsync,
  scanFilesAsync,
  SUPPORTED_IMAGE_EXTENSIONS
} from './fileUtils'

export const DEFAULT_DRILLDOWN_LIMIT = 5000

interface MutableFolderBucket {
  segments: string[]
  folderKey: string
  imageCount: number
  hasLabelCount: number
  noLabelCount: number
  objectCount: number
  classCounts: Map<string, number>
  classCountsByImg: Map<string, number>
}

interface CachedAnalysisFile {
  fullpath: string
  relativePath: string
  fileName: string
  segments: string[]
  uniqueClasses: string[]
  hasLabelFile: boolean
  corruptedLabel: boolean
}

let cachedAnalysisDir: string | null = null
let cachedAnalysisFiles: CachedAnalysisFile[] | null = null

export function invalidateAnalysisCache(): void {
  cachedAnalysisDir = null
  cachedAnalysisFiles = null
}

export function clearAnalysisCacheForTest(): void {
  invalidateAnalysisCache()
}

export async function getAnalysisFilesAsync(
  dir: string
): Promise<{ files: string[]; warnings: string[] }> {
  return scanFilesAsync(dir, SUPPORTED_IMAGE_EXTENSIONS)
}

function extractFolderSegments(rootDir: string, filePath: string): string[] {
  const relativePath = path.relative(rootDir, filePath)
  return extractFolderSegmentsFromRelativePath(relativePath)
}

function extractUniqueFolderTags(segments: readonly string[]): string[] {
  if (segments.length <= 1) {
    return [...segments]
  }
  return Array.from(new Set<string>(segments))
}

export async function getFullFileDetailForAnalysisAsync(
  dir: string,
  files: string[],
  jsonFileSet?: ReadonlySet<string>,
  jsonFileByLowerKey?: ReadonlyMap<string, string>
): Promise<{ details: FileDetailForAnalysis[]; warnings: string[] }> {
  const warnings: string[] = []
  const resolvedLowerMap =
    jsonFileByLowerKey ?? (jsonFileSet ? buildJsonLowerKeyMap(jsonFileSet) : undefined)

  const results = await runWithConcurrency(
    files,
    32,
    async (filePath): Promise<{ detail: FileDetailForAnalysis; warning?: string }> => {
      const parsed = path.parse(filePath)
      const relativePath = path.relative(dir, filePath)
      const segments = extractFolderSegments(dir, filePath)
      const uniqueTags = extractUniqueFolderTags(segments)
      const labelPath = resolveCompanionJsonPath(filePath, jsonFileSet, resolvedLowerMap)

      const classes: string[] = []
      let warning: string | undefined
      let corruptedLabel = false

      if (labelPath) {
        const labelResult = await safeReadLabelFile(labelPath)
        if (labelResult.exists) {
          if (labelResult.ok && labelResult.data) {
            for (const shape of labelResult.data.shapes) {
              if (shape && typeof shape.label === 'string' && shape.label.length > 0) {
                classes.push(shape.label)
              }
            }
          } else {
            corruptedLabel = true
            warning = `${path.basename(labelPath)}: ${labelResult.error || 'JSON 解析失敗'}`
          }
        }
      }

      return {
        detail: {
          fullpath: filePath,
          relativePath,
          fileName: parsed.base,
          classes,
          tags: uniqueTags,
          corruptedLabel
        },
        warning
      }
    }
  )

  const details: FileDetailForAnalysis[] = new Array(results.length)
  for (let i = 0; i < results.length; i++) {
    details[i] = results[i].detail
    if (results[i].warning) {
      warnings.push(results[i].warning!)
    }
  }

  return { details, warnings }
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

/**
 * Computes dataset statistics directly in the Main Process so only a compact summary DTO
 * (a few KB regardless of dataset size) crosses the Electron IPC boundary.
 * Also retains a lightweight in-memory index for instant on-demand drilldown queries.
 */
export async function analyzeDirectoryAsync(
  dir: string
): Promise<{ summary: AnalysisSummary; warnings: string[] }> {
  const scanned = await scanDirectoryWithLabelsAsync(dir, SUPPORTED_IMAGE_EXTENSIONS)
  const warnings: string[] = [...scanned.warnings]

  const tagMap = new Map<string, { hasLabelCount: number; noLabelCount: number }>()
  const folderBucketMap = new Map<string, MutableFolderBucket>()
  const labelSet = new Set<string>()
  const classCountsMap = new Map<string, number>()
  const classCountsByImgMap = new Map<string, number>()

  const fileResults = await runWithConcurrency(
    scanned.imageFiles,
    32,
    async (filePath): Promise<{ file: CachedAnalysisFile; warning?: string }> => {
      const parsed = path.parse(filePath)
      const relativePath = path.relative(dir, filePath)
      const segments = extractFolderSegmentsFromRelativePath(relativePath)
      const folderKey = segments.join('/')
      const uniqueTags = extractUniqueFolderTags(segments)
      const labelPath = resolveCompanionJsonPath(
        filePath,
        scanned.jsonFileSet,
        scanned.jsonFileByLowerKey
      )

      let hasLabel = false
      let hasLabelFile = false
      let corruptedLabel = false
      let objectCount = 0
      let warning: string | undefined
      const fileClassCounts = new Map<string, number>()
      const uniqueClasses = new Set<string>()

      if (labelPath) {
        const labelResult = await safeReadLabelFile(labelPath)
        if (labelResult.exists) {
          if (labelResult.ok && labelResult.data) {
            hasLabelFile = true
            for (const shape of labelResult.data.shapes) {
              if (shape && typeof shape.label === 'string' && shape.label.length > 0) {
                hasLabel = true
                objectCount++
                labelSet.add(shape.label)
                classCountsMap.set(shape.label, (classCountsMap.get(shape.label) ?? 0) + 1)
                fileClassCounts.set(shape.label, (fileClassCounts.get(shape.label) ?? 0) + 1)
                uniqueClasses.add(shape.label)
              }
            }
            for (const label of uniqueClasses) {
              classCountsByImgMap.set(label, (classCountsByImgMap.get(label) ?? 0) + 1)
            }
          } else {
            corruptedLabel = true
            warning = `${path.basename(labelPath)}: ${labelResult.error || 'JSON 解析失敗'}`
          }
        }
      }

      for (const tag of uniqueTags) {
        let existing = tagMap.get(tag)
        if (!existing) {
          existing = { hasLabelCount: 0, noLabelCount: 0 }
          tagMap.set(tag, existing)
        }
        if (hasLabel) {
          existing.hasLabelCount++
        } else {
          existing.noLabelCount++
        }
      }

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

      return {
        file: {
          fullpath: filePath,
          relativePath,
          fileName: parsed.base,
          segments,
          uniqueClasses: Array.from(uniqueClasses),
          hasLabelFile,
          corruptedLabel
        },
        warning
      }
    }
  )

  const cachedFiles: CachedAnalysisFile[] = new Array(fileResults.length)
  for (let i = 0; i < fileResults.length; i++) {
    cachedFiles[i] = fileResults[i].file
    if (fileResults[i].warning) {
      warnings.push(fileResults[i].warning!)
    }
  }

  // Keep only the most recently analyzed directory in cache to bound memory usage
  cachedAnalysisDir = path.resolve(dir)
  cachedAnalysisFiles = cachedFiles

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
    summary: {
      totalImages: scanned.imageFiles.length,
      allTagsCount: tagData.length,
      allLabelsCount: labelSet.size,
      classCounts: mapToSafeRecord(classCountsMap),
      classCountsByImg: mapToSafeRecord(classCountsByImgMap),
      yAxisData: tagData.map((item) => item.tag),
      hasLabelData: tagData.map((item) => item.hasLabelCount),
      noLabelData: tagData.map((item) => item.noLabelCount),
      folderBuckets
    },
    warnings
  }
}

export async function queryAnalysisDrilldownAsync(
  dir: string,
  request: AnalysisDrilldownRequest,
  limit = DEFAULT_DRILLDOWN_LIMIT
): Promise<AnalysisDrilldownResponse> {
  const xAxis = sanitizeAxisSpec(request?.xAxis)
  const yAxis = sanitizeAxisSpec(request?.yAxis)
  if (!xAxis || !yAxis) {
    return {
      ok: false,
      files: [],
      totalMatched: 0,
      truncated: false,
      error: '無效的複合鍵維度設定'
    }
  }
  if (!Array.isArray(request.xKeyParts) || !Array.isArray(request.yKeyParts)) {
    return { ok: false, files: [], totalMatched: 0, truncated: false, error: '無效的複合鍵值參數' }
  }

  const resolvedDir = path.resolve(dir)
  if (cachedAnalysisDir !== resolvedDir || !cachedAnalysisFiles) {
    await analyzeDirectoryAsync(resolvedDir)
  }

  const sourceFiles = cachedAnalysisFiles ?? []
  const normalizedFilterClass =
    typeof request.filterClass === 'string' && request.filterClass.length > 0
      ? request.filterClass
      : undefined

  const criteria = {
    xAxis,
    yAxis,
    xKeyParts: request.xKeyParts,
    yKeyParts: request.yKeyParts,
    filterClass: normalizedFilterClass
  }

  const matched: FileDetailItem[] = []
  let totalMatched = 0
  for (let i = 0; i < sourceFiles.length; i++) {
    const entry = sourceFiles[i]
    if (!matchesDrilldownCriteria(entry.segments, entry.uniqueClasses, criteria)) {
      continue
    }
    totalMatched++
    if (limit <= 0 || matched.length < limit) {
      matched.push({
        fullpath: entry.fullpath,
        relativePath: entry.relativePath,
        fileName: entry.fileName,
        classes: entry.uniqueClasses,
        hasLabelFile: entry.hasLabelFile,
        corruptedLabel: entry.corruptedLabel || undefined
      })
    }
  }

  return {
    ok: true,
    files: matched,
    totalMatched,
    truncated: limit > 0 && totalMatched > limit
  }
}
