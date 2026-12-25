import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { IPC_INVOKE_CHANNELS } from '@shared/channels'
import type {
  AnalysisDrilldownResponse,
  FolderBucketSummary,
  MoveImagesResponse,
  OpenAnalysisDirectoryResponse,
  OpenAnalysisDrilldownInWorkspaceResponse,
  SaveLabelResult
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

import { analyzeDirectoryAsync, clearAnalysisCacheForTest } from '../src/main/analysis'
import { runAnnotationHealthCheckAsync } from '../src/main/annotationHealth'
import { exportDatasetAsync } from '../src/main/exportDatasetService'
import { resolveExistingCompanionLabelPath } from '../src/main/fileOperations'
import {
  getFullFileDetailAsync,
  scanDirectoryWithLabelsAsync,
  SUPPORTED_IMAGE_EXTENSIONS
} from '../src/main/fileUtils'
import { registerIpcHandlers, resetIpcHandlersForTest } from '../src/main/ipcHandlers'
import { pathAccessGuard } from '../src/main/pathAccessGuard'
import { collectDeterministicLabelList } from '../src/main/workers/exportWorker'
import { parseLabelMeDocument } from '../src/renderer/src/components/canvas/labelSerializer'
import { formatHealthReportCsv } from '../src/renderer/src/features/analysis/healthReportUtils'
import {
  buildImbalanceMatrix,
  formatGapListCsv
} from '../src/renderer/src/features/analysis/imbalanceLogic'
import { LABEL_STATUS_LABELED, LABEL_STATUS_UNLABELED } from '../src/shared/analysisComposite'

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-audit-reg-'))
  try {
    await fn(dir)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
}

function makeLabelDoc(labels: string[], extraShapes: unknown[] = []): string {
  return JSON.stringify({
    version: '4.6.0',
    flags: {},
    shapes: [
      ...labels.map((label) => ({
        label,
        shape_type: 'rectangle',
        points: [
          [10, 10],
          [80, 80]
        ],
        group_id: null,
        flags: {}
      })),
      ...extraShapes
    ],
    imagePath: 'sample.jpg',
    imageData: null,
    imageWidth: 200,
    imageHeight: 200
  })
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

describe('Deep audit regressions: main process', () => {
  test('#4 case-insensitive companion .JSON matching works in file scan, analysis, and health check', async () => {
    await withTempDir(async (root) => {
      await fsPromises.writeFile(path.join(root, 'IMG_001.JPG'), 'jpg-bytes')
      await fsPromises.writeFile(path.join(root, 'IMG_001.JSON'), makeLabelDoc(['cat']))

      const scanned = await scanDirectoryWithLabelsAsync(root, SUPPORTED_IMAGE_EXTENSIONS)
      const detailed = await getFullFileDetailAsync(
        root,
        scanned.imageFiles,
        scanned.jsonFileSet,
        scanned.jsonFileByLowerKey
      )
      expect(detailed.details).toHaveLength(1)
      expect(detailed.details[0].classes).toEqual(['cat'])

      const analyzed = await analyzeDirectoryAsync(root)
      expect(analyzed.summary.totalImages).toBe(1)
      expect(analyzed.summary.classCountsByImg).toEqual({ cat: 1 })

      const health = await runAnnotationHealthCheckAsync(root, { allowedLabels: ['cat'] })
      expect(health.ok).toBe(true)
      expect(health.countsByRule.orphan_json ?? 0).toBe(0)
      expect(health.totalIssues).toBe(0)
    })
  })

  test('#7 SAVE_LABEL and MOVE_IMG invalidate cached analysis drilldown results', async () => {
    registerIpcHandlers({
      getSavedLabels: () => [],
      saveLabels: () => undefined,
      onAppCloseReady: () => undefined
    })

    await withTempDir(async (root) => {
      const ds = path.join(root, 'ds')
      const batch = path.join(ds, 'batch1')
      const moveTarget = path.join(root, 'moved')
      await Promise.all([
        fsPromises.mkdir(batch, { recursive: true }),
        fsPromises.mkdir(moveTarget, { recursive: true })
      ])

      const imgPath = path.join(batch, 'a.jpg')
      await fsPromises.writeFile(imgPath, 'jpg-bytes')
      await fsPromises.writeFile(path.join(batch, 'a.json'), makeLabelDoc(['cat']))

      const openAnalysis = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DIRECTORY
      )!
      const queryDrilldown = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.QUERY_ANALYSIS_DRILLDOWN
      )!
      const openDrilldownWs = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DRILLDOWN_IN_WORKSPACE
      )!
      const saveLabel = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.SAVE_LABEL)!
      const selectDirs = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.SELECT_DIRECTORIES)!
      const moveImg = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.MOVE_IMG)!

      mockState.openDialogResult = { canceled: false, filePaths: [ds] }
      const openRes = (await openAnalysis({})) as OpenAnalysisDirectoryResponse
      expect(openRes.canceled).toBe(false)

      const baseReq = {
        dir: ds,
        xAxis: { mode: 'folders' as const, levels: [0] },
        yAxis: { mode: 'labelStatus' as const, levels: [] },
        xKeyParts: ['batch1'],
        yKeyParts: [LABEL_STATUS_LABELED]
      }

      const initial = (await queryDrilldown({}, baseReq)) as AnalysisDrilldownResponse
      expect(initial.files[0].classes).toEqual(['cat'])

      // Promote to workspace and save updated label 'dog'
      const wsRes = (await openDrilldownWs({}, baseReq)) as OpenAnalysisDrilldownInWorkspaceResponse
      expect(wsRes.ok).toBe(true)

      const saveRes = (await saveLabel(
        {},
        { targetpath: wsRes.files[0].fullpath, data: makeLabelDoc(['dog']) }
      )) as SaveLabelResult
      expect(saveRes.ok).toBe(true)

      // Subsequent drilldown must see 'dog' instead of stale cached 'cat'
      const afterSave = (await queryDrilldown({}, baseReq)) as AnalysisDrilldownResponse
      expect(afterSave.files[0].classes).toEqual(['dog'])

      // Moving the file out of the dataset must also invalidate the analysis cache
      mockState.openDialogResult = { canceled: false, filePaths: [moveTarget] }
      await selectDirs({})
      const moveRes = (await moveImg(
        {},
        { paths: [{ src: wsRes.files[0].fullpath, tar: moveTarget }], currentDir: wsRes.dir }
      )) as MoveImagesResponse
      expect(moveRes.summary.succeeded).toBe(1)

      const afterMove = (await queryDrilldown({}, baseReq)) as AnalysisDrilldownResponse
      expect(afterMove.totalMatched).toBe(0)
      expect(afterMove.files).toEqual([])
    })
  })

  test('#8 YOLO export excludes labels from degenerate boxes and handles empty/mixed split folders', async () => {
    await withTempDir(async (root) => {
      // Part A: Degenerate box label 'ghost_only' must not appear in data.yaml or deterministic label list
      const srcDegenerate = path.join(root, 'src-degenerate')
      const outDegenerate = path.join(root, 'out-degenerate')
      await Promise.all([
        fsPromises.mkdir(srcDegenerate, { recursive: true }),
        fsPromises.mkdir(outDegenerate, { recursive: true })
      ])
      await fsPromises.writeFile(path.join(srcDegenerate, 'img.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(srcDegenerate, 'img.json'),
        makeLabelDoc(
          ['valid_cat'],
          [
            {
              label: 'ghost_only',
              shape_type: 'rectangle',
              points: [
                [50, 50],
                [50, 80] // zero width -> degenerate
              ],
              group_id: null,
              flags: {}
            }
          ]
        )
      )

      const collected = await collectDeterministicLabelList([srcDegenerate])
      expect(collected.labelList).toEqual(['valid_cat'])

      const exportDeg = await exportDatasetAsync({
        sourceDir: srcDegenerate,
        exportDir: outDegenerate
      })
      expect(exportDeg.success).toBe(true)
      expect(exportDeg.labelList).toEqual(['valid_cat'])
      const dataYaml = await fsPromises.readFile(path.join(outDegenerate, 'data.yaml'), 'utf-8')
      expect(dataYaml).toContain('nc: 1')
      expect(dataYaml).not.toContain('ghost_only')

      // Part B: Empty 'test/' directory alongside populated 'images/' falls back to flat export with warning
      const srcEmptySplit = path.join(root, 'src-empty-split')
      const outEmptySplit = path.join(root, 'out-empty-split')
      await Promise.all([
        fsPromises.mkdir(path.join(srcEmptySplit, 'test'), { recursive: true }),
        fsPromises.mkdir(path.join(srcEmptySplit, 'images'), { recursive: true }),
        fsPromises.mkdir(outEmptySplit, { recursive: true })
      ])
      await fsPromises.writeFile(path.join(srcEmptySplit, 'images', 'a.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(srcEmptySplit, 'images', 'a.json'),
        makeLabelDoc(['dog'])
      )

      const fallbackRes = await exportDatasetAsync({
        sourceDir: srcEmptySplit,
        exportDir: outEmptySplit
      })
      expect(fallbackRes.success).toBe(true)
      expect(fallbackRes.processedFiles).toBe(1)
      expect(fallbackRes.warnings.some((w) => w.includes('改為掃描整個來源目錄'))).toBe(true)

      // Part C: Populated 'train/' alongside extra non-split folder warns about skipped non-split entries
      const srcMixedSplit = path.join(root, 'src-mixed-split')
      const outMixedSplit = path.join(root, 'out-mixed-split')
      await Promise.all([
        fsPromises.mkdir(path.join(srcMixedSplit, 'train'), { recursive: true }),
        fsPromises.mkdir(path.join(srcMixedSplit, 'extra'), { recursive: true }),
        fsPromises.mkdir(outMixedSplit, { recursive: true })
      ])
      await fsPromises.writeFile(path.join(srcMixedSplit, 'train', 't.jpg'), 'jpg')
      await fsPromises.writeFile(path.join(srcMixedSplit, 'train', 't.json'), makeLabelDoc(['cat']))
      await fsPromises.writeFile(path.join(srcMixedSplit, 'extra', 'e.jpg'), 'jpg')

      const mixedRes = await exportDatasetAsync({
        sourceDir: srcMixedSplit,
        exportDir: outMixedSplit
      })
      expect(mixedRes.success).toBe(true)
      expect(mixedRes.processedFiles).toBe(1)
      expect(mixedRes.warnings.some((w) => w.includes('已略過來源目錄中'))).toBe(true)
    })
  })
})

