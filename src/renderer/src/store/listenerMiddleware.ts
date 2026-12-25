import { createListenerMiddleware, isAnyOf } from '@reduxjs/toolkit'
import {
  activateCanvasTool,
  collectAnnotationItems,
  selectAnnotationItem,
  setAllAnnotationsVisibility,
  toggleAnnotationVisibility
} from '@renderer/components/canvas/canvasController'
import {
  setPathItem,
  setSelected,
  setToggleVisible,
  setVisible,
  syncPathItems,
  type PathSliceState
} from '../features/canvas/pathSlice'
import { setActiveTool } from '../features/canvas/toolSlice'
import { addLabel, removeLabel, type SettingsState } from '../features/settings/settingsSlice'
import { logRendererEvent } from '../lib/logger'

export interface ListenerDeps {
  persistLabels: (labels: string[]) => Promise<unknown> | unknown
}

export function createAppListenerMiddleware(
  deps: ListenerDeps
): ReturnType<typeof createListenerMiddleware> {
  const listenerMiddleware = createListenerMiddleware()

  listenerMiddleware.startListening({
    matcher: isAnyOf(addLabel, removeLabel),
    effect: async (_action, listenerApi) => {
      const prevState = listenerApi.getOriginalState() as { settings: SettingsState }
      const nextState = listenerApi.getState() as { settings: SettingsState }

      if (!nextState.settings.labelListLoaded) {
        return
      }

      const prevLabels = prevState.settings.labelList
      const nextLabels = nextState.settings.labelList
      const changed =
        prevLabels.length !== nextLabels.length ||
        prevLabels.some((label, idx) => label !== nextLabels[idx])

      if (!changed) {
        return
      }

      try {
        await deps.persistLabels(nextLabels)
      } catch (error) {
        logRendererEvent('error', 'SettingsPersistence', 'Failed to persist label settings', error)
      }
    }
  })

  // Side-effect bridges keeping pathSlice and toolSlice reducers 100% pure
  listenerMiddleware.startListening({
    actionCreator: setActiveTool,
    effect: (action) => {
      if (action.payload) {
        activateCanvasTool(action.payload)
      }
    }
  })

  listenerMiddleware.startListening({
    actionCreator: setPathItem,
    effect: (action, listenerApi) => {
      if (action.payload === undefined) {
        listenerApi.dispatch(syncPathItems(collectAnnotationItems()))
      }
    }
  })

  listenerMiddleware.startListening({
    actionCreator: setSelected,
    effect: (action, listenerApi) => {
      const synced = selectAnnotationItem(action.payload.id)
      if (synced) {
        listenerApi.dispatch(syncPathItems(synced))
      }
    }
  })

  listenerMiddleware.startListening({
    actionCreator: setVisible,
    effect: (action, listenerApi) => {
      const synced = toggleAnnotationVisibility(action.payload.id)
      if (synced) {
        listenerApi.dispatch(syncPathItems(synced))
      }
    }
  })

  listenerMiddleware.startListening({
    actionCreator: setToggleVisible,
    effect: (_action, listenerApi) => {
      const nextState = listenerApi.getState() as { path: PathSliceState }
      const synced = setAllAnnotationsVisibility(nextState.path.allVisible)
      if (synced) {
        listenerApi.dispatch(syncPathItems(synced))
      }
    }
  })

  return listenerMiddleware
}
