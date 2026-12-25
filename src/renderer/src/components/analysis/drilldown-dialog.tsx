import { Button } from '@renderer/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@renderer/components/ui/dialog'
import { Input } from '@renderer/components/ui/input'
import type { HeatmapCellData } from '@renderer/features/analysis/imbalanceLogic'
import {
  extractFolderSegmentsFromRelativePath,
  matchesDrilldownCriteria
} from '@shared/analysisComposite'
import type {
  AnalysisDrilldownRequest,
  CompositeAxisSpec,
  FileDetailForAnalysis,
  FileDetailItem
} from '@shared/contracts'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  AlertCircle,
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Search
} from 'lucide-react'
import React, { type JSX, useEffect, useMemo, useRef, useState } from 'react'

export type DrilldownStatusFilter = 'all' | 'labeled' | 'unlabeled' | 'corrupted'

export interface DrilldownDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  cell: HeatmapCellData | null
  selectedDir: string
  xAxis: CompositeAxisSpec
  yAxis: CompositeAxisSpec
  xAxisTitle: string
  yAxisTitle: string
  filterClass: string
  fallbackDataset: readonly FileDetailForAnalysis[]
  onOpenInLabeler: (
    files: FileDetailItem[],
    focusFilePath?: string,
    workspaceDir?: string
  ) => Promise<void>
}

