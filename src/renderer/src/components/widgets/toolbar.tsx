import { Button } from '@renderer/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@renderer/components/ui/toggle-group'
import { toggleShowLabelTags } from '@renderer/features/canvas/canvasUiSlice'
import { setActiveTool } from '@renderer/features/canvas/toolSlice'
import { toggleAutoSaveEmptyLabel } from '@renderer/features/settings/settingsSlice'
import { shouldIgnoreGlobalShortcut } from '@renderer/lib/shortcuts'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import {
  FileCheck2,
  Maximize2,
  MousePointerSquareDashed,
  Pentagon,
  Redo2,
  Square,
  Tag,
  Undo2
} from 'lucide-react'
import { type JSX, memo, useCallback, useEffect } from 'react'

function RotatedBoxIcon({ className }: { className?: string }): JSX.Element {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <g transform="rotate(-20 12 13)">
        <rect x="5.5" y="8.5" width="13" height="9.5" rx="1" />
        <line x1="12" y1="8.5" x2="12" y2="5" />
        <circle cx="12" cy="3.5" r="1.5" />
      </g>
    </svg>
  )
}

interface ToolBarProps {
  onUndo?: () => void
  onRedo?: () => void
  onFitCanvas?: () => void
}

const ToolBarInner = ({ onUndo, onRedo, onFitCanvas }: ToolBarProps): JSX.Element => {
  const dispatch = useAppDispatch()
  const activeTool = useAppSelector((state) => state.tool.activeTool)
  const { canUndo, canRedo, showLabelTags } = useAppSelector((state) => state.canvasUi)
  const autoSaveEmptyLabel = useAppSelector((state) => state.settings.autoSaveEmptyLabel)

  const handleOnValueChange = useCallback(
    (value: string): void => {
      if (value) {
        dispatch(setActiveTool(value))
      }
    },
    [dispatch]
  )

  useEffect(() => {
    const handleGlobalShortcuts = (e: KeyboardEvent): void => {
      if (shouldIgnoreGlobalShortcut(e.target, e)) {
        return
      }
      if (e.code === 'KeyW') {
        e.preventDefault()
        if (activeTool === 'toolRect') {
          dispatch(setActiveTool('toolSelect'))
        } else {
          dispatch(setActiveTool('toolRect'))
        }
      } else if (e.code === 'KeyP') {
        e.preventDefault()
        if (activeTool === 'toolPolygon') {
          dispatch(setActiveTool('toolSelect'))
        } else {
          dispatch(setActiveTool('toolPolygon'))
        }
      } else if (e.code === 'KeyO') {
        e.preventDefault()
        if (activeTool === 'toolRotation') {
          dispatch(setActiveTool('toolSelect'))
        } else {
          dispatch(setActiveTool('toolRotation'))
        }
      } else if (e.code === 'KeyV') {
        e.preventDefault()
        dispatch(setActiveTool('toolSelect'))
      } else if (e.code === 'KeyL') {
        e.preventDefault()
        dispatch(toggleShowLabelTags())
      } else if (e.code === 'Digit0' || e.code === 'KeyR') {
        if (onFitCanvas) {
          e.preventDefault()
          onFitCanvas()
        }
      }
    }
    document.addEventListener('keydown', handleGlobalShortcuts)
    return () => {
      document.removeEventListener('keydown', handleGlobalShortcuts)
    }
  }, [activeTool, dispatch, onFitCanvas])

  return (
    <div className="absolute right-2 top-2 flex items-center gap-1 rounded-md border bg-background/85 backdrop-blur-sm p-1 shadow-sm">
      <ToggleGroup type="single" onValueChange={handleOnValueChange} value={activeTool}>
        <ToggleGroupItem value="toolRect" aria-label="Rectangle tool" title="繪製矩形 (W)">
          <Square className="h-4 w-4" />
        </ToggleGroupItem>
        <ToggleGroupItem
          value="toolPolygon"
          aria-label="Polygon tool"
          title="繪製多邊形 (P) — 點擊加點、點起點/雙擊/Enter 封閉、右鍵/Backspace 退回一點、Esc 取消"
        >
          <Pentagon className="h-4 w-4" />
        </ToggleGroupItem>
        <ToggleGroupItem
          value="toolRotation"
          aria-label="Rotation tool"
          title="繪製旋轉框 (O) — 拖曳畫框、拖曳上方圓點或按 Q/E 旋轉 (Shift 吸附/微調)"
        >
          <RotatedBoxIcon className="h-4 w-4" />
        </ToggleGroupItem>
        <ToggleGroupItem value="toolSelect" aria-label="Select tool" title="選取/編輯 (V / W)">
          <MousePointerSquareDashed className="h-4 w-4" />
        </ToggleGroupItem>
      </ToggleGroup>

      {(onUndo || onRedo) && (
        <>
          <div className="h-5 w-px bg-border mx-0.5" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0"
            disabled={!canUndo}
            aria-label="Undo"
            title="復原 (Ctrl/Cmd+Z)"
            onClick={onUndo}
          >
            <Undo2 className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 w-8 p-0"
            disabled={!canRedo}
            aria-label="Redo"
            title="重做 (Ctrl/Cmd+Shift+Z)"
            onClick={onRedo}
          >
            <Redo2 className="h-4 w-4" />
          </Button>
        </>
      )}

      <div className="h-5 w-px bg-border mx-0.5" />
      <Button
        type="button"
        variant={showLabelTags ? 'secondary' : 'ghost'}
        size="sm"
        className="h-8 w-8 p-0"
        aria-label="Toggle label tags"
        aria-pressed={showLabelTags}
        title="顯示/隱藏畫布類別標籤 (L)"
        onClick={() => dispatch(toggleShowLabelTags())}
      >
        <Tag className="h-4 w-4" />
      </Button>

      <Button
        type="button"
        variant={autoSaveEmptyLabel ? 'secondary' : 'ghost'}
        size="sm"
        className={`h-8 w-8 p-0 ${
          autoSaveEmptyLabel
            ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/30'
            : ''
        }`}
        aria-label="Toggle auto-save empty label"
        aria-pressed={autoSaveEmptyLabel}
        title={
          autoSaveEmptyLabel
            ? '自動存空標註：已開啟（切圖時自動為未標註正常圖存為空標註檔）'
            : '自動存空標註：已關閉（開啟後，切圖時自動為未標註正常圖存為空標註檔）'
        }
        onClick={() => dispatch(toggleAutoSaveEmptyLabel())}
      >
        <FileCheck2 className="h-4 w-4" />
      </Button>

      {onFitCanvas && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 w-8 p-0"
          aria-label="Fit canvas"
          title="適應視窗大小 (0 / R)"
          onClick={onFitCanvas}
        >
          <Maximize2 className="h-4 w-4" />
        </Button>
      )}
    </div>
  )
}

const ToolBar = memo(ToolBarInner)
export default ToolBar
