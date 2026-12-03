import { CHAPTER_COLORS } from './types'
import type { ChapterMarker, Clip } from './types'
import { newId } from './project'

export const MIN_CLIP_DURATION = 0.1
export const TIMELINE_EPSILON = 1e-6

export interface LaidOutClip {
  clip: Clip
  start: number
  end: number
  index: number
}

export interface ChapterSegment {
  start: number
  end: number
  title: string
  color: string
  markerId: string | null
}

export function clipDuration(clip: Clip): number {
  return Math.max(0, clip.outPoint - clip.inPoint)
}

export function sortClips(clips: Clip[]): Clip[] {
  return [...clips].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
}

/** 按时间轴顺序计算每个片段的位置。 */
export function layoutClips(clips: Clip[]): LaidOutClip[] {
  return sortClips(clips).map((clip, index) => ({
    clip,
    start: clip.start,
    end: clip.start + clipDuration(clip),
    index
  }))
}

export function timelineDuration(clips: Clip[]): number {
  let max = 0
  for (const clip of clips) max = Math.max(max, clip.start + clipDuration(clip))
  return max
}

export function findClipAtLayout(layout: LaidOutClip[], time: number): LaidOutClip | null {
  for (const item of layout) {
    if (time >= item.start - TIMELINE_EPSILON && time < item.end - TIMELINE_EPSILON) return item
  }
  return null
}

export function findClipAt(clips: Clip[], time: number): LaidOutClip | null {
  return findClipAtLayout(layoutClips(clips), time)
}

/**
 * 单轨道不允许片段重叠。按开始时间排序后，把重叠片段依次向右推。
 * 拖拽片段产生的新顺序即由调用方写入 start，这里负责消除交叠。
 */
export function resolveOverlaps(clips: Clip[]): Clip[] {
  const sorted = sortClips(clips)
  let prevEnd = -Infinity
  return sorted.map((clip) => {
    let start = clip.start
    if (start < prevEnd - TIMELINE_EPSILON) start = prevEnd
    prevEnd = start + clipDuration(clip)
    return start === clip.start ? clip : { ...clip, start }
  })
}

/** 在时间点拆分片段；返回新的片段数组与右侧片段 id。 */
export function splitClips(
  clips: Clip[],
  time: number,
  idFactory: () => string = newId
): { clips: Clip[]; leftId: string; rightId: string } | null {
  const sorted = sortClips(clips)
  const item = sorted.find(
    (clip) =>
      time > clip.start + MIN_CLIP_DURATION &&
      time < clip.start + clipDuration(clip) - MIN_CLIP_DURATION
  )
  if (!item) return null
  const offset = time - item.start
  const sourceTime = Math.min(item.outPoint, item.inPoint + offset)
  const rightId = idFactory()
  const left: Clip = { ...item, outPoint: sourceTime }
  const right: Clip = {
    ...item,
    id: rightId,
    start: time,
    inPoint: sourceTime
  }
  return {
    clips: sorted.map((clip) => (clip.id === item.id ? left : clip)).concat(right),
    leftId: item.id,
    rightId
  }
}

/** 拖动片段左边缘（修改入点）。newStart 是新的时间轴起点。 */
export function trimClipStart(clips: Clip[], id: string, newStart: number): Clip[] {
  const sorted = sortClips(clips)
  const index = sorted.findIndex((c) => c.id === id)
  if (index < 0) return clips
  const clip = sorted[index]
  const prevEnd = index > 0 ? sorted[index - 1].start + clipDuration(sorted[index - 1]) : 0
  const duration = clipDuration(clip)
  const minStart = Math.max(prevEnd, clip.start - clip.inPoint, 0)
  const maxStart = clip.start + duration - MIN_CLIP_DURATION
  const target = Math.min(Math.max(newStart, minStart), maxStart)
  const delta = target - clip.start
  const next: Clip = {
    ...clip,
    start: target,
    inPoint: Math.max(0, Math.min(clip.inPoint + delta, clip.outPoint - MIN_CLIP_DURATION))
  }
  return sorted.map((c) => (c.id === id ? next : c))
}

/** 拖动片段右边缘（修改出点）。newEnd 是新的时间轴终点。 */
export function trimClipEnd(clips: Clip[], id: string, newEnd: number): Clip[] {
  const sorted = sortClips(clips)
  const index = sorted.findIndex((c) => c.id === id)
  if (index < 0) return clips
  const clip = sorted[index]
  const nextStart = index < sorted.length - 1 ? sorted[index + 1].start : Infinity
  const minEnd = clip.start + MIN_CLIP_DURATION
  const sourceLimit = clip.start + (clip.sourceDuration - clip.inPoint)
  const maxEnd = Math.min(sourceLimit, nextStart)
  const target = Math.min(Math.max(newEnd, minEnd), maxEnd)
  const next: Clip = {
    ...clip,
    outPoint: Math.max(clip.inPoint + MIN_CLIP_DURATION, clip.inPoint + (target - clip.start))
  }
  return sorted.map((c) => (c.id === id ? next : c))
}

