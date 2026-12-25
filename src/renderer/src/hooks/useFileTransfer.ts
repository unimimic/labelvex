import {
  removeWorkspaceFiles,
  replaceWorkspaceFiles
} from '@renderer/features/workspace/workspaceSlice'
import { clearImagePrefetchCache, evictImagesFromCache } from '@renderer/lib/imagePrefetchCache'
import { useAppDispatch } from '@renderer/store/hooks'
import type { TransferPair, TransferSummary } from '@shared/contracts'
import { type MutableRefObject, useCallback, useState } from 'react'
import type { StatusNotice } from './useAnnotationDocument'

export interface PendingTransferDialog {
  mode: 'copy' | 'move'
  pairs: TransferPair[]
}

export function formatTransferNotice(actionLabel: string, summary: TransferSummary): string {
  const parts: string[] = [`${actionLabel}完成：成功 ${summary.succeeded} 筆`]
  if (summary.skipped > 0) {
    parts.push(`跳過（同目錄）${summary.skipped} 筆`)
  }
  if (summary.conflicts.length > 0) {
    parts.push(`同名衝突跳過 ${summary.conflicts.length} 筆`)
  }
  if (summary.failed.length > 0) {
    parts.push(`失敗 ${summary.failed.length} 筆（${summary.failed[0].error}）`)
  }
  return parts.join('、')
}

export interface UseFileTransferParams {
  transferPairs: TransferPair[]
  currentDir: string
  currentImgPathRef: MutableRefObject<string>
  flushSave: () => Promise<boolean>
  clearCanvasObjects: () => void
  resetActiveDocumentRefs: () => void
  onStatusMessage: (notice: StatusNotice | null) => void
}

export function useFileTransfer({
  transferPairs,
  currentDir,
  currentImgPathRef,
  flushSave,
  clearCanvasObjects,
  resetActiveDocumentRefs,
  onStatusMessage
}: UseFileTransferParams) {
  const dispatch = useAppDispatch()
  const [pendingTransfer, setPendingTransfer] = useState<PendingTransferDialog | null>(null)
  const [isTransferring, setIsTransferring] = useState(false)

  const handleRequestTransfer = useCallback(
    (mode: 'copy' | 'move'): void => {
      if (transferPairs.length === 0) {
        onStatusMessage({
          type: 'info',
          text: `請先按 Enter 標記要${mode === 'copy' ? '複製' : '移動'}的圖片與目標資料夾`
        })
        return
      }
      setPendingTransfer({ mode, pairs: transferPairs })
    },
    [onStatusMessage, transferPairs]
  )

  const closePendingTransfer = useCallback((): void => {
    if (!isTransferring) {
      setPendingTransfer(null)
    }
  }, [isTransferring])

  const handleConfirmTransfer = useCallback(async (): Promise<void> => {
    if (!pendingTransfer || isTransferring) {
      return
    }

    const { mode, pairs } = pendingTransfer
    setIsTransferring(true)
    try {
      const saved = await flushSave()
      if (!saved) {
        setPendingTransfer(null)
        return
      }

      if (mode === 'copy') {
        const result = await window.api.copyImg(pairs)
        onStatusMessage({
          type:
            result.summary.failed.length > 0 || result.summary.conflicts.length > 0
              ? 'warning'
              : 'info',
          text: formatTransferNotice('複製', result.summary)
        })
      } else {
        const result = await window.api.moveImg({ paths: pairs, currentDir })
        onStatusMessage({
          type:
            result.summary.failed.length > 0 || result.summary.conflicts.length > 0
              ? 'warning'
              : 'info',
          text: formatTransferNotice('移動', result.summary)
        })

        if (Array.isArray(result.movedSrcPaths) && result.movedSrcPaths.length > 0) {
          const movedSet = new Set(result.movedSrcPaths)
          if (currentImgPathRef.current && movedSet.has(currentImgPathRef.current)) {
            clearCanvasObjects()
            resetActiveDocumentRefs()
          }
          evictImagesFromCache(result.movedSrcPaths)
          dispatch(removeWorkspaceFiles(result.movedSrcPaths))
        } else if (result.files) {
          const stillExists = result.files.some((f) => f.fullpath === currentImgPathRef.current)
          if (!stillExists) {
            clearCanvasObjects()
            resetActiveDocumentRefs()
            clearImagePrefetchCache()
          } else {
            clearImagePrefetchCache(currentImgPathRef.current)
          }
          dispatch(replaceWorkspaceFiles(result.files))
        }
      }
    } catch (error) {
      onStatusMessage({
        type: 'error',
        text: `${mode === 'copy' ? '複製' : '移動'}失敗：${
          error instanceof Error ? error.message : String(error)
        }`
      })
    } finally {
      setIsTransferring(false)
      setPendingTransfer(null)
    }
  }, [
    clearCanvasObjects,
    currentDir,
    currentImgPathRef,
    dispatch,
    flushSave,
    isTransferring,
    onStatusMessage,
    pendingTransfer,
    resetActiveDocumentRefs
  ])

  return {
    pendingTransfer,
    isTransferring,
    handleRequestTransfer,
    handleConfirmTransfer,
    closePendingTransfer
  }
}
