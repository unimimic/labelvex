export interface ShortcutModifierEvent {
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
}

export function isEditableElement(target: EventTarget | Element | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

export function hasOpenModalDialog(): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  return document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
}

export function hasModifierKey(event?: ShortcutModifierEvent | null): boolean {
  if (!event) {
    return false
  }
  return Boolean(event.ctrlKey || event.metaKey || event.altKey)
}

export function shouldIgnoreGlobalShortcut(
  target: EventTarget | Element | null,
  event?: ShortcutModifierEvent | null,
  options?: { allowModifiers?: boolean; ignoreWhenDialogOpen?: boolean }
): boolean {
  const allowModifiers = options?.allowModifiers ?? false
  const ignoreWhenDialogOpen = options?.ignoreWhenDialogOpen ?? true

  if (!allowModifiers && hasModifierKey(event)) {
    return true
  }
  if (isEditableElement(target)) {
    return true
  }
  if (ignoreWhenDialogOpen && hasOpenModalDialog()) {
    return true
  }
  return false
}