/** 移动片段到新的时间轴起点，并自动消解重叠。 */
export function moveClipTo(clips: Clip[], id: string, newStart: number): Clip[] {
  const target = Math.max(0, newStart)
  return resolveOverlaps(clips.map((c) => (c.id === id ? { ...c, start: target } : c)))
}

export function removeClip(clips: Clip[], id: string, ripple = false): Clip[] {
  const item = clips.find((c) => c.id === id)
  if (!item) return clips
  const remaining = clips.filter((c) => c.id !== id)
  if (!ripple) return remaining
  const removedEnd = item.start + clipDuration(item)
  const shift = clipDuration(item)
  const shifted = remaining.map((c) =>
    c.start >= removedEnd - TIMELINE_EPSILON ? { ...c, start: Math.max(0, c.start - shift) } : c
  )
  return resolveOverlaps(shifted)
}

/** 在时间轴末尾追加片段。 */
export function appendClip(clips: Clip[], clip: Clip): Clip[] {
  const start = timelineDuration(clips)
  return sortClips([...clips, { ...clip, start }])
}

export function snapTime(value: number, targets: number[], thresholdSec: number): number {
  let best = value
  let bestDist = thresholdSec
  for (const target of targets) {
    const dist = Math.abs(value - target)
    if (dist < bestDist) {
      best = target
      bestDist = dist
    }
  }
  return best
}

/**
 * 生成播放器进度条下的章节分段。
 * 第一个章节标记之前是未分章的“片头”段。
 */
export function chapterSegments(markers: ChapterMarker[], duration: number): ChapterSegment[] {
  if (duration <= 0) return []
  const sorted = [...markers]
    .filter((m) => Number.isFinite(m.time) && m.time >= 0 && m.time < duration - TIMELINE_EPSILON)
    .sort((a, b) => a.time - b.time)
  const segments: ChapterSegment[] = []
  let cursor = 0
  for (let i = 0; i < sorted.length; i++) {
    const marker = sorted[i]
    if (marker.time <= cursor + 0.001) continue
    segments.push({
      start: cursor,
      end: marker.time,
      title:
        i === 0 && cursor === 0 ? '片头' : sorted[i - 1]?.title ?? '章节',
      color: i === 0 && cursor === 0 ? '#3a4354' : sorted[i - 1]?.color ?? '#3a4354',
      markerId: i === 0 && cursor === 0 ? null : sorted[i - 1]?.id ?? null
    })
    cursor = marker.time
  }
  // 最后一个标记到片尾
  if (cursor < duration - 0.001) {
    const last = sorted[sorted.length - 1]
    segments.push({
      start: cursor,
      end: duration,
      title: last ? last.title : '正片',
      color: last ? last.color : '#3a4354',
      markerId: last ? last.id : null
    })
  }
  return segments
}

export function chapterAt(markers: ChapterMarker[], time: number): ChapterMarker | null {
  let current: ChapterMarker | null = null
  for (const marker of [...markers].sort((a, b) => a.time - b.time)) {
    if (marker.time <= time + TIMELINE_EPSILON) current = marker
    else break
  }
  return current
}

export function nextChapterColor(markers: ChapterMarker[]): string {
  const used = new Set(markers.map((m) => m.color.toLowerCase()))
  const free = CHAPTER_COLORS.find((c) => !used.has(c.toLowerCase()))
  return free ?? CHAPTER_COLORS[markers.length % CHAPTER_COLORS.length]
}

const pad2 = (n: number): string => String(Math.trunc(n)).padStart(2, '0')

/** HH:MM:SS:FF 格式的帧时间码。 */
export function formatTimecode(seconds: number, fps: number): string {
  const safeFps = Math.max(1, Math.round(fps || 30))
  const totalFrames = Math.max(0, Math.round((seconds || 0) * safeFps))
  const frames = totalFrames % safeFps
  const totalSeconds = Math.floor(totalFrames / safeFps)
  const sec = totalSeconds % 60
  const min = Math.floor(totalSeconds / 60) % 60
  const hr = Math.floor(totalSeconds / 3600)
  return `${pad2(hr)}:${pad2(min)}:${pad2(sec)}:${pad2(frames)}`
}

/** HH:MM:SS（可省略小时） */
export function formatDuration(seconds: number, forceHours = false): string {
  const total = Math.max(0, Math.floor(seconds || 0))
  const sec = total % 60
  const min = Math.floor(total / 60) % 60
  const hr = Math.floor(total / 3600)
  if (hr > 0 || forceHours) return `${pad2(hr)}:${pad2(min)}:${pad2(sec)}`
  return `${pad2(min)}:${pad2(sec)}`
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}
