import { app } from 'electron'
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { IPC } from '../shared/ipc'
import type { UpdaterReleaseInfo, UpdaterState } from '../shared/types'

type SendFn = (channel: string, payload: unknown) => void

const INITIAL_CHECK_DELAY_MS = 10_000
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

function stripMarkup(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 8000)
}

function mapReleaseInfo(info: UpdateInfo): UpdaterReleaseInfo {
  let notes: string | undefined
  if (typeof info.releaseNotes === 'string') {
    notes = stripMarkup(info.releaseNotes)
  } else if (Array.isArray(info.releaseNotes)) {
    notes = stripMarkup(
      info.releaseNotes
        .map((note) => (typeof note === 'string' ? note : note.note ?? ''))
        .filter(Boolean)
        .join('\n\n')
    )
  }
  return {
    version: info.version,
    releaseName: info.releaseName ?? undefined,
    releaseNotes: notes || undefined,
    releaseDate: info.releaseDate
  }
}

/**
 * 基于 electron-updater 的自动更新服务。
 * - 启动 10 秒后自动检查，之后每 4 小时一次
 * - 自动下载关闭，由用户确认后下载
 * - 自动检查失败保持静默，仅手动检查展示错误
 * - 导出任务进行中禁止退出安装
 */
export class UpdaterService {
  private readonly send: SendFn
  private readonly exportBusy: () => boolean
  private state: UpdaterState
  private timers: NodeJS.Timeout[] = []
  private disposed = false
  private readonly logFile: string

  constructor(send: SendFn, exportBusy: () => boolean) {
    this.send = send
    this.exportBusy = exportBusy
    this.state = {
      status: 'idle',
      currentVersion: app.getVersion(),
      info: null,
      progress: null,
      error: null,
      manual: false
    }
    this.logFile = path.join(app.getPath('userData'), 'logs', 'updater.log')
  }

  initialize(): void {
    if (!app.isPackaged) {
      this.state = { ...this.state, status: 'disabled' }
      return
    }

    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowDowngrade = false
    autoUpdater.allowPrerelease = false
    autoUpdater.logger = {
      info: (message?: unknown) => this.log('info', message),
      warn: (message?: unknown) => this.log('warn', message),
      error: (message?: unknown) => this.log('error', message),
      debug: (message?: unknown) => this.log('debug', message)
    }

    autoUpdater.on('checking-for-update', () => {
      this.setState({ status: 'checking', error: null })
    })
    autoUpdater.on('update-available', (info: UpdateInfo) => {
      this.log('info', `update available: ${info.version}`)
      this.setState({ status: 'available', info: mapReleaseInfo(info), error: null, progress: null })
    })
    autoUpdater.on('update-not-available', () => {
      this.setState({ status: 'not-available', info: null, error: null, progress: null })
    })
    autoUpdater.on('download-progress', (progress: ProgressInfo) => {
      this.setState({
        status: 'downloading',
        manual: true,
        error: null,
        progress: {
          percent: Math.min(100, Math.max(0, progress.percent)),
          bytesPerSecond: progress.bytesPerSecond,
          transferred: progress.transferred,
          total: progress.total
        }
      })
    })
    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      this.log('info', `update downloaded: ${info.version}`)
      this.setState({
        status: 'downloaded',
        info: mapReleaseInfo(info),
        progress: null,
        error: null,
        manual: true
      })
    })
    autoUpdater.on('error', (error: Error) => {
      this.handleError(error, this.state.manual)
    })

    this.timers.push(
      setTimeout(() => {
        void this.check(false)
      }, INITIAL_CHECK_DELAY_MS)
    )
    this.timers.push(
      setInterval(() => {
        void this.check(false)
      }, CHECK_INTERVAL_MS)
    )
  }

  getState(): UpdaterState {
    return this.state
  }

  async check(manual = true): Promise<UpdaterState> {
    if (!app.isPackaged) {
      this.setState({
        status: 'disabled',
        manual,
        error: manual ? '开发模式下不检查更新' : null
      })
      return this.state
    }
    if (this.state.status === 'downloading' || this.state.status === 'downloaded') {
      return this.state
    }
    this.setState({ status: 'checking', manual, error: null, progress: null })
    try {
      await autoUpdater.checkForUpdates()
    } catch (error) {
      this.handleError(error, manual)
    }
    return this.state
  }

  async download(): Promise<UpdaterState> {
    if (!app.isPackaged) throw new Error('开发模式下不支持下载更新')
    if (this.state.status !== 'available') throw new Error('当前没有可下载的更新')
    this.setState({
      status: 'downloading',
      manual: true,
      error: null,
      progress: { percent: 0, bytesPerSecond: 0, transferred: 0, total: 0 }
    })
    try {
      await autoUpdater.downloadUpdate()
    } catch (error) {
      this.handleError(error, true)
    }
    return this.state
  }

  install(): void {
    if (!app.isPackaged) throw new Error('开发模式下不支持安装更新')
    if (this.state.status !== 'downloaded') throw new Error('更新尚未下载完成')
    if (this.exportBusy()) throw new Error('导出任务进行中，请完成或取消导出后再安装更新')
    this.log('info', 'quitAndInstall')
    setImmediate(() => {
      autoUpdater.quitAndInstall(false, true)
    })
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.timers) {
      clearTimeout(timer)
      clearInterval(timer)
    }
    this.timers = []
  }

  private handleError(error: unknown, manual: boolean): void {
    if (this.disposed) return
    const message = error instanceof Error ? error.message : String(error)
    this.log('error', message)
    if (manual) {
      this.setState({ status: 'error', error: message, progress: null, manual: true })
    } else {
      // 后台自动检查失败时保持安静，避免网络问题反复打扰
      this.setState({ status: 'idle', error: null, progress: null, manual: false })
    }
  }

  private setState(patch: Partial<UpdaterState>): void {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    try {
      this.send(IPC.updaterState, this.state)
    } catch {
      /* 窗口可能已关闭 */
    }
  }

  private log(level: string, message: unknown): void {
    const line = `[${new Date().toISOString()}] [${level}] ${
      message instanceof Error ? message.stack ?? message.message : String(message)
    }\n`
    void fs
      .mkdir(path.dirname(this.logFile), { recursive: true })
      .then(() => fs.appendFile(this.logFile, line, 'utf8'))
      .catch(() => undefined)
  }
}
