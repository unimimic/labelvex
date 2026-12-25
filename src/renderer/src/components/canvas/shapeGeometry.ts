export interface Point2D {
  x: number
  y: number
}

export interface BoundsBox {
  left: number
  right: number
  top: number
  bottom: number
}

export interface RotatedBoxParams {
  cx: number
  cy: number
  width: number
  height: number
  direction: number // radians in [0, 2π), angle along edge p0 -> p1
}

export const TWO_PI = Math.PI * 2
export const MIN_ROTATION_BOX_EDGE = 4
export const ROTATION_HANDLE_SCREEN_OFFSET = 24
export const ROTATION_HANDLE_HIT_SCREEN_RADIUS = 12
export const POLYGON_CLOSE_SNAP_SCREEN_RADIUS = 10

export function clampValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min
  }
  if (min > max) {
    return (min + max) / 2
  }
  return Math.min(Math.max(value, min), max)
}

export function normalizeAngleRad(rad: number): number {
  if (!Number.isFinite(rad)) {
    return 0
  }
  const mod = rad % TWO_PI
  return mod < 0 ? mod + TWO_PI : mod
}

export function distance2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

/**
 * Computes unsigned polygon area using the shoelace formula.
 */
export function computePolygonArea(points: readonly Point2D[]): number {
  if (points.length < 3) {
    return 0
  }
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const curr = points[i]
    const next = points[(i + 1) % points.length]
    sum += curr.x * next.y - next.x * curr.y
  }
  return Math.abs(sum) / 2
}

/**
 * Computes polygon area from [x, y] tuples.
 */
export function computeTuplePolygonArea(points: readonly (readonly [number, number])[]): number {
  if (points.length < 3) {
    return 0
  }
  let sum = 0
  for (let i = 0; i < points.length; i++) {
    const curr = points[i]
    const next = points[(i + 1) % points.length]
    sum += curr[0] * next[1] - next[0] * curr[1]
  }
  return Math.abs(sum) / 2
}

/**
 * Computes the heading direction (radians in [0, 2π)) along edge p0 -> p1.
 */
export function computeRotationDirectionFromTuples(
  points: readonly (readonly [number, number])[]
): number {
  if (points.length < 2) {
    return 0
  }
  const dx = points[1][0] - points[0][0]
  const dy = points[1][1] - points[0][1]
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) {
    return 0
  }
  return normalizeAngleRad(Math.atan2(dy, dx))
}

/**
 * Extracts center, width, height, and heading direction from 4 ordered corners [p0, p1, p2, p3].
 * Edge p0->p1 defines width and direction; edge p1->p2 defines height.
 */
export function decomposeRotatedBox(corners: readonly Point2D[]): RotatedBoxParams | null {
  if (corners.length < 4) {
    return null
  }
  const [p0, p1, p2, p3] = corners
  const cx = (p0.x + p1.x + p2.x + p3.x) / 4
  const cy = (p0.y + p1.y + p2.y + p3.y) / 4
  const ux = p1.x - p0.x
  const uy = p1.y - p0.y
  const vx = p2.x - p1.x
  const vy = p2.y - p1.y
  const width = Math.hypot(ux, uy)
  const height = Math.hypot(vx, vy)
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null
  }
  const direction = width > 1e-9 ? normalizeAngleRad(Math.atan2(uy, ux)) : 0
  return { cx, cy, width, height, direction }
}

/**
 * Builds 4 ordered corners [p0, p1, p2, p3] (top-left, top-right, bottom-right, bottom-left in local frame)
 * from center, width, height, and heading direction (radians).
 */
export function buildRotatedBoxCorners(
  params: RotatedBoxParams
): [Point2D, Point2D, Point2D, Point2D] {
  const cos = Math.cos(params.direction)
  const sin = Math.sin(params.direction)
  // Local U axis along top edge (p0 -> p1), local V axis perpendicular clockwise in screen Y-down coords
  const hw = params.width / 2
  const hh = params.height / 2

  const ux = cos * hw
  const uy = sin * hw
  const vx = -sin * hh
  const vy = cos * hh

  return [
    { x: params.cx - ux - vx, y: params.cy - uy - vy }, // p0 (local top-left)
    { x: params.cx + ux - vx, y: params.cy + uy - vy }, // p1 (local top-right)
    { x: params.cx + ux + vx, y: params.cy + uy + vy }, // p2 (local bottom-right)
    { x: params.cx - ux + vx, y: params.cy - uy + vy } // p3 (local bottom-left)
  ]
}