export const DrilldownDialog: React.FC<DrilldownDialogProps> = ({
  open,
  onOpenChange,
  cell,
  selectedDir,
  xAxis,
  yAxis,
  xAxisTitle,
  yAxisTitle,
  filterClass,
  fallbackDataset,
  onOpenInLabeler
}) => {
  const [files, setFiles] = useState<FileDetailItem[]>([])
  const [totalMatched, setTotalMatched] = useState(0)
  const [truncated, setTruncated] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isOpeningWorkspace, setIsOpeningWorkspace] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [statusFilter, setStatusFilter] = useState<DrilldownStatusFilter>('all')
  const [copied, setCopied] = useState(false)

  const listScrollRef = useRef<HTMLDivElement | null>(null)

  const drilldownRequest = useMemo<AnalysisDrilldownRequest | null>(() => {
    if (!cell) {
      return null
    }
    return {
      dir: selectedDir,
      xAxis,
      yAxis,
      xKeyParts: cell.xParts,
      yKeyParts: cell.yParts,
      filterClass: filterClass || undefined
    }
  }, [cell, selectedDir, xAxis, yAxis, filterClass])

  useEffect(() => {
    if (!open || !cell || !drilldownRequest) {
      return
    }
    setSearchTerm('')
    setStatusFilter('all')
    setError(null)

    if (cell.imageCount === 0) {
      setFiles([])
      setTotalMatched(0)
      setTruncated(false)
      setIsLoading(false)
      return
    }

    let cancelled = false

    const loadFiles = async (): Promise<void> => {
      setIsLoading(true)
      try {
        if (typeof window.api?.queryAnalysisDrilldown === 'function') {
          const response = await window.api.queryAnalysisDrilldown(drilldownRequest)
          if (cancelled) {
            return
          }
          if (response.ok) {
            setFiles(response.files)
            setTotalMatched(response.totalMatched)
            setTruncated(response.truncated)
            setIsLoading(false)
            return
          }
          if (fallbackDataset.length === 0) {
            setFiles([])
            setTotalMatched(0)
            setTruncated(false)
            setError(response.error || '查詢下鑽圖片失敗')
            setIsLoading(false)
            return
          }
        }

        // Fallback to in-memory dataset when present
        const matched: FileDetailItem[] = []
        for (let i = 0; i < fallbackDataset.length; i++) {
          const item = fallbackDataset[i]
          const segments = extractFolderSegmentsFromRelativePath(item.relativePath)
          const uniqueClasses = Array.from(new Set(item.classes.filter(Boolean)))
          if (matchesDrilldownCriteria(segments, uniqueClasses, drilldownRequest)) {
            matched.push({
              fullpath: item.fullpath,
              relativePath: item.relativePath,
              fileName: item.fileName,
              classes: uniqueClasses,
              corruptedLabel: item.corruptedLabel
            })
          }
        }
        if (!cancelled) {
          setFiles(matched)
          setTotalMatched(matched.length)
          setTruncated(false)
          setIsLoading(false)
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err))
          setIsLoading(false)
        }
      }
    }

    void loadFiles()
    return () => {
      cancelled = true
    }
  }, [open, cell, drilldownRequest, fallbackDataset])

  const filteredFiles = useMemo(() => {
    const q = searchTerm.trim().toLowerCase()
    return files.filter((file) => {
      if (statusFilter === 'labeled' && file.classes.length === 0) {
        return false
      }
      if (statusFilter === 'unlabeled' && file.classes.length > 0) {
        return false
      }
      if (statusFilter === 'corrupted' && !file.corruptedLabel) {
        return false
      }
      if (q) {
        return (
          file.relativePath.toLowerCase().includes(q) ||
          file.fileName.toLowerCase().includes(q) ||
          file.classes.some((c) => c.toLowerCase().includes(q))
        )
      }
      return true
    })
  }, [files, searchTerm, statusFilter])

  const shouldVirtualize = filteredFiles.length > 80

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? filteredFiles.length : 0,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 54,
    overscan: 10,
    initialRect: { width: 640, height: 320 }
  })

  const renderFileRow = (file: FileDetailItem, style?: React.CSSProperties): JSX.Element => {
    const hasLabel = file.classes.length > 0
    return (
      <div
        key={file.fullpath}
        style={style}
        className="px-3 py-2 border-b flex items-center justify-between gap-3 hover:bg-accent/40"
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <ImageIcon className="h-4 w-4 text-muted-foreground flex-none" />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium truncate" title={file.relativePath}>
              {file.relativePath}
            </div>
            <div className="flex items-center gap-1 mt-0.5 flex-wrap">
              {file.corruptedLabel ? (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400">
                  標註損壞
                </span>
              ) : hasLabel ? (
                file.classes.slice(0, 4).map((cls) => (
                  <span
                    key={cls}
                    className="text-[10px] px-1.5 py-0.5 rounded bg-primary/10 text-primary"
                  >
                    {cls}
                  </span>
                ))
              ) : (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                  未標註
                </span>
              )}
              {file.classes.length > 4 && (
                <span className="text-[10px] text-muted-foreground">
                  +{file.classes.length - 4}
                </span>
              )}
            </div>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-xs flex-none"
          disabled={isOpeningWorkspace}
          onClick={() => void handleOpenWorkspace(file.fullpath)}
        >
          <ExternalLink className="h-3 w-3 mr-1" />
          前往標註
        </Button>
      </div>
    )
  }

  const handleCopyPaths = async (): Promise<void> => {
    if (!cell) {
      return
    }
    const content =
      cell.imageCount === 0
        ? `[零樣本] ${xAxisTitle}=${cell.xKey} × ${yAxisTitle}=${cell.yKey}`
        : filteredFiles.map((f) => f.relativePath).join('\n')
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content)
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  }

  const handleOpenWorkspace = async (focusFilePath?: string): Promise<void> => {
    if (!drilldownRequest || isOpeningWorkspace) {
      return
    }
    setIsOpeningWorkspace(true)
    setError(null)
    try {
      if (typeof window.api?.openAnalysisDrilldownInWorkspace === 'function') {
        const res = await window.api.openAnalysisDrilldownInWorkspace(drilldownRequest)
        if (!res.ok) {
          setError(res.error || '無法開啟至標註頁面')
          return
        }
        await onOpenInLabeler(res.files, focusFilePath, res.dir || selectedDir)
        onOpenChange(false)
      } else {
        await onOpenInLabeler(files, focusFilePath, selectedDir)
        onOpenChange(false)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setIsOpeningWorkspace(false)
    }
  }

  if (!cell) {
    return null
  }

  const isZeroSample = cell.imageCount === 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-6">
            <FolderOpen className="h-5 w-5 text-primary flex-none" />
            <span className="truncate">
              {cell.xKey} × {cell.yKey}
            </span>
          </DialogTitle>
          <DialogDescription>
            {xAxisTitle}：{cell.xKey} ｜ {yAxisTitle}：{cell.yKey}
            {filterClass ? ` ｜ 篩選類別：${filterClass}` : ''}
          </DialogDescription>
        </DialogHeader>

        {/* Summary stat strip */}
        <div className="grid grid-cols-4 gap-2 text-xs">
          <div className="rounded-md border p-2">
            <div className="text-muted-foreground">圖片數</div>
            <div className="text-base font-bold">{cell.imageCount}</div>
          </div>
          <div className="rounded-md border p-2">
            <div className="text-muted-foreground">已標註 / 未標註</div>
            <div className="text-base font-bold">
              {cell.hasLabelCount} / {cell.noLabelCount}
            </div>
          </div>
          <div className="rounded-md border p-2">
            <div className="text-muted-foreground">標註物件數</div>
            <div className="text-base font-bold">{cell.objectCount}</div>
          </div>
          <div className="rounded-md border p-2">
            <div className="text-muted-foreground">標註率</div>
            <div className="text-base font-bold">{cell.labeledRate}%</div>
          </div>
        </div>

        {error && (
          <div className="px-3 py-2 rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
            <AlertCircle className="h-4 w-4 flex-none" />
            <span>{error}</span>
          </div>
        )}

        {isZeroSample ? (
          <div className="py-8 px-4 rounded-md border border-dashed border-rose-500/40 bg-rose-500/5 text-center space-y-2">
            <div className="text-sm font-semibold text-rose-600 dark:text-rose-400">
              此複合鍵組合目前為零樣本缺口（0 張圖片）
            </div>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              資料集中找不到同時符合「{xAxisTitle} = {cell.xKey}」與「{yAxisTitle} = {cell.yKey}
              」的圖片。建議優先補採或檢查資料夾命名是否一致。
            </p>
          </div>
        ) : (
          <>
            {/* Search & status filters */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <Input
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="依檔名、相對路徑或類別篩選..."
                  aria-label="篩選下鑽圖片"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex items-center gap-1 text-xs">
                {(
                  [
                    ['all', '全部'],
                    ['labeled', '已標註'],
                    ['unlabeled', '未標註'],
                    ['corrupted', '損壞']
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStatusFilter(key)}
                    className={`px-2.5 py-1 rounded-md border transition-colors ${
                      statusFilter === key
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {truncated && (
              <div className="text-[11px] text-amber-600 dark:text-amber-400">
                符合條件的圖片共有 {totalMatched} 張，預覽清單僅顯示前 {files.length}{' '}
                張；點擊「在標註頁面開啟全部」可載入完整清單。
              </div>
            )}

            {/* File list */}
            <div
              ref={listScrollRef}
              className="flex-1 min-h-[220px] max-h-[340px] overflow-auto border rounded-md"
              data-testid="drilldown-file-list"
            >
              {isLoading ? (
                <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                  載入圖片清單中...
                </div>
              ) : filteredFiles.length === 0 ? (
                <div className="h-full flex items-center justify-center text-xs text-muted-foreground">
                  沒有符合目前篩選條件的圖片
                </div>
              ) : shouldVirtualize ? (
                <div
                  style={{
                    height: `${virtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative'
                  }}
                >
                  {virtualizer.getVirtualItems().map((virtualRow) =>
                    renderFileRow(filteredFiles[virtualRow.index], {
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: `${virtualRow.size}px`,
                      transform: `translateY(${virtualRow.start}px)`
                    })
                  )}
                </div>
              ) : (
                <div>{filteredFiles.map((file) => renderFileRow(file))}</div>
              )}
            </div>
          </>
        )}

        <DialogFooter className="flex-row justify-between sm:justify-between items-center gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleCopyPaths()}
            disabled={!isZeroSample && filteredFiles.length === 0}
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 mr-1.5" />
            ) : (
              <Copy className="h-3.5 w-3.5 mr-1.5" />
            )}
            {copied ? '已複製' : isZeroSample ? '複製缺口資訊' : '複製路徑清單'}
          </Button>

          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              關閉
            </Button>
            {!isZeroSample && (
              <Button
                type="button"
                size="sm"
                disabled={isLoading || isOpeningWorkspace || files.length === 0}
                onClick={() => void handleOpenWorkspace(filteredFiles[0]?.fullpath)}
              >
                <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                {isOpeningWorkspace
                  ? '開啟中...'
                  : `在標註頁面開啟全部 (${totalMatched || files.length})`}
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
