// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import paper from 'paper'
import React, { type JSX } from 'react'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const echartsMocks = vi.hoisted(() => {
  const listeners = new Map<string, Array<(params: unknown) => void>>()
  const init = vi.fn(() => ({
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn((event: string, cb: (params: unknown) => void) => {
      const list = listeners.get(event) ?? []
      list.push(cb)
      listeners.set(event, list)
    }),
    off: vi.fn()
  }))
  const emit = (event: string, params: unknown): void => {
    for (const cb of listeners.get(event) ?? []) {
      cb(params)
    }
  }
  return { init, emit, listeners }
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

import { fitCanvas, initLayer } from '@renderer/components/canvas/paperjsUtils'
import { toolRect, toolRotation, toolSelect } from '@renderer/components/canvas/Tools'
import { ThemeProvider } from '@renderer/components/theme-provider'
import { PaperProvider } from '@renderer/context/PaperContext'
import { initLabelList } from '@renderer/features/settings/settingsSlice'
import { setFilterByRegExp, toggleFilterLabel } from '@renderer/features/workspace/workspaceSlice'
import { clearBeforeCloseHooks } from '@renderer/lib/appCloseRegistry'
import {
  clearImagePrefetchCache,
  getImageCacheStats,
  loadDecodedImage,
  pinActiveImageInCache
} from '@renderer/lib/imagePrefetchCache'
import AnalysisPage from '@renderer/pages/analysis'
import DetLabel from '@renderer/pages/DetLabel'
import { createAppStore } from '@renderer/store'
import type { WindowApi } from '@shared/contracts'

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
})

