import { Label } from '@renderer/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@renderer/components/ui/radio-group'
import type { TargetDirItem } from '@renderer/features/workspace/workspaceSlice'
import { type JSX, memo } from 'react'
import { ScrollArea } from '../ui/scroll-area'

interface MultiRadioProps {
  folders: TargetDirItem[]
  selectedPath: string
  onSelectPath: (path: string) => void
}

function MultiRadioInner({ folders, selectedPath, onSelectPath }: MultiRadioProps): JSX.Element {
  return (
    <ScrollArea className="h-full w-full">
      <RadioGroup className="p-2" value={selectedPath} onValueChange={onSelectPath}>
        {folders.map((ele) => (
          <div key={ele.path} className="flex items-center space-x-2">
            <RadioGroupItem value={ele.path} id={`target-dir-${ele.path}`} />
            <Label htmlFor={`target-dir-${ele.path}`} style={{ color: ele.color }}>
              {ele.path}
            </Label>
          </div>
        ))}
      </RadioGroup>
    </ScrollArea>
  )
}

export const MultiRadio = memo(MultiRadioInner)
