export const IPC = {
  mediaImportDialog: 'media:import-dialog',
  mediaImportPaths: 'media:import-paths',
  mediaThumbnail: 'media:thumbnail',
  mediaCheckMissing: 'media:check-missing',
  mediaReveal: 'media:reveal',

  projectList: 'project:list',
  projectSave: 'project:save',
  projectLoad: 'project:load',
  projectDelete: 'project:delete',
  projectReveal: 'project:reveal',

  encoders: 'export:encoders',
  exportStart: 'export:start',
  exportCancel: 'export:cancel',
  exportProgress: 'export:progress',
  exportDone: 'export:done',
  exportFallback: 'export:fallback',
  exportDefaultPath: 'export:default-path',
  exportChoosePath: 'export:choose-path',

  updaterGetState: 'updater:get-state',
  updaterCheck: 'updater:check',
  updaterDownload: 'updater:download',
  updaterInstall: 'updater:install',
  updaterState: 'updater:state',

  aiCapabilities: 'ai:capabilities',
  aiGetSettings: 'ai:get-settings',
  aiSetSettings: 'ai:set-settings',
  aiTranscribe: 'ai:transcribe',
  aiCancelTranscribe: 'ai:cancel-transcribe',
  aiDetectSilence: 'ai:detect-silence',
  aiSuggest: 'ai:suggest',
  aiTtsGenerate: 'ai:tts-generate',
  aiTtsSaveAs: 'ai:tts-save-as',
  aiVoicesList: 'ai:voices-list',
  aiVoiceSave: 'ai:voice-save',
  aiVoiceDelete: 'ai:voice-delete',
  aiProgress: 'ai:progress',

  progressBarPickAsset: 'progress-bar:pick-asset',
  progressBarDefaultFont: 'progress-bar:default-font',

  appInfo: 'app:info'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
