import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parseSilenceLog } from '../src/shared/silence'

describe('parseSilenceLog', () => {
  it('parses closed and trailing silence ranges and applies padding', () => {
    const stderr = [
      '[silencedetect @ 0000] silence_start: 1.2',
      '[silencedetect @ 0000] silence_end: 3.5 | silence_duration: 2.3',
      '[silencedetect @ 0000] silence_start: 8'
    ].join('\n')
    expect(parseSilenceLog(stderr, 10, { paddingSec: 0.1 })).toEqual([
      { start: 1.3, end: 3.4 },
      { start: 8.1, end: 9.9 }
    ])
  })

  it('drops ranges that become too short after padding', () => {
    const stderr = [
      'silence_start: 1',
      'silence_end: 1.2',
      'silence_start: 4',
      'silence_end: 5'
    ].join('\n')
    expect(parseSilenceLog(stderr, 10, { paddingSec: 0.1 })).toEqual([{ start: 4.1, end: 4.9 }])
  })

  it('returns empty for invalid durations and empty logs', () => {
    expect(parseSilenceLog('silence_start: 1', 0, { paddingSec: 0 })).toEqual([])
    expect(parseSilenceLog('', 10, { paddingSec: 0 })).toEqual([])
  })
})

function resolveTool(name: string): string | null {
  const result = spawnSync(name, ['-version'], { encoding: 'utf8' })
  return result.status === 0 ? name : null
}

const ffmpeg = resolveTool('ffmpeg')
const workDir = mkdtempSync(path.join(os.tmpdir(), 'videoclip-silence-test-'))

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

describe.skipIf(!ffmpeg)('ffmpeg silencedetect integration', () => {
  it('detects the silence intervals produced by the filter', () => {
    const source = path.join(workDir, 'tone-silence.wav')
    const generated = spawnSync(
      ffmpeg!,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        // 1 秒 440Hz 音 + 1 秒静音交替，持续 5 秒
        "aevalsrc=if(lt(mod(t\\,2)\\,1)\\,0.4*sin(2*PI*440*t)\\,0):s=16000:d=5",
        '-c:a',
        'pcm_s16le',
        source
      ],
      { encoding: 'utf8' }
    )
    expect(generated.status, generated.stderr).toBe(0)

    const detected = spawnSync(
      ffmpeg!,
      [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'info',
        '-i',
        source,
        '-vn',
        '-af',
        'silencedetect=noise=-35dB:d=0.35',
        '-f',
        'null',
        '-'
      ],
      { encoding: 'utf8' }
    )
    expect(detected.status, detected.stderr).toBe(0)
    const ranges = parseSilenceLog(detected.stderr, 5, { paddingSec: 0.12 })
    expect(ranges.length).toBeGreaterThanOrEqual(2)
    for (const range of ranges) {
      expect(range.end).toBeGreaterThan(range.start)
      expect(range.start).toBeGreaterThanOrEqual(0)
      expect(range.end).toBeLessThanOrEqual(5)
    }
    expect(ranges[0].start).toBeGreaterThan(1)
    expect(ranges[0].start).toBeLessThan(1.5)
  })
})
