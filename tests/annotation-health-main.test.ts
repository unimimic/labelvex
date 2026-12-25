import { promises as fsPromises } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { IPC_INVOKE_CHANNELS } from '@shared/channels'
import type {
  AnnotationHealthReport,
  OpenAnalysisDirectoryResponse,
  OpenAnalysisFilesInWorkspaceResponse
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
  computeBboxIoU,
  computeConvexPolygonIoU,
  computeShapeBbox,
  isLikelyTypoPair,
  levenshteinDistance,
  runAnnotationHealthCheckAsync
} from '../src/main/annotationHealth'
import { registerIpcHandlers, resetIpcHandlersForTest } from '../src/main/ipcHandlers'
import { pathAccessGuard } from '../src/main/pathAccessGuard'

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'labelvex-health-test-'))
  try {
    await fn(dir)
  } finally {
    await fsPromises.rm(dir, { recursive: true, force: true })
  }
}

function makeDoc(
  shapes: unknown[],
  imagePath = 'sample.jpg',
  imageWidth: unknown = 200,
  imageHeight: unknown = 200
): string {
  return JSON.stringify({
    version: '4.6.0',
    flags: {},
    shapes,
    imagePath,
    imageData: null,
    imageWidth,
    imageHeight
  })
}

beforeEach(() => {
  mockState.invokeHandlers.clear()
  mockState.openDialogResult = { canceled: true, filePaths: [] }
  pathAccessGuard.reset()
  resetIpcHandlersForTest()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('annotationHealth geometry & string helpers', () => {
  test('computeShapeBbox & computeBboxIoU handle normal, reversed, and invalid points', () => {
    const a = computeShapeBbox([
      [10, 20],
      [50, 60]
    ])
    const b = computeShapeBbox([
      [50, 60],
      [10, 20]
    ])
    const c = computeShapeBbox([
      [100, 100],
      [140, 140]
    ])
    expect(a).toEqual({
      minX: 10,
      minY: 20,
      maxX: 50,
      maxY: 60,
      width: 40,
      height: 40,
      area: 1600
    })
    expect(computeBboxIoU(a!, b!)).toBe(1)
    expect(computeBboxIoU(a!, c!)).toBe(0)
    expect(computeShapeBbox([])).toBeNull()
    expect(computeShapeBbox([[NaN, 10]])).toBeNull()
  })

  test('levenshteinDistance and isLikelyTypoPair catch typos while ignoring numeric suffixes', () => {
    expect(levenshteinDistance('scratch', 'scartch')).toBe(2)
    expect(levenshteinDistance('scratch', 'scrach')).toBe(1)
    expect(isLikelyTypoPair('scratch', 'scrach')).toBe(true)
    expect(isLikelyTypoPair('Cat', 'cat')).toBe(false)
    expect(isLikelyTypoPair('cam1', 'cam2')).toBe(false)
    expect(isLikelyTypoPair('line_01', 'line_02')).toBe(false)
    expect(isLikelyTypoPair('a', 'b')).toBe(false)
  })
})

describe('runAnnotationHealthCheckAsync full QA rules', () => {
  test('detects all file integrity, geometry, overlap, and label consistency anomalies', async () => {
    await withTempDir(async (root) => {
      // 1) Clean images with primary label 'scratch' (to establish majority casing & spelling)
      await fsPromises.writeFile(path.join(root, 'clean1.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(root, 'clean1.json'),
        makeDoc([
          {
            label: 'scratch',
            shape_type: 'rectangle',
            points: [
              [10, 10],
              [60, 60]
            ],
            group_id: null,
            flags: {}
          }
        ])
      )
      await fsPromises.writeFile(path.join(root, 'clean2.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(root, 'clean2.json'),
        makeDoc([
          {
            label: 'scratch',
            shape_type: 'rectangle',
            points: [
              [20, 20],
              [80, 80]
            ],
            group_id: null,
            flags: {}
          }
        ])
      )

      // 2) Corrupted JSON
      await fsPromises.writeFile(path.join(root, 'corrupt.jpg'), 'jpg')
      await fsPromises.writeFile(path.join(root, 'corrupt.json'), '{not-valid-json')

      // 3) Orphan JSON (no matching image)
      await fsPromises.writeFile(path.join(root, 'ghost.json'), makeDoc([]))

      // 4) Empty label file & invalid dimensions
      await fsPromises.writeFile(path.join(root, 'empty.jpg'), 'jpg')
      await fsPromises.writeFile(path.join(root, 'empty.json'), makeDoc([], 'empty.jpg', 0, -10))

      // 5) Geometry issues: invalid_geometry (0-area), out_of_bounds, tiny_box, extreme_aspect_ratio,
      //    duplicate_overlap (same & cross class), unexpected_shape_type (polygon)
      await fsPromises.writeFile(path.join(root, 'geom.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(root, 'geom.json'),
        makeDoc([
          {
            label: 'scratch',
            shape_type: 'rectangle',
            points: [
              [10, 10],
              [10, 50]
            ] // zero width -> invalid_geometry
          },
          {
            label: 'scratch',
            shape_type: 'rectangle',
            points: [
              [-5, 10],
              [210, 60]
            ] // out_of_bounds
          },
          {
            label: 'scratch',
            shape_type: 'rectangle',
            points: [
              [50, 50],
              [52, 52]
            ] // tiny_box (2x2)
          },
          {
            label: 'scratch',
            shape_type: 'rectangle',
            points: [
              [10, 80],
              [190, 85]
            ] // aspect 180/5 = 36 > 15 -> extreme_aspect_ratio
          },
          {
            label: 'scratch',
            shape_type: 'rectangle',
            points: [
              [100, 100],
              [150, 150]
            ]
          },
          {
            label: 'scratch',
            shape_type: 'rectangle',
            points: [
              [101, 100],
              [150, 150]
            ] // duplicate_overlap same class
          },
          {
            label: 'dent',
            shape_type: 'rectangle',
            points: [
              [100, 101],
              [150, 150]
            ] // duplicate_overlap cross class
          },
          {
            label: 'dent',
            shape_type: 'polygon',
            points: [
              [10, 120],
              [40, 120],
              [40, 150]
            ] // unexpected_shape_type
          }
        ])
      )

      // 6) Label consistency issues: empty label, whitespace label, unknown label, case_conflict ('Scratch'), suspected_typo ('scrach')
      await fsPromises.writeFile(path.join(root, 'labels.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(root, 'labels.json'),
        makeDoc([
          {
            label: '   ',
            shape_type: 'rectangle',
            points: [
              [10, 10],
              [30, 30]
            ]
          },
          {
            label: ' dent ',
            shape_type: 'rectangle',
            points: [
              [40, 10],
              [60, 30]
            ]
          },
          {
            label: 'Scratch',
            shape_type: 'rectangle',
            points: [
              [70, 10],
              [90, 30]
            ]
          },
          {
            label: 'scrach',
            shape_type: 'rectangle',
            points: [
              [100, 10],
              [120, 30]
            ]
          },
          {
            label: 'mystery_defect',
            shape_type: 'rectangle',
            points: [
              [130, 10],
              [150, 30]
            ]
          }
        ])
      )

      const report = await runAnnotationHealthCheckAsync(root, {
        allowedLabels: ['scratch', 'dent'],
        minBoxSizePx: 4,
        minBoxAreaPx: 16,
        maxAspectRatio: 15,
        duplicateIouThreshold: 0.9
      })

      expect(report.ok).toBe(true)
      expect(report.scannedImages).toBe(6)
      expect(report.scannedJsonFiles).toBe(7)
      expect(report.countsByRule.corrupted_json).toBe(1)
      expect(report.countsByRule.orphan_json).toBe(1)
      expect(report.countsByRule.empty_label_file).toBe(1)
      expect(report.countsByRule.invalid_image_dimensions).toBe(1)
      expect(report.countsByRule.invalid_geometry).toBe(1)
      expect(report.countsByRule.out_of_bounds).toBe(1)
      expect(report.countsByRule.tiny_box).toBe(1)
      expect(report.countsByRule.extreme_aspect_ratio).toBe(1)
      expect(report.countsByRule.duplicate_overlap).toBeGreaterThanOrEqual(2)
      expect(report.countsByRule.unexpected_shape_type).toBe(1)
      expect(report.countsByRule.empty_or_whitespace_label).toBe(2)
      expect(report.countsByRule.unknown_label).toBeGreaterThanOrEqual(1)
      expect(report.countsByRule.case_conflict).toBe(1)
      expect(report.countsByRule.suspected_typo).toBe(1)

      expect(report.consistencyFindings.some((f) => f.kind === 'case_conflict')).toBe(true)
      expect(report.consistencyFindings.some((f) => f.kind === 'suspected_typo')).toBe(true)
      expect(report.consistencyFindings.some((f) => f.kind === 'unknown_label')).toBe(true)
    })
  })

  test('reports 0 issues for a completely healthy dataset', async () => {
    await withTempDir(async (root) => {
      await fsPromises.writeFile(path.join(root, 'ok.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(root, 'ok.json'),
        makeDoc([
          {
            label: 'cat',
            shape_type: 'rectangle',
            points: [
              [10, 10],
              [90, 90]
            ]
          }
        ])
      )
      const report = await runAnnotationHealthCheckAsync(root, { allowedLabels: ['cat'] })
      expect(report.ok).toBe(true)
      expect(report.totalIssues).toBe(0)
      expect(report.errorCount).toBe(0)
      expect(report.warningCount).toBe(0)
      expect(report.infoCount).toBe(0)
    })
  })
})

describe('Health check IPC security boundary', () => {
  test('enforces analysisRoot authorization and filters unauthorized file paths on workspace open', async () => {
    registerIpcHandlers({
      getSavedLabels: () => [],
      saveLabels: () => undefined,
      onAppCloseReady: () => undefined
    })

    await withTempDir(async (root) => {
      const ds = path.join(root, 'dataset')
      const outside = path.join(root, 'outside')
      await Promise.all([
        fsPromises.mkdir(ds, { recursive: true }),
        fsPromises.mkdir(outside, { recursive: true })
      ])
      const goodImg = path.join(ds, 'bad_box.jpg')
      const outsideImg = path.join(outside, 'secret.jpg')
      await Promise.all([
        fsPromises.writeFile(goodImg, 'jpg'),
        fsPromises.writeFile(
          path.join(ds, 'bad_box.json'),
          makeDoc([
            {
              label: 'cat',
              shape_type: 'rectangle',
              points: [
                [-10, 0],
                [50, 50]
              ]
            }
          ])
        ),
        fsPromises.writeFile(outsideImg, 'jpg')
      ])

      const openAnalysis = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_DIRECTORY
      )!
      const runHealth = mockState.invokeHandlers.get(IPC_INVOKE_CHANNELS.RUN_ANALYSIS_HEALTH_CHECK)!
      const openFiles = mockState.invokeHandlers.get(
        IPC_INVOKE_CHANNELS.OPEN_ANALYSIS_FILES_IN_WORKSPACE
      )!

      // Unauthorized before opening analysis dir
      const unauthHealth = (await runHealth({}, { dir: ds })) as AnnotationHealthReport
      expect(unauthHealth.ok).toBe(false)

      // Open analysis directory
      mockState.openDialogResult = { canceled: false, filePaths: [ds] }
      const openRes = (await openAnalysis({})) as OpenAnalysisDirectoryResponse
      expect(openRes.canceled).toBe(false)

      // Now health check succeeds for authorized dir
      const okHealth = (await runHealth({}, { dir: ds })) as AnnotationHealthReport
      expect(okHealth.ok).toBe(true)
      expect(okHealth.countsByRule.out_of_bounds).toBe(1)

      // Passing mix of authorized + outside path only loads the authorized file
      const openWsRes = (await openFiles(
        {},
        { dir: ds, fullpaths: [goodImg, outsideImg, path.join(ds, '..', 'outside', 'secret.jpg')] }
      )) as OpenAnalysisFilesInWorkspaceResponse
      expect(openWsRes.ok).toBe(true)
      expect(openWsRes.files).toHaveLength(1)
      expect(openWsRes.files[0].fileName).toBe('bad_box.jpg')
      expect(pathAccessGuard.getWorkspaceRoot()).not.toBeNull()
    })
  })

  test('supports exact convex OBB IoU and optional expectedShapeType for rotation/polygon datasets', async () => {
    // Two thin 45-degree diagonal bars crossing like an "X": identical AABB (IoU=1.0), small real OBB overlap
    const diagA: [number, number][] = [
      [10, 20],
      [20, 10],
      [90, 80],
      [80, 90]
    ]
    const diagB: [number, number][] = [
      [80, 10],
      [90, 20],
      [20, 90],
      [10, 80]
    ]
    expect(computeConvexPolygonIoU(diagA, diagB)).toBeLessThan(0.25)
    expect(computeConvexPolygonIoU(diagA, diagA)).toBeCloseTo(1, 5)

    await withTempDir(async (root) => {
      await fsPromises.writeFile(path.join(root, 'obb.jpg'), 'jpg')
      await fsPromises.writeFile(
        path.join(root, 'obb.json'),
        makeDoc([
          { label: 'bar', shape_type: 'rotation', points: diagA },
          { label: 'bar', shape_type: 'rotation', points: diagB },
          {
            label: 'poly',
            shape_type: 'polygon',
            points: [
              [120, 120],
              [160, 120],
              [160, 160]
            ]
          }
        ])
      )

      const report = await runAnnotationHealthCheckAsync(root, { expectedShapeType: '' })
      expect(report.ok).toBe(true)
      expect(report.countsByRule.unexpected_shape_type ?? 0).toBe(0)
      expect(report.countsByRule.duplicate_overlap ?? 0).toBe(0)
    })
  })
})
