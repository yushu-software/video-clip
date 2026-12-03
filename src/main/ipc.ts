import { app, ipcMain, type BrowserWindow } from 'electron'
import { IPC } from '../shared/ipc'
import { checkMissing, getThumbnail, importMediaDialog, importMediaPaths, revealInFolder } from './media'
import {
  deleteProject,
  listProjects,
  loadProject,
  projectsDir,
  revealProjectsFolder,
  saveProject
} from './projects'
import { getEncoderReport } from './capabilities'
import { getFfmpeg } from './ffmpeg'
import { ExportManager, chooseOutputPath, defaultOutputPath } from './exporter'
import { UpdaterService } from './updater'
import { AiManager } from './ai/manager'
import { pickProgressBarAsset, resolveProgressBarFont } from './progressBar'
import type { AiSettings } from '../shared/ai'
import type { AppInfo, Project } from '../shared/types'

export interface MainServices {
  exportManager: ExportManager
  updater: UpdaterService
  ai: AiManager
}

export function registerIpc(getWindow: () => BrowserWindow | null): MainServices {
  const send = (channel: string, payload: unknown): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  const exportManager = new ExportManager(send)
  const updater = new UpdaterService(send, () => exportManager.isBusy())
  const ai = new AiManager(send)
  updater.initialize()

  ipcMain.handle(IPC.mediaImportDialog, () => importMediaDialog(getWindow()))
  ipcMain.handle(IPC.mediaImportPaths, (_event, paths: unknown) =>
    importMediaPaths(Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [])
  )
  ipcMain.handle(IPC.mediaThumbnail, (_event, filePath: unknown, time: unknown) =>
    getThumbnail(String(filePath), Number(time) || 0)
  )
  ipcMain.handle(IPC.mediaCheckMissing, (_event, paths: unknown) =>
    checkMissing(Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [])
  )
  ipcMain.handle(IPC.mediaReveal, (_event, filePath: unknown) => revealInFolder(String(filePath)))

  ipcMain.handle(IPC.projectList, () => listProjects())
  ipcMain.handle(IPC.projectSave, (_event, project: Project) => saveProject(project))
  ipcMain.handle(IPC.projectLoad, (_event, id: unknown) => loadProject(String(id)))
  ipcMain.handle(IPC.projectDelete, (_event, id: unknown) => deleteProject(String(id)))
  ipcMain.handle(IPC.projectReveal, () => revealProjectsFolder())

  ipcMain.handle(IPC.encoders, (_event, force: unknown) => getEncoderReport(Boolean(force)))
  ipcMain.handle(IPC.exportStart, (_event, request) => exportManager.start(request))
  ipcMain.handle(IPC.exportCancel, (_event, jobId: unknown) => exportManager.cancel(String(jobId)))
  ipcMain.handle(IPC.exportDefaultPath, (_event, name: unknown) => defaultOutputPath(String(name)))
  ipcMain.handle(IPC.exportChoosePath, (_event, suggested: unknown) =>
    chooseOutputPath(getWindow(), String(suggested))
  )

  ipcMain.handle(IPC.updaterGetState, () => updater.getState())
  ipcMain.handle(IPC.updaterCheck, () => updater.check(true))
  ipcMain.handle(IPC.updaterDownload, () => updater.download())
  ipcMain.handle(IPC.updaterInstall, () => updater.install())

  ipcMain.handle(IPC.aiCapabilities, (_event, force: unknown) => ai.capabilities(Boolean(force)))
  ipcMain.handle(IPC.aiGetSettings, () => ai.getSettings())
  ipcMain.handle(IPC.aiSetSettings, (_event, patch: unknown) =>
    ai.setSettings(patch && typeof patch === 'object' ? (patch as Partial<AiSettings>) : {})
  )
  ipcMain.handle(IPC.aiTranscribe, (_event, request) => ai.transcribe(request))
  ipcMain.handle(IPC.aiCancelTranscribe, (_event, requestId: unknown) =>
    ai.cancelTranscribe(String(requestId ?? ''))
  )
  ipcMain.handle(IPC.aiDetectSilence, (_event, request) => ai.detectSilence(request))
  ipcMain.handle(IPC.aiSuggest, (_event, request) => ai.suggest(request))
  ipcMain.handle(IPC.aiTtsGenerate, (_event, request) => ai.ttsGenerate(request))
  ipcMain.handle(IPC.aiTtsSaveAs, (_event, sourcePath: unknown) =>
    ai.ttsSaveAs(String(sourcePath ?? ''))
  )
  ipcMain.handle(IPC.aiVoicesList, () => ai.listVoices())
  ipcMain.handle(IPC.aiVoiceSave, (_event, draft) => ai.saveVoice(draft))
  ipcMain.handle(IPC.aiVoiceDelete, (_event, id: unknown) => ai.deleteVoice(String(id ?? '')))

  ipcMain.handle(IPC.progressBarPickAsset, (_event, kind: unknown) =>
    pickProgressBarAsset(getWindow(), kind === 'font' ? 'font' : 'icon')
  )
  ipcMain.handle(IPC.progressBarDefaultFont, () => resolveProgressBarFont(''))

  ipcMain.handle(IPC.appInfo, async (): Promise<AppInfo> => {
    let ffmpegPath: string | null = null
    let ffmpegVersion: string | null = null
    let ffmpegError: string | null = null
    try {
      const ffmpeg = await getFfmpeg()
      ffmpegPath = ffmpeg.ffmpeg
      ffmpegVersion = ffmpeg.version
    } catch (error) {
      ffmpegError = error instanceof Error ? error.message : String(error)
    }
    return {
      version: app.getVersion(),
      electronVersion: process.versions.electron,
      ffmpegPath,
      ffmpegVersion,
      ffmpegError,
      userDataPath: app.getPath('userData'),
      projectsPath: projectsDir(),
      platform: process.platform,
      arch: process.arch,
      e2e: process.env.VIDEO_CLIP_E2E === '1'
    }
  })

  return { exportManager, updater, ai }
}
