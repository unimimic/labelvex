import type { LabelMeDocument, LabelMeShape } from '@shared/contracts'
import {
  computeRotationDirectionFromTuples,
  computeTuplePolygonArea,
  normalizeAngleRad
} from './shapeGeometry'

export type EditableShapeType = 'rectangle' | 'polygon' | 'rotation'

export interface EditableRect {
  shapeType?: 'rectangle'
  label: string
  x1: number
  y1: number
  x2: number
  y2: number
  group_id: number | null
  flags: Record<string, unknown>
  extra: Record<string, unknown>
}

export interface EditableRectShape extends EditableRect {
  shapeType: 'rectangle'
}

export interface EditablePolygon {
  shapeType: 'polygon'
  label: string
  points: [number, number][]
  group_id: number | null
  flags: Record<string, unknown>
  extra: Record<string, unknown>
}

export interface EditableRotation {
  shapeType: 'rotation'
  label: string
  points: [number, number][]
  direction: number
  group_id: number | null
  flags: Record<string, unknown>
  extra: Record<string, unknown>
}

export type EditableShape = EditableRectShape | EditablePolygon | EditableRotation

export interface ParsedLabelContext {
  shapes: EditableShape[]
  rectangles: EditableRect[]
  preservedShapes: LabelMeShape[]
  docMeta: {
    version: string
    flags: Record<string, unknown>
    extra: Record<string, unknown>
  }
}

export function extractBasenameCrossPlatform(filePath: string): string {
  if (!filePath) {
    return ''
  }
  const normalized = filePath.replace(/\\/g, '/')
  const parts = normalized.split('/')
  return parts[parts.length - 1] || ''
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min
  }
  if (min > max) {
    return min
  }
  return Math.min(Math.max(value, min), max)
}

/**
 * Normalizes and clamps rectangle coordinates strictly inside [0, imageWidth] x [0, imageHeight].
 * Never uses Math.abs() (which would fold negative out-of-bounds coordinates back inside the image).
 * Returns null if the clamped rectangle is degenerate (< 1px wide or tall).
 */
export function clampRectToImage(
  rawX1: number,
  rawY1: number,
  rawX2: number,
  rawY2: number,
  imageWidth: number,
  imageHeight: number
): { x1: number; y1: number; x2: number; y2: number } | null {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return null
  }
  if (
    !Number.isFinite(rawX1) ||
    !Number.isFinite(rawY1) ||
    !Number.isFinite(rawX2) ||
    !Number.isFinite(rawY2)
  ) {
    return null
  }

  const x1 = clampNumber(Math.min(rawX1, rawX2), 0, imageWidth)
  const x2 = clampNumber(Math.max(rawX1, rawX2), 0, imageWidth)
  const y1 = clampNumber(Math.min(rawY1, rawY2), 0, imageHeight)
  const y2 = clampNumber(Math.max(rawY1, rawY2), 0, imageHeight)

  if (x2 - x1 < 1 || y2 - y1 < 1) {
    return null
  }

  return { x1, y1, x2, y2 }
}

/**
 * Clamps polygon vertices strictly inside [0, imageWidth] x [0, imageHeight].
 * Returns null if fewer than 3 valid vertices or degenerate area (< 1 px^2).
 */
export function clampPolygonToImage(
  rawPoints: readonly (readonly [number, number])[],
  imageWidth: number,
  imageHeight: number
): [number, number][] | null {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0
  ) {
    return null
  }
  if (!Array.isArray(rawPoints) || rawPoints.length < 3) {
    return null
  }

  const clamped: [number, number][] = []
  for (const pt of rawPoints) {
    if (!Array.isArray(pt) || pt.length < 2) {
      return null
    }
    const x = Number(pt[0])
    const y = Number(pt[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return null
    }
    clamped.push([clampNumber(x, 0, imageWidth), clampNumber(y, 0, imageHeight)])
  }

  if (computeTuplePolygonArea(clamped) < 1) {
    return null
  }
  return clamped
}

