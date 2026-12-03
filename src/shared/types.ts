/**
 * 项目与媒体数据模型。被主进程、preload 和渲染进程共用，
 * 因此不能依赖 Node 或 DOM 专有 API。
 */

export interface MediaInfo {
  /** 素材绝对路径（不复制到项目目录，仅记录引用） */
  path: string
  name: string
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  videoCodec: string | null
  audioCodec: string | null
  sizeBytes: number
}

/**
 * 时间轴片段。采用显式 start（秒）+ 源入出点模型：
 * 片段长度为 outPoint - inPoint，允许片段之间出现空隙（导出为黑场）。
 */
export interface Clip {
  id: string
  sourcePath: string
  sourceName: string
  sourceDuration: number
  inPoint: number
  outPoint: number
  /** 在时间轴上的起始时间（秒） */
  start: number
}

export interface Track {
  id: string
  kind: 'video'
  name: string
  clips: Clip[]
}

export type ExportQuality = 'high' | 'balanced' | 'fast'
export type EncoderPreference = 'auto' | 'cpu' | 'nvenc' | 'qsv' | 'amf'

export interface ProjectSettings {
  width: number
  height: number
  fps: number
  quality: ExportQuality
}

export interface ChapterMarker {
  id: string
  /** 时间轴时间（秒） */
  time: number
  title: string
  color: string
}

export interface ProgressBarSegment {
  id: string
  /** 时间轴时间（秒） */
  start: number
  end: number
  text: string
}

/**
 * 进度条图层配置。尺寸/字号/偏移均以 1080p 为基准，
 * 渲染时按输出高度等比缩放。
 */
export interface ProgressBarSettings {
  enabled: boolean
  position: 'top' | 'bottom'
  /** 进度条高度（1080p 基准像素）；宽度始终自适应画面宽度 */
  heightPx: number
  /** 距离画面顶部/底部的边距（1080p 基准像素） */
  marginPx: number
  fillColor: string
  backgroundColor: string
  /** 整体边框线颜色 */
  borderColor: string
  /** 边框线粗细（1080p 基准像素，0 表示无边框） */
  borderWidthPx: number
  /** 圆角半径（1080p 基准像素，最大为条高的一半） */
  cornerRadiusPx: number
  separatorColor: string
  textColor: string
  /** 空字符串表示自动选择系统字体 */
  fontPath: string
  fontSizePx: number
  reverse: boolean
  showLabels: boolean
  /** 独立的分段表格，可自由编辑开始/结束/文字 */
  segments: ProgressBarSegment[]
  showIcon: boolean
  iconPath: string
  iconWidthPx: number
  iconHeightPx: number
  /** 图标相对进度条末端的偏移（1080p 基准像素） */
  iconOffsetXPx: number
  iconOffsetYPx: number
}

export interface Project {
  id: string
  name: string
  version: 1
  createdAt: string
  updatedAt: string
  settings: ProjectSettings
  /** 素材库 */
  media: MediaInfo[]
  tracks: Track[]
  /** 章节标记。与项目同源持久化，不参与视频时长计算。 */
  markers: ChapterMarker[]
  /** 进度条叠加图层（导出时烧录进画面） */
  progressBar: ProgressBarSettings
}

export interface ProjectSummary {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  clipCount: number
  duration: number
  mediaCount: number
}

export type EncoderId = 'libx264' | 'h264_nvenc' | 'h264_qsv' | 'h264_amf'

export interface EncoderDescriptor {
  id: EncoderId
  label: string
  hardware: boolean
  available: boolean
  error?: string
}

export interface EncoderReport {
  ffmpegPath: string
  ffmpegVersion: string
  encoders: EncoderDescriptor[]
  /** 自动模式下首选编码器 */
  preferred: EncoderId
  probedAt: string
  cached: boolean
}

export interface ExportRequest {
  project: Project
  outputPath: string
  encoder: EncoderPreference
  quality: ExportQuality
  width: number
  height: number
  fps: number
  includeChapters: boolean
}

export interface ExportStartResult {
  jobId: string
}

export interface ExportProgressEvent {
  jobId: string
  percent: number
  timeSec: number
  durationSec: number
  speed: string | null
  fps: number | null
  bitrateKbps: number | null
}

export interface ExportDoneEvent {
  jobId: string
  ok: boolean
  outputPath?: string
  error?: string
  encoder?: EncoderId
  durationMs?: number
  fileSize?: number
  logPath?: string
}

export interface ExportFallbackEvent {
  jobId: string
  from: EncoderId
  to: EncoderId
  reason: string
}

export interface ImportMediaResult {
  canceled: boolean
  media: MediaInfo[]
  errors: { path: string; error: string }[]
}

export interface SaveProjectResult {
  ok: boolean
  path?: string
  error?: string
}

export interface AppInfo {
  version: string
  electronVersion: string
  ffmpegPath: string | null
  ffmpegVersion: string | null
  ffmpegError: string | null
  userDataPath: string
  projectsPath: string
  platform: string
  arch: string
  e2e: boolean
}

export type ToastKind = 'info' | 'success' | 'error'

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error'
  | 'disabled'

export interface UpdaterReleaseInfo {
  version: string
  releaseName?: string
  releaseNotes?: string
  releaseDate?: string
}

export interface UpdaterProgress {
  percent: number
  bytesPerSecond: number
  transferred: number
  total: number
}

export interface UpdaterState {
  status: UpdaterStatus
  currentVersion: string
  info: UpdaterReleaseInfo | null
  progress: UpdaterProgress | null
  error: string | null
  /** 最近一次操作是否由用户手动发起（自动检查失败时保持静默） */
  manual: boolean
}

export const CHAPTER_COLORS = [
  '#f5a524',
  '#3ddc97',
  '#6ea8fe',
  '#c084fc',
  '#f472b6',
  '#22d3ee',
  '#fb7185',
  '#a3e635'
] as const
