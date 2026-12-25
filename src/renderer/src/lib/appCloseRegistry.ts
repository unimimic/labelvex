export type BeforeCloseHook = () => Promise<unknown> | unknown

const hooks = new Set<BeforeCloseHook>()

export function registerBeforeCloseHook(hook: BeforeCloseHook): () => void {
  hooks.add(hook)
  return () => {
    hooks.delete(hook)
  }
}

export async function runBeforeCloseHooks(): Promise<void> {
  const snapshot = Array.from(hooks)
  await Promise.allSettled(
    snapshot.map(async (hook) => {
      await hook()
    })
  )
}

export function clearBeforeCloseHooks(): void {
  hooks.clear()
}
