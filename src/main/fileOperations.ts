import * as fs from 'fs'
import { promises as fsPromises } from 'fs'
import * as path from 'path'
import { runWithConcurrency } from './concurrency'

export interface TransferPair {
  src: string
  tar: string
}

export interface TransferFailure {
  src: string
  error: string
}

export interface TransferSummary {
  succeeded: number
  skipped: number
  conflicts: string[]
  failed: TransferFailure[]
  movedSrcPaths?: string[]
}

/**
 * Atomically writes UTF-8 text to targetPath via a temporary sibling file + rename,
 * preventing partial/corrupted files if interrupted mid-write.
 */
export async function atomicWriteFile(targetPath: string, data: string): Promise<void> {
  const dir = path.dirname(targetPath)
  await fsPromises.mkdir(dir, { recursive: true })
  const tmpName = `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`
  const tmpPath = path.join(dir, tmpName)

  try {
    await fsPromises.writeFile(tmpPath, data, 'utf-8')
    await fsPromises.rename(tmpPath, targetPath)
  } catch (error) {
    try {
      await fsPromises.unlink(tmpPath)
    } catch {
      // Ignore cleanup failure
    }
    throw error
  }
}

/**
 * Checks whether two file paths resolve to the exact same underlying file,
 * accounting for case-insensitive filesystems (macOS/Windows) and symlinks.
 */
export async function isSameFile(pathA: string, pathB: string): Promise<boolean> {
  const resolvedA = path.resolve(pathA)
  const resolvedB = path.resolve(pathB)
  if (resolvedA === resolvedB) {
    return true
  }

  try {
    const [statA, statB] = await Promise.all([
      fsPromises.stat(resolvedA),
      fsPromises.stat(resolvedB)
    ])
    return statA.dev === statB.dev && statA.ino === statB.ino && statA.ino !== 0
  } catch {
    return false
  }
}

/**
 * Checks if pathB is equal to or nested inside pathA (or vice versa).
 */
