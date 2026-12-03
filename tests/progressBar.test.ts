import { describe, expect, it } from 'vitest'
import type { ChapterMarker, Clip, MediaInfo, ProgressBarSegment } from '../src/shared/types'
import {
  buildProgressBarChains,
  defaultProgressBarSettings,
  escapeDrawtext,
  nextSegmentRange,
  normalizeProgressBarSegments,
  normalizeProgressBarSettings,
  progressBarGeometry,
  progressBarIconInputArgs,
  renderableSegments,
  segmentsFromChapters
} from '../src/shared/progressBar'
import { buildExportPlan } from '../src/shared/exportPlan'

function marker(id: string, time: number, title: string): ChapterMarker {
  return { id, time, title, color: '#f5a524' }
}

function segment(id: string, start: number, end: number, text: string): ProgressBarSegment {
  return { id, start, end, text }
}

describe('normalizeProgressBarSettings', () => {
  it('clamps numbers, validates colors and falls back for unknown enums', () => {
    const settings = normalizeProgressBarSettings({
      enabled: true,
      position: 'left',
      heightPx: -5,
      marginPx: -5,
      fontSizePx: 0,
      fillColor: '#ABCDEF',
      backgroundColor: 'red',
      iconOffsetXPx: -99999
    })
    expect(settings.enabled).toBe(true)
    expect(settings.position).toBe('bottom')
    expect(settings.heightPx).toBe(4)
    expect(settings.marginPx).toBe(0)
    expect(settings.fontSizePx).toBe(4)
    expect(settings.fillColor).toBe('#abcdef')
    expect(settings.backgroundColor).toBe('#140a05')
    expect(settings.borderColor).toBe('#ffffff')
    expect(settings.borderWidthPx).toBe(2)
    expect(settings.cornerRadiusPx).toBe(32)
    expect(settings.iconOffsetXPx).toBe(-1080)
  })

  it('migrates legacy widthPx configs to the new full-width layout', () => {
    const settings = normalizeProgressBarSettings({ widthPx: 1728, marginPx: 48, heightPx: 80 })
    expect(settings.heightPx).toBe(80)
    expect(settings.marginPx).toBe(10)
    expect('widthPx' in settings).toBe(false)
  })

  it('migrates the old yellow default colors to the orange gradient default', () => {
    const legacy = normalizeProgressBarSettings({
      fillColor: '#F5C518',
      backgroundColor: '#05070A',
      heightPx: 72
    })
    expect(legacy.fillColor).toBe('#e8741c')
    expect(legacy.backgroundColor).toBe('#140a05')
    expect(legacy.heightPx).toBe(72)

    const custom = normalizeProgressBarSettings({
      fillColor: '#F5C518',
      backgroundColor: '#123456'
    })
    expect(custom.fillColor).toBe('#f5c518')
    expect(custom.backgroundColor).toBe('#123456')
  })
})

describe('progress bar segments', () => {
  it('normalizes the editable table, preserving row order and ids', () => {
    const segments = normalizeProgressBarSegments([
      { id: 'a', start: 0, end: 2.1234, text: '  开  场 ' },
      { start: 2, end: 2, text: 'invalid' },
      { id: 'a', start: 2, end: 3, text: '' },
      { id: 'bad id!', start: -1, end: 4, text: '负数' }
    ])
    expect(segments).toEqual([
      { id: 'a', start: 0, end: 2.123, text: '开 场' },
      { id: 'a-2', start: 2, end: 3, text: '分段 3' }
    ])
  })

  it('imports chapter markers as an initial editable table', () => {
    const segments = segmentsFromChapters(
      [marker('a', 2, '开场'), marker('b', 5, '正文')],
      10,
      '片头'
    )
    expect(segments.map((s) => [s.id, s.start, s.end, s.text])).toEqual([
      ['lead', 0, 2, '片头'],
      ['a', 2, 5, '开场'],
      ['b', 5, 10, '正文']
    ])
  })

  it('handles markers at 0, duplicates, out-of-range and no markers', () => {
    const segments = segmentsFromChapters(
      [
        marker('zero', 0, '开篇'),
        marker('dup', 3, '重复'),
        marker('b', 3, '正文'),
        marker('end', 10, '片尾'),
        marker('neg', -2, '负数')
      ],
      10,
      '片头'
    )
    expect(segments.map((s) => [s.start, s.end, s.text])).toEqual([
      [0, 3, '开篇'],
      [3, 10, '重复']
    ])
    expect(segmentsFromChapters([], 10, '片头')).toEqual([])
    expect(segmentsFromChapters([marker('a', 2, 'A')], 0, '片头')).toEqual([])
  })

  it('adds the next row from the maximum end to the end of the timeline', () => {
    expect(
      nextSegmentRange([segment('a', 0, 20, 'A'), segment('b', 2, 100, 'B')], 170)
    ).toEqual({ start: 100, end: 170 })
    expect(nextSegmentRange([], 170)).toEqual({ start: 0, end: 170 })
    expect(nextSegmentRange([segment('a', 0, 170, 'A')], 170)).toBeNull()
    expect(nextSegmentRange([segment('a', 0, 180, 'A')], 170)).toBeNull()
    expect(nextSegmentRange([segment('a', 0, 160, 'A')], 170)).toEqual({
      start: 160,
      end: 170
    })
    expect(nextSegmentRange([], 0)).toBeNull()
  })

  it('clamps segments to the timeline and sorts them for rendering', () => {
    const rendered = renderableSegments(
      [
        segment('late', 10, 20, '超长'),
        segment('early', 0, 5, '开头'),
        segment('negative', -2, 2, '负数'),
        segment('zero', 5, 5, '空段')
      ],
      12
    )
    expect(rendered.map((s) => [s.id, s.start, s.end])).toEqual([
      ['negative', 0, 2],
      ['early', 0, 5],
      ['late', 10, 12]
    ])
  })
})

