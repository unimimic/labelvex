// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const echartsMocks = vi.hoisted(() => {
  const listeners = new Map<string, Array<(params: unknown) => void>>()
  const setOption = vi.fn()
  const resize = vi.fn()
  const dispose = vi.fn()
  const on = vi.fn((event: string, cb: (params: unknown) => void) => {
    const list = listeners.get(event) ?? []
    list.push(cb)
    listeners.set(event, list)
  })
  const off = vi.fn((event: string, cb: (params: unknown) => void) => {
    const list = listeners.get(event) ?? []
    listeners.set(
      event,
      list.filter((fn) => fn !== cb)
    )
  })
  const init = vi.fn(() => ({ setOption, resize, dispose, on, off }))
  const emit = (event: string, params: unknown): void => {
    const list = listeners.get(event) ?? []
    for (const cb of list) {
      cb(params)
    }
  }
  return { init, setOption, resize, dispose, on, off, emit, listeners }
})

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: echartsMocks.init
}))

import { ThemeProvider } from '@renderer/components/theme-provider'
import {
  buildImbalanceMatrix,
  computeGiniCoefficient,
  extractFolderLevelsInfo,
  formatGapListCsv,
  getDefaultAxisSpecs
} from '@renderer/features/analysis/imbalanceLogic'
import AnalysisPage from '@renderer/pages/analysis'
import { createAppStore } from '@renderer/store'
import type { FolderBucketSummary, WindowApi } from '@shared/contracts'

const SAMPLE_BUCKETS: FolderBucketSummary[] = [
  {
    segments: ['2026-01', 'camA', 'day'],
    folderKey: '2026-01/camA/day',
    imageCount: 10,
    hasLabelCount: 8,
    noLabelCount: 2,
    objectCount: 15,
    classCounts: { scratch: 10, dent: 5 },
    classCountsByImg: { scratch: 6, dent: 4 }
  },
  {
    segments: ['2026-01', 'camB', 'day'],
    folderKey: '2026-01/camB/day',
    imageCount: 2,
    hasLabelCount: 2,
    noLabelCount: 0,
    objectCount: 3,
    classCounts: { scratch: 3 },
    classCountsByImg: { scratch: 2 }
  },
  {
    segments: ['2026-02', 'camA', 'night'],
    folderKey: '2026-02/camA/night',
    imageCount: 4,
    hasLabelCount: 1,
    noLabelCount: 3,
    objectCount: 1,
    classCounts: { dent: 1 },
    classCountsByImg: { dent: 1 }
  }
]

