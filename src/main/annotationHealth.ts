import * as path from 'path'
import type {
  AnnotationHealthReport,
  HealthCheckOptions,
  HealthIssueItem,
  HealthIssueRuleId,
  HealthIssueSeverity,
  LabelConsistencyFinding
} from '@shared/contracts'
import { runWithConcurrency } from './concurrency'
import {
  buildLowerStemKey,
  PATH_COLLATOR,
  resolveCompanionJsonPath,
  safeReadLabelFile,
  scanDirectoryWithLabelsAsync,
  SUPPORTED_IMAGE_EXTENSIONS
} from './fileUtils'

export const DEFAULT_HEALTH_CHECK_OPTIONS: Required<Omit<HealthCheckOptions, 'allowedLabels'>> = {
  minBoxSizePx: 4,
  minBoxAreaPx: 16,
  maxAspectRatio: 15,
  duplicateIouThreshold: 0.9,
  expectedShapeType: 'rectangle',
  ignoreEmptyLabelFiles: false
}

export const DEFAULT_MAX_HEALTH_ISSUES = 10000
const BOUNDS_EPSILON = 1e-3

export interface Bbox2D {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
  area: number
}

interface IndexedBox {
  shapeIndex: number
  label: string
  shapeType: string
  bbox: Bbox2D
  polygon?: Array<[number, number]>
}

interface LabelOccurrenceRef {
  imageFullpath: string
  relativePath: string
  fileName: string
  labelPath: string
  shapeIndex: number
}

const SEVERITY_ORDER: Record<HealthIssueSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2
}

function mapToSafeRecord(map: ReadonlyMap<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [key, value] of map.entries()) {
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return out
}

export function computeShapeBbox(points: unknown): Bbox2D | null {
  if (!Array.isArray(points) || points.length === 0) {
    return null
  }
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (let i = 0; i < points.length; i++) {
    const pt = points[i]
    if (!Array.isArray(pt) || pt.length < 2) {
      return null
    }
    const x = Number(pt[0])
    const y = Number(pt[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return null
    }
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }

  const width = maxX - minX
  const height = maxY - minY
  return {
    minX,
    minY,
    maxX,
    maxY,
    width,
    height,
    area: width * height
  }
}

export function computeBboxIoU(a: Bbox2D, b: Bbox2D): number {
  const interW = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)
  if (interW <= 0) {
    return 0
  }
  const interH = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)
  if (interH <= 0) {
    return 0
  }
  const interArea = interW * interH
  const unionArea = a.area + b.area - interArea
  if (unionArea <= 0) {
    return 0
  }
  return interArea / unionArea
}

function signedPolygonArea(pts: readonly [number, number][]): number {
  let sum = 0
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]
    const [x2, y2] = pts[(i + 1) % pts.length]
    sum += x1 * y2 - x2 * y1
  }
  return sum / 2
}

function normalizeCcwPolygon(pts: readonly [number, number][]): [number, number][] {
  const copy = pts.map(([x, y]): [number, number] => [x, y])
  return signedPolygonArea(copy) < 0 ? copy.reverse() : copy
}

function isConvexCcwPolygon(pts: readonly [number, number][]): boolean {
  if (pts.length < 3) {
    return false
  }
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const c = pts[(i + 2) % pts.length]
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
    if (cross < -1e-6) {
      return false
    }
  }
  return true
}

function clipPolygonAgainstEdge(
  subject: readonly [number, number][],
  edgeStart: [number, number],
  edgeEnd: [number, number]
): [number, number][] {
  if (subject.length === 0) {
    return []
  }
  const isInside = (p: [number, number]): boolean =>
    (edgeEnd[0] - edgeStart[0]) * (p[1] - edgeStart[1]) -
      (edgeEnd[1] - edgeStart[1]) * (p[0] - edgeStart[0]) >=
    -1e-9

  const intersect = (s: [number, number], e: [number, number]): [number, number] => {
    const dcX = edgeStart[0] - edgeEnd[0]
    const dcY = edgeStart[1] - edgeEnd[1]
    const dpX = s[0] - e[0]
    const dpY = s[1] - e[1]
    const n1 = edgeStart[0] * edgeEnd[1] - edgeStart[1] * edgeEnd[0]
    const n2 = s[0] * e[1] - s[1] * e[0]
    const denom = dcX * dpY - dcY * dpX
    if (Math.abs(denom) < 1e-12) {
      return e
    }
    return [(n1 * dpX - n2 * dcX) / denom, (n1 * dpY - n2 * dcY) / denom]
  }

  const output: [number, number][] = []
  let prev = subject[subject.length - 1]
  let prevInside = isInside(prev)

  for (let i = 0; i < subject.length; i++) {
    const curr = subject[i]
    const currInside = isInside(curr)
    if (currInside) {
      if (!prevInside) {
        output.push(intersect(prev, curr))
      }
      output.push(curr)
    } else if (prevInside) {
      output.push(intersect(prev, curr))
    }
    prev = curr
    prevInside = currInside
  }

  return output
}

