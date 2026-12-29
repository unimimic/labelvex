import {
  type AnnotationHistoryState,
  canRedoHistory,
  canUndoHistory,
  createAnnotationHistory,
  pushHistorySnapshot,
  redoHistory,
  undoHistory
} from '@renderer/components/canvas/annotationHistory'
import {
  cancelActiveToolDraft,
  deleteAnnotationItem,
  getActivePaperScope,
  relabelAnnotationItem
} from '@renderer/components/canvas/canvasController'
import {
  extractEditableShapes,
  readJsonLabel,
  renderEditableShapes,
  serializeLabelDocument
} from '@renderer/components/canvas/fsModule'
import {
  type ParsedLabelContext,
  shouldPersistLabelDocument
} from '@renderer/components/canvas/labelSerializer'
import {
  clearCrosshair,
  clearPolygonDraftGuides,
  fitCanvas,
  syncCanvasOverlay
} from '@renderer/components/canvas/paperjsUtils'
import PaperContext from '@renderer/context/PaperContext'
import {
  resetCanvasUiForEmpty,
  setCanvasImageSize,
  setCanvasSaveStatus,
  setCanvasZoomPercent,
  setHistoryAvailability
} from '@renderer/features/canvas/canvasUiSlice'
import { clearPathItems, setPathItem } from '@renderer/features/canvas/pathSlice'
import {
  setSelectedFilePath,
  updateFileClasses,
  type WorkspaceFileItem
} from '@renderer/features/workspace/workspaceSlice'
import { registerBeforeCloseHook } from '@renderer/lib/appCloseRegistry'
import {
  loadDecodedImage,
  pinActiveImageInCache,
  prefetchAdjacentImages
} from '@renderer/lib/imagePrefetchCache'
import { hasOpenModalDialog, isEditableElement } from '@renderer/lib/shortcuts'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import type { LabelMeShape } from '@shared/contracts'
import paper from 'paper'
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'

export interface StatusNotice {
  type: 'info' | 'warning' | 'error'
  text: string
}

const EMPTY_DOC_CONTEXT: ParsedLabelContext = {
  shapes: [],
  rectangles: [],
  preservedShapes: [],
  docMeta: {
    version: '4.6.0',
    flags: {},
    extra: {}
  }
}

function clearRasterBitmap(raster: paper.Raster): void {
  raster.onLoad = null
  raster.onError = null
  ;(raster as unknown as { image: HTMLImageElement | null }).image = null
}

export interface UseAnnotationDocumentParams {
  visibleFiles: readonly WorkspaceFileItem[]
  selectedFilePath: string
  onStatusMessage: (notice: StatusNotice | null) => void
}

