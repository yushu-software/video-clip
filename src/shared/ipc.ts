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

  appInfo: 'app:info'
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]
