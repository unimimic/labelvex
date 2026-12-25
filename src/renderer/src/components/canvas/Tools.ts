import paper from 'paper'
import { hasModifierKey, hasOpenModalDialog, isEditableElement } from '@renderer/lib/shortcuts'
import {
  applyLabelStyleToRect,
  clearCrosshair,
  clearPolygonDraftGuides,
  refreshRotationHandlesOverlay,
  updateCrosshair,
  updatePolygonDraftGuides
} from './paperjsUtils'
import {
  type BoundsBox,
  buildRotatedBoxCorners,
  clampValue,
  computeAngleFromRotationHandle,
  computePolygonArea,
  decomposeRotatedBox,
  distance2D,
  fitRotatedBoxInBounds,
  getRotationHandleGeometry,
  normalizeAngleRad,
  type Point2D,
  POLYGON_CLOSE_SNAP_SCREEN_RADIUS,
  resizeRotatedBoxCorner,
  ROTATION_HANDLE_HIT_SCREEN_RADIUS,
  ROTATION_HANDLE_SCREEN_OFFSET,
  type RotatedBoxParams
} from './shapeGeometry'

export interface ExtendedTool extends paper.Tool {
  name: string
  cancelDraft?: () => void
}

export interface CanvasToolOptions {
  isSpacePanning?: () => boolean
}

function getLoadedRaster(scope: paper.PaperScope): paper.Raster | null {
  const project = scope.project
  if (!project) {
    return null
  }
  const raster = project.getItem({ class: paper.Raster }) as paper.Raster | null
  if (!raster || raster.width <= 0 || raster.height <= 0) {
    return null
  }
  if (!raster.source || raster.source === 'data:,') {
    return null
  }
  return raster
}

function snapshotBounds(rect: paper.Rectangle): BoundsBox {
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom
  }
}

function isMiddleMouseEvent(event: paper.ToolEvent): boolean {
  const domEvent = (event as unknown as { event?: MouseEvent }).event
  return Boolean(domEvent && (domEvent.button === 1 || (domEvent.buttons & 4) !== 0))
}

function isRightMouseEvent(event: paper.ToolEvent): boolean {
  const domEvent = (event as unknown as { event?: MouseEvent }).event
  return Boolean(domEvent && domEvent.button === 2)
}

function getEventModifiers(event: paper.ToolEvent | paper.KeyEvent): {
  shift?: boolean
  control?: boolean
  meta?: boolean
  alt?: boolean
} {
  const modifiers = (
    event as unknown as {
      modifiers?: { shift?: boolean; control?: boolean; meta?: boolean; alt?: boolean }
    }
  ).modifiers
  const nativeEvent = (event as unknown as { event?: MouseEvent | KeyboardEvent }).event
  return {
    shift: Boolean(modifiers?.shift || nativeEvent?.shiftKey),
    control: Boolean(modifiers?.control || nativeEvent?.ctrlKey),
    meta: Boolean(modifiers?.meta || nativeEvent?.metaKey),
    alt: Boolean(modifiers?.alt || nativeEvent?.altKey)
  }
}

function isFocusInsideListbox(): boolean {
  if (typeof document === 'undefined' || !document.activeElement) {
    return false
  }
  return Boolean(document.activeElement.closest?.('[role="listbox"]'))
}

function shouldIgnoreToolKeyEvent(event: paper.KeyEvent): boolean {
  const nativeEvent = (event as unknown as { event?: KeyboardEvent }).event
  const modifiers = getEventModifiers(event)
  return (
    isEditableElement(document.activeElement) ||
    hasOpenModalDialog() ||
    hasModifierKey(nativeEvent) ||
    Boolean(modifiers.control || modifiers.meta || modifiers.alt)
  )
}

function handleDeleteSelectedKey(
  scope: paper.PaperScope,
  event: paper.KeyEvent,
  onMutate: () => void
): boolean {
  if (shouldIgnoreToolKeyEvent(event)) {
    return false
  }

  const key = event.key?.toLowerCase()
  const isDeleteKey = key === 'f' || key === 'delete' || key === 'backspace'
  if (!isDeleteKey) {
    return false
  }
  // Keep Delete/Backspace dedicated to clearing target folder while file listbox is focused
  if ((key === 'delete' || key === 'backspace') && isFocusInsideListbox()) {
    return false
  }

  const labelLayer = scope.project?.getItem({
    class: paper.Layer,
    name: 'label'
  }) as paper.Layer | null
  if (!labelLayer) {
    return false
  }
  const selectedItems = labelLayer.children.filter((item) => item.selected && item.data?.type)
  if (selectedItems.length === 0) {
    return false
  }
  selectedItems.forEach((item) => item.remove())
  onMutate()
  return true
}

function applyCornersToRotationPath(
  path: paper.Path,
  corners: readonly [Point2D, Point2D, Point2D, Point2D],
  direction: number
): void {
  if (!path.segments || path.segments.length < 4) {
    return
  }
  path.segments[0].point.set(corners[0].x, corners[0].y)
  path.segments[1].point.set(corners[1].x, corners[1].y)
  path.segments[2].point.set(corners[2].x, corners[2].y)
  path.segments[3].point.set(corners[3].x, corners[3].y)
  if (path.data) {
    path.data.direction = normalizeAngleRad(direction)
  }
}