/**
 * Computes exact IoU between two convex polygons (such as rotated boxes or rectangles)
 * via Sutherland-Hodgman polygon clipping.
 */
export function computeConvexPolygonIoU(
  polyA: readonly [number, number][],
  polyB: readonly [number, number][]
): number {
  const ccwA = normalizeCcwPolygon(polyA)
  const ccwB = normalizeCcwPolygon(polyB)
  const areaA = signedPolygonArea(ccwA)
  const areaB = signedPolygonArea(ccwB)
  if (areaA <= 0 || areaB <= 0) {
    return 0
  }

  let clipped = ccwA
  for (let i = 0; i < ccwB.length; i++) {
    clipped = clipPolygonAgainstEdge(clipped, ccwB[i], ccwB[(i + 1) % ccwB.length])
    if (clipped.length < 3) {
      return 0
    }
  }

  const interArea = Math.abs(signedPolygonArea(clipped))
  const unionArea = areaA + areaB - interArea
  if (unionArea <= 0) {
    return 0
  }
  return Math.max(0, Math.min(1, interArea / unionArea))
}

function getBoxPolygonVertices(item: IndexedBox): [number, number][] {
  if (item.polygon && item.polygon.length >= 3) {
    return item.polygon
  }
  const { minX, minY, maxX, maxY } = item.bbox
  return [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY]
  ]
}

function computeIndexedBoxIoU(a: IndexedBox, b: IndexedBox): number {
  const aabbIoU = computeBboxIoU(a.bbox, b.bbox)
  if (aabbIoU <= 0) {
    return 0
  }
  if (a.shapeType === 'rectangle' && b.shapeType === 'rectangle') {
    return aabbIoU
  }

  const polyA = normalizeCcwPolygon(getBoxPolygonVertices(a))
  const polyB = normalizeCcwPolygon(getBoxPolygonVertices(b))
  if (isConvexCcwPolygon(polyA) && isConvexCcwPolygon(polyB)) {
    return computeConvexPolygonIoU(polyA, polyB)
  }

  const areaA = Math.abs(signedPolygonArea(polyA))
  const areaB = Math.abs(signedPolygonArea(polyB))
  if (areaA <= 0 || areaB <= 0) {
    return 0
  }
  return aabbIoU * (Math.min(areaA, areaB) / Math.max(areaA, areaB))
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  const prev = new Array<number>(b.length + 1)
  const curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) {
    prev[j] = j
  }

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    const ca = a.charCodeAt(i - 1)
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    for (let j = 0; j <= b.length; j++) {
      prev[j] = curr[j]
    }
  }
  return prev[b.length]
}

/**
 * Returns true if two distinct label spellings look like an accidental 1-character typo
 * while avoiding noisy false positives on numeric-indexed classes like `cam1` vs `cam2`.
 */
export function isLikelyTypoPair(a: string, b: string): boolean {
  const la = a.toLowerCase()
  const lb = b.toLowerCase()
  if (la === lb || la.length < 3 || lb.length < 3) {
    return false
  }
  if (Math.abs(la.length - lb.length) > 1) {
    return false
  }
  // Ignore pairs that only differ by numeric suffix (e.g. class1 / class2, line_01 / line_02)
  const stemA = la.replace(/\d+$/, '')
  const stemB = lb.replace(/\d+$/, '')
  if (stemA === stemB && stemA.length > 0 && stemA !== la && stemB !== lb) {
    return false
  }
  return levenshteinDistance(la, lb) === 1
}

function getMinimumRequiredPoints(shapeType: string): number {
  switch (shapeType) {
    case 'point':
      return 1
    case 'polygon':
      return 3
    case 'rotation':
      return 4
    case 'rectangle':
    case 'line':
    case 'circle':
    case 'linestrip':
    default:
      return 2
  }
}

