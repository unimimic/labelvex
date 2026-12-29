import { toggleAutoSaveEmptyLabel } from '@renderer/features/settings/settingsSlice'
import { reopenUpdateBanner } from '@renderer/features/update/updateSlice'
import { selectFilteredWorkspaceFiles } from '@renderer/features/workspace/workspaceSlice'
import { getLabelColor } from '@renderer/lib/labelColors'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import { type JSX, memo, useMemo } from 'react'

function getSaveStatusDisplay(status: string): { text: string; className: string } | null {
  switch (status) {
    case 'dirty':
      return { text: '● 未存檔', className: 'text-amber-300' }
    case 'saving':
      return { text: '存檔中...', className: 'text-sky-200' }
    case 'saved':
      return { text: '✓ 已存檔', className: 'text-emerald-300' }
    case 'error':
      return { text: '⚠ 存檔失敗', className: 'text-red-300' }
    default:
      return null
  }
}

function StatusBarInner(): JSX.Element {
  const dispatch = useAppDispatch()
  const totalFiles = useAppSelector((state) => state.workspace.files.length)
  const visibleFiles = useAppSelector(selectFilteredWorkspaceFiles)
  const selectedFilePath = useAppSelector((state) => state.workspace.selectedFilePath)
  const activeLabel = useAppSelector((state) => state.settings.activeLabel)
  const autoSaveEmptyLabel = useAppSelector((state) => state.settings.autoSaveEmptyLabel)
  const { zoomPercent, imageSize, saveStatus } = useAppSelector((state) => state.canvasUi)
  const annotationCount = useAppSelector((state) => state.path.PathItem.length)
  const updateState = useAppSelector((state) => state.update.update)

  const currentIndex = useMemo(() => {
    if (!selectedFilePath) {
      return -1
    }
    return visibleFiles.findIndex((f) => f.path === selectedFilePath)
  }, [visibleFiles, selectedFilePath])

  const currentFile = currentIndex >= 0 ? visibleFiles[currentIndex] : null
  const isFiltered = visibleFiles.length !== totalFiles
  const saveDisplay = getSaveStatusDisplay(saveStatus)

  return (
    <footer
      aria-label="Application status bar"
      className="flex-none h-6 px-3 bg-slate-900 dark:bg-zinc-900 text-slate-200 border-t border-border text-[11px] flex items-center justify-between gap-3 overflow-hidden"
    >
      <div className="flex items-center gap-3 min-w-0">
        {totalFiles > 0 ? (
          <span className="flex-none font-medium tabular-nums">
            {currentIndex >= 0
              ? `${currentIndex + 1} / ${visibleFiles.length}`
              : `0 / ${visibleFiles.length}`}
            {isFiltered ? `（總計 ${totalFiles}）` : ''}
          </span>
        ) : (
          <span className="flex-none text-slate-400">尚未載入資料夾</span>
        )}

        {currentFile && (
          <span className="truncate max-w-[240px] text-slate-300" title={currentFile.repath}>
            {currentFile.fileName}
          </span>
        )}

        {imageSize && (
          <span className="flex-none text-slate-400 tabular-nums">
            {imageSize.width} × {imageSize.height}
          </span>
        )}

        {currentFile && (
          <span className="flex-none text-slate-400 tabular-nums">標註 {annotationCount}</span>
        )}

        {saveDisplay && (
          <span className={`flex-none font-medium ${saveDisplay.className}`}>
            {saveDisplay.text}
          </span>
        )}

        {autoSaveEmptyLabel && (
          <button
            type="button"
            onClick={() => dispatch(toggleAutoSaveEmptyLabel())}
            title="切圖時自動為未標註正常影像存為空標註檔（點擊關閉）"
            className="flex-none rounded px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-600/90 text-white hover:bg-emerald-500 transition-colors"
          >
            自動存空標註 ON
          </button>
        )}
      </div>

      <div className="flex items-center gap-3 flex-none">
        {activeLabel ? (
          <span className="flex items-center gap-1.5">
            <span
              className="inline-block w-2 h-2 rounded-full"
              style={{ backgroundColor: getLabelColor(activeLabel) }}
            />
            <span className="max-w-[120px] truncate">{activeLabel}</span>
          </span>
        ) : (
          <span className="text-amber-300">未選擇標籤</span>
        )}

        <span className="tabular-nums text-slate-300">{zoomPercent}%</span>

        <span className="hidden lg:inline text-slate-400">
          W 矩形 · P 多邊形 · O 旋轉框 · V 選取 · Q/E 旋轉 · A/D 切圖 · Space 平移 · 0 適應 · Ctrl+Z
          復原 · Del/F 刪除
        </span>

        {(updateState.status === 'available' ||
          updateState.status === 'downloading' ||
          updateState.status === 'downloaded' ||
          updateState.status === 'error') && (
          <button
            type="button"
            onClick={() => dispatch(reopenUpdateBanner())}
            className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
              updateState.status === 'downloaded'
                ? 'bg-emerald-600/90 text-white hover:bg-emerald-500'
                : updateState.status === 'error'
                  ? 'bg-amber-600/80 text-white hover:bg-amber-500'
                  : 'bg-sky-600/90 text-white hover:bg-sky-500'
            }`}
          >
            {updateState.status === 'available' &&
              `↓ 更新 ${updateState.availableVersion ? `v${updateState.availableVersion}` : ''}`.trim()}
            {updateState.status === 'downloading' &&
              `下載更新 ${Math.max(0, Math.min(100, updateState.downloadPercent ?? 0))}%`}
            {updateState.status === 'downloaded' &&
              `↻ 重啟更新 ${updateState.availableVersion ? `v${updateState.availableVersion}` : ''}`.trim()}
            {updateState.status === 'error' && '⚠ 更新失敗'}
          </button>
        )}
      </div>
    </footer>
  )
}

export const StatusBar = memo(StatusBarInner)
