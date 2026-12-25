import { DrilldownDialog } from '@renderer/components/analysis/drilldown-dialog'
import { GapListPanel } from '@renderer/components/analysis/gap-list-panel'
import { ImbalanceHeatmap } from '@renderer/components/analysis/imbalance-heatmap'
import { Button } from '@renderer/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@renderer/components/ui/card'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { Input } from '@renderer/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import {
  buildImbalanceMatrix,
  describeAxisSpec,
  extractFolderLevelsInfo,
  getDefaultAxisSpecs,
  type FolderLevelInfo,
  type HeatmapCellData,
  type ImbalanceMetric
} from '@renderer/features/analysis/imbalanceLogic'
import {
  clearWorkspaceFilters,
  setSelectedFilePath,
  setWorkspaceDirectory
} from '@renderer/features/workspace/workspaceSlice'
import { clearImagePrefetchCache } from '@renderer/lib/imagePrefetchCache'
import { useAppDispatch } from '@renderer/store/hooks'
import type {
  CompositeAxisMode,
  CompositeAxisSpec,
  FileDetailForAnalysis,
  FileDetailItem,
  FolderBucketSummary
} from '@shared/contracts'
import { ArrowLeftRight, Info } from 'lucide-react'
import React, { useCallback, useMemo, useState } from 'react'

export interface ImbalanceAnalysisViewProps {
  selectedDir: string
  folderBuckets: readonly FolderBucketSummary[]
  allClasses: readonly string[]
  fallbackDataset: readonly FileDetailForAnalysis[]
  onNavigateToLabeler?: () => void
}

const METRIC_OPTIONS: Array<{ value: ImbalanceMetric; label: string }> = [
  { value: 'imageCount', label: '圖片數' },
  { value: 'objectCount', label: '標註物件數' },
  { value: 'hasLabelCount', label: '已標註圖片數' },
  { value: 'noLabelCount', label: '未標註圖片數' },
  { value: 'labeledRate', label: '已標註率 (%)' }
]

const ALL_CLASSES_VALUE = '__all_classes__'

function getGiniLabel(gini: number): { text: string; className: string } {
  if (gini < 0.2) {
    return { text: '分布均衡', className: 'text-emerald-600 dark:text-emerald-400' }
  }
  if (gini < 0.45) {
    return { text: '中度失衡', className: 'text-amber-600 dark:text-amber-400' }
  }
  return { text: '高度失衡', className: 'text-rose-600 dark:text-rose-400' }
}

interface AxisConfiguratorProps {
  label: string
  axis: CompositeAxisSpec
  levelsInfo: readonly FolderLevelInfo[]
  hasClasses: boolean
  onChange: (next: CompositeAxisSpec) => void
}