describe('progressBarGeometry', () => {
  it('computes 1080p bottom geometry and forward fill', () => {
    const settings = defaultProgressBarSettings(true)
    const geometry = progressBarGeometry(settings, 1920, 1080, [], 10, 0.5)!
    expect(geometry.scale).toBe(1)
    expect(geometry.bar).toEqual({ x: 0, y: 1006, width: 1920, height: 64 })
    expect(geometry.fill).toEqual({ x: 0, y: 1006, width: 960, height: 64 })
    expect(geometry.fontPx).toBe(26)
    expect(geometry.radius).toBe(32)
    expect(geometry.borderWidth).toBe(2)
  })

  it('supports custom corner radius and border width', () => {
    const square = progressBarGeometry(
      normalizeProgressBarSettings({ cornerRadiusPx: 0, borderWidthPx: 0 }),
      1920,
      1080,
      [],
      10,
      0
    )!
    expect(square.radius).toBe(0)
    expect(square.borderWidth).toBe(0)

    const clamped = progressBarGeometry(
      normalizeProgressBarSettings({ cornerRadiusPx: 9999, borderWidthPx: 9999 }),
      1920,
      1080,
      [],
      10,
      0
    )!
    expect(clamped.radius).toBe(32)
    expect(clamped.borderWidth).toBe(31)
    expect(clamped.borderWidth).toBeLessThan(clamped.bar.height / 2)
  })

  it('scales to 720p and supports reverse/top/icon', () => {
    const settings = normalizeProgressBarSettings({
      ...defaultProgressBarSettings(true),
      position: 'top',
      reverse: true,
      showIcon: true,
      iconPath: 'C:/icon.png'
    })
    const geometry = progressBarGeometry(settings, 640, 360, [], 10, 0.5)!
    expect(geometry.scale).toBeCloseTo(1 / 3, 6)
    expect(geometry.bar).toEqual({ x: 0, y: 3, width: 640, height: 22 })
    expect(geometry.fill.x).toBe(640 - 320)
    expect(geometry.fill.width).toBe(320)
    expect(geometry.icon).not.toBeNull()
    expect(geometry.icon!.width).toBeGreaterThan(0)
  })

  it('places labels according to reverse direction and skips empty text', () => {
    const settings = defaultProgressBarSettings(true)
    const segments = [
      segment('lead', 0, 2.5, '片头'),
      segment('a', 2.5, 5, '前半'),
      segment('b', 5, 10, '后半')
    ]
    const forward = progressBarGeometry(settings, 1000, 1000, segments, 10, 0)!
    expect(forward.labels.map((l) => [Math.round(l.x), Math.round(l.width)])).toEqual([
      [0, 250],
      [250, 250],
      [500, 500]
    ])
    const reverse = progressBarGeometry(
      { ...settings, reverse: true },
      1000,
      1000,
      segments,
      10,
      0
    )!
    expect(reverse.labels.map((l) => [Math.round(l.x), Math.round(l.width)])).toEqual([
      [750, 250],
      [500, 250],
      [0, 500]
    ])
  })
})