function normalizeOptions(raw?: HealthCheckOptions): {
  minBoxSizePx: number
  minBoxAreaPx: number
  maxAspectRatio: number
  duplicateIouThreshold: number
  expectedShapeType: string
  ignoreEmptyLabelFiles: boolean
  allowedLabelSet: Set<string>
} {
  const minBoxSizePx =
    typeof raw?.minBoxSizePx === 'number' &&
    Number.isFinite(raw.minBoxSizePx) &&
    raw.minBoxSizePx >= 0
      ? raw.minBoxSizePx
      : DEFAULT_HEALTH_CHECK_OPTIONS.minBoxSizePx
  const minBoxAreaPx =
    typeof raw?.minBoxAreaPx === 'number' &&
    Number.isFinite(raw.minBoxAreaPx) &&
    raw.minBoxAreaPx >= 0
      ? raw.minBoxAreaPx
      : DEFAULT_HEALTH_CHECK_OPTIONS.minBoxAreaPx
  const maxAspectRatio =
    typeof raw?.maxAspectRatio === 'number' &&
    Number.isFinite(raw.maxAspectRatio) &&
    raw.maxAspectRatio >= 1
      ? raw.maxAspectRatio
      : DEFAULT_HEALTH_CHECK_OPTIONS.maxAspectRatio
  const duplicateIouThreshold =
    typeof raw?.duplicateIouThreshold === 'number' &&
    Number.isFinite(raw.duplicateIouThreshold) &&
    raw.duplicateIouThreshold > 0 &&
    raw.duplicateIouThreshold <= 1
      ? raw.duplicateIouThreshold
      : DEFAULT_HEALTH_CHECK_OPTIONS.duplicateIouThreshold
  const expectedShapeType =
    typeof raw?.expectedShapeType === 'string'
      ? raw.expectedShapeType.trim()
      : DEFAULT_HEALTH_CHECK_OPTIONS.expectedShapeType
  const ignoreEmptyLabelFiles = raw?.ignoreEmptyLabelFiles === true
  const allowedLabelSet = new Set<string>(
    Array.isArray(raw?.allowedLabels)
      ? raw.allowedLabels
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
      : []
  )

  return {
    minBoxSizePx,
    minBoxAreaPx,
    maxAspectRatio,
    duplicateIouThreshold,
    expectedShapeType,
    ignoreEmptyLabelFiles,
    allowedLabelSet
  }
}

