import { type JSX, memo, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import PaperContext from '../../context/PaperContext'
import {
  clearCrosshair,
  clearPolygonDraftGuides,
  initLayer,
  syncCanvasOverlay
} from './paperjsUtils'
import { ExtendedTool, toolPolygon, toolRect, toolRotation, toolSelect } from './Tools'
import { cancelActiveToolDraft } from './canvasController'
import { setCanvasZoomPercent } from '../../features/canvas/canvasUiSlice'
import { clearPathItems, setPathItem } from '../../features/canvas/pathSlice'
import { shouldIgnoreGlobalShortcut } from '@renderer/lib/shortcuts'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import type { LabelMeShape } from '@shared/contracts'
import paper from 'paper'

interface CanvasProps {
  onAnnotationMutated?: () => void
  onCanvasReady?: () => void
  preservedShapes?: readonly LabelMeShape[]
}

interface PendingWheelState {
  deltaY: number
  ctrlKey: boolean
  shiftKey: boolean
  offsetX: number
  offsetY: number
}

const MIN_CANVAS_ZOOM = 0.02
const MAX_CANVAS_ZOOM = 10
const WHEEL_ZOOM_SENSITIVITY = 0.0018
const PINCH_ZOOM_SENSITIVITY = 0.01
const MAX_WHEEL_DELTA_PER_FRAME = 250

export function normalizeWheelDeltaY(deltaY: number, deltaMode: number): number {
  if (!Number.isFinite(deltaY)) {
    return 0
  }
  if (deltaMode === 1) {
    return deltaY * 32
  }
  if (deltaMode === 2) {
    return deltaY * 400
  }
  return deltaY
}

export function computeProportionalZoom(oldZoom: number, deltaY: number, isPinch: boolean): number {
  if (!Number.isFinite(oldZoom) || oldZoom <= 0 || !Number.isFinite(deltaY) || deltaY === 0) {
    return oldZoom
  }
  const clampedDelta = Math.max(
    -MAX_WHEEL_DELTA_PER_FRAME,
    Math.min(MAX_WHEEL_DELTA_PER_FRAME, deltaY)
  )
  const sensitivity = isPinch ? PINCH_ZOOM_SENSITIVITY : WHEEL_ZOOM_SENSITIVITY
  const nextZoom = oldZoom * Math.exp(-clampedDelta * sensitivity)
  if (!Number.isFinite(nextZoom)) {
    return oldZoom
  }
  return Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, nextZoom))
}

