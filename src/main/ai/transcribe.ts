import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { probeMedia } from '../media'
import {
  normalizeTranscript,
  type AiProgressEvent,
  type TranscriptionRequest,
  type TranscriptionResult,
  type Transcript
} from '../../shared/ai'
import { aiCacheDir, createTempDir, extractMonoWav, removeDir } from './audio'
import { PythonBridge } from './python'

type ProgressFn = (event: AiProgressEvent) => void

function cacheKey(
  mediaPath: string,
  stat: { size: number; mtimeMs: number },
  model: string,
  language: string,
  maxSeconds: number | null
): string {
  return createHash('sha1')
    .update(
      `${path.resolve(mediaPath).toLowerCase()}|${stat.size}|${stat.mtimeMs}|${model}|${language}|${maxSeconds ?? 'full'}|fw1`
    )
    .digest('hex')
}

async function readCache(file: string, mediaPath: string): Promise<Transcript | null> {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as unknown
    const transcript = normalizeTranscript(raw)
    if (!transcript) return null
    if (path.resolve(transcript.mediaPath).toLowerCase() !== path.resolve(mediaPath).toLowerCase()) {
      return null
    }
    return transcript
  } catch {
    return null
  }
}

/**
 * faster-whisper 转录服务：
 * - 音频先由 FFmpeg 提取为 16k 单声道 WAV，避免 Python 依赖视频解码
 * - Python worker 常驻并缓存模型；JSON 行协议上报进度
 * - 结果按 素材路径 + 大小 + mtime + 模型 + 语言 缓存
 */
export class TranscriptionService {
  private readonly bridge = new PythonBridge('whisper_worker.py', 'Whisper')
  private readonly progress: ProgressFn
  private activeRequestId: string | null = null

  constructor(progress: ProgressFn) {
    this.progress = progress
  }

  async transcribe(request: TranscriptionRequest): Promise<TranscriptionResult> {
    if (!request || typeof request.requestId !== 'string' || !request.requestId) {
      throw new Error('转录请求缺少 requestId')
    }
    const mediaPath = path.resolve(String(request.mediaPath || ''))
    if (!request.mediaPath) throw new Error('转录请求缺少素材路径')
    const model = request.model || 'small'
    const language = request.language || 'auto'
    const requestId = request.requestId
    const maxSeconds =
      typeof request.maxSeconds === 'number' &&
      Number.isFinite(request.maxSeconds) &&
      request.maxSeconds > 0
        ? request.maxSeconds
        : null

    this.emit(requestId, 'preparing', 1, '读取素材信息…')
    const stat = await fs.stat(mediaPath).catch(() => null)
    if (!stat?.isFile()) throw new Error('素材文件不存在或无法访问')
    const info = await probeMedia(mediaPath)
    if (!info.hasAudio) throw new Error('该素材没有音频轨道，无法转录')

    const dir = aiCacheDir('transcripts')
    await fs.mkdir(dir, { recursive: true })
    const cacheFile = path.join(
      dir,
      `${cacheKey(mediaPath, stat, model, language, maxSeconds)}.json`
    )
    if (!request.force) {
      const cached = await readCache(cacheFile, mediaPath)
      if (cached) {
        this.emit(requestId, 'done', 100, '使用本地缓存')
        return { transcript: cached, cached: true }
      }
    }

    this.activeRequestId = requestId
    let tempDir: string | null = null
    try {
      tempDir = await createTempDir('whisper')
      const audioPath = path.join(tempDir, 'audio.wav')
      this.emit(requestId, 'preparing', 3, '提取音频轨…')
      await extractMonoWav(mediaPath, audioPath, {
        sampleRate: 16000,
        maxSeconds: maxSeconds ?? undefined
      })

      this.emit(requestId, 'loading', 8, `加载 Whisper 模型 ${model}…`)
      const raw = await this.bridge.request<unknown>(
        requestId,
        'transcribe',
        {
          audioPath,
          model,
          language,
          vadFilter: true
        },
        (message) => {
          const percent = Number(message.percent)
          const stage = message.stage === 'loading' ? 'loading' : 'transcribing'
          this.emit(
            requestId,
            stage,
            Number.isFinite(percent) ? 8 + Math.min(90, percent) * 0.9 : 20,
            message.message
          )
        }
      )

      const transcript = normalizeTranscript({
        ...(raw && typeof raw === 'object' ? raw : {}),
        mediaPath,
        mediaName: info.name,
        model,
        createdAt: new Date().toISOString()
      })
      if (!transcript) throw new Error('转录结果为空或格式无效')

      await fs
        .writeFile(cacheFile, JSON.stringify(transcript), 'utf8')
        .catch(() => undefined)
      this.emit(requestId, 'done', 100, '转录完成')
      return { transcript, cached: false }
    } finally {
      if (this.activeRequestId === requestId) this.activeRequestId = null
      await removeDir(tempDir)
    }
  }

  cancel(requestId: string): void {
    if (this.activeRequestId === requestId) this.bridge.interrupt()
  }

  dispose(): void {
    this.bridge.dispose()
  }

  private emit(
    requestId: string,
    stage: AiProgressEvent['stage'],
    percent: number,
    message?: string
  ): void {
    this.progress({
      requestId,
      stage,
      percent: Math.max(0, Math.min(100, percent)),
      message
    })
  }
}
