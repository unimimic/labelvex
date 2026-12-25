import type { LabelMeShape } from '@shared/contracts'
import { getLabelColor } from '@renderer/lib/labelColors'
import paper from 'paper'
import {
  getRotationHandleGeometry,
  type Point2D,
  ROTATION_HANDLE_SCREEN_OFFSET
} from './shapeGeometry'

const EDITABLE_SHAPE_TYPES = new Set(['rectangle', 'polygon', 'rotation'])

export function applyLabelStyleToRect(path: paper.Path, labelName: string): void {
  const hex = getLabelColor(labelName)
  const strokeColor = new paper.Color(hex)
  const fillColor = new paper.Color(hex)
  fillColor.alpha = 0.14

  path.fillColor = fillColor
  path.opacity = 1
  path.strokeColor = strokeColor
  path.strokeWidth = 2
  path.strokeScaling = false
}

export const applyLabelStyleToShape = applyLabelStyleToRect

export function fitCanvas(scope?: paper.PaperScope | null): number | null {
  const activeScope = scope ?? paper.PaperScope.get(1)
  if (!activeScope || !activeScope.view || !activeScope.project) {
    return null
  }
  const canvas = activeScope.view.element
  const image = activeScope.project.getItem({
    class: paper.Raster
  }) as paper.Raster | null
  if (!canvas || !image) {
    return null
  }
  const parentX = image.width
  const parentY = image.height
  // Use Paper.js logical CSS viewSize (not backing-store canvas.width/height which is scaled by devicePixelRatio)
  const viewSize = activeScope.view.viewSize
  const viewportWidth =
    viewSize && Number.isFinite(viewSize.width) && viewSize.width > 0
      ? viewSize.width
      : canvas.width
  const viewportHeight =
    viewSize && Number.isFinite(viewSize.height) && viewSize.height > 0
      ? viewSize.height
      : canvas.height
  if (parentX <= 0 || parentY <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return null
  }
  const nextZoom = Math.min(
    (viewportWidth / parentX) * 0.95,
    (viewportHeight / (parentY * 1.06)) * 1
  )
  if (Number.isFinite(nextZoom) && nextZoom > 0) {
    activeScope.view.zoom = nextZoom
    activeScope.view.center = new paper.Point(0, 0)
    return nextZoom
  }
  return null
}

export function changeZoom(
  e: React.WheelEvent<HTMLCanvasElement>,
  scope?: paper.PaperScope | null
): boolean {
  const activeScope = scope ?? paper.PaperScope.get(1)
  if (!activeScope || !activeScope.view) {
    return false
  }
  const view = activeScope.view
  if (e.ctrlKey) {
    const delta = new paper.Point(0, 0.5 * e.deltaY)
    activeScope.view.center = view.center.add(delta)
  } else if (e.shiftKey) {
    const delta = new paper.Point(0.5 * e.deltaY, 0)
    activeScope.view.center = view.center.add(delta)
  } else {
    const viewPosition = view.viewToProject(
      new paper.Point(e.nativeEvent.offsetX, e.nativeEvent.offsetY)
    )
    const transform = getZoom(activeScope, e.deltaY, viewPosition)
    if (Number.isFinite(transform.zoom) && transform.zoom < 10 && transform.zoom > 0.01) {
      activeScope.view.zoom = transform.zoom
      activeScope.view.center = view.center.add(transform.offset)
    }
  }
  return false
}

const getZoom = (
  scope: paper.PaperScope,
  delta: number,
  p: paper.Point
): {
  zoom: number
  offset: paper.Point
} => {
  const oldZoom = scope.view.zoom
  const c = scope.view.center
  const factor = 1 + 0.2
  const zoom = delta < 0 ? oldZoom * factor : oldZoom / factor
  const beta = oldZoom / zoom
  const pc = p.subtract(c)
  const a = p.subtract(pc.multiply(beta)).subtract(c)
  return { zoom, offset: a }
}

