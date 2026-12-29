import { SlidersHorizontal } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Label } from '@renderer/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { Checkbox } from '@renderer/components/ui/checkbox'
import type { LabelStatusFilter } from '@renderer/features/canvas/filterLogic'
import {
  setFilterByLabelStatus,
  setFilterByRegExp,
  toggleFilterLabel
} from '@renderer/features/workspace/workspaceSlice'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import { type JSX, memo, useEffect, useMemo, useState } from 'react'

const REGEXP_DEBOUNCE_MS = 150

function FilterFilesNameInner(): JSX.Element {
  const dispatch = useAppDispatch()
  const labelList = useAppSelector((state) => state.settings.labelList)
  const filterByRegExp = useAppSelector((state) => state.workspace.filterByRegExp)
  const filterByLabels = useAppSelector((state) => state.workspace.filterByLabels)
  const filterByLabelStatus = useAppSelector((state) => state.workspace.filterByLabelStatus)

  const [draftRegExp, setDraftRegExp] = useState(filterByRegExp)
  const [prevFilterByRegExp, setPrevFilterByRegExp] = useState(filterByRegExp)

  if (filterByRegExp !== prevFilterByRegExp) {
    setPrevFilterByRegExp(filterByRegExp)
    setDraftRegExp(filterByRegExp)
  }

  useEffect(() => {
    if (draftRegExp === filterByRegExp) {
      return
    }
    const timer = window.setTimeout(() => {
      dispatch(setFilterByRegExp(draftRegExp))
    }, REGEXP_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
    }
  }, [draftRegExp, filterByRegExp, dispatch])

  const selectedLabelSet = useMemo(() => new Set(filterByLabels), [filterByLabels])

  const handleFilterLabel = (status: boolean | 'indeterminate', label: string): void => {
    dispatch(toggleFilterLabel({ status, label }))
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="link" size="sm" aria-label="Filter files">
          <SlidersHorizontal className="h-5 w-5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64">
        <div className="grid gap-4">
          <div className="grid gap-2">
            <div className="grid grid-cols-3 items-center gap-4">
              <Label htmlFor="filter-regexp">RegExp</Label>
              <Input
                id="filter-regexp"
                value={draftRegExp}
                maxLength={200}
                className="col-span-2 h-8"
                onChange={(e) => setDraftRegExp(e.target.value)}
              />
              <Label htmlFor="filter-label-status">標註狀態</Label>
              <select
                id="filter-label-status"
                aria-label="Filter by label status"
                value={filterByLabelStatus}
                onChange={(e) =>
                  dispatch(setFilterByLabelStatus(e.target.value as LabelStatusFilter))
                }
                className="col-span-2 h-8 rounded-md border border-input bg-background px-2 text-xs focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="all">全部</option>
                <option value="unlabeled">未標註（無檔）</option>
                <option value="empty">正常圖（空檔）</option>
                <option value="labeled">有標註物件</option>
              </select>
              <Label htmlFor="filter-tag-trigger">filter label</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button id="filter-tag-trigger" variant="default" size="sm">
                    filter tag
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-52 flex flex-col gap-2">
                  {labelList.map((ele) => (
                    <div key={ele} className="flex items-center space-x-2">
                      <Checkbox
                        id={`filter-label-${ele}`}
                        checked={selectedLabelSet.has(ele)}
                        onCheckedChange={(checked) => handleFilterLabel(checked, ele)}
                      />
                      <label
                        htmlFor={`filter-label-${ele}`}
                        className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70"
                      >
                        {ele}
                      </label>
                    </div>
                  ))}
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

export const FilterFilesName = memo(FilterFilesNameInner)
