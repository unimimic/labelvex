import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

export interface SettingsState {
  labelList: string[]
  labelListLoaded: boolean
  activeLabel: string
}

const initialState: SettingsState = {
  labelList: [],
  labelListLoaded: false,
  activeLabel: ''
}

export const settingsSlice = createSlice({
  name: 'settings',
  initialState,
  reducers: {
    initLabelList: (state, action: PayloadAction<string[]>) => {
      const unique = Array.from(
        new Set(
          (Array.isArray(action.payload) ? action.payload : [])
            .map((item) => (typeof item === 'string' ? item.trim() : ''))
            .filter(Boolean)
        )
      )
      state.labelList = unique
      state.labelListLoaded = true
      if (!state.activeLabel || !unique.includes(state.activeLabel)) {
        state.activeLabel = unique[0] ?? ''
      }
    },
    addLabel: (state, action: PayloadAction<string>) => {
      const trimmed = typeof action.payload === 'string' ? action.payload.trim() : ''
      if (trimmed.length === 0) {
        return
      }
      if (!state.labelList.includes(trimmed)) {
        state.labelList.push(trimmed)
      }
      if (!state.activeLabel) {
        state.activeLabel = trimmed
      }
    },
    removeLabel: (state, action: PayloadAction<string>) => {
      if (!action.payload) {
        return
      }
      state.labelList = state.labelList.filter((item) => item !== action.payload)
      if (state.activeLabel === action.payload) {
        state.activeLabel = state.labelList[0] ?? ''
      }
    },
    setActiveLabel: (state, action: PayloadAction<string>) => {
      state.activeLabel = action.payload
    }
  }
})

export const { initLabelList, addLabel, removeLabel, setActiveLabel } = settingsSlice.actions

export default settingsSlice.reducer
