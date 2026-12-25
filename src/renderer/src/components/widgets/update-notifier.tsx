import { Button } from '@renderer/components/ui/button'
import {
  dismissUpdateBanner,
  setAppUpdateState,
  setUpdateActionFeedback,
  setUpdateRestarting
} from '@renderer/features/update/updateSlice'
import { runBeforeCloseHooks } from '@renderer/lib/appCloseRegistry'
import { logRendererEvent } from '@renderer/lib/logger'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  X
} from 'lucide-react'
import { type JSX, useCallback } from 'react'

function formatBytes(bytes?: number): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return null
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function UpdateNotifier(): JSX.Element | null {
  const dispatch = useAppDispatch()
  const { update, bannerDismissed, isRestarting, actionFeedback } = useAppSelector(
    (state) => state.update
  )

  const handleDismiss = useCallback(() => {
    dispatch(dismissUpdateBanner())
  }, [dispatch])

  const handleStartDownload = useCallback(async () => {
    if (typeof window.api?.downloadUpdate !== 'function') {
      return
    }
    dispatch(setUpdateActionFeedback(null))
    try {
      const result = await window.api.downloadUpdate()
      if (result?.state) {
        dispatch(setAppUpdateState(result.state))
      }
      if (!result?.ok && result?.error) {
        dispatch(setUpdateActionFeedback(result.error))
      }
    } catch (error) {
      dispatch(setUpdateActionFeedback('無法開始下載更新，請稍後再試'))
      logRendererEvent('error', 'UpdateNotifier', 'Failed to start update download', error)
    }
  }, [dispatch])

  const handleRestartAndInstall = useCallback(async () => {
    if (isRestarting || typeof window.api?.installUpdate !== 'function') {
      return
    }
    dispatch(setUpdateActionFeedback(null))
    dispatch(setUpdateRestarting(true))
    try {
      // Flush any unsaved annotations before quitting to install the update
      await runBeforeCloseHooks()
      const result = await window.api.installUpdate()
      if (!result?.ok) {
        dispatch(setUpdateRestarting(false))
        if (result?.state) {
          dispatch(setAppUpdateState(result.state))
        }
        if (result?.error) {
          dispatch(setUpdateActionFeedback(result.error))
        }
      }
    } catch (error) {
      dispatch(setUpdateRestarting(false))
      dispatch(setUpdateActionFeedback('無法啟動更新安裝，請稍後再試'))
      logRendererEvent('error', 'UpdateNotifier', 'Failed to install downloaded update', error)
    }
  }, [dispatch, isRestarting])

  const handleOpenReleasePage = useCallback(async () => {
    if (typeof window.api?.openUpdateReleasePage !== 'function') {
      return
    }
    dispatch(setUpdateActionFeedback(null))
    try {
      const result = await window.api.openUpdateReleasePage()
      if (!result?.ok && result?.error) {
        dispatch(setUpdateActionFeedback(result.error))
      }
    } catch (error) {
      dispatch(setUpdateActionFeedback('無法開啟下載頁面，請稍後再試'))
      logRendererEvent('error', 'UpdateNotifier', 'Failed to open release page', error)
    }
  }, [dispatch])

  const handleRetry = useCallback(async () => {
    if (update.canAutoUpdate && update.availableVersion) {
      await handleStartDownload()
      return
    }
    if (typeof window.api?.checkForUpdates !== 'function') {
      return
    }
    try {
      const result = await window.api.checkForUpdates()
      if (result?.state) {
        dispatch(setAppUpdateState(result.state))
      }
    } catch (error) {
      logRendererEvent('error', 'UpdateNotifier', 'Failed to retry update check', error)
    }
  }, [dispatch, handleStartDownload, update.availableVersion, update.canAutoUpdate])

  const isVisibleStatus =
    update.status === 'available' ||
    update.status === 'downloading' ||
    update.status === 'downloaded' ||
    update.status === 'error'

  if (!isVisibleStatus || bannerDismissed) {
    return null
  }

  const versionTag = update.availableVersion ? `v${update.availableVersion}` : '最新版本'
  const downloadPercent = Math.max(0, Math.min(100, update.downloadPercent ?? 0))
  const transferredText = formatBytes(update.transferredBytes)
  const totalText = formatBytes(update.totalBytes)
  const speedText = formatBytes(update.bytesPerSecond)

  return (
    <aside
      role="status"
      aria-live="polite"
      aria-label="應用程式更新通知"
      className="fixed bottom-8 right-3 z-50 w-80 rounded-lg border border-border bg-background/95 p-3.5 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/85"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {update.status === 'available' && <Download className="h-4 w-4 shrink-0 text-sky-500" />}
          {update.status === 'downloading' && (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-500" />
          )}
          {update.status === 'downloaded' && (
            <RefreshCw className="h-4 w-4 shrink-0 text-emerald-500" />
          )}
          {update.status === 'error' && (
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
          )}
          <h4 className="text-sm font-semibold truncate">
            {update.status === 'available' && `發現新版本 ${versionTag}`}
            {update.status === 'downloading' && `正在下載更新 ${versionTag}`}
            {update.status === 'downloaded' && `更新已就緒 ${versionTag}`}
            {update.status === 'error' && '更新失敗'}
          </h4>
        </div>
        <button
          type="button"
          aria-label="暫時收合更新通知"
          onClick={handleDismiss}
          className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {update.status === 'available' && (
        <div className="mt-2 space-y-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {update.canAutoUpdate
              ? '點擊「立即更新」將在背景下載安裝檔，下載完成後即可一鍵關閉並重啟更新。'
              : '目前平台（未簽章 macOS 或非 AppImage）不支援應用程式內自動安裝，請前往 GitHub Releases 手動下載更新。'}
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={handleDismiss}>
              稍後
            </Button>
            {update.canAutoUpdate ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleOpenReleasePage()}
                  className="gap-1"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  版本頁
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleStartDownload()}
                  className="gap-1.5"
                >
                  <Download className="h-3.5 w-3.5" />
                  立即更新
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                onClick={() => void handleOpenReleasePage()}
                className="gap-1.5"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                前往下載頁面
              </Button>
            )}
          </div>
        </div>
      )}

      {update.status === 'downloading' && (
        <div className="mt-2 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
            <span>
              {transferredText && totalText
                ? `${transferredText} / ${totalText}${speedText ? ` · ${speedText}/s` : ''}`
                : '正在下載更新檔案...'}
            </span>
            <span className="font-medium text-foreground">{downloadPercent}%</span>
          </div>
          <div
            role="progressbar"
            aria-label="更新下載進度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={downloadPercent}
            className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full bg-sky-500 transition-all duration-150"
              style={{ width: `${downloadPercent}%` }}
            />
          </div>
          <div className="flex items-center justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={handleDismiss}>
              背景下載
            </Button>
          </div>
        </div>
      )}

      {update.status === 'downloaded' && (
        <div className="mt-2 space-y-3">
          <p className="text-xs leading-relaxed text-muted-foreground">
            新版 {versionTag} 已下載完成。點擊「重啟並更新」將自動儲存標註、關閉程式並重新啟動。
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isRestarting}
              onClick={handleDismiss}
            >
              稍後
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isRestarting}
              onClick={() => void handleRestartAndInstall()}
              className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
            >
              {isRestarting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  正在重啟更新...
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" />
                  重啟並更新
                </>
              )}
            </Button>
          </div>
        </div>
      )}

      {update.status === 'error' && (
        <div className="mt-2 space-y-3">
          <p className="break-words text-xs leading-relaxed text-destructive">
            {update.error || '更新過程中發生錯誤，請稍後重試或手動下載。'}
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleOpenReleasePage()}
              className="gap-1"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              手動下載
            </Button>
            <Button type="button" size="sm" onClick={() => void handleRetry()} className="gap-1.5">
              <RotateCcw className="h-3.5 w-3.5" />
              重試
            </Button>
          </div>
        </div>
      )}

      {actionFeedback && update.status !== 'error' && (
        <p className="mt-2 break-words text-xs leading-relaxed text-amber-600 dark:text-amber-400">
          {actionFeedback}
        </p>
      )}
    </aside>
  )
}
