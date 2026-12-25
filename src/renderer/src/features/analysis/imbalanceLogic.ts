import {
  extractFolderKeyParts,
  formatCompositeKey,
  LABEL_STATUS_LABELED,
  LABEL_STATUS_UNLABELED,
  MISSING_FOLDER_SEGMENT
} from '@shared/analysisComposite'
import type { CompositeAxisSpec, FolderBucketSummary } from '@shared/contracts'

export type ImbalanceMetric =
  'imageCount' | 'objectCount' | 'hasLabelCount' | 'noLabelCount' | 'labeledRate'

export interface FolderLevelInfo {
  levelIndex: number
  uniqueCount: number
  sampleValues: string[]
  allValues: string[]
}

export interface CompositeKeyEntry {
  key: string
  parts: string[]
}

export interface HeatmapCellData {
  xIndex: number
  yIndex: number
  xKey: string
  yKey: string
  xParts: string[]
  yParts: string[]
  value: number
  imageCount: number
  objectCount: number
  hasLabelCount: number
  noLabelCount: number
  labeledRate: number
}

export interface ImbalanceMetrics {
  totalCells: number
  nonZeroCells: number
  zeroCellsCount: number
  sparseCellsCount: number
  coverageRate: number
  minNonZero: number | null
  maxValue: number
  meanValue: number
  imbalanceRatio: number | null
  giniCoefficient: number
}

export interface ImbalanceMatrixResult {
  xKeys: CompositeKeyEntry[]
  yKeys: CompositeKeyEntry[]
  cells: HeatmapCellData[]
  zeroCells: HeatmapCellData[]
  sparseCells: HeatmapCellData[]
  metrics: ImbalanceMetrics
  cartesianTruncated: { x: boolean; y: boolean }
}

export const MAX_CARTESIAN_AXIS_KEYS = 400

const NATURAL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function getOwnCount(record: Record<string, number>, key: string): number {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : 0
}

function compareParts(a: readonly string[], b: readonly string[]): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    if (a[i] === b[i]) {
      continue
    }
    // Always place missing-segment sentinel at the end for cleaner visual grouping
    if (a[i] === MISSING_FOLDER_SEGMENT) {
      return 1
    }
    if (b[i] === MISSING_FOLDER_SEGMENT) {
      return -1
    }
    const cmp = NATURAL_COLLATOR.compare(a[i], b[i])
    if (cmp !== 0) {
      return cmp
    }
  }
  return a.length - b.length
}

export function extractFolderLevelsInfo(
  buckets: readonly FolderBucketSummary[]
): FolderLevelInfo[] {
  let maxDepth = 0
  for (let i = 0; i < buckets.length; i++) {
    if (buckets[i].segments.length > maxDepth) {
      maxDepth = buckets[i].segments.length
    }
  }
  if (maxDepth === 0) {
    return []
  }

  const levelSets: Set<string>[] = Array.from({ length: maxDepth }, () => new Set<string>())
  for (let i = 0; i < buckets.length; i++) {
    const segs = buckets[i].segments
    for (let lv = 0; lv < maxDepth; lv++) {
      const value = lv < segs.length && segs[lv] ? segs[lv] : MISSING_FOLDER_SEGMENT
      levelSets[lv].add(value)
    }
  }

  return levelSets.map((valueSet, levelIndex) => {
    const allValues = Array.from(valueSet).sort((a, b) => {
      if (a === MISSING_FOLDER_SEGMENT) return 1
      if (b === MISSING_FOLDER_SEGMENT) return -1
      return NATURAL_COLLATOR.compare(a, b)
    })
    return {
      levelIndex,
      uniqueCount: allValues.length,
      sampleValues: allValues.slice(0, 3),
      allValues
    }
  })
}

export function getDefaultAxisSpecs(
  levelsInfo: readonly FolderLevelInfo[],
  allClasses: readonly string[]
): { xAxis: CompositeAxisSpec; yAxis: CompositeAxisSpec } {
  if (levelsInfo.length >= 2) {
    return {
      xAxis: { mode: 'folders', levels: [0] },
      yAxis: { mode: 'folders', levels: [1] }
    }
  }
  if (levelsInfo.length === 1) {
    return {
      xAxis: { mode: 'folders', levels: [0] },
      yAxis: { mode: allClasses.length > 0 ? 'class' : 'labelStatus', levels: [] }
    }
  }
  return {
    xAxis: { mode: 'labelStatus', levels: [] },
    yAxis: { mode: allClasses.length > 0 ? 'class' : 'labelStatus', levels: [] }
  }
}

