// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React, { type JSX } from 'react'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const echartsMocks = vi.hoisted(() => {
  const setOption = vi.fn()
  const resize = vi.fn()
  const dispose = vi.fn()
  const init = vi.fn(() => ({ setOption, resize, dispose }))
  return { init, setOption, resize, dispose }
})

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: echartsMocks.init
}))

vi.mock('allotment', () => {
  const AllotmentMock = ({ children }: { children: React.ReactNode }): JSX.Element => (
    <div data-testid="allotment">{children}</div>
  )
  AllotmentMock.Pane = ({ children }: { children: React.ReactNode }): JSX.Element => (
    <div>{children}</div>
  )
  return { Allotment: AllotmentMock }
})

import App from '@renderer/App'
import { HBar } from '@renderer/components/analysis/h-bar'
import { ModeToggle } from '@renderer/components/mode-toggle'
import { ThemeProvider, useTheme } from '@renderer/components/theme-provider'
import { TooltipProvider } from '@renderer/components/ui/tooltip'
import { ChangeLabel } from '@renderer/components/widgets/change-label'
import { FilterFilesName } from '@renderer/components/widgets/filter-files'
import { MultiRadio } from '@renderer/components/widgets/multi-radio'
import { PaperProvider } from '@renderer/context/PaperContext'
import { initLabelList } from '@renderer/features/settings/settingsSlice'
import {
  addTargetDirs,
  assignFileTargetDir,
  selectFilteredWorkspaceFiles,
  setWorkspaceDirectory
} from '@renderer/features/workspace/workspaceSlice'
import { formatTransferNotice } from '@renderer/hooks/useFileTransfer'
import { clearBeforeCloseHooks } from '@renderer/lib/appCloseRegistry'
import { clearImagePrefetchCache } from '@renderer/lib/imagePrefetchCache'
import AnalysisPage from '@renderer/pages/analysis'
import DetLabel from '@renderer/pages/DetLabel'
import { createAppStore } from '@renderer/store'
import type { WindowApi } from '@shared/contracts'

class MockCanvasImage {
  decoding = ''
  crossOrigin = ''
  width = 400
  height = 300
  naturalWidth = 400
  naturalHeight = 300
  complete = true
  private _src = ''
  private listeners = new Map<string, Set<() => void>>()
  onload: (() => void) | null = null
  onerror: (() => void) | null = null

  addEventListener(event: string, cb: () => void): void {
    const set = this.listeners.get(event) ?? new Set<() => void>()
    set.add(cb)
    this.listeners.set(event, set)
  }

  removeEventListener(event: string, cb: () => void): void {
    this.listeners.get(event)?.delete(cb)
  }

  get src(): string {
    return this._src
  }

  set src(value: string) {
    this._src = value
    if (!value) {
      return
    }
    queueMicrotask(() => {
      this.onload?.()
      this.listeners.get('load')?.forEach((cb) => cb())
    })
  }

  decode(): Promise<void> {
    return Promise.resolve()
  }
}

