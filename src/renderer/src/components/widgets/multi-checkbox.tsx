import { Checkbox } from '@renderer/components/ui/checkbox'
import { ScrollArea } from '@renderer/components/ui/scroll-area'
import { setSelected, setVisible, typePathItem } from '@renderer/features/canvas/pathSlice'
import { getLabelColor } from '@renderer/lib/labelColors'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import { Pentagon, Square, Trash2 } from 'lucide-react'
import { type JSX, memo, useCallback } from 'react'

function ShapeTypeBadge({ type }: { type: string }): JSX.Element | null {
  if (type === 'polygon') {
    return (
      <span title="多邊形" aria-label="多邊形" className="text-muted-foreground flex-none">
        <Pentagon className="h-3 w-3" />
      </span>
    )
  }
  if (type === 'rotation') {
    return (
      <span title="旋轉框" aria-label="旋轉框" className="text-muted-foreground flex-none">
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-3 w-3"
          aria-hidden="true"
        >
          <g transform="rotate(-20 12 13)">
            <rect x="5.5" y="8.5" width="13" height="9.5" rx="1" />
            <line x1="12" y1="8.5" x2="12" y2="5" />
            <circle cx="12" cy="3.5" r="1.5" />
          </g>
        </svg>
      </span>
    )
  }
  if (type === 'rectangle') {
    return (
      <span title="矩形" aria-label="矩形" className="text-muted-foreground flex-none">
        <Square className="h-3 w-3" />
      </span>
    )
  }
  return null
}

interface MultiCheckboxProps {
  onChangeItemLabel?: (id: number, nextLabel: string) => void
  onDeleteItem?: (id: number) => void
}

function MultiCheckboxInner({ onChangeItemLabel, onDeleteItem }: MultiCheckboxProps): JSX.Element {
  const PathItems = useAppSelector((state) => state.path.PathItem)
  const labelList = useAppSelector((state) => state.settings.labelList)
  const dispatch = useAppDispatch()

  const handleCheckbox = useCallback(
    (ele: typePathItem): void => {
      dispatch(setVisible({ id: ele.id }))
    },
    [dispatch]
  )

  const handleRadiobox = useCallback(
    (ele: typePathItem): void => {
      dispatch(setSelected({ id: ele.id }))
    },
    [dispatch]
  )

  return (
    <ScrollArea className="h-full w-full">
      <div className="p-2 space-y-1">
        {PathItems.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground select-none">
            尚無標註框
          </div>
        ) : (
          PathItems.map((ele) => {
            const colorHex = getLabelColor(ele.name)
            const selectableLabels = labelList.includes(ele.name)
              ? labelList
              : [ele.name, ...labelList]

            return (
              <div
                key={ele.id}
                className={`items-center flex gap-2 px-1.5 py-1 rounded-sm ${
                  ele.selected ? 'bg-secondary ring-1 ring-primary/40' : 'hover:bg-accent/40'
                }`}
              >
                <input
                  id={`annotation-radio-${ele.id}`}
                  name="annotation-select"
                  type="radio"
                  className="peer sr-only"
                  checked={ele.selected}
                  onChange={() => handleRadiobox(ele)}
                />
                <Checkbox
                  id={`annotation-vis-${ele.id}`}
                  checked={ele.visible}
                  aria-label={`切換 ${ele.name} 可見度`}
                  onCheckedChange={() => handleCheckbox(ele)}
                />
                <span
                  className="inline-block w-2.5 h-2.5 rounded-full flex-none"
                  style={{ backgroundColor: colorHex }}
                />
                <ShapeTypeBadge type={ele.type} />
                <label
                  htmlFor={`annotation-radio-${ele.id}`}
                  className="text-xs font-medium leading-none flex-1 min-w-0 truncate cursor-pointer"
                  title={ele.name}
                >
                  {ele.name}
                </label>
                {onChangeItemLabel && selectableLabels.length > 1 && (
                  <select
                    aria-label={`變更 ${ele.name} 類別`}
                    value={ele.name}
                    onChange={(e) => {
                      const nextLabel = e.target.value
                      if (nextLabel && nextLabel !== ele.name) {
                        onChangeItemLabel(ele.id, nextLabel)
                      }
                      e.target.blur()
                    }}
                    className="h-6 max-w-[96px] text-[11px] rounded border border-input bg-background px-1 text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  >
                    {selectableLabels.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                )}
                {onDeleteItem && (
                  <button
                    type="button"
                    aria-label={`刪除 ${ele.name}`}
                    title="刪除標註"
                    onClick={() => onDeleteItem(ele.id)}
                    className="p-1 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors flex-none"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>
    </ScrollArea>
  )
}

export const MultiCheckbox = memo(MultiCheckboxInner)
