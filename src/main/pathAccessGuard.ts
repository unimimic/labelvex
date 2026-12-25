import { promises as fsPromises } from 'fs'
import * as path from 'path'
import type { TransferPair } from '@shared/contracts'
import { resolveExistingCompanionLabelPath } from './fileOperations'
import { SUPPORTED_IMAGE_EXTENSIONS } from './fileUtils'

export const MAX_LABEL_PAYLOAD_BYTES = 10 * 1024 * 1024 // 10 MB

export type PathValidationResult<T> = { ok: true; value: T } | { ok: false; error: string }

function hasNullByte(value: string): boolean {
  return value.includes('\0')
}

export function isPathInsideOrEqual(
  rootReal: string,
  targetReal: string,
  allowEqual = false
): boolean {
  const rel = path.relative(rootReal, targetReal)
  if (rel === '') {
    return allowEqual
  }
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function resolveExistingDirectory(dirPath: string): Promise<string | null> {
  if (!dirPath || typeof dirPath !== 'string' || hasNullByte(dirPath)) {
    return null
  }
  const trimmed = dirPath.trim()
  if (!trimmed) {
    return null
  }
  try {
    const realDir = await fsPromises.realpath(trimmed)
    const stat = await fsPromises.stat(realDir)
    return stat.isDirectory() ? realDir : null
  } catch {
    return null
  }
}

/**
 * Central filesystem authorization boundary for the Main Process.
 * Tracks directories explicitly authorized by the user through native Electron dialogs
 * and validates every IPC / custom-protocol path via `realpath` + `lstat` to block
 * path traversal, symlink escape, non-regular files, and unauthorized extensions.
 */
export class PathAccessGuard {
  private workspaceRootReal: string | null = null
  private analysisRootReal: string | null = null
  private readonly transferTargetRootsReal = new Set<string>()
  private readonly exportDirsReal = new Set<string>()

  async setWorkspaceRoot(dirPath: string): Promise<string | null> {
    const realDir = await resolveExistingDirectory(dirPath)
    if (!realDir) {
      return null
    }
    this.workspaceRootReal = realDir
    return realDir
  }

  getWorkspaceRoot(): string | null {
    return this.workspaceRootReal
  }

  async setAnalysisRoot(dirPath: string): Promise<string | null> {
    const realDir = await resolveExistingDirectory(dirPath)
    if (!realDir) {
      return null
    }
    this.analysisRootReal = realDir
    return realDir
  }

  getAnalysisRoot(): string | null {
    return this.analysisRootReal
  }

  async validateAuthorizedAnalysisDir(dirPath: string): Promise<PathValidationResult<string>> {
    if (!this.analysisRootReal) {
      return { ok: false, error: '尚未授權分析目錄，請先重新選擇資料集資料夾' }
    }
    const realDir = await resolveExistingDirectory(dirPath)
    if (!realDir || realDir !== this.analysisRootReal) {
      return { ok: false, error: '無權查詢未授權的分析目錄' }
    }
    return { ok: true, value: realDir }
  }

  async authorizeTransferTargetDir(dirPath: string): Promise<string | null> {
    const realDir = await resolveExistingDirectory(dirPath)
    if (!realDir) {
      return null
    }
    this.transferTargetRootsReal.add(realDir)
    return realDir
  }

  async authorizeExportDir(dirPath: string): Promise<string | null> {
    const realDir = await resolveExistingDirectory(dirPath)
    if (!realDir) {
      return null
    }
    this.exportDirsReal.add(realDir)
    return realDir
  }

  reset(): void {
    this.workspaceRootReal = null
    this.analysisRootReal = null
    this.transferTargetRootsReal.clear()
    this.exportDirsReal.clear()
  }

  private async resolveAuthorizedImageInRoot(
    rootReal: string | null,
    filePath: string
  ): Promise<string | null> {
    if (!rootReal || !filePath || typeof filePath !== 'string' || hasNullByte(filePath)) {
      return null
    }

    const declaredExt = path.extname(filePath).toLowerCase()
    if (!SUPPORTED_IMAGE_EXTENSIONS.has(declaredExt)) {
      return null
    }

    try {
      const linkStat = await fsPromises.lstat(filePath)
      if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
        return null
      }

      const realTarget = await fsPromises.realpath(filePath)
      const realExt = path.extname(realTarget).toLowerCase()
      if (!SUPPORTED_IMAGE_EXTENSIONS.has(realExt)) {
        return null
      }
      if (!isPathInsideOrEqual(rootReal, realTarget, false)) {
        return null
      }
      return realTarget
    } catch {
      return null
    }
  }

  /**
   * Resolves and verifies that `filePath` is a regular, non-symlink image file
   * strictly inside the active authorized workspace root.
   */
  async resolveAuthorizedWorkspaceImage(filePath: string): Promise<string | null> {
    return this.resolveAuthorizedImageInRoot(this.workspaceRootReal, filePath)
  }

  /**
   * Resolves and verifies that `filePath` is a regular, non-symlink image file
   * strictly inside the active authorized analysis root.
   */
  async resolveAuthorizedAnalysisImage(filePath: string): Promise<string | null> {
    return this.resolveAuthorizedImageInRoot(this.analysisRootReal, filePath)
  }

  /**
   * Verifies that an image path is inside the authorized workspace and validates
   * its companion `.json` label path (rejecting symlinks or non-regular files).
   */
  async resolveAuthorizedCompanionLabelPath(
    imgPath: string
  ): Promise<PathValidationResult<{ realImagePath: string; labelPath: string }>> {
    const realImagePath = await this.resolveAuthorizedWorkspaceImage(imgPath)
    if (!realImagePath || !this.workspaceRootReal) {
      return { ok: false, error: '無權存取未授權目錄或非支援格式的圖片路徑' }
    }

    const labelPath = await resolveExistingCompanionLabelPath(realImagePath)
    try {
      const linkStat = await fsPromises.lstat(labelPath)
      if (linkStat.isSymbolicLink()) {
        return { ok: false, error: '拒絕讀寫符號連結標註檔案' }
      }
      if (!linkStat.isFile()) {
        return { ok: false, error: '標註檔案路徑不是有效的檔案' }
      }
      const realLabelPath = await fsPromises.realpath(labelPath)
      if (!isPathInsideOrEqual(this.workspaceRootReal, realLabelPath, false)) {
        return { ok: false, error: '標註檔案超出授權工作目錄範圍' }
      }
      return { ok: true, value: { realImagePath, labelPath: realLabelPath } }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'ENOENT') {
        // Companion .json does not exist yet; its parent directory is already verified inside workspaceRootReal
        return { ok: true, value: { realImagePath, labelPath } }
      }
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  /**
   * Validates a copy/move pair:
   * - `src` must be an authorized workspace image (and its companion `.json`, if present, must not be a symlink)
   * - `tar` must be an existing directory equal to or inside a user-authorized transfer target directory
   */
  async resolveAuthorizedTransferPair(
    pair: TransferPair
  ): Promise<PathValidationResult<{ realSrc: string; realTar: string }>> {
    if (!pair || typeof pair.src !== 'string' || typeof pair.tar !== 'string') {
      return { ok: false, error: '無效的來源或目標路徑' }
    }

    const labelCheck = await this.resolveAuthorizedCompanionLabelPath(pair.src)
    if (!labelCheck.ok) {
      return labelCheck
    }

    const realTar = await resolveExistingDirectory(pair.tar)
    if (!realTar) {
      return { ok: false, error: '目標目錄不存在或不是有效的資料夾' }
    }

    let tarAuthorized = false
    for (const root of this.transferTargetRootsReal) {
      if (isPathInsideOrEqual(root, realTar, true)) {
        tarAuthorized = true
        break
      }
    }
    if (!tarAuthorized) {
      return { ok: false, error: '無權寫入未經使用者選取授權的目標目錄' }
    }

    return {
      ok: true,
      value: { realSrc: labelCheck.value.realImagePath, realTar }
    }
  }

  /**
   * Verifies both export source and destination directories were explicitly chosen
   * via native directory dialogs.
   */
  async validateAuthorizedExportDirs(
    sourceDir: string,
    exportDir: string
  ): Promise<PathValidationResult<{ realSourceDir: string; realExportDir: string }>> {
    const realSourceDir = await resolveExistingDirectory(sourceDir)
    if (!realSourceDir) {
      return { ok: false, error: '來源目錄不存在或不是有效的資料夾' }
    }
    if (!this.exportDirsReal.has(realSourceDir)) {
      return { ok: false, error: '請先透過 Browse 按鈕選取授權的來源目錄' }
    }

    const realExportDir = await resolveExistingDirectory(exportDir)
    if (!realExportDir) {
      return { ok: false, error: '匯出目錄不存在或不是有效的資料夾' }
    }
    if (!this.exportDirsReal.has(realExportDir)) {
      return { ok: false, error: '請先透過 Browse 按鈕選取授權的匯出目錄' }
    }

    return { ok: true, value: { realSourceDir, realExportDir } }
  }
}

export const pathAccessGuard = new PathAccessGuard()
