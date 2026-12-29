import * as crypto from 'crypto'
import { promises as fsPromises } from 'fs'
import * as path from 'path'
import type { LabelMeDocument, LabelMeShape } from '@shared/contracts'
import { runWithConcurrency } from '../concurrency'
import { atomicWriteFile } from '../fileOperations'
import {
  PATH_COLLATOR,
  safeReadLabelFile,
  scanDirectoryWithLabelsAsync,
  scanFilesAsync,
  SUPPORTED_IMAGE_EXTENSIONS
} from '../fileUtils'

export interface ExportProgress {
  stage: 'scanning' | 'processing' | 'completed' | 'canceled' | 'error'
  totalFiles: number
  processedFiles: number
  currentFile?: string
  error?: string
}

export interface SplitConversionResult {
  processedFiles: number
  emptyLabelFiles: number
  skippedFiles: number
  warnings: string[]
}

export interface DirImageIndex {
  byStem: Map<string, string>
  byBase: Map<string, string>
}

export function extractBasenameCrossPlatform(filePath: string): string {
  if (!filePath) {
    return ''
  }
  const normalized = filePath.replace(/\\/g, '/')
  const parts = normalized.split('/')
  return parts[parts.length - 1] || ''
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.min(Math.max(value, 0), 1)
}

/**
 * Converts a LabelMe rectangle shape into normalized YOLO format `[xCenter, yCenter, width, height]`.
 * Handles reversed corners, out-of-bounds clamping, and rejects non-rectangles or degenerate boxes.
 */
export function convertShapeToYoloBox(
  shape: LabelMeShape,
  imageWidth: number,
  imageHeight: number
): { xCenter: number; yCenter: number; width: number; height: number } | null {
  if (!shape || shape.shape_type !== 'rectangle') {
    return null
  }
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return null
  }
  if (
    !Array.isArray(shape.points) ||
    shape.points.length < 2 ||
    !Array.isArray(shape.points[0]) ||
    !Array.isArray(shape.points[1]) ||
    shape.points[0].length < 2 ||
    shape.points[1].length < 2
  ) {
    return null
  }

  const rawX1 = Number(shape.points[0][0])
  const rawY1 = Number(shape.points[0][1])
  const rawX2 = Number(shape.points[1][0])
  const rawY2 = Number(shape.points[1][1])
  if (
    !Number.isFinite(rawX1) ||
    !Number.isFinite(rawY1) ||
    !Number.isFinite(rawX2) ||
    !Number.isFinite(rawY2)
  ) {
    return null
  }

  const xMin = Math.min(Math.max(Math.min(rawX1, rawX2), 0), imageWidth)
  const xMax = Math.min(Math.max(Math.max(rawX1, rawX2), 0), imageWidth)
  const yMin = Math.min(Math.max(Math.min(rawY1, rawY2), 0), imageHeight)
  const yMax = Math.min(Math.max(Math.max(rawY1, rawY2), 0), imageHeight)

  const boxWidth = xMax - xMin
  const boxHeight = yMax - yMin
  if (boxWidth <= 0 || boxHeight <= 0) {
    return null
  }

  const xCenter = clamp01((xMin + xMax) / 2 / imageWidth)
  const yCenter = clamp01((yMin + yMax) / 2 / imageHeight)
  const width = clamp01(boxWidth / imageWidth)
  const height = clamp01(boxHeight / imageHeight)

  if (width <= 0 || height <= 0) {
    return null
  }

  return { xCenter, yCenter, width, height }
}

/**
 * Builds an O(1) lookup index of images grouped by parent directory.
 * Avoids O(N^2) linear `.find()` + `path.parse()` scans in flat directories.
 */
