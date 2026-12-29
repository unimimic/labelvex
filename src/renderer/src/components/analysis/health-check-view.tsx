import { Button } from '@renderer/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@renderer/components/ui/card'
import { Checkbox } from '@renderer/components/ui/checkbox'
import { Input } from '@renderer/components/ui/input'
import {
  computeHealthScore,
  formatHealthReportCsv,
  getHealthRuleLabel,
  HEALTH_RULE_META,
  SEVERITY_LABEL
} from '@renderer/features/analysis/healthReportUtils'
import {
  clearWorkspaceFilters,
  setSelectedFilePath,
  setWorkspaceDirectory
} from '@renderer/features/workspace/workspaceSlice'
import { clearImagePrefetchCache } from '@renderer/lib/imagePrefetchCache'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import type {
  AnnotationHealthReport,
  HealthIssueItem,
  HealthIssueRuleId,
  HealthIssueSeverity
} from '@shared/contracts'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Info,
  RefreshCw,
  Search,
  ShieldCheck
} from 'lucide-react'
import React, { type JSX, useCallback, useEffect, useMemo, useRef, useState } from 'react'

export interface HealthCheckViewProps {
  selectedDir: string
  onNavigateToLabeler?: () => void
}

type SeverityFilter = 'all' | HealthIssueSeverity

function getScoreBadge(score: number): { label: string; className: string } {
  if (score >= 90) {
    return { label: '優良', className: 'text-emerald-600 dark:text-emerald-400' }
  }
  if (score >= 70) {
    return { label: '尚可', className: 'text-amber-600 dark:text-amber-400' }
  }
  return { label: '需優先清理', className: 'text-rose-600 dark:text-rose-400' }
}

function getSeverityBadgeClass(severity: HealthIssueSeverity): string {
  switch (severity) {
    case 'error':
      return 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30'
    case 'warning':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
    case 'info':
    default:
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30'
  }
}

