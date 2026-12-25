import { createSlice, PayloadAction } from '@reduxjs/toolkit'
import type { AppUpdateState } from '@shared/contracts'

export interface UpdateUiState {
  update: AppUpdateState
  bannerDismissed: boolean
  isRestarting: boolean
  actionFeedback: string | null
}

const initialState: UpdateUiState = {
  update: {
    status: 'idle',
    canAutoUpdate: false,
    currentVersion: '0.0.0'
  },
  bannerDismissed: false,
  isRestarting: false,
  actionFeedback: null
}

const updateSlice = createSlice({
  name: 'update',
  initialState,
  reducers: {
    setAppUpdateState: (state, action: PayloadAction<AppUpdateState>) => {
      const prevStatus = state.update.status
      const prevVersion = state.update.availableVersion
      const next = action.payload

      state.update = next

      // Automatically surface the notification banner on meaningful transitions
      if (
        (next.status === 'available' &&
          (prevStatus !== 'available' || prevVersion !== next.availableVersion)) ||
        (next.status === 'downloaded' && prevStatus !== 'downloaded') ||
        (next.status === 'error' && prevStatus !== 'error')
      ) {
        state.bannerDismissed = false
      }

      if (next.status !== 'downloaded') {
        state.isRestarting = false
      }

      if (
        next.status === 'checking' ||
        next.status === 'available' ||
        next.status === 'downloading'
      ) {
        state.actionFeedback = null
      }
    },
    dismissUpdateBanner: (state) => {
      state.bannerDismissed = true
    },
    reopenUpdateBanner: (state) => {
      state.bannerDismissed = false
    },
    setUpdateRestarting: (state, action: PayloadAction<boolean>) => {
      state.isRestarting = action.payload
    },
    setUpdateActionFeedback: (state, action: PayloadAction<string | null>) => {
      state.actionFeedback = action.payload
    }
  }
})

export const {
  setAppUpdateState,
  dismissUpdateBanner,
  reopenUpdateBanner,
  setUpdateRestarting,
  setUpdateActionFeedback
} = updateSlice.actions

export default updateSlice.reducer