export function buildDirImageIndex(imageFiles: readonly string[]): Map<string, DirImageIndex> {
  const map = new Map<string, DirImageIndex>()
  for (const imgFile of imageFiles) {
    const parsed = path.parse(imgFile)
    const dir = parsed.dir
    let entry = map.get(dir)
    if (!entry) {
      entry = { byStem: new Map(), byBase: new Map() }
      map.set(dir, entry)
    }
    const stemLower = parsed.name.toLowerCase()
    const baseLower = parsed.base.toLowerCase()
    if (!entry.byStem.has(stemLower)) {
      entry.byStem.set(stemLower, imgFile)
    }
    if (!entry.byBase.has(baseLower)) {
      entry.byBase.set(baseLower, imgFile)
    }
  }
  return map
}

/**
 * Matches a JSON file to its companion image strictly within the SAME directory in O(1) time.
 */
function findMatchingImageInSameDir(
  jsonFile: string,
  doc: LabelMeDocument,
  dirImagesMap: ReadonlyMap<string, DirImageIndex>
): string | null {
  const parsedJson = path.parse(jsonFile)
  const entry = dirImagesMap.get(parsedJson.dir)
  if (!entry) {
    return null
  }

  const byStem = entry.byStem.get(parsedJson.name.toLowerCase())
  if (byStem) {
    return byStem
  }

  if (typeof doc.imagePath === 'string' && doc.imagePath.length > 0) {
    const targetBase = extractBasenameCrossPlatform(doc.imagePath).toLowerCase()
    const byImagePath = entry.byBase.get(targetBase)
    if (byImagePath) {
      return byImagePath
    }
  }

  return null
}

function buildOrderedLabelMap(
  discovered: ReadonlySet<string>,
  preferredLabels: readonly string[]
): { labelList: string[]; labelMap: Map<string, number> } {
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const preferred of preferredLabels) {
    if (discovered.has(preferred) && !seen.has(preferred)) {
      ordered.push(preferred)
      seen.add(preferred)
    }
  }

  const remaining = Array.from(discovered)
    .filter((label) => !seen.has(label))
    .sort(PATH_COLLATOR.compare)
  ordered.push(...remaining)

  const labelMap = new Map<string, number>()
  ordered.forEach((label, idx) => {
    labelMap.set(label, idx)
  })

  return { labelList: ordered, labelMap }
}

/**
 * Builds a deterministic class-name list across all splits before concurrent processing starts.
 * Preferred labels (e.g. from user settings) that appear in the dataset keep their order first;
 * all remaining discovered labels are appended in deterministic lexicographical order.
 */
export async function collectDeterministicLabelList(
  splitSourceDirs: string[],
  preferredLabels: string[] = []
): Promise<{ labelList: string[]; labelMap: Map<string, number>; warnings: string[] }> {
  const discovered = new Set<string>()
  const warnings: string[] = []

  for (const dir of splitSourceDirs) {
    const { files: jsonFiles, warnings: scanWarnings } = await scanFilesAsync(dir, ['.json'])
    warnings.push(...scanWarnings)

    const readResults = await runWithConcurrency(jsonFiles, 32, async (jsonFile) => ({
      jsonFile,
      readRes: await safeReadLabelFile(jsonFile)
    }))

    for (const { jsonFile, readRes } of readResults) {
      if (!readRes.ok || !readRes.data) {
        warnings.push(`跳過損壞 JSON ${jsonFile}: ${readRes.error || '解析失敗'}`)
        continue
      }
      const hasValidDims =
        Number.isFinite(readRes.data.imageWidth) &&
        Number.isFinite(readRes.data.imageHeight) &&
        readRes.data.imageWidth > 0 &&
        readRes.data.imageHeight > 0
      for (const shape of readRes.data.shapes) {
        if (
          !shape ||
          shape.shape_type !== 'rectangle' ||
          typeof shape.label !== 'string' ||
          shape.label.trim().length === 0
        ) {
          continue
        }
        if (hasValidDims) {
          if (
            convertShapeToYoloBox(shape, readRes.data.imageWidth, readRes.data.imageHeight) === null
          ) {
            continue
          }
        } else if (
          !Array.isArray(shape.points) ||
          shape.points.length < 2 ||
          !Array.isArray(shape.points[0]) ||
          !Array.isArray(shape.points[1]) ||
          Number(shape.points[0][0]) === Number(shape.points[1][0]) ||
          Number(shape.points[0][1]) === Number(shape.points[1][1])
        ) {
          continue
        }
        discovered.add(shape.label)
      }
    }
  }

  const { labelList, labelMap } = buildOrderedLabelMap(discovered, preferredLabels)
  return { labelList, labelMap, warnings }
}

