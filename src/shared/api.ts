import type {
  AppInfo,
  EncoderReport,
  ExportDoneEvent,
  ExportFallbackEvent,
  ExportProgressEvent,
  ExportRequest,
  ExportStartResult,
  ImportMediaResult,
  Project,
  ProjectSummary,
  SaveProjectResult,
  UpdaterState
} from './types'

export interface VideoClipApi {
  media: {
    /** 打开系统文件选择框并探测媒体 */
    importDialog(): Promise<ImportMediaResult>
    /** 探测指定路径（拖拽导入 / 测试钩子） */
    importPaths(paths: string[]): Promise<ImportMediaResult>
    /** 生成时间点缩略图（data URL），失败返回 null */
    thumbnail(path: string, time: number): Promise<string | null>
    checkMissing(paths: string[]): Promise<string[]>
    revealInFolder(path: string): Promise<void>
    /** 通过 webUtils 获取拖入文件的本地路径 */
    pathForFile(file: unknown): string
  }
  project: {
    list(): Promise<ProjectSummary[]>
    save(project: Project): Promise<SaveProjectResult>
    load(id: string): Promise<Project | null>
    remove(id: string): Promise<{ ok: boolean; error?: string }>
    revealFolder(): Promise<void>
  }
  exporter: {
    encoders(force?: boolean): Promise<EncoderReport>
    start(request: ExportRequest): Promise<ExportStartResult>
    cancel(jobId: string): Promise<void>
    defaultOutputPath(projectName: string): Promise<string>
    chooseOutputPath(defaultPath: string): Promise<string | null>
    onProgress(callback: (event: ExportProgressEvent) => void): () => void
    onDone(callback: (event: ExportDoneEvent) => void): () => void
    onFallback(callback: (event: ExportFallbackEvent) => void): () => void
  }
  updater: {
    getState(): Promise<UpdaterState>
    /** 手动检查更新 */
    check(): Promise<UpdaterState>
    download(): Promise<UpdaterState>
    install(): Promise<void>
    onState(callback: (state: UpdaterState) => void): () => void
  }
  app: {
    info(): Promise<AppInfo>
  }
}

export interface TestHooks {
  importPaths(paths: string[]): Promise<ImportMediaResult>
  setPlayhead(time: number): void
  getState(): {
    project: Project
    playhead: number
    playing: boolean
    selectedClipId: string | null
  }
}
