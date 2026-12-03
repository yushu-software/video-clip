import type {
  ChapterMarker,
  Clip,
  EncoderId,
  ExportQuality,
  MediaInfo,
  ProgressBarSettings
} from './types'
import { clipDuration, sortClips } from './timeline'
import {
  buildProgressBarChains,
  progressBarIconInputArgs,
  renderableSegments
} from './progressBar'

export interface ExportRenderOptions {
  width: number
  height: number
  fps: number
  quality: ExportQuality
}

export interface PlanSegment {
  kind: 'clip' | 'gap'
  start: number
  duration: number
  clip?: Clip
  inputIndex?: number
  hasAudio?: boolean
}

/** 导出时烧录进度条所需的已解析资源（字体/图标由主进程校验路径）。 */
export interface ProgressBarRenderInput {
  settings: ProgressBarSettings
  fontFile: string | null
  iconFile: string | null
}

export interface ExportPlan {
  segments: PlanSegment[]
  duration: number
  /** 所有 ffmpeg 输入参数（-ss/-t/-i ...） */
  inputArgs: string[]
  inputCount: number
  filterGraph: string
  missingAudioInfo: string[]
}

const fmt = (value: number): string => {
  const rounded = Math.round(value * 1e6) / 1e6
  return rounded.toFixed(6).replace(/\.?0+$/, '') || '0'
}

function even(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2)
}

/**
 * 把时间轴片段编译成 FFmpeg 的输入列表 + filter_complex。
 * 空隙用黑场 + 静音补齐；无音轨素材用 anullsrc 补齐。
 */
export function buildExportPlan(
  clips: Clip[],
  media: MediaInfo[],
  options: ExportRenderOptions,
  progressBar?: ProgressBarRenderInput | null
): ExportPlan {
  const width = even(options.width)
  const height = even(options.height)
  const fps = Math.min(240, Math.max(1, Math.round(options.fps || 30)))
  const mediaByPath = new Map(media.map((m) => [m.path, m]))
  const segments: PlanSegment[] = []
  const inputArgs: string[] = []
  const missingAudioInfo: string[] = []
  let inputCount = 0
  let cursor = 0

  const sorted = sortClips(clips).filter((c) => clipDuration(c) > 0.01)
  for (const clip of sorted) {
    const info = mediaByPath.get(clip.sourcePath)
    if (!info) missingAudioInfo.push(clip.sourcePath)
    const hasAudio = info ? info.hasAudio : true
    let start = clip.start
    let inPoint = clip.inPoint
    let duration = clipDuration(clip)
    // 防御性处理：数据异常导致重叠时，跳过已被覆盖的部分
    if (start < cursor - 1e-4) {
      const overlap = cursor - start
      if (overlap >= duration - 0.01) continue
      start = cursor
      inPoint += overlap
      duration -= overlap
    }
    if (start > cursor + 0.001) {
      segments.push({ kind: 'gap', start: cursor, duration: start - cursor })
    }
    inputArgs.push('-ss', fmt(inPoint), '-t', fmt(duration), '-i', clip.sourcePath)
    segments.push({
      kind: 'clip',
      start,
      duration,
      clip,
      inputIndex: inputCount,
      hasAudio
    })
    inputCount += 1
    cursor = start + duration
  }

  if (segments.length === 0) {
    return {
      segments,
      duration: 0,
      inputArgs,
      inputCount,
      filterGraph: '',
      missingAudioInfo
    }
  }

  const totalDuration = segments.reduce((sum, segment) => sum + segment.duration, 0)
  const progressEnabled = Boolean(progressBar?.settings.enabled)
  let progressIconIndex: number | null = null
  if (progressEnabled && progressBar?.iconFile) {
    inputArgs.push(...progressBarIconInputArgs(progressBar.iconFile))
    progressIconIndex = inputCount
    inputCount += 1
  }

  const chains: string[] = []
  const concatLabels: string[] = []
  const audioFormat = 'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo'

  segments.forEach((segment, index) => {
    const duration = fmt(segment.duration)
    if (segment.kind === 'gap') {
      chains.push(`color=c=black:s=${width}x${height}:r=${fps}:d=${duration},format=yuv420p,setsar=1[v${index}]`)
      chains.push(
        `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${duration},asetpts=PTS-STARTPTS,${audioFormat}[a${index}]`
      )
    } else {
      const input = segment.inputIndex ?? 0
      chains.push(
        `[${input}:v]setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${duration},trim=duration=${duration},setpts=PTS-STARTPTS,` +
          `scale=w=${width}:h=${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,` +
          `pad=w=${width}:h=${height}:x=(ow-iw)/2:y=(oh-ih)/2:color=black,setsar=1,fps=${fps},format=yuv420p[v${index}]`
      )
      if (segment.hasAudio) {
        chains.push(
          `[${input}:a]asetpts=PTS-STARTPTS,apad=whole_dur=${duration},atrim=duration=${duration},asetpts=PTS-STARTPTS,` +
            `aresample=48000,${audioFormat}[a${index}]`
        )
      } else {
        chains.push(
          `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${duration},asetpts=PTS-STARTPTS,${audioFormat}[a${index}]`
        )
      }
    }
    concatLabels.push(`[v${index}][a${index}]`)
  })

  const concatLabel = progressEnabled ? 'concatv' : 'outv'
  chains.push(`${concatLabels.join('')}concat=n=${segments.length}:v=1:a=1[${concatLabel}][outa]`)

  if (progressEnabled && progressBar) {
    const barSegments = renderableSegments(progressBar.settings.segments, totalDuration)
    chains.push(
      ...buildProgressBarChains({
        settings: progressBar.settings,
        segments: barSegments,
        duration: totalDuration,
        width,
        height,
        fps,
        fontFile: progressBar.fontFile,
        inputLabel: concatLabel,
        iconInputIndex: progressIconIndex
      })
    )
  }

  return {
    segments,
    duration: totalDuration,
    inputArgs,
    inputCount,
    filterGraph: chains.join(';'),
    missingAudioInfo
  }
}

