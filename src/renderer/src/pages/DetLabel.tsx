import Canvas from '@renderer/components/canvas/canvas'
import { Button } from '@renderer/components/ui/button'
import { AddLabelDialog } from '@renderer/components/widgets/add-label'
import { ChangeLabel } from '@renderer/components/widgets/change-label'
import { FilterFilesName } from '@renderer/components/widgets/filter-files'
import Header from '@renderer/components/widgets/header'
import { MultiCheckbox } from '@renderer/components/widgets/multi-checkbox'
import { MultiRadio } from '@renderer/components/widgets/multi-radio'
import { MultiSelect } from '@renderer/components/widgets/multi-select'
import ToolBar from '@renderer/components/widgets/toolbar'
import { TransferConfirmDialog } from '@renderer/components/widgets/transfer-confirm-dialog'
import {
  addTargetDirs,
  assignFileTargetDir,
  clearFileTargetDir,
  selectFilteredWorkspaceFiles,
  selectTargetDirColorMap,
  selectTransferPairs,
  setSelectedTargetDirPath,
  setWorkspaceDirectory
} from '@renderer/features/workspace/workspaceSlice'
import { type StatusNotice, useAnnotationDocument } from '@renderer/hooks/useAnnotationDocument'
import { useFileTransfer } from '@renderer/hooks/useFileTransfer'
import { clearImagePrefetchCache } from '@renderer/lib/imagePrefetchCache'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import { Allotment } from 'allotment'
import 'allotment/dist/style.css'
import { ArrowRightLeft, Copy, FolderPlus } from 'lucide-react'
import { type JSX, useCallback, useEffect, useRef, useState } from 'react'

