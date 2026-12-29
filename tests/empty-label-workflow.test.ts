import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { IPC_INVOKE_CHANNELS } from '@shared/channels'
import type { AppPreferences, ExportDatasetResponse } from '@shared/contracts'

const mockState = vi.hoisted(() => {
  type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown
  return {
    invokeHandlers: new Map<string, InvokeHandler>(),
    savedPreferences: { autoSaveEmptyLabel: false } as AppPreferences
  }
})

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showMessageBox: vi.fn(async () => ({ response: 1 }))
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      mockState.invokeHandlers.set(channel, handler)
    }),
    on: vi.fn()
  },
  shell: { openExternal: vi.fn() }
}))

vi.mock('electron-log/main', () => ({
  default: {
    transports: { file: { level: 'info', maxSize: 0 }, console: { level: 'info' } },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  }
}))

import {
  analyzeDirectoryAsync,
  clearAnalysisCacheForTest,
  queryAnalysisDrilldownAsync
} from '../src/main/analysis'
import { runAnnotationHealthCheckAsync } from '../src/main/annotationHealth'
import { exportDatasetAsync } from '../src/main/exportDatasetService'
import { getFullFileDetailAsync, scanDirectoryWithLabelsAsync } from '../src/main/fileUtils'
import { registerIpcHandlers, resetIpcHandlersForTest } from '../src/main/ipcHandlers'
import { pathAccessGuard } from '../src/main/pathAccessGuard'
import { shouldPersistLabelDocument } from '../src/renderer/src/components/canvas/labelSerializer'
import { computeHealthScore } from '../src/renderer/src/features/analysis/healthReportUtils'
import {
  applyFileFilters,
  matchesLabelStatusFilter
} from '../src/renderer/src/features/canvas/filterLogic'
import {
  initAppPreferences,
  setAutoSaveEmptyLabel,
  toggleAutoSaveEmptyLabel
} from '../src/renderer/src/features/settings/settingsSlice'
import {
  clearWorkspaceFilters,
  selectFilteredWorkspaceFiles,
  setFilterByLabelStatus,
  setWorkspaceDirectory,
  updateFileClasses
} from '../src/renderer/src/features/workspace/workspaceSlice'
import { createAppStore } from '../src/renderer/src/store'

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-empty-label-test-'))
  try {
    await fn(dir)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
}

function makeLabelMeJson(shapes: unknown[], imagePath: string, w = 200, h = 100): string {
  return JSON.stringify({
    version: '4.6.0',
    flags: {},
    shapes,
    imagePath,
    imageData: null,
    imageWidth: w,
    imageHeight: h
  })
}

beforeEach(() => {
  mockState.invokeHandlers.clear()
  mockState.savedPreferences = { autoSaveEmptyLabel: false }
  pathAccessGuard.reset()
  resetIpcHandlersForTest()
  clearAnalysisCacheForTest()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Empty label persistence rules (Plan A + Plan C)', () => {
  test('shouldPersistLabelDocument respects allowEmptyNewFile while preserving legacy behavior', () => {
    // Legacy default behavior (allowEmptyNewFile omitted / false)
    expect(
      shouldPersistLabelDocument({ isDirty: false, hasExistingJson: false, totalShapes: 0 })
    ).toBe(false)
    expect(
      shouldPersistLabelDocument({ isDirty: true, hasExistingJson: false, totalShapes: 0 })
    ).toBe(false)
    expect(
      shouldPersistLabelDocument({ isDirty: true, hasExistingJson: true, totalShapes: 0 })
    ).toBe(true)

    // Explicit empty-label creation enabled (Plan A Ctrl+S / Plan C leave)
    expect(
      shouldPersistLabelDocument({
        isDirty: false,
        hasExistingJson: false,
        totalShapes: 0,
        allowEmptyNewFile: true
      })
    ).toBe(true)
    expect(
      shouldPersistLabelDocument({
        isDirty: true,
        hasExistingJson: false,
        totalShapes: 0,
        allowEmptyNewFile: true
      })
    ).toBe(true)
    // Already-existing clean file should not be re-written needlessly
    expect(
      shouldPersistLabelDocument({
        isDirty: false,
        hasExistingJson: true,
        totalShapes: 0,
        allowEmptyNewFile: true
      })
    ).toBe(false)
  })
})

