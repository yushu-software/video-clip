import { describe, expect, it } from 'vitest'
import type { Clip, Project } from '../src/shared/types'
import { createEmptyProject } from '../src/shared/project'
import { applyAiEditsToProject, applySourceCutsToProject } from '../src/shared/edits'

function clip(partial: Partial<Clip> & { id: string; start: number }): Clip {
  return {
    sourcePath: 'C:/media/a.mp4',
    sourceName: 'a.mp4',
    sourceDuration: 60,
    inPoint: 0,
    outPoint: 10,
    ...partial
  }
}

function projectWith(clips: Clip[], markers: Project['markers'] = []): Project {
  const project = createEmptyProject('测试项目')
  project.tracks[0].clips = clips
  project.markers = markers
  return project
}

describe('applySourceCutsToProject', () => {
  it('cuts, ripples and remaps markers in one immutable project snapshot', () => {
    const project = projectWith(
      [
        clip({ id: 'a', start: 0 }),
        clip({ id: 'b', start: 12, inPoint: 2, outPoint: 6, sourcePath: 'C:/media/b.mp4' })
      ],
      [{ id: 'm', time: 5, title: '章节', color: '#f5a524' }]
    )
    const result = applySourceCutsToProject(project, [
      { sourcePath: 'C:/media/a.mp4', ranges: [{ start: 2, end: 4 }] }
    ])
    expect(result).not.toBeNull()
    expect(result!.removedSeconds).toBe(2)
    expect(result!.rangeCount).toBe(1)
    expect(
      result!.project.tracks[0].clips.map((c) => [c.id, c.start, c.inPoint, c.outPoint])
    ).toEqual([
      ['a', 0, 0, 2],
      [expect.any(String), 2, 4, 10],
      ['b', 10, 2, 6]
    ])
    expect(result!.project.markers[0].time).toBe(3)
    // 原项目保持不可变
    expect(project.tracks[0].clips).toHaveLength(2)
    expect(project.markers[0].time).toBe(5)
  })

  it('returns null when nothing maps to the timeline', () => {
    const project = projectWith([clip({ id: 'a', start: 0 })])
    expect(
      applySourceCutsToProject(project, [
        { sourcePath: 'C:/media/missing.mp4', ranges: [{ start: 0, end: 2 }] }
      ])
    ).toBeNull()
  })
})

describe('applyAiEditsToProject', () => {
  it('applies deletes and chapters with a single result', () => {
    const project = projectWith([clip({ id: 'a', start: 0 })])
    let counter = 0
    const result = applyAiEditsToProject(
      project,
      {
        sourcePath: 'C:/media/a.mp4',
        deletes: [{ start: 8, end: 9 }],
        chapters: [
          { time: 2, title: '开场' },
          { time: 9.5, title: '第二段' }
        ]
      },
      () => `id-${counter++}`
    )
    expect(result).not.toBeNull()
    expect(result!.removedSeconds).toBe(1)
    expect(result!.chaptersAdded).toBe(2)
    expect(result!.addedMarkerIds).toEqual(['id-0', 'id-1'])
    expect(result!.project.tracks[0].clips.map((c) => [c.start, c.inPoint, c.outPoint])).toEqual([
      [0, 0, 8],
      [8, 9, 10]
    ])
    expect(
      result!.project.markers.map((m) => [m.title, Number(m.time.toFixed(2))])
    ).toEqual([
      ['开场', 2],
      ['第二段', 8.5]
    ])
  })

  it('adds chapters only when deletes are empty', () => {
    const project = projectWith([clip({ id: 'a', start: 0 })])
    const result = applyAiEditsToProject(project, {
      sourcePath: 'C:/media/a.mp4',
      deletes: [],
      chapters: [{ time: 3, title: '章节' }]
    })
    expect(result!.removedSeconds).toBe(0)
    expect(result!.project.tracks[0].clips).toBe(project.tracks[0].clips)
    expect(result!.project.markers).toHaveLength(1)
  })

  it('returns null when the source is not on the timeline', () => {
    const project = projectWith([clip({ id: 'a', start: 0 })])
    expect(
      applyAiEditsToProject(project, {
        sourcePath: 'C:/media/missing.mp4',
        deletes: [{ start: 0, end: 2 }],
        chapters: [{ time: 1, title: '无效' }]
      })
    ).toBeNull()
  })
})