/**
 * Generates a collision-free output stem for a given JSON file relative to `sourceDir`.
 * Prevents `a/b_c/1.jpg` and `a_b/c/1.jpg` from overwriting each other.
 */
export function buildUniqueOutputStem(
  jsonFile: string,
  sourceDir: string,
  usedStems: Set<string>
): string {
  const relativeDir = path.relative(sourceDir, path.dirname(jsonFile))
  const folderPrefix = relativeDir && relativeDir !== '.' ? relativeDir.replace(/[/\\]/g, '_') : ''
  const stem = path.parse(jsonFile).name
  const candidate = folderPrefix ? `${folderPrefix}_${stem}` : stem

  if (!usedStems.has(candidate.toLowerCase())) {
    usedStems.add(candidate.toLowerCase())
    return candidate
  }

  const relKey = path.relative(sourceDir, jsonFile).replace(/\\/g, '/')
  const hash = crypto.createHash('sha1').update(relKey).digest('hex').slice(0, 6)
  let unique = `${candidate}_${hash}`
  let counter = 1
  while (usedStems.has(unique.toLowerCase())) {
    unique = `${candidate}_${hash}_${counter}`
    counter++
  }
  usedStems.add(unique.toLowerCase())
  return unique
}

export interface PreparedExportEntry {
  jsonFile: string
  outputStem: string
  imageFile: string
  imageWidth: number
  imageHeight: number
  boxes: { label: string; xCenter: number; yCenter: number; width: number; height: number }[]
}

export interface PreparedSplitPlan {
  sourceDir: string
  entries: PreparedExportEntry[]
  skippedFiles: number
  ignoredNonRectCount: number
  warnings: string[]
}

/**
 * Single-pass scan & JSON parse across all splits.
 * Scans each split directory ONCE for both images and JSONs, reads each JSON ONCE with
 * sliding-window concurrency, computes deterministic class IDs, and pre-validates YOLO boxes
 * so Pass 2 performs only parallel file copies & label writes without re-scanning or re-parsing.
 */
