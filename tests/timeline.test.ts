import { describe, expect, it } from 'vitest'
import type { Clip, ChapterMarker } from '../src/shared/types'
import {
  MIN_CLIP_DURATION,
  chapterAt,
  chapterSegments,
  clipDuration,
  formatDuration,
  formatTimecode,
  layoutClips,
  moveClipTo,
  removeClip,
  resolveOverlaps,
  splitClips,
  timelineDuration,
  trimClipEnd,
  trimClipStart
} from '../src/shared/timeline'

function clip(partial: Partial<Clip> & { id: string; start: number }): Clip {
  return {
    sourcePath: 'C:/media/source.mp4',
    sourceName: 'source.mp4',
    sourceDuration: 20,
    inPoint: 0,
    outPoint: 4,
    ...partial
  }
}

function marker(id: string, time: number, title: string, color = '#111111'): ChapterMarker {
  return { id, time, title, color }
}

describe('timeline basics', () => {
  it('computes clip and timeline durations', () => {
    const clips = [clip({ id: 'a', start: 0, inPoint: 1, outPoint: 5 }), clip({ id: 'b', start: 6, outPoint: 3 })]
    expect(clipDuration(clips[0])).toBe(4)
    expect(timelineDuration(clips)).toBe(9)
    const layout = layoutClips(clips)
    expect(layout.map((l) => [l.start, l.end])).toEqual([
      [0, 4],
      [6, 9]
    ])
  })
})

describe('splitClips', () => {
  it('splits at a valid time preserving source points', () => {
    const result = splitClips([clip({ id: 'a', start: 0, inPoint: 1, outPoint: 9 })], 3, () => 'right')
    expect(result).not.toBeNull()
    const clips = result!.clips
    expect(clips).toHaveLength(2)
    const left = clips.find((c) => c.id === 'a')!
    const right = clips.find((c) => c.id === 'right')!
    expect([left.start, left.inPoint, left.outPoint]).toEqual([0, 1, 4])
    expect([right.start, right.inPoint, right.outPoint]).toEqual([3, 4, 9])
    expect(result!.rightId).toBe('right')
  })

  it('rejects splits too close to the edges', () => {
    const clips = [clip({ id: 'a', start: 0, inPoint: 0, outPoint: 4 })]
    expect(splitClips(clips, 0.05, () => 'x')).toBeNull()
    expect(splitClips(clips, 3.95, () => 'x')).toBeNull()
    expect(splitClips(clips, 4, () => 'x')).toBeNull()
    expect(splitClips(clips, -1, () => 'x')).toBeNull()
  })
})

describe('trimming', () => {
  it('trims the start edge and updates in point', () => {
    const clips = [clip({ id: 'a', start: 5, inPoint: 2, outPoint: 6 })]
    const trimmed = trimClipStart(clips, 'a', 3)
    expect(trimmed[0].start).toBe(3)
    expect(trimmed[0].inPoint).toBe(0)
    expect(trimmed[0].outPoint).toBe(6)
  })

  it('cannot extend the start before the source start', () => {
    const clips = [clip({ id: 'a', start: 5, inPoint: 2, outPoint: 6 })]
    const trimmed = trimClipStart(clips, 'a', 0)
    expect(trimmed[0].start).toBe(3)
    expect(trimmed[0].inPoint).toBe(0)
  })

  it('keeps a minimum duration when trimming start right', () => {
    const clips = [clip({ id: 'a', start: 0, inPoint: 0, outPoint: 4 })]
    const trimmed = trimClipStart(clips, 'a', 10)
    expect(trimmed[0].start).toBeCloseTo(4 - MIN_CLIP_DURATION)
    expect(clipDuration(trimmed[0])).toBeCloseTo(MIN_CLIP_DURATION)
  })

  it('clamps trim start to the previous clip end', () => {
    const clips = [
      clip({ id: 'a', start: 0, inPoint: 0, outPoint: 4 }),
      clip({ id: 'b', start: 4, inPoint: 0, outPoint: 4 })
    ]
    const trimmed = trimClipStart(clips, 'b', 1)
    expect(trimmed.find((c) => c.id === 'b')!.start).toBe(4)
  })

  it('trims the end edge within source and next clip bounds', () => {
    const clips = [
      clip({ id: 'a', start: 0, inPoint: 2, outPoint: 6, sourceDuration: 10 }),
      clip({ id: 'b', start: 8, inPoint: 0, outPoint: 2 })
    ]
    const trimmed = trimClipEnd(clips, 'a', 9)
    const a = trimmed.find((c) => c.id === 'a')!
    expect(a.outPoint).toBe(10)
    expect(clipDuration(a)).toBe(8)
    expect(trimmed.find((c) => c.id === 'b')!.start).toBe(8)
  })

  it('does not allow trimming past the source duration', () => {
    const clips = [clip({ id: 'a', start: 0, inPoint: 2, outPoint: 6, sourceDuration: 10 })]
    const trimmed = trimClipEnd(clips, 'a', 100)
    expect(trimmed[0].outPoint).toBe(10)
    expect(clipDuration(trimmed[0])).toBe(8)
  })
})

