import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@renderer/components/ui/select'
import { setActiveLabel } from '@renderer/features/settings/settingsSlice'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import { type JSX, useRef } from 'react'

export function ChangeLabel(): JSX.Element {
  const dispatch = useAppDispatch()
  const labelList = useAppSelector((state) => state.settings.labelList)
  const activeLabel = useAppSelector((state) => state.settings.activeLabel)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  const handleOnChange = (label: string): void => {
    dispatch(setActiveLabel(label))
    setTimeout(() => {
      triggerRef.current?.blur()
    }, 0)
  }

  return (
    <div className="inline-block">
      <Select value={activeLabel} onValueChange={handleOnChange}>
        <SelectTrigger ref={triggerRef} className="w-[150px]">
          <SelectValue placeholder="Select a label" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {labelList.map((ele) => (
              <SelectItem key={ele} value={ele}>
                {ele}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  )
}
