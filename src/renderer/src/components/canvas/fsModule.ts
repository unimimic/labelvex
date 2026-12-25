import paper from 'paper'
import type { LabelMeDocument } from '@shared/contracts'
import {
  buildLabelMeDocument,
  type EditableRect,
  type EditableShape,
  type ParsedLabelContext,
  parseLabelMeDocument
} from './labelSerializer'
import { applyLabelStyleToRect } from './paperjsUtils'
import { computeRotationDirectionFromTuples, normalizeAngleRad } from './shapeGeometry'

function createRectangle(rect: EditableRect, refPoint: paper.Point): void {
  const from = refPoint.add(new paper.Point(rect.x1, rect.y1))
  const to = refPoint.add(new paper.Point(rect.x2, rect.y2))
  const path = new paper.Path.Rectangle(from, to)
  path.data = {
    type: 'rectangle',
    name: rect.label,
    group_id: rect.group_id,
    flags: rect.flags,
    extra: rect.extra
  }
  applyLabelStyleToRect(path, rect.label)
}

function createPolygon(
  poly: Extract<EditableShape, { shapeType: 'polygon' }>,
  refPoint: paper.Point
): void {
  const segments = poly.points.map(([x, y]) => refPoint.add(new paper.Point(x, y)))
  const path = new paper.Path({
    segments,
    closed: true
  })
  path.data = {
    type: 'polygon',
    name: poly.label,
    group_id: poly.group_id,
    flags: poly.flags,
    extra: poly.extra
  }
  applyLabelStyleToRect(path, poly.label)
}

function createRotation(
  rot: Extract<EditableShape, { shapeType: 'rotation' }>,
  refPoint: paper.Point
): void {
  const segments = rot.points.map(([x, y]) => refPoint.add(new paper.Point(x, y)))
  const path = new paper.Path({
    segments,
    closed: true
  })
  path.data = {
    type: 'rotation',
    name: rot.label,
    direction: normalizeAngleRad(rot.direction),
    group_id: rot.group_id,
    flags: rot.flags,
    extra: rot.extra
  }
  applyLabelStyleToRect(path, rot.label)
}

export function renderEditableShapes(
  shapes: readonly (EditableShape | EditableRect)[],
  raster: paper.Raster,
  labelLayer?: paper.Layer | null
): void {
  if (!raster || raster.width <= 0 || raster.height <= 0) {
    return
  }

  if (labelLayer) {
    labelLayer.removeChildren()
    labelLayer.activate()
  }

  const refPoint = raster.internalBounds.topLeft
  for (const shape of shapes) {
    const shapeType = shape.shapeType ?? 'rectangle'
    if (shapeType === 'rectangle') {
      createRectangle(shape as EditableRect, refPoint)
    } else if (shapeType === 'polygon') {
      createPolygon(shape as Extract<EditableShape, { shapeType: 'polygon' }>, refPoint)
    } else if (shapeType === 'rotation') {
      createRotation(shape as Extract<EditableShape, { shapeType: 'rotation' }>, refPoint)
    }
  }
}

export const renderEditableRects = renderEditableShapes

export function readJsonLabel(
  labelData: LabelMeDocument | null | undefined,
  raster: paper.Raster,
  labelLayer?: paper.Layer | null
): ParsedLabelContext {
  const parsed = parseLabelMeDocument(labelData)
  renderEditableShapes(parsed.shapes, raster, labelLayer)
  return parsed
}

/**
 * Extracts geometric shape coordinates from a Paper.js Path using segments / `internalBounds`
 * rather than `bounds` (which includes strokeWidth and causes +1px drift per cycle).
 */
