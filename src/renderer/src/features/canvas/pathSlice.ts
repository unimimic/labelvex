import { createSlice, type PayloadAction } from '@reduxjs/toolkit'

export interface typePathItem {
  id: number
  name: string
  type: string
  selected: boolean
  visible: boolean
}

export interface PathSliceState {
  allVisible: boolean
  PathItem: typePathItem[]
}

const initialState: PathSliceState = {
  allVisible: true,
  PathItem: []
}

function computeAllVisible(items: readonly typePathItem[]): boolean {
  if (items.length === 0) {
    return true
  }
  return items.some((item) => item.visible)
}

export const pathSlice = createSlice({
  name: 'PathItem',
  initialState,
  reducers: {
    syncPathItems: (state, action: PayloadAction<typePathItem[]>) => {
      state.PathItem = action.payload
      state.allVisible = computeAllVisible(action.payload)
    },
    setPathItem: (state, action: PayloadAction<typePathItem[] | undefined>) => {
      if (Array.isArray(action.payload)) {
        state.PathItem = action.payload
        state.allVisible = computeAllVisible(action.payload)
      }
    },
    clearPathItems: (state) => {
      state.PathItem = []
      state.allVisible = true
    },
    setSelected: (state, action: PayloadAction<{ id: number }>) => {
      state.PathItem = state.PathItem.map((item) => ({
        ...item,
        selected: item.id === action.payload.id
      }))
    },
    setVisible: (state, action: PayloadAction<{ id: number }>) => {
      state.PathItem = state.PathItem.map((item) =>
        item.id === action.payload.id ? { ...item, visible: !item.visible } : item
      )
      state.allVisible = computeAllVisible(state.PathItem)
    },
    setToggleVisible: (state) => {
      const nextVisible = !state.allVisible
      state.allVisible = nextVisible
      state.PathItem = state.PathItem.map((item) => ({
        ...item,
        visible: nextVisible
      }))
    }
  }
})

export const {
  syncPathItems,
  setPathItem,
  clearPathItems,
  setSelected,
  setVisible,
  setToggleVisible
} = pathSlice.actions

export default pathSlice.reducer