export async function runAnnotationHealthCheckAsync(
  dir: string,
  rawOptions?: HealthCheckOptions,
  maxIssues = DEFAULT_MAX_HEALTH_ISSUES
): Promise<AnnotationHealthReport> {
  const opts = normalizeOptions(rawOptions)
  const scanned = await scanDirectoryWithLabelsAsync(dir, SUPPORTED_IMAGE_EXTENSIONS)

  const issues: HealthIssueItem[] = []
  let issueSeq = 0
  const pushIssue = (item: Omit<HealthIssueItem, 'id'>): void => {
    issueSeq++
    issues.push({ id: `qa-${issueSeq}`, ...item })
  }

  // Map every image's directory + lowercased stem so case differences (e.g. .JSON) aren't flagged as orphan
  const matchedImageKeys = new Set<string>()
  for (let i = 0; i < scanned.imageFiles.length; i++) {
    matchedImageKeys.add(buildLowerStemKey(scanned.imageFiles[i]))
  }

  for (let i = 0; i < scanned.jsonFiles.length; i++) {
    const jsonPath = scanned.jsonFiles[i]
    if (!matchedImageKeys.has(buildLowerStemKey(jsonPath))) {
      const relativePath = path.relative(dir, jsonPath)
      pushIssue({
        ruleId: 'orphan_json',
        severity: 'warning',
        relativePath,
        fileName: path.basename(jsonPath),
        labelPath: jsonPath,
        message: '孤兒標註檔：找不到對應同名的圖片檔案'
      })
    }
  }

  // Track per-label occurrences for global consistency checks (case conflicts & typos)
  const labelOccurrences = new Map<string, LabelOccurrenceRef[]>()
  const unknownLabelsSeen = new Set<string>()

  const perFileResults = await runWithConcurrency(
    scanned.imageFiles,
    32,
    async (
      imagePath
    ): Promise<{
      issues: Omit<HealthIssueItem, 'id'>[]
      labels: Array<{ label: string; ref: LabelOccurrenceRef }>
      unknownLabels: string[]
    }> => {
      const fileIssues: Omit<HealthIssueItem, 'id'>[] = []
      const fileLabels: Array<{ label: string; ref: LabelOccurrenceRef }> = []
      const fileUnknownLabels: string[] = []

      const parsed = path.parse(imagePath)
      const labelPath = resolveCompanionJsonPath(
        imagePath,
        scanned.jsonFileSet,
        scanned.jsonFileByLowerKey
      )
      if (!labelPath) {
        return { issues: fileIssues, labels: fileLabels, unknownLabels: fileUnknownLabels }
      }

      const relativePath = path.relative(dir, imagePath)
      const fileName = parsed.base
      const readRes = await safeReadLabelFile(labelPath)

      if (!readRes.exists) {
        return { issues: fileIssues, labels: fileLabels, unknownLabels: fileUnknownLabels }
      }

      if (!readRes.ok || !readRes.data) {
        fileIssues.push({
          ruleId: 'corrupted_json',
          severity: 'error',
          relativePath,
          fileName,
          imageFullpath: imagePath,
          labelPath,
          message: `標註 JSON 損壞：${readRes.error || '無法解析檔案'}`
        })
        return { issues: fileIssues, labels: fileLabels, unknownLabels: fileUnknownLabels }
      }

      const doc = readRes.data
      const imgW = Number(doc.imageWidth)
      const imgH = Number(doc.imageHeight)
      const hasValidDims = Number.isFinite(imgW) && Number.isFinite(imgH) && imgW > 0 && imgH > 0

      if (!hasValidDims) {
        fileIssues.push({
          ruleId: 'invalid_image_dimensions',
          severity: 'error',
          relativePath,
          fileName,
          imageFullpath: imagePath,
          labelPath,
          message: `影像尺寸欄位異常（imageWidth=${String(doc.imageWidth)}, imageHeight=${String(doc.imageHeight)}）`
        })
      }

      if (doc.shapes.length === 0) {
        if (!opts.ignoreEmptyLabelFiles) {
          fileIssues.push({
            ruleId: 'empty_label_file',
            severity: 'info',
            relativePath,
            fileName,
            imageFullpath: imagePath,
            labelPath,
            message: '標註檔存在但 shapes 為空（0 個物件）'
          })
        }
        return { issues: fileIssues, labels: fileLabels, unknownLabels: fileUnknownLabels }
      }

      const validBoxes: IndexedBox[] = []

      for (let idx = 0; idx < doc.shapes.length; idx++) {
        const shape = doc.shapes[idx]
        if (!shape || typeof shape !== 'object') {
          fileIssues.push({
            ruleId: 'invalid_geometry',
            severity: 'error',
            relativePath,
            fileName,
            imageFullpath: imagePath,
            labelPath,
            shapeIndex: idx,
            message: `第 ${idx + 1} 個標註項目格式無效`
          })
          continue
        }

        const rawLabel = typeof shape.label === 'string' ? shape.label : ''
        const trimmedLabel = rawLabel.trim()

        if (trimmedLabel.length === 0) {
          fileIssues.push({
            ruleId: 'empty_or_whitespace_label',
            severity: 'error',
            relativePath,
            fileName,
            imageFullpath: imagePath,
            labelPath,
            shapeIndex: idx,
            label: rawLabel,
            message: `第 ${idx + 1} 個標註缺少類別名稱或僅含空白`
          })
        } else {
          if (rawLabel !== trimmedLabel) {
            fileIssues.push({
              ruleId: 'empty_or_whitespace_label',
              severity: 'error',
              relativePath,
              fileName,
              imageFullpath: imagePath,
              labelPath,
              shapeIndex: idx,
              label: rawLabel,
              message: `第 ${idx + 1} 個標註類別「${rawLabel}」前後含多餘空白`
            })
          }

          fileLabels.push({
            label: trimmedLabel,
            ref: {
              imageFullpath: imagePath,
              relativePath,
              fileName,
              labelPath,
              shapeIndex: idx
            }
          })

          if (opts.allowedLabelSet.size > 0 && !opts.allowedLabelSet.has(trimmedLabel)) {
            fileUnknownLabels.push(trimmedLabel)
            fileIssues.push({
              ruleId: 'unknown_label',
              severity: 'warning',
              relativePath,
              fileName,
              imageFullpath: imagePath,
              labelPath,
              shapeIndex: idx,
              label: trimmedLabel,
              message: `第 ${idx + 1} 個標註類別「${trimmedLabel}」不在設定檔類別清單中`
            })
          }
        }

        const shapeType = typeof shape.shape_type === 'string' ? shape.shape_type : ''
        if (opts.expectedShapeType && shapeType !== opts.expectedShapeType) {
          fileIssues.push({
            ruleId: 'unexpected_shape_type',
            severity: 'info',
            relativePath,
            fileName,
            imageFullpath: imagePath,
            labelPath,
            shapeIndex: idx,
            label: trimmedLabel || undefined,
            message: `第 ${idx + 1} 個標註形狀為「${shapeType || '未指定'}」（預期為 ${opts.expectedShapeType}）`
          })
        }

        const minPoints = getMinimumRequiredPoints(shapeType)
        if (!Array.isArray(shape.points) || shape.points.length < minPoints) {
          fileIssues.push({
            ruleId: 'invalid_geometry',
            severity: 'error',
            relativePath,
            fileName,
            imageFullpath: imagePath,
            labelPath,
            shapeIndex: idx,
            label: trimmedLabel || undefined,
            message: `第 ${idx + 1} 個標註點數不足（至少需 ${minPoints} 點）`
          })
          continue
        }

        const bbox = computeShapeBbox(shape.points)
        if (!bbox) {
          fileIssues.push({
            ruleId: 'invalid_geometry',
            severity: 'error',
            relativePath,
            fileName,
            imageFullpath: imagePath,
            labelPath,
            shapeIndex: idx,
            label: trimmedLabel || undefined,
            message: `第 ${idx + 1} 個標註包含無效或非數值座標`
          })
          continue
        }

        const isAreaShape =
          shapeType !== 'point' && shapeType !== 'line' && shapeType !== 'linestrip'
        if (isAreaShape && (bbox.width <= 0 || bbox.height <= 0)) {
          fileIssues.push({
            ruleId: 'invalid_geometry',
            severity: 'error',
            relativePath,
            fileName,
            imageFullpath: imagePath,
            labelPath,
            shapeIndex: idx,
            label: trimmedLabel || undefined,
            message: `第 ${idx + 1} 個標註框退化為零面積（${bbox.width.toFixed(1)} × ${bbox.height.toFixed(1)} px）`
          })
          continue
        }

        if (
          hasValidDims &&
          (bbox.minX < -BOUNDS_EPSILON ||
            bbox.minY < -BOUNDS_EPSILON ||
            bbox.maxX > imgW + BOUNDS_EPSILON ||
            bbox.maxY > imgH + BOUNDS_EPSILON)
        ) {
          fileIssues.push({
            ruleId: 'out_of_bounds',
            severity: 'error',
            relativePath,
            fileName,
            imageFullpath: imagePath,
            labelPath,
            shapeIndex: idx,
            label: trimmedLabel || undefined,
            message: `第 ${idx + 1} 個標註超出影像邊界（[${Math.round(bbox.minX)}, ${Math.round(bbox.minY)}]–[${Math.round(bbox.maxX)}, ${Math.round(bbox.maxY)}]，圖檔 ${imgW}×${imgH}）`
          })
        }

        if (isAreaShape) {
          if (
            bbox.width < opts.minBoxSizePx ||
            bbox.height < opts.minBoxSizePx ||
            bbox.area < opts.minBoxAreaPx
          ) {
            fileIssues.push({
              ruleId: 'tiny_box',
              severity: 'warning',
              relativePath,
              fileName,
              imageFullpath: imagePath,
              labelPath,
              shapeIndex: idx,
              label: trimmedLabel || undefined,
              message: `第 ${idx + 1} 個標註框過小（${bbox.width.toFixed(1)} × ${bbox.height.toFixed(1)} px，面積 ${Math.round(bbox.area)} px²）`
            })
          }

          const aspect = Math.max(bbox.width / bbox.height, bbox.height / bbox.width)
          if (aspect > opts.maxAspectRatio) {
            fileIssues.push({
              ruleId: 'extreme_aspect_ratio',
              severity: 'warning',
              relativePath,
              fileName,
              imageFullpath: imagePath,
              labelPath,
              shapeIndex: idx,
              label: trimmedLabel || undefined,
              message: `第 ${idx + 1} 個標註框長寬比異常（${aspect.toFixed(1)}:1，超過門檻 ${opts.maxAspectRatio}:1）`
            })
          }

          const polygon =
            shapeType !== 'rectangle' && shape.points.length >= 3
              ? shape.points.map((pt): [number, number] => [Number(pt[0]), Number(pt[1])])
              : undefined
          validBoxes.push({ shapeIndex: idx, label: trimmedLabel, shapeType, bbox, polygon })
        }
      }

      // Sweep-line pairwise IoU duplicate detection
      if (validBoxes.length >= 2) {
        validBoxes.sort((a, b) => a.bbox.minX - b.bbox.minX)
        for (let i = 0; i < validBoxes.length; i++) {
          const a = validBoxes[i]
          for (let j = i + 1; j < validBoxes.length; j++) {
            const b = validBoxes[j]
            if (b.bbox.minX >= a.bbox.maxX) {
              break
            }
            const iou = computeIndexedBoxIoU(a, b)
            if (iou >= opts.duplicateIouThreshold) {
              const sameClass = a.label === b.label
              const pct = Math.round(iou * 100)
              fileIssues.push({
                ruleId: 'duplicate_overlap',
                severity: 'warning',
                relativePath,
                fileName,
                imageFullpath: imagePath,
                labelPath,
                shapeIndex: b.shapeIndex,
                label: b.label || a.label || undefined,
                message: sameClass
                  ? `同類別重複標註：框 #${a.shapeIndex + 1} 與 #${b.shapeIndex + 1}（${a.label || '未命名'}）IoU 達 ${pct}%`
                  : `異類別高度重疊：框 #${a.shapeIndex + 1}（${a.label || '未命名'}）與 #${b.shapeIndex + 1}（${b.label || '未命名'}）IoU 達 ${pct}%`
              })
            }
          }
        }
      }

      return { issues: fileIssues, labels: fileLabels, unknownLabels: fileUnknownLabels }
    }
  )

  for (let i = 0; i < perFileResults.length; i++) {
    const res = perFileResults[i]
    for (let j = 0; j < res.issues.length; j++) {
      pushIssue(res.issues[j])
    }
    for (let j = 0; j < res.unknownLabels.length; j++) {
      unknownLabelsSeen.add(res.unknownLabels[j])
    }
    for (let j = 0; j < res.labels.length; j++) {
      const { label, ref } = res.labels[j]
      let list = labelOccurrences.get(label)
      if (!list) {
        list = []
        labelOccurrences.set(label, list)
      }
      list.push(ref)
    }
  }

  // Global label consistency findings
  const consistencyFindings: LabelConsistencyFinding[] = []

  if (unknownLabelsSeen.size > 0) {
    const sortedUnknown = Array.from(unknownLabelsSeen).sort(PATH_COLLATOR.compare)
    consistencyFindings.push({
      kind: 'unknown_label',
      labels: sortedUnknown,
      message: `發現 ${sortedUnknown.length} 個未定義於設定清單的類別：${sortedUnknown.join('、')}`
    })
  }

  // 1) Case-only conflicts (e.g. 'Cat' vs 'cat')
  const lowerGroups = new Map<string, string[]>()
  for (const label of labelOccurrences.keys()) {
    const lower = label.toLowerCase()
    let group = lowerGroups.get(lower)
    if (!group) {
      group = []
      lowerGroups.set(lower, group)
    }
    group.push(label)
  }

  for (const variants of lowerGroups.values()) {
    if (variants.length < 2) {
      continue
    }
    variants.sort((a, b) => {
      const diff = (labelOccurrences.get(b)?.length ?? 0) - (labelOccurrences.get(a)?.length ?? 0)
      return diff !== 0 ? diff : PATH_COLLATOR.compare(a, b)
    })
    const primary = variants[0]
    const primaryCount = labelOccurrences.get(primary)?.length ?? 0
    const summaryParts = variants.map((v) => `${v}(${labelOccurrences.get(v)?.length ?? 0})`)
    consistencyFindings.push({
      kind: 'case_conflict',
      labels: variants,
      message: `大小寫混用衝突：${summaryParts.join(' / ')}，建議統一為「${primary}」`
    })

    // Flag minority variants at file level (one issue per image+variant to avoid noise)
    for (let vi = 1; vi < variants.length; vi++) {
      const minorLabel = variants[vi]
      const refs = labelOccurrences.get(minorLabel) ?? []
      const seenFiles = new Set<string>()
      for (let ri = 0; ri < refs.length; ri++) {
        const ref = refs[ri]
        if (seenFiles.has(ref.imageFullpath)) {
          continue
        }
        seenFiles.add(ref.imageFullpath)
        pushIssue({
          ruleId: 'case_conflict',
          severity: 'warning',
          relativePath: ref.relativePath,
          fileName: ref.fileName,
          imageFullpath: ref.imageFullpath,
          labelPath: ref.labelPath,
          shapeIndex: ref.shapeIndex,
          label: minorLabel,
          message: `大小寫不一致：「${minorLabel}」與主標籤「${primary}」（${primaryCount} 次）衝突`
        })
      }
    }
  }

  // 2) Suspected 1-char typos across distinct lowercased labels
  const distinctLabels = Array.from(labelOccurrences.keys()).sort(PATH_COLLATOR.compare)
  const seenTypoPairs = new Set<string>()
  for (let i = 0; i < distinctLabels.length; i++) {
    for (let j = i + 1; j < distinctLabels.length; j++) {
      const a = distinctLabels[i]
      const b = distinctLabels[j]
      if (!isLikelyTypoPair(a, b)) {
        continue
      }
      const pairKey = `${a.toLowerCase()}\u0000${b.toLowerCase()}`
      if (seenTypoPairs.has(pairKey)) {
        continue
      }
      seenTypoPairs.add(pairKey)

      const countA = labelOccurrences.get(a)?.length ?? 0
      const countB = labelOccurrences.get(b)?.length ?? 0
      const [major, minor] = countA >= countB ? [a, b] : [b, a]
      consistencyFindings.push({
        kind: 'suspected_typo',
        labels: [major, minor],
        message: `疑似拼字相近：「${minor}」(${labelOccurrences.get(minor)?.length ?? 0}) 與「${major}」(${labelOccurrences.get(major)?.length ?? 0})`
      })

      const minorRefs = labelOccurrences.get(minor) ?? []
      const seenFiles = new Set<string>()
      for (let ri = 0; ri < minorRefs.length; ri++) {
        const ref = minorRefs[ri]
        if (seenFiles.has(ref.imageFullpath)) {
          continue
        }
        seenFiles.add(ref.imageFullpath)
        pushIssue({
          ruleId: 'suspected_typo',
          severity: 'info',
          relativePath: ref.relativePath,
          fileName: ref.fileName,
          imageFullpath: ref.imageFullpath,
          labelPath: ref.labelPath,
          shapeIndex: ref.shapeIndex,
          label: minor,
          message: `疑似拼字錯誤：「${minor}」與高頻標籤「${major}」僅差 1 字元`
        })
      }
    }
  }

  // Deterministic ordering: error -> warning -> info, then relativePath, then shapeIndex
  issues.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    if (sevDiff !== 0) {
      return sevDiff
    }
    const pathDiff = PATH_COLLATOR.compare(a.relativePath, b.relativePath)
    if (pathDiff !== 0) {
      return pathDiff
    }
    return (a.shapeIndex ?? -1) - (b.shapeIndex ?? -1)
  })

  const countsByRuleMap = new Map<HealthIssueRuleId, number>()
  const affectedImages = new Set<string>()
  let errorCount = 0
  let warningCount = 0
  let infoCount = 0

  for (let i = 0; i < issues.length; i++) {
    const item = issues[i]
    countsByRuleMap.set(item.ruleId, (countsByRuleMap.get(item.ruleId) ?? 0) + 1)
    if (item.imageFullpath) {
      affectedImages.add(item.imageFullpath)
    }
    if (item.severity === 'error') {
      errorCount++
    } else if (item.severity === 'warning') {
      warningCount++
    } else {
      infoCount++
    }
  }

  const totalIssues = issues.length
  const truncated = maxIssues > 0 && totalIssues > maxIssues
  const returnedIssues = truncated ? issues.slice(0, maxIssues) : issues

  return {
    ok: true,
    scannedImages: scanned.imageFiles.length,
    scannedJsonFiles: scanned.jsonFiles.length,
    affectedImagesCount: affectedImages.size,
    errorCount,
    warningCount,
    infoCount,
    countsByRule: mapToSafeRecord(countsByRuleMap),
    consistencyFindings,
    issues: returnedIssues,
    totalIssues,
    truncated
  }
}