function getPathCorners(path: paper.Path): Point2D[] {
  return path.segments.map((seg) => ({ x: seg.point.x, y: seg.point.y }))
}

function findSelectedRotationHandleHit(
  scope: paper.PaperScope,
  point: Point2D
): { path: paper.Path; params: RotatedBoxParams } | null {
  const labelLayer = scope.project?.getItem({
    class: paper.Layer,
    name: 'label'
  }) as paper.Layer | null
  if (!labelLayer) {
    return null
  }
  const zoom = Math.max(0.02, scope.view?.zoom || 1)
  const hitRadius = ROTATION_HANDLE_HIT_SCREEN_RADIUS / zoom

  for (let i = labelLayer.children.length - 1; i >= 0; i--) {
    const item = labelLayer.children[i]
    if (
      !item.visible ||
      !item.selected ||
      !(item instanceof paper.Path) ||
      item.data?.type !== 'rotation' ||
      item.segments.length !== 4
    ) {
      continue
    }
    const corners = getPathCorners(item)
    const handleGeom = getRotationHandleGeometry(corners, zoom, ROTATION_HANDLE_SCREEN_OFFSET)
    if (!handleGeom) {
      continue
    }
    if (distance2D(point, handleGeom.handle) <= hitRadius) {
      const params = decomposeRotatedBox(corners)
      if (params) {
        return { path: item, params }
      }
    }
  }
  return null
}

function handleRotateSelectedKey(
  scope: paper.PaperScope,
  event: paper.KeyEvent,
  onMutate: () => void
): boolean {
  if (shouldIgnoreToolKeyEvent(event)) {
    return false
  }
  const key = event.key?.toLowerCase()
  if (key !== 'q' && key !== 'e') {
    return false
  }

  const labelLayer = scope.project?.getItem({
    class: paper.Layer,
    name: 'label'
  }) as paper.Layer | null
  if (!labelLayer) {
    return false
  }

  const selectedRotations = labelLayer.children.filter(
    (item): item is paper.Path =>
      item.selected &&
      item.visible &&
      item instanceof paper.Path &&
      item.data?.type === 'rotation' &&
      item.segments.length === 4
  )
  if (selectedRotations.length === 0) {
    return false
  }

  const modifiers = getEventModifiers(event)
  const stepDeg = modifiers.shift ? 1 : 5
  const deltaRad = ((key === 'q' ? -stepDeg : stepDeg) * Math.PI) / 180
  const raster = getLoadedRaster(scope)
  const rb = raster ? snapshotBounds(raster.internalBounds) : null

  let mutated = false
  for (const rotPath of selectedRotations) {
    const params = decomposeRotatedBox(getPathCorners(rotPath))
    if (!params) {
      continue
    }
    const nextDir = normalizeAngleRad(params.direction + deltaRad)
    const nextParams: RotatedBoxParams = { ...params, direction: nextDir }
    const corners = rb ? fitRotatedBoxInBounds(nextParams, rb) : buildRotatedBoxCorners(nextParams)
    applyCornersToRotationPath(rotPath, corners, nextDir)
    mutated = true
  }

  if (mutated) {
    refreshRotationHandlesOverlay(scope)
    onMutate()
  }
  return mutated
}

function redrawRect(
  rb: BoundsBox,
  currpath: paper.Path,
  point1: { x: number; y: number },
  point2: { x: number; y: number }
): void {
  if (!currpath.segments || currpath.segments.length < 4) {
    return
  }

  const x1 = clampValue(point1.x, rb.left, rb.right)
  const y1 = clampValue(point1.y, rb.top, rb.bottom)
  const x2 = clampValue(point2.x, rb.left, rb.right)
  const y2 = clampValue(point2.y, rb.top, rb.bottom)

  const left = Math.min(x1, x2)
  const right = Math.max(x1, x2)
  const top = Math.min(y1, y2)
  const bottom = Math.max(y1, y2)

  // Mutate segment points in place to avoid 4x Paper.Point allocations per drag frame
  currpath.segments[0].point.set(left, bottom)
  currpath.segments[1].point.set(left, top)
  currpath.segments[2].point.set(right, top)
  currpath.segments[3].point.set(right, bottom)
}

function redrawAxisAlignedRotation(
  rb: BoundsBox,
  currpath: paper.Path,
  point1: Point2D,
  point2: Point2D
): void {
  if (!currpath.segments || currpath.segments.length < 4) {
    return
  }

  const x1 = clampValue(point1.x, rb.left, rb.right)
  const y1 = clampValue(point1.y, rb.top, rb.bottom)
  const x2 = clampValue(point2.x, rb.left, rb.right)
  const y2 = clampValue(point2.y, rb.top, rb.bottom)

  const left = Math.min(x1, x2)
  const right = Math.max(x1, x2)
  const top = Math.min(y1, y2)
  const bottom = Math.max(y1, y2)

  // Ordered [topLeft, topRight, bottomRight, bottomLeft] so p0 -> p1 is the top edge (direction = 0)
  applyCornersToRotationPath(
    currpath,
    [
      { x: left, y: top },
      { x: right, y: top },
      { x: right, y: bottom },
      { x: left, y: bottom }
    ],
    0
  )
}

