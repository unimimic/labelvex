// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React, { type JSX } from 'react'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('allotment', () => {
  const AllotmentMock = ({ children }: { children: React.ReactNode }): JSX.Element => (
    <div data-testid="allotment">{children}</div>
  )
  AllotmentMock.Pane = ({ children }: { children: React.ReactNode }): JSX.Element => (
    <div>{children}</div>
  )
  return { Allotment: AllotmentMock }
})

import { AppLifecycle } from '@renderer/components/AppLifecycle'
import { FilterFilesName } from '@renderer/components/widgets/filter-files'
import { MultiSelect } from '@renderer/components/widgets/multi-select'
import { StatusBar } from '@renderer/components/widgets/status-bar'
import ToolBar from '@renderer/components/widgets/toolbar'
import { PaperProvider } from '@renderer/context/PaperContext'
import { setAutoSaveEmptyLabel } from '@renderer/features/settings/settingsSlice'
import {
  selectFilteredWorkspaceFiles,
  setWorkspaceDirectory
} from '@renderer/features/workspace/workspaceSlice'
import { clearBeforeCloseHooks } from '@renderer/lib/appCloseRegistry'
import { clearImagePrefetchCache } from '@renderer/lib/imagePrefetchCache'
import DetLabel from '@renderer/pages/DetLabel'
import { createAppStore } from '@renderer/store'
import type { WindowApi } from '@shared/contracts'

class MockCanvasImage {
  decoding = ''
  crossOrigin = ''
  width = 640
  height = 480
  naturalWidth = 640
  naturalHeight = 480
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
    openAnalysisDrilldownInWorkspace: vi.fn(async () => ({ ok: true, dir: '', files: [] })),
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
    openAnalysisFilesInWorkspace: vi.fn(async () => ({ ok: true, dir: '', files: [] })),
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
    getSaveSetting: vi.fn(async () => ['scratch']),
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
      private cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb
      }
      observe = vi.fn((target: Element) => {
        queueMicrotask(() => {
          this.cb(
            [
              {
                target,
                contentRect: {
                  width: 300,
                  height: 300,
                  top: 0,
                  left: 0,
                  bottom: 300,
                  right: 300,
                  x: 0,
                  y: 0,
                  toJSON: () => ({})
                } as DOMRectReadOnly,
                borderBoxSize: [{ inlineSize: 300, blockSize: 300 }],
                contentBoxSize: [{ inlineSize: 300, blockSize: 300 }],
                devicePixelContentBoxSize: []
              }
            ],
            this as unknown as ResizeObserver
          )
        })
      })
      disconnect = vi.fn()
      unobserve = vi.fn()
    }
  )
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(280)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(360)
  vi.stubGlobal('Image', MockCanvasImage)
  clearImagePrefetchCache()
  clearBeforeCloseHooks()
})