describe('FFmpeg progress bar chains', () => {
  const settings = defaultProgressBarSettings(true)
  const segments = [
    segment('lead', 0, 4, '片头'),
    segment('a', 4, 10, '开场: 1, 100%')
  ]

  it('builds background, animated fill, separators and labels', () => {
    const chains = buildProgressBarChains({
      settings,
      segments,
      duration: 10,
      width: 1920,
      height: 1080,
      fontFile: 'C:\\Windows\\Fonts\\msyh.ttc'
    })
    expect(chains).toHaveLength(2)
    expect(chains[0]).toContain('nullsrc=s=1920x64:r=30:d=10')
    expect(chains[0]).toContain('geq=')
    expect(chains[0]).toContain("a='255*if(gte(Y,0)")
    expect(chains[0]).toContain('1920*min(max(T/10,0),1)')
    expect(chains[0]).toContain('42+(232-42)*')
    expect(chains[0].endsWith('[pbpill]')).toBe(true)
    expect(chains[1]).toContain('[concatv][pbpill]overlay=x=0:y=1006')
    expect(chains[1]).toContain('y=1020:w=2:h=36')
    expect(chains[1]).toContain('color=0xffffff:t=fill')
    expect(chains[1]).toContain("fontfile='C\\:/Windows/Fonts/msyh.ttc'")
    expect(chains[1]).toContain("text='开场\\: 1\\, 100%'")
    expect(chains[1]).toContain('expansion=none')
    expect(chains[1].endsWith('[outv]')).toBe(true)
  })

  it('adds icon scaling and a time-driven overlay', () => {
    const chains = buildProgressBarChains({
      settings: {
        ...settings,
        showIcon: true,
        iconPath: 'C:/icon.png',
        iconWidthPx: 40,
        iconHeightPx: 40
      },
      segments,
      duration: 10,
      width: 1920,
      height: 1080,
      fontFile: '/tmp/font.ttf',
      iconInputIndex: 2
    })
    expect(chains).toHaveLength(4)
    expect(chains[0].endsWith('[pbpill]')).toBe(true)
    expect(chains[1].endsWith('[pbbar]')).toBe(true)
    expect(chains[2]).toContain('[2:v]scale=w=40:h=40')
    expect(chains[3]).toContain("overlay=x='")
    expect(chains[3]).toContain('eval=frame:shortest=1[outv]')
  })

  it('supports reverse progress and skips drawtext without a font', () => {
    const reverse = buildProgressBarChains({
      settings: { ...settings, reverse: true },
      segments,
      duration: 10,
      width: 1920,
      height: 1080,
      fontFile: '/tmp/font.ttf'
    })
    expect(reverse[0]).toContain('gte(X,1920*(1-min(max(T/10,0),1)))')

    const noFont = buildProgressBarChains({
      settings,
      segments,
      duration: 10,
      width: 1920,
      height: 1080,
      fontFile: null
    })
    expect(noFont.join(';')).not.toContain('drawtext=')
  })

  it('escapes special characters and selects icon input args by extension', () => {
    expect(escapeDrawtext("a:b,c;d'[e]\\f%\n")).toBe("a\\:b\\,c\\;d\\'\\[e\\]\\\\f% ")
    expect(progressBarIconInputArgs('C:/a.gif')).toEqual(['-ignore_loop', '0', '-i', 'C:/a.gif'])
    expect(progressBarIconInputArgs('C:/a.mp4')).toEqual([
      '-stream_loop',
      '-1',
      '-i',
      'C:/a.mp4'
    ])
    expect(progressBarIconInputArgs('C:/a.png')).toEqual(['-loop', '1', '-i', 'C:/a.png'])
  })
})

describe('export plan with progress bar', () => {
  function clip(partial: Partial<Clip> & { id: string; start: number }): Clip {
    return {
      sourcePath: 'C:/media/a.mp4',
      sourceName: 'a.mp4',
      sourceDuration: 10,
      inPoint: 0,
      outPoint: 4,
      ...partial
    }
  }

  const media: MediaInfo[] = [
    {
      path: 'C:/media/a.mp4',
      name: 'a.mp4',
      duration: 10,
      width: 640,
      height: 360,
      fps: 30,
      hasAudio: true,
      videoCodec: 'h264',
      audioCodec: 'aac',
      sizeBytes: 1
    }
  ]
  const clips = [clip({ id: 'a', start: 0, outPoint: 5 })]

  it('keeps the existing filter graph when disabled', () => {
    const plan = buildExportPlan(clips, media, { width: 640, height: 360, fps: 30, quality: 'fast' })
    expect(plan.inputCount).toBe(1)
    expect(plan.filterGraph.endsWith('[outv][outa]')).toBe(true)
    expect(plan.filterGraph).not.toContain('drawbox')
  })

  it('burns the progress bar and adds icon input', () => {
    const plan = buildExportPlan(
      clips,
      media,
      { width: 640, height: 360, fps: 30, quality: 'fast' },
      {
        settings: {
          ...defaultProgressBarSettings(true),
          showIcon: true,
          iconPath: 'C:/icon.png',
          segments: [segment('m', 0, 2, '开场')]
        },
        fontFile: 'C:/font.ttf',
        iconFile: 'C:/icon.png'
      }
    )
    expect(plan.inputCount).toBe(2)
    expect(plan.inputArgs.slice(-4)).toEqual(['-loop', '1', '-i', 'C:/icon.png'])
    expect(plan.filterGraph).toContain('concat=n=1:v=1:a=1[concatv][outa]')
    expect(plan.filterGraph).toContain('nullsrc=')
    expect(plan.filterGraph).toContain('overlay=')
    expect(plan.filterGraph).toContain('[1:v]scale=')
    expect(plan.filterGraph).toContain('[outv]')
  })
})