interface CanvasSelectStatus {
  segment: null | paper.Segment
  path: null | paper.Path
  oldPoint: null | Point2D
  preDragPoints: null | Point2D[]
  rasterBounds: null | BoundsBox
  mutated: boolean
  panning: boolean
  rotating: boolean
  rotateParams: null | RotatedBoxParams
  rotationCornerIndex: number
  rotationResizeDirection: number
}

export function toolSelect(
  scope: paper.PaperScope,
  onSync: () => void,
  onMutate: () => void,
  options?: CanvasToolOptions
): ExtendedTool {
  scope.activate()
  const tool = new paper.Tool() as ExtendedTool
  tool.name = 'toolSelect'

  const hitOptions = {
    fill: true,
    stroke: true,
    tolerance: 10,
    match: (hitResult: paper.HitResult): boolean => Boolean(hitResult.item?.data?.type)
  }

  const hitOptionsSelected = {
    segments: true,
    fill: true,
    stroke: true,
    tolerance: 10,
    match: (hitResult: paper.HitResult): boolean =>
      Boolean(hitResult.item?.selected && hitResult.item?.data?.type)
  }

  const canvasStatus: CanvasSelectStatus = {
    segment: null,
    path: null,
    oldPoint: null,
    preDragPoints: null,
    rasterBounds: null,
    mutated: false,
    panning: false,
    rotating: false,
    rotateParams: null,
    rotationCornerIndex: -1,
    rotationResizeDirection: 0
  }

  tool.onKeyDown = function (event: paper.KeyEvent): void {
    if (handleDeleteSelectedKey(scope, event, onMutate)) {
      return
    }
    handleRotateSelectedKey(scope, event, onMutate)
  }

  tool.onMouseMove = function (): void {
    clearCrosshair(scope)
  }

  tool.onMouseDown = function (event: paper.ToolEvent): void {
    if (!scope.project) {
      return
    }
    canvasStatus.segment = null
    canvasStatus.path = null
    canvasStatus.oldPoint = null
    canvasStatus.preDragPoints = null
    canvasStatus.mutated = false
    canvasStatus.rotating = false
    canvasStatus.rotateParams = null
    canvasStatus.rotationCornerIndex = -1
    canvasStatus.rotationResizeDirection = 0
    if (isRightMouseEvent(event)) {
      canvasStatus.panning = false
      return
    }
    canvasStatus.panning = Boolean(options?.isSpacePanning?.() || isMiddleMouseEvent(event))
    if (canvasStatus.panning) {
      return
    }

    const raster = getLoadedRaster(scope)
    canvasStatus.rasterBounds = raster ? snapshotBounds(raster.internalBounds) : null

    // 1. Check draggable rotation handle of any currently selected rotation box first
    const rotHandleHit = findSelectedRotationHandleHit(scope, event.point)
    if (rotHandleHit) {
      canvasStatus.rotating = true
      canvasStatus.path = rotHandleHit.path
      canvasStatus.rotateParams = rotHandleHit.params
      return
    }

    const hrSelected = scope.project.hitTest(event.point, hitOptionsSelected)
    const hrAny = hrSelected ? null : scope.project.hitTest(event.point, hitOptions)

    let hitResult: paper.HitResult | null = null
    if (hrSelected) {
      hitResult = hrSelected
    } else if (hrAny) {
      const labelLayer = scope.project.getItem({
        class: paper.Layer,
        name: 'label'
      }) as paper.Layer | null
      if (labelLayer) {
        labelLayer.selected = false
      } else {
        scope.project.activeLayer.selected = false
      }
      hrAny.item.selected = true
      onSync()
      hitResult = hrAny
    } else {
      return
    }

    const modifiers = getEventModifiers(event)

    if (hitResult.type === 'segment' && hitResult.item instanceof paper.Path) {
      // Alt+Click a vertex on a polygon with >3 vertices deletes that vertex
      if (
        modifiers.alt &&
        hitResult.item.data?.type === 'polygon' &&
        hitResult.item.segments.length > 3
      ) {
        hitResult.segment.remove()
        onMutate()
        return
      }

      canvasStatus.path = hitResult.item
      canvasStatus.segment = hitResult.segment
      canvasStatus.preDragPoints = getPathCorners(hitResult.item)
      if (hitResult.item.data?.type === 'rectangle' && hitResult.item.segments.length >= 4) {
        const oppositeIndexMap: Record<number, number> = { 0: 2, 1: 3, 2: 0, 3: 1 }
        const oppositeIdx = oppositeIndexMap[hitResult.segment.index]
        if (oppositeIdx !== undefined) {
          const oppositePt = hitResult.item.segments[oppositeIdx].point
          canvasStatus.oldPoint = { x: oppositePt.x, y: oppositePt.y }
        }
      } else if (hitResult.item.data?.type === 'rotation' && hitResult.item.segments.length === 4) {
        const oppositeIdx = (hitResult.segment.index + 2) % 4
        const oppositePt = hitResult.item.segments[oppositeIdx].point
        const params = decomposeRotatedBox(getPathCorners(hitResult.item))
        canvasStatus.oldPoint = { x: oppositePt.x, y: oppositePt.y }
        canvasStatus.rotationCornerIndex = hitResult.segment.index
        canvasStatus.rotationResizeDirection = params ? params.direction : 0
      }
    } else if (
      hitResult.type === 'stroke' &&
      modifiers.shift &&
      hitResult.item instanceof paper.Path &&
      hitResult.item.data?.type === 'polygon' &&
      hitResult.location
    ) {
      // Shift+Click on a selected polygon edge inserts a new vertex at that point
      const rb = canvasStatus.rasterBounds
      const locPt = hitResult.location.point
      const nextPt = rb
        ? new paper.Point(
            clampValue(locPt.x, rb.left, rb.right),
            clampValue(locPt.y, rb.top, rb.bottom)
          )
        : locPt
      const inserted = hitResult.item.insert(hitResult.location.index + 1, nextPt)
      canvasStatus.path = hitResult.item
      canvasStatus.segment = inserted
      canvasStatus.mutated = true
    } else if (
      (hitResult.type === 'fill' || hitResult.type === 'stroke') &&
      hitResult.item instanceof paper.Path
    ) {
      canvasStatus.path = hitResult.item
    }
  }

  tool.onMouseDrag = function (event: paper.ToolEvent): void {
    if (!scope.project) {
      return
    }
    if (canvasStatus.panning && scope.view) {
      const panOffset = event.point.subtract(event.downPoint)
      scope.view.center = scope.view.center.subtract(panOffset)
      return
    }
    const rb = canvasStatus.rasterBounds

    if (canvasStatus.rotating && canvasStatus.path && canvasStatus.rotateParams) {
      const modifiers = getEventModifiers(event)
      const nextDir = computeAngleFromRotationHandle(
        { x: canvasStatus.rotateParams.cx, y: canvasStatus.rotateParams.cy },
        event.point,
        Boolean(modifiers.shift)
      )
      const nextParams: RotatedBoxParams = { ...canvasStatus.rotateParams, direction: nextDir }
      const corners = rb
        ? fitRotatedBoxInBounds(nextParams, rb)
        : buildRotatedBoxCorners(nextParams)
      applyCornersToRotationPath(canvasStatus.path, corners, nextDir)
      refreshRotationHandlesOverlay(scope)
      canvasStatus.mutated = true
      return
    }

    if (canvasStatus.segment && canvasStatus.path) {
      if (canvasStatus.path.data?.type === 'rectangle' && canvasStatus.oldPoint && rb) {
        redrawRect(rb, canvasStatus.path, canvasStatus.oldPoint, event.point)
        canvasStatus.mutated = true
      } else if (canvasStatus.path.data?.type === 'polygon') {
        const nextX = canvasStatus.segment.point.x + event.delta.x
        const nextY = canvasStatus.segment.point.y + event.delta.y
        if (rb) {
          canvasStatus.segment.point.set(
            clampValue(nextX, rb.left, rb.right),
            clampValue(nextY, rb.top, rb.bottom)
          )
        } else {
          canvasStatus.segment.point.set(nextX, nextY)
        }
        canvasStatus.mutated = true
      } else if (
        canvasStatus.path.data?.type === 'rotation' &&
        canvasStatus.oldPoint &&
        canvasStatus.rotationCornerIndex >= 0
      ) {
        const corners = resizeRotatedBoxCorner(
          canvasStatus.oldPoint,
          canvasStatus.rotationCornerIndex,
          canvasStatus.rotationResizeDirection,
          event.point,
          rb
        )
        if (corners) {
          applyCornersToRotationPath(
            canvasStatus.path,
            corners,
            canvasStatus.rotationResizeDirection
          )
          refreshRotationHandlesOverlay(scope)
          canvasStatus.mutated = true
        }
      }
    } else if (canvasStatus.path) {
      if (!rb) {
        return
      }
      const pb = canvasStatus.path.internalBounds
      const halfW = pb.width / 2
      const halfH = pb.height / 2
      const nextX = clampValue(
        canvasStatus.path.position.x + event.delta.x,
        rb.left + halfW,
        rb.right - halfW
      )
      const nextY = clampValue(
        canvasStatus.path.position.y + event.delta.y,
        rb.top + halfH,
        rb.bottom - halfH
      )
      canvasStatus.path.position.set(nextX, nextY)
      if (canvasStatus.path.data?.type === 'rotation') {
        refreshRotationHandlesOverlay(scope)
      }
      canvasStatus.mutated = true
    } else if (scope.view) {
      const panOffset = event.point.subtract(event.downPoint)
      scope.view.center = scope.view.center.subtract(panOffset)
    }
  }

  tool.onMouseUp = function (): void {
    if (
      canvasStatus.mutated &&
      canvasStatus.segment &&
      canvasStatus.path &&
      canvasStatus.preDragPoints
    ) {
      const shapeType = canvasStatus.path.data?.type
      const isDegenerateRect =
        shapeType === 'rectangle' &&
        (canvasStatus.path.internalBounds.width < 1 || canvasStatus.path.internalBounds.height < 1)
      const isDegeneratePolygon =
        shapeType === 'polygon' && computePolygonArea(getPathCorners(canvasStatus.path)) < 1
      if (
        (isDegenerateRect || isDegeneratePolygon) &&
        canvasStatus.path.segments.length === canvasStatus.preDragPoints.length
      ) {
        for (let i = 0; i < canvasStatus.preDragPoints.length; i++) {
          canvasStatus.path.segments[i].point.set(
            canvasStatus.preDragPoints[i].x,
            canvasStatus.preDragPoints[i].y
          )
        }
        canvasStatus.mutated = false
      }
    }
    canvasStatus.rasterBounds = null
    canvasStatus.preDragPoints = null
    canvasStatus.panning = false
    canvasStatus.rotating = false
    canvasStatus.rotateParams = null
    canvasStatus.rotationCornerIndex = -1
    if (canvasStatus.mutated) {
      canvasStatus.mutated = false
      onMutate()
    }
  }

  return tool
}

