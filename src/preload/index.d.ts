import type { WindowApi } from '@shared/contracts'

declare global {
  interface Window {
    api: WindowApi
  }
}
