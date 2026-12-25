// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import paper from 'paper'

import {
  buildMediaUrl,
  clearImagePrefetchCache,
  evictImagesFromCache,
  getImageCacheStats,
  loadDecodedImage,
  MAX_CACHE_BYTES,
  prefetchAdjacentImages
} from '@renderer/lib/imagePrefetchCache'
import { computeProportionalZoom, normalizeWheelDeltaY } from '@renderer/components/canvas/canvas'
import { logRendererEvent } from '@renderer/lib/logger'
import { cn } from '@renderer/lib/utils'
import {
  clearPathItems,
  setPathItem,
  setSelected,
  setToggleVisible,
  setVisible
} from '@renderer/features/canvas/pathSlice'
import { setActiveTool } from '@renderer/features/canvas/toolSlice'
import {
  canRedoHistory,
  canUndoHistory,
  createAnnotationHistory,
  pushHistorySnapshot,
  redoHistory,
  undoHistory
} from '@renderer/components/canvas/annotationHistory'
import { readJsonLabel, serializeLabelDocument } from '@renderer/components/canvas/fsModule'
import {
  applyLabelStyleToRect,
  changeZoom,
  clearCrosshair,
  fitCanvas,
  initLayer,
  syncCanvasOverlay,
  updateCrosshair
} from '@renderer/components/canvas/paperjsUtils'
import { toolPolygon, toolRect, toolRotation, toolSelect } from '@renderer/components/canvas/Tools'
import {
  buildRotatedBoxCorners,
  computeAngleFromRotationHandle,
  computePolygonArea,
  decomposeRotatedBox,
  fitRotatedBoxInBounds,
  getRotationHandleGeometry,
  resizeRotatedBoxCorner
} from '@renderer/components/canvas/shapeGeometry'
import { getLabelColor, hexToRgba } from '@renderer/lib/labelColors'
import { createAppStore } from '@renderer/store'

describe('imagePrefetchCache', () => {
  const OriginalImage = globalThis.Image

  class MockImage {
    decoding = ''
    naturalWidth = 100
    naturalHeight = 100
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
      if (value.includes('huge-')) {
        // ~128 MB RGBA bitmap (6000 x 5600 x 4 ≈ 134 MB)
        this.naturalWidth = 6000
        this.naturalHeight = 5600
      } else {
        this.naturalWidth = 100
        this.naturalHeight = 100
      }
      queueMicrotask(() => {
        if (value.includes('broken')) {
          this.onerror?.()
        } else {
          this.onload?.()
        }
      })
    }

    decode(): Promise<void> {
      return Promise.resolve()
    }
  }

  beforeEach(() => {
    clearImagePrefetchCache()
    vi.stubGlobal('Image', MockImage)
  })

  afterEach(() => {
    clearImagePrefetchCache()
    vi.stubGlobal('Image', OriginalImage)
    vi.useRealTimers()
  })

  test('buildMediaUrl encodes special characters', () => {
    expect(buildMediaUrl('/data/my photo #1.png')).toBe(
      'labelvex-media://local?path=%2Fdata%2Fmy%20photo%20%231.png'
    )
  })

  test('deduplicates inflight loads, serves LRU cache hits, evicts beyond 8, and rejects broken images', async () => {
    const [imgA, imgB] = await Promise.all([
      loadDecodedImage('/ds/1.png'),
      loadDecodedImage('/ds/1.png')
    ])
    expect(imgA).toBe(imgB)

    const cachedHit = await loadDecodedImage('/ds/1.png')
    expect(cachedHit).toBe(imgA)

    // Load 9 distinct entries to trigger LRU eviction of oldest
    const oldest = await loadDecodedImage('/ds/evict-me.png')
    for (let i = 2; i <= 10; i++) {
      await loadDecodedImage(`/ds/${i}.png`)
    }
    expect(oldest.src).toBe('')

    await expect(loadDecodedImage('/ds/broken.png')).rejects.toThrow('圖片解碼失敗')
  })

  test('prefetchAdjacentImages schedules neighbor preloads without crashing', async () => {
    vi.useFakeTimers()
    const files = [{ path: '/ds/a.png' }, { path: '/ds/b.png' }, { path: '/ds/c.png' }]
    prefetchAdjacentImages(files, '/ds/b.png')
    vi.advanceTimersByTime(300)
    await Promise.resolve()
    clearImagePrefetchCache()
  })

  test('evictImagesFromCache and clearImagePrefetchCache(preservePath) keep active canvas image intact', async () => {
    const activeImg = await loadDecodedImage('/ds/active.png')
    const movedImg = await loadDecodedImage('/ds/moved.png')
    const otherImg = await loadDecodedImage('/ds/other.png')

    evictImagesFromCache(['/ds/moved.png'])
    expect(movedImg.src).toBe('')
    expect(activeImg.src).toContain('active.png')
    expect(otherImg.src).toContain('other.png')

    clearImagePrefetchCache('/ds/active.png')
    expect(otherImg.src).toBe('')
    expect(activeImg.src).toContain('active.png')
    expect(await loadDecodedImage('/ds/active.png')).toBe(activeImg)
  })

  test('evicts oldest entries when estimated RGBA memory exceeds MAX_CACHE_BYTES', async () => {
    const huge1 = await loadDecodedImage('/ds/huge-1.png')
    const huge2 = await loadDecodedImage('/ds/huge-2.png')
    const huge3 = await loadDecodedImage('/ds/huge-3.png')

    // 3 * ~134 MB exceeds 256 MB budget -> huge1 (and huge2 if needed) evicted while huge3 stays
    expect(huge1.src).toBe('')
    expect(huge3.src).toContain('huge-3.png')
    expect(getImageCacheStats().estimatedBytes).toBeLessThanOrEqual(MAX_CACHE_BYTES)
    expect(huge2).toBeDefined()
  })
})