export function describeAxisSpec(axis: CompositeAxisSpec): string {
  if (axis.mode === 'class') {
    return '標註類別'
  }
  if (axis.mode === 'labelStatus') {
    return '標註狀態'
  }
  if (axis.levels.length === 0) {
    return '未選擇階層'
  }
  return axis.levels.map((lv) => `第 ${lv + 1} 層`).join(' × ')
}

function buildCartesianKeys(
  levels: readonly number[],
  levelsInfo: readonly FolderLevelInfo[],
  maxKeys: number
): { entries: CompositeKeyEntry[]; truncated: boolean } {
  const valueLists = levels.map((lv) => {
    const info = levelsInfo[lv]
    return info && info.allValues.length > 0 ? info.allValues : [MISSING_FOLDER_SEGMENT]
  })

  let acc: string[][] = [[]]
  let truncated = false

  for (let d = 0; d < valueLists.length; d++) {
    const values = valueLists[d]
    const next: string[][] = []
    outer: for (let i = 0; i < acc.length; i++) {
      for (let j = 0; j < values.length; j++) {
        next.push([...acc[i], values[j]])
        if (next.length >= maxKeys) {
          if (i < acc.length - 1 || j < values.length - 1 || d < valueLists.length - 1) {
            truncated = true
          }
          break outer
        }
      }
    }
    acc = next
  }

  return {
    entries: acc.map((parts) => ({ key: formatCompositeKey(parts), parts })),
    truncated
  }
}

function collectAxisKeys(
  axis: CompositeAxisSpec,
  buckets: readonly FolderBucketSummary[],
  levelsInfo: readonly FolderLevelInfo[],
  sortedClasses: readonly string[],
  expandCartesian: boolean
): { entries: CompositeKeyEntry[]; truncated: boolean } {
  if (axis.mode === 'labelStatus') {
    return {
      entries: [
        { key: LABEL_STATUS_LABELED, parts: [LABEL_STATUS_LABELED] },
        { key: LABEL_STATUS_UNLABELED, parts: [LABEL_STATUS_UNLABELED] }
      ],
      truncated: false
    }
  }

  if (axis.mode === 'class') {
    return {
      entries: sortedClasses.map((label) => ({ key: label, parts: [label] })),
      truncated: false
    }
  }

  if (axis.levels.length === 0) {
    return { entries: [], truncated: false }
  }

  if (expandCartesian && axis.levels.length > 1) {
    return buildCartesianKeys(axis.levels, levelsInfo, MAX_CARTESIAN_AXIS_KEYS)
  }

  const partsMap = new Map<string, string[]>()
  for (let i = 0; i < buckets.length; i++) {
    const parts = extractFolderKeyParts(buckets[i].segments, axis.levels)
    const compositeId = parts.join('\u0000')
    if (!partsMap.has(compositeId)) {
      partsMap.set(compositeId, parts)
    }
  }

  const entries = Array.from(partsMap.values())
    .sort(compareParts)
    .map((parts) => ({ key: formatCompositeKey(parts), parts }))

  return { entries, truncated: false }
}

interface CellAccumulator {
  imageCount: number
  objectCount: number
  hasLabelCount: number
  noLabelCount: number
}

function addCellStats(
  grid: Map<string, CellAccumulator>,
  xId: string,
  yId: string,
  imageCount: number,
  objectCount: number,
  hasLabelCount: number,
  noLabelCount: number
): void {
  const pairId = `${xId}\u0001${yId}`
  let acc = grid.get(pairId)
  if (!acc) {
    acc = { imageCount: 0, objectCount: 0, hasLabelCount: 0, noLabelCount: 0 }
    grid.set(pairId, acc)
  }
  acc.imageCount += imageCount
  acc.objectCount += objectCount
  acc.hasLabelCount += hasLabelCount
  acc.noLabelCount += noLabelCount
}

