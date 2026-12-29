import type { AppPreferences } from '@shared/contracts'
import { combineReducers, configureStore } from '@reduxjs/toolkit'
import analysisReducer from '../features/analysis/analysisSlice'
import canvasUiReducer from '../features/canvas/canvasUiSlice'
import pathReducer from '../features/canvas/pathSlice'
import toolReducer from '../features/canvas/toolSlice'
import exportReducer from '../features/export/exportSlice'
import settingsReducer from '../features/settings/settingsSlice'
import updateReducer from '../features/update/updateSlice'
import workspaceReducer from '../features/workspace/workspaceSlice'
import { createAppListenerMiddleware } from './listenerMiddleware'

const rootReducer = combineReducers({
  settings: settingsReducer,
  workspace: workspaceReducer,
  export: exportReducer,
  analysis: analysisReducer,
  tool: toolReducer,
  path: pathReducer,
  canvasUi: canvasUiReducer,
  update: updateReducer
})

export type RootState = ReturnType<typeof rootReducer>

export interface CreateAppStoreOptions {
  persistLabels?: (labels: string[]) => Promise<unknown> | unknown
  persistPreferences?: (preferences: Partial<AppPreferences>) => Promise<unknown> | unknown
}

export function createAppStore(options?: CreateAppStoreOptions) {
  const persistLabels =
    options?.persistLabels ??
    ((labels: string[]): Promise<unknown> | undefined => {
      if (typeof window !== 'undefined' && window.api?.saveSetting) {
        return window.api.saveSetting(labels)
      }
      return undefined
    })

  const persistPreferences =
    options?.persistPreferences ??
    ((preferences: Partial<AppPreferences>): Promise<unknown> | undefined => {
      if (typeof window !== 'undefined' && window.api?.saveAppPreferences) {
        return window.api.saveAppPreferences(preferences)
      }
      return undefined
    })

  const listenerMiddleware = createAppListenerMiddleware({ persistLabels, persistPreferences })

  return configureStore({
    reducer: rootReducer,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        immutableCheck: {
          ignoredPaths: ['workspace.files', 'analysis.dataset']
        },
        serializableCheck: {
          ignoredPaths: ['workspace.files', 'analysis.dataset']
        }
      }).prepend(listenerMiddleware.middleware)
  })
}

export const store = createAppStore()

export type AppStore = ReturnType<typeof createAppStore>
export type AppDispatch = AppStore['dispatch']