function createMockApi(overrides?: Partial<WindowApi>): WindowApi {
  return {
    selectDirectory: vi.fn(async () => null),
    selectDirectories: vi.fn(async () => null),
    openFilesDirectory: vi.fn(async () => ({ canceled: true, dir: '', files: [], warnings: [] })),
    openAnalysisDirectory: vi.fn(async () => ({
      canceled: false,
      dir: '/data/factory',
      summary: {
        totalImages: 16,
        allTagsCount: 6,
        allLabelsCount: 2,
        classCounts: { scratch: 13, dent: 6 },
        classCountsByImg: { scratch: 8, dent: 5 },
        yAxisData: ['2026-01', '2026-02', 'camA', 'camB', 'day', 'night'],
        hasLabelData: [10, 1, 9, 2, 10, 1],
        noLabelData: [2, 3, 5, 0, 2, 3],
        folderBuckets: SAMPLE_BUCKETS
      },
      warnings: []
    })),
    queryAnalysisDrilldown: vi.fn(async () => ({
      ok: true,
      totalMatched: 2,
      truncated: false,
      files: [
        {
          fullpath: '/data/factory/2026-01/camB/day/b1.jpg',
          relativePath: '2026-01/camB/day/b1.jpg',
          fileName: 'b1.jpg',
          classes: ['scratch']
        },
        {
          fullpath: '/data/factory/2026-01/camB/day/b2.jpg',
          relativePath: '2026-01/camB/day/b2.jpg',
          fileName: 'b2.jpg',
          classes: []
        }
      ]
    })),
    openAnalysisDrilldownInWorkspace: vi.fn(async () => ({
      ok: true,
      dir: '/data/factory',
      files: [
        {
          fullpath: '/data/factory/2026-01/camB/day/b1.jpg',
          relativePath: '2026-01/camB/day/b1.jpg',
          fileName: 'b1.jpg',
          classes: ['scratch']
        },
        {
          fullpath: '/data/factory/2026-01/camB/day/b2.jpg',
          relativePath: '2026-01/camB/day/b2.jpg',
          fileName: 'b2.jpg',
          classes: []
        }
      ]
    })),
    runAnalysisHealthCheck: vi.fn(async () => ({
      ok: true,
      scannedImages: 0,
      scannedJsonFiles: 0,
      affectedImagesCount: 0,
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      countsByRule: {},
      consistencyFindings: [],
      issues: [],
      totalIssues: 0,
      truncated: false
    })),
    openAnalysisFilesInWorkspace: vi.fn(async () => ({
      ok: true,
      dir: '',
      files: []
    })),
    getLabel: vi.fn(async () => ({ ok: true })),
    saveLabel: vi.fn(async () => ({ ok: true })),
    copyImg: vi.fn(async () => ({
      summary: { succeeded: 0, skipped: 0, conflicts: [], failed: [] }
    })),
    moveImg: vi.fn(async () => ({
      summary: { succeeded: 0, skipped: 0, conflicts: [], failed: [], movedSrcPaths: [] },
      movedSrcPaths: []
    })),
    getSaveSetting: vi.fn(async () => []),
    saveSetting: vi.fn(async () => ({ ok: true })),
    getAppPreferences: vi.fn(async () => ({ autoSaveEmptyLabel: false })),
    saveAppPreferences: vi.fn(async () => ({ ok: true })),
    exportDataset: vi.fn(async () => ({ success: true })),
    cancelExport: vi.fn(async () => ({ canceled: false })),
    onExportProgress: vi.fn(() => () => undefined),
    getUpdateState: vi.fn(async () => ({
      status: 'idle' as const,
      canAutoUpdate: false,
      currentVersion: '0.1.0'
    })),
    checkForUpdates: vi.fn(async () => ({ ok: true })),
    downloadUpdate: vi.fn(async () => ({ ok: true })),
    installUpdate: vi.fn(async () => ({ ok: true })),
    openUpdateReleasePage: vi.fn(async () => ({ ok: true })),
    onUpdateStateChanged: vi.fn(() => () => undefined),
    onBeforeAppClose: vi.fn(() => () => undefined),
    confirmAppCloseReady: vi.fn(),
    closeWindow: vi.fn(),
    maximizeWindow: vi.fn(),
    minimizeWindow: vi.fn(),
    reportLog: vi.fn(),
    ...overrides
  }
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      disconnect = vi.fn()
      unobserve = vi.fn()
    }
  )
})

