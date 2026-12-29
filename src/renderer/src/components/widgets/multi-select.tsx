import { setToggleVisible } from '@renderer/features/canvas/pathSlice'
import type {
  VisibleWorkspaceFile,
  WorkspaceFileItem
} from '@renderer/features/workspace/workspaceSlice'
import { shouldIgnoreGlobalShortcut } from '@renderer/lib/shortcuts'
import { useAppDispatch } from '@renderer/store/hooks'
import { useVirtualizer } from '@tanstack/react-virtual'
import { type JSX, memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react'

function hexToRgba(hex: string, alpha: number): string | undefined {
  const cleaned = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return undefined
  }
  const r = parseInt(cleaned.slice(0, 2), 16)
  const g = parseInt(cleaned.slice(2, 4), 16)
  const b = parseInt(cleaned.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

interface MultiSelectProps {
  files: readonly (WorkspaceFileItem | VisibleWorkspaceFile)[]
  colorMap?: Readonly<Record<string, string>>
  selectedPath: string
  onSelectFile: (filePath: string) => void
  onAssignTargetDir: (filePath: string) => void
  onClearTargetDir: (filePath: string) => void
  onReachListEnd?: () => void
}

const ROW_HEIGHT = 28

function MultiSelectInner({
  files,
  colorMap,
  selectedPath,
  onSelectFile,
  onAssignTargetDir,
  onClearTargetDir,
  onReachListEnd
}: MultiSelectProps): JSX.Element {
  const dispatch = useAppDispatch()
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)

  const pathToIndexMap = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < files.length; i++) {
      map.set(files[i].path, i)
    }
    return map
  }, [files])

  const selectedIndex = selectedPath ? (pathToIndexMap.get(selectedPath) ?? -1) : -1

  const filesRef = useRef(files)
  const selectedIndexRef = useRef(selectedIndex)
  const onSelectFileRef = useRef(onSelectFile)
  const onReachListEndRef = useRef(onReachListEnd)

  useLayoutEffect(() => {
    filesRef.current = files
    selectedIndexRef.current = selectedIndex
    onSelectFileRef.current = onSelectFile
    onReachListEndRef.current = onReachListEnd
  }, [files, selectedIndex, onSelectFile, onReachListEnd])

  const rowVirtualizer = useVirtualizer({
    count: files.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    initialRect: { width: 280, height: 360 }
  })

  // Keep keyboard-selected row scrolled into view automatically
  useEffect(() => {
    if (selectedIndex >= 0 && selectedIndex < files.length) {
      rowVirtualizer.scrollToIndex(selectedIndex, { align: 'auto' })
    }
  }, [selectedIndex, files.length, rowVirtualizer])

  const handleKeyDownEvent = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (files.length === 0) {
        return
      }
      e.preventDefault()
      const offset = e.key === 'ArrowDown' ? 1 : -1
      const nextIdx =
        selectedIndex === -1 ? 0 : Math.max(0, Math.min(selectedIndex + offset, files.length - 1))
      if (nextIdx !== selectedIndex && files[nextIdx]) {
        onSelectFile(files[nextIdx].path)
      } else if (offset > 0 && selectedIndex >= 0 && selectedIndex === files.length - 1) {
        onReachListEndRef.current?.()
      }
      return
    }

    if (!selectedPath) {
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      onAssignTargetDir(selectedPath)
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      onClearTargetDir(selectedPath)
    }
  }

  useEffect(() => {
    const handleGlobalNavigation = (e: KeyboardEvent): void => {
      if (shouldIgnoreGlobalShortcut(e.target, e)) {
        return
      }

      if (e.code === 'KeyA' || e.code === 'KeyD') {
        const list = filesRef.current
        if (list.length === 0) {
          return
        }
        e.preventDefault()

        const offset = e.code === 'KeyA' ? -1 : 1
        const currentIdx = selectedIndexRef.current
        const nextIdx =
          currentIdx === -1 ? 0 : Math.max(0, Math.min(currentIdx + offset, list.length - 1))

        if (nextIdx === currentIdx) {
          if (offset > 0 && currentIdx >= 0 && currentIdx === list.length - 1) {
            onReachListEndRef.current?.()
          }
          return
        }
        const nextFile = list[nextIdx]
        if (nextFile) {
          onSelectFileRef.current(nextFile.path)
        }
      } else if (e.code === 'KeyS') {
        e.preventDefault()
        dispatch(setToggleVisible())
      }
    }

    document.addEventListener('keydown', handleGlobalNavigation)
    return () => {
      document.removeEventListener('keydown', handleGlobalNavigation)
    }
  }, [dispatch])

  const virtualItems = rowVirtualizer.getVirtualItems()

  return (
    <div
      ref={scrollContainerRef}
      role="listbox"
      tabIndex={0}
      aria-label="Image file list"
      className="w-full h-full overflow-auto p-1 bg-transparent focus:outline-none focus:ring-1 focus:ring-ring rounded-sm"
      onKeyDown={handleKeyDownEvent}
    >
      {files.length === 0 ? (
        <div className="h-full flex items-center justify-center text-xs text-muted-foreground select-none">
          無符合條件的圖片
        </div>
      ) : (
        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative'
          }}
        >
          {virtualItems.map((virtualRow) => {
            const ele = files[virtualRow.index]
            if (!ele) {
              return null
            }
            const isSelected = ele.path === selectedPath
            const displayLabel = ele.corruptedLabel
              ? `[⚠] ${ele.repath || ele.path}`
              : ele.repath || ele.path

            const rowColor =
              colorMap && ele.targetDirPath
                ? (colorMap[ele.targetDirPath] ?? '')
                : ((ele as VisibleWorkspaceFile).color ?? '')
            const hasAssignedColor = Boolean(rowColor)
            const tintedBg = hasAssignedColor ? hexToRgba(rowColor, 0.18) : undefined

            return (
              <div
                key={ele.path}
                role="option"
                aria-selected={isSelected}
                title={ele.repath || ele.path}
                onClick={() => {
                  scrollContainerRef.current?.focus()
                  onSelectFile(ele.path)
                }}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${virtualRow.size}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                  backgroundColor: tintedBg,
                  borderLeftWidth: hasAssignedColor ? '4px' : undefined,
                  borderLeftStyle: hasAssignedColor ? 'solid' : undefined,
                  borderLeftColor: hasAssignedColor ? rowColor : undefined
                }}
                className={`flex items-center justify-between gap-1 px-2 text-xs cursor-pointer rounded-sm truncate select-none ${
                  isSelected
                    ? 'ring-1 ring-primary font-semibold bg-accent text-accent-foreground'
                    : 'hover:bg-accent/50'
                }`}
              >
                <span className="truncate">{displayLabel}</span>
                {ele.classes.length > 0 ? (
                  <span className="flex-none text-[10px] px-1 rounded bg-primary/15 text-primary">
                    {ele.classes.length}
                  </span>
                ) : ele.hasLabelFile && !ele.corruptedLabel ? (
                  <span
                    title="已存空標註檔（正常影像）"
                    className="flex-none text-[10px] px-1 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium"
                  >
                    OK
                  </span>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export const MultiSelect = memo(MultiSelectInner)
