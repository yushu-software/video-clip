/**
 * AI 功能共享类型与纯函数：转录结果校验、填充词检测、规则建议、
 * Ollama 返回结构归一化。主进程与渲染进程共用，不依赖 Electron / DOM。
 */

import { normalizeRanges, type TimeRange } from './cut'
import { newId } from './project'

/* ---------- 设置 ---------- */

export type WhisperModelId = 'tiny' | 'base' | 'small' | 'medium' | 'large-v3'

export interface WhisperModelOption {
  value: WhisperModelId
  label: string
  hint: string
}

export const WHISPER_MODELS: WhisperModelOption[] = [
  { value: 'tiny', label: 'tiny', hint: '最快，准确率低' },
  { value: 'base', label: 'base', hint: '较快' },
  { value: 'small', label: 'small', hint: '推荐，速度与准确率平衡' },
  { value: 'medium', label: 'medium', hint: '更准，较慢' },
  { value: 'large-v3', label: 'large-v3', hint: '最准，需要较好的 GPU / 较长时间' }
]

export interface SilenceSettings {
  /** 低于该音量视为静音，单位 dB（-80 ~ -5） */
  noiseDb: number
  /** 持续超过该时长才视为静音，单位秒 */
  minSilenceSec: number
  /** 静音区间两端保留的余量，避免切掉语音起止，单位秒 */
  paddingSec: number
}

export const DEFAULT_SILENCE_SETTINGS: SilenceSettings = {
  noiseDb: -35,
  minSilenceSec: 0.35,
  paddingSec: 0.12
}

export interface AiSettings {
  ollamaUrl: string
  ollamaModel: string
  whisperModel: WhisperModelId
  /** 'auto' 或 ISO 语言代码（zh / en / ja …） */
  whisperLanguage: string
  silence: SilenceSettings
}

export function defaultAiSettings(): AiSettings {
  return {
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'qwen2.5:7b',
    whisperModel: 'small',
    whisperLanguage: 'auto',
    silence: { ...DEFAULT_SILENCE_SETTINGS }
  }
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

export function normalizeSilenceSettings(raw: unknown): SilenceSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<SilenceSettings>
  return {
    noiseDb: clampNumber(input.noiseDb, -80, -5, DEFAULT_SILENCE_SETTINGS.noiseDb),
    minSilenceSec: clampNumber(
      input.minSilenceSec,
      0.1,
      10,
      DEFAULT_SILENCE_SETTINGS.minSilenceSec
    ),
    paddingSec: clampNumber(input.paddingSec, 0, 1, DEFAULT_SILENCE_SETTINGS.paddingSec)
  }
}

export function normalizeAiSettings(raw: unknown): AiSettings {
  const defaults = defaultAiSettings()
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<AiSettings>
  const url =
    typeof input.ollamaUrl === 'string' && input.ollamaUrl.trim()
      ? input.ollamaUrl.trim().replace(/\/+$/, '').slice(0, 300)
      : defaults.ollamaUrl
  const model =
    typeof input.ollamaModel === 'string' && input.ollamaModel.trim()
      ? input.ollamaModel.trim().slice(0, 120)
      : defaults.ollamaModel
  const whisperModel = WHISPER_MODELS.some((m) => m.value === input.whisperModel)
    ? (input.whisperModel as WhisperModelId)
    : defaults.whisperModel
  const language =
    typeof input.whisperLanguage === 'string' && input.whisperLanguage.trim()
      ? input.whisperLanguage.trim().slice(0, 12)
      : defaults.whisperLanguage
  return {
    ollamaUrl: url,
    ollamaModel: model,
    whisperModel,
    whisperLanguage: language,
    silence: normalizeSilenceSettings(input.silence)
  }
}

/* ---------- 转录数据 ---------- */

export interface TranscriptWord {
  text: string
  start: number
  end: number
  probability: number | null
}

export interface TranscriptSegment {
  id: string
  start: number
  end: number
  text: string
  words: TranscriptWord[]
}

export interface Transcript {
  mediaPath: string
  mediaName: string
  language: string
  languageProbability: number | null
  duration: number
  model: string
  engine: 'faster-whisper'
  createdAt: string
  segments: TranscriptSegment[]
}

interface RawTranscriptSegment {
  start?: unknown
  end?: unknown
  text?: unknown
  words?: unknown
}

