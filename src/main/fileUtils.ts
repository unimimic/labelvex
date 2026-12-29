import { promises as fsPromises } from 'fs'
import * as path from 'path'
import type { FileDetailItem, LabelMeDocument } from '@shared/contracts'
import { runWithConcurrency } from './concurrency'
import { resolveExistingCompanionLabelPath } from './fileOperations'

export const SUPPORTED_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp'
])

export const PATH_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
})

export function getMimeTypeForImage(imgPath: string): string {
  const ext = path.extname(imgPath).toLowerCase()
  switch (ext) {
    case '.png':
      return 'image/png'
    case '.webp':
      return 'image/webp'
    case '.jpg':
    case '.jpeg':
    default:
      return 'image/jpeg'
  }
}

export function normalizeExtension(ext: string): string {
  const lower = ext.toLowerCase()
  return lower.startsWith('.') ? lower : `.${lower}`
}

async function walkDirectoriesConcurrent(
  rootDir: string,
  onFile: (fullPath: string, extLower: string) => void,
  warnings: string[],
  dirConcurrency = 16
): Promise<void> {
  const queue: string[] = [rootDir]
  let active = 0

  await new Promise<void>((resolve) => {
    const pump = (): void => {
      while (active < dirConcurrency && queue.length > 0) {
        const currentDir = queue.shift()!
        active++
        void fsPromises
          .readdir(currentDir, { withFileTypes: true })
          .then((entries) => {
            for (const entry of entries) {
              if (entry.isSymbolicLink()) {
                continue
              }
              const fullPath = path.join(currentDir, entry.name)
              if (entry.isDirectory()) {
                queue.push(fullPath)
              } else if (entry.isFile()) {
                onFile(fullPath, path.extname(entry.name).toLowerCase())
              }
            }
          })
          .catch((error) => {
            warnings.push(
              `無法讀取目錄 ${currentDir}: ${
                error instanceof Error ? error.message : String(error)
              }`
            )
          })
          .finally(() => {
            active--
            if (queue.length === 0 && active === 0) {
              resolve()
            } else {
              pump()
            }
          })
      }
      if (queue.length === 0 && active === 0) {
        resolve()
      }
    }
    pump()
  })
}

export interface DirectoryWithLabelsScanResult {
  imageFiles: string[]
  jsonFiles: string[]
  jsonFileSet: Set<string>
  jsonFileByLowerKey: Map<string, string>
  warnings: string[]
}

export function buildLowerStemKey(filePath: string): string {
  const parsed = path.parse(filePath)
  return `${parsed.dir}\0${parsed.name.toLowerCase()}`
}

export function buildJsonLowerKeyMap(jsonPaths: Iterable<string>): Map<string, string> {
  const map = new Map<string, string>()
  for (const fullPath of jsonPaths) {
    const key = buildLowerStemKey(fullPath)
    if (!map.has(key) || path.extname(fullPath) === '.json') {
      map.set(key, fullPath)
    }
  }
  return map
}

export function resolveCompanionJsonPath(
  imagePath: string,
  jsonFileSet?: ReadonlySet<string>,
  jsonFileByLowerKey?: ReadonlyMap<string, string>
): string | null {
  const parsed = path.parse(imagePath)
  const exactLabelPath = path.join(parsed.dir, `${parsed.name}.json`)
  if (!jsonFileSet && !jsonFileByLowerKey) {
    return exactLabelPath
  }
  if (jsonFileSet?.has(exactLabelPath)) {
    return exactLabelPath
  }
  if (jsonFileByLowerKey) {
    return jsonFileByLowerKey.get(`${parsed.dir}\0${parsed.name.toLowerCase()}`) ?? null
  }
  return null
}

/**
 * Single-pass directory scan that collects both supported image files and companion `.json`
 * files simultaneously. Eliminates redundant tree walks and lets downstream detail readers
 * skip unlabeled images with zero ENOENT syscalls.
 */
export async function scanDirectoryWithLabelsAsync(
  dir: string,
  imageExtensions: ReadonlySet<string> | string[] = SUPPORTED_IMAGE_EXTENSIONS
): Promise<DirectoryWithLabelsScanResult> {
  const normalizedExts =
    imageExtensions instanceof Set
      ? imageExtensions
      : new Set(Array.from(imageExtensions).map(normalizeExtension))

  const imageFiles: string[] = []
  const jsonFiles: string[] = []
  const jsonFileSet = new Set<string>()
  const jsonFileByLowerKey = new Map<string, string>()
  const warnings: string[] = []

  await walkDirectoriesConcurrent(
    dir,
    (fullPath, extLower) => {
      if (extLower === '.json') {
        jsonFiles.push(fullPath)
        jsonFileSet.add(fullPath)
        const lowerKey = buildLowerStemKey(fullPath)
        if (!jsonFileByLowerKey.has(lowerKey) || path.extname(fullPath) === '.json') {
          jsonFileByLowerKey.set(lowerKey, fullPath)
        }
      } else if (normalizedExts.has(extLower)) {
        imageFiles.push(fullPath)
      }
    },
    warnings
  )

  imageFiles.sort(PATH_COLLATOR.compare)
  jsonFiles.sort(PATH_COLLATOR.compare)
  return { imageFiles, jsonFiles, jsonFileSet, jsonFileByLowerKey, warnings }
}