afterEach(() => {
  cleanup()
  clearImagePrefetchCache()
  clearBeforeCloseHooks()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Empty label UI controls and indicators', () => {
  test('AppLifecycle hydrates autoSaveEmptyLabel, and ToolBar + StatusBar toggle and persist it', async () => {
    const saveAppPreferences = vi.fn(async () => ({ ok: true }))
    const api = createBaseMockApi({
      getAppPreferences: vi.fn(async () => ({ autoSaveEmptyLabel: true })),
      saveAppPreferences
    })
    Object.defineProperty(window, 'api', { value: api, configurable: true, writable: true })

    const store = createAppStore()
    render(
      <Provider store={store}>
        <AppLifecycle />
        <ToolBar />
        <StatusBar />
      </Provider>
    )

    await waitFor(() => {
      expect(screen.getByText('自動存空標註 ON')).toBeInTheDocument()
    })
    const toolbarBtn = screen.getByRole('button', { name: 'Toggle auto-save empty label' })
    expect(toolbarBtn).toHaveAttribute('aria-pressed', 'true')
    expect(saveAppPreferences).not.toHaveBeenCalled()

    // Click StatusBar pill to turn OFF
    fireEvent.click(screen.getByText('自動存空標註 ON'))
    expect(screen.queryByText('自動存空標註 ON')).not.toBeInTheDocument()
    expect(toolbarBtn).toHaveAttribute('aria-pressed', 'false')
    expect(saveAppPreferences).toHaveBeenCalledWith({ autoSaveEmptyLabel: false })

    // Click ToolBar button to turn back ON
    fireEvent.click(toolbarBtn)
    expect(screen.getByText('自動存空標註 ON')).toBeInTheDocument()
    expect(saveAppPreferences).toHaveBeenLastCalledWith({ autoSaveEmptyLabel: true })
  })

  test('MultiSelect renders OK badge for empty-label files and notifies onReachListEnd on last item', async () => {
    const store = createAppStore({ persistLabels: vi.fn(), persistPreferences: vi.fn() })
    const onReachListEnd = vi.fn()

    render(
      <Provider store={store}>
        <MultiSelect
          files={[
            {
              path: '/data/1.jpg',
              repath: '1.jpg',
              fileName: '1.jpg',
              classes: [],
              targetDirPath: null,
              hasLabelFile: false
            },
            {
              path: '/data/2.jpg',
              repath: '2.jpg',
              fileName: '2.jpg',
              classes: [],
              targetDirPath: null,
              hasLabelFile: true
            },
            {
              path: '/data/3.jpg',
              repath: '3.jpg',
              fileName: '3.jpg',
              classes: ['scratch', 'dent'],
              targetDirPath: null,
              hasLabelFile: true
            }
          ]}
          selectedPath="/data/3.jpg"
          onSelectFile={vi.fn()}
          onAssignTargetDir={vi.fn()}
          onClearTargetDir={vi.fn()}
          onReachListEnd={onReachListEnd}
        />
      </Provider>
    )

    expect(await screen.findByText('OK')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()

    // Pressing D while on the last file calls onReachListEnd
    fireEvent.keyDown(document, { code: 'KeyD', key: 'd' })
    expect(onReachListEnd).toHaveBeenCalledTimes(1)

    // Pressing ArrowDown on listbox while on the last file also calls onReachListEnd
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' })
    expect(onReachListEnd).toHaveBeenCalledTimes(2)
  })

  test('FilterFilesName updates filterByLabelStatus in Redux store', async () => {
    const store = createAppStore({ persistLabels: vi.fn(), persistPreferences: vi.fn() })
    store.dispatch(
      setWorkspaceDirectory({
        dir: '/data',
        files: [
          {
            fullpath: '/data/unseen.jpg',
            relativePath: 'unseen.jpg',
            fileName: 'unseen.jpg',
            classes: [],
            hasLabelFile: false
          },
          {
            fullpath: '/data/ok.jpg',
            relativePath: 'ok.jpg',
            fileName: 'ok.jpg',
            classes: [],
            hasLabelFile: true
          }
        ]
      })
    )

    render(
      <Provider store={store}>
        <FilterFilesName />
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Filter files' }))
    const statusSelect = await screen.findByLabelText('Filter by label status')
    fireEvent.change(statusSelect, { target: { value: 'empty' } })

    expect(selectFilteredWorkspaceFiles(store.getState()).map((f) => f.fileName)).toEqual([
      'ok.jpg'
    ])
  })
})

describe('DetLabel Plan A (Ctrl+S) and Plan C (auto-save on leave) integration', () => {
  test('Plan A: Ctrl+S saves empty LabelMe JSON for unlabeled image even when autoSaveEmptyLabel is OFF', async () => {
    const saveLabel = vi.fn<WindowApi['saveLabel']>(async () => ({ ok: true }))
    const api = createBaseMockApi({
      getLabel: vi.fn(async () => ({
        ok: true,
        mediaUrl: 'labelvex-media://local?path=img',
        labelData: null,
        hasExistingLabel: false
      })),
      saveLabel
    })
    Object.defineProperty(window, 'api', { value: api, configurable: true, writable: true })

    const store = createAppStore({ persistLabels: vi.fn(), persistPreferences: vi.fn() })
    store.dispatch(
      setWorkspaceDirectory({
        dir: '/data',
        files: [
          {
            fullpath: '/data/normal1.jpg',
            relativePath: 'normal1.jpg',
            fileName: 'normal1.jpg',
            classes: [],
            hasLabelFile: false
          },
          {
            fullpath: '/data/normal2.jpg',
            relativePath: 'normal2.jpg',
            fileName: 'normal2.jpg',
            classes: [],
            hasLabelFile: false
          }
        ]
      })
    )

    render(
      <Provider store={store}>
        <PaperProvider>
          <DetLabel />
        </PaperProvider>
      </Provider>
    )

    fireEvent.click(await screen.findByText('normal1.jpg'))
    await waitFor(() => {
      expect(api.getLabel).toHaveBeenCalledWith('/data/normal1.jpg')
    })

    // Switching away when mode C is OFF should NOT auto-save empty JSON
    fireEvent.keyDown(document, { code: 'KeyD', key: 'd' })
    await waitFor(() => {
      expect(api.getLabel).toHaveBeenCalledWith('/data/normal2.jpg')
    })
    expect(saveLabel).not.toHaveBeenCalled()

    // Pressing Ctrl+S on normal2.jpg explicitly saves empty JSON (Plan A)
    fireEvent.keyDown(document, { key: 's', ctrlKey: true })
    await waitFor(() => {
      expect(saveLabel).toHaveBeenCalledTimes(1)
    })

    const savedPayload = saveLabel.mock.calls[0][0]
    expect(savedPayload.targetpath).toBe('/data/normal2.jpg')
    const parsed = JSON.parse(savedPayload.data)
    expect(parsed.shapes).toEqual([])
    expect(parsed.imagePath).toBe('normal2.jpg')
    expect(parsed.imageWidth).toBe(640)
    expect(parsed.imageHeight).toBe(480)

    await waitFor(() => {
      expect(screen.getByText('已存為空標註檔（正常影像）')).toBeInTheDocument()
      expect(screen.getByText('OK')).toBeInTheDocument()
    })
  })

  test('Plan C: auto-saves empty JSON on switching away and on last-image D key, while skipping existing & corrupted JSON', async () => {
    const saveLabel = vi.fn<WindowApi['saveLabel']>(async () => ({ ok: true }))
    const api = createBaseMockApi({
      getLabel: vi.fn(async (imgPath: string) => {
        if (imgPath === '/data/existing.jpg') {
          return {
            ok: true,
            mediaUrl: 'labelvex-media://local?path=existing',
            labelData: {
              version: '4.6.0',
              flags: {},
              shapes: [],
              imagePath: 'existing.jpg',
              imageData: null,
              imageWidth: 640,
              imageHeight: 480
            },
            hasExistingLabel: true
          }
        }
        if (imgPath === '/data/corrupted.jpg') {
          return {
            ok: true,
            mediaUrl: 'labelvex-media://local?path=corrupted',
            labelData: null,
            hasExistingLabel: true,
            labelError: 'JSON 解析失敗'
          }
        }
        return {
          ok: true,
          mediaUrl: 'labelvex-media://local?path=normal',
          labelData: null,
          hasExistingLabel: false
        }
      }),
      saveLabel
    })
    Object.defineProperty(window, 'api', { value: api, configurable: true, writable: true })

    const store = createAppStore({ persistLabels: vi.fn(), persistPreferences: vi.fn() })
    store.dispatch(setAutoSaveEmptyLabel(true))
    store.dispatch(
      setWorkspaceDirectory({
        dir: '/data',
        files: [
          {
            fullpath: '/data/first.jpg',
            relativePath: 'first.jpg',
            fileName: 'first.jpg',
            classes: [],
            hasLabelFile: false
          },
          {
            fullpath: '/data/existing.jpg',
            relativePath: 'existing.jpg',
            fileName: 'existing.jpg',
            classes: [],
            hasLabelFile: true
          },
          {
            fullpath: '/data/corrupted.jpg',
            relativePath: 'corrupted.jpg',
            fileName: 'corrupted.jpg',
            classes: [],
            hasLabelFile: false,
            corruptedLabel: true
          },
          {
            fullpath: '/data/last.jpg',
            relativePath: 'last.jpg',
            fileName: 'last.jpg',
            classes: [],
            hasLabelFile: false
          }
        ]
      })
    )

    render(
      <Provider store={store}>
        <PaperProvider>
          <DetLabel />
        </PaperProvider>
      </Provider>
    )

    // 1. Load first.jpg (no JSON) -> press D -> auto-saves first.jpg
    fireEvent.click(await screen.findByText('first.jpg'))
    await waitFor(() => {
      expect(api.getLabel).toHaveBeenCalledWith('/data/first.jpg')
    })

    await act(async () => {
      fireEvent.keyDown(document, { code: 'KeyD', key: 'd' })
    })
    await waitFor(() => {
      expect(saveLabel).toHaveBeenCalledTimes(1)
      expect(api.getLabel).toHaveBeenCalledWith('/data/existing.jpg')
    })
    expect(saveLabel.mock.calls[0][0].targetpath).toBe('/data/first.jpg')

    // 2. Leave existing.jpg (already has JSON) -> should NOT re-write
    await act(async () => {
      fireEvent.keyDown(document, { code: 'KeyD', key: 'd' })
    })
    await waitFor(() => {
      expect(api.getLabel).toHaveBeenCalledWith('/data/corrupted.jpg')
    })
    expect(saveLabel).toHaveBeenCalledTimes(1)

    // 3. Leave corrupted.jpg -> must NOT overwrite corrupted JSON
    await act(async () => {
      fireEvent.keyDown(document, { code: 'KeyD', key: 'd' })
    })
    await waitFor(() => {
      expect(api.getLabel).toHaveBeenCalledWith('/data/last.jpg')
    })
    expect(saveLabel).toHaveBeenCalledTimes(1)

    // 4. Press D at the last image (last.jpg) -> auto-saves last.jpg and notifies user
    await act(async () => {
      fireEvent.keyDown(document, { code: 'KeyD', key: 'd' })
    })
    await waitFor(() => {
      expect(saveLabel).toHaveBeenCalledTimes(2)
      expect(screen.getByText('已是最後一張，已自動存為空標註檔')).toBeInTheDocument()
    })
    expect(saveLabel.mock.calls[1][0].targetpath).toBe('/data/last.jpg')
  })
})