/**
 * Clamps 4-corner rotated bounding box vertices strictly inside [0, imageWidth] x [0, imageHeight].
 * Returns null if not 4 finite points or degenerate area (< 1 px^2).
 */
export function clampRotationToImage(
  rawPoints: readonly (readonly [number, number])[],
  imageWidth: number,
  imageHeight: number
): [number, number][] | null {
  if (!Array.isArray(rawPoints) || rawPoints.length !== 4) {
    return null
  }
  return clampPolygonToImage(rawPoints, imageWidth, imageHeight)
}

function parsePointPairs(rawPoints: unknown): [number, number][] | null {
  if (!Array.isArray(rawPoints)) {
    return null
  }
  const out: [number, number][] = []
  for (const pt of rawPoints) {
    if (!Array.isArray(pt) || pt.length < 2) {
      return null
    }
    if (pt[0] === null || pt[1] === null || pt[0] === '' || pt[1] === '') {
      return null
    }
    const x = Number(pt[0])
    const y = Number(pt[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return null
    }
    out.push([x, y])
  }
  return out
}

/**
 * Splits a LabelMe document into editable shapes (rectangle, polygon, rotation)
 * and pass-through non-editable shapes (circle, line, linestrip, point, etc.) + document metadata
 * so unsupported shape types and custom fields are never silently destroyed.
 */
export function parseLabelMeDocument(doc: LabelMeDocument | null | undefined): ParsedLabelContext {
  const defaultMeta = {
    version: '4.6.0',
    flags: {} as Record<string, unknown>,
    extra: {} as Record<string, unknown>
  }

  if (!doc || typeof doc !== 'object') {
    return { shapes: [], rectangles: [], preservedShapes: [], docMeta: defaultMeta }
  }

  const { version, flags, shapes, imagePath, imageData, imageWidth, imageHeight, ...restDoc } = doc
  void imagePath
  void imageData
  void imageWidth
  void imageHeight

  const editableShapes: EditableShape[] = []
  const rectangles: EditableRect[] = []
  const preservedShapes: LabelMeShape[] = []

  if (Array.isArray(shapes)) {
    for (const shape of shapes) {
      if (!shape || typeof shape !== 'object') {
        continue
      }

      if (
        shape.shape_type === 'rectangle' &&
        typeof shape.label === 'string' &&
        Array.isArray(shape.points) &&
        shape.points.length >= 2
      ) {
        const parsedRectPts = parsePointPairs(shape.points.slice(0, 2))
        if (parsedRectPts && parsedRectPts.length === 2) {
          const { label, points, group_id, shape_type, flags: shapeFlags, ...restShape } = shape
          void points
          void shape_type
          const rect: EditableRectShape = {
            shapeType: 'rectangle',
            label,
            x1: parsedRectPts[0][0],
            y1: parsedRectPts[0][1],
            x2: parsedRectPts[1][0],
            y2: parsedRectPts[1][1],
            group_id: group_id ?? null,
            flags: shapeFlags && typeof shapeFlags === 'object' ? shapeFlags : {},
            extra: restShape
          }
          editableShapes.push(rect)
          rectangles.push(rect)
          continue
        }
      }

      if (shape.shape_type === 'polygon' && typeof shape.label === 'string') {
        const parsedPts = parsePointPairs(shape.points)
        if (parsedPts && parsedPts.length >= 3) {
          const { label, points, group_id, shape_type, flags: shapeFlags, ...restShape } = shape
          void points
          void shape_type
          editableShapes.push({
            shapeType: 'polygon',
            label,
            points: parsedPts,
            group_id: group_id ?? null,
            flags: shapeFlags && typeof shapeFlags === 'object' ? shapeFlags : {},
            extra: restShape
          })
          continue
        }
      }

      if (shape.shape_type === 'rotation' && typeof shape.label === 'string') {
        const parsedPts = parsePointPairs(shape.points)
        if (parsedPts && parsedPts.length === 4) {
          const {
            label,
            points,
            group_id,
            shape_type,
            flags: shapeFlags,
            direction,
            ...restShape
          } = shape
          void points
          void shape_type
          const resolvedDirection =
            typeof direction === 'number' && Number.isFinite(direction)
              ? normalizeAngleRad(direction)
              : computeRotationDirectionFromTuples(parsedPts)
          editableShapes.push({
            shapeType: 'rotation',
            label,
            points: parsedPts,
            direction: resolvedDirection,
            group_id: group_id ?? null,
            flags: shapeFlags && typeof shapeFlags === 'object' ? shapeFlags : {},
            extra: restShape
          })
          continue
        }
      }

      preservedShapes.push(shape)
    }
  }

  return {
    shapes: editableShapes,
    rectangles,
    preservedShapes,
    docMeta: {
      version: typeof version === 'string' && version ? version : '4.6.0',
      flags: flags && typeof flags === 'object' ? flags : {},
      extra: restDoc
    }
  }
}

export function shouldPersistLabelDocument(params: {
  isDirty: boolean
  hasExistingJson: boolean
  totalShapes: number
  allowEmptyNewFile?: boolean
}): boolean {
  if (!params.isDirty) {
    return Boolean(params.allowEmptyNewFile && !params.hasExistingJson && params.totalShapes === 0)
  }
  if (!params.hasExistingJson && params.totalShapes === 0) {
    return Boolean(params.allowEmptyNewFile)
  }
  return true
}

export function buildLabelMeDocument(params: {
  shapes?: readonly EditableShape[]
  rectangles?: readonly EditableRect[]
  preservedShapes: LabelMeShape[]
  docMeta: ParsedLabelContext['docMeta']
  imagePath: string
  imageWidth: number
  imageHeight: number
}): LabelMeDocument {
  const serializedShapes: LabelMeShape[] = []

  const sourceShapes: readonly (EditableShape | EditableRect)[] =
    params.shapes !== undefined ? params.shapes : (params.rectangles ?? [])

  for (const shape of sourceShapes) {
    const shapeType = shape.shapeType ?? 'rectangle'

    if (shapeType === 'rectangle') {
      const rect = shape as EditableRect
      const clamped = clampRectToImage(
        rect.x1,
        rect.y1,
        rect.x2,
        rect.y2,
        params.imageWidth,
        params.imageHeight
      )
      if (!clamped) {
        continue
      }
      serializedShapes.push({
        ...rect.extra,
        label: rect.label,
        points: [
          [clamped.x1, clamped.y1],
          [clamped.x2, clamped.y2]
        ],
        group_id: rect.group_id ?? null,
        shape_type: 'rectangle',
        flags: rect.flags ?? {}
      })
    } else if (shapeType === 'polygon') {
      const poly = shape as EditablePolygon
      const clamped = clampPolygonToImage(poly.points, params.imageWidth, params.imageHeight)
      if (!clamped) {
        continue
      }
      serializedShapes.push({
        ...poly.extra,
        label: poly.label,
        points: clamped,
        group_id: poly.group_id ?? null,
        shape_type: 'polygon',
        flags: poly.flags ?? {}
      })
    } else if (shapeType === 'rotation') {
      const rot = shape as EditableRotation
      const clamped = clampRotationToImage(rot.points, params.imageWidth, params.imageHeight)
      if (!clamped) {
        continue
      }
      const direction = Number.isFinite(rot.direction)
        ? normalizeAngleRad(rot.direction)
        : computeRotationDirectionFromTuples(clamped)
      serializedShapes.push({
        ...rot.extra,
        label: rot.label,
        points: clamped,
        direction,
        group_id: rot.group_id ?? null,
        shape_type: 'rotation',
        flags: rot.flags ?? {}
      })
    }
  }

  return {
    ...params.docMeta.extra,
    version: params.docMeta.version || '4.6.0',
    flags: params.docMeta.flags ?? {},
    shapes: [...serializedShapes, ...params.preservedShapes],
    imagePath: extractBasenameCrossPlatform(params.imagePath),
    imageData: null,
    imageWidth: params.imageWidth,
    imageHeight: params.imageHeight
  }
}
