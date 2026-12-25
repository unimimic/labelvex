import type { JSX } from 'react'
import { Provider } from 'react-redux'
import { store } from '../store'
export type { AppDispatch, RootState } from '../store'

interface ContextProviderProps {
  children: JSX.Element | JSX.Element[]
}

export function ReduxProvider({ children }: ContextProviderProps): JSX.Element {
  return <Provider store={store}>{children}</Provider>
}
