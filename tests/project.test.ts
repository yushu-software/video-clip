import { describe, expect, it } from 'vitest'
import { createEmptyProject, normalizeProject } from '../src/shared/project'

describe('normalizeProject', () => {
  it('repairs a malformed project into a safe structure', () => {
    const project = normalizeProject({
      name: '  测试  ',
      settings: { width: 1921, height: 1079, fps: 999, quality: 'weird' },
      media: [
        { path: 'C:/a.mp4', name: 'a.mp4', duration: 10, width: 1280, height: 720, fps: 30, hasAudio: true },
        { path: '', duration: 5 }
      ],
      tracks: [
        {
          kind: 'video',
          clips: [
            { id: 'c1', sourcePath: 'C:/a.mp4', inPoint: 2, outPoint: 999, start: 1 },
            { sourcePath: 'C:/a.mp4', inPoint: 5, outPoint: 5, start: 0 },
            { id: 'bad' }
          ]
        }
      ],
      markers: [
        { id: 'm1', time: 1.23456, title: '', color: 'not-a-color' },
        { id: 'm2', time: -3, title: 'bad time' },
        { id: 'm3', time: 2, title: 'ok', color: '#ABCDEF' }
      ]
    })

    expect(project.name).toBe('测试')
    expect(project.settings.width).toBe(1922)
    expect(project.settings.height).toBe(1080)
    expect(project.settings.fps).toBe(30)
    expect(project.settings.quality).toBe('balanced')
    expect(project.media).toHaveLength(1)
    expect(project.tracks).toHaveLength(1)
    expect(project.tracks[0].clips).toHaveLength(1)
    const only = project.tracks[0].clips[0]
    expect(only.outPoint).toBe(10)
    expect(only.sourceName).toBe('a.mp4')
    expect(project.markers.map((m) => m.id)).toEqual(['m1', 'm3'])
    expect(project.markers[0].title).toBe('章节 1')
    expect(project.markers[1].color).toBe('#ABCDEF')
  })

  it('creates ids for clips missing them', () => {
    const project = normalizeProject({
      tracks: [{ kind: 'video', clips: [{ sourcePath: 'C:/a.mp4', inPoint: 0, outPoint: 1, start: 0 }] }]
    })
    expect(project.tracks[0].clips[0].id).toBeTruthy()
  })

  it('tolerates primitive input', () => {
    const project = normalizeProject(null)
    expect(project.tracks[0].clips).toEqual([])
    expect(project.markers).toEqual([])
    expect(project.id).toBeTruthy()
  })

  it('migrates legacy chapter-based progress bar settings to editable segments', () => {
    const project = normalizeProject({
      tracks: [
        {
          kind: 'video',
          clips: [{ sourcePath: 'C:/a.mp4', inPoint: 0, outPoint: 10, start: 0 }]
        }
      ],
      markers: [{ id: 'm1', time: 2, title: '开场', color: '#111111' }],
      progressBar: { enabled: true, leadTitle: '开篇' }
    })
    expect(project.progressBar.segments.map((s) => [s.start, s.end, s.text])).toEqual([
      [0, 2, '开篇'],
      [2, 10, '开场']
    ])
  })

  it('keeps an explicitly empty progress bar segment table empty', () => {
    const project = normalizeProject({
      tracks: [
        {
          kind: 'video',
          clips: [{ sourcePath: 'C:/a.mp4', inPoint: 0, outPoint: 10, start: 0 }]
        }
      ],
      markers: [{ id: 'm1', time: 2, title: '开场', color: '#111111' }],
      progressBar: { enabled: true, segments: [] }
    })
    expect(project.progressBar.segments).toEqual([])
  })
})

describe('createEmptyProject', () => {
  it('starts with a video track and defaults', () => {
    const project = createEmptyProject('新项目')
    expect(project.name).toBe('新项目')
    expect(project.tracks).toHaveLength(1)
    expect(project.tracks[0].kind).toBe('video')
    expect(project.markers).toEqual([])
    expect(project.settings).toEqual({ width: 1920, height: 1080, fps: 30, quality: 'balanced' })
  })
})
