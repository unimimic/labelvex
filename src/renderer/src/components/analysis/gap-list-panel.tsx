import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import {
  formatGapListCsv,
  type HeatmapCellData,
  type ImbalanceMetric
} from '@renderer/features/analysis/imbalanceLogic'
import { useVirtualizer } from '@tanstack/react-virtual'
import { AlertTriangle, Check, Copy, Download, Search } from 'lucide-react'
import React, { type JSX, memo, useMemo, useRef, useState } from 'react'

export type GapFilterTab = 'zero' | 'sparse' | 'all'

export interface GapListPanelProps {
  zeroCells: readonly HeatmapCellData[]
  sparseCells: readonly HeatmapCellData[]
  sparseThreshold: number
  metric: ImbalanceMetric
  xAxisTitle: string
  yAxisTitle: string
  selectedCellKey?: string | null
  onSelectCell: (cell: HeatmapCellData) => void
}

function getValueUnit(metric: ImbalanceMetric): string {
  switch (metric) {
    case 'objectCount':
      return '物件'
    case 'hasLabelCount':
      return '已標'
    case 'noLabelCount':
      return '未標'
    case 'labeledRate':
    case 'imageCount':
    default:
      return '張'
  }
}

const GapListPanelInner: React.FC<GapListPanelProps> = ({
  zeroCells,
  sparseCells,
  sparseThreshold,
  metric,
  xAxisTitle,
  yAxisTitle,
  selectedCellKey,
  onSelectCell
}) => {
  const [activeTab, setActiveTab] = useState<GapFilterTab>('all')
  const [searchTerm, setSearchTerm] = useState('')
  const [copied, setCopied] = useState(false)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)

  const unit = getValueUnit(metric)

  const combinedCells = useMemo(() => {
    if (activeTab === 'zero') {
      return zeroCells
    }
    if (activeTab === 'sparse') {
      return sparseCells
    }
    return [...zeroCells, ...sparseCells]
  }, [activeTab, zeroCells, sparseCells])

  const filteredCells = useMemo(() => {
    const q = searchTerm.trim().toLowerCase()
    if (!q) {
      return combinedCells
    }
    return combinedCells.filter(
      (cell) => cell.xKey.toLowerCase().includes(q) || cell.yKey.toLowerCase().includes(q)
    )
  }, [combinedCells, searchTerm])

  const shouldVirtualize = filteredCells.length > 80

  const rowVirtualizer = useVirtualizer({
    count: shouldVirtualize ? filteredCells.length : 0,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 56,
    overscan: 8,
    initialRect: { width: 320, height: 320 }
  })

  const handleCopyList = async (): Promise<void> => {
    if (filteredCells.length === 0) {
      return
    }
    const text = filteredCells
      .map((cell) => {
        const displayCount = metric === 'labeledRate' ? cell.imageCount : cell.value
        const tag = displayCount === 0 ? '[零樣本]' : `[稀疏:${displayCount}${unit}]`
        return `${tag} ${cell.xKey} × ${cell.yKey}`
      })
      .join('\n')
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  }

  const handleExportCsv = (): void => {
    if (filteredCells.length === 0) {
      return
    }
    const csv = `\uFEFF${formatGapListCsv(filteredCells, xAxisTitle, yAxisTitle)}`
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'imbalance-gaps.csv'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const totalGapCount = zeroCells.length + sparseCells.length

  return (
    <div className="flex flex-col h-full min-h-[340px]">
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <AlertTriangle className="h-4 w-4 text-amber-500 flex-none" />
          <h3 className="text-sm font-semibold truncate">零樣本與稀疏清單</h3>
        </div>
        <div className="flex items-center gap-1 flex-none">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={filteredCells.length === 0}
            onClick={() => void handleCopyList()}
            title="複製目前缺口清單"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 mr-1" />
            ) : (
              <Copy className="h-3.5 w-3.5 mr-1" />
            )}
            {copied ? '已複製' : '複製'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={filteredCells.length === 0}
            onClick={handleExportCsv}
            title="匯出 CSV 檔案"
          >
            <Download className="h-3.5 w-3.5 mr-1" />
            CSV
          </Button>
        </div>
      </div>

      {/* Filter tabs */}
      <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-muted/60 mb-2 text-xs">
        <button
          type="button"
          className={`py-1 px-2 rounded transition-colors font-medium ${
            activeTab === 'all'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('all')}
        >
          全部 ({totalGapCount})
        </button>
        <button
          type="button"
          className={`py-1 px-2 rounded transition-colors font-medium ${
            activeTab === 'zero'
              ? 'bg-background text-rose-600 dark:text-rose-400 shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('zero')}
        >
          零樣本 ({zeroCells.length})
        </button>
        <button
          type="button"
          className={`py-1 px-2 rounded transition-colors font-medium ${
            activeTab === 'sparse'
              ? 'bg-background text-amber-600 dark:text-amber-400 shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => setActiveTab('sparse')}
        >
          ≤{sparseThreshold} ({sparseCells.length})
        </button>
      </div>

      {/* Search */}
      <div className="relative mb-2">
        <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <Input
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          placeholder="搜尋複合鍵名稱..."
          aria-label="搜尋缺口複合鍵"
          className="h-8 pl-8 text-xs"
        />
      </div>

      {/* List body */}
      {filteredCells.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center text-xs text-muted-foreground p-4 border rounded-md border-dashed">
          {totalGapCount === 0 ? (
            <>
              <p className="font-medium text-emerald-600 dark:text-emerald-400">
                目前無零樣本或稀疏組合
              </p>
              <p className="mt-1">所有複合鍵組合皆高於門檻（&gt; {sparseThreshold}）</p>
            </>
          ) : searchTerm.trim() ? (
            <p>沒有符合「{searchTerm.trim()}」的缺口組合</p>
          ) : (
            <p>
              {activeTab === 'zero' ? '目前無零樣本組合' : `目前無 ≤${sparseThreshold} 的稀疏組合`}
            </p>
          )}
        </div>
      ) : (
        <div
          ref={scrollContainerRef}
          className="flex-1 min-h-0 overflow-auto border rounded-md"
          data-testid="gap-list-scroll"
        >
          {(() => {
            const renderGapRow = (
              cell: HeatmapCellData,
              style?: React.CSSProperties
            ): JSX.Element => {
              const displayCount = metric === 'labeledRate' ? cell.imageCount : cell.value
              const isZero = displayCount === 0
              const cellKey = `${cell.xKey}\u0001${cell.yKey}`
              const isSelected = Boolean(selectedCellKey && selectedCellKey === cellKey)

              return (
                <button
                  key={`${cell.xIndex}:${cell.yIndex}`}
                  type="button"
                  onClick={() => onSelectCell(cell)}
                  style={style}
                  className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 border-b transition-colors hover:bg-accent/60 ${
                    isSelected ? 'bg-accent/80' : ''
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-xs font-medium truncate"
                      title={`${cell.xKey} × ${cell.yKey}`}
                    >
                      {cell.xKey} <span className="text-muted-foreground">×</span> {cell.yKey}
                    </div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {isZero
                        ? '點擊檢視缺口條件'
                        : `已標 ${cell.hasLabelCount} / 未標 ${cell.noLabelCount} · 點擊下鑽`}
                    </div>
                  </div>
                  <span
                    className={`flex-none px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                      isZero
                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {isZero ? '0 樣本' : `${displayCount} ${unit}`}
                  </span>
                </button>
              )
            }

            if (shouldVirtualize) {
              return (
                <div
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative'
                  }}
                >
                  {rowVirtualizer.getVirtualItems().map((virtualRow) =>
                    renderGapRow(filteredCells[virtualRow.index], {
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`
                    })
                  )}
                </div>
              )
            }

            return <div>{filteredCells.map((cell) => renderGapRow(cell))}</div>
          })()}
        </div>
      )}
    </div>
  )
}

export const GapListPanel = memo(GapListPanelInner)
