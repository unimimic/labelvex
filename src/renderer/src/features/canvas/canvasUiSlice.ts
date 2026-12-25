import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

export type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error'

export interface CanvasUiState {
  zoomPercent: number
  imageSize: { width: number; height: number } | null
  saveStatus: SaveStatus
  showLabelTags: boolean
  canUndo: boolean
  canRedo: boolean
}

const initialState: CanvasUiState = {
  zoomPercent: 100,
  imageSize: null,
  saveStatus: 'idle',
  showLabelTags: true,
  canUndo: false,
  canRedo: false
}

export const canvasUiSlice = createSlice({
  name: 'canvasUi',
  initialState,
  reducers: {
    setCanvasZoomPercent: (state, action: PayloadAction<number>) => {
      if (Number.isFinite(action.payload) && action.payload > 0) {
        state.zoomPercent = Math.round(action.payload)
      }
    },
    setCanvasImageSize: (
      state,
      action: PayloadAction<{ width: number; height: number } | null>
    ) => {
      state.imageSize = action.payload
    },
    setCanvasSaveStatus: (state, action: PayloadAction<SaveStatus>) => {
      state.saveStatus = action.payload
    },
    toggleShowLabelTags: (state) => {
      state.showLabelTags = !state.showLabelTags
    },
    setHistoryAvailability: (
      state,
      action: PayloadAction<{ canUndo: boolean; canRedo: boolean }>
    ) => {
      state.canUndo = action.payload.canUndo
      state.canRedo = action.payload.canRedo
    },
    resetCanvasUiForEmpty: (state) => {
      state.imageSize = null
      state.saveStatus = 'idle'
      state.canUndo = false
      state.canRedo = false
      state.zoomPercent = 100
    }
  }
})

export const {
  setCanvasZoomPercent,
  setCanvasImageSize,
  setCanvasSaveStatus,
  toggleShowLabelTags,
  setHistoryAvailability,
  resetCanvasUiForEmpty
} = canvasUiSlice.actions

export default canvasUiSlice.reducer
