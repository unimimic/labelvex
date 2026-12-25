import { Plus } from 'lucide-react'
import { Button } from '@renderer/components/ui/button'
import { Input } from '@renderer/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@renderer/components/ui/popover'
import { addLabel, removeLabel } from '@renderer/features/settings/settingsSlice'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'
import { type JSX, useState } from 'react'

export function AddLabelDialog(): JSX.Element {
  const labelList = useAppSelector((state) => state.settings.labelList)
  const [name, setName] = useState('')
  const dispatch = useAppDispatch()

  const handleAdd = (): void => {
    const trimmed = name.trim()
    if (!trimmed) {
      return
    }
    dispatch(addLabel(trimmed))
    setName('')
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    e.stopPropagation()
    if (e.key === 'Enter') {
      handleAdd()
    }
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="link" size="sm" aria-label="Manage labels">
          <Plus className="h-5 w-5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-52">
        <div className="grid gap-4">
          <div className="max-h-40 overflow-y-auto">
            {labelList.map((label) => (
              <div key={label} className="flex justify-between items-center mb-2">
                <span>{label}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${label}`}
                  onClick={() => dispatch(removeLabel(label))}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M18 6L6 18"></path>
                    <path d="M6 6l12 12"></path>
                  </svg>
                </Button>
              </div>
            ))}
          </div>
          <div className="flex flex-row gap-2">
            <Input
              id="add-label-name"
              placeholder="輸入標記名稱"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={handleKeyDown}
            />
            <Button variant="default" size="sm" onClick={handleAdd}>
              Add
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