export function initLayer(scope: paper.PaperScope, initialLabelName = ''): void {
  scope.activate()
  if (scope.project) {
    scope.project.clear()
  }

  const layerImage = new paper.Layer({
    name: 'image'
  })
  layerImage.activate()
  layerImage.sendToBack()
  layerImage.locked = true

  const image = new paper.Raster()
  image.crossOrigin = ''

  const layerLabel = new paper.Layer({
    name: 'label',
    data: {
      labelName: initialLabelName
    }
  })
  layerLabel.bringToFront()
  layerLabel.visible = true

  const layerOverlay = new paper.Layer({
    name: 'overlay'
  })
  layerOverlay.bringToFront()
  layerOverlay.locked = true

  const layerGuides = new paper.Layer({
    name: 'guides'
  })
  layerGuides.bringToFront()
  layerGuides.locked = true

  // Keep editable label layer active for drawing tools
  layerLabel.activate()
}

function drawRotationDecoration(
  item: paper.Path,
  zoom: number,
  invScale: number
): paper.Group | null {
  if (!item.segments || item.segments.length !== 4) {
    return null
  }
  const corners: Point2D[] = item.segments.map((seg) => ({ x: seg.point.x, y: seg.point.y }))
  const geom = getRotationHandleGeometry(corners, zoom, ROTATION_HANDLE_SCREEN_OFFSET)
  if (!geom) {
    return null
  }

  const labelText = typeof item.data?.name === 'string' ? item.data.name : ''
  const colorHex = getLabelColor(labelText)
  const strokeColor = new paper.Color(colorHex)
  const children: paper.Item[] = []

  // Heading edge dot at midpoint of p0 -> p1 so orientation is always clear
  const topMidPt = new paper.Point(geom.topMid.x, geom.topMid.y)
  const dirDot = new paper.Path.Circle({
    center: topMidPt,
    radius: 3.5 * invScale,
    fillColor: strokeColor,
    strokeColor: new paper.Color('#FFFFFF'),
    strokeWidth: 1,
    strokeScaling: false
  })
  children.push(dirDot)

  // Selected rotation boxes display a draggable rotation handle stem + circular knob + angle badge
  if (item.selected) {
    const handlePt = new paper.Point(geom.handle.x, geom.handle.y)
    const stem = new paper.Path.Line({
      from: topMidPt,
      to: handlePt,
      strokeColor,
      strokeWidth: 1.5,
      strokeScaling: false,
      dashArray: [3, 2]
    })
    const knob = new paper.Path.Circle({
      center: handlePt,
      radius: 5.5 * invScale,
      fillColor: new paper.Color('#FFFFFF'),
      strokeColor,
      strokeWidth: 2,
      strokeScaling: false
    })
    children.push(stem, knob)

    const deg = Math.round((geom.direction * 180) / Math.PI) % 360
    const angleText = new paper.PointText({
      point: new paper.Point(handlePt.x + 9 * invScale, handlePt.y + 4 * invScale),
      content: `${deg}°`,
      fillColor: new paper.Color('#FFFFFF'),
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif',
      fontWeight: '600',
      fontSize: 10 * invScale
    })
    const angleBg = new paper.Path.Rectangle({
      rectangle: new paper.Rectangle(
        handlePt.x + 6 * invScale,
        handlePt.y - 7 * invScale,
        Math.max(22, `${deg}°`.length * 6.5 + 6) * invScale,
        14 * invScale
      ),
      radius: 3 * invScale,
      fillColor: new paper.Color(0.06, 0.09, 0.14, 0.8)
    })
    children.push(angleBg, angleText)
  }

  const group = new paper.Group(children)
  group.data = { overlayKind: 'rotation-handle' }
  return group
}

/**
 * Lightweight refresh of rotation handles/orientation markers during active drag or rotate frames
 * without tearing down label badges or preserved shape previews.
 */