function extractGeometricShape(shape: paper.Item, refPoint: paper.Point): EditableShape | null {
  if (!shape.data || !shape.data.type) {
    return null
  }
  const label = typeof shape.data.name === 'string' ? shape.data.name : ''
  if (!label) {
    return null
  }

  const group_id = shape.data.group_id ?? null
  const flags = shape.data.flags && typeof shape.data.flags === 'object' ? shape.data.flags : {}
  const extra = shape.data.extra && typeof shape.data.extra === 'object' ? shape.data.extra : {}

  if (shape.data.type === 'rectangle') {
    let topLeft: paper.Point
    let bottomRight: paper.Point

    if (shape instanceof paper.Path && shape.segments && shape.segments.length >= 2) {
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const seg of shape.segments) {
        if (seg.point.x < minX) minX = seg.point.x
        if (seg.point.y < minY) minY = seg.point.y
        if (seg.point.x > maxX) maxX = seg.point.x
        if (seg.point.y > maxY) maxY = seg.point.y
      }
      topLeft = new paper.Point(minX, minY).subtract(refPoint)
      bottomRight = new paper.Point(maxX, maxY).subtract(refPoint)
    } else {
      topLeft = shape.internalBounds.topLeft.subtract(refPoint)
      bottomRight = shape.internalBounds.bottomRight.subtract(refPoint)
    }

    return {
      shapeType: 'rectangle',
      label,
      x1: topLeft.x,
      y1: topLeft.y,
      x2: bottomRight.x,
      y2: bottomRight.y,
      group_id,
      flags,
      extra
    }
  }

  if (shape.data.type === 'polygon') {
    if (!(shape instanceof paper.Path) || !shape.segments || shape.segments.length < 3) {
      return null
    }
    const points: [number, number][] = shape.segments.map((seg) => [
      seg.point.x - refPoint.x,
      seg.point.y - refPoint.y
    ])
    return {
      shapeType: 'polygon',
      label,
      points,
      group_id,
      flags,
      extra
    }
  }

  if (shape.data.type === 'rotation') {
    if (!(shape instanceof paper.Path) || !shape.segments || shape.segments.length !== 4) {
      return null
    }
    const points: [number, number][] = shape.segments.map((seg) => [
      seg.point.x - refPoint.x,
      seg.point.y - refPoint.y
    ])
    const direction = computeRotationDirectionFromTuples(points)
    return {
      shapeType: 'rotation',
      label,
      points,
      direction,
      group_id,
      flags,
      extra
    }
  }

  return null
}

export function extractEditableShapes(
  shapes: paper.Item[] | undefined,
  raster: paper.Raster
): EditableShape[] {
  if (!raster || raster.width <= 0 || raster.height <= 0 || !Array.isArray(shapes)) {
    return []
  }

  const refPoint = raster.internalBounds.topLeft
  const result: EditableShape[] = []
  for (const shape of shapes) {
    const extracted = extractGeometricShape(shape, refPoint)
    if (extracted) {
      result.push(extracted)
    }
  }
  return result
}

export function extractEditableRects(
  shapes: paper.Item[] | undefined,
  raster: paper.Raster
): EditableRect[] {
  return extractEditableShapes(shapes, raster).filter(
    (s): s is Extract<EditableShape, { shapeType: 'rectangle' }> => s.shapeType === 'rectangle'
  )
}

export function serializeLabelDocument(
  shapes: paper.Item[] | undefined,
  imagePath: string,
  raster: paper.Raster,
  context: ParsedLabelContext
): { jsonText: string; classes: string[]; totalShapes: number } | null {
  if (!imagePath || !raster || raster.width <= 0 || raster.height <= 0) {
    return null
  }

  const editableShapes = extractEditableShapes(shapes, raster)

  const doc = buildLabelMeDocument({
    shapes: editableShapes,
    preservedShapes: context.preservedShapes,
    docMeta: context.docMeta,
    imagePath,
    imageWidth: raster.width,
    imageHeight: raster.height
  })

  const classes = Array.from(
    new Set(
      doc.shapes
        .map((s) => s.label)
        .filter((l): l is string => typeof l === 'string' && l.length > 0)
    )
  )

  return {
    jsonText: JSON.stringify(doc, null, 2),
    classes,
    totalShapes: doc.shapes.length
  }
}