/**
 * Recursively scans a directory using Dirent entries (never follows symlinks to avoid
 * broken-symlink crashes or infinite symlink loops) and isolates per-directory errors.
 */
export async function scanFilesAsync(
  dir: string,
  extensions?: ReadonlySet<string> | string[]
): Promise<{ files: string[]; warnings: string[] }> {
  const normalizedExts = extensions
    ? extensions instanceof Set
      ? extensions
      : new Set(Array.from(extensions).map(normalizeExtension))
    : undefined
  const files: string[] = []
  const warnings: string[] = []

  await walkDirectoriesConcurrent(
    dir,
    (fullPath, extLower) => {
      if (!normalizedExts || normalizedExts.has(extLower)) {
        files.push(fullPath)
      }
    },
    warnings
  )

  files.sort(PATH_COLLATOR.compare)
  return { files, warnings }
}

export interface SafeLabelReadResult {
  exists: boolean
  ok: boolean
  data: LabelMeDocument | null
  error?: string
}

/**
 * Safely reads and validates a LabelMe .json file.
 * Strips UTF-8 BOM and verifies that `shapes` is an array so a single malformed JSON
 * never crashes directory scanning or image loading.
 */
export async function safeReadLabelFile(labelPath: string): Promise<SafeLabelReadResult> {
  let raw: string
  try {
    raw = await fsPromises.readFile(labelPath, 'utf-8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'ENOENT') {
      return { exists: false, ok: true, data: null }
    }
    return {
      exists: true,
      ok: false,
      data: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }

  try {
    const cleaned = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
    const parsed = JSON.parse(cleaned) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        exists: true,
        ok: false,
        data: null,
        error: 'JSON 根節點非物件格式'
      }
    }
    const doc = parsed as LabelMeDocument
    if (!Array.isArray(doc.shapes)) {
      return {
        exists: true,
        ok: false,
        data: null,
        error: '缺少合法的 shapes 陣列欄位'
      }
    }
    return { exists: true, ok: true, data: doc }
  } catch (error) {
    return {
      exists: true,
      ok: false,
      data: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function getFullFileDetailAsync(
  dir: string,
  files: string[],
  jsonFileSet?: ReadonlySet<string>,
  jsonFileByLowerKey?: ReadonlyMap<string, string>
): Promise<{ details: FileDetailItem[]; warnings: string[] }> {
  const warnings: string[] = []
  const resolvedLowerMap =
    jsonFileByLowerKey ?? (jsonFileSet ? buildJsonLowerKeyMap(jsonFileSet) : undefined)

  const results = await runWithConcurrency(
    files,
    32,
    async (item): Promise<{ detail: FileDetailItem; warning?: string }> => {
      const parsed = path.parse(item)
      const labelPath =
        jsonFileSet || resolvedLowerMap
          ? resolveCompanionJsonPath(item, jsonFileSet, resolvedLowerMap)
          : await resolveExistingCompanionLabelPath(item)

      let classes: string[] = []
      let warning: string | undefined
      let hasLabelFile = false
      let corruptedLabel = false

      if (labelPath) {
        const labelResult = await safeReadLabelFile(labelPath)
        if (labelResult.exists) {
          if (labelResult.ok && labelResult.data) {
            hasLabelFile = true
            const uniqueClasses = new Set<string>()
            for (const shape of labelResult.data.shapes) {
              if (shape && typeof shape.label === 'string' && shape.label.length > 0) {
                uniqueClasses.add(shape.label)
              }
            }
            classes = Array.from(uniqueClasses)
          } else {
            corruptedLabel = true
            warning = `${path.basename(labelPath)}: ${labelResult.error || 'JSON 解析失敗'}`
          }
        }
      }

      return {
        detail: {
          fullpath: item,
          classes,
          relativePath: path.relative(dir, item),
          fileName: parsed.base,
          hasLabelFile,
          corruptedLabel
        },
        warning
      }
    }
  )

  const details: FileDetailItem[] = new Array(results.length)
  for (let i = 0; i < results.length; i++) {
    details[i] = results[i].detail
    if (results[i].warning) {
      warnings.push(results[i].warning!)
    }
  }

  return { details, warnings }
}