describe('moving and overlap resolution', () => {
  it('pushes overlapping clips to the right', () => {
    const clips = [
      clip({ id: 'a', start: 0, outPoint: 4 }),
      clip({ id: 'b', start: 2, outPoint: 3 })
    ]
    const resolved = resolveOverlaps(clips)
    expect(resolved.find((c) => c.id === 'b')!.start).toBe(4)
  })

  it('moves a clip and reorders around neighbors', () => {
    const clips = [
      clip({ id: 'a', start: 0, outPoint: 4 }),
      clip({ id: 'b', start: 4, outPoint: 4 })
    ]
    const moved = moveClipTo(clips, 'a', 5)
    const a = moved.find((c) => c.id === 'a')!
    const b = moved.find((c) => c.id === 'b')!
    expect(b.start).toBe(4)
    expect(a.start).toBe(8)
  })

  it('clamps move to zero', () => {
    const clips = [clip({ id: 'a', start: 5, outPoint: 4 })]
    expect(moveClipTo(clips, 'a', -10)[0].start).toBe(0)
  })
})

describe('removeClip', () => {
  it('leaves a gap by default', () => {
    const clips = [
      clip({ id: 'a', start: 0, outPoint: 4 }),
      clip({ id: 'b', start: 4, outPoint: 4 }),
      clip({ id: 'c', start: 10, outPoint: 2 })
    ]
    const result = removeClip(clips, 'b', false)
    expect(result.map((c) => [c.id, c.start])).toEqual([
      ['a', 0],
      ['c', 10]
    ])
  })

  it('ripple delete closes the gap for following clips', () => {
    const clips = [
      clip({ id: 'a', start: 0, outPoint: 4 }),
      clip({ id: 'b', start: 4, outPoint: 4 }),
      clip({ id: 'c', start: 10, outPoint: 2 })
    ]
    const result = removeClip(clips, 'b', true)
    expect(result.map((c) => [c.id, c.start])).toEqual([
      ['a', 0],
      ['c', 6]
    ])
  })
})

describe('chapterSegments', () => {
  it('returns a neutral segment when there are no markers', () => {
    const segments = chapterSegments([], 10)
    expect(segments).toHaveLength(1)
    expect(segments[0]).toMatchObject({ start: 0, end: 10, markerId: null })
  })

  it('builds lead-in plus one segment per chapter', () => {
    const segments = chapterSegments(
      [marker('m1', 2, 'Intro'), marker('m2', 5, 'Demo', '#222222')],
      10
    )
    expect(segments.map((s) => [s.start, s.end, s.title, s.markerId])).toEqual([
      [0, 2, '片头', null],
      [2, 5, 'Intro', 'm1'],
      [5, 10, 'Demo', 'm2']
    ])
  })

  it('lets a marker at 0 own the first segment', () => {
    const segments = chapterSegments([marker('m0', 0, 'Opening'), marker('m1', 5, 'Next')], 10)
    expect(segments.map((s) => [s.start, s.end, s.title])).toEqual([
      [0, 5, 'Opening'],
      [5, 10, 'Next']
    ])
  })

  it('ignores markers outside the timeline', () => {
    const segments = chapterSegments([marker('late', 20, 'Late')], 10)
    expect(segments).toHaveLength(1)
    expect(segments[0].markerId).toBeNull()
  })

  it('returns nothing for an empty timeline', () => {
    expect(chapterSegments([marker('a', 1, 'A')], 0)).toEqual([])
  })

  it('finds the active chapter at a time', () => {
    const markers = [marker('a', 2, 'A'), marker('b', 5, 'B')]
    expect(chapterAt(markers, 0)).toBeNull()
    expect(chapterAt(markers, 2)?.id).toBe('a')
    expect(chapterAt(markers, 4.9)?.id).toBe('a')
    expect(chapterAt(markers, 5)?.id).toBe('b')
  })
})

describe('time formatting', () => {
  it('formats frame timecode', () => {
    expect(formatTimecode(0, 30)).toBe('00:00:00:00')
    expect(formatTimecode(1.5, 30)).toBe('00:00:01:15')
    expect(formatTimecode(3661.25, 25)).toBe('01:01:01:06')
  })

  it('formats durations', () => {
    expect(formatDuration(65)).toBe('01:05')
    expect(formatDuration(3665)).toBe('01:01:05')
    expect(formatDuration(59, true)).toBe('00:00:59')
  })
})
