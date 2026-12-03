import { app, dialog } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AiProgressEvent, TtsRequest, TtsResult } from '../../shared/ai'
import { registerMediaPaths } from '../protocol'
import { aiCacheDir, createTempDir, extractMonoWav, removeDir } from './audio'
import { PythonBridge } from './python'
import { detectCosyVoiceModelDir } from './store'

type ProgressFn = (event: AiProgressEvent) => void

function ttsDir(): string {
  return aiCacheDir('tts')
}

/**
 * CosyVoice TTS 子进程服务。
 *
 * 参考音频先由 FFmpeg 提取为 16 kHz 单声道 WAV（取前 30 秒，
 * CosyVoice 官方建议 3–30 秒），再交给 Python worker 做零样本克隆。
 */
export class TtsService {
  private readonly bridge = new PythonBridge('tts_worker.py', 'CosyVoice')
  private readonly progress: ProgressFn

  constructor(progress: ProgressFn) {
    this.progress = progress
  }

  async generate(request: TtsRequest): Promise<TtsResult> {
    const requestId = String(request?.requestId ?? '')
    if (!requestId) throw new Error('TTS 请求缺少 requestId')
    if (!/^[\w-]{1,128}$/.test(requestId)) throw new Error('TTS 请求 id 格式无效')
    const text = String(request.text ?? '').trim()
    if (!text) throw new Error('请输入要合成的文字')
    if (text.length > 5000) throw new Error('合成文字过长，请控制在 5000 字以内')
    const referenceText = String(request.referenceText ?? '').trim()
    if (!referenceText) throw new Error('请填写参考音频对应的文字（零样本克隆需要）')
    if (referenceText.length > 2000) throw new Error('参考文本过长，请控制在 2000 字以内')
    const referenceAudioPath = path.resolve(String(request.referenceAudioPath ?? ''))
    if (!request.referenceAudioPath) throw new Error('请选择参考音频')
    await fs.access(referenceAudioPath).catch(() => {
      throw new Error('参考音频文件不存在')
    })

    const modelDir =
      (typeof request.modelDir === 'string' && request.modelDir.trim()) ||
      detectCosyVoiceModelDir()
    if (!modelDir) {
      throw new Error(
        '未找到 CosyVoice 模型目录。请下载 CosyVoice2-0.5B，在“声音克隆”面板填写模型目录，' +
          '或设置环境变量 COSYVOICE_MODEL_DIR 后重启应用。'
      )
    }

    const dir = ttsDir()
    await fs.mkdir(dir, { recursive: true })
    // 文件名由主进程生成，避免请求 id 被用于路径穿越
    const outputPath = path.join(dir, `tts-${crypto.randomUUID()}.wav`)

    this.emit(requestId, 'preparing', 2, '准备参考音频…')
    let tempDir: string | null = null
    try {
      tempDir = await createTempDir('tts-ref')
      const promptWav = path.join(tempDir, 'prompt.wav')
      this.emit(requestId, 'preparing', 5, '提取参考音频（前 30 秒）…')
      await extractMonoWav(referenceAudioPath, promptWav, {
        sampleRate: 16000,
        maxSeconds: 30
      })

      this.emit(requestId, 'loading', 12, '加载 CosyVoice 模型（首次较慢）…')
      const raw = await this.bridge.request<unknown>(
        requestId,
        'synthesize',
        {
          text,
          promptWav,
          promptText: referenceText,
          modelDir,
          outputPath,
          language: request.language ?? 'auto'
        },
        (message) => {
          const percent = Number(message.percent)
          this.emit(
            requestId,
            message.stage === 'loading' ? 'loading' : 'synthesizing',
            Number.isFinite(percent) ? 18 + Math.min(100, percent) * 0.8 : 30,
            message.message
          )
        }
      )

      const result = (raw && typeof raw === 'object' ? raw : {}) as Partial<TtsResult>
      const stat = await fs.stat(outputPath).catch(() => null)
      if (!stat?.isFile() || stat.size <= 44) {
        throw new Error('CosyVoice 未生成有效的 WAV 文件')
      }
      registerMediaPaths([outputPath])
      this.emit(requestId, 'done', 100, '合成完成')
      return {
        path: outputPath,
        durationSec:
          typeof result.durationSec === 'number' && Number.isFinite(result.durationSec)
            ? result.durationSec
            : 0,
        sampleRate:
          typeof result.sampleRate === 'number' && Number.isFinite(result.sampleRate)
            ? result.sampleRate
            : 24000,
        provider: 'cosyvoice'
      }
    } catch (error) {
      await fs.rm(outputPath, { force: true }).catch(() => undefined)
      throw error
    } finally {
      await removeDir(tempDir)
    }
  }

  async saveAs(sourcePath: string): Promise<string | null> {
    const resolved = path.resolve(sourcePath)
    const base = path.resolve(ttsDir())
    const relative = path.relative(base, resolved)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('只能另存本应用生成的配音文件')
    }
    await fs.access(resolved)
    let targetDir: string
    try {
      targetDir = app.getPath('music')
    } catch {
      targetDir = app.getPath('documents')
    }
    const result = await dialog.showSaveDialog({
      title: '保存配音',
      defaultPath: path.join(targetDir, `配音-${new Date().toISOString().slice(0, 10)}.wav`),
      filters: [{ name: 'WAV 音频', extensions: ['wav'] }]
    })
    if (result.canceled || !result.filePath) return null
    const target = result.filePath.toLowerCase().endsWith('.wav')
      ? result.filePath
      : `${result.filePath}.wav`
    await fs.copyFile(resolved, target)
    return target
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