describe('Deep audit regressions: serializer, imbalance matrix, and CSV safety', () => {
  test('#9 parseLabelMeDocument rejects non-finite, null, or empty-string rectangle coordinates', () => {
    const parsed = parseLabelMeDocument({
      version: '4.6.0',
      flags: {},
      shapes: [
        {
          label: 'bad_nan',
          shape_type: 'rectangle',
          points: [
            ['not-a-number' as unknown as number, 10],
            [50, 60]
          ],
          group_id: null,
          flags: {}
        },
        {
          label: 'bad_null',
          shape_type: 'rectangle',
          points: [
            [null as unknown as number, 10],
            [50, 60]
          ],
          group_id: null,
          flags: {}
        },
        {
          label: 'good',
          shape_type: 'rectangle',
          points: [
            [10, 20],
            [30, 40]
          ],
          group_id: null,
          flags: {}
        }
      ],
      imagePath: 'test.jpg',
      imageData: null,
      imageWidth: 100,
      imageHeight: 100
    })

    expect(parsed.shapes).toHaveLength(1)
    expect(parsed.shapes[0].label).toBe('good')
    expect(parsed.preservedShapes).toHaveLength(2)
  })

  test('#5 buildImbalanceMatrix applies filterClass consistently when an axis is labelStatus', () => {
    const buckets: FolderBucketSummary[] = [
      {
        segments: ['camA'],
        folderKey: 'camA',
        imageCount: 10,
        hasLabelCount: 7,
        noLabelCount: 3,
        objectCount: 12,
        classCounts: { cat: 8, dog: 4 },
        classCountsByImg: { cat: 5, dog: 2 }
      }
    ]

    const folderByStatus = buildImbalanceMatrix({
      buckets,
      allClasses: ['cat', 'dog'],
      xAxis: { mode: 'folders', levels: [0] },
      yAxis: { mode: 'labelStatus', levels: [] },
      metric: 'imageCount',
      sparseThreshold: 5,
      filterClass: 'dog'
    })
    const labeledCell = folderByStatus.cells.find((c) => c.yKey === LABEL_STATUS_LABELED)
    const unlabeledCell = folderByStatus.cells.find((c) => c.yKey === LABEL_STATUS_UNLABELED)
    expect(labeledCell?.imageCount).toBe(2)
    expect(labeledCell?.objectCount).toBe(4)
    expect(unlabeledCell?.imageCount).toBe(0)

    const statusByFolder = buildImbalanceMatrix({
      buckets,
      allClasses: ['cat', 'dog'],
      xAxis: { mode: 'labelStatus', levels: [] },
      yAxis: { mode: 'folders', levels: [0] },
      metric: 'objectCount',
      sparseThreshold: 5,
      filterClass: 'dog'
    })
    expect(statusByFolder.cells.find((c) => c.xKey === LABEL_STATUS_LABELED)?.value).toBe(4)
    expect(statusByFolder.cells.find((c) => c.xKey === LABEL_STATUS_UNLABELED)?.value).toBe(0)

    const statusByStatus = buildImbalanceMatrix({
      buckets,
      allClasses: ['cat', 'dog'],
      xAxis: { mode: 'labelStatus', levels: [] },
      yAxis: { mode: 'labelStatus', levels: [] },
      metric: 'imageCount',
      sparseThreshold: 5,
      filterClass: 'dog'
    })
    expect(
      statusByStatus.cells.find(
        (c) => c.xKey === LABEL_STATUS_LABELED && c.yKey === LABEL_STATUS_LABELED
      )?.imageCount
    ).toBe(2)
    expect(
      statusByStatus.cells.find(
        (c) => c.xKey === LABEL_STATUS_UNLABELED && c.yKey === LABEL_STATUS_UNLABELED
      )?.imageCount
    ).toBe(0)
  })

  test('#12 CSV exporters neutralize leading formula characters to prevent spreadsheet injection', () => {
    const gapCsv = formatGapListCsv(
      [
        {
          xIndex: 0,
          yIndex: 0,
          xKey: '=CMD|"/C calc"!A0',
          yKey: '+SUM(A1:A2)',
          xParts: ['=CMD|"/C calc"!A0'],
          yParts: ['+SUM(A1:A2)'],
          value: 0,
          imageCount: 0,
          objectCount: 0,
          hasLabelCount: 0,
          noLabelCount: 0,
          labeledRate: 0
        }
      ],
      'X',
      'Y'
    )
    expect(gapCsv).toContain(`"'=CMD|""/C calc""!A0",' +SUM(A1:A2)`.replace("' +", "'+"))

    const healthCsv = formatHealthReportCsv([
      {
        id: 'qa-1',
        ruleId: 'unknown_label',
        severity: 'warning',
        relativePath: '@evil/img.jpg',
        fileName: '-img.jpg',
        shapeIndex: 0,
        label: '=HYPERLINK("http://x")',
        message: 'normal message'
      }
    ])
    expect(healthCsv).toContain('\'@evil/img.jpg,\'-img.jpg,1,"\'=HYPERLINK(""http://x"")"')
  })

  test('#10 YOLO export fails clearly instead of producing nc: 0 data.yaml for non-rectangle-only datasets', async () => {
    await withTempDir(async (root) => {
      const srcDir = path.join(root, 'poly-only')
      const outDir = path.join(root, 'out')
      await Promise.all([
        fsPromises.mkdir(srcDir, { recursive: true }),
        fsPromises.mkdir(outDir, { recursive: true })
      ])
      await fsPromises.writeFile(path.join(srcDir, 'p1.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(srcDir, 'p1.json'),
        makeLabelDoc(
          [],
          [
            {
              label: 'defect',
              shape_type: 'polygon',
              points: [
                [10, 10],
                [50, 10],
                [50, 50]
              ],
              group_id: null,
              flags: {}
            }
          ]
        )
      )

      const res = await exportDatasetAsync({ sourceDir: srcDir, exportDir: outDir })
      expect(res.success).toBe(false)
      expect(res.processedFiles).toBe(0)
      expect(res.error).toContain('非矩形標註')
      await expect(fsPromises.access(path.join(outDir, 'data.yaml'))).rejects.toThrow()
    })
  })

  test('#11 resolveExistingCompanionLabelPath resolves uppercase .JSON siblings consistently', async () => {
    await withTempDir(async (root) => {
      const imgPath = path.join(root, 'sample.jpg')
      const upperJson = path.join(root, 'sample.JSON')
      await fsPromises.writeFile(imgPath, 'jpg')
      await fsPromises.writeFile(upperJson, makeLabelDoc(['scratch']))

      const resolved = await resolveExistingCompanionLabelPath(imgPath)
      expect(path.basename(resolved).toLowerCase()).toBe('sample.json')

      const detailed = await getFullFileDetailAsync(root, [imgPath])
      expect(detailed.details).toHaveLength(1)
      expect(detailed.details[0].classes).toEqual(['scratch'])

      await pathAccessGuard.setWorkspaceRoot(root)
      const guardRes = await pathAccessGuard.resolveAuthorizedCompanionLabelPath(imgPath)
      expect(guardRes.ok).toBe(true)
    })
  })
})