describe('Preferences persistence (Redux + listenerMiddleware + Main IPC)', () => {
  test('initAppPreferences hydrates without persisting; toggle/set persists preference changes', async () => {
    const persistPreferences = vi.fn()
    const store = createAppStore({ persistLabels: vi.fn(), persistPreferences })

    store.dispatch(initAppPreferences({ autoSaveEmptyLabel: true }))
    expect(store.getState().settings.autoSaveEmptyLabel).toBe(true)
    expect(store.getState().settings.preferencesLoaded).toBe(true)
    expect(persistPreferences).not.toHaveBeenCalled()

    // Setting same value should be a no-op
    store.dispatch(setAutoSaveEmptyLabel(true))
    expect(persistPreferences).not.toHaveBeenCalled()

    store.dispatch(toggleAutoSaveEmptyLabel())
    expect(store.getState().settings.autoSaveEmptyLabel).toBe(false)
    expect(persistPreferences).toHaveBeenCalledTimes(1)
    expect(persistPreferences).toHaveBeenLastCalledWith({ autoSaveEmptyLabel: false })

    store.dispatch(setAutoSaveEmptyLabel(true))
    expect(store.getState().settings.autoSaveEmptyLabel).toBe(true)
    expect(persistPreferences).toHaveBeenCalledTimes(2)
    expect(persistPreferences).toHaveBeenLastCalledWith({ autoSaveEmptyLabel: true })
  })

  test('IPC GET_APP_PREFERENCES and SAVE_APP_PREFERENCES round-trip and sanitize payload', async () => {
    registerIpcHandlers({
      getSavedLabels: () => [],
      saveLabels: () => undefined,
      getAppPreferences: () => mockState.savedPreferences,
      saveAppPreferences: (prefs) => {
        mockState.savedPreferences = { ...mockState.savedPreferences, ...prefs }
      },
      onAppCloseReady: () => undefined
    })

    const getHandler = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.GET_APP_PREFERENCES)!
    const saveHandler = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.SAVE_APP_PREFERENCES)!

    expect(await getHandler({})).toEqual({ autoSaveEmptyLabel: false })
    expect(await saveHandler({}, { autoSaveEmptyLabel: true })).toEqual({ ok: true })
    expect(await getHandler({})).toEqual({ autoSaveEmptyLabel: true })
    expect(await saveHandler({}, { autoSaveEmptyLabel: 'invalid' })).toEqual({ ok: true })
    expect(await getHandler({})).toEqual({ autoSaveEmptyLabel: true })
  })
})

