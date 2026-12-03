import type { TestHooks, VideoClipApi } from '../shared/api'

declare global {
  interface Window {
    api: VideoClipApi
    __videoClipTest?: TestHooks
  }
}

export {}