/**
 * Keeps a rotated box inside raster bounds by minimally shifting its center when it fits,
 * preserving exact rectangular geometry and orientation. If the rotated AABB exceeds raster
 * dimensions, scales down minimally so all 4 corners remain inside bounds.
 */
export function fitRotatedBoxInBounds(
  params: RotatedBoxParams,
  bounds: BoundsBox
): [Point2D, Point2D, Point2D, Point2D] {
  const rbW = Math.max(0, bounds.right - bounds.left)
  const rbH = Math.max(0, bounds.bottom - bounds.top)
  let corners = buildRotatedBoxCorners(params)

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const c of corners) {
    if (c.x < minX) minX = c.x
    if (c.x > maxX) maxX = c.x
    if (c.y < minY) minY = c.y
    if (c.y > maxY) maxY = c.y
  }

  const boxW = maxX - minX
  const boxH = maxY - minY
  if ((boxW > rbW && rbW > 0) || (boxH > rbH && rbH > 0)) {
    const scale = Math.min(boxW > 0 ? rbW / boxW : 1, boxH > 0 ? rbH / boxH : 1, 1)
    corners = buildRotatedBoxCorners({
      ...params,
      width: Math.max(1, params.width * scale),
      height: Math.max(1, params.height * scale)
    })
    minX = Infinity
    maxX = -Infinity
    minY = Infinity
    maxY = -Infinity
    for (const c of corners) {
      if (c.x < minX) minX = c.x
      if (c.x > maxX) maxX = c.x
      if (c.y < minY) minY = c.y
      if (c.y > maxY) maxY = c.y
    }
  }

  let dx = 0
  if (minX < bounds.left) {
    dx = bounds.left - minX
  } else if (maxX > bounds.right) {
    dx = bounds.right - maxX
  }

  let dy = 0
  if (minY < bounds.top) {
    dy = bounds.top - minY
  } else if (maxY > bounds.bottom) {
    dy = bounds.bottom - maxY
  }

  if (dx === 0 && dy === 0) {
    return corners
  }

  return [
    { x: corners[0].x + dx, y: corners[0].y + dy },
    { x: corners[1].x + dx, y: corners[1].y + dy },
    { x: corners[2].x + dx, y: corners[2].y + dy },
    { x: corners[3].x + dx, y: corners[3].y + dy }
  ]
}

function maxRayDistanceInBounds(origin: Point2D, dir: Point2D, bounds: BoundsBox): number {
  let maxT = Infinity
  if (dir.x > 1e-9) {
    maxT = Math.min(maxT, (bounds.right - origin.x) / dir.x)
  } else if (dir.x < -1e-9) {
    maxT = Math.min(maxT, (bounds.left - origin.x) / dir.x)
  }
  if (dir.y > 1e-9) {
    maxT = Math.min(maxT, (bounds.bottom - origin.y) / dir.y)
  } else if (dir.y < -1e-9) {
    maxT = Math.min(maxT, (bounds.top - origin.y) / dir.y)
  }
  return Math.max(0, maxT)
}

function isPointInBounds(pt: Point2D, bounds: BoundsBox, eps = 1e-6): boolean {
  return (
    pt.x >= bounds.left - eps &&
    pt.x <= bounds.right + eps &&
    pt.y >= bounds.top - eps &&
    pt.y <= bounds.bottom + eps
  )
}

/**
 * Resizes a rotated box when dragging corner `cornerIndex` (0..3) while keeping
 * its opposite corner anchored and preserving the box's orientation `direction`.
 * All 4 resulting corners stay strictly rectangular and inside `bounds`.
 */