export function refreshRotationHandlesOverlay(scope?: paper.PaperScope | null): void {
  const activeScope = scope ?? paper.PaperScope.get(1)
  if (!activeScope || !activeScope.project) {
    return
  }
  const overlayLayer = activeScope.project.getItem({
    class: paper.Layer,
    name: 'overlay'
  }) as paper.Layer | null
  const labelLayer = activeScope.project.getItem({
    class: paper.Layer,
    name: 'label'
  }) as paper.Layer | null
  if (!overlayLayer || !labelLayer) {
    return
  }

  const wasLocked = overlayLayer.locked
  overlayLayer.locked = false
  for (let i = overlayLayer.children.length - 1; i >= 0; i--) {
    const child = overlayLayer.children[i]
    if (child.data?.overlayKind === 'rotation-handle') {
      child.remove()
    }
  }

  const zoom = Math.max(0.02, activeScope.view?.zoom || 1)
  const invScale = 1 / zoom

  activeScope.activate()
  overlayLayer.activate()
  for (const item of labelLayer.children) {
    if (item.visible && item instanceof paper.Path && item.data?.type === 'rotation') {
      drawRotationDecoration(item, zoom, invScale)
    }
  }

  overlayLayer.locked = wasLocked
  labelLayer.activate()
}

export function syncCanvasOverlay(
  scope?: paper.PaperScope | null,
  options?: {
    showLabelTags?: boolean
    preservedShapes?: readonly LabelMeShape[]
  }
): void {
  const activeScope = scope ?? paper.PaperScope.get(1)
  if (!activeScope || !activeScope.project) {
    return
  }

  const overlayLayer = activeScope.project.getItem({
    class: paper.Layer,
    name: 'overlay'
  }) as paper.Layer | null
  const labelLayer = activeScope.project.getItem({
    class: paper.Layer,
    name: 'label'
  }) as paper.Layer | null
  if (!overlayLayer) {
    return
  }

  const wasLocked = overlayLayer.locked
  overlayLayer.locked = false
  overlayLayer.removeChildren()

  const raster = activeScope.project.getItem({ class: paper.Raster }) as paper.Raster | null
  const hasLoadedRaster = Boolean(raster && raster.width > 0 && raster.height > 0)
  const zoom = Math.max(0.02, activeScope.view?.zoom || 1)
  const invScale = 1 / zoom

  activeScope.activate()
  overlayLayer.activate()

  // 1. Render read-only dashed overlays for preserved non-editable shapes (e.g. circles, lines)
  if (hasLoadedRaster && raster && options?.preservedShapes && options.preservedShapes.length > 0) {
    const refPoint = raster.internalBounds.topLeft
    for (const shape of options.preservedShapes) {
      if (!shape || !Array.isArray(shape.points) || shape.points.length < 2) {
        continue
      }
      const validPoints: paper.Point[] = []
      for (const pt of shape.points) {
        if (Array.isArray(pt) && pt.length >= 2) {
          const x = Number(pt[0])
          const y = Number(pt[1])
          if (Number.isFinite(x) && Number.isFinite(y)) {
            validPoints.push(refPoint.add(new paper.Point(x, y)))
          }
        }
      }
      if (validPoints.length < 2) {
        continue
      }
      const colorHex = getLabelColor(typeof shape.label === 'string' ? shape.label : '')
      const preview = new paper.Path({
        segments: validPoints,
        closed: shape.shape_type === 'polygon' && validPoints.length >= 3,
        strokeColor: new paper.Color(colorHex),
        strokeWidth: 1.5,
        strokeScaling: false,
        dashArray: [6, 4],
        opacity: 0.75
      })
      if (preview.closed) {
        const fill = new paper.Color(colorHex)
        fill.alpha = 0.06
        preview.fillColor = fill
      }
    }
  }

  // 2. Render zoom-compensated class label badges above visible editable shapes
  const showLabelTags = options?.showLabelTags ?? true
  if (showLabelTags && labelLayer) {
    const rasterTop = hasLoadedRaster && raster ? raster.internalBounds.top : -Infinity
    for (const item of labelLayer.children) {
      if (!item.visible || !item.data || !EDITABLE_SHAPE_TYPES.has(String(item.data.type))) {
        continue
      }
      const labelText = typeof item.data.name === 'string' ? item.data.name : ''
      if (!labelText) {
        continue
      }

      const bounds = item.internalBounds
      if (!bounds) {
        continue
      }
      const colorHex = getLabelColor(labelText)
      const badgeHeight = 18
      const padX = 5
      const text = new paper.PointText({
        point: new paper.Point(padX, 13),
        content: labelText,
        fillColor: new paper.Color('#09090B'),
        fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif',
        fontWeight: '600',
        fontSize: 11
      })
      const estWidth = Math.max(24, (text.bounds?.width || labelText.length * 7) + padX * 2)
      const bg = new paper.Path.Rectangle({
        rectangle: new paper.Rectangle(0, 0, estWidth, badgeHeight),
        radius: 3,
        fillColor: new paper.Color(colorHex),
        opacity: 0.92
      })
      const badge = new paper.Group([bg, text])
      badge.scale(invScale, new paper.Point(0, 0))

      const scaledHeight = badgeHeight * invScale
      const placeInside = bounds.top - scaledHeight < rasterTop
      const anchorY = placeInside ? bounds.top : bounds.top - scaledHeight
      badge.position = new paper.Point(
        bounds.left + (estWidth * invScale) / 2,
        anchorY + scaledHeight / 2
      )
    }
  }

  // 3. Render rotation orientation markers and draggable rotation handles for visible rotation shapes
  if (labelLayer) {
    for (const item of labelLayer.children) {
      if (item.visible && item instanceof paper.Path && item.data?.type === 'rotation') {
        drawRotationDecoration(item, zoom, invScale)
      }
    }
  }

  overlayLayer.locked = wasLocked
  if (labelLayer) {
    labelLayer.activate()
  }
}