describe('Workspace 3-state file scanning and label-status filtering', () => {
  test('getFullFileDetailAsync distinguishes unlabeled, empty JSON, labeled JSON, and corrupted JSON', async () => {
    await withTempDir(async (dir) => {
      await fsPromises.writeFile(path.join(dir, '01_unlabeled.jpg'), 'img')
      await fsPromises.writeFile(path.join(dir, '02_normal.jpg'), 'img')
      await fsPromises.writeFile(
        path.join(dir, '02_normal.json'),
        makeLabelMeJson([], '02_normal.jpg')
      )
      await fsPromises.writeFile(path.join(dir, '03_defect.jpg'), 'img')
      await fsPromises.writeFile(
        path.join(dir, '03_defect.json'),
        makeLabelMeJson(
          [
            {
              label: 'scratch',
              points: [
                [10, 10],
                [50, 50]
              ],
              group_id: null,
              shape_type: 'rectangle',
              flags: {}
            }
          ],
          '03_defect.jpg'
        )
      )
      await fsPromises.writeFile(path.join(dir, '04_bad.jpg'), 'img')
      await fsPromises.writeFile(path.join(dir, '04_bad.json'), '{not-valid-json')

      const scanned = await scanDirectoryWithLabelsAsync(dir)
      const { details } = await getFullFileDetailAsync(
        dir,
        scanned.imageFiles,
        scanned.jsonFileSet,
        scanned.jsonFileByLowerKey
      )

      const byName = new Map(details.map((d) => [d.fileName, d]))
      expect(byName.get('01_unlabeled.jpg')?.hasLabelFile).toBe(false)
      expect(byName.get('01_unlabeled.jpg')?.classes).toEqual([])

      expect(byName.get('02_normal.jpg')?.hasLabelFile).toBe(true)
      expect(byName.get('02_normal.jpg')?.classes).toEqual([])

      expect(byName.get('03_defect.jpg')?.hasLabelFile).toBe(true)
      expect(byName.get('03_defect.jpg')?.classes).toEqual(['scratch'])

      expect(byName.get('04_bad.jpg')?.hasLabelFile).toBe(false)
      expect(byName.get('04_bad.jpg')?.corruptedLabel).toBe(true)
    })
  })

  test('filterLogic and workspaceSlice filter accurately by all / unlabeled / empty / labeled', () => {
    const store = createAppStore({ persistLabels: vi.fn(), persistPreferences: vi.fn() })
    store.dispatch(
      setWorkspaceDirectory({
        dir: '/data',
        files: [
          {
            fullpath: '/data/a.jpg',
            relativePath: 'a.jpg',
            fileName: 'a.jpg',
            classes: [],
            hasLabelFile: false
          },
          {
            fullpath: '/data/b.jpg',
            relativePath: 'b.jpg',
            fileName: 'b.jpg',
            classes: [],
            hasLabelFile: true
          },
          {
            fullpath: '/data/c.jpg',
            relativePath: 'c.jpg',
            fileName: 'c.jpg',
            classes: ['defect'],
            hasLabelFile: true
          }
        ]
      })
    )

    expect(selectFilteredWorkspaceFiles(store.getState()).map((f) => f.fileName)).toEqual([
      'a.jpg',
      'b.jpg',
      'c.jpg'
    ])

    store.dispatch(setFilterByLabelStatus('unlabeled'))
    expect(selectFilteredWorkspaceFiles(store.getState()).map((f) => f.fileName)).toEqual(['a.jpg'])

    store.dispatch(setFilterByLabelStatus('empty'))
    expect(selectFilteredWorkspaceFiles(store.getState()).map((f) => f.fileName)).toEqual(['b.jpg'])

    store.dispatch(setFilterByLabelStatus('labeled'))
    expect(selectFilteredWorkspaceFiles(store.getState()).map((f) => f.fileName)).toEqual(['c.jpg'])

    // Saving a.jpg as empty label transitions it from unlabeled -> empty
    store.dispatch(updateFileClasses({ path: '/data/a.jpg', classes: [], hasLabelFile: true }))
    store.dispatch(setFilterByLabelStatus('empty'))
    expect(selectFilteredWorkspaceFiles(store.getState()).map((f) => f.fileName)).toEqual([
      'a.jpg',
      'b.jpg'
    ])

    store.dispatch(clearWorkspaceFilters())
    expect(store.getState().workspace.filterByLabelStatus).toBe('all')

    // Helper sanity check
    expect(matchesLabelStatusFilter({ classes: [], hasLabelFile: false }, 'unlabeled')).toBe(true)
    const mutable = [
      { path: '/data/a.jpg', classes: [], hasLabelFile: false, show: true },
      { path: '/data/b.jpg', classes: [], hasLabelFile: true, show: true }
    ]
    applyFileFilters(mutable, [], '', 'empty')
    expect(mutable.map((m) => m.show)).toEqual([false, true])
  })
})

