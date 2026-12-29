// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const echartsMocks = vi.hoisted(() => ({
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() }))
}))

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: echartsMocks.init
}))

import { ThemeProvider } from '@renderer/components/theme-provider'
import {
  computeHealthScore,
  formatHealthReportCsv
} from '@renderer/features/analysis/healthReportUtils'
import { initLabelList } from '@renderer/features/settings/settingsSlice'
import AnalysisPage from '@renderer/pages/analysis'
import { createAppStore } from '@renderer/store'
import type { AnnotationHealthReport, WindowApi } from '@shared/contracts'

const SAMPLE_HEALTH_REPORT: AnnotationHealthReport = {
  ok: true,
  scannedImages: 10,
  scannedJsonFiles: 9,
  affectedImagesCount: 2,
  errorCount: 1,
  warningCount: 2,
  infoCount: 0,
  countsByRule: {
    out_of_bounds: 1,
    duplicate_overlap: 1,
    orphan_json: 1
  },
  consistencyFindings: [
    {
      kind: 'case_conflict',
      labels: ['scratch', 'Scratch'],
      message: '大小寫混用衝突：scratch(9) / Scratch(1)，建議統一為「scratch」'
    }
  ],
  issues: [
    {
      id: 'qa-1',
      ruleId: 'out_of_bounds',
      severity: 'error',
      relativePath: 'batch1/oob.jpg',
      fileName: 'oob.jpg',
      imageFullpath: '/data/qa/batch1/oob.jpg',
      labelPath: '/data/qa/batch1/oob.json',
      shapeIndex: 0,
      label: 'scratch',
      message: '第 1 個標註超出影像邊界（[-4, 10]–[100, 100]，圖檔 200×200）'
    },
    {
      id: 'qa-2',
      ruleId: 'duplicate_overlap',
      severity: 'warning',
      relativePath: 'batch1/dup.jpg',
      fileName: 'dup.jpg',
      imageFullpath: '/data/qa/batch1/dup.jpg',
      labelPath: '/data/qa/batch1/dup.json',
      shapeIndex: 1,
      label: 'dent',
      message: '同類別重複標註：框 #1 與 #2（dent）IoU 達 96%'
    },
    {
      id: 'qa-3',
      ruleId: 'orphan_json',
      severity: 'warning',
      relativePath: 'batch1/orphan.json',
      fileName: 'orphan.json',
      labelPath: '/data/qa/batch1/orphan.json',
      message: '孤兒標註檔：找不到對應同名的圖片檔案'
    }
  ],
  totalIssues: 3,
  truncated: false
}