export interface CrosshairBounds {
  left: number
  right: number
  top: number
  bottom: number
}

export function updateCrosshair(
  scope: paper.PaperScope | null | undefined,
  point: { x: number; y: number },
  bounds: CrosshairBounds
): void {
  if (!scope || !scope.project) {
    return
  }
  const guidesLayer = scope.project.getItem({
    class: paper.Layer,
    name: 'guides'
  }) as paper.Layer | null
  const labelLayer = scope.project.getItem({
    class: paper.Layer,
    name: 'label'
  }) as paper.Layer | null
  if (!guidesLayer) {
    return
  }

  const clampedX = Math.min(Math.max(point.x, bounds.left), bounds.right)
  const clampedY = Math.min(Math.max(point.y, bounds.top), bounds.bottom)

  guidesLayer.locked = false
  let hLine = guidesLayer.children.find((c) => c.name === 'crosshair-h') as paper.Path | undefined
  let vLine = guidesLayer.children.find((c) => c.name === 'crosshair-v') as paper.Path | undefined

  if (!hLine || !vLine) {
    scope.activate()
    guidesLayer.activate()
    if (hLine) hLine.remove()
    if (vLine) vLine.remove()
    const lineColor = new paper.Color(1, 1, 1, 0.75)
    hLine = new paper.Path.Line({
      from: new paper.Point(bounds.left, clampedY),
      to: new paper.Point(bounds.right, clampedY),
      name: 'crosshair-h',
      strokeColor: lineColor,
      strokeWidth: 1,
      strokeScaling: false,
      dashArray: [4, 4]
    })
    vLine = new paper.Path.Line({
      from: new paper.Point(clampedX, bounds.top),
      to: new paper.Point(clampedX, bounds.bottom),
      name: 'crosshair-v',
      strokeColor: lineColor,
      strokeWidth: 1,
      strokeScaling: false,
      dashArray: [4, 4]
    })
  } else {
    hLine.visible = true
    vLine.visible = true
    hLine.segments[0].point.set(bounds.left, clampedY)
    hLine.segments[1].point.set(bounds.right, clampedY)
    vLine.segments[0].point.set(clampedX, bounds.top)
    vLine.segments[1].point.set(clampedX, bounds.bottom)
  }

  guidesLayer.locked = true
  if (labelLayer) {
    labelLayer.activate()
  }
}

