import { promises as fsPromises } from 'fs'
import * as path from 'path'
import { areDirectoriesOverlapping } from './fileOperations'
import { SUPPORTED_IMAGE_EXTENSIONS } from './fileUtils'
import { logger } from './logger'
import {
  prepareExportSplits,
  saveLabelList,
  writePreparedSplitToYolo
} from './workers/exportWorker'
import type { DataYamlSplits, ExportProgress } from './workers/exportWorker'

export interface ExportDatasetOptions {
  sourceDir: string
  exportDir: string
  preferredLabels?: string[]
  onProgress?: (progress: ExportProgress) => void
  signal?: AbortSignal
}

export interface ExportDatasetResult {
  success: boolean
  canceled?: boolean
  labelList: string[]
  processedFiles: number
  emptyLabelFiles: number
  skippedFiles: number
  warnings: string[]
  error?: string
}

async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const stat = await fsPromises.stat(dirPath)
    return stat.isDirectory()
  } catch {
    return false
  }
}

interface PlannedSplit {
  yamlKey: 'train' | 'val' | 'test'
  sourceFolder: string
  exportFolder: string
  relativeImagesPath: string
}

export async function exportDatasetAsync(
  options: ExportDatasetOptions
): Promise<ExportDatasetResult> {
  try {
    const { sourceDir, exportDir, preferredLabels = [], onProgress, signal } = options

    if (!sourceDir || typeof sourceDir !== 'string' || !(await isExistingDirectory(sourceDir))) {
      return {
        success: false,
        labelList: [],
        processedFiles: 0,
        emptyLabelFiles: 0,
        skippedFiles: 0,
        warnings: [],
        error: '來源目錄不存在或不是有效的資料夾'
      }
    }

    if (!exportDir || typeof exportDir !== 'string' || !(await isExistingDirectory(exportDir))) {
      return {
        success: false,
        labelList: [],
        processedFiles: 0,
        emptyLabelFiles: 0,
        skippedFiles: 0,
        warnings: [],
        error: '匯出目錄不存在或不是有效的資料夾'
      }
    }

    if (areDirectoriesOverlapping(sourceDir, exportDir)) {
      return {
        success: false,
        labelList: [],
        processedFiles: 0,
        emptyLabelFiles: 0,
        skippedFiles: 0,
        warnings: [],
        error: '匯出目錄不可與來源目錄相同或互為子目錄'
      }
    }

    // Detect standard splits (train / valid / val / test) or fall back to flat directory
    const splitCandidates: { folderName: string; yamlKey: 'train' | 'val' | 'test' }[] = [
      { folderName: 'train', yamlKey: 'train' },
      { folderName: 'valid', yamlKey: 'val' },
      { folderName: 'val', yamlKey: 'val' },
      { folderName: 'test', yamlKey: 'test' }
    ]
    const splitFolderNameSet = new Set(splitCandidates.map((c) => c.folderName))

    const plannedSplits: PlannedSplit[] = []
    const seenYamlKeys = new Set<string>()
    const splitWarnings: string[] = []
    for (const candidate of splitCandidates) {
      const candidateSrc = path.join(sourceDir, candidate.folderName)
      if (await isExistingDirectory(candidateSrc)) {
        if (seenYamlKeys.has(candidate.yamlKey)) {
          splitWarnings.push(
            `來源目錄同時包含重複的 ${candidate.yamlKey} 子目錄（已略過 ${candidate.folderName}/）`
          )
          continue
        }
        seenYamlKeys.add(candidate.yamlKey)
        plannedSplits.push({
          yamlKey: candidate.yamlKey,
          sourceFolder: candidateSrc,
          exportFolder: path.join(exportDir, candidate.folderName),
          relativeImagesPath: `${candidate.folderName}/images`
        })
      }
    }

    const nonSplitEntries: string[] = []
    if (plannedSplits.length > 0) {
      try {
        const rootEntries = await fsPromises.readdir(sourceDir, { withFileTypes: true })
        for (const entry of rootEntries) {
          if (entry.isSymbolicLink() || splitFolderNameSet.has(entry.name)) {
            continue
          }
          if (entry.isDirectory()) {
            nonSplitEntries.push(`${entry.name}/`)
          } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase()
            if (ext === '.json' || SUPPORTED_IMAGE_EXTENSIONS.has(ext)) {
              nonSplitEntries.push(entry.name)
            }
          }
        }
      } catch {
        // Non-fatal: root scan only enriches split warnings / empty-split fallback
      }
    }

    const usedStandardSplits = plannedSplits.length > 0
    if (!usedStandardSplits) {
      plannedSplits.push({
        yamlKey: 'train',
        sourceFolder: sourceDir,
        exportFolder: path.join(exportDir, 'train'),
        relativeImagesPath: 'train/images'
      })
    }

    // Pass 1: single-pass scan & concurrent JSON parse across every split
    onProgress?.({ stage: 'scanning', totalFiles: 0, processedFiles: 0 })
    let prepared = await prepareExportSplits(
      plannedSplits.map((s) => s.sourceFolder),
      preferredLabels,
      signal
    )

    // If standard split directories exist but contain zero exportable entries while other files/dirs
    // exist in sourceDir (e.g., an empty test/ folder next to images/), fall back to flat export.
    if (
      !signal?.aborted &&
      usedStandardSplits &&
      prepared.totalEntries === 0 &&
      nonSplitEntries.length > 0
    ) {
      splitWarnings.push(
        `偵測到的切分目錄（${plannedSplits.map((s) => path.basename(s.sourceFolder)).join('、')}）內無有效標註，已改為掃描整個來源目錄匯出至 train/`
      )
      plannedSplits.length = 0
      plannedSplits.push({
        yamlKey: 'train',
        sourceFolder: sourceDir,
        exportFolder: path.join(exportDir, 'train'),
        relativeImagesPath: 'train/images'
      })
      prepared = await prepareExportSplits([sourceDir], preferredLabels, signal)
    } else if (usedStandardSplits && nonSplitEntries.length > 0) {
      splitWarnings.push(
        `偵測到標準切分目錄（${plannedSplits.map((s) => path.basename(s.sourceFolder)).join('、')}），已略過來源目錄中 ${nonSplitEntries.length} 個非切分項目（例如：${nonSplitEntries[0]}）`
      )
    }

    if (signal?.aborted) {
      onProgress?.({ stage: 'canceled', totalFiles: prepared.totalEntries, processedFiles: 0 })
      return {
        success: false,
        canceled: true,
        labelList: [],
        processedFiles: 0,
        emptyLabelFiles: 0,
        skippedFiles: 0,
        warnings: splitWarnings,
        error: '已取消匯出'
      }
    }

    const allWarnings: string[] = [...splitWarnings]
    if (
      prepared.totalEntries > 0 &&
      prepared.labelList.length === 0 &&
      prepared.ignoredNonRectCount > 0
    ) {
      const planWarnings = prepared.plans.flatMap((plan) => plan.warnings)
      const totalSkipped = prepared.plans.reduce((sum, plan) => sum + plan.skippedFiles, 0)
      return {
        success: false,
        labelList: [],
        processedFiles: 0,
        emptyLabelFiles: 0,
        skippedFiles: totalSkipped,
        warnings: [...allWarnings, ...planWarnings],
        error: `來源目錄僅包含 ${prepared.ignoredNonRectCount} 個非矩形標註（多邊形或旋轉框），目前 YOLO 矩形框格式無法匯出`
      }
    }

    let totalProcessedFiles = 0
    let totalEmptyLabelFiles = 0
    let totalSkippedFiles = 0
    let handledOffset = 0
    const exportedSplits: DataYamlSplits = {}

    if (prepared.totalEntries > 0) {
      onProgress?.({
        stage: 'processing',
        totalFiles: prepared.totalEntries,
        processedFiles: 0
      })
    }

    // Pass 2: write converted YOLO labels & copy images concurrently using frozen deterministic labelMap
    for (let i = 0; i < plannedSplits.length; i++) {
      if (signal?.aborted) {
        break
      }
      const split = plannedSplits[i]
      const plan = prepared.plans[i]
      const result = await writePreparedSplitToYolo(plan, split.exportFolder, prepared.labelMap, {
        totalFiles: prepared.totalEntries,
        handledOffset,
        onProgress,
        signal
      })
      handledOffset += plan.entries.length
      totalProcessedFiles += result.processedFiles
      totalEmptyLabelFiles += result.emptyLabelFiles
      totalSkippedFiles += result.skippedFiles
      allWarnings.push(...result.warnings)
      if (result.processedFiles > 0) {
        exportedSplits[split.yamlKey] = split.relativeImagesPath
      }
    }

    if (signal?.aborted) {
      onProgress?.({
        stage: 'canceled',
        totalFiles: prepared.totalEntries,
        processedFiles: totalProcessedFiles
      })
      return {
        success: false,
        canceled: true,
        labelList: [],
        processedFiles: totalProcessedFiles,
        emptyLabelFiles: totalEmptyLabelFiles,
        skippedFiles: totalSkippedFiles,
        warnings: allWarnings,
        error: '已取消匯出'
      }
    }

    if (totalProcessedFiles === 0) {
      return {
        success: false,
        labelList: [],
        processedFiles: 0,
        emptyLabelFiles: 0,
        skippedFiles: totalSkippedFiles,
        warnings: allWarnings,
        error: '來源目錄中未找到任何可匯出的有效標註檔案與對應圖片'
      }
    }

    await saveLabelList(exportDir, prepared.labelList, exportedSplits)

    onProgress?.({
      stage: 'completed',
      totalFiles: totalProcessedFiles,
      processedFiles: totalProcessedFiles
    })

    return {
      success: true,
      labelList: prepared.labelList,
      processedFiles: totalProcessedFiles,
      emptyLabelFiles: totalEmptyLabelFiles,
      skippedFiles: totalSkippedFiles,
      warnings: allWarnings
    }
  } catch (error) {
    logger.error('ExportDataset', '匯出資料集時發生錯誤', error)
    return {
      success: false,
      labelList: [],
      processedFiles: 0,
      emptyLabelFiles: 0,
      skippedFiles: 0,
      warnings: [],
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