function createMockApi(overrides?: Partial<WindowApi>): WindowApi {
  return {
    selectDirectory: vi.fn(async () => null),
    selectDirectories: vi.fn(async () => null),
    openFilesDirectory: vi.fn(async () => ({ canceled: true, dir: '', files: [], warnings: [] })),
    openAnalysisDirectory: vi.fn(async () => ({
      canceled: false,
      dir: '/data/qa',
      summary: {
        totalImages: 10,
        allTagsCount: 1,
        allLabelsCount: 2,
        classCounts: { scratch: 8, dent: 4 },
        classCountsByImg: { scratch: 6, dent: 3 },
        yAxisData: ['batch1'],
        hasLabelData: [8],
        noLabelData: [2],
        folderBuckets: [
          {
            segments: ['batch1'],
            folderKey: 'batch1',
            imageCount: 10,
            hasLabelCount: 8,
            noLabelCount: 2,
            objectCount: 12,
            classCounts: { scratch: 8, dent: 4 },
            classCountsByImg: { scratch: 6, dent: 3 }
          }
        ]
      },
      warnings: []
    })),
    queryAnalysisDrilldown: vi.fn(async () => ({
      ok: true,
      files: [],
      totalMatched: 0,
      truncated: false
    })),
    openAnalysisDrilldownInWorkspace: vi.fn(async () => ({
      ok: true,
      dir: '/data/qa',
      files: []
    })),
    runAnalysisHealthCheck: vi.fn(async () => SAMPLE_HEALTH_REPORT),
    openAnalysisFilesInWorkspace: vi.fn(async () => ({
      ok: true,
      dir: '/data/qa',
      files: [
        {
          fullpath: '/data/qa/batch1/oob.jpg',
          relativePath: 'batch1/oob.jpg',
          fileName: 'oob.jpg',
          classes: ['scratch']
        },
        {
          fullpath: '/data/qa/batch1/dup.jpg',
          relativePath: 'batch1/dup.jpg',
          fileName: 'dup.jpg',
          classes: ['dent']
        }
      ]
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
    getSaveSetting: vi.fn(async () => ['scratch', 'dent']),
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
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('healthReportUtils', () => {
  test('computeHealthScore and formatHealthReportCsv', () => {
    expect(computeHealthScore(SAMPLE_HEALTH_REPORT)).toBe(79)
    expect(
      computeHealthScore({
        ...SAMPLE_HEALTH_REPORT,
        errorCount: 0,
        warningCount: 0,
        infoCount: 0
      })
    ).toBe(100)

    const csv = formatHealthReportCsv(SAMPLE_HEALTH_REPORT.issues)
    expect(csv).toContain('嚴重度,異常類型,相對路徑,檔名,標註序號,類別,詳細說明')
    expect(csv).toContain('嚴重錯誤,座標超出邊界,batch1/oob.jpg,oob.jpg,1,scratch')
  })
})

describe('AnalysisPage Annotation Health Check UI', () => {
  test('runs health check on tab switch, filters issues, and opens affected images in labeler', async () => {
    const mockApi = createMockApi()
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    const onNavigateToLabeler = vi.fn()
    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['scratch', 'dent']))

    render(
      <Provider store={store}>
        <ThemeProvider defaultTheme="dark" storageKey="health-ui-test">
          <AnalysisPage onNavigateToLabeler={onNavigateToLabeler} />
        </ThemeProvider>
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: '選擇資料夾' }))
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '標註異常健檢' })).toBeInTheDocument()
    })

    // Switch to Health Check tab -> automatically calls runAnalysisHealthCheck
    fireEvent.click(screen.getByRole('tab', { name: '標註異常健檢' }))

    await waitFor(() => {
      expect(mockApi.runAnalysisHealthCheck).toHaveBeenCalledWith({
        dir: '/data/qa',
        options: {
          minBoxSizePx: 4,
          minBoxAreaPx: 16,
          maxAspectRatio: 15,
          duplicateIouThreshold: 0.9,
          expectedShapeType: '',
          ignoreEmptyLabelFiles: true,
          allowedLabels: ['scratch', 'dent']
        }
      })
    })

    // Verify KPI score, consistency banner, and issue rows render
    await waitFor(() => {
      expect(screen.getByText('79')).toBeInTheDocument()
      expect(screen.getByText(/大小寫混用衝突/)).toBeInTheDocument()
      expect(screen.getByTestId('health-issue-list')).toBeInTheDocument()
    })

    const issueList = screen.getByTestId('health-issue-list')
    expect(within(issueList).getByText('batch1/oob.jpg')).toBeInTheDocument()
    expect(within(issueList).getByText('batch1/dup.jpg')).toBeInTheDocument()
    expect(within(issueList).getByText('batch1/orphan.json')).toBeInTheDocument()

    // Filter by rule chip: 座標超出邊界 (1)
    fireEvent.click(screen.getByRole('button', { name: '座標超出邊界 (1)' }))
    expect(within(issueList).getByText('batch1/oob.jpg')).toBeInTheDocument()
    expect(within(issueList).queryByText('batch1/dup.jpg')).not.toBeInTheDocument()

    // Click "前往修復" -> calls openAnalysisFilesInWorkspace, updates Redux workspace, navigates to labeler
    fireEvent.click(within(issueList).getByRole('button', { name: '前往修復' }))
    await waitFor(() => {
      expect(mockApi.openAnalysisFilesInWorkspace).toHaveBeenCalledWith({
        dir: '/data/qa',
        fullpaths: ['/data/qa/batch1/oob.jpg']
      })
      expect(onNavigateToLabeler).toHaveBeenCalledTimes(1)
    })

    expect(store.getState().workspace.currentDir).toBe('/data/qa')
    expect(store.getState().workspace.selectedFilePath).toBe('/data/qa/batch1/oob.jpg')
  })

  test('shows clean healthy empty state when 0 issues are detected and supports threshold re-run', async () => {
    const runAnalysisHealthCheck = vi.fn(async () => ({
      ok: true,
      scannedImages: 10,
      scannedJsonFiles: 10,
      affectedImagesCount: 0,
      errorCount: 0,
      warningCount: 0,
      infoCount: 0,
      countsByRule: {},
      consistencyFindings: [],
      issues: [],
      totalIssues: 0,
      truncated: false
    }))
    const mockApi = createMockApi({ runAnalysisHealthCheck })
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    const store = createAppStore({ persistLabels: () => undefined })
    render(
      <Provider store={store}>
        <ThemeProvider defaultTheme="light" storageKey="health-clean-test">
          <AnalysisPage />
        </ThemeProvider>
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: '選擇資料夾' }))
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '標註異常健檢' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('tab', { name: '標註異常健檢' }))

    await waitFor(() => {
      expect(screen.getByText('未發現任何標註異常！')).toBeInTheDocument()
      expect(screen.getByText('100')).toBeInTheDocument()
    })

    // Adjust minBoxSizePx and expectedShapeType thresholds and re-run
    fireEvent.change(screen.getByLabelText('最小框邊長 (px)'), { target: { value: '8' } })
    fireEvent.change(screen.getByLabelText('預期形狀'), { target: { value: 'rotation' } })
    fireEvent.click(screen.getByRole('button', { name: '重新健檢' }))

    await waitFor(() => {
      expect(runAnalysisHealthCheck).toHaveBeenCalledTimes(2)
      expect(runAnalysisHealthCheck).toHaveBeenLastCalledWith({
        dir: '/data/qa',
        options: expect.objectContaining({
          minBoxSizePx: 8,
          minBoxAreaPx: 64,
          expectedShapeType: 'rotation'
        })
      })
    })
  })
})