export function clearCrosshair(scope: paper.PaperScope | null | undefined): void {
  if (!scope || !scope.project) {
    return
  }
  const guidesLayer = scope.project.getItem({
    class: paper.Layer,
    name: 'guides'
  }) as paper.Layer | null
  if (!guidesLayer) {
    return
  }
  guidesLayer.locked = false
  for (const child of guidesLayer.children) {
    if (child.name === 'crosshair-h' || child.name === 'crosshair-v') {
      child.visible = false
    }
  }
  guidesLayer.locked = true
}

export function clearPolygonDraftGuides(scope: paper.PaperScope | null | undefined): void {
  if (!scope || !scope.project) {
    return
  }
  const guidesLayer = scope.project.getItem({
    class: paper.Layer,
    name: 'guides'
  }) as paper.Layer | null
  if (!guidesLayer) {
    return
  }
  guidesLayer.locked = false
  for (let i = guidesLayer.children.length - 1; i >= 0; i--) {
    const child = guidesLayer.children[i]
    if (typeof child.name === 'string' && child.name.startsWith('poly-draft-')) {
      child.remove()
    }
  }
  guidesLayer.locked = true
}

export function updatePolygonDraftGuides(
  scope: paper.PaperScope | null | undefined,
  vertices: readonly Point2D[],
  hoverPoint: Point2D | null,
  labelName: string,
  isSnappingClose = false
): void {
  if (!scope || !scope.project) {
    return
  }
  const guidesLayer = scope.project.getItem({
    class: paper.Layer,
    name: 'guides'
  }) as paper.Layer | null
  const labelLayer = scope.project.getItem({
    class: paper.Layer,
    name: 'label'
  }) as paper.Layer | null
  if (!guidesLayer) {
    return
  }

  clearPolygonDraftGuides(scope)
  if (vertices.length === 0) {
    return
  }

  const zoom = Math.max(0.02, scope.view?.zoom || 1)
  const invScale = 1 / zoom
  const colorHex = getLabelColor(labelName)
  const strokeColor = new paper.Color(colorHex)

  guidesLayer.locked = false
  scope.activate()
  guidesLayer.activate()

  // Semi-transparent fill preview when >= 3 vertices exist
  if (vertices.length >= 3) {
    const fillColor = new paper.Color(colorHex)
    fillColor.alpha = 0.1
    new paper.Path({
      name: 'poly-draft-fill',
      segments: vertices.map((v) => new paper.Point(v.x, v.y)),
      closed: true,
      fillColor,
      strokeWidth: 0
    })
  }

  // Placed edges
  if (vertices.length >= 2) {
    new paper.Path({
      name: 'poly-draft-edges',
      segments: vertices.map((v) => new paper.Point(v.x, v.y)),
      closed: false,
      strokeColor,
      strokeWidth: 2,
      strokeScaling: false
    })
  }

  // Rubber-band line from last vertex to cursor (or snapped to first vertex)
  if (hoverPoint) {
    const last = vertices[vertices.length - 1]
    const target = isSnappingClose ? vertices[0] : hoverPoint
    new paper.Path.Line({
      name: 'poly-draft-rubber',
      from: new paper.Point(last.x, last.y),
      to: new paper.Point(target.x, target.y),
      strokeColor,
      strokeWidth: 1.5,
      strokeScaling: false,
      dashArray: [5, 4]
    })
  }

  // Vertex dots (first vertex highlighted larger when snapping closed)
  vertices.forEach((v, idx) => {
    const isFirst = idx === 0
    const radius = isFirst && isSnappingClose ? 6.5 * invScale : (isFirst ? 4.5 : 3.5) * invScale
    new paper.Path.Circle({
      name: `poly-draft-pt-${idx}`,
      center: new paper.Point(v.x, v.y),
      radius,
      fillColor: isFirst && isSnappingClose ? strokeColor : new paper.Color('#FFFFFF'),
      strokeColor,
      strokeWidth: isFirst && isSnappingClose ? 2.5 : 1.5,
      strokeScaling: false
    })
  })

  guidesLayer.locked = true
  if (labelLayer) {
    labelLayer.activate()
  }
}