afterEach(() => {
  cleanup()
  echartsMocks.listeners.clear()
  echartsMocks.init.mockClear()
  echartsMocks.setOption.mockClear()
  echartsMocks.resize.mockClear()
  echartsMocks.dispose.mockClear()
  echartsMocks.on.mockClear()
  echartsMocks.off.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('imbalanceLogic pure computation', () => {
  test('extracts folder levels and chooses sensible default axes', () => {
    const levels = extractFolderLevelsInfo(SAMPLE_BUCKETS)
    expect(levels).toHaveLength(3)
    expect(levels[0].allValues).toEqual(['2026-01', '2026-02'])
    expect(levels[1].allValues).toEqual(['camA', 'camB'])
    expect(levels[2].allValues).toEqual(['day', 'night'])

    expect(getDefaultAxisSpecs(levels, ['scratch'])).toEqual({
      xAxis: { mode: 'folders', levels: [0] },
      yAxis: { mode: 'folders', levels: [1] }
    })
    expect(getDefaultAxisSpecs(levels.slice(0, 1), ['scratch'])).toEqual({
      xAxis: { mode: 'folders', levels: [0] },
      yAxis: { mode: 'class', levels: [] }
    })
    expect(getDefaultAxisSpecs([], [])).toEqual({
      xAxis: { mode: 'labelStatus', levels: [] },
      yAxis: { mode: 'labelStatus', levels: [] }
    })
  })

  test('computes composite-key heatmap matrix, zero cells, sparse cells, and imbalance metrics', () => {
    const result = buildImbalanceMatrix({
      buckets: SAMPLE_BUCKETS,
      allClasses: ['scratch', 'dent'],
      xAxis: { mode: 'folders', levels: [0] },
      yAxis: { mode: 'folders', levels: [1] },
      metric: 'imageCount',
      sparseThreshold: 5
    })

    // 2 x 2 matrix: (2026-01, camA)=10, (2026-01, camB)=2, (2026-02, camA)=4, (2026-02, camB)=0
    expect(result.cells).toHaveLength(4)
    expect(result.zeroCells).toHaveLength(1)
    expect(result.zeroCells[0].xKey).toBe('2026-02')
    expect(result.zeroCells[0].yKey).toBe('camB')

    expect(result.sparseCells).toHaveLength(2)
    expect(result.sparseCells[0].imageCount).toBe(2) // sorted ascending
    expect(result.sparseCells[1].imageCount).toBe(4)

    expect(result.metrics.coverageRate).toBe(75)
    expect(result.metrics.minNonZero).toBe(2)
    expect(result.metrics.maxValue).toBe(10)
    expect(result.metrics.imbalanceRatio).toBe(5)
    expect(result.metrics.giniCoefficient).toBeGreaterThan(0.3)
  })

  test('supports multi-level composite keys with Cartesian expansion and class filtering', () => {
    const expanded = buildImbalanceMatrix({
      buckets: SAMPLE_BUCKETS,
      allClasses: ['scratch', 'dent'],
      xAxis: { mode: 'folders', levels: [0, 2] }, // Date / Light
      yAxis: { mode: 'folders', levels: [1] }, // Camera
      metric: 'imageCount',
      sparseThreshold: 5,
      expandCartesian: true
    })

    // Cartesian X = {2026-01/day, 2026-01/night, 2026-02/day, 2026-02/night} (4 keys) x Y = {camA, camB} (2 keys) = 8 cells
    expect(expanded.xKeys).toHaveLength(4)
    expect(expanded.yKeys).toHaveLength(2)
    expect(expanded.cells).toHaveLength(8)
    expect(expanded.zeroCells).toHaveLength(5)

    // Filter by class 'dent' (only present in 2026-01/camA/day and 2026-02/camA/night)
    const dentOnly = buildImbalanceMatrix({
      buckets: SAMPLE_BUCKETS,
      allClasses: ['scratch', 'dent'],
      xAxis: { mode: 'folders', levels: [0] },
      yAxis: { mode: 'folders', levels: [1] },
      metric: 'objectCount',
      sparseThreshold: 2,
      filterClass: 'dent'
    })
    expect(dentOnly.zeroCells).toHaveLength(2) // camB has 0 dent in both dates
    expect(dentOnly.metrics.maxValue).toBe(5)
  })

  test('supports folder x class, labeledRate metric, prototype-safe keys, Gini, and CSV export', () => {
    const protoBuckets: FolderBucketSummary[] = [
      {
        segments: ['__proto__', 'constructor'],
        folderKey: '__proto__/constructor',
        imageCount: 5,
        hasLabelCount: 4,
        noLabelCount: 1,
        objectCount: 7,
        classCounts: Object.defineProperty({}, '__proto__', { value: 7, enumerable: true }),
        classCountsByImg: Object.defineProperty({}, '__proto__', { value: 4, enumerable: true })
      }
    ]
    const protoMatrix = buildImbalanceMatrix({
      buckets: protoBuckets,
      allClasses: ['__proto__', 'toString'],
      xAxis: { mode: 'folders', levels: [0] },
      yAxis: { mode: 'class', levels: [] },
      metric: 'labeledRate',
      sparseThreshold: 5
    })
    expect(protoMatrix.cells).toHaveLength(2)
    expect(protoMatrix.zeroCells).toHaveLength(1)
    expect(protoMatrix.zeroCells[0].yKey).toBe('toString')

    expect(computeGiniCoefficient([5, 5, 5, 5])).toBe(0)
    expect(computeGiniCoefficient([0, 0, 0, 10])).toBe(0.75)

    const csv = formatGapListCsv(protoMatrix.zeroCells, '第 1 層', '標註類別')
    expect(csv).toContain('第 1 層,標註類別,狀態,圖片數')
    expect(csv).toContain('__proto__,toString,零樣本,0')
  })
})

describe('AnalysisPage Composite Key Imbalance UI & Click-to-Drilldown', () => {
  test('switches to Imbalance tab, renders heatmap & zero-sample list, and drills down to labeler', async () => {
    const mockApi = createMockApi()
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    const onNavigateToLabeler = vi.fn()
    const store = createAppStore({ persistLabels: () => undefined })

    render(
      <Provider store={store}>
        <ThemeProvider defaultTheme="dark" storageKey="imbalance-ui-test">
          <AnalysisPage onNavigateToLabeler={onNavigateToLabeler} />
        </ThemeProvider>
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: '選擇資料夾' }))
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '複合鍵失衡分析' })).toBeInTheDocument()
    })

    // Switch to Composite Key Imbalance Analysis view
    fireEvent.click(screen.getByRole('tab', { name: '複合鍵失衡分析' }))

    await waitFor(() => {
      expect(screen.getByTestId('imbalance-heatmap-chart')).toBeInTheDocument()
    })

    // Verify zero-sample & sparse gap list renders the exact zero cell (2026-02 × camB) and sparse cells
    expect(screen.getByText('零樣本 (1)')).toBeInTheDocument()
    expect(screen.getByText('≤5 (2)')).toBeInTheDocument()

    // Click zero-sample item in gap list -> opens zero-sample drilldown dialog
    const gapList = screen.getByTestId('gap-list-scroll')
    const zeroRow = within(gapList).getByText('0 樣本').closest('button')
    expect(zeroRow).toBeTruthy()
    fireEvent.click(zeroRow!)

    await waitFor(() => {
      expect(screen.getByText(/此複合鍵組合目前為零樣本缺口/)).toBeInTheDocument()
    })

    // Close dialog
    fireEvent.click(screen.getByRole('button', { name: '關閉' }))

    // Click heatmap cell (xIndex=0: '2026-01', yIndex=1: 'camB', imageCount=2) via ECharts click event
    echartsMocks.emit('click', { value: [0, 1, 2] })

    await waitFor(() => {
      expect(mockApi.queryAnalysisDrilldown).toHaveBeenCalledWith({
        dir: '/data/factory',
        xAxis: { mode: 'folders', levels: [0] },
        yAxis: { mode: 'folders', levels: [1] },
        xKeyParts: ['2026-01'],
        yKeyParts: ['camB'],
        filterClass: undefined
      })
    })

    await waitFor(() => {
      expect(screen.getByText('2026-01/camB/day/b1.jpg')).toBeInTheDocument()
    })

    // Filter to unlabeled inside drilldown dialog
    fireEvent.click(screen.getByRole('button', { name: '未標註' }))
    expect(screen.queryByText('2026-01/camB/day/b1.jpg')).not.toBeInTheDocument()
    expect(screen.getByText('2026-01/camB/day/b2.jpg')).toBeInTheDocument()

    // Click "前往標註" on b2.jpg -> promotes to workspace, updates Redux store, navigates to labeler
    fireEvent.click(screen.getByRole('button', { name: '前往標註' }))

    await waitFor(() => {
      expect(mockApi.openAnalysisDrilldownInWorkspace).toHaveBeenCalledTimes(1)
      expect(onNavigateToLabeler).toHaveBeenCalledTimes(1)
    })

    expect(store.getState().workspace.currentDir).toBe('/data/factory')
    expect(store.getState().workspace.files).toHaveLength(2)
    expect(store.getState().workspace.selectedFilePath).toBe(
      '/data/factory/2026-01/camB/day/b2.jpg'
    )
  })

  test('supports toggling multiple folder levels into a composite key and swapping axes', async () => {
    const mockApi = createMockApi()
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    const store = createAppStore({ persistLabels: () => undefined })
    render(
      <Provider store={store}>
        <ThemeProvider defaultTheme="light" storageKey="imbalance-composite-test">
          <AnalysisPage />
        </ThemeProvider>
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: '選擇資料夾' }))
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '複合鍵失衡分析' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('tab', { name: '複合鍵失衡分析' }))

    // Add Level 3 to X-axis to form composite key "第 1 層 × 第 3 層"
    const xGroup = screen.getByRole('group', { name: 'X 軸複合鍵資料夾階層' })
    const level3Btn = Array.from(xGroup.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('第 3 層')
    )
    expect(level3Btn).toBeTruthy()
    fireEvent.click(level3Btn!)

    await waitFor(() => {
      expect(screen.getByText(/第 1 層 × 第 3 層/)).toBeInTheDocument()
      expect(screen.getByText(/展開多層複合軸完整笛卡兒積/)).toBeInTheDocument()
    })

    // Swap X and Y axes
    fireEvent.click(screen.getByRole('button', { name: '交換 X 與 Y 軸' }))
    await waitFor(() => {
      expect(
        screen.getByText(/複合鍵分布熱力圖（第 2 層 × 第 1 層 × 第 3 層）/)
      ).toBeInTheDocument()
    })
  })
})
