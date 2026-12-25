import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { IPC_INVOKE_CHANNELS } from '@shared/channels'
import type {
  AnalysisDrilldownResponse,
  OpenAnalysisDirectoryResponse,
  OpenAnalysisDrilldownInWorkspaceResponse
} from '@shared/contracts'

const mockState = vi.hoisted(() => {
  type InvokeHandler = (event: unknown, ...args: unknown[]) => unknown
  return {
    invokeHandlers: new Map<string, InvokeHandler>(),
    openDialogResult: { canceled: true, filePaths: [] as string[] }
  }
})

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  dialog: {
    showOpenDialog: vi.fn(async () => mockState.openDialogResult),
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
import { registerIpcHandlers, resetIpcHandlersForTest } from '../src/main/ipcHandlers'
import { pathAccessGuard } from '../src/main/pathAccessGuard'
import {
  extractFolderSegmentsFromRelativePath,
  matchesDrilldownCriteria,
  sanitizeAxisSpec
} from '@shared/analysisComposite'

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-imbalance-test-'))
  try {
    await fn(dir)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
}

async function createSampleHierarchyDataset(root: string): Promise<void> {
  const dirs = [
    path.join(root, '2026-01', 'camA', 'day'),
    path.join(root, '2026-01', 'camA', 'night'),
    path.join(root, '2026-01', 'camB', 'day'),
    path.join(root, '2026-02', 'camA', 'day'),
    path.join(root, '2026-02', 'camB', 'night')
  ]
  await Promise.all(dirs.map((d) => fsPromises.mkdir(d, { recursive: true })))

  const writeSample = async (relDir: string, name: string, labels?: string[]): Promise<void> => {
    const base = path.join(root, relDir, name)
    await fsPromises.writeFile(`${base}.jpg`, 'jpg')
    if (labels) {
      await fsPromises.writeFile(
        `${base}.json`,
        JSON.stringify({
          version: '4.6.0',
          flags: {},
          shapes: labels.map((label) => ({
            label,
            shape_type: 'rectangle',
            points: [
              [0, 0],
              [10, 10]
            ],
            group_id: null,
            flags: {}
          })),
          imagePath: `${name}.jpg`,
          imageData: null,
          imageWidth: 100,
          imageHeight: 100
        })
      )
    }
  }

  await Promise.all([
    writeSample('2026-01/camA/day', 'img1', ['scratch', 'scratch']),
    writeSample('2026-01/camA/day', 'img2', ['dent']),
    writeSample('2026-01/camA/night', 'img3'), // unlabeled
    writeSample('2026-01/camB/day', 'img4', ['scratch']),
    writeSample('2026-02/camA/day', 'img5', ['dent']),
    writeSample('2026-02/camB/night', 'img6', ['scratch'])
  ])
}

beforeEach(() => {
  mockState.invokeHandlers.clear()
  mockState.openDialogResult = { canceled: true, filePaths: [] }
  clearAnalysisCacheForTest()
  pathAccessGuard.reset()
  resetIpcHandlersForTest()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Shared analysisComposite helpers', () => {
  test('extractFolderSegmentsFromRelativePath handles POSIX, Windows, and root paths', () => {
    expect(extractFolderSegmentsFromRelativePath('2026-01/camA/day/a.jpg')).toEqual([
      '2026-01',
      'camA',
      'day'
    ])
    expect(extractFolderSegmentsFromRelativePath('2026-01\\camA\\a.jpg')).toEqual([
      '2026-01',
      'camA'
    ])
    expect(extractFolderSegmentsFromRelativePath('root.png')).toEqual([])
    expect(extractFolderSegmentsFromRelativePath('')).toEqual([])
  })

  test('sanitizeAxisSpec validates folder levels, modes, and rejects malformed specs', () => {
    expect(sanitizeAxisSpec({ mode: 'folders', levels: [0, 2, 0] })).toEqual({
      mode: 'folders',
      levels: [0, 2]
    })
    expect(sanitizeAxisSpec({ mode: 'class', levels: [99] })).toEqual({
      mode: 'class',
      levels: []
    })
    expect(sanitizeAxisSpec({ mode: 'folders', levels: [] })).toBeNull()
    expect(sanitizeAxisSpec({ mode: 'folders', levels: [-1] })).toBeNull()
    expect(sanitizeAxisSpec({ mode: 'invalid', levels: [] })).toBeNull()
    expect(sanitizeAxisSpec(null)).toBeNull()
  })

  test('matchesDrilldownCriteria evaluates composite folder keys, class, labelStatus, and filterClass', () => {
    expect(
      matchesDrilldownCriteria(['2026-01', 'camA', 'day'], ['scratch'], {
        xAxis: { mode: 'folders', levels: [0, 2] },
        yAxis: { mode: 'folders', levels: [1] },
        xKeyParts: ['2026-01', 'day'],
        yKeyParts: ['camA'],
        filterClass: 'scratch'
      })
    ).toBe(true)

    expect(
      matchesDrilldownCriteria(['2026-01', 'camA', 'day'], ['dent'], {
        xAxis: { mode: 'folders', levels: [0, 2] },
        yAxis: { mode: 'folders', levels: [1] },
        xKeyParts: ['2026-01', 'day'],
        yKeyParts: ['camA'],
        filterClass: 'scratch'
      })
    ).toBe(false)

    expect(
      matchesDrilldownCriteria(['2026-01'], [], {
        xAxis: { mode: 'folders', levels: [0] },
        yAxis: { mode: 'labelStatus', levels: [] },
        xKeyParts: ['2026-01'],
        yKeyParts: ['未標註']
      })
    ).toBe(true)
  })
})

describe('Main-process folderBuckets & drilldown IPC security', () => {
  test('analyzeDirectoryAsync produces folderBuckets and queryAnalysisDrilldownAsync matches composite keys', async () => {
    await withTempDir(async (root) => {
      await createSampleHierarchyDataset(root)
      const { summary } = await analyzeDirectoryAsync(root)

      expect(summary.totalImages).toBe(6)
      expect(summary.folderBuckets).toHaveLength(5)

      const bucket0 = summary.folderBuckets?.find((b) => b.folderKey === '2026-01/camA/day')
      expect(bucket0).toEqual({
        segments: ['2026-01', 'camA', 'day'],
        folderKey: '2026-01/camA/day',
        imageCount: 2,
        hasLabelCount: 2,
        noLabelCount: 0,
        objectCount: 3,
        classCounts: { scratch: 2, dent: 1 },
        classCountsByImg: { scratch: 1, dent: 1 }
      })

      // Composite key query: Level 0 + Level 2 ('2026-01', 'day') x Level 1 ('camA')
      const res = await queryAnalysisDrilldownAsync(root, {
        dir: root,
        xAxis: { mode: 'folders', levels: [0, 2] },
        yAxis: { mode: 'folders', levels: [1] },
        xKeyParts: ['2026-01', 'day'],
        yKeyParts: ['camA']
      })
      expect(res.ok).toBe(true)
      expect(res.totalMatched).toBe(2)
      expect(res.files.map((f) => f.fileName).sort()).toEqual(['img1.jpg', 'img2.jpg'])

      // With class filter
      const filtered = await queryAnalysisDrilldownAsync(root, {
        dir: root,
        xAxis: { mode: 'folders', levels: [0, 2] },
        yAxis: { mode: 'folders', levels: [1] },
        xKeyParts: ['2026-01', 'day'],
        yKeyParts: ['camA'],
        filterClass: 'scratch'
      })
      expect(filtered.totalMatched).toBe(1)
      expect(filtered.files[0].fileName).toBe('img1.jpg')

      // Fallback scan when cache is cleared
      clearAnalysisCacheForTest()
      const uncached = await queryAnalysisDrilldownAsync(root, {
        dir: root,
        xAxis: { mode: 'folders', levels: [0] },
        yAxis: { mode: 'labelStatus', levels: [] },
        xKeyParts: ['2026-01'],
        yKeyParts: ['未標註']
      })
      expect(uncached.ok).toBe(true)
      expect(uncached.files.map((f) => f.fileName)).toEqual(['img3.jpg'])
    })
  })

  test('IPC enforces analysis root authorization and promotes to workspace root only on explicit open', async () => {
    registerIpcHandlers({
      getSavedLabels: () => [],
      saveLabels: () => undefined,
      onAppCloseReady: () => undefined
    })

    await withTempDir(async (root) => {
      const ds = path.join(root, 'dataset')
      const other = path.join(root, 'other')
      await Promise.all([
        fsPromises.mkdir(ds, { recursive: true }),
        fsPromises.mkdir(other, { recursive: true })
      ])
      await createSampleHierarchyDataset(ds)

      const openAnalysis = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DIRECTORY
      )!
      const queryDrilldown = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.QUERY_ANALYSIS_DRILLDOWN
      )!
      const openInWorkspace = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DRILLDOWN_IN_WORKSPACE
      )!

      const request = {
        dir: ds,
        xAxis: { mode: 'folders' as const, levels: [0] },
        yAxis: { mode: 'folders' as const, levels: [1] },
        xKeyParts: ['2026-01'],
        yKeyParts: ['camA']
      }

      // Before opening analysis directory, drilldown is rejected
      const unauthQuery = (await queryDrilldown({}, request)) as AnalysisDrilldownResponse
      expect(unauthQuery.ok).toBe(false)

      // Open analysis directory -> authorizes analysisRoot (not workspaceRoot yet)
      mockState.openDialogResult = { canceled: false, filePaths: [ds] }
      const openRes = (await openAnalysis({})) as OpenAnalysisDirectoryResponse
      expect(openRes.canceled).toBe(false)
      expect(pathAccessGuard.getWorkspaceRoot()).toBeNull()

      // Querying an unrelated directory is still rejected
      const wrongDirRes = (await queryDrilldown(
        {},
        { ...request, dir: other }
      )) as AnalysisDrilldownResponse
      expect(wrongDirRes.ok).toBe(false)

      // Querying authorized analysis directory succeeds without changing workspaceRoot
      const okQuery = (await queryDrilldown({}, request)) as AnalysisDrilldownResponse
      expect(okQuery.ok).toBe(true)
      expect(okQuery.totalMatched).toBe(3)
      expect(pathAccessGuard.getWorkspaceRoot()).toBeNull()

      // Explicitly opening drilldown in workspace promotes analysisRoot -> workspaceRoot
      const openWsRes = (await openInWorkspace(
        {},
        request
      )) as OpenAnalysisDrilldownInWorkspaceResponse
      expect(openWsRes.ok).toBe(true)
      expect(openWsRes.files).toHaveLength(3)
      expect(pathAccessGuard.getWorkspaceRoot()).not.toBeNull()
    })
  })
})