export function useAnnotationDocument({
  visibleFiles,
  selectedFilePath,
  onStatusMessage
}: UseAnnotationDocumentParams) {
  const dispatch = useAppDispatch()
  const { scope: contextScope } = useContext(PaperContext)
  const showLabelTags = useAppSelector((state) => state.canvasUi.showLabelTags)
  const autoSaveEmptyLabel = useAppSelector((state) => state.settings.autoSaveEmptyLabel)
  const [preservedShapes, setPreservedShapes] = useState<LabelMeShape[]>([])

  const visibleFilesRef = useRef(visibleFiles)
  const selectedFilePathRef = useRef(selectedFilePath)
  const showLabelTagsRef = useRef(showLabelTags)
  const autoSaveEmptyLabelRef = useRef(autoSaveEmptyLabel)
  const onStatusMessageRef = useRef(onStatusMessage)

  useLayoutEffect(() => {
    visibleFilesRef.current = visibleFiles
    selectedFilePathRef.current = selectedFilePath
    showLabelTagsRef.current = showLabelTags
    autoSaveEmptyLabelRef.current = autoSaveEmptyLabel
    onStatusMessageRef.current = onStatusMessage
  }, [visibleFiles, selectedFilePath, showLabelTags, autoSaveEmptyLabel, onStatusMessage])

  const isDirtyRef = useRef(false)
  const mutationVersionRef = useRef(0)
  const isMountedRef = useRef(true)
  const hasExistingLabelRef = useRef(false)
  const corruptedLabelRef = useRef(false)
  const currentImgPathRef = useRef('')
  const docContextRef = useRef<ParsedLabelContext>(EMPTY_DOC_CONTEXT)
  const loadRequestIdRef = useRef(0)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveInFlightRef = useRef<Promise<boolean> | null>(null)
  const historyRef = useRef<AnnotationHistoryState>(createAnnotationHistory())

  const resolveScope = useCallback(() => getActivePaperScope(contextScope), [contextScope])

  const syncHistoryAvailability = useCallback((): void => {
    dispatch(
      setHistoryAvailability({
        canUndo: canUndoHistory(historyRef.current),
        canRedo: canRedoHistory(historyRef.current)
      })
    )
  }, [dispatch])

  const clearCanvasObjects = useCallback((): void => {
    const scope = resolveScope()
    if (scope && scope.project) {
      const labelLayer = scope.project.getItem({
        class: paper.Layer,
        name: 'label'
      }) as paper.Layer | null
      if (labelLayer) {
        labelLayer.removeChildren()
      }
      const img = scope.project.getItem({ class: paper.Raster }) as paper.Raster | null
      if (img) {
        clearRasterBitmap(img)
      }
      cancelActiveToolDraft(scope)
      clearPolygonDraftGuides(scope)
      syncCanvasOverlay(scope, { showLabelTags: false, preservedShapes: [] })
      clearCrosshair(scope)
    }
    historyRef.current = createAnnotationHistory()
    pinActiveImageInCache(null)
    setPreservedShapes([])
    dispatch(clearPathItems())
    dispatch(resetCanvasUiForEmpty())
  }, [dispatch, resolveScope])

  const resetActiveDocumentRefs = useCallback((): void => {
    currentImgPathRef.current = ''
    pinActiveImageInCache(null)
    isDirtyRef.current = false
    mutationVersionRef.current += 1
    hasExistingLabelRef.current = false
    corruptedLabelRef.current = false
    docContextRef.current = EMPTY_DOC_CONTEXT
    historyRef.current = createAnnotationHistory()
    setPreservedShapes([])
    syncHistoryAvailability()
  }, [syncHistoryAvailability])

  const invalidatePendingLoads = useCallback((): void => {
    loadRequestIdRef.current += 1
  }, [])

  const flushSave = useCallback(
    async (options?: { forceEmpty?: boolean }): Promise<boolean> => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }

      const prevSave = saveInFlightRef.current
      const imgPath = currentImgPathRef.current
      const capturedVersion = mutationVersionRef.current
      const allowEmptyNewFile = Boolean(options?.forceEmpty)
      const shouldSaveNewEmpty =
        allowEmptyNewFile && !hasExistingLabelRef.current && !corruptedLabelRef.current

      if (!imgPath || (!isDirtyRef.current && !shouldSaveNewEmpty)) {
        return prevSave ? await prevSave : true
      }

      // Snapshot Paper.js annotations synchronously before awaiting any in-flight save,
      // so route-change unmount cleanup cannot destroy scope.project before serialization.
      const scope = resolveScope()
      if (!scope || !scope.project) {
        return prevSave ? await prevSave : true
      }
      const img = scope.project.getItem({ class: paper.Raster }) as paper.Raster | null
      const labelLayer = scope.project.getItem({
        class: paper.Layer,
        name: 'label'
      }) as paper.Layer | null
      if (!img || !labelLayer || img.width <= 0 || img.height <= 0) {
        return prevSave ? await prevSave : true
      }

      const serialized = serializeLabelDocument(
        labelLayer.children,
        imgPath,
        img,
        docContextRef.current
      )
      if (!serialized) {
        return prevSave ? await prevSave : true
      }

      if (
        !shouldPersistLabelDocument({
          isDirty: isDirtyRef.current,
          hasExistingJson: hasExistingLabelRef.current,
          totalShapes: serialized.totalShapes,
          allowEmptyNewFile
        })
      ) {
        if (
          currentImgPathRef.current === imgPath &&
          mutationVersionRef.current === capturedVersion
        ) {
          isDirtyRef.current = false
          dispatch(setCanvasSaveStatus('idle'))
        }
        return prevSave ? await prevSave : true
      }

      // Never silently overwrite a corrupted label file unless user explicitly drew new shapes
      if (corruptedLabelRef.current && serialized.totalShapes === 0) {
        return prevSave ? await prevSave : true
      }

      dispatch(setCanvasSaveStatus('saving'))

      const savePromise = (async (): Promise<boolean> => {
        if (prevSave) {
          try {
            await prevSave
          } catch {
            // Prior save failure was already surfaced
          }
        }
        const result = await window.api.saveLabel({
          targetpath: imgPath,
          data: serialized.jsonText
        })
        if (!result.ok) {
          if (isMountedRef.current) {
            dispatch(setCanvasSaveStatus('error'))
            onStatusMessageRef.current({
              type: 'error',
              text: `標註存檔失敗：${result.error || '未知錯誤'}`
            })
          }
          return false
        }
        if (currentImgPathRef.current === imgPath) {
          if (mutationVersionRef.current === capturedVersion) {
            isDirtyRef.current = false
            dispatch(setCanvasSaveStatus('saved'))
          }
          hasExistingLabelRef.current = true
          corruptedLabelRef.current = false
        }
        dispatch(
          updateFileClasses({
            path: imgPath,
            classes: serialized.classes,
            hasLabelFile: true
          })
        )
        return true
      })()

      saveInFlightRef.current = savePromise
      try {
        return await savePromise
      } finally {
        if (saveInFlightRef.current === savePromise) {
          saveInFlightRef.current = null
        }
      }
    },
    [dispatch, resolveScope]
  )

  const flushSaveBeforeLeave = useCallback((): Promise<boolean> => {
    return flushSave({ forceEmpty: autoSaveEmptyLabelRef.current })
  }, [flushSave])

  const loadImageIntoCanvas = useCallback(
    async (nextPath: string): Promise<void> => {
      const requestId = ++loadRequestIdRef.current
      onStatusMessageRef.current(null)

      const scope = resolveScope()
      cancelActiveToolDraft(scope)
      clearPolygonDraftGuides(scope)
      clearCrosshair(scope)
      const labelLayer = scope?.project?.getItem({
        class: paper.Layer,
        name: 'label'
      }) as paper.Layer | null
      if (labelLayer) {
        labelLayer.removeChildren()
      }
      const prevImg = scope?.project?.getItem({ class: paper.Raster }) as paper.Raster | null
      if (prevImg) {
        clearRasterBitmap(prevImg)
      }
      syncCanvasOverlay(scope, { showLabelTags: false, preservedShapes: [] })
      dispatch(clearPathItems())

      // Clear active document state until the new image actually decodes so a failed load
      // never leaves stale raster/history pointing at nextPath or blocks retrying the click.
      currentImgPathRef.current = ''
      isDirtyRef.current = false
      mutationVersionRef.current += 1
      hasExistingLabelRef.current = false
      corruptedLabelRef.current = false
      docContextRef.current = EMPTY_DOC_CONTEXT
      historyRef.current = createAnnotationHistory()
      setPreservedShapes([])
      syncHistoryAvailability()
      pinActiveImageInCache(nextPath)

      try {
        // Stream image via labelvex-media:// (hitting LRU prefetch cache when browsing)
        // in parallel with lightweight JSON label IPC (~2KB instead of multi-MB Base64).
        const [decodedImage, labelRes] = await Promise.all([
          loadDecodedImage(nextPath),
          window.api.getLabel(nextPath)
        ])

        if (requestId !== loadRequestIdRef.current) {
          return
        }

        if (!labelRes.ok) {
          onStatusMessageRef.current({
            type: 'error',
            text: `讀取標註失敗：${labelRes.error || '無法讀取檔案'}`
          })
        }

        const activeScope = resolveScope()
        const img = activeScope?.project?.getItem({ class: paper.Raster }) as paper.Raster | null
        const activeLabelLayer = activeScope?.project?.getItem({
          class: paper.Layer,
          name: 'label'
        }) as paper.Layer | null
        if (!img) {
          return
        }

        currentImgPathRef.current = nextPath
        hasExistingLabelRef.current = Boolean(labelRes.hasExistingLabel)
        corruptedLabelRef.current = Boolean(labelRes.labelError || !labelRes.ok)
        if (labelRes.labelError) {
          onStatusMessageRef.current({
            type: 'warning',
            text: `標註檔解析失敗（原檔保留未覆蓋）：${labelRes.labelError}`
          })
        }

        img.onLoad = null
        img.onError = null
        ;(img as unknown as { image: HTMLImageElement }).image = decodedImage
        const fittedZoom = fitCanvas(activeScope)
        const parsedDoc = readJsonLabel(labelRes.labelData, img, activeLabelLayer)
        docContextRef.current = parsedDoc
        historyRef.current = createAnnotationHistory(parsedDoc.shapes)
        setPreservedShapes(parsedDoc.preservedShapes)
        syncHistoryAvailability()
        dispatch(setCanvasImageSize({ width: img.width, height: img.height }))
        if (fittedZoom !== null) {
          dispatch(setCanvasZoomPercent(fittedZoom * 100))
        }
        dispatch(setCanvasSaveStatus('idle'))
        dispatch(setPathItem())
        syncCanvasOverlay(activeScope, {
          showLabelTags: showLabelTagsRef.current,
          preservedShapes: parsedDoc.preservedShapes
        })

        // Speculatively pre-decode adjacent images during idle time
        prefetchAdjacentImages(visibleFilesRef.current, nextPath)
      } catch (error) {
        if (requestId !== loadRequestIdRef.current) {
          return
        }
        currentImgPathRef.current = ''
        pinActiveImageInCache(null)
        dispatch(resetCanvasUiForEmpty())
        onStatusMessageRef.current({
          type: 'error',
          text: `載入圖片失敗：${error instanceof Error ? error.message : String(error)}`
        })
      }
    },
    [dispatch, resolveScope, syncHistoryAvailability]
  )

  const handleCanvasReady = useCallback((): void => {
    const restoredPath = selectedFilePathRef.current
    if (restoredPath) {
      void loadImageIntoCanvas(restoredPath)
    }
  }, [loadImageIntoCanvas])

  const scheduleAutoSave = useCallback((): void => {
    if (!currentImgPathRef.current) {
      return
    }
    isDirtyRef.current = true
    mutationVersionRef.current += 1
    dispatch(setCanvasSaveStatus('dirty'))
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
    }
    autoSaveTimerRef.current = setTimeout(() => {
      void flushSave()
    }, 600)
  }, [dispatch, flushSave])

  const handleAnnotationMutated = useCallback((): void => {
    if (!currentImgPathRef.current) {
      return
    }
    const scope = resolveScope()
    const img = scope?.project?.getItem({ class: paper.Raster }) as paper.Raster | null
    const labelLayer = scope?.project?.getItem({
      class: paper.Layer,
      name: 'label'
    }) as paper.Layer | null
    if (img && labelLayer && img.width > 0 && img.height > 0) {
      const currentShapes = extractEditableShapes(labelLayer.children, img)
      historyRef.current = pushHistorySnapshot(historyRef.current, currentShapes)
      syncHistoryAvailability()
    }
    scheduleAutoSave()
  }, [resolveScope, scheduleAutoSave, syncHistoryAvailability])

  const applyHistoryTransition = useCallback(
    (nextHistory: AnnotationHistoryState): void => {
      if (nextHistory === historyRef.current || !currentImgPathRef.current) {
        return
      }
      const scope = resolveScope()
      const img = scope?.project?.getItem({ class: paper.Raster }) as paper.Raster | null
      const labelLayer = scope?.project?.getItem({
        class: paper.Layer,
        name: 'label'
      }) as paper.Layer | null
      if (!scope || !img || !labelLayer || img.width <= 0 || img.height <= 0) {
        return
      }
      historyRef.current = nextHistory
      syncHistoryAvailability()
      renderEditableShapes(nextHistory.present, img, labelLayer)
      dispatch(setPathItem())
      syncCanvasOverlay(scope, {
        showLabelTags: showLabelTagsRef.current,
        preservedShapes: docContextRef.current.preservedShapes
      })
      scheduleAutoSave()
    },
    [dispatch, resolveScope, scheduleAutoSave, syncHistoryAvailability]
  )

  const handleUndo = useCallback((): void => {
    applyHistoryTransition(undoHistory(historyRef.current))
  }, [applyHistoryTransition])

  const handleRedo = useCallback((): void => {
    applyHistoryTransition(redoHistory(historyRef.current))
  }, [applyHistoryTransition])

  const handleFitCanvas = useCallback((): void => {
    const scope = resolveScope()
    const nextZoom = fitCanvas(scope)
    if (nextZoom !== null) {
      dispatch(setCanvasZoomPercent(nextZoom * 100))
      syncCanvasOverlay(scope, {
        showLabelTags: showLabelTagsRef.current,
        preservedShapes: docContextRef.current.preservedShapes
      })
    }
  }, [dispatch, resolveScope])

  const handleRelabelAnnotation = useCallback(
    (id: number, nextLabel: string): void => {
      const scope = resolveScope()
      if (!relabelAnnotationItem(id, nextLabel, scope)) {
        return
      }
      dispatch(setPathItem())
      syncCanvasOverlay(scope, {
        showLabelTags: showLabelTagsRef.current,
        preservedShapes: docContextRef.current.preservedShapes
      })
      handleAnnotationMutated()
    },
    [dispatch, handleAnnotationMutated, resolveScope]
  )

  const handleDeleteAnnotation = useCallback(
    (id: number): void => {
      const scope = resolveScope()
      if (!deleteAnnotationItem(id, scope)) {
        return
      }
      dispatch(setPathItem())
      syncCanvasOverlay(scope, {
        showLabelTags: showLabelTagsRef.current,
        preservedShapes: docContextRef.current.preservedShapes
      })
      handleAnnotationMutated()
    },
    [dispatch, handleAnnotationMutated, resolveScope]
  )

  const handleSelectFile = useCallback(
    async (nextPath: string): Promise<void> => {
      if (!nextPath || nextPath === currentImgPathRef.current) {
        return
      }

      const shouldAutoSaveEmpty =
        autoSaveEmptyLabelRef.current &&
        Boolean(currentImgPathRef.current) &&
        !hasExistingLabelRef.current &&
        !corruptedLabelRef.current

      if (isDirtyRef.current || saveInFlightRef.current || shouldAutoSaveEmpty) {
        const saved = await flushSaveBeforeLeave()
        if (!saved) {
          return
        }
      }

      dispatch(setSelectedFilePath(nextPath))
      await loadImageIntoCanvas(nextPath)
    },
    [dispatch, flushSaveBeforeLeave, loadImageIntoCanvas]
  )

  const handleSelectFileStable = useCallback(
    (filePath: string): void => {
      void handleSelectFile(filePath)
    },
    [handleSelectFile]
  )

  const handleReachListEnd = useCallback((): void => {
    if (
      !autoSaveEmptyLabelRef.current ||
      !currentImgPathRef.current ||
      hasExistingLabelRef.current ||
      corruptedLabelRef.current ||
      isDirtyRef.current
    ) {
      return
    }
    void flushSave({ forceEmpty: true }).then((ok) => {
      if (ok && isMountedRef.current) {
        onStatusMessageRef.current({
          type: 'info',
          text: '已是最後一張，已自動存為空標註檔'
        })
      }
    })
  }, [flushSave])

  // Ctrl/Cmd+S manual save and Ctrl/Cmd+Z / Shift+Z / Ctrl+Y undo/redo shortcuts
  useEffect(() => {
    const handleDocumentShortcuts = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) {
        return
      }
      if (hasOpenModalDialog()) {
        return
      }
      const key = e.key.toLowerCase()
      if (key === 's') {
        e.preventDefault()
        const wasNewEmptyCandidate = !hasExistingLabelRef.current && !corruptedLabelRef.current
        void flushSave({ forceEmpty: true }).then((ok) => {
          if (ok && isMountedRef.current && currentImgPathRef.current) {
            if (corruptedLabelRef.current) {
              onStatusMessageRef.current({
                type: 'warning',
                text: '原標註檔已損壞未覆寫，請先繪製新標註或手動修復原檔'
              })
            } else {
              const scope = resolveScope()
              const labelLayer = scope?.project?.getItem({
                class: paper.Layer,
                name: 'label'
              }) as paper.Layer | null
              const hasAnyShapes =
                Boolean(labelLayer && labelLayer.children.length > 0) ||
                docContextRef.current.preservedShapes.length > 0
              onStatusMessageRef.current({
                type: 'info',
                text:
                  wasNewEmptyCandidate && !hasAnyShapes
                    ? '已存為空標註檔（正常影像）'
                    : '標註已存檔'
              })
            }
          }
        })
      } else if (key === 'z' && !isEditableElement(e.target)) {
        e.preventDefault()
        if (e.shiftKey) {
          handleRedo()
        } else {
          handleUndo()
        }
      } else if (key === 'y' && !e.shiftKey && !isEditableElement(e.target)) {
        e.preventDefault()
        handleRedo()
      }
    }
    document.addEventListener('keydown', handleDocumentShortcuts)
    return () => {
      document.removeEventListener('keydown', handleDocumentShortcuts)
    }
  }, [flushSave, handleRedo, handleUndo, resolveScope])

  // Register flushSaveBeforeLeave with app-level close coordinator and flush when leaving DetLabel route
  useEffect(() => {
    isMountedRef.current = true
    const requestIdRef = loadRequestIdRef
    const unregisterCloseHook = registerBeforeCloseHook(flushSaveBeforeLeave)
    return () => {
      isMountedRef.current = false
      unregisterCloseHook()
      requestIdRef.current += 1
      void flushSaveBeforeLeave()
    }
  }, [flushSaveBeforeLeave])

  return {
    preservedShapes,
    currentImgPathRef,
    clearCanvasObjects,
    resetActiveDocumentRefs,
    invalidatePendingLoads,
    flushSave: flushSaveBeforeLeave,
    handleCanvasReady,
    handleAnnotationMutated,
    handleUndo,
    handleRedo,
    handleFitCanvas,
    handleRelabelAnnotation,
    handleDeleteAnnotation,
    handleSelectFileStable,
    handleReachListEnd
  }
}