export function resizeRotatedBoxCorner(
  anchor: Point2D,
  cornerIndex: number,
  direction: number,
  pointer: Point2D,
  bounds?: BoundsBox | null,
  minEdge = MIN_ROTATION_BOX_EDGE
): [Point2D, Point2D, Point2D, Point2D] | null {
  const cos = Math.cos(direction)
  const sin = Math.sin(direction)
  const ux: Point2D = { x: cos, y: sin }
  const vx: Point2D = { x: -sin, y: cos }

  // Signs from opposite anchor to the dragged corner in local (u, v) frame
  // k=0 (opp=2): (-u, -v), k=1 (opp=3): (+u, -v), k=2 (opp=0): (+u, +v), k=3 (opp=1): (-u, +v)
  const signU = cornerIndex === 1 || cornerIndex === 2 ? 1 : -1
  const signV = cornerIndex === 2 || cornerIndex === 3 ? 1 : -1

  const dU: Point2D = { x: ux.x * signU, y: ux.y * signU }
  const dV: Point2D = { x: vx.x * signV, y: vx.y * signV }

  const clampedPointer = bounds
    ? {
        x: clampValue(pointer.x, bounds.left, bounds.right),
        y: clampValue(pointer.y, bounds.top, bounds.bottom)
      }
    : pointer

  const dx = clampedPointer.x - anchor.x
  const dy = clampedPointer.y - anchor.y

  let w = Math.max(minEdge, dx * dU.x + dy * dU.y)
  let h = Math.max(minEdge, dx * dV.x + dy * dV.y)

  if (bounds) {
    const maxW = maxRayDistanceInBounds(anchor, dU, bounds)
    const maxH = maxRayDistanceInBounds(anchor, dV, bounds)
    if (maxW < minEdge || maxH < minEdge) {
      return null
    }
    w = Math.min(w, maxW)
    h = Math.min(h, maxH)

    // Ensure the diagonal corner A + w*dU + h*dV also stays inside bounds
    const diag: Point2D = {
      x: anchor.x + w * dU.x + h * dV.x,
      y: anchor.y + w * dU.y + h * dV.y
    }
    if (!isPointInBounds(diag, bounds)) {
      const diagDir: Point2D = {
        x: diag.x - anchor.x,
        y: diag.y - anchor.y
      }
      const diagLen = Math.hypot(diagDir.x, diagDir.y)
      if (diagLen > 1e-9) {
        const unitDiag = { x: diagDir.x / diagLen, y: diagDir.y / diagLen }
        const maxDiag = maxRayDistanceInBounds(anchor, unitDiag, bounds)
        const scale = Math.min(1, maxDiag / diagLen)
        w = Math.max(minEdge, w * scale)
        h = Math.max(minEdge, h * scale)
      }
    }
  }

  const pAdjU: Point2D = { x: anchor.x + w * dU.x, y: anchor.y + w * dU.y }
  const pAdjV: Point2D = { x: anchor.x + h * dV.x, y: anchor.y + h * dV.y }
  const pDragged: Point2D = {
    x: anchor.x + w * dU.x + h * dV.x,
    y: anchor.y + w * dU.y + h * dV.y
  }

  switch (cornerIndex) {
    case 0:
      // anchor = p2, pAdjU = p3, pAdjV = p1, pDragged = p0
      return [pDragged, pAdjV, anchor, pAdjU]
    case 1:
      // anchor = p3, pAdjU = p2, pAdjV = p0, pDragged = p1
      return [pAdjV, pDragged, pAdjU, anchor]
    case 2:
      // anchor = p0, pAdjU = p1, pAdjV = p3, pDragged = p2
      return [anchor, pAdjU, pDragged, pAdjV]
    case 3:
      // anchor = p1, pAdjU = p0, pAdjV = p2, pDragged = p3
      return [pAdjU, anchor, pAdjV, pDragged]
    default:
      return null
  }
}

/**
 * Computes the midpoint of the top edge (p0 -> p1) and the rotation handle position
 * protruding outward along the top edge normal (-V) by a zoom-compensated distance.
 */
export function getRotationHandleGeometry(
  corners: readonly Point2D[],
  zoom: number,
  screenOffset = ROTATION_HANDLE_SCREEN_OFFSET
): { topMid: Point2D; handle: Point2D; direction: number } | null {
  if (corners.length < 4) {
    return null
  }
  const [p0, p1] = corners
  const dx = p1.x - p0.x
  const dy = p1.y - p0.y
  const len = Math.hypot(dx, dy)
  if (len < 1e-6) {
    return null
  }
  const direction = normalizeAngleRad(Math.atan2(dy, dx))
  const ux = dx / len
  const uy = dy / len
  // Outward normal from top edge p0 -> p1 is -V = (uy, -ux) in screen Y-down coordinates
  const safeZoom = Math.max(0.02, Number.isFinite(zoom) ? zoom : 1)
  const offset = screenOffset / safeZoom
  const topMid: Point2D = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 }
  const handle: Point2D = {
    x: topMid.x + uy * offset,
    y: topMid.y - ux * offset
  }
  return { topMid, handle, direction }
}

/**
 * Computes target box direction (radians in [0, 2π)) when dragging the rotation handle
 * to `pointer` around box center `center`. Optionally snaps to 15° increments.
 */
export function computeAngleFromRotationHandle(
  center: Point2D,
  pointer: Point2D,
  snapTo15Deg = false
): number {
  const handleAngle = Math.atan2(pointer.y - center.y, pointer.x - center.x)
  let dir = normalizeAngleRad(handleAngle + Math.PI / 2)
  if (snapTo15Deg) {
    const step = Math.PI / 12 // 15 degrees
    dir = normalizeAngleRad(Math.round(dir / step) * step)
  }
  return dir
}