function finite(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeWord(raw: unknown, duration: number): TranscriptWord | null {
  if (!raw || typeof raw !== 'object') return null
  const word = raw as Partial<TranscriptWord>
  const start = finite(word.start)
  const end = finite(word.end)
  if (start === null || end === null) return null
  const s = Math.max(0, Math.min(start, duration))
  const e = Math.max(s, Math.min(end, duration))
  if (e - s <= 0.0005) return null
  const text = typeof word.text === 'string' ? word.text : ''
  if (!text.trim()) return null
  const probability = finite(word.probability)
  return {
    text,
    start: s,
    end: e,
    probability: probability === null ? null : Math.min(1, Math.max(0, probability))
  }
}

/** 宽容地校验磁盘缓存 / Python 子进程返回的转录 JSON。 */
export function normalizeTranscript(raw: unknown): Transcript | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Partial<Transcript>
  if (typeof input.mediaPath !== 'string' || !input.mediaPath) return null
  const duration = finite(input.duration)
  if (duration === null || duration <= 0) return null

  const rawSegments = Array.isArray(input.segments) ? input.segments : []
  const segments: TranscriptSegment[] = []
  rawSegments.forEach((rawSegment, index) => {
    if (!rawSegment || typeof rawSegment !== 'object') return
    const segment = rawSegment as RawTranscriptSegment
    const start = finite(segment.start)
    const end = finite(segment.end)
    if (start === null || end === null) return
    const s = Math.max(0, Math.min(start, duration))
    const e = Math.max(s, Math.min(end, duration))
    if (e - s <= 0.001) return
    const words = Array.isArray(segment.words)
      ? segment.words
          .map((word) => normalizeWord(word, duration))
          .filter((word): word is TranscriptWord => word !== null)
          .sort((a, b) => a.start - b.start)
      : []
    const text =
      typeof segment.text === 'string' && segment.text.trim()
        ? segment.text.trim()
        : words.map((word) => word.text).join('')
    if (!text) return
    const rawId = (rawSegment as { id?: unknown }).id
    segments.push({
      id: typeof rawId === 'string' && rawId ? rawId : `seg-${index}`,
      start: s,
      end: e,
      text,
      words
    })
  })
  if (segments.length === 0) return null
  segments.sort((a, b) => a.start - b.start)

  const languageProbability = finite(input.languageProbability)
  return {
    mediaPath: input.mediaPath,
    mediaName:
      typeof input.mediaName === 'string' && input.mediaName
        ? input.mediaName
        : input.mediaPath.split(/[\\/]/).pop() || '素材',
    language: typeof input.language === 'string' && input.language ? input.language : 'unknown',
    languageProbability:
      languageProbability === null ? null : Math.min(1, Math.max(0, languageProbability)),
    duration,
    model: typeof input.model === 'string' && input.model ? input.model : 'unknown',
    engine: 'faster-whisper',
    createdAt:
      typeof input.createdAt === 'string' && input.createdAt
        ? input.createdAt
        : new Date().toISOString(),
    segments
  }
}

/* ---------- 填充词 / 规则建议 ---------- */

/** 单字/单词填充词；保守列表，避免误删正常词。 */
const FILLER_TOKENS = new Set([
  '嗯',
  '呃',
  '额',
  '唔',
  '唉',
  '哎',
  '哎呀',
  'um',
  'uh',
  'uhh',
  'erm',
  'hmm',
  'mmm'
])

/** 连续词组成的口头禅（按规范化 token 拼接匹配）。 */
const FILLER_PHRASES = new Set([
  '就是说',
  '怎么说呢',
  '然后呢',
  '那个那个',
  'youknow',
  'imean'
])

const FILLER_ONLY = /^(?:嗯|呃|额|唔|唉|哎|啊|哦)+$/

function normalizeToken(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .trim()
}

export interface FillerHit {
  start: number
  end: number
  text: string
}

/**
 * 基于词级时间戳检测填充词。faster-whisper 未提供词级时间戳时，
 * 只删除整段都是填充词的片段，避免误删。
 */
export function findFillerHits(transcript: Transcript, paddingSec = 0.03): FillerHit[] {
  const hits: FillerHit[] = []
  for (const segment of transcript.segments) {
    if (segment.words.length > 0) {
      const words = segment.words
      for (let i = 0; i < words.length; i++) {
        const token = normalizeToken(words[i].text)
        if (!token) continue
        if (FILLER_TOKENS.has(token) || FILLER_PHRASES.has(token)) {
          hits.push({
            start: Math.max(0, words[i].start - paddingSec),
            end: Math.min(transcript.duration, words[i].end + paddingSec),
            text: words[i].text.trim()
          })
          continue
        }
        // 最多看 4 个连续 token 是否拼成口头禅
        let combined = token
        for (let j = i + 1; j < Math.min(words.length, i + 4); j++) {
          combined += normalizeToken(words[j].text)
          if (FILLER_PHRASES.has(combined)) {
            hits.push({
              start: Math.max(0, words[i].start - paddingSec),
              end: Math.min(transcript.duration, words[j].end + paddingSec),
              text: words
                .slice(i, j + 1)
                .map((w) => w.text)
                .join('')
                .trim()
            })
            i = j
            break
          }
        }
      }
    } else {
      const token = normalizeToken(segment.text)
      if (!token) continue
      if (FILLER_ONLY.test(token) || FILLER_TOKENS.has(token) || FILLER_PHRASES.has(token)) {
        hits.push({
          start: Math.max(0, segment.start - paddingSec),
          end: Math.min(transcript.duration, segment.end + paddingSec),
          text: segment.text.trim()
        })
      }
    }
  }
  return hits.sort((a, b) => a.start - b.start)
}