function createBaseMockApi(overrides?: Partial<WindowApi>): WindowApi {
  return {
    selectDirectory: vi.fn(async () => null),
    selectDirectories: vi.fn(async () => null),
    openFilesDirectory: vi.fn(async () => ({ canceled: true, dir: '', files: [], warnings: [] })),
    openAnalysisDirectory: vi.fn(async () => ({ canceled: true, dir: '', warnings: [] })),
    queryAnalysisDrilldown: vi.fn(async () => ({
      ok: true,
      files: [],
      totalMatched: 0,
      truncated: false
    })),
    openAnalysisDrilldownInWorkspace: vi.fn(async () => ({
      ok: true,
      dir: '',
      files: []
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
    getLabel: vi.fn(async () => ({
      ok: true,
      mediaUrl: 'labelvex-media://local?path=test',
      labelData: null,
      hasExistingLabel: false
    })),
    saveLabel: vi.fn(async () => ({ ok: true })),
    copyImg: vi.fn(async () => ({
      summary: { succeeded: 0, skipped: 0, conflicts: [], failed: [] }
    })),
    moveImg: vi.fn(async () => ({
      summary: { succeeded: 0, skipped: 0, conflicts: [], failed: [], movedSrcPaths: [] },
      movedSrcPaths: []
    })),
    getSaveSetting: vi.fn(async () => ['cat', 'dog']),
    saveSetting: vi.fn(async () => ({ ok: true })),
    getAppPreferences: vi.fn(async () => ({ autoSaveEmptyLabel: false })),
    saveAppPreferences: vi.fn(async () => ({ ok: true })),
    exportDataset: vi.fn(async () => ({ success: true, processedFiles: 0 })),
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
  clearBeforeCloseHooks()
  clearImagePrefetchCache()
  echartsMocks.init.mockClear()
  echartsMocks.setOption.mockClear()
  echartsMocks.resize.mockClear()
  echartsMocks.dispose.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('selectFilteredWorkspaceFiles zero-copy & formatTransferNotice', () => {
  test('selectFilteredWorkspaceFiles returns exact original array reference when unfiltered', () => {
    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(
      setWorkspaceDirectory({
        dir: '/ds',
        files: [
          { fullpath: '/ds/1.jpg', relativePath: '1.jpg', fileName: '1.jpg', classes: ['cat'] },
          { fullpath: '/ds/2.jpg', relativePath: '2.jpg', fileName: '2.jpg', classes: ['dog'] }
        ]
      })
    )
    const state = store.getState()
    expect(selectFilteredWorkspaceFiles(state)).toBe(state.workspace.files)
  })

  test('formatTransferNotice formats succeeded, skipped, conflicts, and failures', () => {
    const text = formatTransferNotice('移動', {
      succeeded: 3,
      skipped: 1,
      conflicts: ['/out/dup.jpg'],
      failed: [{ src: '/src/bad.jpg', error: 'EACCES' }]
    })
    expect(text).toContain('移動完成：成功 3 筆')
    expect(text).toContain('跳過（同目錄）1 筆')
    expect(text).toContain('同名衝突跳過 1 筆')
    expect(text).toContain('失敗 1 筆（EACCES）')
  })
})

describe('AnalysisPage & HBar', () => {
  test('AnalysisPage loads dataset summary, renders KPI cards, warnings, and HBar with theme sync', async () => {
    const mockApi = createBaseMockApi({
      openAnalysisDirectory: vi.fn(async () => ({
        canceled: false,
        dir: '/data/set1',
        summary: {
          totalImages: 12,
          allTagsCount: 2,
          allLabelsCount: 2,
          classCounts: { cat: 8, dog: 4 },
          classCountsByImg: { cat: 6, dog: 3 },
          yAxisData: ['batch_1', 'batch_2'],
          hasLabelData: [5, 4],
          noLabelData: [1, 2]
        },
        warnings: ['bad.json: broken']
      }))
    })
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    const store = createAppStore({ persistLabels: () => undefined })
    render(
      <Provider store={store}>
        <ThemeProvider defaultTheme="dark" storageKey="analysis-test-theme">
          <AnalysisPage />
        </ThemeProvider>
      </Provider>
    )

    expect(screen.getByText('Dataset Analysis')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '選擇資料夾' }))

    await waitFor(() => {
      expect(screen.getByText('Total Data Count')).toBeInTheDocument()
    })
    expect(screen.getByText('12')).toBeInTheDocument()
    expect(screen.getByText('/data/set1')).toBeInTheDocument()
    expect(screen.getByText(/bad\.json/)).toBeInTheDocument()
    expect(echartsMocks.init).toHaveBeenCalledTimes(1)
    expect(echartsMocks.setOption).toHaveBeenCalled()
  })

  test('HBar shows empty message when yAxisData is empty and updates option on theme change', () => {
    function ThemeToggleHarness(): JSX.Element {
      const { setTheme } = useTheme()
      return (
        <>
          <button type="button" onClick={() => setTheme('light')}>
            To Light
          </button>
          <HBar yAxisData={['tagA']} hasLabelData={[3]} noLabelData={[1]} />
        </>
      )
    }

    const { rerender, unmount } = render(
      <ThemeProvider defaultTheme="dark" storageKey="hbar-theme-test">
        <HBar yAxisData={[]} hasLabelData={[]} noLabelData={[]} />
      </ThemeProvider>
    )
    expect(screen.getByText(/目前沒有子目錄標籤資料/)).toBeInTheDocument()

    rerender(
      <ThemeProvider defaultTheme="dark" storageKey="hbar-theme-test">
        <ThemeToggleHarness />
      </ThemeProvider>
    )
    expect(echartsMocks.init).toHaveBeenCalledTimes(1)
    const darkOption = echartsMocks.setOption.mock.calls[0][0] as {
      textStyle: { color: string }
    }
    expect(darkOption.textStyle.color).toBe('#e5e7eb')

    fireEvent.click(screen.getByRole('button', { name: 'To Light' }))
    const lastOption = echartsMocks.setOption.mock.calls.at(-1)?.[0] as {
      textStyle: { color: string }
    }
    expect(lastOption.textStyle.color).toBe('#1f2937')

    unmount()
    expect(echartsMocks.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('Widgets: FilterFilesName, ChangeLabel, MultiRadio, ModeToggle', () => {
  test('FilterFilesName debounces regexp input and toggles label filter', async () => {
    vi.useFakeTimers()
    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['cat', 'dog']))

    render(
      <Provider store={store}>
        <FilterFilesName />
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Filter files' }))
    const regInput = screen.getByLabelText('RegExp')
    fireEvent.change(regInput, { target: { value: 'cam_01' } })

    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(store.getState().workspace.filterByRegExp).toBe('cam_01')

    fireEvent.click(screen.getByRole('button', { name: 'filter label' }))
    fireEvent.click(screen.getByLabelText('cat'))
    expect(store.getState().workspace.filterByLabels).toEqual(['cat'])

    vi.useRealTimers()
  })

  test('MultiRadio, ChangeLabel, and ModeToggle render and trigger actions', () => {
    const onSelectPath = vi.fn()
    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['person', 'car']))

    render(
      <Provider store={store}>
        <ThemeProvider defaultTheme="dark" storageKey="mode-toggle-test">
          <ChangeLabel />
          <MultiRadio
            folders={[{ path: '/out/a', color: '#38BDF8' }]}
            selectedPath=""
            onSelectPath={onSelectPath}
          />
          <ModeToggle />
        </ThemeProvider>
      </Provider>
    )

    expect(screen.getByText('person')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('/out/a'))
    expect(onSelectPath).toHaveBeenCalledWith('/out/a')
    expect(screen.getByRole('button', { name: 'Toggle theme' })).toBeInTheDocument()
  })
})

describe('DetLabel integration flow & App shell', () => {
  test('DetLabel opens folder, loads image, relabels, undoes/redoes, saves, and runs transfer dialog', async () => {
    vi.stubGlobal('Image', MockCanvasImage)

    const saveLabel = vi.fn(async () => ({ ok: true }))
    const copyImg = vi.fn(async () => ({
      summary: { succeeded: 1, skipped: 0, conflicts: [], failed: [] }
    }))
    const mockApi = createBaseMockApi({
      openFilesDirectory: vi.fn(async () => ({
        canceled: false,
        dir: '/ws',
        files: [
          {
            fullpath: '/ws/frame1.png',
            relativePath: 'frame1.png',
            fileName: 'frame1.png',
            classes: ['cat']
          }
        ],
        warnings: []
      })),
      selectDirectories: vi.fn(async () => ['/out/dir1']),
      getLabel: vi.fn(async () => ({
        ok: true,
        mediaUrl: 'labelvex-media://local?path=%2Fws%2Fframe1.png',
        hasExistingLabel: true,
        labelData: {
          version: '4.6.0',
          flags: {},
          shapes: [
            {
              label: 'cat',
              points: [
                [10, 10],
                [110, 110]
              ],
              group_id: null,
              shape_type: 'rectangle',
              flags: {}
            }
          ],
          imagePath: 'frame1.png',
          imageData: null,
          imageWidth: 400,
          imageHeight: 300
        }
      })),
      saveLabel,
      copyImg
    })
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['cat', 'dog']))

    render(
      <PaperProvider>
        <Provider store={store}>
          <ThemeProvider defaultTheme="dark" storageKey="detlabel-test-theme">
            <TooltipProvider>
              <DetLabel />
            </TooltipProvider>
          </ThemeProvider>
        </Provider>
      </PaperProvider>
    )

    // Open image folder
    fireEvent.click(screen.getByRole('button', { name: 'Open image folder' }))
    await waitFor(() => {
      expect(store.getState().workspace.files).toHaveLength(1)
    })

    // Add target folder and assign file
    fireEvent.click(screen.getByRole('button', { name: 'Add target folder' }))
    await waitFor(() => {
      expect(store.getState().workspace.targetDirs).toHaveLength(1)
    })

    // Select file via global KeyD shortcut to trigger image + label load
    fireEvent.keyDown(document, { code: 'KeyD' })
    await waitFor(() => {
      expect(mockApi.getLabel).toHaveBeenCalledWith('/ws/frame1.png')
      expect(store.getState().path.PathItem).toHaveLength(1)
    })

    // Relabel existing annotation -> updates Paper.js, Redux, and Undo availability
    fireEvent.change(screen.getByLabelText('變更 cat 類別'), { target: { value: 'dog' } })
    expect(store.getState().path.PathItem[0].name).toBe('dog')
    expect(store.getState().canvasUi.canUndo).toBe(true)

    // Undo via Ctrl+Z -> restores 'cat'
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    expect(store.getState().path.PathItem[0].name).toBe('cat')
    expect(store.getState().canvasUi.canRedo).toBe(true)

    // Redo via Ctrl+Shift+Z -> restores 'dog'
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true, shiftKey: true })
    expect(store.getState().path.PathItem[0].name).toBe('dog')

    // Manual Ctrl+S save
    fireEvent.keyDown(document, { key: 's', ctrlKey: true })
    await waitFor(() => {
      expect(saveLabel).toHaveBeenCalledTimes(1)
    })

    // Request copy with assigned target dir -> confirm dialog -> invokes copyImg
    act(() => {
      store.dispatch(addTargetDirs(['/out/dir1']))
      store.dispatch(
        assignFileTargetDir({ filePath: '/ws/frame1.png', targetDirPath: '/out/dir1' })
      )
    })
    fireEvent.click(screen.getByRole('button', { name: 'Copy marked files' }))
    expect(screen.getByText('確認複製檔案')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '確定複製' }))
    await waitFor(() => {
      expect(copyImg).toHaveBeenCalledTimes(1)
    })
  })

  test('App renders shell, window controls on non-Mac, status bar, and lazy routes', async () => {
    const mockApi = createBaseMockApi()
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0)')

    const store = createAppStore({ persistLabels: () => undefined })
    render(
      <PaperProvider>
        <Provider store={store}>
          <ThemeProvider defaultTheme="dark" storageKey="app-shell-test">
            <TooltipProvider>
              <App />
            </TooltipProvider>
          </ThemeProvider>
        </Provider>
      </PaperProvider>
    )

    expect(screen.getByText('LabelVex')).toBeInTheDocument()
    expect(screen.getByLabelText('Application status bar')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Minimize window' }))
    fireEvent.click(screen.getByRole('button', { name: 'Maximize window' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close window' }))
    expect(mockApi.minimizeWindow).toHaveBeenCalledTimes(1)
    expect(mockApi.maximizeWindow).toHaveBeenCalledTimes(1)
    expect(mockApi.closeWindow).toHaveBeenCalledTimes(1)
  })
})
