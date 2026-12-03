/**
 * 时间轴切割内核（纯函数）。
 *
 * 静音删除、转录粗剪、AI 建议共用同一套语义：
 * 1. 先把“源素材时间”的删除区间映射到每个引用该素材的片段上；
 * 2. 再按时间轴区间做波纹删除（后移内容整体前移），并重映射章节标记。
 *
 * 不依赖 Electron / DOM，便于单元测试。
 */

import { newId } from './project'
import { MIN_CLIP_DURATION, clipDuration, sortClips, timelineDuration } from './timeline'
import type { ChapterMarker, Clip } from './types'

export interface TimeRange {
  start: number
  end: number
}

const EPS = 1e-4

/** 规范化删除区间：裁剪到 [0, max]、排序、合并重叠/相邻区间。 */
export function normalizeRanges(ranges: TimeRange[], max = Number.POSITIVE_INFINITY): TimeRange[] {
  const cleaned = ranges
    .filter(
      (range) =>
        range &&
        Number.isFinite(range.start) &&
        Number.isFinite(range.end) &&
        range.end - range.start > EPS
    )
    .map((range) => ({
      start: Math.max(0, range.start),
      end: Number.isFinite(max) ? Math.min(max, range.end) : range.end
    }))
    .filter((range) => range.end - range.start > EPS)
    .sort((a, b) => a.start - b.start)

  const merged: TimeRange[] = []
  for (const range of cleaned) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end + EPS) {
      last.end = Math.max(last.end, range.end)
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

export function rangeDuration(ranges: TimeRange[]): number {
  return ranges.reduce((sum, range) => sum + Math.max(0, range.end - range.start), 0)
}

/** 时间点之前被删除的总时长；位于删除区间内时返回该区间起点对应的删除量。 */
export function removedBefore(ranges: TimeRange[], time: number): number {
  let removed = 0
  for (const range of ranges) {
    if (range.end <= time + EPS) {
      removed += range.end - range.start
    } else if (range.start < time) {
      removed += Math.max(0, time - range.start)
      break
    } else {
      break
    }
  }
  return removed
}

/** 把章节标记时间映射到切割后的时间轴。落在删除区间内的标记吸附到切口。 */
export function remapTimeAfterCut(time: number, ranges: TimeRange[]): number {
  return Math.max(0, time - removedBefore(ranges, time))
}

export function remapMarkersAfterCut(markers: ChapterMarker[], ranges: TimeRange[]): ChapterMarker[] {
  if (ranges.length === 0) return markers
  return markers
    .map((marker) => ({ ...marker, time: remapTimeAfterCut(marker.time, ranges) }))
    .sort((a, b) => a.time - b.time)
}

/**
 * 将源素材时间区间映射为时间轴区间。
 * 只处理引用 sourcePath 的片段；同一素材在时间轴上出现多次时会得到多段。
 */
export function sourceRangesToTimeline(
  clips: Clip[],
  sourcePath: string,
  ranges: TimeRange[]
): TimeRange[] {
  const mapped: TimeRange[] = []
  for (const clip of clips) {
    if (clip.sourcePath !== sourcePath) continue
    for (const range of ranges) {
      const start = Math.max(range.start, clip.inPoint)
      const end = Math.min(range.end, clip.outPoint)
      if (end - start <= EPS) continue
      mapped.push({
        start: clip.start + (start - clip.inPoint),
        end: clip.start + (end - clip.inPoint)
      })
    }
  }
  return normalizeRanges(mapped, timelineDuration(clips))
}

/** 找到源素材时间对应的第一个时间轴位置；素材不在时间轴上时返回 null。 */
export function sourceTimeToTimeline(
  clips: Clip[],
  sourcePath: string,
  sourceTime: number
): number | null {
  for (const clip of sortClips(clips)) {
    if (clip.sourcePath !== sourcePath) continue
    if (sourceTime >= clip.inPoint - EPS && sourceTime <= clip.outPoint + EPS) {
      return clip.start + Math.max(0, sourceTime - clip.inPoint)
    }
  }
  return null
}

/**
 * 波纹删除时间轴区间：保留的内容按删除总量整体左移。
 * 片段被切开时复用原 id（第一段），其余段生成新 id。
 */
export function cutTimeline(
  clips: Clip[],
  ranges: TimeRange[],
  idFactory: () => string = newId
): Clip[] {
  if (clips.length === 0) return clips
  const max = timelineDuration(clips)
  const normalized = normalizeRanges(ranges, max)
  if (normalized.length === 0) return clips

  const result: Clip[] = []
  for (const clip of sortClips(clips)) {
    const clipStart = clip.start
    const clipEnd = clip.start + clipDuration(clip)
    if (clipEnd - clipStart <= EPS) continue

    // 先求片段与区间的差集（时间轴坐标）
    const kept: TimeRange[] = []
    let cursor = clipStart
    for (const range of normalized) {
      if (range.end <= cursor + EPS) continue
      if (range.start >= clipEnd - EPS) break
      if (range.start > cursor + EPS) {
        kept.push({ start: cursor, end: Math.min(range.start, clipEnd) })
      }
      cursor = Math.max(cursor, range.end)
      if (cursor >= clipEnd - EPS) break
    }
    if (cursor < clipEnd - EPS) kept.push({ start: cursor, end: clipEnd })

    let index = 0
    for (const piece of kept) {
      const duration = piece.end - piece.start
      if (duration <= EPS) continue
      // 切割产生的碎屑不保留，避免时间轴出现无法操作的极短片段
      if (duration < MIN_CLIP_DURATION) continue
      const newStart = Math.max(0, piece.start - removedBefore(normalized, piece.start))
      result.push({
        ...clip,
        id: index === 0 ? clip.id : idFactory(),
        start: newStart,
        inPoint: clip.inPoint + (piece.start - clipStart),
        outPoint: clip.inPoint + (piece.end - clipStart)
      })
      index += 1
    }
  }

  return sortClips(result)
}