export function areDirectoriesOverlapping(dirA: string, dirB: string): boolean {
  const resolvedA = path.resolve(dirA)
  const resolvedB = path.resolve(dirB)
  if (resolvedA === resolvedB) {
    return true
  }
  const relAtoB = path.relative(resolvedA, resolvedB)
  if (relAtoB && !relAtoB.startsWith('..') && !path.isAbsolute(relAtoB)) {
    return true
  }
  const relBtoA = path.relative(resolvedB, resolvedA)
  if (relBtoA && !relBtoA.startsWith('..') && !path.isAbsolute(relBtoA)) {
    return true
  }
  return false
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fsPromises.access(filePath, fs.constants.F_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Safely moves a single file. Refuses to delete if src and tar refer to the same file.
 * Uses atomic rename on the same filesystem, falling back to temp-copy + rename + unlink on EXDEV.
 */
export async function safeMoveFile(
  src: string,
  tar: string,
  skipMkdir = false
): Promise<'moved' | 'same'> {
  if (await isSameFile(src, tar)) {
    return 'same'
  }

  if (!skipMkdir) {
    await fsPromises.mkdir(path.dirname(tar), { recursive: true })
  }

  try {
    await fsPromises.rename(src, tar)
    return 'moved'
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code !== 'EXDEV') {
      throw err
    }

    const tmpTar = `${tar}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
    try {
      await fsPromises.copyFile(src, tmpTar)
      await fsPromises.rename(tmpTar, tar)
      await fsPromises.unlink(src)
      return 'moved'
    } catch (copyErr) {
      try {
        await fsPromises.unlink(tmpTar)
      } catch {
        // Ignore cleanup failure
      }
      throw copyErr
    }
  }
}

export function getCompanionLabelPath(imgPath: string): string {
  const parsed = path.parse(imgPath)
  return path.join(parsed.dir, `${parsed.name}.json`)
}

/**
 * Resolves the companion label path for an image, preferring exact `${name}.json`
 * and falling back to case-insensitive sibling `.json` matches (e.g. `.JSON`) on
 * case-sensitive filesystems such as Linux. Returns the default `.json` path when none exists.
 */
export async function resolveExistingCompanionLabelPath(imgPath: string): Promise<string> {
  const defaultPath = getCompanionLabelPath(imgPath)
  try {
    await fsPromises.lstat(defaultPath)
    return defaultPath
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') {
      return defaultPath
    }
  }

  const parsed = path.parse(imgPath)
  const targetStemLower = parsed.name.toLowerCase()
  try {
    const entries = await fsPromises.readdir(parsed.dir)
    let fallbackMatch: string | null = null
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      const entryParsed = path.parse(entry)
      if (entryParsed.ext.toLowerCase() !== '.json') {
        continue
      }
      if (entryParsed.name === parsed.name) {
        return path.join(parsed.dir, entry)
      }
      if (!fallbackMatch && entryParsed.name.toLowerCase() === targetStemLower) {
        fallbackMatch = path.join(parsed.dir, entry)
      }
    }
    if (fallbackMatch) {
      return fallbackMatch
    }
  } catch {
    // Fall back to default path when directory cannot be read
  }

  return defaultPath
}

/**
 * Transfers (copies or moves) images and their optional companion .json label files safely.
 * - Pre-creates unique destination directories once and runs with controlled concurrency.
 * - Reserves target paths deterministically to prevent concurrent same-name races.
 * - Skips pairs where destination equals source (prevents DC-01 self-deletion).
 * - Skips pairs where destination file already exists (prevents silent overwrite).
 * - Gracefully handles unlabeled images without .json (prevents DC-05 ENOENT crash).
 * - Isolates per-file failures so one bad file never aborts the entire batch.
 */
export async function transferImagesWithLabels(
  pairs: TransferPair[],
  mode: 'copy' | 'move'
): Promise<TransferSummary> {
  const summary: TransferSummary = {
    succeeded: 0,
    skipped: 0,
    conflicts: [],
    failed: [],
    movedSrcPaths: mode === 'move' ? [] : undefined
  }

  // Pre-create unique destination directories once instead of once per file
  const uniqueTargetDirs = new Set<string>()
  for (const pair of pairs) {
    if (pair?.tar) {
      uniqueTargetDirs.add(pair.tar)
    }
  }
  await runWithConcurrency(Array.from(uniqueTargetDirs), 8, async (dir) => {
    try {
      await fsPromises.mkdir(dir, { recursive: true })
    } catch {
      // Per-pair error handling below will report directory errors cleanly
    }
  })

  // Synchronously reserve target paths to avoid concurrent batch filename collisions
  const reservedTargets = new Set<string>()

  await runWithConcurrency(pairs, 16, async (pair): Promise<void> => {
    try {
      if (!pair?.src || !pair?.tar) {
        summary.failed.push({ src: pair?.src ?? '', error: '無效的來源或目標路徑' })
        return
      }

      const tarImg = path.join(pair.tar, path.basename(pair.src))
      const srcLabel = await resolveExistingCompanionLabelPath(pair.src)
      const tarLabel = getCompanionLabelPath(tarImg)

      const [srcExists, sameImg, hasLabel, tarImgExists] = await Promise.all([
        fileExists(pair.src),
        isSameFile(pair.src, tarImg),
        fileExists(srcLabel),
        fileExists(tarImg)
      ])

      if (!srcExists) {
        summary.failed.push({ src: pair.src, error: '來源圖片不存在' })
        return
      }

      if (sameImg) {
        summary.skipped++
        return
      }

      const tarLabelExists = hasLabel ? await fileExists(tarLabel) : false
      const normalizedImgKey = path.resolve(tarImg).toLowerCase()
      const normalizedLabelKey = path.resolve(tarLabel).toLowerCase()

      if (
        tarImgExists ||
        tarLabelExists ||
        reservedTargets.has(normalizedImgKey) ||
        (hasLabel && reservedTargets.has(normalizedLabelKey))
      ) {
        summary.conflicts.push(tarImg)
        return
      }

      reservedTargets.add(normalizedImgKey)
      if (hasLabel) {
        reservedTargets.add(normalizedLabelKey)
      }

      if (mode === 'copy') {
        await fsPromises.copyFile(pair.src, tarImg, fs.constants.COPYFILE_EXCL)
        if (hasLabel) {
          try {
            await fsPromises.copyFile(srcLabel, tarLabel, fs.constants.COPYFILE_EXCL)
          } catch (labelErr) {
            try {
              await fsPromises.unlink(tarImg)
            } catch {
              // Ignore cleanup failure for partially copied image
            }
            throw labelErr
          }
        }
      } else {
        await safeMoveFile(pair.src, tarImg, true)
        if (hasLabel) {
          try {
            await safeMoveFile(srcLabel, tarLabel, true)
          } catch (labelErr) {
            try {
              await safeMoveFile(tarImg, pair.src, true)
            } catch (rollbackErr) {
              const labelMsg = labelErr instanceof Error ? labelErr.message : String(labelErr)
              const rollbackMsg =
                rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
              throw new Error(`標註檔搬移失敗（${labelMsg}），且圖片回滾失敗（${rollbackMsg}）`)
            }
            throw labelErr
          }
        }
        summary.movedSrcPaths?.push(pair.src)
      }

      summary.succeeded++
    } catch (error) {
      summary.failed.push({
        src: pair?.src ?? '',
        error: error instanceof Error ? error.message : String(error)
      })
    }
  })

  return summary
}