const QUALITY_ARGS: Record<EncoderId, Record<ExportQuality, string[]>> = {
  libx264: {
    high: ['-preset', 'slow', '-crf', '18'],
    balanced: ['-preset', 'medium', '-crf', '21'],
    fast: ['-preset', 'fast', '-crf', '23']
  },
  h264_nvenc: {
    high: ['-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '19', '-b:v', '0'],
    balanced: ['-preset', 'p5', '-tune', 'hq', '-rc', 'vbr', '-cq', '21', '-b:v', '0'],
    fast: ['-preset', 'p3', '-tune', 'hq', '-rc', 'vbr', '-cq', '23', '-b:v', '0']
  },
  h264_qsv: {
    high: ['-preset', 'slow', '-global_quality', '19'],
    balanced: ['-preset', 'medium', '-global_quality', '21'],
    fast: ['-preset', 'fast', '-global_quality', '23']
  },
  h264_amf: {
    high: ['-quality', 'quality', '-rc', 'cqp', '-qp_i', '18', '-qp_p', '20'],
    balanced: ['-quality', 'balanced', '-rc', 'cqp', '-qp_i', '21', '-qp_p', '23'],
    fast: ['-quality', 'speed', '-rc', 'cqp', '-qp_i', '23', '-qp_p', '25']
  }
}

export function buildEncoderArgs(encoder: EncoderId, quality: ExportQuality): string[] {
  return ['-c:v', encoder, ...QUALITY_ARGS[encoder][quality]]
}

export interface FfmpegArgsOptions {
  outputPath: string
  encoder: EncoderId
  quality: ExportQuality
  chapterFile?: string | null
  title?: string
}

export function buildFfmpegArgs(plan: ExportPlan, options: FfmpegArgsOptions): string[] {
  const args: string[] = ['-hide_banner', '-nostdin', '-loglevel', 'error']
  args.push(...plan.inputArgs)

  const includeChapters = Boolean(options.chapterFile)
  if (options.chapterFile) {
    args.push('-f', 'ffmetadata', '-i', options.chapterFile)
  }

  args.push('-filter_complex', plan.filterGraph, '-map', '[outv]', '-map', '[outa]')
  args.push(...buildEncoderArgs(options.encoder, options.quality))
  args.push('-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000')
  args.push('-movflags', '+faststart')
  if (options.title) args.push('-metadata', `title=${options.title}`)
  if (options.chapterFile) {
    args.push('-map_metadata', String(plan.inputCount), '-map_chapters', String(plan.inputCount))
  }
  args.push('-progress', 'pipe:1', '-nostats', '-y', options.outputPath)
  return args
}

function escapeFfmetadata(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, ' ')
    .replace(/=/g, '\\=')
    .replace(/;/g, '\\;')
    .replace(/#/g, '\\#')
}

/**
 * 生成 FFMETADATA1 章节文件内容。章节区间从当前标记到下一个标记（或片尾）。
 */
export function buildChapterMetadata(markers: ChapterMarker[], duration: number): string | null {
  if (duration <= 0) return null
  const valid = [...markers]
    .filter((m) => Number.isFinite(m.time) && m.time >= 0 && m.time < duration - 0.001)
    .sort((a, b) => a.time - b.time)
  if (valid.length === 0) return null

  const lines = [';FFMETADATA1']
  // MP4 章节必须从 0 开始（mov muxer 会把首章起点拉到 0）。
  // 若第一个标记不在开头，显式写入“片头”，使元数据与编辑器分段一致。
  if (valid[0].time > 0.001) {
    lines.push(
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      'START=0',
      `END=${Math.round(valid[0].time * 1000)}`,
      'title=片头'
    )
  }
  for (let i = 0; i < valid.length; i++) {
    const start = Math.round(valid[i].time * 1000)
    const end = Math.round((valid[i + 1]?.time ?? duration) * 1000)
    if (end <= start) continue
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${start}`, `END=${end}`)
    lines.push(`title=${escapeFfmetadata(valid[i].title)}`)
  }
  return lines.length > 1 ? `${lines.join('\n')}\n` : null
}

export function segmentTimeline<T extends { duration: number }>(segments: T[]): number {
  return segments.reduce((sum, s) => sum + s.duration, 0)
}