export function findFillerRanges(transcript: Transcript, paddingSec = 0.03): TimeRange[] {
  return normalizeRanges(
    findFillerHits(transcript, paddingSec).map((hit) => ({ start: hit.start, end: hit.end })),
    transcript.duration
  )
}

/** 转录段之间超过 minGapSec 的空档（规则引擎的静音兜底）。 */
export function findTranscriptGaps(
  transcript: Transcript,
  minGapSec = 1.2,
  paddingSec = 0.15
): TimeRange[] {
  const ranges: TimeRange[] = []
  const segments = transcript.segments
  for (let i = 0; i < segments.length - 1; i++) {
    const gapStart = segments[i].end
    const gapEnd = segments[i + 1].start
    if (gapEnd - gapStart < minGapSec + paddingSec * 2) continue
    ranges.push({ start: gapStart + paddingSec, end: gapEnd - paddingSec })
  }
  return normalizeRanges(ranges, transcript.duration)
}

/* ---------- AI 建议 ---------- */

export interface DeleteSuggestion {
  id: string
  type: 'delete'
  start: number
  end: number
  reason: string
  source: 'ollama' | 'rules'
}

export interface ChapterSuggestion {
  id: string
  type: 'chapter'
  time: number
  title: string
  reason: string
  source: 'ollama' | 'rules'
}

export type AiEditSuggestion = DeleteSuggestion | ChapterSuggestion

export function suggestionStart(suggestion: AiEditSuggestion): number {
  return suggestion.type === 'delete' ? suggestion.start : suggestion.time
}

export function formatTranscriptForPrompt(transcript: Transcript, maxChars = 14000): string {
  const lines: string[] = []
  let total = 0
  for (const segment of transcript.segments) {
    const text = segment.text.replace(/\s+/g, ' ').trim()
    if (!text) continue
    const line = `[${segment.start.toFixed(2)}-${segment.end.toFixed(2)}] ${text}`
    if (total + line.length > maxChars) break
    lines.push(line)
    total += line.length + 1
  }
  return lines.join('\n')
}

/**
 * 校验并归一化 Ollama 返回的建议。支持 `{ suggestions: [...] }` 或数组；
 * 时间单位统一为源素材秒，越界 / 过短的建议会被丢弃。
 */
export function normalizeSuggestions(
  raw: unknown,
  duration: number,
  source: 'ollama' | 'rules' = 'ollama',
  idFactory: () => string = newId
): AiEditSuggestion[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  let items: unknown[] = []
  if (Array.isArray(raw)) items = raw
  else if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    const candidate = record.suggestions ?? record.edits ?? record.items
    if (Array.isArray(candidate)) items = candidate
  }

  const suggestions: AiEditSuggestion[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const kind = String(entry.type ?? entry.action ?? '').toLowerCase()
    if (kind === 'delete' || kind === 'cut' || kind === 'remove') {
      const startRaw = finite(entry.start ?? entry.from)
      const endRaw = finite(entry.end ?? entry.to)
      if (startRaw === null || endRaw === null) continue
      const start = Math.max(0, Math.min(startRaw, endRaw, duration))
      const end = Math.max(0, Math.min(Math.max(startRaw, endRaw), duration))
      if (end - start < 0.15) continue
      const key = `d:${start.toFixed(2)}:${end.toFixed(2)}`
      if (seen.has(key)) continue
      seen.add(key)
      const reasonRaw = entry.reason ?? entry.why
      suggestions.push({
        id: idFactory(),
        type: 'delete',
        start,
        end,
        reason:
          typeof reasonRaw === 'string' && reasonRaw.trim()
            ? reasonRaw.trim().slice(0, 160)
            : '建议删除',
        source
      })
    } else if (kind === 'chapter' || kind === 'marker') {
      const timeRaw = finite(entry.time ?? entry.start)
      if (timeRaw === null) continue
      const time = Math.max(0, Math.min(timeRaw, duration - 0.001))
      const titleRaw = entry.title ?? entry.name
      const title =
        typeof titleRaw === 'string' && titleRaw.trim()
          ? titleRaw.trim().slice(0, 60)
          : `章节 ${suggestions.length + 1}`
      const key = `c:${time.toFixed(2)}:${title}`
      if (seen.has(key)) continue
      seen.add(key)
      const reasonRaw = entry.reason
      suggestions.push({
        id: idFactory(),
        type: 'chapter',
        time,
        title,
        reason:
          typeof reasonRaw === 'string' && reasonRaw.trim()
            ? reasonRaw.trim().slice(0, 160)
            : 'AI 建议章节',
        source
      })
    }
    if (suggestions.length >= 200) break
  }

  return suggestions.sort((a, b) => suggestionStart(a) - suggestionStart(b))
}

