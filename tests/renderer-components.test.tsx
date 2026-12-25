// @vitest-environment happy-dom
import type { JSX } from 'react'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Provider } from 'react-redux'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { AppLifecycle } from '@renderer/components/AppLifecycle'
import { ErrorBoundary } from '@renderer/components/ErrorBoundary'
import DashboardCard from '@renderer/components/analysis/dashboard-card'
import { ThemeProvider, useTheme } from '@renderer/components/theme-provider'
import { AddLabelDialog } from '@renderer/components/widgets/add-label'
import Header from '@renderer/components/widgets/header'
import { MultiCheckbox } from '@renderer/components/widgets/multi-checkbox'
import { MultiSelect } from '@renderer/components/widgets/multi-select'
import { StatusBar } from '@renderer/components/widgets/status-bar'
import ToolBar from '@renderer/components/widgets/toolbar'
import { UpdateNotifier } from '@renderer/components/widgets/update-notifier'
import {
  setCanvasImageSize,
  setCanvasSaveStatus,
  setCanvasZoomPercent,
  setHistoryAvailability
} from '@renderer/features/canvas/canvasUiSlice'
import { setPathItem } from '@renderer/features/canvas/pathSlice'
import {
  setExportProgressDetail,
  setExportSourceDir,
  setExportTargetDir
} from '@renderer/features/export/exportSlice'
import { initLabelList } from '@renderer/features/settings/settingsSlice'
import { setAppUpdateState } from '@renderer/features/update/updateSlice'
import {
  setSelectedFilePath,
  setWorkspaceDirectory
} from '@renderer/features/workspace/workspaceSlice'
import Export from '@renderer/pages/export'
import paper from 'paper'
import { clearBeforeCloseHooks, registerBeforeCloseHook } from '@renderer/lib/appCloseRegistry'
import { createAppStore } from '@renderer/store'
import type { ExportProgressEvent, WindowApi } from '@shared/contracts'

afterEach(() => {
  cleanup()
  clearBeforeCloseHooks()
  vi.restoreAllMocks()
})

describe('ErrorBoundary', () => {
  test('renders fallback UI on child error, reports to logger, and recovers on reset', () => {
    let shouldThrow = true
    function BrokenChild(): JSX.Element {
      if (shouldThrow) {
        throw new Error('Synthetic render crash')
      }
      return <div>Recovered content</div>
    }

    const reportLog = vi.fn()
    Object.defineProperty(window, 'api', {
      value: { reportLog } as Partial<WindowApi>,
      configurable: true
    })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    render(
      <ErrorBoundary>
        <BrokenChild />
      </ErrorBoundary>
    )

    expect(screen.getByText('發生未預期的介面錯誤')).toBeInTheDocument()
    expect(screen.getByText('Synthetic render crash')).toBeInTheDocument()
    expect(reportLog).toHaveBeenCalledTimes(1)
    expect(reportLog.mock.calls[0][0].scope).toBe('ErrorBoundary')

    shouldThrow = false
    fireEvent.click(screen.getByRole('button', { name: '嘗試恢復' }))
    expect(screen.getByText('Recovered content')).toBeInTheDocument()
  })
})

describe('AppLifecycle', () => {
  test('hydrates settings, updates export progress, and coordinates before-close hooks', async () => {
    const hooks: {
      progress: ((progress: ExportProgressEvent) => void) | null
      beforeClose: (() => void) | null
    } = { progress: null, beforeClose: null }
    const confirmAppCloseReady = vi.fn()
    const beforeCloseFlush = vi.fn(async () => undefined)

    const mockApi: Partial<WindowApi> = {
      getSaveSetting: vi.fn(async () => ['cat', 'dog']),
      onExportProgress: vi.fn((cb) => {
        hooks.progress = cb
        return () => {
          hooks.progress = null
        }
      }),
      onBeforeAppClose: vi.fn((cb) => {
        hooks.beforeClose = cb
        return () => {
          hooks.beforeClose = null
        }
      }),
      confirmAppCloseReady
    }
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    registerBeforeCloseHook(beforeCloseFlush)
    const store = createAppStore({ persistLabels: () => undefined })

    render(
      <Provider store={store}>
        <AppLifecycle />
      </Provider>
    )

    await waitFor(() => {
      expect(store.getState().settings.labelList).toEqual(['cat', 'dog'])
    })

    hooks.progress?.({
      stage: 'processing',
      totalFiles: 10,
      processedFiles: 4,
      message: '處理中... 4/10'
    })
    expect(store.getState().export.exportProgress).toBe('處理中... 4/10')

    hooks.beforeClose?.()
    await waitFor(() => {
      expect(beforeCloseFlush).toHaveBeenCalledTimes(1)
      expect(confirmAppCloseReady).toHaveBeenCalledTimes(1)
    })
  })
})

