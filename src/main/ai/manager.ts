import path from 'node:path'
import {
  buildRuleSuggestions,
  normalizeSilenceSettings,
  type AiCapabilities,
  type AiProgressEvent,
  type AiSettings,
  type SilenceRequest,
  type SilenceResult,
  type SuggestRequest,
  type SuggestResult,
  type TranscriptionRequest,
  type TranscriptionResult,
  type TtsRequest,
  type TtsResult,
  type TtsVoiceDraft,
  type TtsVoiceProfile
} from '../../shared/ai'
import { parseSilenceLog } from '../../shared/silence'
import { getFfmpeg, runProcess, tailLines } from '../ffmpeg'
import { probeMedia } from '../media'
import { IPC } from '../../shared/ipc'
import { getOllamaInfo, suggestWithOllama } from './ollama'
import { probePython } from './probe'
import {
  deleteVoice,
  detectCosyVoiceModelDir,
  getAiSettings,
  listVoices,
  saveVoice,
  updateAiSettings
} from './store'
import { TranscriptionService } from './transcribe'
import { TtsService } from './tts'

type SendFn = (channel: string, payload: unknown) => void

/** AI 能力门面：设置、能力探测、转录、静音、Ollama、TTS、音色档案。 */
export class AiManager {
  private readonly transcription: TranscriptionService
  private readonly tts: TtsService
  private readonly send: SendFn
  private capabilitiesCache: { value: AiCapabilities; at: number } | null = null

  constructor(send: SendFn) {
    this.send = send
    const progress = (event: AiProgressEvent): void => {
      this.safeSend(IPC.aiProgress, event)
    }
    this.transcription = new TranscriptionService(progress)
    this.tts = new TtsService(progress)
  }

  getSettings(): Promise<AiSettings> {
    return getAiSettings()
  }

  setSettings(patch: Partial<AiSettings>): Promise<AiSettings> {
    this.capabilitiesCache = null
    return updateAiSettings(patch)
  }

  async capabilities(force = false): Promise<AiCapabilities> {
    if (!force && this.capabilitiesCache && Date.now() - this.capabilitiesCache.at < 30_000) {
      return this.capabilitiesCache.value
    }
    const settings = await getAiSettings()
    const [probe, ollama] = await Promise.all([probePython(force), getOllamaInfo(settings.ollamaUrl)])
    const value: AiCapabilities = {
      python: probe.python,
      fasterWhisper: probe.fasterWhisper,
      cosyvoice: {
        available: probe.cosyvoice.available,
        version: probe.cosyvoice.version,
        torch: probe.torch.available,
        cuda: probe.torch.cuda,
        modelDir: detectCosyVoiceModelDir(),
        error: probe.cosyvoice.error
      },
      onnxRuntime: probe.onnxRuntime,
      ollama
    }
    this.capabilitiesCache = { value, at: Date.now() }
    return value
  }

  transcribe(request: TranscriptionRequest): Promise<TranscriptionResult> {
    return this.transcription.transcribe(request)
  }

  cancelTranscribe(requestId: string): void {
    this.transcription.cancel(requestId)
  }

  async detectSilence(request: SilenceRequest): Promise<SilenceResult> {
    const mediaPath = path.resolve(String(request?.mediaPath ?? ''))
    if (!request?.mediaPath) throw new Error('缺少素材路径')
    const settings = normalizeSilenceSettings(request.settings)

    let duration = Number(request.duration)
    let hasAudio = true
    if (!Number.isFinite(duration) || duration <= 0) {
      const info = await probeMedia(mediaPath)
      duration = info.duration
      hasAudio = info.hasAudio
    }
    if (!hasAudio) return { mediaPath, duration, ranges: [] }

    const ffmpeg = await getFfmpeg()
    const filter =
      `silencedetect=noise=${settings.noiseDb}dB:d=${settings.minSilenceSec.toFixed(3)}`
    const args = [
      '-hide_banner',
      '-nostdin',
      '-loglevel',
      'info',
      '-i',
      mediaPath,
      '-vn',
      '-af',
      filter,
      '-f',
      'null',
      '-'
    ]
    const result = await runProcess(ffmpeg.ffmpeg, args, {
      timeoutMs: Math.min(60 * 60 * 1000, Math.max(5 * 60 * 1000, duration * 20 * 1000))
    })
    if (result.timedOut) throw new Error('静音检测超时')
    const ranges = parseSilenceLog(result.stderr, duration, settings)
    if (result.code !== 0 && ranges.length === 0) {
      throw new Error(
        `静音检测失败：${tailLines(result.stderr, 3, 600) || `FFmpeg 退出码 ${result.code}`}`
      )
    }
    return { mediaPath, duration, ranges }
  }

  async suggest(request: SuggestRequest): Promise<SuggestResult> {
    const transcript = request?.transcript
    if (!transcript || !Array.isArray(transcript.segments) || transcript.segments.length === 0) {
      throw new Error('请先完成转录，再生成 AI 建议')
    }
    const model = String(request.model ?? '').trim()
    try {
      const result = await suggestWithOllama({
        ...request,
        model,
        ollamaUrl: String(request.ollamaUrl ?? '')
      })
      return { suggestions: result.suggestions, model: result.model, source: 'ollama' }
    } catch (error) {
      const warning = error instanceof Error ? error.message : String(error)
      return {
        suggestions: buildRuleSuggestions(transcript),
        model: 'rules',
        source: 'rules',
        warning
      }
    }
  }

  ttsGenerate(request: TtsRequest): Promise<TtsResult> {
    return this.tts.generate(request)
  }

  ttsSaveAs(sourcePath: string): Promise<string | null> {
    return this.tts.saveAs(sourcePath)
  }

  listVoices(): Promise<TtsVoiceProfile[]> {
    return listVoices()
  }

  saveVoice(draft: TtsVoiceDraft): Promise<TtsVoiceProfile[]> {
    return saveVoice(draft)
  }

  deleteVoice(id: string): Promise<TtsVoiceProfile[]> {
    return deleteVoice(id)
  }

  dispose(): void {
    this.transcription.dispose()
    this.tts.dispose()
  }

  private safeSend(channel: string, payload: unknown): void {
    try {
      this.send(channel, payload)
    } catch {
      /* 窗口可能已关闭 */
    }
  }
}