describe('Renderer utilities & logger', () => {
  test('cn merges Tailwind classes cleanly', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4')
  })

  test('logRendererEvent forwards to window.api.reportLog when available and falls back to console', () => {
    const reportLog = vi.fn()
    vi.stubGlobal('window', { api: { reportLog } })
    logRendererEvent('error', 'UnitTest', 'failed', new Error('boom'))
    expect(reportLog).toHaveBeenCalledTimes(1)
    expect(reportLog.mock.calls[0][0].scope).toBe('UnitTest')
    expect(reportLog.mock.calls[0][0].detail).toContain('boom')

    vi.stubGlobal('window', {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    logRendererEvent('error', 'UnitTest', 'fallback-err')
    logRendererEvent('warn', 'UnitTest', 'fallback-warn')
    expect(errSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy).toHaveBeenCalledTimes(1)
    vi.restoreAllMocks()
  })
})

describe('Canvas slices, paperjsUtils, and fsModule', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('pathSlice & toolSlice synchronize with PaperScope label layer and tools', () => {
    const activateRect = vi.fn()
    const activateSelect = vi.fn()
    const fakeChildren = [
      {
        id: 101,
        data: { type: 'rectangle', name: 'cat' },
        selected: false,
        visible: true,
        set(props: Record<string, unknown>) {
          Object.assign(this, props)
        }
      },
      {
        id: 102,
        data: { type: 'rectangle', name: 'dog' },
        selected: false,
        visible: true,
        set(props: Record<string, unknown>) {
          Object.assign(this, props)
        }
      }
    ]
    const fakeScope = {
      project: {
        getItem: vi.fn(() => ({ children: fakeChildren })),
        activeLayer: { children: fakeChildren }
      },
      tools: [
        { name: 'toolRect', activate: activateRect },
        { name: 'toolSelect', activate: activateSelect }
      ]
    }
    vi.spyOn(paper.PaperScope, 'get').mockReturnValue(fakeScope as unknown as paper.PaperScope)

    const store = createAppStore({ persistLabels: () => undefined })
    store.dispatch(setPathItem())
    expect(store.getState().path.PathItem).toHaveLength(2)

    store.dispatch(setSelected({ id: 102 }))
    expect(store.getState().path.PathItem.find((p) => p.id === 102)?.selected).toBe(true)
    expect(store.getState().path.PathItem.find((p) => p.id === 101)?.selected).toBe(false)

    store.dispatch(setVisible({ id: 101 }))
    expect(store.getState().path.PathItem.find((p) => p.id === 101)?.visible).toBe(false)

    store.dispatch(setToggleVisible())
    expect(store.getState().path.allVisible).toBe(false)
    expect(store.getState().path.PathItem.every((p) => p.visible === false)).toBe(true)

    store.dispatch(clearPathItems())
    expect(store.getState().path.PathItem).toEqual([])
    expect(store.getState().path.allVisible).toBe(true)

    store.dispatch(setActiveTool('toolSelect'))
    expect(store.getState().tool.activeTool).toBe('toolSelect')
    expect(activateSelect).toHaveBeenCalledTimes(1)

    store.dispatch(setActiveTool(''))
    expect(store.getState().tool.activeTool).toBe('toolSelect')
  })

  test('fitCanvas and changeZoom compute zoom and pan safely', () => {
    const view = {
      element: { width: 1000, height: 800 },
      zoom: 1,
      center: new paper.Point(0, 0),
      viewToProject: (pt: paper.Point) => pt
    }
    const fakeScope = {
      view,
      project: {
        getItem: () => ({ width: 500, height: 400 })
      }
    } as unknown as paper.PaperScope

    fitCanvas(fakeScope)
    expect(view.zoom).toBeGreaterThan(1)
    expect(view.center.x).toBe(0)
    expect(view.center.y).toBe(0)

    const zoomBefore = view.zoom
    changeZoom(
      {
        ctrlKey: false,
        shiftKey: false,
        deltaY: -100,
        nativeEvent: { offsetX: 100, offsetY: 100 }
      } as React.WheelEvent<HTMLCanvasElement>,
      fakeScope
    )
    expect(view.zoom).toBeGreaterThan(zoomBefore)

    const centerYBefore = view.center.y
    changeZoom(
      {
        ctrlKey: true,
        shiftKey: false,
        deltaY: 20,
        nativeEvent: { offsetX: 0, offsetY: 0 }
      } as React.WheelEvent<HTMLCanvasElement>,
      fakeScope
    )
    expect(view.center.y).toBe(centerYBefore + 10)
  })

  test('initLayer, readJsonLabel, and serializeLabelDocument round-trip Paper.js rectangles with zero drift', () => {
    const scope = new paper.PaperScope()
    scope.setup(new paper.Size(800, 600))
    initLayer(scope, 'cat')

    const labelLayer = scope.project.getItem({
      class: paper.Layer,
      name: 'label'
    }) as paper.Layer
    expect(labelLayer).toBeTruthy()
    expect(labelLayer.data.labelName).toBe('cat')

    const fakeRaster = {
      width: 400,
      height: 300,
      internalBounds: new paper.Rectangle(-200, -150, 400, 300)
    } as unknown as paper.Raster

    const ctx = readJsonLabel(
      {
        version: '5.0.0',
        flags: {},
        shapes: [
          {
            label: 'cat',
            points: [
              [10, 20],
              [110, 120]
            ],
            group_id: null,
            shape_type: 'rectangle',
            flags: {}
          }
        ],
        imagePath: 'cat.png',
        imageData: null,
        imageWidth: 400,
        imageHeight: 300
      },
      fakeRaster,
      labelLayer
    )

    expect(labelLayer.children).toHaveLength(1)

    const serialized = serializeLabelDocument(labelLayer.children, '/data/cat.png', fakeRaster, ctx)
    expect(serialized).not.toBeNull()
    expect(serialized?.classes).toEqual(['cat'])
    expect(serialized?.totalShapes).toBe(1)

    const parsed = JSON.parse(serialized!.jsonText)
    expect(parsed.imagePath).toBe('cat.png')
    expect(parsed.shapes[0].points).toEqual([
      [10, 20],
      [110, 120]
    ])

    scope.project.remove()
  })

  test('toolRect and toolSelect clamp bounds, prevent ghost paths, and guard delete shortcut', () => {
    const scope = new paper.PaperScope()
    scope.setup(new paper.Size(800, 600))
    initLayer(scope, 'person')

    const imageLayer = scope.project.getItem({ class: paper.Layer, name: 'image' }) as paper.Layer
    const raster = imageLayer.children[0] as paper.Raster & {
      setImage: (img: HTMLCanvasElement) => void
    }
    const backingCanvas = document.createElement('canvas')
    backingCanvas.width = 200
    backingCanvas.height = 200
    raster.setImage(backingCanvas)
    raster.position = new paper.Point(0, 0)
    expect(raster.width).toBe(200)
    expect(raster.height).toBe(200)

    const labelLayer = scope.project.getItem({ class: paper.Layer, name: 'label' }) as paper.Layer
    const onMutate = vi.fn()
    const onSync = vi.fn()

    const rectTool = toolRect(scope, onMutate, onSync)
    const selectTool = toolSelect(scope, onSync, onMutate)

    // Tiny accidental click does not create a box
    rectTool.onMouseDown?.({ point: new paper.Point(0, 0) } as paper.ToolEvent)
    rectTool.onMouseDrag?.({ point: new paper.Point(1, 1) } as paper.ToolEvent)
    rectTool.onMouseUp?.({} as paper.ToolEvent)
    expect(labelLayer.children).toHaveLength(0)

    // Draw rectangle and drag past raster edge -> clamped, zero ghost rectangles
    rectTool.onMouseDown?.({ point: new paper.Point(-50, -50) } as paper.ToolEvent)
    rectTool.onMouseDrag?.({ point: new paper.Point(40, 40) } as paper.ToolEvent)
    rectTool.onMouseDrag?.({ point: new paper.Point(999, 999) } as paper.ToolEvent)
    rectTool.onMouseUp?.({} as paper.ToolEvent)
    expect(labelLayer.children).toHaveLength(1)
    expect(onSync).toHaveBeenCalledTimes(1)
    expect(onMutate).toHaveBeenCalledTimes(1)

    const drawn = labelLayer.children[0] as paper.Path
    expect(drawn.internalBounds.right).toBeLessThanOrEqual(raster.internalBounds.right)
    expect(drawn.internalBounds.bottom).toBeLessThanOrEqual(raster.internalBounds.bottom)

    // Pressing 'f' with NO selection must never wipe the layer
    drawn.selected = false
    selectTool.onKeyDown?.({ key: 'f' } as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(1)

    // Pressing 'f' while focused in an <input> must do nothing
    drawn.selected = true
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    selectTool.onKeyDown?.({ key: 'f' } as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(1)
    input.blur()
    input.remove()

    // Pressing Cmd/Ctrl+F or pressing 'f' while a modal dialog is open must NOT delete the box
    selectTool.onKeyDown?.({
      key: 'f',
      modifiers: { meta: true }
    } as unknown as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(1)

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)
    selectTool.onKeyDown?.({ key: 'f' } as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(1)
    dialog.remove()

    // Pressing 'f' with selection deletes only the selected item and notifies onMutate
    selectTool.onKeyDown?.({ key: 'f' } as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(0)
    expect(onMutate).toHaveBeenCalledTimes(2)

    scope.project.remove()
  })

  test('normalizeWheelDeltaY and computeProportionalZoom provide smooth trackpad/pinch zoom with clamping', () => {
    expect(normalizeWheelDeltaY(3, 1)).toBe(96)
    expect(normalizeWheelDeltaY(1, 2)).toBe(400)
    expect(normalizeWheelDeltaY(4, 0)).toBe(4)

    // Tiny trackpad scroll should zoom smoothly (<2%), not jump 20%
    const tinyZoom = computeProportionalZoom(1, -4, false)
    expect(tinyZoom).toBeGreaterThan(1)
    expect(tinyZoom).toBeLessThan(1.02)

    // Standard mouse wheel notch (~100px) zooms close to ~1.2x
    const mouseZoom = computeProportionalZoom(1, -100, false)
    expect(mouseZoom).toBeGreaterThan(1.15)
    expect(mouseZoom).toBeLessThan(1.25)

    // Pinch gesture (ctrlKey) zooms proportionally
    const pinchZoom = computeProportionalZoom(1, -10, true)
    expect(pinchZoom).toBeGreaterThan(1.08)
    expect(pinchZoom).toBeLessThan(1.15)

    // Clamps safely to bounds
    expect(computeProportionalZoom(10, -250, true)).toBeLessThanOrEqual(10)
    expect(computeProportionalZoom(0.02, 250, true)).toBeGreaterThanOrEqual(0.02)
  })

  test('annotationHistory supports immutable push, dedup, cap, undo, and redo', () => {
    const rectA = {
      label: 'cat',
      x1: 10,
      y1: 20,
      x2: 100,
      y2: 120,
      group_id: null,
      flags: {},
      extra: {}
    }
    const rectB = { ...rectA, label: 'dog', x2: 140 }

    let history = createAnnotationHistory([rectA])
    expect(canUndoHistory(history)).toBe(false)
    expect(canRedoHistory(history)).toBe(false)

    // Identical snapshot is ignored
    const same = pushHistorySnapshot(history, [{ ...rectA }])
    expect(same).toBe(history)

    history = pushHistorySnapshot(history, [rectA, rectB], 2)
    expect(canUndoHistory(history)).toBe(true)
    expect(history.present).toHaveLength(2)

    history = undoHistory(history)
    expect(history.present).toHaveLength(1)
    expect(canRedoHistory(history)).toBe(true)

    history = redoHistory(history)
    expect(history.present).toHaveLength(2)
    expect(canRedoHistory(history)).toBe(false)

    // Pushing after undo clears future and caps past length
    history = undoHistory(history)
    history = pushHistorySnapshot(history, [rectB], 2)
    expect(canRedoHistory(history)).toBe(false)
    history = pushHistorySnapshot(history, [], 2)
    history = pushHistorySnapshot(history, [rectA], 2)
    expect(history.past).toHaveLength(2)
  })

  test('labelColors, overlay tags, crosshair guides, space-panning, and Delete key work cleanly', () => {
    expect(getLabelColor('person')).toBe(getLabelColor('person'))
    expect(getLabelColor('')).toMatch(/^#[0-9A-F]{6}$/i)
    expect(hexToRgba('#38BDF8', 0.2)).toBe('rgba(56, 189, 248, 0.2)')

    const scope = new paper.PaperScope()
    scope.setup(new paper.Size(800, 600))
    initLayer(scope, 'cat')

    const imageLayer = scope.project.getItem({ class: paper.Layer, name: 'image' }) as paper.Layer
    const raster = imageLayer.children[0] as paper.Raster & {
      setImage: (img: HTMLCanvasElement) => void
    }
    const backingCanvas = document.createElement('canvas')
    backingCanvas.width = 200
    backingCanvas.height = 200
    raster.setImage(backingCanvas)
    raster.position = new paper.Point(0, 0)

    const labelLayer = scope.project.getItem({ class: paper.Layer, name: 'label' }) as paper.Layer
    const overlayLayer = scope.project.getItem({
      class: paper.Layer,
      name: 'overlay'
    }) as paper.Layer
    const guidesLayer = scope.project.getItem({
      class: paper.Layer,
      name: 'guides'
    }) as paper.Layer

    labelLayer.activate()
    const box = new paper.Path.Rectangle(new paper.Point(-20, -20), new paper.Point(40, 40))
    box.data = { type: 'rectangle', name: 'cat', group_id: null, flags: {} }
    applyLabelStyleToRect(box, 'cat')
    expect(box.strokeScaling).toBe(false)

    syncCanvasOverlay(scope, {
      showLabelTags: true,
      preservedShapes: [
        {
          label: 'road',
          points: [
            [0, 0],
            [50, 10],
            [50, 50]
          ],
          group_id: null,
          shape_type: 'polygon',
          flags: {}
        }
      ]
    })
    expect(overlayLayer.children.length).toBe(2)

    syncCanvasOverlay(scope, { showLabelTags: false, preservedShapes: [] })
    expect(overlayLayer.children.length).toBe(0)

    updateCrosshair(scope, { x: 10, y: 10 }, { left: -100, right: 100, top: -100, bottom: 100 })
    expect(guidesLayer.children.length).toBe(2)
    expect(guidesLayer.children.every((c) => c.visible)).toBe(true)
    clearCrosshair(scope)
    expect(guidesLayer.children.every((c) => !c.visible)).toBe(true)

    // Space-panning in toolRect pans the view instead of drawing a new box
    const onMutate = vi.fn()
    let spaceDown = true
    const rectTool = toolRect(scope, onMutate, undefined, { isSpacePanning: () => spaceDown })
    const centerBefore = scope.view.center.x
    rectTool.onMouseDown?.({ point: new paper.Point(0, 0) } as paper.ToolEvent)
    rectTool.onMouseDrag?.({
      point: new paper.Point(25, 0),
      downPoint: new paper.Point(0, 0)
    } as paper.ToolEvent)
    rectTool.onMouseUp?.({} as paper.ToolEvent)
    expect(scope.view.center.x).toBe(centerBefore - 25)
    expect(labelLayer.children).toHaveLength(1)

    // Delete key in toolRect ignores focus inside [role="listbox"], otherwise deletes selected box
    spaceDown = false
    box.selected = true
    const listbox = document.createElement('div')
    listbox.setAttribute('role', 'listbox')
    listbox.tabIndex = 0
    document.body.appendChild(listbox)
    listbox.focus()
    rectTool.onKeyDown?.({ key: 'delete' } as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(1)
    listbox.blur()
    listbox.remove()

    rectTool.onKeyDown?.({ key: 'delete' } as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(0)
    expect(onMutate).toHaveBeenCalledTimes(1)

    scope.project.remove()
  })

  test('shapeGeometry handles rotated box decomposition, bounds fitting, corner resize, and handle angle', () => {
    const corners = buildRotatedBoxCorners({
      cx: 100,
      cy: 100,
      width: 60,
      height: 30,
      direction: Math.PI / 6
    })
    const decomposed = decomposeRotatedBox(corners)!
    expect(decomposed.cx).toBeCloseTo(100, 5)
    expect(decomposed.cy).toBeCloseTo(100, 5)
    expect(decomposed.width).toBeCloseTo(60, 5)
    expect(decomposed.height).toBeCloseTo(30, 5)
    expect(decomposed.direction).toBeCloseTo(Math.PI / 6, 5)

    // Resizing corner 2 preserves opposite corner 0 and maintains perpendicular edges
    const resized = resizeRotatedBoxCorner(
      corners[0],
      2,
      Math.PI / 6,
      { x: 180, y: 150 },
      { left: 0, right: 300, top: 0, bottom: 300 }
    )!
    expect(resized[0].x).toBeCloseTo(corners[0].x, 5)
    expect(resized[0].y).toBeCloseTo(corners[0].y, 5)
    const uEdge = { x: resized[1].x - resized[0].x, y: resized[1].y - resized[0].y }
    const vEdge = { x: resized[2].x - resized[1].x, y: resized[2].y - resized[1].y }
    // Dot product of perpendicular edges should be ~0
    expect(uEdge.x * vEdge.x + uEdge.y * vEdge.y).toBeCloseTo(0, 4)

    // fitRotatedBoxInBounds shifts a near-edge rotated box inward instead of shearing it
    const fitted = fitRotatedBoxInBounds(
      { cx: 5, cy: 5, width: 40, height: 20, direction: Math.PI / 4 },
      { left: 0, right: 200, top: 0, bottom: 200 }
    )
    for (const c of fitted) {
      expect(c.x).toBeGreaterThanOrEqual(-1e-6)
      expect(c.y).toBeGreaterThanOrEqual(-1e-6)
      expect(c.x).toBeLessThanOrEqual(200 + 1e-6)
      expect(c.y).toBeLessThanOrEqual(200 + 1e-6)
    }

    // Rotation handle sits outward along top edge normal and Shift snaps to 15° steps
    const handleGeom = getRotationHandleGeometry(corners, 1)!
    const computedDir = computeAngleFromRotationHandle({ x: 100, y: 100 }, handleGeom.handle, false)
    expect(computedDir).toBeCloseTo(Math.PI / 6, 4)
    const snapped = computeAngleFromRotationHandle({ x: 0, y: 0 }, { x: 10, y: -90 }, true)
    expect((snapped * 180) / Math.PI).toBeCloseTo(0, 4)
    expect(
      computePolygonArea([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 20 }
      ])
    ).toBeCloseTo(100, 5)
  })

  test('readJsonLabel and serializeLabelDocument round-trip polygon and rotation shapes with zero drift', () => {
    const scope = new paper.PaperScope()
    scope.setup(new paper.Size(800, 600))
    initLayer(scope, 'ship')

    const labelLayer = scope.project.getItem({ class: paper.Layer, name: 'label' }) as paper.Layer
    const fakeRaster = {
      width: 400,
      height: 300,
      internalBounds: new paper.Rectangle(-200, -150, 400, 300)
    } as unknown as paper.Raster

    const ctx = readJsonLabel(
      {
        version: '5.1.0',
        flags: {},
        shapes: [
          {
            label: 'zone',
            points: [
              [10, 20],
              [90, 25],
              [110, 80],
              [20, 95]
            ],
            group_id: null,
            shape_type: 'polygon',
            flags: {}
          },
          {
            label: 'ship',
            points: [
              [150, 50],
              [210, 50],
              [210, 90],
              [150, 90]
            ],
            direction: 0,
            group_id: null,
            shape_type: 'rotation',
            flags: {}
          }
        ],
        imagePath: 'harbor.png',
        imageData: null,
        imageWidth: 400,
        imageHeight: 300
      },
      fakeRaster,
      labelLayer
    )

    expect(labelLayer.children).toHaveLength(2)
    expect(labelLayer.children[0].data.type).toBe('polygon')
    expect(labelLayer.children[1].data.type).toBe('rotation')

    const serialized = serializeLabelDocument(
      labelLayer.children,
      '/data/harbor.png',
      fakeRaster,
      ctx
    )
    expect(serialized).not.toBeNull()
    expect(serialized?.classes).toEqual(['zone', 'ship'])
    expect(serialized?.totalShapes).toBe(2)

    const parsed = JSON.parse(serialized!.jsonText)
    expect(parsed.shapes[0].shape_type).toBe('polygon')
    expect(parsed.shapes[0].points).toEqual([
      [10, 20],
      [90, 25],
      [110, 80],
      [20, 95]
    ])
    expect(parsed.shapes[1].shape_type).toBe('rotation')
    expect(parsed.shapes[1].points).toEqual([
      [150, 50],
      [210, 50],
      [210, 90],
      [150, 90]
    ])
    expect(parsed.shapes[1].direction).toBe(0)

    scope.project.remove()
  })

  test('toolPolygon supports clicking vertices, Backspace undo, Escape cancel, Enter commit, and snapping close', () => {
    const scope = new paper.PaperScope()
    scope.setup(new paper.Size(800, 600))
    initLayer(scope, 'road')

    const imageLayer = scope.project.getItem({ class: paper.Layer, name: 'image' }) as paper.Layer
    const raster = imageLayer.children[0] as paper.Raster & {
      setImage: (img: HTMLCanvasElement) => void
    }
    const backingCanvas = document.createElement('canvas')
    backingCanvas.width = 200
    backingCanvas.height = 200
    raster.setImage(backingCanvas)
    raster.position = new paper.Point(0, 0)

    const labelLayer = scope.project.getItem({ class: paper.Layer, name: 'label' }) as paper.Layer
    const onMutate = vi.fn()
    const onSync = vi.fn()
    const polyTool = toolPolygon(scope, onMutate, onSync)

    // Place 2 points then Escape -> cancels draft cleanly without creating any shape
    polyTool.onMouseDown?.({ point: new paper.Point(-50, -50) } as paper.ToolEvent)
    polyTool.onMouseDown?.({ point: new paper.Point(50, -50) } as paper.ToolEvent)
    polyTool.onKeyDown?.({ key: 'escape' } as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(0)

    // Place 4 points, undo last with Backspace, add replacement, and snap close on vertex 0
    polyTool.onMouseDown?.({ point: new paper.Point(-40, -40) } as paper.ToolEvent)
    polyTool.onMouseDown?.({ point: new paper.Point(40, -40) } as paper.ToolEvent)
    polyTool.onMouseDown?.({ point: new paper.Point(40, 40) } as paper.ToolEvent)
    polyTool.onMouseDown?.({ point: new paper.Point(0, 0) } as paper.ToolEvent)
    polyTool.onKeyDown?.({ key: 'backspace' } as paper.KeyEvent)
    polyTool.onMouseDown?.({ point: new paper.Point(-40, 40) } as paper.ToolEvent)
    // Click near first vertex (-40, -40) to close
    polyTool.onMouseDown?.({ point: new paper.Point(-39, -39) } as paper.ToolEvent)

    expect(labelLayer.children).toHaveLength(1)
    const poly = labelLayer.children[0] as paper.Path
    expect(poly.data.type).toBe('polygon')
    expect(poly.data.name).toBe('road')
    expect(poly.closed).toBe(true)
    expect(poly.segments).toHaveLength(4)
    expect(onMutate).toHaveBeenCalledTimes(1)

    // Draw a triangle and finish via Enter key
    polyTool.onMouseDown?.({ point: new paper.Point(10, 10) } as paper.ToolEvent)
    polyTool.onMouseDown?.({ point: new paper.Point(80, 10) } as paper.ToolEvent)
    polyTool.onMouseDown?.({ point: new paper.Point(45, 70) } as paper.ToolEvent)
    polyTool.onKeyDown?.({ key: 'enter' } as paper.KeyEvent)
    expect(labelLayer.children).toHaveLength(2)
    expect(onMutate).toHaveBeenCalledTimes(2)

    scope.project.remove()
  })

  test('toolRotation draws, rotates via handle drag and Q/E keys, and toolSelect resizes rotated boxes', () => {
    const scope = new paper.PaperScope()
    scope.setup(new paper.Size(800, 600))
    initLayer(scope, 'car')

    const imageLayer = scope.project.getItem({ class: paper.Layer, name: 'image' }) as paper.Layer
    const raster = imageLayer.children[0] as paper.Raster & {
      setImage: (img: HTMLCanvasElement) => void
    }
    const backingCanvas = document.createElement('canvas')
    backingCanvas.width = 300
    backingCanvas.height = 300
    raster.setImage(backingCanvas)
    raster.position = new paper.Point(0, 0)

    const labelLayer = scope.project.getItem({ class: paper.Layer, name: 'label' }) as paper.Layer
    const onMutate = vi.fn()
    const onSync = vi.fn()
    const rotTool = toolRotation(scope, onMutate, onSync)
    const selectTool = toolSelect(scope, onSync, onMutate)

    // Drag to create a rotated box centered at (0, 0), 80x40
    rotTool.onMouseDown?.({ point: new paper.Point(-40, -20) } as paper.ToolEvent)
    rotTool.onMouseDrag?.({ point: new paper.Point(40, 20) } as paper.ToolEvent)
    rotTool.onMouseUp?.({} as paper.ToolEvent)

    expect(labelLayer.children).toHaveLength(1)
    const rotPath = labelLayer.children[0] as paper.Path
    expect(rotPath.data.type).toBe('rotation')
    expect(rotPath.data.direction).toBe(0)
    expect(rotPath.segments).toHaveLength(4)
    expect(onMutate).toHaveBeenCalledTimes(1)

    // Grab rotation handle directly in toolRotation (at topMid (0, -20) - 24px = (0, -44)) and drag to (60, 0) -> 90°
    rotTool.onMouseDown?.({ point: new paper.Point(0, -44) } as paper.ToolEvent)
    rotTool.onMouseDrag?.({ point: new paper.Point(60, 0) } as paper.ToolEvent)
    rotTool.onMouseUp?.({} as paper.ToolEvent)
    expect(rotPath.data.direction).toBeCloseTo(Math.PI / 2, 2)
    expect(onMutate).toHaveBeenCalledTimes(2)

    // Rotate via E (+5°) and Shift+Q (-1°) keyboard shortcuts in toolSelect
    selectTool.onKeyDown?.({ key: 'e' } as paper.KeyEvent)
    expect((rotPath.data.direction * 180) / Math.PI).toBeCloseTo(95, 1)
    selectTool.onKeyDown?.({
      key: 'q',
      modifiers: { shift: true }
    } as unknown as paper.KeyEvent)
    expect((rotPath.data.direction * 180) / Math.PI).toBeCloseTo(94, 1)
    expect(onMutate).toHaveBeenCalledTimes(4)

    // History tracks polygon & rotation shapes accurately across undo/redo
    const polySnap = {
      shapeType: 'polygon' as const,
      label: 'road',
      points: [
        [0, 0],
        [50, 0],
        [50, 50]
      ] as [number, number][],
      group_id: null,
      flags: {},
      extra: {}
    }
    const rotSnap = {
      shapeType: 'rotation' as const,
      label: 'car',
      points: [
        [10, 10],
        [50, 10],
        [50, 30],
        [10, 30]
      ] as [number, number][],
      direction: 0.5,
      group_id: null,
      flags: {},
      extra: {}
    }
    let hist = createAnnotationHistory([polySnap])
    hist = pushHistorySnapshot(hist, [polySnap, rotSnap])
    expect(hist.present).toHaveLength(2)
    hist = undoHistory(hist)
    expect(hist.present).toHaveLength(1)
    expect(hist.present[0].shapeType).toBe('polygon')
    hist = redoHistory(hist)
    expect(hist.present).toHaveLength(2)
    expect(hist.present[1].shapeType).toBe('rotation')

    scope.project.remove()
  })

  test('canceling an in-flight image load settles the promise with a cancellation error', async () => {
    clearImagePrefetchCache()
    class PendingImage {
      decoding = ''
      naturalWidth = 100
      naturalHeight = 100
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      src = ''
    }
    vi.stubGlobal('Image', PendingImage)

    try {
      const pending = loadDecodedImage('/ws/inflight.jpg')
      evictImagesFromCache(['/ws/inflight.jpg'])
      await expect(pending).rejects.toThrow('圖片載入已取消')
    } finally {
      clearImagePrefetchCache()
      vi.unstubAllGlobals()
    }
  })
})
