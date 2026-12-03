import type {
  AiCapabilities,
  AiProgressEvent,
  AiSettings,
  SilenceRequest,
  SilenceResult,
  SuggestRequest,
  SuggestResult,
  TranscriptionRequest,
  TranscriptionResult,
  TtsRequest,
  TtsResult,
  TtsVoiceDraft,
  TtsVoiceProfile
} from './ai'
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
  ai: {
    /** Python / faster-whisper / CosyVoice / Ollama 能力探测（结果缓存） */
    capabilities(force?: boolean): Promise<AiCapabilities>
    getSettings(): Promise<AiSettings>
    setSettings(patch: Partial<AiSettings>): Promise<AiSettings>
    transcribe(request: TranscriptionRequest): Promise<TranscriptionResult>
    cancelTranscribe(requestId: string): Promise<void>
    detectSilence(request: SilenceRequest): Promise<SilenceResult>
    suggest(request: SuggestRequest): Promise<SuggestResult>
    ttsGenerate(request: TtsRequest): Promise<TtsResult>
    /** 把生成的 WAV 另存为，返回目标路径（取消返回 null） */
    ttsSaveAs(sourcePath: string): Promise<string | null>
    listVoices(): Promise<TtsVoiceProfile[]>
    saveVoice(draft: TtsVoiceDraft): Promise<TtsVoiceProfile[]>
    deleteVoice(id: string): Promise<TtsVoiceProfile[]>
    onProgress(callback: (event: AiProgressEvent) => void): () => void
  }
  progressBar: {
    /** 选择进度条图标（图片/GIF/视频）或字体文件 */
    pickAsset(kind: 'icon' | 'font'): Promise<string | null>
    /** 系统可用的默认字体路径（用于提示） */
    defaultFont(): Promise<string | null>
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
