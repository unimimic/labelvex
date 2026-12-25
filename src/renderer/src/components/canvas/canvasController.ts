import paper from 'paper'
import type { typePathItem } from '@renderer/features/canvas/pathSlice'
import type { ExtendedTool } from './Tools'
import { applyLabelStyleToRect } from './paperjsUtils'

let registeredScope: paper.PaperScope | null = null

export function setActivePaperScope(scope: paper.PaperScope | null): void {
  registeredScope = scope
}

export function getActivePaperScope(
  explicitScope?: paper.PaperScope | null
): paper.PaperScope | null {
  return explicitScope ?? registeredScope ?? paper.PaperScope.get(1) ?? null
}

export function getLabelLayer(scope?: paper.PaperScope | null): paper.Layer | null {
  const activeScope = getActivePaperScope(scope)
  if (!activeScope || !activeScope.project) {
    return null
  }
  return (
    (activeScope.project.getItem({ class: paper.Layer, name: 'label' }) as paper.Layer | null) ??
    activeScope.project.activeLayer ??
    null
  )
}

export function collectAnnotationItems(scope?: paper.PaperScope | null): typePathItem[] {
  const layer = getLabelLayer(scope)
  if (!layer) {
    return []
  }
  const items: typePathItem[] = []
  layer.children.forEach((ele) => {
    if (ele.data && ele.data.type !== undefined) {
      items.push({
        id: ele.id,
        name: ele.data.name,
        type: ele.data.type,
        selected: ele.selected,
        visible: ele.visible
      })
    }
  })
  return items
}

export function selectAnnotationItem(
  id: number,
  scope?: paper.PaperScope | null
): typePathItem[] | null {
  const layer = getLabelLayer(scope)
  if (!layer) {
    return null
  }
  layer.children.forEach((ele) => {
    ele.set({ selected: ele.id === id })
  })
  return collectAnnotationItems(scope)
}

export function toggleAnnotationVisibility(
  id: number,
  scope?: paper.PaperScope | null
): typePathItem[] | null {
  const layer = getLabelLayer(scope)
  if (!layer) {
    return null
  }
  layer.children.forEach((ele) => {
    if (ele.id === id) {
      ele.set({ visible: !ele.visible })
    }
  })
  return collectAnnotationItems(scope)
}

export function setAllAnnotationsVisibility(
  visible: boolean,
  scope?: paper.PaperScope | null
): typePathItem[] | null {
  const layer = getLabelLayer(scope)
  if (!layer) {
    return null
  }
  layer.children.forEach((ele) => {
    if (ele.data && ele.data.type !== undefined) {
      ele.set({ visible })
    }
  })
  return collectAnnotationItems(scope)
}

export function cancelActiveToolDraft(scope?: paper.PaperScope | null): void {
  const activeScope = getActivePaperScope(scope)
  if (!activeScope || !activeScope.tools) {
    return
  }
  activeScope.tools.forEach((t) => {
    ;(t as ExtendedTool).cancelDraft?.()
  })
}

export function activateCanvasTool(toolName: string, scope?: paper.PaperScope | null): void {
  if (!toolName) {
    return
  }
  const activeScope = getActivePaperScope(scope)
  if (!activeScope || !activeScope.tools) {
    return
  }
  cancelActiveToolDraft(activeScope)
  const tool = activeScope.tools.find((t) => (t as ExtendedTool).name === toolName) as
    ExtendedTool | undefined
  if (tool) {
    tool.activate()
  }
}

export function relabelAnnotationItem(
  id: number,
  nextLabel: string,
  scope?: paper.PaperScope | null
): boolean {
  const trimmed = nextLabel.trim()
  if (!trimmed) {
    return false
  }
  const layer = getLabelLayer(scope)
  if (!layer) {
    return false
  }
  const target = layer.children.find((item) => item.id === id)
  if (!target || !target.data || target.data.name === trimmed) {
    return false
  }
  target.data.name = trimmed
  if (target instanceof paper.Path) {
    applyLabelStyleToRect(target, trimmed)
  }
  return true
}

export function deleteAnnotationItem(id: number, scope?: paper.PaperScope | null): boolean {
  const layer = getLabelLayer(scope)
  if (!layer) {
    return false
  }
  const target = layer.children.find((item) => item.id === id)
  if (!target) {
    return false
  }
  target.remove()
  return true
}
