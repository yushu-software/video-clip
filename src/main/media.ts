import { app, dialog, shell, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getFfmpeg, runProcess, runProcessBuffer, tailLines } from './ffmpeg'
import { registerMediaPaths } from './protocol'
import type { ImportMediaResult, MediaInfo } from '../shared/types'

interface FfprobeStream {
  codec_type?: string
  codec_name?: string
  width?: number
  height?: number
  avg_frame_rate?: string
  r_frame_rate?: string
  duration?: string
  disposition?: { attached_pic?: number }
}

interface FfprobeFormat {
  duration?: string
  size?: string
}

interface FfprobeResult {
  streams?: FfprobeStream[]
  format?: FfprobeFormat
}

const VIDEO_EXTENSIONS = [
  'mp4',
  'm4v',
  'mov',
  'mkv',
  'webm',
  'avi',
  'wmv',
  'mpg',
  'mpeg',
  'ts',
  'mts',
  'm2ts'
]

function parseFrameRate(value: string | undefined): number {
  if (!value) return 0
  const [numRaw, denRaw] = value.split('/')
  const num = parseFloat(numRaw)
  const den = denRaw ? parseFloat(denRaw) : 1
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 0
  return num / den
}

function parseSeconds(value: string | undefined): number {
  if (!value) return 0
  const parsed = parseFloat(value)
  return Number.isFinite(parsed) ? parsed : 0
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

export async function probeMedia(filePath: string): Promise<MediaInfo> {
  const ffmpeg = await getFfmpeg()
  const stat = await fs.stat(filePath)
  if (!stat.isFile()) throw new Error('不是文件')

  const result = await runProcess(
    ffmpeg.ffprobe,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeoutMs: 30_000 }
  )
  if (result.code !== 0) {
    throw new Error(result.timedOut ? '媒体探测超时' : tailLines(result.stderr, 2) || 'ffprobe 执行失败')
  }

  let parsed: FfprobeResult
  try {
    parsed = JSON.parse(result.stdout) as FfprobeResult
  } catch {
    throw new Error('无法解析 ffprobe 输出')
  }

  const streams = parsed.streams ?? []
  const video = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
  if (!video) throw new Error('未找到视频流')
  if (!video.width || !video.height) throw new Error('无法读取视频分辨率')

  const audio = streams.find((s) => s.codec_type === 'audio')
  let duration = parseSeconds(parsed.format?.duration)
  if (duration <= 0) duration = parseSeconds(video.duration)
  if (duration <= 0) {
    for (const stream of streams) duration = Math.max(duration, parseSeconds(stream.duration))
  }
  if (duration <= 0) throw new Error('无法读取媒体时长')

  let fps = parseFrameRate(video.avg_frame_rate)
  if (fps <= 0) fps = parseFrameRate(video.r_frame_rate)
  if (fps <= 0) fps = 30

  registerMediaPaths([filePath])

  return {
    path: path.resolve(filePath),
    name: path.basename(filePath),
    duration: Math.round(duration * 1000) / 1000,
    width: Math.round(video.width),
    height: Math.round(video.height),
    fps: Math.round(fps * 1000) / 1000,
    hasAudio: Boolean(audio),
    videoCodec: video.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    sizeBytes: stat.size
  }
}

export async function importMediaPaths(paths: string[]): Promise<ImportMediaResult> {
  const unique = Array.from(
    new Set(
      paths
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => path.resolve(p))
    )
  )
  registerMediaPaths(unique)

  // 并发探测，但结果按用户选择顺序返回（片段追加顺序必须稳定）
  const results = await mapLimit(unique, 3, async (filePath) => {
    try {
      return { ok: true as const, media: await probeMedia(filePath) }
    } catch (error) {
      return {
        ok: false as const,
        error: { path: filePath, error: error instanceof Error ? error.message : String(error) }
      }
    }
  })

  const media: MediaInfo[] = []
  const errors: { path: string; error: string }[] = []
  for (const result of results) {
    if (result.ok) media.push(result.media)
    else errors.push(result.error)
  }
  return { canceled: false, media, errors }
}

export async function importMediaDialog(win: BrowserWindow | null): Promise<ImportMediaResult> {
  const options: Electron.OpenDialogOptions = {
    title: '导入媒体',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '视频文件', extensions: VIDEO_EXTENSIONS },
      { name: '所有文件', extensions: ['*'] }
    ]
  }
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true, media: [], errors: [] }
  }
  return importMediaPaths(result.filePaths)
}

const thumbnailMemory = new Map<string, string>()
const THUMBNAIL_MEMORY_LIMIT = 240

let thumbnailDirPromise: Promise<string> | null = null
function thumbnailDir(): Promise<string> {
  if (!thumbnailDirPromise) {
    const dir = path.join(app.getPath('userData'), 'cache', 'thumbnails')
    thumbnailDirPromise = fs.mkdir(dir, { recursive: true }).then(() => dir)
  }
  return thumbnailDirPromise
}

export async function getThumbnail(filePath: string, time: number): Promise<string | null> {
  try {
    const stat = await fs.stat(filePath)
    const bucket = Math.max(0, Math.round((time || 0) * 10) / 10)
    const hash = createHash('sha1')
      .update(`${path.resolve(filePath).toLowerCase()}|${stat.size}|${stat.mtimeMs}|${bucket}`)
      .digest('hex')
    const memoryKey = `${hash}`
    const cached = thumbnailMemory.get(memoryKey)
    if (cached) return cached

    const dir = await thumbnailDir()
    const file = path.join(dir, `${hash}.jpg`)

    let buffer: Buffer
    try {
      buffer = await fs.readFile(file)
    } catch {
      const ffmpeg = await getFfmpeg()
      const result = await runProcessBuffer(
        ffmpeg.ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          bucket.toFixed(3),
          '-i',
          filePath,
          '-frames:v',
          '1',
          '-vf',
          'scale=320:-2',
          '-f',
          'image2',
          '-c:v',
          'mjpeg',
          '-q:v',
          '4',
          'pipe:1'
        ],
        { timeoutMs: 20_000 }
      )
      if (result.code !== 0 || result.stdout.length === 0) return null
      buffer = result.stdout
      await fs.writeFile(file, buffer).catch(() => undefined)
    }

    const dataUrl = `data:image/jpeg;base64,${buffer.toString('base64')}`
    if (thumbnailMemory.size >= THUMBNAIL_MEMORY_LIMIT) {
      const first = thumbnailMemory.keys().next().value
      if (first) thumbnailMemory.delete(first)
    }
    thumbnailMemory.set(memoryKey, dataUrl)
    return dataUrl
  } catch {
    return null
  }
}

export async function checkMissing(paths: string[]): Promise<string[]> {
  const unique = Array.from(new Set(paths.filter((p) => typeof p === 'string' && p)))
  const missing: string[] = []
  await mapLimit(unique, 8, async (filePath) => {
    try {
      await fs.access(filePath)
    } catch {
      missing.push(filePath)
    }
  })
  return missing
}

export function revealInFolder(filePath: string): void {
  if (typeof filePath === 'string' && filePath) shell.showItemInFolder(filePath)
}
