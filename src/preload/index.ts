import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC } from '../shared/ipc'
import type { VideoClipApi } from '../shared/api'
import type { AiProgressEvent } from '../shared/ai'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: VideoClipApi = {
  media: {
    importDialog: () => ipcRenderer.invoke(IPC.mediaImportDialog),
    importPaths: (paths) => ipcRenderer.invoke(IPC.mediaImportPaths, paths),
    thumbnail: (filePath, time) => ipcRenderer.invoke(IPC.mediaThumbnail, filePath, time),
    checkMissing: (paths) => ipcRenderer.invoke(IPC.mediaCheckMissing, paths),
    revealInFolder: (filePath) => ipcRenderer.invoke(IPC.mediaReveal, filePath),
    pathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file as File)
      } catch {
        return ''
      }
    }
  },
  project: {
    list: () => ipcRenderer.invoke(IPC.projectList),
    save: (project) => ipcRenderer.invoke(IPC.projectSave, project),
    load: (id) => ipcRenderer.invoke(IPC.projectLoad, id),
    remove: (id) => ipcRenderer.invoke(IPC.projectDelete, id),
    revealFolder: () => ipcRenderer.invoke(IPC.projectReveal)
  },
  exporter: {
    encoders: (force = false) => ipcRenderer.invoke(IPC.encoders, force),
    start: (request) => ipcRenderer.invoke(IPC.exportStart, request),
    cancel: (jobId) => ipcRenderer.invoke(IPC.exportCancel, jobId),
    defaultOutputPath: (projectName) => ipcRenderer.invoke(IPC.exportDefaultPath, projectName),
    chooseOutputPath: (suggested) => ipcRenderer.invoke(IPC.exportChoosePath, suggested),
    onProgress: (callback) => subscribe(IPC.exportProgress, callback),
    onDone: (callback) => subscribe(IPC.exportDone, callback),
    onFallback: (callback) => subscribe(IPC.exportFallback, callback)
  },
  updater: {
    getState: () => ipcRenderer.invoke(IPC.updaterGetState),
    check: () => ipcRenderer.invoke(IPC.updaterCheck),
    download: () => ipcRenderer.invoke(IPC.updaterDownload),
    install: () => ipcRenderer.invoke(IPC.updaterInstall),
    onState: (callback) => subscribe(IPC.updaterState, callback)
  },
  ai: {
    capabilities: (force = false) => ipcRenderer.invoke(IPC.aiCapabilities, force),
    getSettings: () => ipcRenderer.invoke(IPC.aiGetSettings),
    setSettings: (patch) => ipcRenderer.invoke(IPC.aiSetSettings, patch),
    transcribe: (request) => ipcRenderer.invoke(IPC.aiTranscribe, request),
    cancelTranscribe: (requestId) => ipcRenderer.invoke(IPC.aiCancelTranscribe, requestId),
    detectSilence: (request) => ipcRenderer.invoke(IPC.aiDetectSilence, request),
    suggest: (request) => ipcRenderer.invoke(IPC.aiSuggest, request),
    ttsGenerate: (request) => ipcRenderer.invoke(IPC.aiTtsGenerate, request),
    ttsSaveAs: (sourcePath) => ipcRenderer.invoke(IPC.aiTtsSaveAs, sourcePath),
    listVoices: () => ipcRenderer.invoke(IPC.aiVoicesList),
    saveVoice: (draft) => ipcRenderer.invoke(IPC.aiVoiceSave, draft),
    deleteVoice: (id) => ipcRenderer.invoke(IPC.aiVoiceDelete, id),
    onProgress: (callback) => subscribe<AiProgressEvent>(IPC.aiProgress, callback)
  },
  progressBar: {
    pickAsset: (kind) => ipcRenderer.invoke(IPC.progressBarPickAsset, kind),
    defaultFont: () => ipcRenderer.invoke(IPC.progressBarDefaultFont)
  },
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo)
  }
}

contextBridge.exposeInMainWorld('api', api)
