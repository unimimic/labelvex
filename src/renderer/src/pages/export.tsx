import type { JSX } from 'react'
import { Button } from '@renderer/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@renderer/components/ui/card'
import { Input } from '@renderer/components/ui/input'
import { Label } from '@renderer/components/ui/label'
import Header from '@renderer/components/widgets/header'
import {
  cancelExportDataset,
  runExportDataset,
  setExportFormat,
  setExportSourceDir,
  setExportTargetDir
} from '@renderer/features/export/exportSlice'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import { Download, FileJson, FolderInput, FolderOutput, Loader2, XCircle } from 'lucide-react'

function Export(): JSX.Element {
  const dispatch = useAppDispatch()
  const {
    isExporting,
    isCanceling,
    sourceDir,
    exportDir,
    format,
    exportProgress,
    progressStage,
    processedFiles,
    totalFiles,
    currentFile,
    exportResult,
    exportSuccess
  } = useAppSelector((state) => state.export)

  const progressPercent =
    totalFiles > 0 ? Math.min(100, Math.round((processedFiles / totalFiles) * 100)) : 0

  const handleToGetDir = async (type: 'source' | 'export'): Promise<void> => {
    const selected = await window.api.selectDirectory()
    if (!selected) {
      return
    }
    if (type === 'source') {
      dispatch(setExportSourceDir(selected))
    } else {
      dispatch(setExportTargetDir(selected))
    }
  }

  const handleToExport = (): void => {
    void dispatch(runExportDataset())
  }

  const handleCancelExport = (): void => {
    void dispatch(cancelExportDataset())
  }

  const handleExportFormatChange = (e: React.ChangeEvent<HTMLSelectElement>): void => {
    if (e.target.value === 'yolo') {
      dispatch(setExportFormat('yolo'))
    }
  }

  return (
    <div className="h-full flex flex-col">
      <Header name="Export">
        <Download size={20} />
      </Header>
      <div className="flex-1 p-6 overflow-auto">
        <Card className="max-w-3xl mx-auto shadow-md">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Download size={20} />
              Export Configuration
            </CardTitle>
            <CardDescription>
              Configure your export settings and destination directories
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="space-y-2">
              <div className="flex items-center gap-2 mb-1">
                <FileJson size={18} className="text-blue-500" />
                <Label htmlFor="exportFormat" className="font-medium">
                  Export Format
                </Label>
              </div>
              <select
                id="exportFormat"
                value={format}
                onChange={handleExportFormatChange}
                className="w-full p-2.5 border rounded-md transition-colors focus:border-blue-400 focus:ring-2 focus:ring-blue-200 focus:outline-none bg-background"
              >
                <option value="yolo">YOLO (txt + data.yaml)</option>
              </select>
              <p className="text-xs text-muted-foreground">
                目前 YOLO 格式僅匯出矩形框（rectangle），多邊形與旋轉框標註將會略過。
              </p>
            </div>
            <div className="space-y-2">
              <div className="flex items-center gap-2 mb-1">
                <FolderInput size={18} className="text-amber-500" />
                <Label htmlFor="sourceDir" className="font-medium">
                  Source Directory
                </Label>
              </div>
              <div className="flex">
                <Input
                  type="text"
                  id="sourceDir"
                  value={sourceDir}
                  readOnly
                  onClick={() => {
                    if (!isExporting) {
                      void handleToGetDir('source')
                    }
                  }}
                  disabled={isExporting}
                  className="grow rounded-r-none border-r-0 focus:z-10 cursor-pointer bg-muted/40"
                  placeholder="Click Browse to select source directory"
                />
                <Button
                  variant="outline"
                  disabled={isExporting}
                  onClick={() => void handleToGetDir('source')}
                  className="rounded-l-none hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Browse
                </Button>
              </div>
              {sourceDir && (
                <p className="text-xs text-slate-500 truncate pl-1 mt-1">{sourceDir}</p>
              )}
            </div>
            <div className="space-y-2">
              <div className="flex items-center gap-2 mb-1">
                <FolderOutput size={18} className="text-green-500" />
                <Label htmlFor="exportDir" className="font-medium">
                  Export Directory
                </Label>
              </div>
              <div className="flex">
                <Input
                  type="text"
                  id="exportDir"
                  value={exportDir}
                  readOnly
                  onClick={() => {
                    if (!isExporting) {
                      void handleToGetDir('export')
                    }
                  }}
                  disabled={isExporting}
                  className="grow rounded-r-none border-r-0 focus:z-10 cursor-pointer bg-muted/40"
                  placeholder="Click Browse to select export destination"
                />
                <Button
                  variant="outline"
                  disabled={isExporting}
                  onClick={() => void handleToGetDir('export')}
                  className="rounded-l-none hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Browse
                </Button>
              </div>
              {exportDir && (
                <p className="text-xs text-slate-500 truncate pl-1 mt-1">{exportDir}</p>
              )}
            </div>
            <div className="flex gap-2 mt-6">
              <Button
                onClick={handleToExport}
                disabled={isExporting || !sourceDir || !exportDir}
                className="flex-1 flex items-center justify-center gap-2"
                size="lg"
              >
                {isExporting ? (
                  <>
                    <Loader2 size={18} className="animate-spin" />
                    {isCanceling ? '正在取消...' : '導出中...'}
                  </>
                ) : (
                  <>
                    <Download size={18} />
                    Export Dataset
                  </>
                )}
              </Button>
              {isExporting && (
                <Button
                  type="button"
                  variant="destructive"
                  size="lg"
                  disabled={isCanceling}
                  onClick={handleCancelExport}
                  className="flex items-center gap-1.5"
                >
                  <XCircle size={18} />
                  取消匯出
                </Button>
              )}
            </div>

            {(isExporting || exportProgress) && (
              <div className="mt-4 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800 space-y-2">
                <div className="flex items-center justify-between text-sm text-blue-700 dark:text-blue-300">
                  <span>{exportProgress || '處理中...'}</span>
                  {totalFiles > 0 && (
                    <span className="font-medium tabular-nums">{progressPercent}%</span>
                  )}
                </div>
                <div
                  role="progressbar"
                  aria-label="Export progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progressStage === 'scanning' ? undefined : progressPercent}
                  className="h-2 w-full rounded-full bg-blue-200/70 dark:bg-blue-950 overflow-hidden"
                >
                  <div
                    className={`h-full bg-blue-500 transition-all duration-150 ${
                      progressStage === 'scanning' && totalFiles === 0 ? 'w-1/3 animate-pulse' : ''
                    }`}
                    style={totalFiles > 0 ? { width: `${progressPercent}%` } : undefined}
                  />
                </div>
                {currentFile && (
                  <div className="text-xs text-blue-600/80 dark:text-blue-300/80 truncate">
                    目前檔案：{currentFile}
                  </div>
                )}
              </div>
            )}

            {exportResult && (
              <div
                className={`mt-4 p-3 rounded-lg border ${
                  exportSuccess
                    ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-green-700 dark:text-green-300'
                    : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
                }`}
              >
                <div className="text-sm break-words">{exportResult}</div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

export default Export