interface CanvasRectStatus {
  path: null | paper.Path
  oldPoint: Point2D
  rasterBounds: null | BoundsBox
  labelLayer: null | paper.Layer
  labelName: string
  mutated: boolean
  panning: boolean
}

export function toolRect(
  scope: paper.PaperScope,
  onMutate: () => void,
  onSync?: () => void,
  options?: CanvasToolOptions
): ExtendedTool {
  scope.activate()
  const tool = new paper.Tool() as ExtendedTool
  tool.name = 'toolRect'

  const canvasStatus: CanvasRectStatus = {
    path: null,
    oldPoint: { x: 0, y: 0 },
    rasterBounds: null,
    labelLayer: null,
    labelName: '',
    mutated: false,
    panning: false
  }

  tool.onKeyDown = function (event: paper.KeyEvent): void {
    handleDeleteSelectedKey(scope, event, onMutate)
  }

  tool.onMouseMove = function (event: paper.ToolEvent): void {
    if (options?.isSpacePanning?.()) {
      clearCrosshair(scope)
      return
    }
    const raster = getLoadedRaster(scope)
    if (!raster) {
      clearCrosshair(scope)
      return
    }
    const rb = snapshotBounds(raster.internalBounds)
    if (
      event.point.x >= rb.left &&
      event.point.x <= rb.right &&
      event.point.y >= rb.top &&
      event.point.y <= rb.bottom
    ) {
      updateCrosshair(scope, event.point, rb)
    } else {
      clearCrosshair(scope)
    }
  }

  tool.onMouseDown = function (event: paper.ToolEvent): void {
    canvasStatus.path = null
    canvasStatus.mutated = false
    if (isRightMouseEvent(event)) {
      canvasStatus.panning = false
      return
    }
    canvasStatus.panning = Boolean(options?.isSpacePanning?.() || isMiddleMouseEvent(event))
    if (canvasStatus.panning) {
      clearCrosshair(scope)
      return
    }

    const raster = getLoadedRaster(scope)
    const labelLayer = scope.project?.getItem({
      class: paper.Layer,
      name: 'label'
    }) as paper.Layer | null
    const rawLabel = labelLayer?.data?.labelName

    canvasStatus.rasterBounds = raster ? snapshotBounds(raster.internalBounds) : null
    canvasStatus.labelLayer = labelLayer
    canvasStatus.labelName = typeof rawLabel === 'string' ? rawLabel.trim() : ''

    if (canvasStatus.rasterBounds) {
      const rb = canvasStatus.rasterBounds
      canvasStatus.oldPoint = {
        x: clampValue(event.point.x, rb.left, rb.right),
        y: clampValue(event.point.y, rb.top, rb.bottom)
      }
      updateCrosshair(scope, event.point, rb)
    } else {
      canvasStatus.oldPoint = { x: event.point.x, y: event.point.y }
    }
  }

  tool.onMouseDrag = function (event: paper.ToolEvent): void {
    if (canvasStatus.panning && scope.view) {
      const panOffset = event.point.subtract(event.downPoint)
      scope.view.center = scope.view.center.subtract(panOffset)
      return
    }

    const rb = canvasStatus.rasterBounds
    const labelLayer = canvasStatus.labelLayer
    if (!rb || !labelLayer || !canvasStatus.labelName) {
      return
    }

    updateCrosshair(scope, event.point, rb)

    if (canvasStatus.path) {
      redrawRect(rb, canvasStatus.path, canvasStatus.oldPoint, event.point)
      canvasStatus.mutated = true
    } else {
      const x1 = clampValue(canvasStatus.oldPoint.x, rb.left, rb.right)
      const y1 = clampValue(canvasStatus.oldPoint.y, rb.top, rb.bottom)
      const x2 = clampValue(event.point.x, rb.left, rb.right)
      const y2 = clampValue(event.point.y, rb.top, rb.bottom)
      const width = Math.abs(x2 - x1)
      const height = Math.abs(y2 - y1)
      if (width >= 2 && height >= 2 && width * height > 25) {
        const rect = new paper.Rectangle(new paper.Point(x1, y1), new paper.Point(x2, y2))
        labelLayer.activate()
        canvasStatus.path = new paper.Path.Rectangle({ rectangle: rect })
        labelLayer.selected = false
        canvasStatus.path.selected = true
        canvasStatus.path.data = {
          type: 'rectangle',
          name: canvasStatus.labelName,
          group_id: null,
          flags: {}
        }
        applyLabelStyleToRect(canvasStatus.path, canvasStatus.labelName)
        canvasStatus.mutated = true
        onSync?.()
      }
    }
  }

  tool.onMouseUp = function (): void {
    canvasStatus.rasterBounds = null
    canvasStatus.labelLayer = null
    canvasStatus.panning = false
    clearCrosshair(scope)
    if (canvasStatus.mutated) {
      canvasStatus.mutated = false
      onMutate()
    }
  }

  return tool
}

