import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

export const toolSlice = createSlice({
  name: 'tool',
  initialState: {
    activeTool: 'toolRect'
  },
  reducers: {
    setActiveTool: (state, action: PayloadAction<string>) => {
      if (!action.payload) {
        return
      }
      state.activeTool = action.payload
    }
  }
})

export const { setActiveTool } = toolSlice.actions

export default toolSlice.reducer