/** 无 Ollama 时的规则建议：填充词 + 转录空档。 */
export function buildRuleSuggestions(transcript: Transcript): AiEditSuggestion[] {
  const suggestions: AiEditSuggestion[] = []
  let index = 0
  for (const hit of findFillerHits(transcript)) {
    if (hit.end - hit.start < 0.1) continue
    suggestions.push({
      id: `rule-filler-${index++}`,
      type: 'delete',
      start: hit.start,
      end: hit.end,
      reason: `填充词「${hit.text.slice(0, 20)}」`,
      source: 'rules'
    })
  }
  for (const gap of findTranscriptGaps(transcript)) {
    suggestions.push({
      id: `rule-gap-${index++}`,
      type: 'delete',
      start: gap.start,
      end: gap.end,
      reason: `转录空档 ${(gap.end - gap.start).toFixed(1)} 秒`,
      source: 'rules'
    })
  }
  return suggestions
    .sort((a, b) => suggestionStart(a) - suggestionStart(b))
    .slice(0, 200)
}

/* ---------- 请求 / 结果 ---------- */

export interface AiProgressEvent {
  requestId: string
  stage:
    | 'preparing'
    | 'loading'
    | 'transcribing'
    | 'silence'
    | 'synthesizing'
    | 'saving'
    | 'done'
  percent: number
  message?: string
}

export interface TranscriptionRequest {
  requestId: string
  mediaPath: string
  model: WhisperModelId
  /** 'auto' 或 ISO 语言代码 */
  language: string
  /** 只转录音频前 N 秒（声音克隆参考音频使用） */
  maxSeconds?: number
  force?: boolean
}

export interface TranscriptionResult {
  transcript: Transcript
  cached: boolean
}

export interface SilenceRequest {
  mediaPath: string
  /** 可选；缺省时主进程用 ffprobe 探测 */
  duration?: number
  settings: SilenceSettings
}

export interface SilenceResult {
  mediaPath: string
  duration: number
  ranges: TimeRange[]
}

export interface OllamaInfo {
  available: boolean
  url: string
  models: string[]
  error: string | null
}

export interface AiCapabilities {
  python: {
    available: boolean
    command: string | null
    version: string | null
    error: string | null
  }
  fasterWhisper: {
    available: boolean
    version: string | null
    error: string | null
  }
  cosyvoice: {
    available: boolean
    version: string | null
    torch: boolean
    cuda: boolean
    modelDir: string | null
    error: string | null
  }
  onnxRuntime: {
    available: boolean
    version: string | null
  }
  ollama: OllamaInfo
}

export interface SuggestRequest {
  requestId: string
  transcript: Transcript
  projectName: string
  ollamaUrl: string
  model: string
}

export interface SuggestResult {
  suggestions: AiEditSuggestion[]
  model: string
  source: 'ollama' | 'rules'
  warning?: string
}

export type TtsProvider = 'cosyvoice'

export interface TtsRequest {
  requestId: string
  provider: TtsProvider
  text: string
  referenceAudioPath: string
  referenceText: string
  language?: string
  /** CosyVoice 模型目录；为空时由子进程读取 COSYVOICE_MODEL_DIR */
  modelDir?: string
}

export interface TtsResult {
  path: string
  durationSec: number
  sampleRate: number
  provider: string
}

export interface TtsVoiceProfile {
  id: string
  name: string
  provider: TtsProvider
  referenceAudioPath: string
  referenceText: string
  modelDir: string | null
  createdAt: string
}

export interface TtsVoiceDraft {
  id?: string
  name: string
  provider: TtsProvider
  referenceAudioPath: string
  referenceText: string
  modelDir: string | null
}
