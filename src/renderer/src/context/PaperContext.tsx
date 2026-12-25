import { type JSX, createContext, useState, useEffect } from 'react'
import paper from 'paper'
import { setActivePaperScope } from '@renderer/components/canvas/canvasController'

const PaperContext = createContext<{
  scope: null | paper.PaperScope
}>({
  scope: null
})

export default PaperContext

interface ContextProviderProps {
  children: JSX.Element | JSX.Element[]
}

export function PaperProvider({ children }: ContextProviderProps): JSX.Element {
  const [scope] = useState<paper.PaperScope>(
    () => paper.PaperScope.get(1) ?? new paper.PaperScope()
  )

  useEffect(() => {
    setActivePaperScope(scope)
    return () => {
      setActivePaperScope(null)
    }
  }, [scope])

  return <PaperContext.Provider value={{ scope }}>{children}</PaperContext.Provider>
}
