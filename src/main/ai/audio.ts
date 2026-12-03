import { app } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getFfmpeg, runProcess, tailLines } from '../ffmpeg'

/** 提取为 16 kHz 单声道 PCM WAV（Whisper / CosyVoice 的输入格式）。 */
export async function extractMonoWav(
  sourcePath: string,
  outputPath: string,
  options: { sampleRate?: number; maxSeconds?: number; timeoutMs?: number } = {}
): Promise<void> {
  await fs.access(sourcePath)
  const sampleRate = options.sampleRate ?? 16000
  const ffmpeg = await getFfmpeg()
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    '-i',
    sourcePath,
    '-vn',
    '-ac',
    '1',
    '-ar',
    String(sampleRate),
    '-c:a',
    'pcm_s16le'
  ]
  if (options.maxSeconds && options.maxSeconds > 0) {
    args.push('-t', options.maxSeconds.toFixed(3))
  }
  args.push(outputPath)

  const result = await runProcess(ffmpeg.ffmpeg, args, {
    timeoutMs: options.timeoutMs ?? 30 * 60 * 1000
  })
  if (result.code !== 0) {
    throw new Error(
      result.timedOut
        ? '音频提取超时'
        : `无法提取音频轨：${tailLines(result.stderr, 3, 600) || `FFmpeg 退出码 ${result.code}`}`
    )
  }
}

export async function createTempDir(prefix: string): Promise<string> {
  const dir = path.join(app.getPath('temp'), 'videoclip-ai', `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`)
  await fs.mkdir(dir, { recursive: true })
  return dir
}

export async function removeDir(dir: string | null): Promise<void> {
  if (!dir) return
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
}

export function aiCacheDir(...parts: string[]): string {
  return path.join(app.getPath('userData'), 'cache', 'ai', ...parts)
}
