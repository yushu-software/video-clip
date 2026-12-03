import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import type { MediaInfo } from '@shared/types'
import {
  DEFAULT_SILENCE_SETTINGS,
  WHISPER_MODELS,
  buildRuleSuggestions,
  findFillerHits,
  findFillerRanges,
  suggestionStart,
  type AiCapabilities,
  type AiEditSuggestion,
  type AiProgressEvent,
  type AiSettings,
  type SilenceSettings,
  type Transcript,
  type TtsResult,
  type TtsVoiceProfile,
  type WhisperModelId
} from '@shared/ai'
import { formatDuration, timelineDuration } from '@shared/timeline'
import { sourceTimeToTimeline } from '@shared/cut'
import { useEditor } from '@renderer/store/editor'
import { mediaUrl } from '@renderer/lib/mediaUrl'
import { Icon } from './Icon'

type Tab = 'transcript' | 'voice' | 'assistant'

const TAB_LABELS: { id: Tab; label: string; icon: 'mic' | 'waveform' | 'bot' }[] = [
  { id: 'transcript', label: '转录粗剪', icon: 'mic' },
  { id: 'voice', label: '声音克隆', icon: 'waveform' },
  { id: 'assistant', label: 'AI 建议', icon: 'bot' }
]

const STAGE_LABELS: Record<string, string> = {
  preparing: '准备中',
  loading: '加载模型',
  transcribing: '转录中',
  silence: '检测静音',
  synthesizing: '合成中',
  saving: '保存中',
  done: '完成'
}