export async function prepareExportSplits(
  splitSourceDirs: string[],
  preferredLabels: string[] = [],
  signal?: AbortSignal
): Promise<{
  labelList: string[]
  labelMap: Map<string, number>
  plans: PreparedSplitPlan[]
  totalEntries: number
  ignoredNonRectCount: number
}> {
  const discovered = new Set<string>()
  const plans: PreparedSplitPlan[] = []
  let totalEntries = 0
  let totalIgnoredNonRectCount = 0

  for (const sourceDir of splitSourceDirs) {
    if (signal?.aborted) {
      break
    }
    const scanned = await scanDirectoryWithLabelsAsync(sourceDir, SUPPORTED_IMAGE_EXTENSIONS)
    const warnings: string[] = [...scanned.warnings]
    const dirImagesMap = buildDirImageIndex(scanned.imageFiles)

    // Pre-assign collision-free stems deterministically (files are already sorted)
    const usedStems = new Set<string>()
    const plannedFiles = scanned.jsonFiles.map((jsonFile) => ({
      jsonFile,
      outputStem: buildUniqueOutputStem(jsonFile, sourceDir, usedStems)
    }))

    let skippedFiles = 0
    let splitIgnoredNonRectCount = 0
    const parsedResults = await runWithConcurrency(
      plannedFiles,
      32,
      async ({ jsonFile, outputStem }): Promise<PreparedExportEntry | null> => {
        if (signal?.aborted) {
          return null
        }
        const readRes = await safeReadLabelFile(jsonFile)
        if (!readRes.ok || !readRes.data) {
          skippedFiles++
          warnings.push(`略過無效 JSON ${path.basename(jsonFile)}: ${readRes.error || '解析失敗'}`)
          return null
        }

        const doc = readRes.data
        const imageFile = findMatchingImageInSameDir(jsonFile, doc, dirImagesMap)
        if (!imageFile) {
          skippedFiles++
          warnings.push(`找不到同目錄對應圖片，略過 ${path.relative(sourceDir, jsonFile)}`)
          return null
        }

        if (
          !Number.isFinite(doc.imageWidth) ||
          !Number.isFinite(doc.imageHeight) ||
          doc.imageWidth <= 0 ||
          doc.imageHeight <= 0
        ) {
          skippedFiles++
          warnings.push(`圖片尺寸無效，略過 ${path.relative(sourceDir, jsonFile)}`)
          return null
        }

        const boxes: PreparedExportEntry['boxes'] = []
        let ignoredNonRect = 0

        for (const shape of doc.shapes) {
          if (!shape) continue
          if (shape.shape_type !== 'rectangle') {
            ignoredNonRect++
            continue
          }
          if (typeof shape.label !== 'string' || shape.label.trim().length === 0) {
            continue
          }
          const box = convertShapeToYoloBox(shape, doc.imageWidth, doc.imageHeight)
          if (!box) {
            warnings.push(`略過無效標註框於 ${path.relative(sourceDir, jsonFile)}`)
            continue
          }
          discovered.add(shape.label)
          boxes.push({
            label: shape.label,
            xCenter: box.xCenter,
            yCenter: box.yCenter,
            width: box.width,
            height: box.height
          })
        }

        if (ignoredNonRect > 0) {
          splitIgnoredNonRectCount += ignoredNonRect
          warnings.push(
            `${path.relative(
              sourceDir,
              jsonFile
            )} 含 ${ignoredNonRect} 個非矩形標註，YOLO 矩形匯出已略過`
          )
        }

        return {
          jsonFile,
          outputStem,
          imageFile,
          imageWidth: doc.imageWidth,
          imageHeight: doc.imageHeight,
          boxes
        }
      }
    )

    const entries = parsedResults.filter((item): item is PreparedExportEntry => item !== null)
    totalEntries += entries.length
    totalIgnoredNonRectCount += splitIgnoredNonRectCount
    plans.push({
      sourceDir,
      entries,
      skippedFiles,
      ignoredNonRectCount: splitIgnoredNonRectCount,
      warnings
    })
  }

  const { labelList, labelMap } = buildOrderedLabelMap(discovered, preferredLabels)
  return {
    labelList,
    labelMap,
    plans,
    totalEntries,
    ignoredNonRectCount: totalIgnoredNonRectCount
  }
}