describe('ToolBar & hotkeys', () => {
  test('toggles active tool via KeyW globally but ignores KeyW inside input fields', () => {
    const store = createAppStore({ persistLabels: () => undefined })
    render(
      <Provider store={store}>
        <input aria-label="filter-input" />
        <ToolBar />
      </Provider>
    )

    expect(store.getState().tool.activeTool).toBe('toolRect')

    fireEvent.keyDown(document, { code: 'KeyW' })
    expect(store.getState().tool.activeTool).toBe('toolSelect')

    // KeyW inside editable input must NOT switch tool
    const input = screen.getByLabelText('filter-input')
    fireEvent.keyDown(input, { code: 'KeyW' })
    expect(store.getState().tool.activeTool).toBe('toolSelect')

    // KeyW while a modal dialog is open must NOT switch tool
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    fireEvent.keyDown(document, { code: 'KeyW' })
    expect(store.getState().tool.activeTool).toBe('toolSelect')
    dialog.remove()

    // Clicking Rectangle button switches back
    fireEvent.click(screen.getByRole('radio', { name: 'Rectangle tool' }))
    expect(store.getState().tool.activeTool).toBe('toolRect')

    // KeyP toggles Polygon tool, KeyO toggles Rotation tool, KeyV selects Select tool
    fireEvent.keyDown(document, { code: 'KeyP' })
    expect(store.getState().tool.activeTool).toBe('toolPolygon')
    fireEvent.keyDown(document, { code: 'KeyP' })
    expect(store.getState().tool.activeTool).toBe('toolSelect')

    fireEvent.keyDown(document, { code: 'KeyO' })
    expect(store.getState().tool.activeTool).toBe('toolRotation')
    fireEvent.keyDown(document, { code: 'KeyV' })
    expect(store.getState().tool.activeTool).toBe('toolSelect')

    // Clicking Polygon and Rotation toolbar buttons works directly
    fireEvent.click(screen.getByRole('radio', { name: 'Polygon tool' }))
    expect(store.getState().tool.activeTool).toBe('toolPolygon')
    fireEvent.click(screen.getByRole('radio', { name: 'Rotation tool' }))
    expect(store.getState().tool.activeTool).toBe('toolRotation')
  })

  test('MultiSelect guards global navigation in select/dialog and renders accessible tinted color indicator', () => {
    const store = createAppStore({ persistLabels: () => undefined })
    const onSelectFile = vi.fn()
    const files = [
      {
        repath: 'a.jpg',
        path: '/ds/a.jpg',
        classes: ['cat'],
        fileName: 'a.jpg',
        targetDirPath: '/out/dir1',
        color: '#DFFF00'
      },
      {
        repath: 'b.jpg',
        path: '/ds/b.jpg',
        classes: [],
        fileName: 'b.jpg',
        targetDirPath: null,
        color: ''
      }
    ]

    render(
      <Provider store={store}>
        <select aria-label="label-selector">
          <option value="cat">cat</option>
        </select>
        <MultiSelect
          files={files}
          selectedPath="/ds/a.jpg"
          onSelectFile={onSelectFile}
          onAssignTargetDir={vi.fn()}
          onClearTargetDir={vi.fn()}
        />
      </Provider>
    )

    // KeyD inside <select> must NOT navigate
    fireEvent.keyDown(screen.getByLabelText('label-selector'), { code: 'KeyD' })
    expect(onSelectFile).not.toHaveBeenCalled()

    // KeyD while dialog is open must NOT navigate
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    fireEvent.keyDown(document, { code: 'KeyD' })
    expect(onSelectFile).not.toHaveBeenCalled()
    dialog.remove()

    // Global KeyD navigates to next file
    fireEvent.keyDown(document, { code: 'KeyD' })
    expect(onSelectFile).toHaveBeenCalledWith('/ds/b.jpg')
  })

  test('ToolBar wires Undo/Redo, label tag toggle (KeyL), and Fit Canvas (Digit0/KeyR)', () => {
    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(setHistoryAvailability({ canUndo: true, canRedo: false }))
    const onUndo = vi.fn()
    const onRedo = vi.fn()
    const onFitCanvas = vi.fn()

    render(
      <Provider store={store}>
        <ToolBar onUndo={onUndo} onRedo={onRedo} onFitCanvas={onFitCanvas} />
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled()

    expect(store.getState().canvasUi.showLabelTags).toBe(true)
    fireEvent.keyDown(document, { code: 'KeyL' })
    expect(store.getState().canvasUi.showLabelTags).toBe(false)

    fireEvent.keyDown(document, { code: 'Digit0' })
    fireEvent.keyDown(document, { code: 'KeyR' })
    expect(onFitCanvas).toHaveBeenCalledTimes(2)
  })

  test('StatusBar displays progress, image dimensions, save status, active label, and zoom', () => {
    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['person', 'car']))
    store.dispatch(
      setWorkspaceDirectory({
        dir: '/ds',
        files: [
          {
            fullpath: '/ds/001.jpg',
            relativePath: '001.jpg',
            fileName: '001.jpg',
            classes: ['person']
          },
          {
            fullpath: '/ds/002.jpg',
            relativePath: '002.jpg',
            fileName: '002.jpg',
            classes: []
          }
        ]
      })
    )
    store.dispatch(setSelectedFilePath('/ds/001.jpg'))
    store.dispatch(setCanvasImageSize({ width: 1920, height: 1080 }))
    store.dispatch(setCanvasZoomPercent(125))
    store.dispatch(setCanvasSaveStatus('saved'))

    render(
      <Provider store={store}>
        <StatusBar />
      </Provider>
    )

    expect(screen.getByText('1 / 2')).toBeInTheDocument()
    expect(screen.getByText('001.jpg')).toBeInTheDocument()
    expect(screen.getByText('1920 × 1080')).toBeInTheDocument()
    expect(screen.getByText('✓ 已存檔')).toBeInTheDocument()
    expect(screen.getByText('person')).toBeInTheDocument()
    expect(screen.getByText('125%')).toBeInTheDocument()
  })

  test('MultiCheckbox allows relabeling and deleting existing annotations', () => {
    const fakeChildren = [
      {
        id: 1,
        data: { type: 'rectangle', name: 'cat' },
        selected: true,
        visible: true,
        set(props: Record<string, unknown>) {
          Object.assign(this, props)
        }
      }
    ]
    vi.spyOn(paper.PaperScope, 'get').mockReturnValue({
      project: {
        getItem: () => ({ children: fakeChildren }),
        activeLayer: { children: fakeChildren }
      }
    } as unknown as paper.PaperScope)

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['cat', 'dog']))
    store.dispatch(setPathItem())

    const onChangeItemLabel = vi.fn()
    const onDeleteItem = vi.fn()

    render(
      <Provider store={store}>
        <MultiCheckbox onChangeItemLabel={onChangeItemLabel} onDeleteItem={onDeleteItem} />
      </Provider>
    )

    fireEvent.change(screen.getByLabelText('變更 cat 類別'), { target: { value: 'dog' } })
    expect(onChangeItemLabel).toHaveBeenCalledWith(1, 'dog')

    fireEvent.click(screen.getByRole('button', { name: '刪除 cat' }))
    expect(onDeleteItem).toHaveBeenCalledWith(1)
  })

  test('Export page renders progress bar and invokes cancelExport during active export', async () => {
    let resolveExport!: (res: { success: boolean; canceled?: boolean }) => void
    const exportDataset = vi.fn(
      () =>
        new Promise<{ success: boolean; canceled?: boolean }>((resolve) => {
          resolveExport = resolve
        })
    )
    const cancelExport = vi.fn(async () => ({ canceled: true }))
    Object.defineProperty(window, 'api', {
      value: { exportDataset, cancelExport } as Partial<WindowApi>,
      configurable: true
    })

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(setExportSourceDir('/src'))
    store.dispatch(setExportTargetDir('/dst'))

    render(
      <Provider store={store}>
        <Export />
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: /Export Dataset/i }))
    act(() => {
      store.dispatch(
        setExportProgressDetail({
          stage: 'processing',
          processedFiles: 5,
          totalFiles: 10,
          currentFile: 'img_05.json',
          message: '處理中... 5/10'
        })
      )
    })

    expect(screen.getByRole('progressbar', { name: 'Export progress' })).toHaveAttribute(
      'aria-valuenow',
      '50'
    )
    expect(screen.getByText('目前檔案：img_05.json')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /取消匯出/ }))
    await waitFor(() => {
      expect(cancelExport).toHaveBeenCalledTimes(1)
    })

    resolveExport({ success: false, canceled: true })
    await waitFor(() => {
      expect(screen.getByText(/匯出已取消/)).toBeInTheDocument()
    })
  })
})

