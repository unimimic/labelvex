import { useEffect } from 'react'
import { setExportProgressDetail } from '@renderer/features/export/exportSlice'
import { initAppPreferences, initLabelList } from '@renderer/features/settings/settingsSlice'
import { setAppUpdateState } from '@renderer/features/update/updateSlice'
import { runBeforeCloseHooks } from '@renderer/lib/appCloseRegistry'
import { logRendererEvent } from '@renderer/lib/logger'
import { useAppDispatch, useAppSelector } from '@renderer/store/hooks'

/**
 * Mounts once at the application root so cross-route concerns
 * (settings hydration, background export progress, and app close coordination)
 * never tear down when navigating between pages.
 */
export function AppLifecycle(): null {
  const dispatch = useAppDispatch()
  const labelListLoaded = useAppSelector((state) => state.settings.labelListLoaded)
  const preferencesLoaded = useAppSelector((state) => state.settings.preferencesLoaded)

  useEffect(() => {
    if (labelListLoaded) {
      return
    }
    let active = true
    void window.api
      .getSaveSetting()
      .then((labels) => {
        if (active) {
          dispatch(initLabelList(labels))
        }
      })
      .catch((err) => {
        logRendererEvent('error', 'AppLifecycle', 'Failed to load saved label settings', err)
      })
    return () => {
      active = false
    }
  }, [dispatch, labelListLoaded])

  useEffect(() => {
    if (preferencesLoaded) {
      return
    }
    if (typeof window.api?.getAppPreferences !== 'function') {
      dispatch(initAppPreferences({ autoSaveEmptyLabel: false }))
      return
    }
    let active = true
    void window.api
      .getAppPreferences()
      .then((prefs) => {
        if (active) {
          dispatch(initAppPreferences(prefs))
        }
      })
      .catch((err) => {
        logRendererEvent('warn', 'AppLifecycle', 'Failed to load app preferences', err)
      })
    return () => {
      active = false
    }
  }, [dispatch, preferencesLoaded])

  useEffect(() => {
    return window.api.onExportProgress((progress) => {
      dispatch(setExportProgressDetail(progress))
    })
  }, [dispatch])

  useEffect(() => {
    let active = true
    if (typeof window.api?.getUpdateState === 'function') {
      void window.api
        .getUpdateState()
        .then((state) => {
          if (active && state) {
            dispatch(setAppUpdateState(state))
          }
        })
        .catch((err) => {
          logRendererEvent('warn', 'AppLifecycle', 'Failed to hydrate app update state', err)
        })
    }

    if (typeof window.api?.onUpdateStateChanged !== 'function') {
      return () => {
        active = false
      }
    }

    const unsubscribe = window.api.onUpdateStateChanged((state) => {
      dispatch(setAppUpdateState(state))
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [dispatch])

  useEffect(() => {
    return window.api.onBeforeAppClose(() => {
      void runBeforeCloseHooks().finally(() => {
        window.api.confirmAppCloseReady()
      })
    })
  }, [])

  return null
}