afterEach(() => {
  cleanup()
  clearBeforeCloseHooks()
  clearImagePrefetchCache()
  echartsMocks.listeners.clear()
  echartsMocks.init.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Deep audit regressions: canvas, HiDPI, prefetch, and tools', () => {
  test('#2 fitCanvas uses logical viewSize instead of Retina backing-store canvas.width/height', () => {
    const view = {
      viewSize: { width: 800, height: 600 },
      // Backing store is 2x on Retina displays
      element: { width: 1600, height: 1200 },
      zoom: 1,
      center: new paper.Point(10, 10)
    }
    const scope = {
      view,
      project: {
        getItem: () => ({ width: 800, height: 600 })
      }
    } as unknown as paper.PaperScope

    const zoom = fitCanvas(scope)
    expect(zoom).not.toBeNull()
    // Must fit 800x600 into logical 800x600 (~0.943), NOT ~1.886
    expect(zoom!).toBeCloseTo(600 / (600 * 1.06), 4)
    expect(view.zoom).toBeCloseTo(zoom!, 4)
    expect(view.center.x).toBe(0)
    expect(view.center.y).toBe(0)
  })

  test('#3 imagePrefetchCache never evicts pinned active large image and cancels cleared inflight loads', async () => {
    const pendingLoads: Array<() => void> = []

    class ControlledImage {
      decoding = ''
      naturalWidth = 6000
      naturalHeight = 5600 // ~134 MB each
      private _src = ''
      onload: (() => void) | null = null
      onerror: (() => void) | null = null

      get src(): string {
        return this._src
      }

      set src(value: string) {
        this._src = value
        if (!value) {
          return
        }
        if (value.includes('delayed')) {
          pendingLoads.push(() => this.onload?.())
        } else {
          queueMicrotask(() => this.onload?.())
        }
      }

      decode(): Promise<void> {
        return Promise.resolve()
      }
    }

    vi.stubGlobal('Image', ControlledImage)

    const activeImg = await loadDecodedImage('/ds/huge-active.png')
    pinActiveImageInCache('/ds/huge-active.png')

    const neighbor1 = await loadDecodedImage('/ds/huge-n1.png')
    const neighbor2 = await loadDecodedImage('/ds/huge-n2.png')

    // Active pinned image must remain intact (src never cleared), while unpinned neighbor1 is evicted
    expect(activeImg.src).toContain('huge-active.png')
    expect(neighbor1.src).toBe('')
    expect(neighbor2.src).toContain('huge-n2.png')

    // Start an inflight load and clear cache before it finishes -> must not re-populate decodedCache
    clearImagePrefetchCache()
    const inflightPromise = loadDecodedImage('/ds/delayed-old-workspace.png')
    clearImagePrefetchCache()
    await expect(inflightPromise).rejects.toThrow('圖片載入已取消')
    expect(pendingLoads).toHaveLength(1)
    pendingLoads[0]()
    await Promise.resolve()
    expect(getImageCacheStats().entries).toBe(0)
  })

  test('#9 & #10 tools ignore right-click and restore degenerate <1px rectangle on resize mouseup', () => {
    const scope = new paper.PaperScope()
    scope.setup(new paper.Size(800, 600))
    initLayer(scope, 'cat')

    const imageLayer = scope.project.getItem({ class: paper.Layer, name: 'image' }) as paper.Layer
    const raster = imageLayer.children[0] as paper.Raster & {
      setImage: (img: HTMLCanvasElement) => void
    }
    const backing = document.createElement('canvas')
    backing.width = 200
    backing.height = 200
    raster.setImage(backing)
    raster.position = new paper.Point(0, 0)

    const labelLayer = scope.project.getItem({ class: paper.Layer, name: 'label' }) as paper.Layer
    const onMutate = vi.fn()
    const onSync = vi.fn()

    const rectTool = toolRect(scope, onMutate, onSync)
    const rotTool = toolRotation(scope, onMutate, onSync)
    const selectTool = toolSelect(scope, onSync, onMutate)

    const rightMouse = { button: 2 } as MouseEvent
    const asToolEvent = (ev: Record<string, unknown>): paper.ToolEvent =>
      ev as unknown as paper.ToolEvent

    // Right-click drag in rectTool & rotTool must be ignored
    rectTool.onMouseDown?.(asToolEvent({ point: new paper.Point(-50, -50), event: rightMouse }))
    rectTool.onMouseDrag?.(asToolEvent({ point: new paper.Point(50, 50), event: rightMouse }))
    rectTool.onMouseUp?.(asToolEvent({ event: rightMouse }))

    rotTool.onMouseDown?.(asToolEvent({ point: new paper.Point(-50, -50), event: rightMouse }))
    rotTool.onMouseDrag?.(asToolEvent({ point: new paper.Point(50, 50), event: rightMouse }))
    rotTool.onMouseUp?.(asToolEvent({ event: rightMouse }))

    expect(labelLayer.children).toHaveLength(0)
    expect(onMutate).not.toHaveBeenCalled()

    // Draw a valid rectangle (left-click)
    rectTool.onMouseDown?.(
      asToolEvent({
        point: new paper.Point(-40, -40),
        event: { button: 0 } as MouseEvent
      })
    )
    rectTool.onMouseDrag?.(
      asToolEvent({
        point: new paper.Point(40, 40),
        event: { button: 0 } as MouseEvent
      })
    )
    rectTool.onMouseUp?.(asToolEvent({ event: { button: 0 } as MouseEvent }))
    expect(labelLayer.children).toHaveLength(1)
    expect(onMutate).toHaveBeenCalledTimes(1)

    const rectPath = labelLayer.children[0] as paper.Path
    const initialWidth = rectPath.internalBounds.width
    const initialHeight = rectPath.internalBounds.height
    expect(initialWidth).toBe(80)
    expect(initialHeight).toBe(80)

    // Right-click in selectTool does not mutate or select
    selectTool.onMouseDown?.(asToolEvent({ point: new paper.Point(0, 0), event: rightMouse }))
    selectTool.onMouseDrag?.(
      asToolEvent({
        point: new paper.Point(20, 20),
        delta: new paper.Point(20, 20),
        event: rightMouse
      })
    )
    selectTool.onMouseUp?.(asToolEvent({ event: rightMouse }))
    expect(onMutate).toHaveBeenCalledTimes(1)

    // Collapse the rectangle to 0 width by dragging corner (-40, -40) onto opposite corner (40, 40)
    selectTool.onMouseDown?.(
      asToolEvent({
        point: new paper.Point(-40, -40),
        event: { button: 0 } as MouseEvent
      })
    )
    selectTool.onMouseDrag?.(
      asToolEvent({
        point: new paper.Point(40, 40),
        delta: new paper.Point(80, 80),
        event: { button: 0 } as MouseEvent
      })
    )
    selectTool.onMouseUp?.(asToolEvent({ event: { button: 0 } as MouseEvent }))

    // Pre-drag geometry must be restored and onMutate must NOT be called again
    expect(rectPath.internalBounds.width).toBe(80)
    expect(rectPath.internalBounds.height).toBe(80)
    expect(onMutate).toHaveBeenCalledTimes(1)

    scope.project.remove()
  })

  test('#1 failed image load clears old canvas/history, blocks stale Ctrl+Z overwrite, and allows retry click', async () => {
    let failBadImage = true

    class RetryableImage {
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
          if (value.includes('bad.png') && failBadImage) {
            this.onerror?.()
            this.listeners.get('error')?.forEach((cb) => cb())
          } else {
            this.onload?.()
            this.listeners.get('load')?.forEach((cb) => cb())
          }
        })
      }

      decode(): Promise<void> {
        return Promise.resolve()
      }
    }

    vi.stubGlobal('Image', RetryableImage)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)

    const saveLabel = vi.fn(async () => ({ ok: true }))
    const mockApi = createBaseMockApi({
      openFilesDirectory: vi.fn(async () => ({
        canceled: false,
        dir: '/ws',
        files: [
          {
            fullpath: '/ws/good.png',
            relativePath: 'good.png',
            fileName: 'good.png',
            classes: ['cat']
          },
          {
            fullpath: '/ws/bad.png',
            relativePath: 'bad.png',
            fileName: 'bad.png',
            classes: []
          }
        ],
        warnings: []
      })),
      getLabel: vi.fn(async (imgPath: string) => ({
        ok: true,
        mediaUrl: `labelvex-media://local?path=${encodeURIComponent(imgPath)}`,
        hasExistingLabel: imgPath.endsWith('good.png'),
        labelData: imgPath.endsWith('good.png')
          ? {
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
              imagePath: 'good.png',
              imageData: null,
              imageWidth: 400,
              imageHeight: 300
            }
          : null
      })),
      saveLabel
    })
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['cat', 'dog']))

    render(
      <Provider store={store}>
        <PaperProvider>
          <DetLabel />
        </PaperProvider>
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open image folder' }))
    await waitFor(() => {
      expect(screen.getByText('good.png')).toBeInTheDocument()
    })

    // Load good.png and relabel cat -> dog so Undo history is populated
    fireEvent.click(screen.getByText('good.png'))
    await waitFor(() => {
      expect(store.getState().path.PathItem).toHaveLength(1)
    })
    const labelSelect = screen.getByLabelText('變更 cat 類別')
    fireEvent.change(labelSelect, { target: { value: 'dog' } })
    await waitFor(() => {
      expect(store.getState().canvasUi.canUndo).toBe(true)
    })

    // Switch to bad.png (flushes good.png first, then fails decode on bad.png)
    fireEvent.click(screen.getByText('bad.png'))
    await waitFor(() => {
      expect(screen.getByText(/載入圖片失敗/)).toBeInTheDocument()
    })
    expect(store.getState().canvasUi.canUndo).toBe(false)
    expect(store.getState().canvasUi.imageSize).toBeNull()
    expect(store.getState().path.PathItem).toHaveLength(0)

    const savesBeforeUndo = saveLabel.mock.calls.length
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    await Promise.resolve()
    expect(saveLabel.mock.calls.length).toBe(savesBeforeUndo)

    // Clicking bad.png again after the file recovers must retry and succeed
    failBadImage = false
    fireEvent.click(screen.getByText('bad.png'))
    await waitFor(() => {
      expect(store.getState().canvasUi.imageSize).toEqual({ width: 400, height: 300 })
    })
  })

  test('#6 opening files from Health Check and Imbalance Drilldown clears filterByLabels and uses canonical dir', async () => {
    const mockApi = createBaseMockApi({
      openAnalysisDirectory: vi.fn(async () => ({
        canceled: false,
        dir: '/symlink/dataset',
        summary: {
          totalImages: 2,
          allTagsCount: 1,
          allLabelsCount: 1,
          classCounts: { scratch: 1 },
          classCountsByImg: { scratch: 1 },
          yAxisData: ['camA'],
          hasLabelData: [1],
          noLabelData: [1],
          folderBuckets: [
            {
              segments: ['camA'],
              folderKey: 'camA',
              imageCount: 2,
              hasLabelCount: 1,
              noLabelCount: 1,
              objectCount: 1,
              classCounts: { scratch: 1 },
              classCountsByImg: { scratch: 1 }
            }
          ]
        },
        warnings: []
      })),
      queryAnalysisDrilldown: vi.fn(async () => ({
        ok: true,
        totalMatched: 1,
        truncated: false,
        files: [
          {
            fullpath: '/private/real/dataset/camA/a.jpg',
            relativePath: 'camA/a.jpg',
            fileName: 'a.jpg',
            classes: ['scratch']
          }
        ]
      })),
      openAnalysisDrilldownInWorkspace: vi.fn(async () => ({
        ok: true,
        dir: '/private/real/dataset',
        files: [
          {
            fullpath: '/private/real/dataset/camA/a.jpg',
            relativePath: 'camA/a.jpg',
            fileName: 'a.jpg',
            classes: ['scratch']
          }
        ]
      })),
      runAnalysisHealthCheck: vi.fn(async () => ({
        ok: true,
        scannedImages: 2,
        scannedJsonFiles: 1,
        affectedImagesCount: 1,
        errorCount: 1,
        warningCount: 0,
        infoCount: 0,
        countsByRule: { out_of_bounds: 1 },
        consistencyFindings: [],
        issues: [
          {
            id: 'qa-1',
            ruleId: 'out_of_bounds' as const,
            severity: 'error' as const,
            relativePath: 'camA/a.jpg',
            fileName: 'a.jpg',
            imageFullpath: '/private/real/dataset/camA/a.jpg',
            labelPath: '/private/real/dataset/camA/a.json',
            message: '超出邊界'
          }
        ],
        totalIssues: 1,
        truncated: false
      })),
      openAnalysisFilesInWorkspace: vi.fn(async () => ({
        ok: true,
        dir: '/private/real/dataset',
        files: [
          {
            fullpath: '/private/real/dataset/camA/a.jpg',
            relativePath: 'camA/a.jpg',
            fileName: 'a.jpg',
            classes: ['scratch']
          }
        ]
      }))
    })
    Object.defineProperty(window, 'api', { value: mockApi, configurable: true })

    const onNavigate = vi.fn()
    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(initLabelList(['scratch', 'unrelated']))
    store.dispatch(setFilterByRegExp('stale-regex'))
    store.dispatch(toggleFilterLabel({ status: true, label: 'unrelated' }))

    render(
      <Provider store={store}>
        <ThemeProvider defaultTheme="dark" storageKey="audit-filter-reset-test">
          <AnalysisPage onNavigateToLabeler={onNavigate} />
        </ThemeProvider>
      </Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: '選擇資料夾' }))
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '標註異常健檢' })).toBeInTheDocument()
    })

    // 1. Health Check -> "前往修復" clears both filterByRegExp and filterByLabels
    fireEvent.click(screen.getByRole('tab', { name: '標註異常健檢' }))
    await waitFor(() => {
      expect(screen.getByTestId('health-issue-list')).toBeInTheDocument()
    })
    fireEvent.click(
      within(screen.getByTestId('health-issue-list')).getByRole('button', { name: '前往修復' })
    )
    await waitFor(() => {
      expect(onNavigate).toHaveBeenCalledTimes(1)
    })
    expect(store.getState().workspace.filterByRegExp).toBe('')
    expect(store.getState().workspace.filterByLabels).toEqual([])
    expect(store.getState().workspace.currentDir).toBe('/private/real/dataset')

    // 2. Re-apply stale filters, then open from Imbalance Drilldown -> clears both and uses canonical res.dir
    store.dispatch(setFilterByRegExp('stale-regex-2'))
    store.dispatch(toggleFilterLabel({ status: true, label: 'unrelated' }))
    fireEvent.click(screen.getByRole('tab', { name: '複合鍵失衡分析' }))
    await waitFor(() => {
      expect(screen.getByTestId('imbalance-heatmap-chart')).toBeInTheDocument()
    })
    echartsMocks.emit('click', { value: [0, 0, 1] })
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '前往標註' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: '前往標註' }))
    await waitFor(() => {
      expect(onNavigate).toHaveBeenCalledTimes(2)
    })
    expect(store.getState().workspace.filterByRegExp).toBe('')
    expect(store.getState().workspace.filterByLabels).toEqual([])
    expect(store.getState().workspace.currentDir).toBe('/private/real/dataset')
  })
})