interface CanvasPolygonStatus {
  vertices: Point2D[]
  hoverPoint: Point2D | null
  lastClickTime: number
  lastClickPoint: Point2D | null
  panning: boolean
}

export function toolPolygon(
  scope: paper.PaperScope,
  onMutate: () => void,
  onSync?: () => void,
  options?: CanvasToolOptions
): ExtendedTool {
  scope.activate()
  const tool = new paper.Tool() as ExtendedTool
  tool.name = 'toolPolygon'

  const status: CanvasPolygonStatus = {
    vertices: [],
    hoverPoint: null,
    lastClickTime: 0,
    lastClickPoint: null,
    panning: false
  }

  const getActiveLabelInfo = (): { labelLayer: paper.Layer | null; labelName: string } => {
    const labelLayer = scope.project?.getItem({
      class: paper.Layer,
      name: 'label'
    }) as paper.Layer | null
    const rawLabel = labelLayer?.data?.labelName
    const labelName = typeof rawLabel === 'string' ? rawLabel.trim() : ''
    return { labelLayer, labelName }
  }

  const cancelDraft = (): void => {
    status.vertices = []
    status.hoverPoint = null
    status.lastClickTime = 0
    status.lastClickPoint = null
    clearPolygonDraftGuides(scope)
  }

  tool.cancelDraft = cancelDraft

  const commitDraft = (): boolean => {
    const { labelLayer, labelName } = getActiveLabelInfo()
    if (status.vertices.length < 3 || !labelLayer || !labelName) {
      cancelDraft()
      return false
    }
    const area = computePolygonArea(status.vertices)
    if (area < 4) {
      cancelDraft()
      return false
    }

    labelLayer.activate()
    const path = new paper.Path({
      segments: status.vertices.map((v) => new paper.Point(v.x, v.y)),
      closed: true
    })
    labelLayer.selected = false
    path.selected = true
    path.data = {
      type: 'polygon',
      name: labelName,
      group_id: null,
      flags: {}
    }
    applyLabelStyleToRect(path, labelName)
    cancelDraft()
    onSync?.()
    onMutate()
    return true
  }

  tool.onKeyDown = function (event: paper.KeyEvent): void {
    if (shouldIgnoreToolKeyEvent(event)) {
      return
    }
    const key = event.key?.toLowerCase()

    if (status.vertices.length > 0) {
      if (key === 'escape') {
        cancelDraft()
        return
      }
      if (key === 'enter') {
        if (status.vertices.length >= 3) {
          commitDraft()
        }
        return
      }
      if (key === 'backspace') {
        status.vertices.pop()
        if (status.vertices.length === 0) {
          cancelDraft()
        } else {
          const { labelName } = getActiveLabelInfo()
          updatePolygonDraftGuides(scope, status.vertices, status.hoverPoint, labelName, false)
        }
        return
      }
      return
    }

    handleDeleteSelectedKey(scope, event, onMutate)
  }

  tool.onMouseMove = function (event: paper.ToolEvent): void {
    if (options?.isSpacePanning?.()) {
      clearCrosshair(scope)
      return
    }
    const raster = getLoadedRaster(scope)
    if (!raster) {
      clearCrosshair(scope)
      return
    }
    const rb = snapshotBounds(raster.internalBounds)
    const insideRaster =
      event.point.x >= rb.left &&
      event.point.x <= rb.right &&
      event.point.y >= rb.top &&
      event.point.y <= rb.bottom

    if (insideRaster) {
      updateCrosshair(scope, event.point, rb)
    } else {
      clearCrosshair(scope)
    }

    if (status.vertices.length > 0) {
      const clampedPt: Point2D = {
        x: clampValue(event.point.x, rb.left, rb.right),
        y: clampValue(event.point.y, rb.top, rb.bottom)
      }
      status.hoverPoint = clampedPt
      const zoom = Math.max(0.02, scope.view?.zoom || 1)
      const snapRadius = POLYGON_CLOSE_SNAP_SCREEN_RADIUS / zoom
      const isSnappingClose =
        status.vertices.length >= 3 && distance2D(clampedPt, status.vertices[0]) <= snapRadius
      const { labelName } = getActiveLabelInfo()
      updatePolygonDraftGuides(scope, status.vertices, clampedPt, labelName, isSnappingClose)
    }
  }

  tool.onMouseDown = function (event: paper.ToolEvent): void {
    status.panning = Boolean(options?.isSpacePanning?.() || isMiddleMouseEvent(event))
    if (status.panning) {
      clearCrosshair(scope)
      return
    }

    if (isRightMouseEvent(event)) {
      if (status.vertices.length > 0) {
        status.vertices.pop()
        if (status.vertices.length === 0) {
          cancelDraft()
        } else {
          const { labelName } = getActiveLabelInfo()
          updatePolygonDraftGuides(scope, status.vertices, status.hoverPoint, labelName, false)
        }
      }
      return
    }

    const raster = getLoadedRaster(scope)
    const { labelLayer, labelName } = getActiveLabelInfo()
    if (!raster || !labelLayer || !labelName) {
      return
    }

    const rb = snapshotBounds(raster.internalBounds)
    const pt: Point2D = {
      x: clampValue(event.point.x, rb.left, rb.right),
      y: clampValue(event.point.y, rb.top, rb.bottom)
    }
    updateCrosshair(scope, pt, rb)

    const zoom = Math.max(0.02, scope.view?.zoom || 1)
    const snapRadius = POLYGON_CLOSE_SNAP_SCREEN_RADIUS / zoom

    // Clicking near the first vertex with >= 3 vertices closes and commits the polygon
    if (status.vertices.length >= 3 && distance2D(pt, status.vertices[0]) <= snapRadius) {
      commitDraft()
      return
    }

    // Double-clicking with >= 3 vertices finishes the polygon cleanly without adding a duplicate point
    const domEvent = (event as unknown as { event?: MouseEvent }).event
    const now = Date.now()
    const isDoubleClick =
      (domEvent?.detail ?? 0) >= 2 ||
      (status.lastClickPoint !== null &&
        now - status.lastClickTime < 350 &&
        distance2D(pt, status.lastClickPoint) <= 8 / zoom)

    if (isDoubleClick && status.vertices.length >= 3) {
      commitDraft()
      return
    }

    // Append vertex if distinct from the immediately preceding vertex
    const minVertexGap = 1 / zoom
    if (
      status.vertices.length === 0 ||
      distance2D(pt, status.vertices[status.vertices.length - 1]) >= minVertexGap
    ) {
      status.vertices.push(pt)
    }
    status.lastClickTime = now
    status.lastClickPoint = pt
    status.hoverPoint = pt
    updatePolygonDraftGuides(scope, status.vertices, pt, labelName, false)
  }

  tool.onMouseDrag = function (event: paper.ToolEvent): void {
    if (status.panning && scope.view) {
      const panOffset = event.point.subtract(event.downPoint)
      scope.view.center = scope.view.center.subtract(panOffset)
    }
  }

  tool.onMouseUp = function (): void {
    status.panning = false
  }

  return tool
}

