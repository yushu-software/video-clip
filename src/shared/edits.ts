/**
 * 将 AI / 转录 / 静音编辑应用到项目（纯函数）。
 * Renderer 的 Zustand action 只是这些函数的薄封装，便于单元测试。
 */

import { newId } from './project'
import {
  cutTimeline,
  normalizeRanges,
  rangeDuration,
  remapMarkersAfterCut,
  sourceRangesToTimeline,
  sourceTimeToTimeline,
  type TimeRange
} from './cut'
import { nextChapterColor, timelineDuration } from './timeline'
import type { ChapterMarker, Project } from './types'

export interface SourceCut {
  sourcePath: string
  ranges: TimeRange[]
}

export interface AiTimelineEdit {
  sourcePath: string
  deletes: TimeRange[]
  chapters: { time: number; title: string }[]
}

export interface TimelineEditResult {
  project: Project
  removedSeconds: number
  rangeCount: number
  chaptersAdded: number
  addedMarkerIds: string[]
}

function withClips(project: Project, clips: Project['tracks'][number]['clips']): Project {
  const track = project.tracks[0]
  if (!track) return project
  return { ...project, tracks: [{ ...track, clips }] }
}

/** 按源素材时间删除区间，波纹作用于整个时间轴。 */
export function applySourceCutsToProject(
  project: Project,
  cuts: SourceCut[],
  idFactory: () => string = newId
): TimelineEditResult | null {
  const clips = project.tracks[0]?.clips ?? []
  if (clips.length === 0 || cuts.length === 0) return null
  const mapped = cuts.flatMap((cut) => sourceRangesToTimeline(clips, cut.sourcePath, cut.ranges))
  const ranges = normalizeRanges(mapped, timelineDuration(clips))
  if (ranges.length === 0) return null

  const nextClips = cutTimeline(clips, ranges, idFactory)
  const markers = remapMarkersAfterCut(project.markers, ranges)
  return {
    project: withClips({ ...project, markers }, nextClips),
    removedSeconds: rangeDuration(ranges),
    rangeCount: ranges.length,
    chaptersAdded: 0,
    addedMarkerIds: []
  }
}

/** 同一素材的删除区间 + 章节建议一次性应用（只产生一步撤销）。 */
export function applyAiEditsToProject(
  project: Project,
  edit: AiTimelineEdit,
  idFactory: () => string = newId
): TimelineEditResult | null {
  const clips = project.tracks[0]?.clips ?? []
  if (clips.length === 0) return null

  const mapped = sourceRangesToTimeline(clips, edit.sourcePath, edit.deletes)
  const ranges = normalizeRanges(mapped, timelineDuration(clips))
  const duration = timelineDuration(clips)
  const maxMarkerTime = Math.max(0, duration - 0.001)

  const added: ChapterMarker[] = []
  for (const chapter of edit.chapters) {
    const time = sourceTimeToTimeline(clips, edit.sourcePath, chapter.time)
    if (time === null) continue
    added.push({
      id: idFactory(),
      time: Math.max(0, Math.min(time, maxMarkerTime)),
      title: (chapter.title || '').trim().slice(0, 120) ||
        `章节 ${project.markers.length + added.length + 1}`,
      color: nextChapterColor([...project.markers, ...added])
    })
  }

  if (ranges.length === 0 && added.length === 0) return null

  const nextClips = ranges.length > 0 ? cutTimeline(clips, ranges, idFactory) : clips
  const allMarkers = [...project.markers, ...added].sort((a, b) => a.time - b.time)
  const markers = ranges.length > 0 ? remapMarkersAfterCut(allMarkers, ranges) : allMarkers

  return {
    project: withClips({ ...project, markers }, nextClips),
    removedSeconds: rangeDuration(ranges),
    rangeCount: ranges.length,
    chaptersAdded: added.length,
    addedMarkerIds: added.map((marker) => marker.id)
  }
}
