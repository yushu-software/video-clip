import { app } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getFfmpeg, runProcess, tailLines } from './ffmpeg'
import type { EncoderDescriptor, EncoderId, EncoderReport } from '../shared/types'

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface EncoderCacheFile {
  key: string
  probedAtMs: number
  report: EncoderReport
}

const HW_ENCODERS: { id: EncoderId; label: string }[] = [
  { id: 'h264_nvenc', label: 'NVIDIA NVENC' },
  { id: 'h264_qsv', label: 'Intel Quick Sync' },
  { id: 'h264_amf', label: 'AMD AMF' }
]

let memoryReport: EncoderReport | null = null
let inflight: Promise<EncoderReport> | null = null

function cachePath(): string {
  return path.join(app.getPath('userData'), 'encoder-cache.json')
}

async function readCache(): Promise<EncoderCacheFile | null> {
  try {
    const raw = await fs.readFile(cachePath(), 'utf8')
    const parsed = JSON.parse(raw) as EncoderCacheFile
    if (!parsed || typeof parsed.key !== 'string' || !parsed.report) return null
    return parsed
  } catch {
    return null
  }
}

async function writeCache(report: EncoderReport, key: string): Promise<void> {
  try {
    await fs.mkdir(path.dirname(cachePath()), { recursive: true })
    const data: EncoderCacheFile = { key, probedAtMs: Date.now(), report }
    await fs.writeFile(cachePath(), JSON.stringify(data, null, 2), 'utf8')
  } catch {
    /* 缓存失败不影响导出 */
  }
}

async function testEncoder(bin: string, encoder: EncoderId): Promise<{ ok: boolean; error?: string }> {
  const result = await runProcess(
    bin,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=256x256:d=0.2',
      '-frames:v',
      '1',
      '-c:v',
      encoder,
      '-f',
      'null',
      '-'
    ],
    { timeoutMs: 20_000 }
  )
  if (result.code === 0) return { ok: true }
  const reason = result.timedOut
    ? '编码器初始化超时'
    : tailLines(result.stderr, 3, 300) || `退出码 ${result.code}`
  return { ok: false, error: reason }
}

async function probeAll(force: boolean): Promise<EncoderReport> {
  const ffmpeg = await getFfmpeg(force)
  const key = `${ffmpeg.ffmpeg}|${ffmpeg.version}`

  if (!force) {
    const cache = await readCache()
    if (cache && cache.key === key && Date.now() - cache.probedAtMs < CACHE_TTL_MS) {
      const report: EncoderReport = { ...cache.report, cached: true }
      memoryReport = report
      return report
    }
  }

  const encoders: EncoderDescriptor[] = []

  for (const item of HW_ENCODERS) {
    const result = await testEncoder(ffmpeg.ffmpeg, item.id)
    encoders.push({
      id: item.id,
      label: item.label,
      hardware: true,
      available: result.ok,
      error: result.error
    })
  }

  const cpuResult = await testEncoder(ffmpeg.ffmpeg, 'libx264')
  encoders.push({
    id: 'libx264',
    label: '软件 H.264 (libx264)',
    hardware: false,
    available: cpuResult.ok,
    error: cpuResult.error
  })

  const preferred = encoders.find((e) => e.hardware && e.available)?.id ?? 'libx264'
  const report: EncoderReport = {
    ffmpegPath: ffmpeg.ffmpeg,
    ffmpegVersion: ffmpeg.version,
    encoders,
    preferred,
    probedAt: new Date().toISOString(),
    cached: false
  }
  memoryReport = report
  await writeCache(report, key)
  return report
}

export function getEncoderReport(force = false): Promise<EncoderReport> {
  if (!force && memoryReport) return Promise.resolve(memoryReport)
  if (inflight) return inflight
  inflight = probeAll(force)
    .catch((error) => {
      throw error
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export function labelForEncoder(id: EncoderId): string {
  if (id === 'libx264') return '软件 H.264 (libx264)'
  return HW_ENCODERS.find((e) => e.id === id)?.label ?? id
}