const AxisConfigurator: React.FC<AxisConfiguratorProps> = ({
  label,
  axis,
  levelsInfo,
  hasClasses,
  onChange
}) => {
  const handleModeChange = (mode: CompositeAxisMode): void => {
    if (mode === 'folders') {
      const defaultLevel = levelsInfo.length > 0 ? [levelsInfo[0].levelIndex] : []
      onChange({ mode: 'folders', levels: defaultLevel })
      return
    }
    onChange({ mode, levels: [] })
  }

  const handleToggleLevel = (levelIndex: number): void => {
    if (axis.mode !== 'folders') {
      return
    }
    const exists = axis.levels.includes(levelIndex)
    if (exists) {
      // Keep at least one level selected
      if (axis.levels.length <= 1) {
        return
      }
      onChange({
        mode: 'folders',
        levels: axis.levels.filter((lv) => lv !== levelIndex)
      })
    } else {
      onChange({
        mode: 'folders',
        levels: [...axis.levels, levelIndex].sort((a, b) => a - b)
      })
    }
  }

  return (
    <div className="flex flex-col gap-1.5 min-w-[220px]">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold text-muted-foreground whitespace-nowrap">
          {label}
        </span>
        <Select
          value={axis.mode}
          onValueChange={(val) => handleModeChange(val as CompositeAxisMode)}
        >
          <SelectTrigger className="h-8 w-[132px] text-xs" aria-label={`${label}維度類型`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {levelsInfo.length > 0 && <SelectItem value="folders">資料夾階層</SelectItem>}
            {hasClasses && <SelectItem value="class">標註類別</SelectItem>}
            <SelectItem value="labelStatus">標註狀態</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {axis.mode === 'folders' && levelsInfo.length > 0 && (
        <div
          className="flex flex-wrap items-center gap-1"
          role="group"
          aria-label={`${label}資料夾階層`}
        >
          {levelsInfo.map((info) => {
            const selected = axis.levels.includes(info.levelIndex)
            const preview = info.sampleValues.join(', ')
            return (
              <button
                key={info.levelIndex}
                type="button"
                aria-pressed={selected}
                onClick={() => handleToggleLevel(info.levelIndex)}
                title={`第 ${info.levelIndex + 1} 層（共 ${info.uniqueCount} 種：${preview}）`}
                className={`px-2 py-0.5 rounded text-xs border transition-colors ${
                  selected
                    ? 'bg-primary text-primary-foreground border-primary font-medium'
                    : 'bg-background text-muted-foreground hover:text-foreground hover:border-foreground/40'
                }`}
              >
                第 {info.levelIndex + 1} 層
                <span className="ml-1 opacity-75 text-[10px]">({info.uniqueCount})</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export const ImbalanceAnalysisView: React.FC<ImbalanceAnalysisViewProps> = ({
  selectedDir,
  folderBuckets,
  allClasses,
  fallbackDataset,
  onNavigateToLabeler
}) => {
  const dispatch = useAppDispatch()

  const levelsInfo = useMemo(() => extractFolderLevelsInfo(folderBuckets), [folderBuckets])

  const defaultSpecs = useMemo(
    () => getDefaultAxisSpecs(levelsInfo, allClasses),
    [levelsInfo, allClasses]
  )

  const [xAxis, setXAxis] = useState<CompositeAxisSpec>(defaultSpecs.xAxis)
  const [yAxis, setYAxis] = useState<CompositeAxisSpec>(defaultSpecs.yAxis)
  const [metric, setMetric] = useState<ImbalanceMetric>('imageCount')
  const [sparseThreshold, setSparseThreshold] = useState<number>(5)
  const [expandCartesian, setExpandCartesian] = useState<boolean>(false)
  const [filterClass, setFilterClass] = useState<string>('')
  const [selectedCell, setSelectedCell] = useState<HeatmapCellData | null>(null)
  const [drilldownOpen, setDrilldownOpen] = useState<boolean>(false)

  const [prevResetKey, setPrevResetKey] = useState({ selectedDir, defaultSpecs })

  // Reset axis specs when a new directory or folder structure is loaded
  if (prevResetKey.selectedDir !== selectedDir || prevResetKey.defaultSpecs !== defaultSpecs) {
    setPrevResetKey({ selectedDir, defaultSpecs })
    setXAxis(defaultSpecs.xAxis)
    setYAxis(defaultSpecs.yAxis)
    setFilterClass('')
    setSelectedCell(null)
    setDrilldownOpen(false)
  }

  const canFilterByClass = allClasses.length > 0 && xAxis.mode !== 'class' && yAxis.mode !== 'class'
  const hasMultiLevelAxis =
    (xAxis.mode === 'folders' && xAxis.levels.length > 1) ||
    (yAxis.mode === 'folders' && yAxis.levels.length > 1)

  const matrix = useMemo(
    () =>
      buildImbalanceMatrix({
        buckets: folderBuckets,
        allClasses,
        xAxis,
        yAxis,
        metric,
        sparseThreshold,
        expandCartesian: hasMultiLevelAxis && expandCartesian,
        filterClass: canFilterByClass ? filterClass : ''
      }),
    [
      folderBuckets,
      allClasses,
      xAxis,
      yAxis,
      metric,
      sparseThreshold,
      hasMultiLevelAxis,
      expandCartesian,
      canFilterByClass,
      filterClass
    ]
  )

  const xAxisTitle = useMemo(() => describeAxisSpec(xAxis), [xAxis])
  const yAxisTitle = useMemo(() => describeAxisSpec(yAxis), [yAxis])

  const selectedCellKey = selectedCell ? `${selectedCell.xKey}\u0001${selectedCell.yKey}` : null

  const handleSelectCell = useCallback((cell: HeatmapCellData): void => {
    setSelectedCell(cell)
    setDrilldownOpen(true)
  }, [])

  const handleSwapAxes = useCallback((): void => {
    setXAxis(yAxis)
    setYAxis(xAxis)
    setSelectedCell(null)
  }, [xAxis, yAxis])

  const handleOpenInLabeler = useCallback(
    async (
      files: FileDetailItem[],
      focusFilePath?: string,
      workspaceDir?: string
    ): Promise<void> => {
      clearImagePrefetchCache()
      dispatch(clearWorkspaceFilters())
      dispatch(setWorkspaceDirectory({ dir: workspaceDir || selectedDir, files }))
      const targetPath = focusFilePath || files[0]?.fullpath || ''
      if (targetPath) {
        dispatch(setSelectedFilePath(targetPath))
      }
      if (onNavigateToLabeler) {
        onNavigateToLabeler()
      } else {
        window.location.hash = '#/'
      }
    },
    [dispatch, selectedDir, onNavigateToLabeler]
  )

  const giniStatus = getGiniLabel(matrix.metrics.giniCoefficient)

  if (folderBuckets.length === 0) {
    return (
      <Card className="p-8 text-center">
        <p className="text-sm font-medium">目前資料集摘要缺少資料夾階層資訊</p>
        <p className="text-xs text-muted-foreground mt-1">
          請重新點擊「Read File」載入資料集資料夾以產生複合鍵失衡分析。
        </p>
      </Card>
    )
  }

  return (
    <div className="flex flex-col gap-4 pb-4">
      {/* Composite key controls */}
      <Card>
        <CardContent className="p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-start gap-3">
            <AxisConfigurator
              label="X 軸複合鍵"
              axis={xAxis}
              levelsInfo={levelsInfo}
              hasClasses={allClasses.length > 0}
              onChange={setXAxis}
            />

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-2 mt-0 self-start"
              onClick={handleSwapAxes}
              title="交換 X / Y 軸"
              aria-label="交換 X 與 Y 軸"
            >
              <ArrowLeftRight className="h-3.5 w-3.5" />
            </Button>

            <AxisConfigurator
              label="Y 軸複合鍵"
              axis={yAxis}
              levelsInfo={levelsInfo}
              hasClasses={allClasses.length > 0}
              onChange={setYAxis}
            />

            <div className="flex flex-wrap items-center gap-3 ml-auto">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-muted-foreground whitespace-nowrap">指標</span>
                <Select value={metric} onValueChange={(val) => setMetric(val as ImbalanceMetric)}>
                  <SelectTrigger className="h-8 w-[132px] text-xs" aria-label="熱力圖指標">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {METRIC_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {canFilterByClass && (
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground whitespace-nowrap">類別</span>
                  <Select
                    value={filterClass || ALL_CLASSES_VALUE}
                    onValueChange={(val) => setFilterClass(val === ALL_CLASSES_VALUE ? '' : val)}
                  >
                    <SelectTrigger className="h-8 w-[124px] text-xs" aria-label="篩選類別">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL_CLASSES_VALUE}>全部類別</SelectItem>
                      {allClasses.map((cls) => (
                        <SelectItem key={cls} value={cls}>
                          {cls}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="sparse-threshold-input"
                  className="text-xs text-muted-foreground whitespace-nowrap"
                >
                  稀疏門檻 ≤
                </label>
                <Input
                  id="sparse-threshold-input"
                  type="number"
                  min={0}
                  max={99999}
                  value={sparseThreshold}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10)
                    setSparseThreshold(Number.isNaN(parsed) ? 0 : Math.max(0, parsed))
                  }}
                  className="h-8 w-16 text-xs text-center"
                />
              </div>
            </div>
          </div>

          {/* Secondary options & hierarchy hint */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t text-xs text-muted-foreground">
            <div className="flex items-center gap-1.5 min-w-0">
              <Info className="h-3.5 w-3.5 flex-none" />
              <span className="truncate">
                偵測到 {levelsInfo.length} 層資料夾階層：
                {levelsInfo.length > 0
                  ? levelsInfo
                      .map((lv) => `第${lv.levelIndex + 1}層(${lv.sampleValues.join('/')})`)
                      .join(' → ')
                  : '所有圖片位於根目錄'}
              </span>
            </div>

            {hasMultiLevelAxis && (
              <label className="flex items-center gap-1.5 cursor-pointer select-none text-foreground">
                <Checkbox
                  checked={expandCartesian}
                  onCheckedChange={(checked) => setExpandCartesian(checked === true)}
                />
                <span>展開多層複合軸完整笛卡兒積（補齊未出現組合）</span>
              </label>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Imbalance KPI strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">組合總數 / 覆蓋率</div>
          <div className="text-lg font-bold mt-0.5">
            {matrix.metrics.totalCells}
            <span className="text-xs font-normal text-muted-foreground ml-1.5">
              ({matrix.metrics.coverageRate}%)
            </span>
          </div>
        </Card>

        <Card className="p-3">
          <div className="text-xs text-muted-foreground">零樣本缺口</div>
          <div
            className={`text-lg font-bold mt-0.5 ${
              matrix.metrics.zeroCellsCount > 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {matrix.metrics.zeroCellsCount}
          </div>
        </Card>

        <Card className="p-3">
          <div className="text-xs text-muted-foreground">稀疏組合 (1–{sparseThreshold})</div>
          <div
            className={`text-lg font-bold mt-0.5 ${
              matrix.metrics.sparseCellsCount > 0 ? 'text-amber-600 dark:text-amber-400' : ''
            }`}
          >
            {matrix.metrics.sparseCellsCount}
          </div>
        </Card>

        <Card className="p-3">
          <div className="text-xs text-muted-foreground">最大 / 最小非零比</div>
          <div className="text-lg font-bold mt-0.5">
            {matrix.metrics.imbalanceRatio !== null ? `${matrix.metrics.imbalanceRatio}x` : '—'}
          </div>
          <div className="text-[11px] text-muted-foreground">
            Max {matrix.metrics.maxValue} / Min {matrix.metrics.minNonZero ?? 0}
          </div>
        </Card>

        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Gini 失衡係數</div>
          <div className="text-lg font-bold mt-0.5">
            {matrix.metrics.giniCoefficient.toFixed(3)}
          </div>
          <div className={`text-[11px] font-medium ${giniStatus.className}`}>{giniStatus.text}</div>
        </Card>
      </div>

      {(matrix.cartesianTruncated.x || matrix.cartesianTruncated.y) && (
        <div className="px-3 py-2 rounded-md border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs">
          笛卡兒積組合數量超過單軸上限（400），已自動截斷以確保渲染效能。建議減少單軸選擇的階層數或關閉笛卡兒積展開。
        </div>
      )}

      {/* Main content: Heatmap + Zero/Sparse Gap List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <Card className="lg:col-span-8 flex flex-col">
          <CardHeader className="pb-2 flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">
                複合鍵分布熱力圖（{xAxisTitle} × {yAxisTitle}）
              </CardTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                紅底標示為 0 樣本缺口；點擊任一格可下鑽檢視圖片清單並前往標註
              </p>
            </div>
          </CardHeader>
          <CardContent className="pt-0 flex-1">
            <ImbalanceHeatmap
              xKeys={matrix.xKeys}
              yKeys={matrix.yKeys}
              cells={matrix.cells}
              metric={metric}
              xAxisTitle={xAxisTitle}
              yAxisTitle={yAxisTitle}
              selectedCellKey={selectedCellKey}
              onSelectCell={handleSelectCell}
            />
          </CardContent>
        </Card>

        <Card className="lg:col-span-4 flex flex-col p-4">
          <GapListPanel
            zeroCells={matrix.zeroCells}
            sparseCells={matrix.sparseCells}
            sparseThreshold={sparseThreshold}
            metric={metric}
            xAxisTitle={xAxisTitle}
            yAxisTitle={yAxisTitle}
            selectedCellKey={selectedCellKey}
            onSelectCell={handleSelectCell}
          />
        </Card>
      </div>

      {/* Click-to-drilldown dialog */}
      <DrilldownDialog
        open={drilldownOpen}
        onOpenChange={setDrilldownOpen}
        cell={selectedCell}
        selectedDir={selectedDir}
        xAxis={xAxis}
        yAxis={yAxis}
        xAxisTitle={xAxisTitle}
        yAxisTitle={yAxisTitle}
        filterClass={canFilterByClass ? filterClass : ''}
        fallbackDataset={fallbackDataset}
        onOpenInLabeler={handleOpenInLabeler}
      />
    </div>
  )
}
