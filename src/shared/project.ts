import { CHAPTER_COLORS } from './types'
import {
  defaultProgressBarSettings,
  normalizeProgressBarSettings,
  segmentsFromChapters
} from './progressBar'
import type { ChapterMarker, Clip, MediaInfo, Project, ProjectSettings, Track } from './types'

export function newId(): string {
  const c = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function defaultSettings(): ProjectSettings {
  return { width: 1920, height: 1080, fps: 30, quality: 'balanced' }
}

export function createEmptyProject(name = '未命名项目'): Project {
  const now = new Date().toISOString()
  return {
    id: newId(),
    name,
    version: 1,
    createdAt: now,
    updatedAt: now,
    settings: defaultSettings(),
    media: [],
    tracks: [{ id: newId(), kind: 'video', name: '视频轨道', clips: [] }],
    markers: [],
    progressBar: defaultProgressBarSettings()
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function sanitizeMedia(raw: unknown): MediaInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Partial<MediaInfo>
  if (typeof m.path !== 'string' || !m.path) return null
  if (!isFiniteNumber(m.duration) || m.duration <= 0) return null
  return {
    path: m.path,
    name: typeof m.name === 'string' && m.name ? m.name : m.path.split(/[\\/]/).pop() || '素材',
    duration: m.duration,
    width: Math.max(2, Math.round(isFiniteNumber(m.width) ? m.width : 1920)),
    height: Math.max(2, Math.round(isFiniteNumber(m.height) ? m.height : 1080)),
    fps: isFiniteNumber(m.fps) && m.fps > 0 && m.fps <= 240 ? m.fps : 30,
    hasAudio: Boolean(m.hasAudio),
    videoCodec: typeof m.videoCodec === 'string' ? m.videoCodec : null,
    audioCodec: typeof m.audioCodec === 'string' ? m.audioCodec : null,
    sizeBytes: isFiniteNumber(m.sizeBytes) ? Math.max(0, m.sizeBytes) : 0
  }
}

function sanitizeClip(raw: unknown): Clip | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Partial<Clip>
  if (typeof c.sourcePath !== 'string' || !c.sourcePath) return null
  if (!isFiniteNumber(c.inPoint) || !isFiniteNumber(c.outPoint)) return null
  const sourceDuration = isFiniteNumber(c.sourceDuration) && c.sourceDuration > 0 ? c.sourceDuration : c.outPoint
  const inPoint = Math.max(0, Math.min(c.inPoint, sourceDuration - 0.01))
  const outPoint = Math.max(inPoint + 0.01, Math.min(c.outPoint, sourceDuration))
  if (outPoint - inPoint < 0.01) return null
  return {
    id: typeof c.id === 'string' && c.id ? c.id : newId(),
    sourcePath: c.sourcePath,
    sourceName:
      typeof c.sourceName === 'string' && c.sourceName
        ? c.sourceName
        : c.sourcePath.split(/[\\/]/).pop() || '素材',
    sourceDuration,
    inPoint,
    outPoint,
    start: Math.max(0, isFiniteNumber(c.start) ? c.start : 0)
  }
}

function sanitizeMarker(raw: unknown, index: number): ChapterMarker | null {
  if (!raw || typeof raw !== 'object') return null
  const m = raw as Partial<ChapterMarker>
  if (!isFiniteNumber(m.time) || m.time < 0) return null
  return {
    id: typeof m.id === 'string' && m.id ? m.id : newId(),
    time: m.time,
    title: typeof m.title === 'string' && m.title.trim() ? m.title.trim().slice(0, 120) : `章节 ${index + 1}`,
    color:
      typeof m.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(m.color)
        ? m.color
        : CHAPTER_COLORS[index % CHAPTER_COLORS.length]
  }
}

/** 宽容地读取磁盘上的项目 JSON，防止手工修改或旧版本导致崩溃。 */
export function normalizeProject(raw: unknown): Project {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<Project>
  const rawName = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : ''
  const base = createEmptyProject(rawName || '未命名项目')

  const media = Array.isArray(input.media)
    ? input.media.map(sanitizeMedia).filter((m): m is MediaInfo => m !== null)
    : []
  // 用媒体库补全缺失的片段元信息
  const mediaByPath = new Map(media.map((m) => [m.path, m]))

  const rawTracks = Array.isArray(input.tracks) ? input.tracks : []
  const trackInput = rawTracks.find((t) => t && (t as Track).kind === 'video') as Track | undefined
  const clipsRaw = Array.isArray(trackInput?.clips) ? trackInput.clips : []
  const clips: Clip[] = []
  for (const rawClip of clipsRaw) {
    const clip = sanitizeClip(rawClip)
    if (!clip) continue
    const info = mediaByPath.get(clip.sourcePath)
    if (info) {
      clip.sourceDuration = info.duration
      clip.outPoint = Math.min(clip.outPoint, info.duration)
      clip.inPoint = Math.min(clip.inPoint, Math.max(0, clip.outPoint - 0.01))
      clip.sourceName = info.name
    }
    if (clip.outPoint - clip.inPoint >= 0.01) clips.push(clip)
  }
  clips.sort((a, b) => a.start - b.start)

  const markers = Array.isArray(input.markers)
    ? input.markers
        .map((m, i) => sanitizeMarker(m, i))
        .filter((m): m is ChapterMarker => m !== null)
        .sort((a, b) => a.time - b.time)
    : []

  const settings: Partial<ProjectSettings> = input.settings ?? {}
  const width = isFiniteNumber(settings.width) && settings.width >= 16 ? Math.round(settings.width / 2) * 2 : 1920
  const height = isFiniteNumber(settings.height) && settings.height >= 16 ? Math.round(settings.height / 2) * 2 : 1080
  const fps = isFiniteNumber(settings.fps) && settings.fps >= 1 && settings.fps <= 240 ? settings.fps : 30
  const quality = settings.quality === 'high' || settings.quality === 'fast' ? settings.quality : 'balanced'

  const progressBar = normalizeProgressBarSettings(input.progressBar)
  const progressBarRaw =
    input.progressBar && typeof input.progressBar === 'object'
      ? (input.progressBar as unknown as Record<string, unknown>)
      : null
  // 旧版本的分段由章节推导，没有 segments 字段；迁移时生成一次可编辑表格
  if (!progressBarRaw || !('segments' in progressBarRaw)) {
    const duration = clips.reduce(
      (max, clip) => Math.max(max, clip.start + (clip.outPoint - clip.inPoint)),
      0
    )
    if (duration > 0 && markers.length > 0) {
      const leadTitle =
        typeof progressBarRaw?.leadTitle === 'string' && progressBarRaw.leadTitle.trim()
          ? progressBarRaw.leadTitle.trim()
          : '片头'
      progressBar.segments = segmentsFromChapters(markers, duration, leadTitle)
    }
  }

  return {
    id: typeof input.id === 'string' && /^[\w-]+$/.test(input.id) ? input.id : base.id,
    name: base.name,
    version: 1,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : base.createdAt,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : base.updatedAt,
    settings: { width, height, fps, quality },
    media,
    tracks: [
      {
        id: typeof trackInput?.id === 'string' && trackInput.id ? trackInput.id : base.tracks[0].id,
        kind: 'video',
        name: typeof trackInput?.name === 'string' && trackInput.name ? trackInput.name : '视频轨道',
        clips
      }
    ],
    markers,
    progressBar
  }
}

export function mediaNameFromPath(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || '素材'
}
