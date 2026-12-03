import { describe, expect, it } from 'vitest'
import type { ChapterMarker, Clip, MediaInfo } from '../src/shared/types'
import {
  buildChapterMetadata,
  buildEncoderArgs,
  buildExportPlan,
  buildFfmpegArgs
} from '../src/shared/exportPlan'

const options = { width: 1920, height: 1080, fps: 30, quality: 'balanced' as const }

function clip(id: string, start: number, inPoint: number, outPoint: number, path: string): Clip {
  return {
    id,
    sourcePath: path,
    sourceName: path.split('/').pop() ?? path,
    sourceDuration: 20,
    inPoint,
    outPoint,
    start
  }
}

function media(path: string, hasAudio: boolean): MediaInfo {
  return {
    path,
    name: path.split('/').pop() ?? path,
    duration: 20,
    width: 1280,
    height: 720,
    fps: 30,
    hasAudio,
    videoCodec: 'h264',
    audioCodec: hasAudio ? 'aac' : null,
    sizeBytes: 1024
  }
}

const A = 'C:/media/a.mp4'
const B = 'C:/media/b.mp4'

describe('buildExportPlan', () => {
  it('builds inputs, gap fill, silent audio and concat graph', () => {
    const clips = [clip('c1', 0, 1, 5, A), clip('c2', 6, 0, 3, B)]
    const plan = buildExportPlan(clips, [media(A, true), media(B, false)], options)

    expect(plan.duration).toBe(9)
    expect(plan.segments.map((s) => [s.kind, s.start, s.duration])).toEqual([
      ['clip', 0, 4],
      ['gap', 4, 2],
      ['clip', 6, 3]
    ])
    expect(plan.inputArgs).toEqual([
      '-ss', '1', '-t', '4', '-i', A,
      '-ss', '0', '-t', '3', '-i', B
    ])
    expect(plan.inputCount).toBe(2)
    expect(plan.missingAudioInfo).toEqual([])

    const graph = plan.filterGraph
    expect(graph).toContain('[0:v]setpts=PTS-STARTPTS')
    expect(graph).toContain('scale=w=1920:h=1080:force_original_aspect_ratio=decrease:force_divisible_by=2')
    expect(graph).toContain('pad=w=1920:h=1080:x=(ow-iw)/2:y=(oh-ih)/2:color=black')
    expect(graph).toContain('fps=30,format=yuv420p[v0]')
    expect(graph).toContain('apad=whole_dur=4')
    expect(graph).toContain('color=c=black:s=1920x1080:r=30:d=2,format=yuv420p,setsar=1[v1]')
    expect(graph).toContain('anullsrc=channel_layout=stereo:sample_rate=48000')
    expect(graph).toContain('[0:a]')
    expect(graph).not.toContain('[1:a]')
    expect(graph).toContain('[v0][a0][v1][a1][v2][a2]concat=n=3:v=1:a=1[outv][outa]')
  })

  it('adds a leading gap when the first clip starts late', () => {
    const clips = [clip('c1', 2, 0, 3, A)]
    const plan = buildExportPlan(clips, [media(A, true)], options)
    expect(plan.segments.map((s) => [s.kind, s.start, s.duration])).toEqual([
      ['gap', 0, 2],
      ['clip', 2, 3]
    ])
    expect(plan.duration).toBe(5)
  })

  it('reports clips whose media info is unknown and assumes audio', () => {
    const clips = [clip('c1', 0, 0, 3, A)]
    const plan = buildExportPlan(clips, [], options)
    expect(plan.missingAudioInfo).toEqual([A])
    expect(plan.segments[0].hasAudio).toBe(true)
  })

  it('returns an empty plan for no clips', () => {
    const plan = buildExportPlan([], [], options)
    expect(plan.segments).toEqual([])
    expect(plan.duration).toBe(0)
    expect(plan.filterGraph).toBe('')
  })

  it('rounds odd output dimensions to even numbers', () => {
    const plan = buildExportPlan([clip('c1', 0, 0, 3, A)], [media(A, true)], {
      ...options,
      width: 1921,
      height: 1081
    })
    expect(plan.filterGraph).toContain('scale=w=1922:h=1082')
    expect(plan.filterGraph).toContain('pad=w=1922:h=1082')
  })
})