describe('Health Check, Analysis, and YOLO Export with empty normal label files', () => {
  test('runAnnotationHealthCheckAsync respects ignoreEmptyLabelFiles option and health score', async () => {
    await withTempDir(async (dir) => {
      await fsPromises.writeFile(path.join(dir, 'ok1.jpg'), 'img')
      await fsPromises.writeFile(path.join(dir, 'ok1.json'), makeLabelMeJson([], 'ok1.jpg'))
      await fsPromises.writeFile(path.join(dir, 'ok2.jpg'), 'img')
      await fsPromises.writeFile(path.join(dir, 'ok2.json'), makeLabelMeJson([], 'ok2.jpg'))

      const defaultReport = await runAnnotationHealthCheckAsync(dir, {
        ignoreEmptyLabelFiles: false
      })
      expect(defaultReport.ok).toBe(true)
      expect(defaultReport.infoCount).toBe(2)
      expect(defaultReport.countsByRule['empty_label_file']).toBe(2)
      expect(computeHealthScore(defaultReport)).toBeLessThan(100)

      const ignoredReport = await runAnnotationHealthCheckAsync(dir, {
        ignoreEmptyLabelFiles: true
      })
      expect(ignoredReport.ok).toBe(true)
      expect(ignoredReport.infoCount).toBe(0)
      expect(ignoredReport.totalIssues).toBe(0)
      expect(ignoredReport.affectedImagesCount).toBe(0)
      expect(computeHealthScore(ignoredReport)).toBe(100)
    })
  })

  test('Analysis keeps empty JSON in noLabelCount while preserving hasLabelFile in drilldown', async () => {
    await withTempDir(async (dir) => {
      const subDir = path.join(dir, 'batch1')
      await fsPromises.mkdir(subDir, { recursive: true })
      await fsPromises.writeFile(path.join(subDir, 'normal.jpg'), 'img')
      await fsPromises.writeFile(
        path.join(subDir, 'normal.json'),
        makeLabelMeJson([], 'normal.jpg')
      )
      await fsPromises.writeFile(path.join(subDir, 'unseen.jpg'), 'img')

      const { summary } = await analyzeDirectoryAsync(dir)
      expect(summary.totalImages).toBe(2)
      expect(summary.hasLabelData).toEqual([0])
      expect(summary.noLabelData).toEqual([2])

      const drilldown = await queryAnalysisDrilldownAsync(dir, {
        dir,
        xAxis: { mode: 'labelStatus', levels: [] },
        yAxis: { mode: 'folders', levels: [0] },
        xKeyParts: ['未標註'],
        yKeyParts: ['batch1']
      })
      expect(drilldown.ok).toBe(true)
      const byName = new Map(drilldown.files.map((f) => [f.fileName, f]))
      expect(byName.get('normal.jpg')?.hasLabelFile).toBe(true)
      expect(byName.get('unseen.jpg')?.hasLabelFile).toBe(false)
    })
  })

  test('YOLO export writes empty .txt for normal JSON, skips unreviewed images, and reports emptyLabelFiles', async () => {
    await withTempDir(async (rootDir) => {
      const srcDir = path.join(rootDir, 'src')
      const outDir = path.join(rootDir, 'out')
      await fsPromises.mkdir(srcDir, { recursive: true })
      await fsPromises.mkdir(outDir, { recursive: true })

      // 1. Positive labeled image
      await fsPromises.writeFile(path.join(srcDir, 'defect.jpg'), 'img-defect')
      await fsPromises.writeFile(
        path.join(srcDir, 'defect.json'),
        makeLabelMeJson(
          [
            {
              label: 'scratch',
              points: [
                [20, 10],
                [120, 60]
              ],
              group_id: null,
              shape_type: 'rectangle',
              flags: {}
            }
          ],
          'defect.jpg',
          200,
          100
        )
      )

      // 2. Normal image with empty JSON (should export image + 0-byte txt)
      await fsPromises.writeFile(path.join(srcDir, 'normal.jpg'), 'img-normal')
      await fsPromises.writeFile(
        path.join(srcDir, 'normal.json'),
        makeLabelMeJson([], 'normal.jpg', 200, 100)
      )

      // 3. Unreviewed image without JSON (must NOT be exported)
      await fsPromises.writeFile(path.join(srcDir, 'unreviewed.jpg'), 'img-unreviewed')

      const result = await exportDatasetAsync({
        sourceDir: srcDir,
        exportDir: outDir,
        preferredLabels: ['scratch']
      })

      expect(result.success).toBe(true)
      expect(result.processedFiles).toBe(2)
      expect(result.emptyLabelFiles).toBe(1)
      expect(result.labelList).toEqual(['scratch'])

      const normalTxt = await fsPromises.readFile(
        path.join(outDir, 'train', 'labels', 'normal.txt'),
        'utf-8'
      )
      expect(normalTxt).toBe('')
      const defectTxt = await fsPromises.readFile(
        path.join(outDir, 'train', 'labels', 'defect.txt'),
        'utf-8'
      )
      expect(defectTxt.trim()).toBe('0 0.35 0.35 0.5 0.5')

      await expect(
        fsPromises.access(path.join(outDir, 'train', 'images', 'normal.jpg'))
      ).resolves.toBeUndefined()
      await expect(
        fsPromises.access(path.join(outDir, 'train', 'images', 'unreviewed.jpg'))
      ).rejects.toThrow()

      // Verify IPC export message includes normal-image summary
      registerIpcHandlers({
        getSavedLabels: () => ['scratch'],
        saveLabels: () => undefined,
        onAppCloseReady: () => undefined
      })
      await pathAccessGuard.authorizeExportDir(srcDir)
      await pathAccessGuard.authorizeExportDir(outDir)
      const exportHandler = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.EXPORT_DATASET)!
      const outDir2 = path.join(rootDir, 'out2')
      await fsPromises.mkdir(outDir2, { recursive: true })
      await pathAccessGuard.authorizeExportDir(outDir2)

      const ipcRes = (await exportHandler(
        { sender: { isDestroyed: () => false, send: vi.fn() } },
        { sourceDir: srcDir, exportDir: outDir2, preferredLabels: ['scratch'] }
      )) as ExportDatasetResponse

      expect(ipcRes.success).toBe(true)
      expect(ipcRes.emptyLabelFiles).toBe(1)
      expect(ipcRes.message).toContain('含 1 張無物件正常圖')
    })
  })
})
