/// <reference types="vite/client" />
import type { WwgApi } from '../../shared/types'

declare global {
  interface Window {
    wwg: WwgApi
  }
}