const CanvasInner = ({
  onAnnotationMutated,
  onCanvasReady,
  preservedShapes
}: CanvasProps): JSX.Element => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const { scope } = useContext(PaperContext)
  const dispatch = useAppDispatch()
  const activeTool = useAppSelector((state) => state.tool.activeTool)
  const activeLabel = useAppSelector((state) => state.settings.activeLabel)
  const pathItems = useAppSelector((state) => state.path.PathItem)
  const showLabelTags = useAppSelector((state) => state.canvasUi.showLabelTags)
  const [isSpacePanning, setIsSpacePanning] = useState(false)

  const onMutateRef = useRef(onAnnotationMutated)
  const onReadyRef = useRef(onCanvasReady)
  const activeToolRef = useRef(activeTool)
  const activeLabelRef = useRef(activeLabel)
  const showLabelTagsRef = useRef(showLabelTags)
  const preservedShapesRef = useRef(preservedShapes)
  const spacePanningRef = useRef(false)

  useLayoutEffect(() => {
    onMutateRef.current = onAnnotationMutated
    onReadyRef.current = onCanvasReady
    activeToolRef.current = activeTool
    activeLabelRef.current = activeLabel
    showLabelTagsRef.current = showLabelTags
    preservedShapesRef.current = preservedShapes
  }, [onAnnotationMutated, onCanvasReady, activeTool, activeLabel, showLabelTags, preservedShapes])

  const wheelRafRef = useRef<number | null>(null)
  const pendingWheelRef = useRef<PendingWheelState | null>(null)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.code !== 'Space' || e.repeat) {
        return
      }
      if (shouldIgnoreGlobalShortcut(e.target, e)) {
        return
      }
      e.preventDefault()
      spacePanningRef.current = true
      setIsSpacePanning(true)
      clearCrosshair(scope ?? paper.PaperScope.get(1))
    }

    const handleKeyUp = (e: KeyboardEvent): void => {
      if (e.code !== 'Space') {
        return
      }
      spacePanningRef.current = false
      setIsSpacePanning(false)
    }

    const handleWindowBlur = (): void => {
      spacePanningRef.current = false
      setIsSpacePanning(false)
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', handleWindowBlur)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', handleWindowBlur)
    }
  }, [scope])

  useEffect(() => {
    if (!scope || !canvasRef.current) {
      return
    }

    scope.setup(canvasRef.current)
    initLayer(scope, activeLabelRef.current)

    const handleSync = (): void => {
      dispatch(setPathItem())
    }
    const handleMutate = (): void => {
      dispatch(setPathItem())
      syncCanvasOverlay(scope, {
        showLabelTags: showLabelTagsRef.current,
        preservedShapes: preservedShapesRef.current
      })
      onMutateRef.current?.()
    }

    const toolOptions = {
      isSpacePanning: () => spacePanningRef.current
    }
    const rectTool = toolRect(scope, handleMutate, handleSync, toolOptions)
    const polygonTool = toolPolygon(scope, handleMutate, handleSync, toolOptions)
    const rotationTool = toolRotation(scope, handleMutate, handleSync, toolOptions)
    const selectTool = toolSelect(scope, handleSync, handleMutate, toolOptions)

    const tools: ExtendedTool[] = [rectTool, polygonTool, rotationTool, selectTool]
    const initialTool = tools.find((t) => t.name === activeToolRef.current) ?? rectTool
    initialTool.activate()

    onReadyRef.current?.()

    return () => {
      if (wheelRafRef.current !== null) {
        window.cancelAnimationFrame(wheelRafRef.current)
        wheelRafRef.current = null
      }
      pendingWheelRef.current = null
      polygonTool.cancelDraft?.()
      rectTool.remove()
      polygonTool.remove()
      rotationTool.remove()
      selectTool.remove()
      if (scope.project) {
        scope.project.clear()
        scope.project.remove()
      }
      dispatch(clearPathItems())
    }
  }, [scope, dispatch])

  useEffect(() => {
    if (!scope || !scope.project) {
      return
    }
    const labelLayer = scope.project.getItem({ class: scope.Layer, name: 'label' })
    if (labelLayer) {
      labelLayer.data.labelName = activeLabel
    }
  }, [scope, activeLabel])

  // Keep on-canvas class tags and read-only preserved shapes synchronized with Redux visibility/items
  useEffect(() => {
    const activeScope = scope ?? paper.PaperScope.get(1)
    if (!activeScope || !activeScope.project) {
      return
    }
    syncCanvasOverlay(activeScope, {
      showLabelTags,
      preservedShapes
    })
  }, [scope, pathItems, showLabelTags, preservedShapes])

  // Clear crosshair guides and unfinished polygon drafts when switching tools
  useEffect(() => {
    const activeScope = scope ?? paper.PaperScope.get(1)
    if (activeTool !== 'toolPolygon') {
      cancelActiveToolDraft(activeScope)
      clearPolygonDraftGuides(activeScope)
    }
    if (activeTool === 'toolSelect') {
      clearCrosshair(activeScope)
    }
  }, [scope, activeTool])

  // Attach non-passive wheel listener so trackpad pinch-to-zoom (ctrlKey + wheel)
  // does not trigger browser page zoom, and coalesce updates to 1 per animation frame.
  useEffect(() => {
    const canvasEl = canvasRef.current
    if (!canvasEl) {
      return
    }

    const handleNativeWheel = (e: WheelEvent): void => {
      e.preventDefault()

      const normalizedDeltaY = normalizeWheelDeltaY(e.deltaY, e.deltaMode)
      if (normalizedDeltaY === 0) {
        return
      }

      const pending = pendingWheelRef.current
      if (pending && pending.ctrlKey === e.ctrlKey && pending.shiftKey === e.shiftKey) {
        pending.deltaY += normalizedDeltaY
        pending.offsetX = e.offsetX
        pending.offsetY = e.offsetY
      } else {
        pendingWheelRef.current = {
          deltaY: normalizedDeltaY,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          offsetX: e.offsetX,
          offsetY: e.offsetY
        }
      }

      if (wheelRafRef.current !== null) {
        return
      }

      wheelRafRef.current = window.requestAnimationFrame(() => {
        wheelRafRef.current = null
        const state = pendingWheelRef.current
        pendingWheelRef.current = null
        const activeScope = scope ?? paper.PaperScope.get(1)
        if (!state || !activeScope || !activeScope.view) {
          return
        }

        const view = activeScope.view
        if (state.shiftKey && !state.ctrlKey) {
          view.center = view.center.add(new paper.Point(0.5 * state.deltaY, 0))
          return
        }

        const viewPosition = view.viewToProject(new paper.Point(state.offsetX, state.offsetY))
        const oldZoom = view.zoom
        const center = view.center
        const zoom = computeProportionalZoom(oldZoom, state.deltaY, state.ctrlKey)
        if (zoom !== oldZoom && Number.isFinite(zoom)) {
          const beta = oldZoom / zoom
          const pc = viewPosition.subtract(center)
          const offset = viewPosition.subtract(pc.multiply(beta)).subtract(center)
          view.zoom = zoom
          view.center = center.add(offset)
          dispatch(setCanvasZoomPercent(zoom * 100))
          syncCanvasOverlay(activeScope, {
            showLabelTags: showLabelTagsRef.current,
            preservedShapes: preservedShapesRef.current
          })
        }
      })
    }

    const handleMouseLeave = (): void => {
      clearCrosshair(scope ?? paper.PaperScope.get(1))
    }

    canvasEl.addEventListener('wheel', handleNativeWheel, { passive: false })
    canvasEl.addEventListener('mouseleave', handleMouseLeave)
    return () => {
      canvasEl.removeEventListener('wheel', handleNativeWheel)
      canvasEl.removeEventListener('mouseleave', handleMouseLeave)
    }
  }, [scope, dispatch])

  const isDrawingTool =
    activeTool === 'toolRect' || activeTool === 'toolPolygon' || activeTool === 'toolRotation'
  const cursorClass = isSpacePanning
    ? 'cursor-grab'
    : isDrawingTool
      ? 'cursor-crosshair'
      : 'cursor-default'

  return (
    <canvas
      ref={canvasRef}
      id="canvas"
      className={`flex-none w-full h-full ${cursorClass}`}
      data-paper-resize="true"
      onContextMenu={(e) => {
        if (activeTool === 'toolPolygon') {
          e.preventDefault()
        }
      }}
    />
  )
}

const Canvas = memo(CanvasInner)
export default Canvas
