import type { EditableRect, EditableShape } from './labelSerializer'

export const DEFAULT_MAX_HISTORY_ENTRIES = 50

export type HistoryShapeInput = EditableShape | EditableRect

export interface AnnotationHistoryState {
  past: EditableShape[][]
  present: EditableShape[]
  future: EditableShape[][]
}

function normalizeToEditableShape(shape: HistoryShapeInput): EditableShape {
  const shapeType = shape.shapeType ?? 'rectangle'
  if (shapeType === 'polygon') {
    const poly = shape as Extract<EditableShape, { shapeType: 'polygon' }>
    return {
      shapeType: 'polygon',
      label: poly.label,
      points: poly.points.map(([x, y]) => [x, y] as [number, number]),
      group_id: poly.group_id,
      flags: { ...poly.flags },
      extra: { ...poly.extra }
    }
  }
  if (shapeType === 'rotation') {
    const rot = shape as Extract<EditableShape, { shapeType: 'rotation' }>
    return {
      shapeType: 'rotation',
      label: rot.label,
      points: rot.points.map(([x, y]) => [x, y] as [number, number]),
      direction: rot.direction,
      group_id: rot.group_id,
      flags: { ...rot.flags },
      extra: { ...rot.extra }
    }
  }
  const rect = shape as EditableRect
  return {
    shapeType: 'rectangle',
    label: rect.label,
    x1: rect.x1,
    y1: rect.y1,
    x2: rect.x2,
    y2: rect.y2,
    group_id: rect.group_id,
    flags: { ...rect.flags },
    extra: { ...rect.extra }
  }
}

export function cloneEditableShapes(shapes: readonly HistoryShapeInput[]): EditableShape[] {
  return shapes.map(normalizeToEditableShape)
}

export function cloneEditableRects(rects: readonly EditableRect[]): EditableRect[] {
  return cloneEditableShapes(rects) as EditableRect[]
}

function arePointsEqual(
  a: readonly (readonly [number, number])[],
  b: readonly (readonly [number, number])[]
): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) {
      return false
    }
  }
  return true
}

export function areEditableShapesEqual(
  a: readonly HistoryShapeInput[],
  b: readonly HistoryShapeInput[]
): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    const left = a[i]
    const right = b[i]
    const leftType = left.shapeType ?? 'rectangle'
    const rightType = right.shapeType ?? 'rectangle'
    if (leftType !== rightType || left.label !== right.label || left.group_id !== right.group_id) {
      return false
    }
    if (leftType === 'rectangle') {
      const l = left as EditableRect
      const r = right as EditableRect
      if (l.x1 !== r.x1 || l.y1 !== r.y1 || l.x2 !== r.x2 || l.y2 !== r.y2) {
        return false
      }
    } else if (leftType === 'polygon') {
      const l = left as Extract<EditableShape, { shapeType: 'polygon' }>
      const r = right as Extract<EditableShape, { shapeType: 'polygon' }>
      if (!arePointsEqual(l.points, r.points)) {
        return false
      }
    } else if (leftType === 'rotation') {
      const l = left as Extract<EditableShape, { shapeType: 'rotation' }>
      const r = right as Extract<EditableShape, { shapeType: 'rotation' }>
      if (l.direction !== r.direction || !arePointsEqual(l.points, r.points)) {
        return false
      }
    }
  }
  return true
}

export const areEditableRectsEqual = areEditableShapesEqual

export function createAnnotationHistory(
  initialShapes: readonly HistoryShapeInput[] = []
): AnnotationHistoryState {
  return {
    past: [],
    present: cloneEditableShapes(initialShapes),
    future: []
  }
}

export function pushHistorySnapshot(
  state: AnnotationHistoryState,
  nextShapes: readonly HistoryShapeInput[],
  maxEntries = DEFAULT_MAX_HISTORY_ENTRIES
): AnnotationHistoryState {
  if (areEditableShapesEqual(state.present, nextShapes)) {
    return state
  }
  const nextPast = [...state.past, state.present]
  const trimmedPast =
    nextPast.length > maxEntries ? nextPast.slice(nextPast.length - maxEntries) : nextPast

  return {
    past: trimmedPast,
    present: cloneEditableShapes(nextShapes),
    future: []
  }
}

export function undoHistory(state: AnnotationHistoryState): AnnotationHistoryState {
  if (state.past.length === 0) {
    return state
  }
  const previous = state.past[state.past.length - 1]
  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future]
  }
}

export function redoHistory(state: AnnotationHistoryState): AnnotationHistoryState {
  if (state.future.length === 0) {
    return state
  }
  const [next, ...restFuture] = state.future
  return {
    past: [...state.past, state.present],
    present: next,
    future: restFuture
  }
}

export function canUndoHistory(state: AnnotationHistoryState): boolean {
  return state.past.length > 0
}

export function canRedoHistory(state: AnnotationHistoryState): boolean {
  return state.future.length > 0
}
