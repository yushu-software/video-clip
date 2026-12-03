import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ChapterMarker, Clip, MediaInfo } from '../src/shared/types'
import {
  buildChapterMetadata,
  buildExportPlan,
  buildFfmpegArgs
} from '../src/shared/exportPlan'

function resolveTool(name: string): string | null {
  const result = spawnSync(name, ['-version'], { encoding: 'utf8' })
  return result.status === 0 ? name : null
}

const ffmpeg = resolveTool('ffmpeg')
const ffprobe = resolveTool('ffprobe')
const workDir = mkdtempSync(path.join(os.tmpdir(), 'videoclip-export-test-'))

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

function makeClip(
  id: string,
  sourcePath: string,
  sourceDuration: number,
  start: number,
  inPoint: number,
  outPoint: number
): Clip {
  return {
    id,
    sourcePath,
    sourceName: path.basename(sourcePath),
    sourceDuration,
    inPoint,
    outPoint,
    start
  }
}

function makeMedia(sourcePath: string, duration: number, hasAudio: boolean): MediaInfo {
  return {
    path: sourcePath,
    name: path.basename(sourcePath),
    duration,
    width: 320,
    height: 180,
    fps: 30,
    hasAudio,
    videoCodec: 'h264',
    audioCodec: hasAudio ? 'aac' : null,
    sizeBytes: 1
  }
}

describe.skipIf(!ffmpeg || !ffprobe)('ffmpeg export integration', () => {
  it(
    'renders clips, gaps, silent audio and chapter metadata into a playable MP4',
    () => {
      const withAudio = path.join(workDir, 'with-audio.mp4')
      const silent = path.join(workDir, 'silent.mp4')
      const output = path.join(workDir, 'out.mp4')
      const chapterFile = path.join(workDir, 'chapters.txt')

      const generate = (target: string, filter: string, audio: boolean): void => {
        const args = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-f',
          'lavfi',
          '-i',
          filter
        ]
        if (audio) {
          args.push('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3')
        }
        args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p')
        if (audio) args.push('-c:a', 'aac', '-shortest')
        args.push(target)
        const result = spawnSync(ffmpeg!, args, { encoding: 'utf8' })
        expect(result.status, result.stderr).toBe(0)
      }

      generate(withAudio, 'testsrc2=size=320x180:rate=30:duration=3', true)
      generate(silent, 'smptebars=size=320x180:rate=30:duration=2', false)

      const clips = [
        makeClip('c1', withAudio, 3, 0, 0.5, 2.5),
        makeClip('c2', silent, 2, 3, 0, 2)
      ]
      const media = [makeMedia(withAudio, 3, true), makeMedia(silent, 2, false)]
      const plan = buildExportPlan(clips, media, { width: 320, height: 180, fps: 30, quality: 'fast' })
      expect(plan.duration).toBe(5)

      const markers: ChapterMarker[] = [
        { id: 'm1', time: 0, title: '开场 = 1', color: '#111111' },
        { id: 'm2', time: 3, title: '无音轨片段;测试', color: '#222222' }
      ]
      const metadata = buildChapterMetadata(markers, plan.duration)
      expect(metadata).toBeTruthy()
      writeFileSync(chapterFile, metadata!, 'utf8')

      const args = buildFfmpegArgs(plan, {
        outputPath: output,
        encoder: 'libx264',
        quality: 'fast',
        chapterFile,
        title: '集成测试'
      })
      const result = spawnSync(ffmpeg!, args, { encoding: 'utf8', timeout: 120_000 })
      expect(result.status, result.stderr).toBe(0)
      expect(statSync(output).size).toBeGreaterThan(1000)

      const probe = spawnSync(
        ffprobe!,
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          '-show_chapters',
          output
        ],
        { encoding: 'utf8' }
      )
      expect(probe.status, probe.stderr).toBe(0)
      const info = JSON.parse(probe.stdout) as {
        format: { duration: string; tags?: Record<string, string> }
        streams: { codec_type: string; codec_name: string }[]
        chapters: { start_time: string; end_time: string; tags: { title: string } }[]
      }

      const video = info.streams.find((s) => s.codec_type === 'video')
      const audio = info.streams.find((s) => s.codec_type === 'audio')
      expect(video?.codec_name).toBe('h264')
      expect(audio?.codec_name).toBe('aac')
      expect(parseFloat(info.format.duration)).toBeCloseTo(5, 1)
      expect(info.format.tags?.title).toBe('集成测试')
      expect(info.chapters).toHaveLength(2)
      expect(info.chapters[0].tags.title).toBe('开场 = 1')
      expect(info.chapters[1].tags.title).toBe('无音轨片段;测试')
      expect(parseFloat(info.chapters[1].start_time)).toBeCloseTo(3, 1)
    },
    120_000
  )

  it('the generated filmstrip-free output has no video stream gaps at the seam', () => {
    // 额外的回归保障：验证 filter_complex 在无空隙、纯拼接时能生成帧连续的视频
    const clipFile = path.join(workDir, 'seam.mp4')
    const output = path.join(workDir, 'seam-out.mp4')
    const result = spawnSync(
      ffmpeg!,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=160x90:rate=30:duration=2',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        clipFile
      ],
      { encoding: 'utf8' }
    )
    expect(result.status, result.stderr).toBe(0)

    const clips = [
      makeClip('a', clipFile, 2, 0, 0, 1),
      makeClip('b', clipFile, 2, 1, 1, 2)
    ]
    const plan = buildExportPlan(clips, [makeMedia(clipFile, 2, false)], {
      width: 160,
      height: 90,
      fps: 30,
      quality: 'fast'
    })
    const args = buildFfmpegArgs(plan, {
      outputPath: output,
      encoder: 'libx264',
      quality: 'fast'
    })
    const render = spawnSync(ffmpeg!, args, { encoding: 'utf8', timeout: 120_000 })
    expect(render.status, render.stderr).toBe(0)

    const probe = spawnSync(
      ffprobe!,
      ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', output],
      { encoding: 'utf8' }
    )
    expect(probe.status, probe.stderr).toBe(0)
    const frames = parseInt(probe.stdout.trim(), 10)
    expect(frames).toBeGreaterThanOrEqual(58)
    expect(frames).toBeLessThanOrEqual(62)
    expect(readFileSync(output).length).toBeGreaterThan(1000)
  })
})
