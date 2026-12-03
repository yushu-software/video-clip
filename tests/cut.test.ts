import { describe, expect, it } from 'vitest'
import type { ChapterMarker, Clip } from '../src/shared/types'
import {
  cutTimeline,
  normalizeRanges,
  rangeDuration,
  remapMarkersAfterCut,
  sourceRangesToTimeline,
  sourceTimeToTimeline
} from '../src/shared/cut'

function clip(partial: Partial<Clip> & { id: string; start: number }): Clip {
  return {
    sourcePath: 'C:/media/a.mp4',
    sourceName: 'a.mp4',
    sourceDuration: 60,
    inPoint: 0,
    outPoint: 4,
    ...partial
  }
}

describe('normalizeRanges', () => {
  it('sorts, merges and clamps ranges', () => {
    expect(
      normalizeRanges(
        [
          { start: 5, end: 7 },
          { start: 1, end: 2 },
          { start: 1.5, end: 3 },
          { start: 9, end: 20 },
          { start: 8, end: 9 }
        ],
        10
      )
    ).toEqual([
      { start: 1, end: 3 },
      { start: 5, end: 7 },
      { start: 8, end: 10 }
    ])
  })

  it('drops empty and invalid ranges', () => {
    expect(
      normalizeRanges([
        { start: 2, end: 2 },
        { start: Number.NaN, end: 4 },
        { start: -3, end: -1 }
      ])
    ).toEqual([])
  })
})

describe('source mapping', () => {
  it('maps source ranges to every clip that references the media', () => {
    const clips = [
      clip({ id: 'a', start: 0, inPoint: 10, outPoint: 20 }),
      clip({ id: 'b', start: 20, inPoint: 40, outPoint: 50, sourcePath: 'C:/media/b.mp4' }),
      clip({ id: 'c', start: 5, inPoint: 0, outPoint: 5 })
    ]
    const ranges = sourceRangesToTimeline(clips, 'C:/media/a.mp4', [{ start: 12, end: 30 }])
    expect(ranges).toEqual([{ start: 2, end: 10 }])
  })

  it('finds source time on the timeline', () => {
    const clips = [clip({ id: 'a', start: 10, inPoint: 5, outPoint: 15 })]
    expect(sourceTimeToTimeline(clips, 'C:/media/a.mp4', 8)).toBe(13)
    expect(sourceTimeToTimeline(clips, 'C:/media/a.mp4', 20)).toBeNull()
    expect(sourceTimeToTimeline(clips, 'C:/media/other.mp4', 8)).toBeNull()
  })
})

describe('cutTimeline', () => {
  it('ripples kept content left and adjusts source points', () => {
    const clips = [clip({ id: 'a', start: 0, inPoint: 0, outPoint: 10 })]
    const result = cutTimeline(clips, [{ start: 2, end: 3 }], () => 'new')
    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({ id: 'a', start: 0, inPoint: 0, outPoint: 2 })
    expect(result[1]).toMatchObject({ id: 'new', start: 2, inPoint: 3, outPoint: 10 })
    expect(result[1].start + (result[1].outPoint - result[1].inPoint)).toBe(9)
  })

  it('handles multiple clips and gaps, collapsing deleted time', () => {
    const clips = [
      clip({ id: 'a', start: 0, inPoint: 0, outPoint: 4 }),
      clip({ id: 'b', start: 6, inPoint: 0, outPoint: 4 })
    ]
    const result = cutTimeline(
      clips,
      [
        { start: 1, end: 2 },
        { start: 7, end: 8 }
      ],
      () => 'x'
    )
    expect(result.map((c) => [c.start, c.inPoint, c.outPoint])).toEqual([
      [0, 0, 1],
      [1, 2, 4],
      [5, 0, 1],
      [6, 2, 4]
    ])
  })

  it('drops slivers shorter than the minimum clip duration', () => {
    const result = cutTimeline(
      [clip({ id: 'a', start: 0, inPoint: 0, outPoint: 2 })],
      [{ start: 0, end: 1.95 }],
      () => 'x'
    )
    expect(result).toEqual([])
  })

  it('returns the original clips when there is nothing to cut', () => {
    const clips = [clip({ id: 'a', start: 0 })]
    expect(cutTimeline(clips, [])).toBe(clips)
    expect(cutTimeline(clips, [{ start: 10, end: 20 }])).toBe(clips)
  })

  it('reports removed duration', () => {
    expect(
      rangeDuration(
        normalizeRanges(
          [
            { start: 1, end: 2 },
            { start: 1.5, end: 3 }
          ],
          10
        )
      )
    ).toBe(2)
  })
})

describe('markers', () => {
  const markers: ChapterMarker[] = [
    { id: 'm1', time: 1, title: 'A', color: '#111111' },
    { id: 'm2', time: 5, title: 'B', color: '#222222' },
    { id: 'm3', time: 8, title: 'C', color: '#333333' }
  ]

  it('shifts markers and pins deleted markers to the cut point', () => {
    const result = remapMarkersAfterCut(markers, [{ start: 4, end: 6 }])
    expect(result.map((m) => [m.id, m.time])).toEqual([
      ['m1', 1],
      ['m2', 4],
      ['m3', 6]
    ])
  })

  it('keeps markers untouched without ranges', () => {
    expect(remapMarkersAfterCut(markers, [])).toBe(markers)
  })
})