interface CanvasRotationStatus {
  path: null | paper.Path
  oldPoint: Point2D
  rasterBounds: null | BoundsBox
  labelLayer: null | paper.Layer
  labelName: string
  mutated: boolean
  panning: boolean
  rotating: boolean
  rotateParams: null | RotatedBoxParams
}

export function toolRotation(
  scope: paper.PaperScope,
  onMutate: () => void,
  onSync?: () => void,
  options?: CanvasToolOptions
): ExtendedTool {
  scope.activate()
  const tool = new paper.Tool() as ExtendedTool
  tool.name = 'toolRotation'

  const canvasStatus: CanvasRotationStatus = {
    path: null,
    oldPoint: { x: 0, y: 0 },
    rasterBounds: null,
    labelLayer: null,
    labelName: '',
    mutated: false,
    panning: false,
    rotating: false,
    rotateParams: null
  }

  tool.onKeyDown = function (event: paper.KeyEvent): void {
    if (handleDeleteSelectedKey(scope, event, onMutate)) {
      return
    }
    handleRotateSelectedKey(scope, event, onMutate)
  }

  tool.onMouseMove = function (event: paper.ToolEvent): void {
    if (options?.isSpacePanning?.()) {
      clearCrosshair(scope)
      return
    }
    const raster = getLoadedRaster(scope)
    if (!raster) {
      clearCrosshair(scope)
      return
    }
    const rb = snapshotBounds(raster.internalBounds)
    if (
      event.point.x >= rb.left &&
      event.point.x <= rb.right &&
      event.point.y >= rb.top &&
      event.point.y <= rb.bottom
    ) {
      updateCrosshair(scope, event.point, rb)
    } else {
      clearCrosshair(scope)
    }
  }

  tool.onMouseDown = function (event: paper.ToolEvent): void {
    canvasStatus.path = null
    canvasStatus.mutated = false
    canvasStatus.rotating = false
    canvasStatus.rotateParams = null
    if (isRightMouseEvent(event)) {
      canvasStatus.panning = false
      return
    }
    canvasStatus.panning = Boolean(options?.isSpacePanning?.() || isMiddleMouseEvent(event))
    if (canvasStatus.panning) {
      clearCrosshair(scope)
      return
    }

    const raster = getLoadedRaster(scope)
    canvasStatus.rasterBounds = raster ? snapshotBounds(raster.internalBounds) : null

    // Allow grabbing the rotation handle of the just-drawn/selected rotated box immediately
    const rotHandleHit = findSelectedRotationHandleHit(scope, event.point)
    if (rotHandleHit) {
      canvasStatus.rotating = true
      canvasStatus.path = rotHandleHit.path
      canvasStatus.rotateParams = rotHandleHit.params
      clearCrosshair(scope)
      return
    }

    const labelLayer = scope.project?.getItem({
      class: paper.Layer,
      name: 'label'
    }) as paper.Layer | null
    const rawLabel = labelLayer?.data?.labelName

    canvasStatus.labelLayer = labelLayer
    canvasStatus.labelName = typeof rawLabel === 'string' ? rawLabel.trim() : ''

    if (canvasStatus.rasterBounds) {
      const rb = canvasStatus.rasterBounds
      canvasStatus.oldPoint = {
        x: clampValue(event.point.x, rb.left, rb.right),
        y: clampValue(event.point.y, rb.top, rb.bottom)
      }
      updateCrosshair(scope, event.point, rb)
    } else {
      canvasStatus.oldPoint = { x: event.point.x, y: event.point.y }
    }
  }

  tool.onMouseDrag = function (event: paper.ToolEvent): void {
    if (canvasStatus.panning && scope.view) {
      const panOffset = event.point.subtract(event.downPoint)
      scope.view.center = scope.view.center.subtract(panOffset)
      return
    }

    const rb = canvasStatus.rasterBounds

    if (canvasStatus.rotating && canvasStatus.path && canvasStatus.rotateParams) {
      const modifiers = getEventModifiers(event)
      const nextDir = computeAngleFromRotationHandle(
        { x: canvasStatus.rotateParams.cx, y: canvasStatus.rotateParams.cy },
        event.point,
        Boolean(modifiers.shift)
      )
      const nextParams: RotatedBoxParams = { ...canvasStatus.rotateParams, direction: nextDir }
      const corners = rb
        ? fitRotatedBoxInBounds(nextParams, rb)
        : buildRotatedBoxCorners(nextParams)
      applyCornersToRotationPath(canvasStatus.path, corners, nextDir)
      refreshRotationHandlesOverlay(scope)
      canvasStatus.mutated = true
      return
    }

    const labelLayer = canvasStatus.labelLayer
    if (!rb || !labelLayer || !canvasStatus.labelName) {
      return
    }

    updateCrosshair(scope, event.point, rb)

    if (canvasStatus.path) {
      redrawAxisAlignedRotation(rb, canvasStatus.path, canvasStatus.oldPoint, event.point)
      refreshRotationHandlesOverlay(scope)
      canvasStatus.mutated = true
    } else {
      const x1 = clampValue(canvasStatus.oldPoint.x, rb.left, rb.right)
      const y1 = clampValue(canvasStatus.oldPoint.y, rb.top, rb.bottom)
      const x2 = clampValue(event.point.x, rb.left, rb.right)
      const y2 = clampValue(event.point.y, rb.top, rb.bottom)
      const width = Math.abs(x2 - x1)
      const height = Math.abs(y2 - y1)
      if (width >= 2 && height >= 2 && width * height > 25) {
        const left = Math.min(x1, x2)
        const right = Math.max(x1, x2)
        const top = Math.min(y1, y2)
        const bottom = Math.max(y1, y2)
        labelLayer.activate()
        canvasStatus.path = new paper.Path({
          segments: [
            new paper.Point(left, top),
            new paper.Point(right, top),
            new paper.Point(right, bottom),
            new paper.Point(left, bottom)
          ],
          closed: true
        })
        labelLayer.selected = false
        canvasStatus.path.selected = true
        canvasStatus.path.data = {
          type: 'rotation',
          name: canvasStatus.labelName,
          direction: 0,
          group_id: null,
          flags: {}
        }
        applyLabelStyleToRect(canvasStatus.path, canvasStatus.labelName)
        refreshRotationHandlesOverlay(scope)
        canvasStatus.mutated = true
        onSync?.()
      }
    }
  }

  tool.onMouseUp = function (): void {
    canvasStatus.rasterBounds = null
    canvasStatus.labelLayer = null
    canvasStatus.panning = false
    canvasStatus.rotating = false
    canvasStatus.rotateParams = null
    clearCrosshair(scope)
    if (canvasStatus.mutated) {
      canvasStatus.mutated = false
      onMutate()
    }
  }

  return tool
}