function getBucketSliceEntries(
  bucket: FolderBucketSummary,
  axis: CompositeAxisSpec,
  sortedClasses: readonly string[]
): Array<{
  id: string
  imageCount: number
  objectCount: number
  hasLabelCount: number
  noLabelCount: number
  classFilter?: string
}> {
  if (axis.mode === 'folders') {
    const parts = extractFolderKeyParts(bucket.segments, axis.levels)
    return [
      {
        id: parts.join('\u0000'),
        imageCount: bucket.imageCount,
        objectCount: bucket.objectCount,
        hasLabelCount: bucket.hasLabelCount,
        noLabelCount: bucket.noLabelCount
      }
    ]
  }
  if (axis.mode === 'labelStatus') {
    return [
      {
        id: LABEL_STATUS_LABELED,
        imageCount: bucket.hasLabelCount,
        objectCount: bucket.objectCount,
        hasLabelCount: bucket.hasLabelCount,
        noLabelCount: 0
      },
      {
        id: LABEL_STATUS_UNLABELED,
        imageCount: bucket.noLabelCount,
        objectCount: 0,
        hasLabelCount: 0,
        noLabelCount: bucket.noLabelCount
      }
    ]
  }
  // axis.mode === 'class'
  return sortedClasses.map((label) => {
    const imgCount = getOwnCount(bucket.classCountsByImg, label)
    const objCount = getOwnCount(bucket.classCounts, label)
    return {
      id: label,
      imageCount: imgCount,
      objectCount: objCount,
      hasLabelCount: imgCount,
      noLabelCount: 0,
      classFilter: label
    }
  })
}

export function computeGiniCoefficient(values: readonly number[]): number {
  const n = values.length
  if (n <= 1) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  let sum = 0
  let weighted = 0
  for (let i = 0; i < n; i++) {
    const val = Math.max(0, sorted[i])
    sum += val
    weighted += (2 * (i + 1) - n - 1) * val
  }
  if (sum <= 0) {
    return 0
  }
  return Math.max(0, Math.min(1, weighted / (n * sum)))
}

export interface BuildImbalanceMatrixParams {
  buckets: readonly FolderBucketSummary[]
  allClasses: readonly string[]
  xAxis: CompositeAxisSpec
  yAxis: CompositeAxisSpec
  metric: ImbalanceMetric
  sparseThreshold: number
  expandCartesian?: boolean
  filterClass?: string
}