describe('buildFfmpegArgs', () => {
  it('maps streams, applies encoder args and progress output', () => {
    const plan = buildExportPlan([clip('c1', 0, 0, 3, A)], [media(A, true)], options)
    const args = buildFfmpegArgs(plan, {
      outputPath: 'C:/out.mp4',
      encoder: 'libx264',
      quality: 'balanced',
      title: '测试项目'
    })
    expect(args).toContain('-filter_complex')
    expect(args.slice(args.indexOf('-map'))).toEqual(
      expect.arrayContaining(['-map', '[outv]', '-map', '[outa]'])
    )
    expect(args).toContain('libx264')
    expect(args).toContain('-crf')
    expect(args).toContain('21')
    expect(args).toContain('title=测试项目')
    expect(args.slice(-5)).toEqual(['-progress', 'pipe:1', '-nostats', '-y', 'C:/out.mp4'])
  })

  it('adds the ffmetadata input and chapter mapping', () => {
    const plan = buildExportPlan([clip('c1', 0, 0, 3, A)], [media(A, true)], options)
    const args = buildFfmpegArgs(plan, {
      outputPath: 'C:/out.mp4',
      encoder: 'libx264',
      quality: 'high',
      chapterFile: 'C:/tmp/chapters.txt'
    })
    expect(args).toContain('-f')
    expect(args).toContain('ffmetadata')
    expect(args).toContain('C:/tmp/chapters.txt')
    expect(args).toContain('-map_chapters')
    expect(args[args.indexOf('-map_chapters') + 1]).toBe('1')
  })
})

describe('buildEncoderArgs', () => {
  it('maps quality presets per encoder', () => {
    expect(buildEncoderArgs('libx264', 'high')).toEqual(['-c:v', 'libx264', '-preset', 'slow', '-crf', '18'])
    expect(buildEncoderArgs('libx264', 'fast')).toEqual(['-c:v', 'libx264', '-preset', 'fast', '-crf', '23'])
    expect(buildEncoderArgs('h264_nvenc', 'balanced')).toContain('-cq')
    expect(buildEncoderArgs('h264_qsv', 'balanced')).toContain('-global_quality')
    expect(buildEncoderArgs('h264_amf', 'fast')).toContain('-qp_i')
  })
})

describe('buildChapterMetadata', () => {
  const markers: ChapterMarker[] = [
    { id: 'm1', time: 0, title: '开场', color: '#111111' },
    { id: 'm2', time: 2.5, title: 'a=b;c#d\\e', color: '#222222' }
  ]

  it('writes chapters with a 1/1000 timebase', () => {
    const result = buildChapterMetadata(markers, 8)
    expect(result).toContain(';FFMETADATA1')
    expect(result).toContain('TIMEBASE=1/1000')
    expect(result).toContain('START=0\nEND=2500')
    expect(result).toContain('START=2500\nEND=8000')
    expect(result).toContain('title=开场')
  })

  it('adds a 片头 chapter when the first marker is not at zero', () => {
    const result = buildChapterMetadata(
      [
        { id: 'm1', time: 2.5, title: '第一章', color: '#111111' },
        { id: 'm2', time: 6, title: '第二章', color: '#222222' }
      ],
      9
    )
    const chapters = result!.split('[CHAPTER]').slice(1)
    expect(chapters).toHaveLength(3)
    expect(chapters[0]).toContain('START=0\nEND=2500\ntitle=片头')
    expect(chapters[1]).toContain('START=2500\nEND=6000\ntitle=第一章')
    expect(chapters[2]).toContain('START=6000\nEND=9000\ntitle=第二章')
  })

  it('escapes ffmetadata special characters and flattens newlines', () => {
    const result = buildChapterMetadata(
      [{ id: 'm', time: 0, title: 'line1\nline2 = x;y#z\\w', color: '#111111' }],
      5
    )
    expect(result).toContain('title=line1 line2 \\= x\\;y\\#z\\\\w')
  })

  it('returns null when there is nothing to write', () => {
    expect(buildChapterMetadata([], 10)).toBeNull()
    expect(buildChapterMetadata(markers, 0)).toBeNull()
    expect(buildChapterMetadata([markerAt(20)], 10)).toBeNull()
  })
})

function markerAt(time: number): ChapterMarker {
  return { id: `m-${time}`, time, title: 'Late', color: '#111111' }
}