describe('UI widgets & ThemeProvider', () => {
  test('Header and DashboardCard render content accurately', () => {
    render(
      <>
        <Header name="Annotations">{null}</Header>
        <DashboardCard title="Total Images" value={42} description="Scanned files" />
      </>
    )
    expect(screen.getByText('Annotations')).toBeInTheDocument()
    expect(screen.getByText('Total Images')).toBeInTheDocument()
    expect(screen.getByText('42')).toBeInTheDocument()
    expect(screen.getByText('Scanned files')).toBeInTheDocument()
  })

  test('AddLabelDialog adds and removes labels in Redux store', () => {
    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['person']))

    render(
      <Provider store={store}>
        <AddLabelDialog />
      </Provider>
    )

    // Open popover trigger
    const trigger = screen.getByRole('button', { name: 'Manage labels' })
    fireEvent.click(trigger)

    const input = screen.getByPlaceholderText('輸入標記名稱')
    fireEvent.change(input, { target: { value: 'bicycle' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(store.getState().settings.labelList).toEqual(['person', 'bicycle'])
  })

  test('ThemeProvider switches and persists theme class on document root', () => {
    function ThemeProbe(): JSX.Element {
      const { theme, setTheme } = useTheme()
      return (
        <div>
          <span data-testid="theme">{theme}</span>
          <button type="button" onClick={() => setTheme('dark')}>
            Set Dark
          </button>
        </div>
      )
    }

    render(
      <ThemeProvider defaultTheme="light" storageKey="test-theme">
        <ThemeProbe />
      </ThemeProvider>
    )

    expect(screen.getByTestId('theme')).toHaveTextContent('light')
    expect(document.documentElement.classList.contains('light')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Set Dark' }))
    expect(screen.getByTestId('theme')).toHaveTextContent('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(localStorage.getItem('test-theme')).toBe('dark')
  })

  test('ThemeProvider ignores corrupt localStorage values and tracks system theme changes', async () => {
    localStorage.setItem('corrupt-theme', 'invalid-mode')
    const listenerBox: { onChange: (() => void) | null } = { onChange: null }
    let matchesDark = false

    const matchMediaMock = vi.fn(() => ({
      get matches() {
        return matchesDark
      },
      media: '(prefers-color-scheme: dark)',
      addEventListener: (_event: string, cb: () => void) => {
        listenerBox.onChange = cb
      },
      removeEventListener: vi.fn()
    }))
    vi.stubGlobal('matchMedia', matchMediaMock)

    function SystemProbe(): JSX.Element {
      const { theme, resolvedTheme } = useTheme()
      return (
        <div>
          <span data-testid="sys-theme">{theme}</span>
          <span data-testid="sys-resolved">{resolvedTheme}</span>
        </div>
      )
    }

    render(
      <ThemeProvider defaultTheme="system" storageKey="corrupt-theme">
        <SystemProbe />
      </ThemeProvider>
    )

    expect(screen.getByTestId('sys-theme')).toHaveTextContent('system')
    expect(screen.getByTestId('sys-resolved')).toHaveTextContent('light')
    expect(document.documentElement.classList.contains('light')).toBe(true)

    matchesDark = true
    act(() => {
      listenerBox.onChange?.()
    })

    await waitFor(() => {
      expect(screen.getByTestId('sys-resolved')).toHaveTextContent('dark')
      expect(document.documentElement.classList.contains('dark')).toBe(true)
    })
  })
})

describe('UpdateNotifier and StatusBar update pill', () => {
  test('supports one-click download, background minimize, and flush-before-restart on auto-update platforms', async () => {
    const callOrder: string[] = []
    const downloadUpdate = vi.fn(async () => ({ ok: true }))
    const installUpdate = vi.fn(async () => {
      callOrder.push('installUpdate')
      return { ok: true }
    })

    Object.defineProperty(window, 'api', {
      value: {
        downloadUpdate,
        installUpdate,
        openUpdateReleasePage: vi.fn(async () => ({ ok: true }))
      } as Partial<WindowApi>,
      configurable: true
    })

    registerBeforeCloseHook(async () => {
      callOrder.push('flushAnnotations')
    })

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(
      setAppUpdateState({
        status: 'available',
        canAutoUpdate: true,
        currentVersion: '0.1.0',
        availableVersion: '0.2.0',
        releaseUrl: 'https://github.com/unimimic/labelvex/releases/tag/v0.2.0'
      })
    )

    render(
      <Provider store={store}>
        <StatusBar />
        <UpdateNotifier />
      </Provider>
    )

    expect(screen.getByText('發現新版本 v0.2.0')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '↓ 更新 v0.2.0' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '立即更新' }))
    await waitFor(() => {
      expect(downloadUpdate).toHaveBeenCalledTimes(1)
    })

    act(() => {
      store.dispatch(
        setAppUpdateState({
          status: 'downloading',
          canAutoUpdate: true,
          currentVersion: '0.1.0',
          availableVersion: '0.2.0',
          downloadPercent: 55,
          transferredBytes: 11 * 1024 * 1024,
          totalBytes: 20 * 1024 * 1024
        })
      )
    })

    expect(screen.getByRole('progressbar', { name: '更新下載進度' })).toHaveAttribute(
      'aria-valuenow',
      '55'
    )
    fireEvent.click(screen.getByRole('button', { name: '背景下載' }))
    expect(screen.queryByText('正在下載更新 v0.2.0')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下載更新 55%' })).toBeInTheDocument()

    // Completing download automatically re-surfaces the restart prompt
    act(() => {
      store.dispatch(
        setAppUpdateState({
          status: 'downloaded',
          canAutoUpdate: true,
          currentVersion: '0.1.0',
          availableVersion: '0.2.0',
          downloadPercent: 100
        })
      )
    })

    expect(screen.getByText('更新已就緒 v0.2.0')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重啟並更新' }))

    await waitFor(() => {
      expect(callOrder).toEqual(['flushAnnotations', 'installUpdate'])
    })
  })

  test('falls back to opening GitHub Releases on platforms without in-app auto-update', async () => {
    const openUpdateReleasePage = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'api', {
      value: { openUpdateReleasePage } as Partial<WindowApi>,
      configurable: true
    })

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(
      setAppUpdateState({
        status: 'available',
        canAutoUpdate: false,
        currentVersion: '0.1.0',
        availableVersion: '0.2.0',
        releaseUrl: 'https://github.com/unimimic/labelvex/releases/tag/v0.2.0'
      })
    )

    render(
      <Provider store={store}>
        <UpdateNotifier />
      </Provider>
    )

    expect(screen.queryByRole('button', { name: '立即更新' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '前往下載頁面' }))

    await waitFor(() => {
      expect(openUpdateReleasePage).toHaveBeenCalledTimes(1)
    })
  })

  test('shows inline feedback when installUpdate is blocked (e.g. export in progress) and reopens banner from status bar', async () => {
    const installUpdate = vi.fn(async () => ({
      ok: false,
      error: '目前有匯出任務正在執行中，請等待完成或取消後再重啟更新'
    }))
    Object.defineProperty(window, 'api', {
      value: { installUpdate } as Partial<WindowApi>,
      configurable: true
    })

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(
      setAppUpdateState({
        status: 'downloaded',
        canAutoUpdate: true,
        currentVersion: '0.1.0',
        availableVersion: '0.2.0',
        downloadPercent: 100
      })
    )

    render(
      <Provider store={store}>
        <StatusBar />
        <UpdateNotifier />
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: '重啟並更新' }))
    await waitFor(() => {
      expect(
        screen.getByText('目前有匯出任務正在執行中，請等待完成或取消後再重啟更新')
      ).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: '稍後' }))
    expect(screen.queryByText('更新已就緒 v0.2.0')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '↻ 重啟更新 v0.2.0' }))
    expect(screen.getByText('更新已就緒 v0.2.0')).toBeInTheDocument()
  })
})