export const HealthCheckView: React.FC<HealthCheckViewProps> = ({
  selectedDir,
  onNavigateToLabeler
}) => {
  const dispatch = useAppDispatch()
  const savedLabels = useAppSelector((state) => state.settings.labelList)

  const [minBoxSizePx, setMinBoxSizePx] = useState<number>(4)
  const [duplicateIouPct, setDuplicateIouPct] = useState<number>(90)
  const [maxAspectRatio, setMaxAspectRatio] = useState<number>(15)
  const [expectedShapeType, setExpectedShapeType] = useState<string>('')
  const [checkWhitelist, setCheckWhitelist] = useState<boolean>(true)
  const [ignoreEmptyLabelFiles, setIgnoreEmptyLabelFiles] = useState<boolean>(true)

  const [report, setReport] = useState<AnnotationHealthReport | null>(null)
  const [isChecking, setIsChecking] = useState<boolean>(false)
  const [error, setError] = useState<string | null>(null)
  const [isOpeningWorkspace, setIsOpeningWorkspace] = useState<boolean>(false)

  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all')
  const [ruleFilter, setRuleFilter] = useState<HealthIssueRuleId | 'all'>('all')
  const [searchTerm, setSearchTerm] = useState<string>('')
  const [copied, setCopied] = useState<boolean>(false)

  const listScrollRef = useRef<HTMLDivElement | null>(null)
  const requestSeqRef = useRef(0)

  const runCheck = useCallback(async (): Promise<void> => {
    if (!selectedDir) {
      return
    }
    if (typeof window.api?.runAnalysisHealthCheck !== 'function') {
      setError('目前環境不支援標註異常健檢 API')
      return
    }

    const reqId = ++requestSeqRef.current
    setIsChecking(true)
    setError(null)
    try {
      const result = await window.api.runAnalysisHealthCheck({
        dir: selectedDir,
        options: {
          minBoxSizePx,
          minBoxAreaPx: minBoxSizePx * minBoxSizePx,
          maxAspectRatio,
          duplicateIouThreshold: Math.max(0.1, Math.min(1, duplicateIouPct / 100)),
          expectedShapeType,
          ignoreEmptyLabelFiles,
          allowedLabels: checkWhitelist ? savedLabels : []
        }
      })
      if (reqId !== requestSeqRef.current) {
        return
      }
      if (!result.ok) {
        setError(result.error || '健檢執行失敗')
        setReport(null)
      } else {
        setReport(result)
      }
    } catch (err) {
      if (reqId === requestSeqRef.current) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (reqId === requestSeqRef.current) {
        setIsChecking(false)
      }
    }
  }, [
    selectedDir,
    minBoxSizePx,
    duplicateIouPct,
    maxAspectRatio,
    expectedShapeType,
    ignoreEmptyLabelFiles,
    checkWhitelist,
    savedLabels
  ])

  // Automatically run QA scan when directory changes or tab first mounts
  useEffect(() => {
    setSeverityFilter('all')
    setRuleFilter('all')
    setSearchTerm('')
    void runCheck()
    // Intentionally trigger automatically when directory changes; threshold changes use manual Re-run
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDir])

  const ruleEntries = useMemo(() => {
    if (!report) {
      return []
    }
    const entries: Array<{ ruleId: HealthIssueRuleId; count: number; label: string }> = []
    const allRuleIds = Object.keys(HEALTH_RULE_META) as HealthIssueRuleId[]
    for (let i = 0; i < allRuleIds.length; i++) {
      const ruleId = allRuleIds[i]
      const count = Object.prototype.hasOwnProperty.call(report.countsByRule, ruleId)
        ? report.countsByRule[ruleId]
        : 0
      if (count > 0) {
        entries.push({ ruleId, count, label: getHealthRuleLabel(ruleId) })
      }
    }
    entries.sort((a, b) => b.count - a.count)
    return entries
  }, [report])

  const filteredIssues = useMemo(() => {
    if (!report) {
      return []
    }
    const q = searchTerm.trim().toLowerCase()
    return report.issues.filter((issue) => {
      if (severityFilter !== 'all' && issue.severity !== severityFilter) {
        return false
      }
      if (ruleFilter !== 'all' && issue.ruleId !== ruleFilter) {
        return false
      }
      if (q) {
        return (
          issue.relativePath.toLowerCase().includes(q) ||
          issue.fileName.toLowerCase().includes(q) ||
          issue.message.toLowerCase().includes(q) ||
          (issue.label?.toLowerCase().includes(q) ?? false)
        )
      }
      return true
    })
  }, [report, severityFilter, ruleFilter, searchTerm])

  const fixableImagePaths = useMemo(() => {
    const set = new Set<string>()
    for (let i = 0; i < filteredIssues.length; i++) {
      const img = filteredIssues[i].imageFullpath
      if (img) {
        set.add(img)
      }
    }
    return Array.from(set)
  }, [filteredIssues])

  const shouldVirtualize = filteredIssues.length > 80
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? filteredIssues.length : 0,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 62,
    overscan: 10,
    initialRect: { width: 800, height: 360 }
  })

  const handleOpenIssuesInLabeler = useCallback(
    async (fullpaths: string[], focusFilePath?: string): Promise<void> => {
      if (fullpaths.length === 0 || isOpeningWorkspace) {
        return
      }
      if (typeof window.api?.openAnalysisFilesInWorkspace !== 'function') {
        setError('目前環境不支援直接開啟至標註頁面')
        return
      }
      setIsOpeningWorkspace(true)
      setError(null)
      try {
        const res = await window.api.openAnalysisFilesInWorkspace({
          dir: selectedDir,
          fullpaths
        })
        if (!res.ok) {
          setError(res.error || '無法開啟異常圖片至標註頁面')
          return
        }
        clearImagePrefetchCache()
        dispatch(clearWorkspaceFilters())
        dispatch(setWorkspaceDirectory({ dir: res.dir, files: res.files }))
        const targetPath = focusFilePath || res.files[0]?.fullpath || ''
        if (targetPath) {
          dispatch(setSelectedFilePath(targetPath))
        }
        if (onNavigateToLabeler) {
          onNavigateToLabeler()
        } else {
          window.location.hash = '#/'
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setIsOpeningWorkspace(false)
      }
    },
    [dispatch, isOpeningWorkspace, onNavigateToLabeler, selectedDir]
  )

  const handleCopySummary = async (): Promise<void> => {
    if (filteredIssues.length === 0) {
      return
    }
    const text = filteredIssues
      .map(
        (item) =>
          `[${SEVERITY_LABEL[item.severity]}][${getHealthRuleLabel(item.ruleId)}] ${item.relativePath} - ${item.message}`
      )
      .join('\n')
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Ignore clipboard failures
    }
  }

  const handleExportCsv = (): void => {
    if (filteredIssues.length === 0) {
      return
    }
    const csv = `\uFEFF${formatHealthReportCsv(filteredIssues)}`
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'annotation-health-report.csv'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const healthScore = report ? computeHealthScore(report) : null
  const scoreBadge = healthScore !== null ? getScoreBadge(healthScore) : null

  const renderIssueRow = (issue: HealthIssueItem, style?: React.CSSProperties): JSX.Element => {
    const canFixInLabeler = Boolean(issue.imageFullpath)
    return (
      <div
        key={issue.id}
        style={style}
        className="px-3 py-2 border-b flex items-center justify-between gap-3 hover:bg-accent/40"
      >
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span
              className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${getSeverityBadgeClass(issue.severity)}`}
            >
              {SEVERITY_LABEL[issue.severity]}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-medium">
              {getHealthRuleLabel(issue.ruleId)}
            </span>
            <span className="text-xs font-medium truncate" title={issue.relativePath}>
              {issue.relativePath}
            </span>
            {issue.label && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-primary/10 text-primary">
                {issue.label}
              </span>
            )}
          </div>
          <div className="text-xs text-muted-foreground truncate" title={issue.message}>
            {issue.message}
          </div>
        </div>

        {canFixInLabeler && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-xs flex-none"
            disabled={isOpeningWorkspace}
            onClick={() =>
              void handleOpenIssuesInLabeler(
                fixableImagePaths.length > 0 ? fixableImagePaths : [issue.imageFullpath!],
                issue.imageFullpath
              )
            }
          >
            <ExternalLink className="h-3 w-3 mr-1" />
            前往修復
          </Button>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4 pb-4">
      {/* Threshold configuration & actions */}
      <Card>
        <CardContent className="p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-1.5">
              <label htmlFor="qa-min-box-size" className="text-muted-foreground whitespace-nowrap">
                最小框邊長 (px)
              </label>
              <Input
                id="qa-min-box-size"
                type="number"
                min={0}
                max={500}
                value={minBoxSizePx}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10)
                  setMinBoxSizePx(Number.isNaN(val) ? 0 : Math.max(0, val))
                }}
                className="h-8 w-16 text-xs text-center"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="qa-dup-iou" className="text-muted-foreground whitespace-nowrap">
                重複框 IoU ≥ (%)
              </label>
              <Input
                id="qa-dup-iou"
                type="number"
                min={50}
                max={100}
                value={duplicateIouPct}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10)
                  setDuplicateIouPct(Number.isNaN(val) ? 90 : Math.max(50, Math.min(100, val)))
                }}
                className="h-8 w-16 text-xs text-center"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="qa-max-aspect" className="text-muted-foreground whitespace-nowrap">
                異常長寬比 &gt;
              </label>
              <Input
                id="qa-max-aspect"
                type="number"
                min={2}
                max={200}
                value={maxAspectRatio}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10)
                  setMaxAspectRatio(Number.isNaN(val) ? 15 : Math.max(2, val))
                }}
                className="h-8 w-16 text-xs text-center"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <label
                htmlFor="qa-expected-shape"
                className="text-muted-foreground whitespace-nowrap"
              >
                預期形狀
              </label>
              <select
                id="qa-expected-shape"
                value={expectedShapeType}
                onChange={(e) => setExpectedShapeType(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">不限（所有形狀）</option>
                <option value="rectangle">矩形 (rectangle)</option>
                <option value="polygon">多邊形 (polygon)</option>
                <option value="rotation">旋轉框 (rotation)</option>
              </select>
            </div>

            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <Checkbox
                checked={checkWhitelist}
                onCheckedChange={(checked) => setCheckWhitelist(checked === true)}
              />
              <span>
                比對設定檔類別白名單
                <span className="text-muted-foreground ml-1">({savedLabels.length} 類)</span>
              </span>
            </label>

            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <Checkbox
                checked={ignoreEmptyLabelFiles}
                onCheckedChange={(checked) => setIgnoreEmptyLabelFiles(checked === true)}
              />
              <span>忽略空標註檔（正常影像）</span>
            </label>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isChecking}
              onClick={() => void runCheck()}
            >
              <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${isChecking ? 'animate-spin' : ''}`} />
              {isChecking ? '掃描中...' : '重新健檢'}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isChecking || isOpeningWorkspace || fixableImagePaths.length === 0}
              onClick={() =>
                void handleOpenIssuesInLabeler(fixableImagePaths, fixableImagePaths[0])
              }
            >
              <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
              開啟異常圖片至標註頁 ({fixableImagePaths.length})
            </Button>
          </div>
        </CardContent>
      </Card>

      {error && (
        <div className="px-3 py-2 rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
          <AlertCircle className="h-4 w-4 flex-none" />
          <span>{error}</span>
        </div>
      )}

      {isChecking && !report ? (
        <Card className="p-10 text-center text-sm text-muted-foreground">
          正在掃描資料集標註檔與幾何資訊...
        </Card>
      ) : report ? (
        <>
          {/* Health KPI strip */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <Card className="p-3">
              <div className="text-xs text-muted-foreground flex items-center gap-1">
                <ShieldCheck className="h-3.5 w-3.5" />
                資料集健康分
              </div>
              <div className="text-xl font-bold mt-0.5">
                {healthScore}
                <span className="text-xs font-normal text-muted-foreground"> / 100</span>
              </div>
              {scoreBadge && (
                <div className={`text-[11px] font-medium ${scoreBadge.className}`}>
                  {scoreBadge.label}
                </div>
              )}
            </Card>

            <Card className="p-3">
              <div className="text-xs text-muted-foreground flex items-center gap-1">
                <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
                嚴重錯誤
              </div>
              <div
                className={`text-xl font-bold mt-0.5 ${
                  report.errorCount > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {report.errorCount}
              </div>
            </Card>

            <Card className="p-3">
              <div className="text-xs text-muted-foreground flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                警告
              </div>
              <div
                className={`text-xl font-bold mt-0.5 ${
                  report.warningCount > 0 ? 'text-amber-600 dark:text-amber-400' : ''
                }`}
              >
                {report.warningCount}
              </div>
            </Card>

            <Card className="p-3">
              <div className="text-xs text-muted-foreground flex items-center gap-1">
                <Info className="h-3.5 w-3.5 text-sky-500" />
                提示
              </div>
              <div className="text-xl font-bold mt-0.5">{report.infoCount}</div>
            </Card>

            <Card className="p-3">
              <div className="text-xs text-muted-foreground">受影響圖片數</div>
              <div className="text-xl font-bold mt-0.5">
                {report.affectedImagesCount}
                <span className="text-xs font-normal text-muted-foreground ml-1">
                  / {report.scannedImages}
                </span>
              </div>
              <div className="text-[11px] text-muted-foreground">
                共掃描 {report.scannedJsonFiles} 個 JSON
              </div>
            </Card>
          </div>

          {/* Label consistency summary banner */}
          {report.consistencyFindings.length > 0 && (
            <Card className="border-amber-500/30 bg-amber-500/5">
              <CardHeader className="py-3 px-4">
                <CardTitle className="text-sm flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="h-4 w-4" />
                  標籤命名一致性提醒（{report.consistencyFindings.length} 項）
                </CardTitle>
              </CardHeader>
              <CardContent className="pt-0 px-4 pb-3 space-y-1.5 text-xs">
                {report.consistencyFindings.map((finding, idx) => (
                  <div key={`${finding.kind}-${idx}`} className="flex items-start gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-medium text-[10px] flex-none">
                      {finding.kind === 'case_conflict'
                        ? '大小寫'
                        : finding.kind === 'suspected_typo'
                          ? '疑似錯字'
                          : '未定義'}
                    </span>
                    <span>{finding.message}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Issues card */}
          <Card className="flex flex-col">
            <CardHeader className="pb-3 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-base">
                  異常明細清單（{filteredIssues.length}
                  {filteredIssues.length !== report.totalIssues ? ` / ${report.totalIssues}` : ''}）
                </CardTitle>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    disabled={filteredIssues.length === 0}
                    onClick={() => void handleCopySummary()}
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 mr-1" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 mr-1" />
                    )}
                    {copied ? '已複製' : '複製摘要'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2.5 text-xs"
                    disabled={filteredIssues.length === 0}
                    onClick={handleExportCsv}
                  >
                    <Download className="h-3.5 w-3.5 mr-1" />
                    匯出 CSV
                  </Button>
                </div>
              </div>

              {/* Rule breakdown clickable chips */}
              {ruleEntries.length > 0 && (
                <div
                  className="flex flex-wrap items-center gap-1.5"
                  role="group"
                  aria-label="異常類型篩選"
                >
                  <button
                    type="button"
                    onClick={() => setRuleFilter('all')}
                    className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                      ruleFilter === 'all'
                        ? 'bg-primary text-primary-foreground border-primary font-medium'
                        : 'bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    全部類型 ({report.totalIssues})
                  </button>
                  {ruleEntries.map((entry) => (
                    <button
                      key={entry.ruleId}
                      type="button"
                      onClick={() =>
                        setRuleFilter(ruleFilter === entry.ruleId ? 'all' : entry.ruleId)
                      }
                      className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                        ruleFilter === entry.ruleId
                          ? 'bg-primary text-primary-foreground border-primary font-medium'
                          : 'bg-background text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {entry.label} ({entry.count})
                    </button>
                  ))}
                </div>
              )}

              {/* Severity & search */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 text-xs">
                  {(
                    [
                      ['all', `全部 (${report.totalIssues})`],
                      ['error', `嚴重 (${report.errorCount})`],
                      ['warning', `警告 (${report.warningCount})`],
                      ['info', `提示 (${report.infoCount})`]
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setSeverityFilter(key)}
                      className={`px-2.5 py-1 rounded-md border transition-colors ${
                        severityFilter === key
                          ? 'bg-primary text-primary-foreground border-primary font-medium'
                          : 'bg-background text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative flex-1 min-w-[200px]">
                  <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="搜尋檔案路徑、類別名稱或異常描述..."
                    aria-label="搜尋異常明細"
                    className="h-8 pl-8 text-xs"
                  />
                </div>
              </div>

              {report.truncated && (
                <div className="text-[11px] text-amber-600 dark:text-amber-400">
                  偵測到 {report.totalIssues} 項異常，為維持介面效能僅顯示前 {report.issues.length}{' '}
                  筆。
                </div>
              )}
            </CardHeader>

            <CardContent className="pt-0">
              {filteredIssues.length === 0 ? (
                <div className="py-12 px-4 text-center border rounded-md border-dashed space-y-2">
                  {report.totalIssues === 0 ? (
                    <>
                      <CheckCircle2 className="h-8 w-8 text-emerald-500 mx-auto" />
                      <p className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                        未發現任何標註異常！
                      </p>
                      <p className="text-xs text-muted-foreground">
                        已檢查 {report.scannedImages} 張圖片與 {report.scannedJsonFiles}{' '}
                        個標註檔，結構、幾何框與標籤命名皆正常。
                      </p>
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground">沒有符合目前篩選條件的異常項目</p>
                  )}
                </div>
              ) : (
                <div
                  ref={listScrollRef}
                  className="max-h-[420px] overflow-auto border rounded-md"
                  data-testid="health-issue-list"
                >
                  {shouldVirtualize ? (
                    <div
                      style={{
                        height: `${virtualizer.getTotalSize()}px`,
                        width: '100%',
                        position: 'relative'
                      }}
                    >
                      {virtualizer.getVirtualItems().map((virtualRow) =>
                        renderIssueRow(filteredIssues[virtualRow.index], {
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
                    <div>{filteredIssues.map((issue) => renderIssueRow(issue))}</div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  )
}