export async function writePreparedSplitToYolo(
  plan: PreparedSplitPlan,
  outputDir: string,
  labelMap: ReadonlyMap<string, number>,
  progressContext?: {
    totalFiles: number
    handledOffset: number
    onProgress?: (progress: ExportProgress) => void
    signal?: AbortSignal
  }
): Promise<SplitConversionResult> {
  const warnings: string[] = [...plan.warnings]
  if (plan.entries.length === 0 || progressContext?.signal?.aborted) {
    return { processedFiles: 0, emptyLabelFiles: 0, skippedFiles: plan.skippedFiles, warnings }
  }

  const labelsDir = path.join(outputDir, 'labels')
  const imagesDir = path.join(outputDir, 'images')
  await fsPromises.mkdir(labelsDir, { recursive: true })
  await fsPromises.mkdir(imagesDir, { recursive: true })

  let processedFiles = 0
  let emptyLabelFiles = 0
  let skippedFiles = plan.skippedFiles
  let handledCount = 0
  let lastProgressAt = 0
  const totalFiles = progressContext?.totalFiles ?? plan.entries.length
  const handledOffset = progressContext?.handledOffset ?? 0
  const onProgress = progressContext?.onProgress
  const signal = progressContext?.signal

  await runWithConcurrency(plan.entries, 24, async (entry): Promise<void> => {
    if (signal?.aborted) {
      return
    }
    try {
      const yoloLines: string[] = []
      for (const box of entry.boxes) {
        const classId = labelMap.get(box.label)
        if (classId === undefined) {
          continue
        }
        yoloLines.push(`${classId} ${box.xCenter} ${box.yCenter} ${box.width} ${box.height}`)
      }

      const imageExt = path.extname(entry.imageFile).toLowerCase()
      const targetImagePath = path.join(imagesDir, `${entry.outputStem}${imageExt}`)
      const targetLabelPath = path.join(labelsDir, `${entry.outputStem}.txt`)

      // Write image copy and new YOLO .txt label concurrently (output dirs already exist)
      await Promise.all([
        fsPromises.copyFile(entry.imageFile, targetImagePath),
        fsPromises.writeFile(targetLabelPath, yoloLines.join('\n'), 'utf-8')
      ])
      processedFiles++
      if (yoloLines.length === 0) {
        emptyLabelFiles++
      }
    } catch (error) {
      skippedFiles++
      warnings.push(
        `處理失敗 ${path.relative(plan.sourceDir, entry.jsonFile)}: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    } finally {
      handledCount++
      const totalHandled = handledOffset + handledCount
      const now = Date.now()
      if (totalHandled === totalFiles || now - lastProgressAt >= 100) {
        lastProgressAt = now
        onProgress?.({
          stage: 'processing',
          totalFiles,
          processedFiles: totalHandled,
          currentFile: path.basename(entry.jsonFile)
        })
      }
    }
  })

  return { processedFiles, emptyLabelFiles, skippedFiles, warnings }
}

export async function convertJsonDatasetToYoloDataset(
  sourceDir: string,
  outputDir: string,
  labelMap: ReadonlyMap<string, number>,
  onProgress?: (progress: ExportProgress) => void
): Promise<SplitConversionResult> {
  onProgress?.({ stage: 'scanning', totalFiles: 0, processedFiles: 0 })
  const prepared = await prepareExportSplits([sourceDir])
  const plan = prepared.plans[0]
  if (!plan || plan.entries.length === 0) {
    return {
      processedFiles: 0,
      emptyLabelFiles: 0,
      skippedFiles: plan?.skippedFiles ?? 0,
      warnings: plan?.warnings ?? []
    }
  }

  onProgress?.({
    stage: 'processing',
    totalFiles: plan.entries.length,
    processedFiles: 0
  })

  return writePreparedSplitToYolo(plan, outputDir, labelMap, {
    totalFiles: plan.entries.length,
    handledOffset: 0,
    onProgress
  })
}

export interface DataYamlSplits {
  train?: string
  val?: string
  test?: string
}

export async function saveLabelList(
  outputDir: string,
  labelList: string[],
  splits: DataYamlSplits
): Promise<void> {
  const pathToDataYaml = path.join(outputDir, 'data.yaml')
  const lines: string[] = [`path: ${JSON.stringify(path.resolve(outputDir))}`]

  if (splits.train) {
    lines.push(`train: ${splits.train}`)
  }
  if (splits.val) {
    lines.push(`val: ${splits.val}`)
  }
  if (splits.test) {
    lines.push(`test: ${splits.test}`)
  }

  lines.push('')
  lines.push(`nc: ${labelList.length}`)
  lines.push(`names: ${JSON.stringify(labelList)}`)
  lines.push('')

  await atomicWriteFile(pathToDataYaml, lines.join('\n'))
}