const LANGUAGE_OPTIONS = [
  { value: 'auto', label: '自动识别' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英语' },
  { value: 'ja', label: '日语' },
  { value: 'ko', label: '韩语' },
  { value: 'fr', label: '法语' },
  { value: 'de', label: '德语' },
  { value: 'es', label: '西班牙语' },
  { value: 'ru', label: '俄语' },
  { value: 'pt', label: '葡萄牙语' }
]

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function newRequestId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function ProgressLine({ progress }: { progress: AiProgressEvent | null }): ReactElement | null {
  if (!progress) return null
  return (
    <div className="ai-progress" aria-live="polite">
      <div className="ai-progress-bar">
        <span style={{ width: `${Math.max(0, Math.min(100, progress.percent))}%` }} />
      </div>
      <div className="ai-progress-meta">
        <span className="ai-progress-stage">{STAGE_LABELS[progress.stage] ?? progress.stage}</span>
        <span className="mono">{Math.round(progress.percent)}%</span>
        {progress.message && <span className="ai-progress-message">{progress.message}</span>}
      </div>
    </div>
  )
}

function Note({
  kind,
  title,
  children
}: {
  kind: 'info' | 'warn' | 'bad' | 'ok'
  title?: string
  children: ReactNode
}): ReactElement {
  return (
    <div className={`ai-note ${kind}`}>
      <Icon name={kind === 'ok' ? 'check' : kind === 'info' ? 'info' : 'warn'} size={14} />
      <div>
        {title && <strong>{title}</strong>}
        <div className="ai-note-body">{children}</div>
      </div>
    </div>
  )
}

function mediaTitle(media: MediaInfo): string {
  return `${media.name} · ${formatDuration(media.duration)}${media.hasAudio ? '' : ' · 无音频'}`
}

export function AiDialog({ open, onClose }: { open: boolean; onClose: () => void }): ReactElement | null {
  const project = useEditor((s) => s.project)
  const clips = project.tracks[0]?.clips ?? []
  const audioMedia = useMemo(() => project.media.filter((media) => media.hasAudio), [project.media])
  const firstAudioPath = audioMedia[0]?.path ?? ''

  const [tab, setTab] = useState<Tab>('transcript')
  const [capabilities, setCapabilities] = useState<AiCapabilities | null>(null)
  const [capsLoading, setCapsLoading] = useState(false)
  const [capsError, setCapsError] = useState<string | null>(null)
  const [settings, setSettings] = useState<AiSettings | null>(null)

  const [selectedMediaPath, setSelectedMediaPath] = useState('')
  const [transcripts, setTranscripts] = useState<Record<string, Transcript>>({})
  const [transcribeBusy, setTranscribeBusy] = useState(false)
  const [transcribeProgress, setTranscribeProgress] = useState<AiProgressEvent | null>(null)
  const [transcribeError, setTranscribeError] = useState<string | null>(null)
  const [selectedSegments, setSelectedSegments] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [silence, setSilence] = useState<SilenceSettings>({ ...DEFAULT_SILENCE_SETTINGS })
  const [silenceBusy, setSilenceBusy] = useState(false)

  const [voices, setVoices] = useState<TtsVoiceProfile[]>([])
  const [selectedVoiceId, setSelectedVoiceId] = useState('')
  const [voiceName, setVoiceName] = useState('')
  const [referencePath, setReferencePath] = useState('')
  const [referenceText, setReferenceText] = useState('')
  const [modelDir, setModelDir] = useState('')
  const [ttsText, setTtsText] = useState('')
  const [ttsBusy, setTtsBusy] = useState(false)
  const [ttsProgress, setTtsProgress] = useState<AiProgressEvent | null>(null)
  const [ttsResult, setTtsResult] = useState<TtsResult | null>(null)
  const [ttsError, setTtsError] = useState<string | null>(null)
  const [referenceTranscribing, setReferenceTranscribing] = useState(false)
  const [referenceProgress, setReferenceProgress] = useState<AiProgressEvent | null>(null)
  const [voiceSaving, setVoiceSaving] = useState(false)

  const [ollamaUrlDraft, setOllamaUrlDraft] = useState('')
  const [suggestions, setSuggestions] = useState<AiEditSuggestion[]>([])
  const [suggestionSource, setSuggestionSource] = useState<'ollama' | 'rules' | null>(null)
  const [suggestionWarning, setSuggestionWarning] = useState<string | null>(null)
  const [selectedSuggestions, setSelectedSuggestions] = useState<Set<string>>(new Set())
  const [assistBusy, setAssistBusy] = useState(false)

  const transcribeRequestRef = useRef<string | null>(null)
  const referenceRequestRef = useRef<string | null>(null)
  const ttsRequestRef = useRef<string | null>(null)

  const activeTranscript = selectedMediaPath ? transcripts[selectedMediaPath] ?? null : null
  const busy =
    transcribeBusy ||
    referenceTranscribing ||
    silenceBusy ||
    ttsBusy ||
    voiceSaving ||
    assistBusy

  const pushToast = useCallback(
    (kind: 'info' | 'success' | 'error', message: string): void => {
      useEditor.getState().pushToast({ kind, message })
    },
    []
  )

  const loadCapabilities = useCallback(async (force: boolean): Promise<void> => {
    setCapsLoading(true)
    setCapsError(null)
    try {
      setCapabilities(await window.api.ai.capabilities(force))
    } catch (error) {
      setCapsError(errText(error))
    } finally {
      setCapsLoading(false)
    }
  }, [])

  const refreshVoices = useCallback(async (): Promise<void> => {
    try {
      setVoices(await window.api.ai.listVoices())
    } catch {
      setVoices([])
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let disposed = false
    void (async () => {
      const loaded = await window.api.ai.getSettings().catch(() => null)
      if (disposed || !loaded) return
      setSettings(loaded)
      setSilence(loaded.silence)
      setOllamaUrlDraft(loaded.ollamaUrl)
    })()
    void loadCapabilities(false)
    void refreshVoices()
    return () => {
      disposed = true
    }
  }, [open, loadCapabilities, refreshVoices])

  useEffect(() => {
    if (!open) return
    const exists = project.media.some((media) => media.path === selectedMediaPath)
    if (!exists) {
      setSelectedMediaPath(firstAudioPath || project.media[0]?.path || '')
    }
  }, [open, project.media, selectedMediaPath, firstAudioPath])

  useEffect(() => {
    if (!open) return
    if (!referencePath && firstAudioPath) setReferencePath(firstAudioPath)
  }, [open, referencePath, firstAudioPath])

  useEffect(() => {
    if (!open) return
    const off = window.api.ai.onProgress((event) => {
      if (event.requestId === transcribeRequestRef.current) setTranscribeProgress(event)
      else if (event.requestId === referenceRequestRef.current) setReferenceProgress(event)
      else if (event.requestId === ttsRequestRef.current) setTtsProgress(event)
    })
    return off
  }, [open])

  useEffect(() => {
    setSelectedSegments(new Set())
    setQuery('')
    setTranscribeError(null)
  }, [selectedMediaPath])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, busy, onClose])

  const persistSettings = useCallback(
    async (patch: Partial<AiSettings>): Promise<AiSettings | null> => {
      try {
        const next = await window.api.ai.setSettings(patch)
        setSettings(next)
        return next
      } catch (error) {
        pushToast('error', `保存设置失败：${errText(error)}`)
        return null
      }
    },
    [pushToast]
  )

  const startTranscription = useCallback(
    async (mediaPath: string, purpose: 'main' | 'reference', force = false): Promise<void> => {
      if (!settings) return
      const requestId = newRequestId()
      const isReference = purpose === 'reference'
      if (isReference) {
        referenceRequestRef.current = requestId
        setReferenceTranscribing(true)
        setReferenceProgress(null)
      } else {
        transcribeRequestRef.current = requestId
        setTranscribeBusy(true)
        setTranscribeProgress(null)
        setTranscribeError(null)
      }
      try {
        const result = await window.api.ai.transcribe({
          requestId,
          mediaPath,
          model: settings.whisperModel,
          language: settings.whisperLanguage,
          maxSeconds: isReference ? 30 : undefined,
          force
        })
        if (isReference) {
          const excerpt = result.transcript.segments
            .map((segment) => segment.text)
            .join('')
            .trim()
            .slice(0, 2000)
          setReferenceText(excerpt)
          pushToast('success', excerpt ? '已识别参考音频文字' : '参考音频前 30 秒没有识别到语音')
        } else {
          setTranscripts((current) => ({ ...current, [mediaPath]: result.transcript }))
          setSelectedMediaPath(mediaPath)
          setSelectedSegments(new Set())
          pushToast('success', result.cached ? '已载入缓存的转录结果' : '转录完成')
        }
      } catch (error) {
        const message = errText(error)
        if (message.includes('已取消')) pushToast('info', '已取消转录')
        else {
          if (isReference) pushToast('error', `参考音频识别失败：${message}`)
          else setTranscribeError(message)
        }
      } finally {
        if (isReference) {
          if (referenceRequestRef.current === requestId) referenceRequestRef.current = null
          setReferenceTranscribing(false)
          setReferenceProgress(null)
        } else {
          if (transcribeRequestRef.current === requestId) transcribeRequestRef.current = null
          setTranscribeBusy(false)
          setTranscribeProgress(null)
        }
      }
    },
    [settings, pushToast]
  )

  const cancelTranscription = (): void => {
    if (transcribeRequestRef.current) {
      void window.api.ai.cancelTranscribe(transcribeRequestRef.current)
    }
  }

  const seekToSource = (time: number): void => {
    if (!activeTranscript) return
    const position = sourceTimeToTimeline(clips, activeTranscript.mediaPath, time)
    if (position === null) {
      pushToast('info', '该素材当前不在时间轴上，无法定位')
      return
    }
    const store = useEditor.getState()
    store.setPlaying(false)
    store.setPlayhead(position)
  }

  const selectedRanges = (): { start: number; end: number }[] => {
    if (!activeTranscript) return []
    return activeTranscript.segments
      .filter((segment) => selectedSegments.has(segment.id))
      .map((segment) => ({ start: segment.start, end: segment.end }))
  }

  const removeSelectedSegments = (): void => {
    if (!activeTranscript) return
    const ranges = selectedRanges()
    if (ranges.length === 0) {
      pushToast('info', '请先勾选要删除的转录段落')
      return
    }
    const removed = useEditor.getState().applySourceCuts([
      { sourcePath: activeTranscript.mediaPath, ranges }
    ])
    if (removed > 0) {
      pushToast('success', `已删除 ${ranges.length} 段，共 ${removed.toFixed(1)} 秒（Ctrl+Z 撤销）`)
      setSelectedSegments(new Set())
    } else {
      pushToast('info', '所选片段不在时间轴上，未产生删除')
    }
  }

  const removeFillers = (): void => {
    if (!activeTranscript) return
    const hits = findFillerHits(activeTranscript)
    if (hits.length === 0) {
      pushToast('info', '没有检测到填充词')
      return
    }
    const removed = useEditor.getState().applySourceCuts([
      { sourcePath: activeTranscript.mediaPath, ranges: findFillerRanges(activeTranscript) }
    ])
    if (removed > 0) {
      pushToast('success', `已删除 ${hits.length} 处填充词，共 ${removed.toFixed(1)} 秒（Ctrl+Z 撤销）`)
    } else {
      pushToast('info', '填充词不在时间轴上，未产生删除')
    }
  }

  const addSelectedAsChapters = (): void => {
    if (!activeTranscript) return
    const segments = activeTranscript.segments.filter((segment) => selectedSegments.has(segment.id))
    if (segments.length === 0) {
      pushToast('info', '请先勾选要设为章节的段落')
      return
    }
    const result = useEditor.getState().applyAiEdits({
      sourcePath: activeTranscript.mediaPath,
      deletes: [],
      chapters: segments.map((segment) => ({
        time: segment.start,
        title: segment.text.replace(/\s+/g, ' ').trim().slice(0, 24)
      }))
    })
    if (result && result.chaptersAdded > 0) {
      pushToast('success', `已添加 ${result.chaptersAdded} 个章节`)
    } else {
      pushToast('info', '素材不在时间轴上，章节未添加')
    }
  }

  const detectAndRemoveSilence = async (): Promise<void> => {
    if (!activeTranscript && !selectedMediaPath) return
    const mediaPath = selectedMediaPath
    if (!mediaPath) return
    setSilenceBusy(true)
    try {
      await persistSettings({ silence })
      const result = await window.api.ai.detectSilence({ mediaPath, settings: silence })
      if (result.ranges.length === 0) {
        pushToast('info', '未检测到符合条件的静音')
        return
      }
      const removed = useEditor.getState().applySourceCuts([
        { sourcePath: mediaPath, ranges: result.ranges }
      ])
      if (removed > 0) {
        pushToast(
          'success',
          `已删除 ${result.ranges.length} 处静音，缩短 ${removed.toFixed(1)} 秒（Ctrl+Z 撤销）`
        )
      } else {
        pushToast('info', '检测到静态区间，但该素材不在时间轴上')
      }
    } catch (error) {
      pushToast('error', `静音检测失败：${errText(error)}`)
    } finally {
      setSilenceBusy(false)
    }
  }

  const generateTts = async (): Promise<void> => {
    if (!referencePath) {
      pushToast('info', '请选择参考音频')
      return
    }
    const requestId = newRequestId()
    ttsRequestRef.current = requestId
    setTtsBusy(true)
    setTtsProgress(null)
    setTtsError(null)
    setTtsResult(null)
    try {
      const result = await window.api.ai.ttsGenerate({
        requestId,
        provider: 'cosyvoice',
        text: ttsText,
        referenceAudioPath: referencePath,
        referenceText,
        language: 'auto',
        modelDir: modelDir.trim() || undefined
      })
      setTtsResult(result)
      pushToast('success', '配音生成完成')
    } catch (error) {
      setTtsError(errText(error))
    } finally {
      if (ttsRequestRef.current === requestId) ttsRequestRef.current = null
      setTtsBusy(false)
      setTtsProgress(null)
    }
  }

  const saveCurrentVoice = async (): Promise<void> => {
    if (!referencePath) {
      pushToast('info', '请选择参考音频')
      return
    }
    setVoiceSaving(true)
    try {
      const list = await window.api.ai.saveVoice({
        id: selectedVoiceId || undefined,
        name: voiceName,
        provider: 'cosyvoice',
        referenceAudioPath: referencePath,
        referenceText,
        modelDir: modelDir.trim() || null
      })
      setVoices(list)
      const saved = list.find((voice) => voice.name === voiceName.trim())
      if (saved) setSelectedVoiceId(saved.id)
      pushToast('success', '音色已保存')
    } catch (error) {
      pushToast('error', errText(error))
    } finally {
      setVoiceSaving(false)
    }
  }

  const applyVoice = (voice: TtsVoiceProfile): void => {
    setSelectedVoiceId(voice.id)
    setVoiceName(voice.name)
    setReferencePath(voice.referenceAudioPath)
    setReferenceText(voice.referenceText)
    setModelDir(voice.modelDir ?? '')
  }

  const deleteSelectedVoice = async (): Promise<void> => {
    if (!selectedVoiceId) return
    try {
      const list = await window.api.ai.deleteVoice(selectedVoiceId)
      setVoices(list)
      setSelectedVoiceId('')
      pushToast('success', '音色已删除')
    } catch (error) {
      pushToast('error', errText(error))
    }
  }

  const showSuggestions = (result: AiEditSuggestion[], source: 'ollama' | 'rules', warning?: string): void => {
    setSuggestions(result)
    setSuggestionSource(source)
    setSuggestionWarning(warning ?? null)
    setSelectedSuggestions(new Set(result.map((item) => item.id)))
    if (result.length === 0) pushToast('info', '没有生成可用的建议')
    else pushToast('success', `生成 ${result.length} 条建议，请确认后应用`)
  }

  const generateSuggestions = async (): Promise<void> => {
    if (!activeTranscript || !settings) {
      pushToast('info', '请先完成转录')
      return
    }
    setAssistBusy(true)
    try {
      const url = ollamaUrlDraft.trim() || settings.ollamaUrl
      if (url !== settings.ollamaUrl) await persistSettings({ ollamaUrl: url })
      const result = await window.api.ai.suggest({
        requestId: newRequestId(),
        transcript: activeTranscript,
        projectName: project.name,
        ollamaUrl: url,
        model: settings.ollamaModel
      })
      showSuggestions(result.suggestions, result.source, result.warning)
      if (result.warning) pushToast('info', `AI 调用失败，已回退规则引擎：${result.warning}`)
    } catch (error) {
      pushToast('error', `生成建议失败：${errText(error)}`)
    } finally {
      setAssistBusy(false)
    }
  }

  const generateRuleSuggestions = (): void => {
    if (!activeTranscript) {
      pushToast('info', '请先完成转录')
      return
    }
    showSuggestions(buildRuleSuggestions(activeTranscript), 'rules')
  }

  const applySuggestions = (): void => {
    if (!activeTranscript) return
    const chosen = suggestions.filter((item) => selectedSuggestions.has(item.id))
    if (chosen.length === 0) {
      pushToast('info', '请先勾选要应用的建议')
      return
    }
    const deletes = chosen
      .filter((item): item is Extract<AiEditSuggestion, { type: 'delete' }> => item.type === 'delete')
      .map((item) => ({ start: item.start, end: item.end }))
    const chapters = chosen
      .filter((item): item is Extract<AiEditSuggestion, { type: 'chapter' }> => item.type === 'chapter')
      .map((item) => ({ time: item.time, title: item.title }))
    const result = useEditor.getState().applyAiEdits({
      sourcePath: activeTranscript.mediaPath,
      deletes,
      chapters
    })
    if (!result) {
      pushToast('info', '素材不在时间轴上，建议未应用')
      return
    }
    pushToast(
      'success',
      `已应用：删除 ${result.rangeCount} 段（${result.removedSeconds.toFixed(1)} 秒），新增 ${result.chaptersAdded} 个章节（Ctrl+Z 撤销）`
    )
  }

  const close = (): void => {
    if (busy) return
    onClose()
  }

  if (!open) return null

  const filteredSegments = activeTranscript
    ? activeTranscript.segments.filter((segment) =>
        query.trim() ? segment.text.toLowerCase().includes(query.trim().toLowerCase()) : true
      )
    : []
  const visibleSegments = filteredSegments.slice(0, 500)
  const allVisibleSelected =
    visibleSegments.length > 0 && visibleSegments.every((segment) => selectedSegments.has(segment.id))
  const selectedDuration = activeTranscript
    ? activeTranscript.segments
        .filter((segment) => selectedSegments.has(segment.id))
        .reduce((sum, segment) => sum + (segment.end - segment.start), 0)
    : 0
  const projectDuration = timelineDuration(clips)
  const ollamaModels = capabilities?.ollama.models ?? []
  const modelOptions =
    settings && !ollamaModels.includes(settings.ollamaModel)
      ? [settings.ollamaModel, ...ollamaModels]
      : ollamaModels

  const toggleSegment = (id: string): void => {
    setSelectedSegments((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleAllVisible = (): void => {
    setSelectedSegments((current) => {
      const next = new Set(current)
      if (allVisibleSelected) visibleSegments.forEach((segment) => next.delete(segment.id))
      else visibleSegments.forEach((segment) => next.add(segment.id))
      return next
    })
  }

  const toggleSuggestion = (id: string): void => {
    setSelectedSuggestions((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="modal ai-dialog" role="dialog" aria-modal="true" aria-label="AI 剪辑">
        <div className="modal-header">
          <div className="ai-title">
            <span className="ai-title-icon">
              <Icon name="sparkles" size={17} />
            </span>
            <div>
              <h3>AI 剪辑</h3>
              <span className="ai-subtitle">Whisper 转录 · CosyVoice 克隆 · Ollama 建议</span>
            </div>
          </div>
          <button className="icon-btn" onClick={close} disabled={busy} title="关闭">
            <Icon name="close" />
          </button>
        </div>

        <div className="ai-tabs">
          {TAB_LABELS.map((item) => (
            <button
              key={item.id}
              className={`ai-tab ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <Icon name={item.icon} size={14} />
              {item.label}
            </button>
          ))}
          <div className="ai-tabs-spacer" />
          <button
            className="btn ghost small"
            onClick={() => void loadCapabilities(true)}
            disabled={capsLoading}
            title="重新探测 Python / Ollama 环境"
          >
            <Icon name="refresh" size={13} className={capsLoading ? 'spin' : undefined} />
            {capsLoading ? '检测中…' : '重新检测'}
          </button>
        </div>

        <div className="modal-body ai-body">
          {capsError && <Note kind="bad" title="AI 环境检测失败">{capsError}</Note>}

          {tab === 'transcript' && (
            <>
              <section className="ai-card">
                <div className="ai-card-title">
                  <Icon name="mic" size={15} />
                  选择素材并转录
                </div>
                <div className="ai-form-grid">
                  <label className="field">
                    <span>素材（含音频）</span>
                    <select
                      value={selectedMediaPath}
                      onChange={(event) => setSelectedMediaPath(event.target.value)}
                      disabled={transcribeBusy}
                    >
                      {audioMedia.length === 0 && <option value="">项目中还没有含音频的素材</option>}
                      {audioMedia.map((media) => (
                        <option key={media.path} value={media.path}>
                          {mediaTitle(media)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Whisper 模型</span>
                    <select
                      value={settings?.whisperModel ?? 'small'}
                      onChange={(event) =>
                        void persistSettings({ whisperModel: event.target.value as WhisperModelId })
                      }
                      disabled={transcribeBusy}
                    >
                      {WHISPER_MODELS.map((model) => (
                        <option key={model.value} value={model.value}>
                          {model.label} · {model.hint}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>语言</span>
                    <select
                      value={settings?.whisperLanguage ?? 'auto'}
                      onChange={(event) => void persistSettings({ whisperLanguage: event.target.value })}
                      disabled={transcribeBusy}
                    >
                      {LANGUAGE_OPTIONS.map((language) => (
                        <option key={language.value} value={language.value}>
                          {language.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="ai-form-action">
                    {transcribeBusy ? (
                      <button className="btn" onClick={cancelTranscription}>
                        <Icon name="close" size={13} />
                        取消转录
                      </button>
                    ) : (
                      <button
                        className="btn primary"
                        onClick={() =>
                          void startTranscription(selectedMediaPath, 'main', Boolean(activeTranscript))
                        }
                        disabled={
                          !selectedMediaPath ||
                          !capabilities?.fasterWhisper.available ||
                          capsLoading
                        }
                        data-testid="ai-transcribe"
                      >
                        <Icon name="sparkles" size={14} />
                        {activeTranscript ? '重新转录' : '开始转录'}
                      </button>
                    )}
                  </div>
                </div>

                {capabilities && !capabilities.fasterWhisper.available && (
                  <Note kind="warn" title="未检测到 faster-whisper">
                    {capabilities.fasterWhisper.error ?? '请先安装转录依赖。'}
                    <div className="ai-code">node scripts/setup-ai.mjs</div>
                    安装后点击右上角「重新检测」。模型会在首次转录时自动下载。
                  </Note>
                )}
                {capabilities?.fasterWhisper.available && (
                  <div className="ai-status-row">
                    <span className="ai-chip ok">
                      <Icon name="check" size={11} />
                      faster-whisper {capabilities.fasterWhisper.version}
                    </span>
                    <span className="ai-chip">
                      Python {capabilities.python.version ?? '—'}
                      {capabilities.python.command ? ` · ${capabilities.python.command}` : ''}
                    </span>
                    <span className="ai-chip">
                      {capabilities.cosyvoice.cuda ? 'CUDA 可用' : 'CPU 模式'}
                    </span>
                  </div>
                )}
                <ProgressLine progress={transcribeProgress} />
                {transcribeError && <Note kind="bad">{transcribeError}</Note>}
              </section>

              {activeTranscript ? (
                <section className="ai-card transcript-card">
                  <div className="ai-card-title">
                    <Icon name="film" size={15} />
                    {activeTranscript.mediaName}
                    <span className="panel-count">{activeTranscript.segments.length} 段</span>
                    <span className="ai-chip">
                      {activeTranscript.language}
                      {activeTranscript.languageProbability
                        ? ` ${(activeTranscript.languageProbability * 100).toFixed(0)}%`
                        : ''}
                    </span>
                    <span className="ai-chip">{formatDuration(activeTranscript.duration)}</span>
                  </div>

                  <div className="ai-toolbar">
                    <input
                      className="ai-search"
                      placeholder="搜索转录文本…"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    <button className="btn ghost small" onClick={toggleAllVisible}>
                      {allVisibleSelected ? '取消全选' : '全选可见'}
                    </button>
                    <span className="ai-selection">
                      已选 {selectedSegments.size} 段 · {selectedDuration.toFixed(1)} 秒
                    </span>
                    <div className="ai-toolbar-spacer" />
                    <button className="btn small" onClick={removeSelectedSegments} disabled={selectedSegments.size === 0}>
                      <Icon name="scissors" size={13} />
                      删除所选
                    </button>
                    <button className="btn small" onClick={addSelectedAsChapters} disabled={selectedSegments.size === 0}>
                      <Icon name="flag" size={13} />
                      设为章节
                    </button>
                    <button className="btn small accent" onClick={removeFillers}>
                      <Icon name="sparkles" size={13} />
                      删除填充词
                    </button>
                  </div>

                  <div className="transcript-list">
                    {visibleSegments.map((segment) => (
                      <div
                        key={segment.id}
                        className={`transcript-row ${
                          selectedSegments.has(segment.id) ? 'selected' : ''
                        }`}
                        onClick={() => seekToSource(segment.start)}
                      >
                        <input
                          type="checkbox"
                          checked={selectedSegments.has(segment.id)}
                          onChange={() => toggleSegment(segment.id)}
                          onClick={(event) => event.stopPropagation()}
                          aria-label="选择转录段落"
                        />
                        <span className="transcript-time mono">{formatDuration(segment.start)}</span>
                        <span className="transcript-text">{segment.text}</span>
                      </div>
                    ))}
                    {filteredSegments.length > visibleSegments.length && (
                      <div className="ai-list-note">
                        共 {filteredSegments.length} 段，仅显示前 {visibleSegments.length} 段，请使用搜索缩小范围。
                      </div>
                    )}
                    {filteredSegments.length === 0 && <div className="ai-empty">没有匹配的转录文本</div>}
                  </div>
                </section>
              ) : (
                <section className="ai-card ai-empty-card">
                  <Icon name="mic" size={26} />
                  <p>选择素材后点击「开始转录」，即可按句子粗剪、删除填充词。</p>
                  <span>转录结果会缓存到本地，重复打开无需重新识别。</span>
                </section>
              )}

              <section className="ai-card">
                <div className="ai-card-title">
                  <Icon name="waveform" size={15} />
                  一键删除静音
                  <span className="ai-card-hint">针对所选素材；时间轴上的「删静音」按钮使用默认参数</span>
                </div>
                <div className="ai-silence-grid">
                  <label className="field">
                    <span>静音阈值</span>
                    <div className="ai-number">
                      <input
                        type="number"
                        min={-80}
                        max={-5}
                        step={1}
                        value={silence.noiseDb}
                        onChange={(event) =>
                          setSilence((current) => ({ ...current, noiseDb: Number(event.target.value) }))
                        }
                      />
                      <em>dB</em>
                    </div>
                  </label>
                  <label className="field">
                    <span>最短静音</span>
                    <div className="ai-number">
                      <input
                        type="number"
                        min={0.1}
                        max={10}
                        step={0.05}
                        value={silence.minSilenceSec}
                        onChange={(event) =>
                          setSilence((current) => ({
                            ...current,
                            minSilenceSec: Number(event.target.value)
                          }))
                        }
                      />
                      <em>秒</em>
                    </div>
                  </label>
                  <label className="field">
                    <span>保留余量</span>
                    <div className="ai-number">
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.01}
                        value={silence.paddingSec}
                        onChange={(event) =>
                          setSilence((current) => ({ ...current, paddingSec: Number(event.target.value) }))
                        }
                      />
                      <em>秒</em>
                    </div>
                  </label>
                  <div className="ai-form-action">
                    <button
                      className="btn"
                      onClick={() => void detectAndRemoveSilence()}
                      disabled={silenceBusy || !selectedMediaPath}
                    >
                      <Icon name="waveform" size={13} />
                      {silenceBusy ? '检测中…' : '检测并删除静音'}
                    </button>
                  </div>
                </div>
                <div className="ai-card-hint">
                  静音检测使用 FFmpeg，无需 Whisper / Python。删除前会在两端保留余量。
                </div>
              </section>
            </>
          )}

          {tab === 'voice' && (
            <>
              <section className="ai-card">
                <div className="ai-card-title">
                  <Icon name="waveform" size={15} />
                  CosyVoice 声音克隆
                  <div className="ai-toolbar-spacer" />
                  {capabilities?.cosyvoice.available ? (
                    <span className="ai-chip ok">
                      <Icon name="check" size={11} />
                      可用 {capabilities.cosyvoice.version ?? ''}
                    </span>
                  ) : (
                    <span className="ai-chip bad">未就绪</span>
                  )}
                </div>
                {!capabilities?.cosyvoice.available && (
                  <Note kind="warn" title="声音克隆环境未就绪">
                    {capabilities?.cosyvoice.error ?? '正在检测 CosyVoice…'}
                    <div className="ai-code">
                      node scripts/setup-ai.mjs --tts
                      <br />
                      git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git
                    </div>
                    需要下载 CosyVoice2-0.5B 模型，并在下方填写模型目录（或设置 COSYVOICE_MODEL_DIR）。
                    详细步骤见 docs/ai.md。
                  </Note>
                )}
                {capabilities?.cosyvoice.available && (
                  <div className="ai-status-row">
                    <span className="ai-chip">
                      PyTorch {capabilities.cosyvoice.torch ? '已安装' : '缺失'}
                    </span>
                    <span className="ai-chip">
                      {capabilities.cosyvoice.cuda ? 'CUDA 加速' : 'CPU 推理'}
                    </span>
                    {capabilities.cosyvoice.modelDir && (
                      <span className="ai-chip" title={capabilities.cosyvoice.modelDir}>
                        模型已找到
                      </span>
                    )}
                    <span className="ai-chip">
                      ONNX Runtime {capabilities.onnxRuntime.available ? capabilities.onnxRuntime.version : '未安装'}
                    </span>
                  </div>
                )}
              </section>

              <section className="ai-card">
                <div className="ai-card-title">
                  <Icon name="mic" size={15} />
                  参考音频与文本
                  <span className="ai-card-hint">建议 3–30 秒、单人清晰说话；只取前 30 秒</span>
                </div>
                <div className="ai-form-grid">
                  <label className="field">
                    <span>参考素材</span>
                    <select
                      value={audioMedia.some((media) => media.path === referencePath) ? referencePath : '__custom__'}
                      onChange={(event) => {
                        if (event.target.value !== '__custom__') setReferencePath(event.target.value)
                      }}
                    >
                      {audioMedia.length === 0 && <option value="__custom__">项目中暂无含音频素材</option>}
                      {audioMedia.map((media) => (
                        <option key={media.path} value={media.path}>
                          {mediaTitle(media)}
                        </option>
                      ))}
                      {!audioMedia.some((media) => media.path === referencePath) && (
                        <option value="__custom__">
                          {referencePath ? `自定义：${referencePath}` : '选择参考素材'}
                        </option>
                      )}
                    </select>
                  </label>
                  <label className="field">
                    <span>模型目录</span>
                    <input
                      value={modelDir}
                      onChange={(event) => setModelDir(event.target.value)}
                      placeholder={capabilities?.cosyvoice.modelDir ?? '例如 D:\\models\\CosyVoice2-0.5B'}
                    />
                  </label>
                  <label className="field field-full">
                    <span>
                      参考音频对应的文字
                      {capabilities?.fasterWhisper.available && (
                        <button
                          className="link-btn ai-inline-link"
                          onClick={() => void startTranscription(referencePath, 'reference')}
                          disabled={referenceTranscribing || !referencePath}
                        >
                          {referenceTranscribing ? '识别中…' : '用 Whisper 自动识别'}
                        </button>
                      )}
                    </span>
                    <textarea
                      rows={2}
                      value={referenceText}
                      onChange={(event) => setReferenceText(event.target.value)}
                      placeholder="必须与参考音频前 30 秒的实际内容一致"
                    />
                  </label>
                </div>
                <ProgressLine progress={referenceProgress} />
              </section>

              <section className="ai-card">
                <div className="ai-card-title">
                  <Icon name="sparkles" size={15} />
                  要合成的文字
                  <span className="ai-card-hint">{ttsText.length}/5000</span>
                </div>
                <textarea
                  className="ai-textarea"
                  rows={5}
                  value={ttsText}
                  onChange={(event) => setTtsText(event.target.value.slice(0, 5000))}
                  placeholder="输入需要配音的文字，将使用参考音频的音色朗读。"
                />
                <div className="ai-toolbar">
                  <input
                    className="ai-input"
                    value={voiceName}
                    onChange={(event) => setVoiceName(event.target.value)}
                    placeholder="音色名称（保存后复用）"
                    maxLength={40}
                  />
                  <button
                    className="btn small"
                    onClick={() => void saveCurrentVoice()}
                    disabled={voiceSaving || !voiceName.trim() || !referenceText.trim() || !referencePath}
                  >
                    <Icon name="save" size={13} />
                    保存音色
                  </button>
                  {selectedVoiceId && (
                    <button className="btn small danger" onClick={() => void deleteSelectedVoice()}>
                      <Icon name="trash" size={13} />
                      删除音色
                    </button>
                  )}
                  <div className="ai-toolbar-spacer" />
                  <button
                    className="btn primary"
                    onClick={() => void generateTts()}
                    disabled={
                      ttsBusy ||
                      !capabilities?.cosyvoice.available ||
                      !ttsText.trim() ||
                      !referenceText.trim() ||
                      !referencePath
                    }
                    data-testid="ai-tts-generate"
                  >
                    <Icon name="waveform" size={14} />
                    {ttsBusy ? '合成中…' : '生成配音'}
                  </button>
                </div>
                <ProgressLine progress={ttsProgress} />
                {ttsError && <Note kind="bad">{ttsError}</Note>}
                {ttsResult && (
                  <div className="ai-result">
                    <div className="ai-result-head">
                      <Icon name="check" size={14} />
                      <span>
                        已生成 {formatDuration(ttsResult.durationSec)} · {ttsResult.sampleRate} Hz
                      </span>
                    </div>
                    <audio controls src={mediaUrl(ttsResult.path)} className="ai-audio" />
                    <div className="ai-toolbar">
                      <button
                        className="btn small"
                        onClick={() => {
                          void window.api.ai
                            .ttsSaveAs(ttsResult.path)
                            .catch((error) => pushToast('error', `另存失败：${errText(error)}`))
                        }}
                      >
                        <Icon name="download" size={13} />
                        另存为…
                      </button>
                      <button
                        className="btn ghost small"
                        onClick={() => void window.api.media.revealInFolder(ttsResult.path)}
                      >
                        <Icon name="folder" size={13} />
                        在文件夹中显示
                      </button>
                    </div>
                  </div>
                )}
              </section>

              {voices.length > 0 && (
                <section className="ai-card">
                  <div className="ai-card-title">
                    <Icon name="save" size={15} />
                    已保存音色
                  </div>
                  <div className="voice-list">
                    {voices.map((voice) => (
                      <div
                        key={voice.id}
                        className={`voice-row ${selectedVoiceId === voice.id ? 'selected' : ''}`}
                        onClick={() => applyVoice(voice)}
                      >
                        <span className="voice-name">{voice.name}</span>
                        <span className="voice-meta" title={voice.referenceAudioPath}>
                          {voice.referenceAudioPath.split(/[\\/]/).pop()}
                        </span>
                        <span className="voice-meta">
                          {voice.modelDir ? '自定义模型' : '默认模型'}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {tab === 'assistant' && (
            <>
              <section className="ai-card">
                <div className="ai-card-title">
                  <Icon name="bot" size={15} />
                  Ollama 本地模型
                  <div className="ai-toolbar-spacer" />
                  {capabilities?.ollama.available ? (
                    <span className="ai-chip ok">
                      <Icon name="check" size={11} />
                      已连接
                    </span>
                  ) : (
                    <span className="ai-chip bad">未连接</span>
                  )}
                </div>
                <div className="ai-form-grid">
                  <label className="field">
                    <span>服务地址</span>
                    <input
                      value={ollamaUrlDraft}
                      onChange={(event) => setOllamaUrlDraft(event.target.value)}
                      onBlur={() => {
                        if (settings && ollamaUrlDraft.trim() !== settings.ollamaUrl) {
                          void (async () => {
                            const next = await persistSettings({ ollamaUrl: ollamaUrlDraft.trim() })
                            if (next) await loadCapabilities(true)
                          })()
                        }
                      }}
                      placeholder="http://127.0.0.1:11434"
                    />
                  </label>
                  <label className="field">
                    <span>模型</span>
                    <select
                      value={settings?.ollamaModel ?? ''}
                      onChange={(event) => void persistSettings({ ollamaModel: event.target.value })}
                      disabled={!capabilities?.ollama.available}
                    >
                      {modelOptions.length === 0 && <option value="qwen2.5:7b">qwen2.5:7b</option>}
                      {modelOptions.map((model) => (
                        <option key={model} value={model}>
                          {model}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {!capabilities?.ollama.available && (
                  <Note kind="warn" title="Ollama 未连接">
                    {capabilities?.ollama.error ?? '正在检测…'}
                    <div className="ai-code">
                      下载安装 Ollama → ollama serve → ollama pull qwen2.5:7b
                    </div>
                    无法使用 AI 建议时可点击下方「规则建议」，使用静音空档和填充词规则。
                  </Note>
                )}
                {capabilities?.ollama.available && capabilities.ollama.models.length === 0 && (
                  <Note kind="warn" title="Ollama 中没有模型">
                    请先运行：<code>ollama pull qwen2.5:7b</code>
                  </Note>
                )}
              </section>

              <section className="ai-card">
                <div className="ai-card-title">
                  <Icon name="sparkles" size={15} />
                  生成剪辑建议
                </div>
                {activeTranscript ? (
                  <div className="ai-status-row">
                    <span className="ai-chip">
                      {activeTranscript.mediaName} · {activeTranscript.segments.length} 段
                    </span>
                    <span className="ai-chip">时间轴 {formatDuration(projectDuration)}</span>
                  </div>
                ) : (
                  <Note kind="info" title="还没有转录结果">
                    请先在「转录粗剪」中转录素材。AI 建议与规则引擎都基于转录文本。
                  </Note>
                )}
                <div className="ai-toolbar">
                  <button
                    className="btn primary"
                    onClick={() => void generateSuggestions()}
                    disabled={!activeTranscript || !capabilities?.ollama.available || assistBusy}
                  >
                    <Icon name="bot" size={14} />
                    {assistBusy ? '生成中…' : '用 Ollama 生成'}
                  </button>
                  <button className="btn" onClick={generateRuleSuggestions} disabled={!activeTranscript || assistBusy}>
                    <Icon name="sparkles" size={14} />
                    规则建议
                  </button>
                  <span className="ai-card-hint">
                    删除区间基于素材时间，应用时会映射到时间轴并整体前移。
                  </span>
                </div>
                {suggestionWarning && (
                  <Note kind="warn" title="AI 调用失败，已使用规则引擎">
                    {suggestionWarning}
                  </Note>
                )}
              </section>

              {suggestions.length > 0 && (
                <section className="ai-card">
                  <div className="ai-card-title">
                    <Icon name="check" size={15} />
                    建议列表
                    <span className="ai-chip">{suggestionSource === 'ollama' ? 'Ollama' : '规则引擎'}</span>
                    <div className="ai-toolbar-spacer" />
                    <span className="ai-selection">已选 {selectedSuggestions.size} / {suggestions.length}</span>
                    <button
                      className="btn ghost small"
                      onClick={() =>
                        setSelectedSuggestions(
                          selectedSuggestions.size === suggestions.length
                            ? new Set<string>()
                            : new Set(suggestions.map((item) => item.id))
                        )
                      }
                    >
                      {selectedSuggestions.size === suggestions.length ? '取消全选' : '全选'}
                    </button>
                  </div>
                  <div className="suggestion-list">
                    {suggestions.slice(0, 300).map((suggestion) => (
                      <label
                        key={suggestion.id}
                        className={`suggestion-row ${
                          selectedSuggestions.has(suggestion.id) ? 'selected' : ''
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selectedSuggestions.has(suggestion.id)}
                          onChange={() => toggleSuggestion(suggestion.id)}
                        />
                        <span className={`suggestion-type ${suggestion.type}`}>
                          {suggestion.type === 'delete' ? '删除' : '章节'}
                        </span>
                        <span className="suggestion-time mono">
                          {formatDuration(suggestionStart(suggestion))}
                          {suggestion.type === 'delete'
                            ? ` – ${formatDuration(suggestion.end)}`
                            : ''}
                        </span>
                        <span className="suggestion-body">
                          {suggestion.type === 'chapter' ? (
                            <strong>{suggestion.title}</strong>
                          ) : (
                            <span>{suggestion.reason}</span>
                          )}
                          {suggestion.type === 'chapter' && (
                            <span className="suggestion-reason">{suggestion.reason}</span>
                          )}
                        </span>
                      </label>
                    ))}
                  </div>
                  <div className="ai-toolbar">
                    <button
                      className="btn primary"
                      onClick={applySuggestions}
                      disabled={selectedSuggestions.size === 0}
                    >
                      <Icon name="check" size={14} />
                      应用选中建议
                    </button>
                    <span className="ai-card-hint">应用后可用 Ctrl+Z 整体撤销。</span>
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