function DetLabel(): JSX.Element {
  const [statusMessage, setStatusMessage] = useState<StatusNotice | null>(null)
  const dispatch = useAppDispatch()

  const filteredFiles = useAppSelector(selectFilteredWorkspaceFiles)
  const targetDirColorMap = useAppSelector(selectTargetDirColorMap)
  const transferPairs = useAppSelector(selectTransferPairs)
  const targetDirs = useAppSelector((state) => state.workspace.targetDirs)
  const currentDir = useAppSelector((state) => state.workspace.currentDir)
  const selectedFilePath = useAppSelector((state) => state.workspace.selectedFilePath)
  const selectedTargetDirPath = useAppSelector((state) => state.workspace.selectedTargetDirPath)

  const resizeRafRef = useRef<number | null>(null)

  const triggerResizeEvent = useCallback((): void => {
    if (resizeRafRef.current !== null) {
      return
    }
    resizeRafRef.current = window.requestAnimationFrame(() => {
      resizeRafRef.current = null
      window.dispatchEvent(new Event('resize'))
    })
  }, [])

  useEffect(() => {
    return () => {
      if (resizeRafRef.current !== null) {
        window.cancelAnimationFrame(resizeRafRef.current)
      }
    }
  }, [])

  const {
    preservedShapes,
    currentImgPathRef,
    clearCanvasObjects,
    resetActiveDocumentRefs,
    invalidatePendingLoads,
    flushSave,
    handleCanvasReady,
    handleAnnotationMutated,
    handleUndo,
    handleRedo,
    handleFitCanvas,
    handleRelabelAnnotation,
    handleDeleteAnnotation,
    handleSelectFileStable,
    handleReachListEnd
  } = useAnnotationDocument({
    visibleFiles: filteredFiles,
    selectedFilePath,
    onStatusMessage: setStatusMessage
  })

  const {
    pendingTransfer,
    isTransferring,
    handleRequestTransfer,
    handleConfirmTransfer,
    closePendingTransfer
  } = useFileTransfer({
    transferPairs,
    currentDir,
    currentImgPathRef,
    flushSave,
    clearCanvasObjects,
    resetActiveDocumentRefs,
    onStatusMessage: setStatusMessage
  })

  const handleToGetDir = useCallback(async (): Promise<void> => {
    const dirs = await window.api.selectDirectories()
    if (dirs && dirs.length > 0) {
      dispatch(addTargetDirs(dirs))
    }
  }, [dispatch])

  const handleToGetFiles = useCallback(async (): Promise<void> => {
    const saved = await flushSave()
    if (!saved) {
      return
    }
    const response = await window.api.openFilesDirectory()
    if (response.canceled) {
      return
    }

    invalidatePendingLoads()
    clearCanvasObjects()
    clearImagePrefetchCache()
    resetActiveDocumentRefs()

    dispatch(setWorkspaceDirectory({ dir: response.dir, files: response.files }))

    if (response.warnings.length > 0) {
      setStatusMessage({
        type: 'warning',
        text: `載入完成，但有 ${response.warnings.length} 個異常項目（例如：${response.warnings[0]}）`
      })
    } else {
      setStatusMessage(null)
    }
  }, [clearCanvasObjects, dispatch, flushSave, invalidatePendingLoads, resetActiveDocumentRefs])

  const handleSelectTargetDir = useCallback(
    (dirPath: string): void => {
      dispatch(setSelectedTargetDirPath(dirPath))
    },
    [dispatch]
  )

  const handleAssignTargetDir = useCallback(
    (filePath: string): void => {
      if (!filePath || !selectedTargetDirPath) {
        return
      }
      dispatch(assignFileTargetDir({ filePath, targetDirPath: selectedTargetDirPath }))
    },
    [dispatch, selectedTargetDirPath]
  )

  const handleClearTargetDir = useCallback(
    (filePath: string): void => {
      if (!filePath) {
        return
      }
      dispatch(clearFileTargetDir(filePath))
    },
    [dispatch]
  )

  return (
    <div className="h-full border flex flex-col">
      {statusMessage && (
        <div
          className={`flex-none px-3 py-1 text-xs flex items-center justify-between border-b ${
            statusMessage.type === 'error'
              ? 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30'
              : statusMessage.type === 'warning'
                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                : 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/20'
          }`}
        >
          <span className="truncate">{statusMessage.text}</span>
          <button
            type="button"
            className="ml-3 text-xs underline opacity-80 hover:opacity-100"
            onClick={() => setStatusMessage(null)}
          >
            關閉
          </button>
        </div>
      )}
      <div className="flex-1 min-h-0">
        <Allotment minSize={100} onChange={triggerResizeEvent}>
          {/* canvas */}
          <Allotment.Pane minSize={300} className="">
            <div className="w-full h-full relative">
              <Canvas
                onAnnotationMutated={handleAnnotationMutated}
                onCanvasReady={handleCanvasReady}
                preservedShapes={preservedShapes}
              />
              <ToolBar onUndo={handleUndo} onRedo={handleRedo} onFitCanvas={handleFitCanvas} />
            </div>
          </Allotment.Pane>
          {/* sidebar */}
          <Allotment.Pane minSize={300} preferredSize={300}>
            <Allotment vertical minSize={100}>
              <Allotment.Pane>
                <div className="flex flex-col h-full">
                  <div className="flex-none">
                    <Header name={'Annotation'}>
                      <ChangeLabel />
                      <AddLabelDialog />
                    </Header>
                  </div>
                  <div className="flex-1 p-1 overflow-hidden">
                    <MultiCheckbox
                      onChangeItemLabel={handleRelabelAnnotation}
                      onDeleteItem={handleDeleteAnnotation}
                    />
                  </div>
                </div>
              </Allotment.Pane>
              <Allotment.Pane>
                <div className="flex flex-col h-full">
                  <div className="flex-none">
                    <Header name={'Target Folder List'}>
                      <Button
                        variant="link"
                        size="sm"
                        aria-label="Move marked files"
                        title="移動已標記檔案"
                        disabled={isTransferring}
                        onClick={() => handleRequestTransfer('move')}
                      >
                        <ArrowRightLeft className="h-5 w-5" />
                      </Button>
                      <Button
                        variant="link"
                        size="sm"
                        aria-label="Copy marked files"
                        title="複製已標記檔案"
                        disabled={isTransferring}
                        onClick={() => handleRequestTransfer('copy')}
                      >
                        <Copy className="h-5 w-5" />
                      </Button>
                      <Button
                        variant="link"
                        size="sm"
                        aria-label="Add target folder"
                        title="新增目標資料夾"
                        onClick={() => void handleToGetDir()}
                      >
                        <FolderPlus className="h-5 w-5" />
                      </Button>
                    </Header>
                  </div>
                  <div className="flex-1 p-1 overflow-hidden">
                    <MultiRadio
                      folders={targetDirs}
                      selectedPath={selectedTargetDirPath}
                      onSelectPath={handleSelectTargetDir}
                    />
                  </div>
                </div>
              </Allotment.Pane>
              <Allotment.Pane>
                <div className="flex flex-col h-full">
                  <Header name={'File List'}>
                    <FilterFilesName />
                    <Button
                      variant="link"
                      size="sm"
                      aria-label="Open image folder"
                      title="開啟圖片資料夾"
                      onClick={() => void handleToGetFiles()}
                    >
                      <FolderPlus className="h-5 w-5" />
                    </Button>
                  </Header>
                  <div className="flex-1 p-1 min-h-0 overflow-hidden">
                    <MultiSelect
                      selectedPath={selectedFilePath}
                      onSelectFile={handleSelectFileStable}
                      onAssignTargetDir={handleAssignTargetDir}
                      onClearTargetDir={handleClearTargetDir}
                      onReachListEnd={handleReachListEnd}
                      files={filteredFiles}
                      colorMap={targetDirColorMap}
                    />
                  </div>
                </div>
              </Allotment.Pane>
            </Allotment>
          </Allotment.Pane>
        </Allotment>
      </div>

      <TransferConfirmDialog
        pendingTransfer={pendingTransfer}
        isTransferring={isTransferring}
        onClose={closePendingTransfer}
        onConfirm={() => void handleConfirmTransfer()}
      />
    </div>
  )
}

export default DetLabel
