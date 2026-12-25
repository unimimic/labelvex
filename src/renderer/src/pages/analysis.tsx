import DashboardCard from '@renderer/components/analysis/dashboard-card'
import { HBar } from '@renderer/components/analysis/h-bar'
import { HealthCheckView } from '@renderer/components/analysis/health-check-view'
import { ImbalanceAnalysisView } from '@renderer/components/analysis/imbalance-analysis-view'
import { Button } from '@renderer/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@renderer/components/ui/card'
import {
  computeAnalysisSummary,
  loadAnalysisDirectory
} from '@renderer/features/analysis/analysisSlice'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import { BarChart3, Grid3X3, ShieldAlert } from 'lucide-react'
import React, { useMemo, useState } from 'react'

const LABEL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export type AnalysisViewTab = 'overview' | 'imbalance' | 'health'

export interface AnalysisPageProps {
  onNavigateToLabeler?: () => void
}

const AnalysisPage: React.FC<AnalysisPageProps> = ({ onNavigateToLabeler }) => {
  const dispatch = useAppDispatch()
  const { dataset, summary, selectedDir, warnings, isLoading } = useAppSelector(
    (state) => state.analysis
  )
  const [activeView, setActiveView] = useState<AnalysisViewTab>('overview')

  const handleToGetDetail = (): void => {
    void dispatch(loadAnalysisDirectory())
  }

  const stats = useMemo(() => {
    if (summary) {
      return summary
    }
    return computeAnalysisSummary(dataset)
  }, [summary, dataset])

  const sortedByImg = useMemo(
    () => Object.entries(stats.classCountsByImg).sort(([a], [b]) => LABEL_COLLATOR.compare(a, b)),
    [stats.classCountsByImg]
  )

  const sortedByObj = useMemo(
    () => Object.entries(stats.classCounts).sort(([a], [b]) => LABEL_COLLATOR.compare(a, b)),
    [stats.classCounts]
  )

  const allClasses = useMemo(() => sortedByImg.map(([label]) => label), [sortedByImg])
  const folderBuckets = useMemo(() => stats.folderBuckets ?? [], [stats.folderBuckets])

  if (stats.totalImages === 0) {
    return (
      <div className="h-full border flex flex-col items-center justify-center gap-4 p-6 text-center">
        <h1 className="text-xl font-semibold">Dataset Analysis</h1>
        <p className="text-sm text-muted-foreground">
          {selectedDir
            ? `資料夾「${selectedDir}」中未找到支援的圖片（PNG / JPG / JPEG / WebP）`
            : '請選擇要分析的資料集資料夾以檢視標註統計'}
        </p>
        {warnings.length > 0 && (
          <p className="text-xs text-amber-600 dark:text-amber-400 max-w-lg">
            警告 {warnings.length} 項：{warnings[0]}
          </p>
        )}
        <Button onClick={handleToGetDetail} disabled={isLoading}>
          {isLoading ? '載入中...' : '選擇資料夾'}
        </Button>
      </div>
    )
  }

  return (
    <div className="h-full border">
      <div className="h-full flex flex-col overflow-hidden">
        {/* Top bar */}
        <div className="pl-5 pt-3 pr-5 pb-2 flex flex-wrap items-center justify-between gap-3 border-b">
          <div className="flex items-center gap-3 min-w-0">
            <Button onClick={handleToGetDetail} disabled={isLoading}>
              {isLoading ? '載入中...' : 'Read File'}
            </Button>
            {selectedDir && (
              <span className="text-xs text-muted-foreground truncate max-w-md" title={selectedDir}>
                {selectedDir}
              </span>
            )}
          </div>

          <div
            className="inline-flex items-center rounded-md border bg-muted/50 p-1 gap-1"
            role="tablist"
            aria-label="分析檢視切換"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'overview'}
              onClick={() => setActiveView('overview')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors ${
                activeView === 'overview'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <BarChart3 className="h-3.5 w-3.5" />
              總覽統計
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'imbalance'}
              onClick={() => setActiveView('imbalance')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors ${
                activeView === 'imbalance'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Grid3X3 className="h-3.5 w-3.5" />
              複合鍵失衡分析
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'health'}
              onClick={() => setActiveView('health')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium transition-colors ${
                activeView === 'health'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              標註異常健檢
            </button>
          </div>
        </div>

        {warnings.length > 0 && (
          <div className="mx-5 mt-3 px-3 py-2 text-xs rounded border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 flex-none">
            載入時偵測到 {warnings.length} 個異常項目（例如：{warnings[0]}）
          </div>
        )}

        {activeView === 'overview' ? (
          <>
            <div className="grid gap-4 md:grid-cols-3 p-5 flex-none">
              <DashboardCard title="Total Data Count" value={stats.totalImages} description="" />
              <DashboardCard
                title="Total Label Count"
                value={stats.allLabelsCount}
                description=""
              />
              <DashboardCard title="Total Tags Count" value={stats.allTagsCount} description="" />
            </div>

            <div className="flex-1 flex flex-row gap-5 px-5 pb-5 min-h-0 w-full overflow-hidden">
              <Card className="p-5 overflow-auto flex-1">
                <CardHeader className="flex flex-row">
                  <CardTitle className="flex-1">Tags Counts</CardTitle>
                </CardHeader>
                <CardContent className="pl-2 w-full">
                  <HBar
                    yAxisData={stats.yAxisData}
                    hasLabelData={stats.hasLabelData}
                    noLabelData={stats.noLabelData}
                  />
                </CardContent>
              </Card>

              <div className="overflow-auto flex flex-col flex-none min-w-fit gap-5">
                <Card className="p-5 overflow-auto flex-none min-w-fit">
                  <CardHeader className="flex flex-row">
                    <CardTitle className="flex-1">Label Counts By Image</CardTitle>
                  </CardHeader>
                  <CardContent className="grid gap-4">
                    {sortedByImg.map(([label, count]) => (
                      <div key={label} className="flex items-center gap-4">
                        <div className="grid gap-1">
                          <p className="text-sm font-medium leading-none">{label}</p>
                        </div>
                        <div className="ml-auto font-medium">{count}</div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
                <Card className="p-5 overflow-auto flex-none min-w-fit">
                  <CardHeader className="flex flex-row">
                    <CardTitle className="flex-1">Label Counts By Object</CardTitle>
                  </CardHeader>
                  <CardContent className="grid gap-4">
                    {sortedByObj.map(([label, count]) => (
                      <div key={label} className="flex items-center gap-4">
                        <div className="grid gap-1">
                          <p className="text-sm font-medium leading-none">{label}</p>
                        </div>
                        <div className="ml-auto font-medium">{count}</div>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </div>
            </div>
          </>
        ) : activeView === 'imbalance' ? (
          <div className="flex-1 min-h-0 overflow-auto p-5">
            <ImbalanceAnalysisView
              selectedDir={selectedDir}
              folderBuckets={folderBuckets}
              allClasses={allClasses}
              fallbackDataset={dataset}
              onNavigateToLabeler={onNavigateToLabeler}
            />
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-auto p-5">
            <HealthCheckView selectedDir={selectedDir} onNavigateToLabeler={onNavigateToLabeler} />
          </div>
        )}
      </div>
    </div>
  )
}

export default AnalysisPage