export function buildImbalanceMatrix(params: BuildImbalanceMatrixParams): ImbalanceMatrixResult {
  const {
    buckets,
    allClasses,
    xAxis,
    yAxis,
    metric,
    sparseThreshold,
    expandCartesian = false,
    filterClass = ''
  } = params

  const sortedClasses = [...allClasses].sort((a, b) => NATURAL_COLLATOR.compare(a, b))
  const levelsInfo = extractFolderLevelsInfo(buckets)

  const xCollected = collectAxisKeys(xAxis, buckets, levelsInfo, sortedClasses, expandCartesian)
  const yCollected = collectAxisKeys(yAxis, buckets, levelsInfo, sortedClasses, expandCartesian)

  const xKeys = xCollected.entries
  const yKeys = yCollected.entries

  if (xKeys.length === 0 || yKeys.length === 0) {
    return {
      xKeys,
      yKeys,
      cells: [],
      zeroCells: [],
      sparseCells: [],
      metrics: {
        totalCells: 0,
        nonZeroCells: 0,
        zeroCellsCount: 0,
        sparseCellsCount: 0,
        coverageRate: 0,
        minNonZero: null,
        maxValue: 0,
        meanValue: 0,
        imbalanceRatio: null,
        giniCoefficient: 0
      },
      cartesianTruncated: { x: xCollected.truncated, y: yCollected.truncated }
    }
  }

  const grid = new Map<string, CellAccumulator>()
  const applyExtraClassFilter =
    Boolean(filterClass) && xAxis.mode !== 'class' && yAxis.mode !== 'class'

  for (let i = 0; i < buckets.length; i++) {
    const bucket = buckets[i]
    const xSlices = getBucketSliceEntries(bucket, xAxis, sortedClasses)
    const ySlices = getBucketSliceEntries(bucket, yAxis, sortedClasses)

    for (let xi = 0; xi < xSlices.length; xi++) {
      const xs = xSlices[xi]
      for (let yi = 0; yi < ySlices.length; yi++) {
        const ys = ySlices[yi]

        let imgCount: number
        let objCount: number
        let hasLbl: number
        let noLbl: number

        if (xAxis.mode === 'class' && yAxis.mode === 'class') {
          if (xs.id !== ys.id) {
            continue
          }
          imgCount = xs.imageCount
          objCount = xs.objectCount
          hasLbl = xs.hasLabelCount
          noLbl = 0
        } else if (xAxis.mode === 'class' && yAxis.mode === 'labelStatus') {
          if (ys.id === LABEL_STATUS_UNLABELED) {
            continue
          }
          imgCount = xs.imageCount
          objCount = xs.objectCount
          hasLbl = xs.hasLabelCount
          noLbl = 0
        } else if (yAxis.mode === 'class' && xAxis.mode === 'labelStatus') {
          if (xs.id === LABEL_STATUS_UNLABELED) {
            continue
          }
          imgCount = ys.imageCount
          objCount = ys.objectCount
          hasLbl = ys.hasLabelCount
          noLbl = 0
        } else if (xAxis.mode === 'class') {
          imgCount = xs.imageCount
          objCount = xs.objectCount
          hasLbl = xs.hasLabelCount
          noLbl = 0
        } else if (yAxis.mode === 'class') {
          imgCount = ys.imageCount
          objCount = ys.objectCount
          hasLbl = ys.hasLabelCount
          noLbl = 0
        } else if (xAxis.mode === 'labelStatus' && yAxis.mode === 'labelStatus') {
          if (xs.id !== ys.id) {
            continue
          }
          if (applyExtraClassFilter) {
            if (xs.id === LABEL_STATUS_UNLABELED) {
              continue
            }
            imgCount = getOwnCount(bucket.classCountsByImg, filterClass)
            objCount = getOwnCount(bucket.classCounts, filterClass)
            hasLbl = imgCount
            noLbl = 0
          } else {
            imgCount = xs.imageCount
            objCount = xs.objectCount
            hasLbl = xs.hasLabelCount
            noLbl = xs.noLabelCount
          }
        } else if (xAxis.mode === 'labelStatus') {
          if (applyExtraClassFilter) {
            if (xs.id === LABEL_STATUS_UNLABELED) {
              continue
            }
            imgCount = getOwnCount(bucket.classCountsByImg, filterClass)
            objCount = getOwnCount(bucket.classCounts, filterClass)
            hasLbl = imgCount
            noLbl = 0
          } else {
            imgCount = xs.imageCount
            objCount = xs.objectCount
            hasLbl = xs.hasLabelCount
            noLbl = xs.noLabelCount
          }
        } else if (yAxis.mode === 'labelStatus') {
          if (applyExtraClassFilter) {
            if (ys.id === LABEL_STATUS_UNLABELED) {
              continue
            }
            imgCount = getOwnCount(bucket.classCountsByImg, filterClass)
            objCount = getOwnCount(bucket.classCounts, filterClass)
            hasLbl = imgCount
            noLbl = 0
          } else {
            imgCount = ys.imageCount
            objCount = ys.objectCount
            hasLbl = ys.hasLabelCount
            noLbl = ys.noLabelCount
          }
        } else {
          // Both X and Y are folder dimensions
          if (applyExtraClassFilter) {
            imgCount = getOwnCount(bucket.classCountsByImg, filterClass)
            objCount = getOwnCount(bucket.classCounts, filterClass)
            hasLbl = imgCount
            noLbl = 0
          } else {
            imgCount = bucket.imageCount
            objCount = bucket.objectCount
            hasLbl = bucket.hasLabelCount
            noLbl = bucket.noLabelCount
          }
        }

        if (imgCount === 0 && objCount === 0 && hasLbl === 0 && noLbl === 0) {
          continue
        }
        addCellStats(grid, xs.id, ys.id, imgCount, objCount, hasLbl, noLbl)
      }
    }
  }

  const cells: HeatmapCellData[] = []
  const zeroCells: HeatmapCellData[] = []
  const sparseCells: HeatmapCellData[] = []
  const statValues: number[] = []

  const effectiveThreshold = Math.max(0, Math.floor(sparseThreshold))
  let nonZeroCells = 0
  let minNonZero: number | null = null
  let maxValue = 0
  let sumValues = 0

  for (let yi = 0; yi < yKeys.length; yi++) {
    const yEntry = yKeys[yi]
    const yId = yEntry.parts.join('\u0000')
    for (let xi = 0; xi < xKeys.length; xi++) {
      const xEntry = xKeys[xi]
      const xId = xEntry.parts.join('\u0000')
      const acc = grid.get(`${xId}\u0001${yId}`)

      const imageCount = acc?.imageCount ?? 0
      const objectCount = acc?.objectCount ?? 0
      const hasLabelCount = acc?.hasLabelCount ?? 0
      const noLabelCount = acc?.noLabelCount ?? 0
      const labeledRate = imageCount > 0 ? Math.round((hasLabelCount / imageCount) * 1000) / 10 : 0

      let value: number
      switch (metric) {
        case 'objectCount':
          value = objectCount
          break
        case 'hasLabelCount':
          value = hasLabelCount
          break
        case 'noLabelCount':
          value = noLabelCount
          break
        case 'labeledRate':
          value = labeledRate
          break
        case 'imageCount':
        default:
          value = imageCount
          break
      }

      const cell: HeatmapCellData = {
        xIndex: xi,
        yIndex: yi,
        xKey: xEntry.key,
        yKey: yEntry.key,
        xParts: xEntry.parts,
        yParts: yEntry.parts,
        value,
        imageCount,
        objectCount,
        hasLabelCount,
        noLabelCount,
        labeledRate
      }

      cells.push(cell)

      const countForGap = metric === 'labeledRate' ? imageCount : value
      statValues.push(countForGap)
      sumValues += countForGap
      if (countForGap > maxValue) {
        maxValue = countForGap
      }

      if (countForGap === 0) {
        zeroCells.push(cell)
      } else {
        nonZeroCells++
        if (minNonZero === null || countForGap < minNonZero) {
          minNonZero = countForGap
        }
        if (effectiveThreshold > 0 && countForGap <= effectiveThreshold) {
          sparseCells.push(cell)
        }
      }
    }
  }

  // Sort sparse cells by ascending count so the rarest non-zero combinations appear first
  sparseCells.sort((a, b) => {
    const valA = metric === 'labeledRate' ? a.imageCount : a.value
    const valB = metric === 'labeledRate' ? b.imageCount : b.value
    if (valA !== valB) {
      return valA - valB
    }
    const cmpX = compareParts(a.xParts, b.xParts)
    return cmpX !== 0 ? cmpX : compareParts(a.yParts, b.yParts)
  })

  const totalCells = cells.length
  const coverageRate = totalCells > 0 ? Math.round((nonZeroCells / totalCells) * 1000) / 10 : 0
  const meanValue = totalCells > 0 ? Math.round((sumValues / totalCells) * 100) / 100 : 0
  const imbalanceRatio =
    minNonZero !== null && minNonZero > 0 ? Math.round((maxValue / minNonZero) * 100) / 100 : null

  return {
    xKeys,
    yKeys,
    cells,
    zeroCells,
    sparseCells,
    metrics: {
      totalCells,
      nonZeroCells,
      zeroCellsCount: zeroCells.length,
      sparseCellsCount: sparseCells.length,
      coverageRate,
      minNonZero,
      maxValue,
      meanValue,
      imbalanceRatio,
      giniCoefficient: Math.round(computeGiniCoefficient(statValues) * 1000) / 1000
    },
    cartesianTruncated: { x: xCollected.truncated, y: yCollected.truncated }
  }
}

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/

function escapeCsvField(value: string | number): string {
  const raw = String(value)
  const text = typeof value === 'string' && CSV_FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

export function formatGapListCsv(
  cells: readonly HeatmapCellData[],
  xLabel: string,
  yLabel: string
): string {
  const header = [
    xLabel,
    yLabel,
    '狀態',
    '圖片數',
    '已標註數',
    '未標註數',
    '標註物件數',
    '標註率(%)'
  ]
  const lines = [header.map(escapeCsvField).join(',')]
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i]
    const status = cell.imageCount === 0 ? '零樣本' : '稀疏樣本'
    lines.push(
      [
        cell.xKey,
        cell.yKey,
        status,
        cell.imageCount,
        cell.hasLabelCount,
        cell.noLabelCount,
        cell.objectCount,
        cell.labeledRate
      ]
        .map(escapeCsvField)
        .join(',')
    )
  }
  return lines.join('\n')
}
