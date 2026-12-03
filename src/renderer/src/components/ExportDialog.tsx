import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import type {
  EncoderId,
  EncoderPreference,
  EncoderReport,
  ExportDoneEvent,
  ExportProgressEvent,
  ExportQuality
} from '@shared/types'
import { formatDuration, timelineDuration } from '@shared/timeline'
import { useEditor } from '@renderer/store/editor'
import { formatBytes } from '@renderer/lib/mediaUrl'
import { Icon } from './Icon'

interface ExportDialogProps {
  open: boolean
  onClose: () => void
}

type Step = 'config' | 'running' | 'done' | 'error'

const QUALITY_OPTIONS: { value: ExportQuality; label: string }[] = [
  { value: 'high', label: '高质量（较慢，CRF 更低）' },
  { value: 'balanced', label: '均衡（推荐）' },
  { value: 'fast', label: '快速（文件更小）' }
]

const ENCODER_CHOICES: { value: EncoderPreference; id: EncoderId; label: string }[] = [
  { value: 'auto', id: 'libx264', label: '自动选择' },
  { value: 'nvenc', id: 'h264_nvenc', label: 'NVIDIA NVENC' },
  { value: 'qsv', id: 'h264_qsv', label: 'Intel Quick Sync' },
  { value: 'amf', id: 'h264_amf', label: 'AMD AMF' },
  { value: 'cpu', id: 'libx264', label: '软件 H.264 (libx264)' }
]

function encoderLabel(report: EncoderReport | null, id: EncoderId | undefined): string {
  if (!id) return '—'
  if (id === 'libx264') return '软件 H.264 (libx264)'
  return report?.encoders.find((e) => e.id === id)?.label ?? id
}

export function ExportDialog({ open, onClose }: ExportDialogProps): ReactElement | null {
  const project = useEditor((s) => s.project)
  const setProgressBar = useEditor((s) => s.setProgressBar)
  const duration = timelineDuration(project.tracks[0]?.clips ?? [])
  const markerCount = project.markers.length

  const [step, setStep] = useState<Step>('config')
  const [report, setReport] = useState<EncoderReport | null>(null)
  const [reportError, setReportError] = useState<string | null>(null)
  const [loadingReport, setLoadingReport] = useState(false)
  const [outputPath, setOutputPath] = useState('')
  const [encoder, setEncoder] = useState<EncoderPreference>('auto')
  const [quality, setQuality] = useState<ExportQuality>(project.settings.quality)
  const [width, setWidth] = useState(project.settings.width)
  const [height, setHeight] = useState(project.settings.height)
  const [fps, setFps] = useState(project.settings.fps)
  const [includeChapters, setIncludeChapters] = useState(true)
  const [progress, setProgress] = useState<ExportProgressEvent | null>(null)
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null)
  const [doneEvent, setDoneEvent] = useState<ExportDoneEvent | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const jobIdRef = useRef<string | null>(null)

  const loadEncoders = useCallback(async (force = false): Promise<void> => {
    setLoadingReport(true)
    setReportError(null)
    try {
      const result = await window.api.exporter.encoders(force)
      setReport(result)
    } catch (error) {
      setReportError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoadingReport(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    let disposed = false
    const state = useEditor.getState()
    setStep('config')
    setProgress(null)
    setFallbackNotice(null)
    setDoneEvent(null)
    setErrorText(null)
    setStarting(false)
    setCancelling(false)
    jobIdRef.current = null
    setQuality(state.project.settings.quality)
    setWidth(state.project.settings.width)
    setHeight(state.project.settings.height)
    setFps(state.project.settings.fps)
    setIncludeChapters(state.project.markers.length > 0)
    setOutputPath('')
    void window.api.exporter.defaultOutputPath(state.project.name).then((path) => {
      if (!disposed) setOutputPath((current) => current || path)
    })
    void loadEncoders(false)
    return () => {
      disposed = true
    }
  }, [open, loadEncoders])

  useEffect(() => {
    if (!open) return
    const offProgress = window.api.exporter.onProgress((event) => {
      if (event.jobId === jobIdRef.current) setProgress(event)
    })
    const offDone = window.api.exporter.onDone((event) => {
      if (event.jobId !== jobIdRef.current) return
      setDoneEvent(event)
      setCancelling(false)
      if (event.ok) {
        setStep('done')
        useEditor.getState().pushToast({ kind: 'success', message: '导出完成' })
      } else if (event.error === '已取消导出') {
        setStep('config')
        setProgress(null)
        useEditor.getState().pushToast({ kind: 'info', message: '已取消导出' })
      } else {
        setStep('error')
        setErrorText(event.error ?? '导出失败')
      }
    })
    const offFallback = window.api.exporter.onFallback((event) => {
      if (event.jobId !== jobIdRef.current) return
      setFallbackNotice(
        `${encoderLabel(report, event.from)} 导出失败，已自动回退到 ${encoderLabel(report, event.to)}`
      )
    })
    return () => {
      offProgress()
      offDone()
      offFallback()
    }
  }, [open, report])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && step !== 'running' && !starting) {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, step, starting, onClose])

  const resolutionOptions = useMemo(() => {
    const map = new Map<string, string>()
    const add = (w: number, h: number, tag?: string): void => {
      if (w < 16 || h < 16) return
      map.set(`${w}x${h}`, `${w}×${h}${tag ? ` · ${tag}` : ''}`)
    }
    add(project.settings.width, project.settings.height, '项目设置')
    add(1920, 1080, '1080p')
    add(1280, 720, '720p')
    add(854, 480, '480p')
    return Array.from(map.entries()).map(([value, label]) => ({ value, label }))
  }, [project.settings.width, project.settings.height])

  const fpsOptions = useMemo(() => {
    return Array.from(new Set([project.settings.fps, 24, 25, 30, 50, 60])).sort((a, b) => a - b)
  }, [project.settings.fps])

  if (!open) return null

  const close = (): void => {
    if (step === 'running' || starting) return
    onClose()
  }

  const startExport = async (): Promise<void> => {
    const state = useEditor.getState()
    const clips = state.project.tracks[0]?.clips ?? []
    if (clips.length === 0) {
      setErrorText('时间轴为空，无法导出')
      return
    }
    if (!outputPath.trim()) {
      setErrorText('请选择导出文件路径')
      return
    }
    if (!outputPath.toLowerCase().endsWith('.mp4')) {
      setErrorText('导出文件必须使用 .mp4 扩展名')
      return
    }
    const request = {
      project: {
        ...state.project,
        settings: { ...state.project.settings, width, height, fps, quality }
      },
      outputPath,
      encoder,
      quality,
      width,
      height,
      fps,
      includeChapters: includeChapters && markerCount > 0
    }
    setStarting(true)
    setErrorText(null)
    try {
      const result = await window.api.exporter.start(request)
      jobIdRef.current = result.jobId
      state.setSettings({ width, height, fps, quality })
      setStep('running')
      setProgress({
        jobId: result.jobId,
        percent: 0,
        timeSec: 0,
        durationSec: duration,
        speed: null,
        fps: null,
        bitrateKbps: null
      })
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error))
      setStep('config')
    } finally {
      setStarting(false)
    }
  }

  const cancelExport = async (): Promise<void> => {
    const jobId = jobIdRef.current
    if (!jobId) return
    setCancelling(true)
    try {
      await window.api.exporter.cancel(jobId)
    } catch {
      setCancelling(false)
    }
  }

  const preferredLabel = report ? encoderLabel(report, report.preferred) : '检测中…'
  const percent = Math.round((progress?.percent ?? 0) * 10) / 10

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="modal export-dialog" data-testid="export-dialog">
        <div className="modal-header">
          <h3>
            {step === 'config' && '导出视频'}
            {step === 'running' && '正在导出'}
            {step === 'done' && '导出完成'}
            {step === 'error' && '导出失败'}
          </h3>
          <button className="icon-btn" onClick={close} disabled={step === 'running' || starting} title="关闭">
            <Icon name="close" />
          </button>
        </div>

        {step === 'config' && (
          <>
            <div className="modal-body export-config">
              <label className="field full">
                <span>输出文件</span>
                <div className="path-row">
                  <input
                    value={outputPath}
                    onChange={(e) => setOutputPath(e.target.value)}
                    spellCheck={false}
                    data-testid="export-output-path"
                  />
                  <button
                    className="btn"
                    onClick={async () => {
                      const selected = await window.api.exporter.chooseOutputPath(outputPath)
                      if (selected) setOutputPath(selected)
                    }}
                    data-testid="export-browse"
                  >
                    <Icon name="folder" size={14} />
                    浏览
                  </button>
                </div>
              </label>

              <div className="field-grid">
                <label className="field">
                  <span>分辨率</span>
                  <select
                    value={`${width}x${height}`}
                    onChange={(e) => {
                      const [w, h] = e.target.value.split('x').map(Number)
                      setWidth(w)
                      setHeight(h)
                    }}
                  >
                    {resolutionOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>帧率</span>
                  <select value={fps} onChange={(e) => setFps(Number(e.target.value))}>
                    {fpsOptions.map((option) => (
                      <option key={option} value={option}>
                        {option} fps
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>质量</span>
                  <select value={quality} onChange={(e) => setQuality(e.target.value as ExportQuality)}>
                    {QUALITY_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="field">
                  <span>章节元数据</span>
                  <label className={`checkbox-row ${markerCount === 0 ? 'disabled' : ''}`}>
                    <input
                      type="checkbox"
                      checked={includeChapters && markerCount > 0}
                      disabled={markerCount === 0}
                      onChange={(e) => setIncludeChapters(e.target.checked)}
                    />
                    写入 MP4 章节（{markerCount} 个）
                  </label>
                </div>
                <div className="field">
                  <span>进度条图层</span>
                  <label className="checkbox-row" title="修改会同步到项目，可在顶部「进度条」面板调整样式">
                    <input
                      type="checkbox"
                      checked={project.progressBar.enabled}
                      onChange={(e) => setProgressBar({ enabled: e.target.checked })}
                      data-testid="export-progress-toggle"
                    />
                    {project.progressBar.enabled ? '烧录到视频画面' : '不烧录'}
                  </label>
                </div>
              </div>

              <div className="field full">
                <span>视频编码器</span>
                <div className="encoder-grid">
                  {ENCODER_CHOICES.map((choice) => {
                    const descriptor = report?.encoders.find((e) => e.id === choice.id)
                    const isAuto = choice.value === 'auto'
                    const available = isAuto ? Boolean(report) : descriptor?.available
                    const checked = encoder === choice.value
                    return (
                      <label
                        key={choice.value}
                        className={`encoder-option ${checked ? 'checked' : ''} ${!available ? 'disabled' : ''}`}
                        title={!available && descriptor?.error ? descriptor.error : undefined}
                      >
                        <input
                          type="radio"
                          name="encoder"
                          value={choice.value}
                          checked={checked}
                          disabled={!available}
                          onChange={() => setEncoder(choice.value)}
                        />
                        <span className="encoder-name">
                          {isAuto ? `自动（${preferredLabel}）` : choice.label}
                        </span>
                        {!isAuto && descriptor && (
                          <span className={`encoder-state ${descriptor.available ? 'ok' : 'bad'}`}>
                            {descriptor.available ? '可用' : '不可用'}
                          </span>
                        )}
                        {isAuto && report && (
                          <span className="encoder-state ok">失败自动回退</span>
                        )}
                      </label>
                    )
                  })}
                </div>
                <div className="encoder-note">
                  {loadingReport && <span>正在检测硬件编码能力…</span>}
                  {!loadingReport && report && (
                    <>
                      <span className="mono encoder-ffmpeg">{report.ffmpegVersion}</span>
                      <button
                        className="link-btn"
                        onClick={() => void loadEncoders(true)}
                        type="button"
                      >
                        重新检测
                      </button>
                    </>
                  )}
                  {!loadingReport && reportError && (
                    <span className="error-inline">
                      FFmpeg 不可用：{reportError}
                      <button
                        className="link-btn"
                        style={{ marginLeft: 8 }}
                        onClick={() => void loadEncoders(true)}
                        type="button"
                      >
                        重试检测
                      </button>
                    </span>
                  )}
                </div>
              </div>

              {fallbackNotice && (
                <div className="notice warn">
                  <Icon name="warn" size={14} />
                  {fallbackNotice}
                </div>
              )}
              {errorText && (
                <div className="notice error" data-testid="export-error">
                  <Icon name="alert" size={14} />
                  <span>{errorText}</span>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <span className="footer-hint">
                片长 {formatDuration(duration)} · H.264 / AAC · MP4
              </span>
              <button className="btn" onClick={close}>
                取消
              </button>
              <button
                className="btn primary"
                onClick={() => void startExport()}
                disabled={starting || loadingReport || Boolean(reportError) || duration <= 0}
                data-testid="export-start"
              >
                <Icon name="download" size={15} />
                {starting ? '准备中…' : '开始导出'}
              </button>
            </div>
          </>
        )}

        {step === 'running' && (
          <>
            <div className="modal-body export-progress" data-testid="export-progress">
              <div className="progress-percent">{percent.toFixed(0)}%</div>
              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${Math.min(100, percent)}%` }} />
              </div>
              <div className="progress-stats">
                <span>
                  已编码 {formatDuration(progress?.timeSec ?? 0)} / {formatDuration(progress?.durationSec ?? duration)}
                </span>
                <span>{progress?.speed ? `速度 ${progress.speed}` : '正在启动…'}</span>
                <span>{progress?.fps ? `${Math.round(progress.fps)} fps` : ''}</span>
                <span>{progress?.bitrateKbps ? `${progress.bitrateKbps} kbps` : ''}</span>
              </div>
              <div className="progress-note">
                正在使用 {encoder === 'auto' ? '自动编码器' : ENCODER_CHOICES.find((c) => c.value === encoder)?.label}
                ，请勿关闭应用。
              </div>
              {fallbackNotice && (
                <div className="notice warn">
                  <Icon name="warn" size={14} />
                  {fallbackNotice}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <span className="footer-hint">导出任务在独立 FFmpeg 进程中运行</span>
              <button
                className="btn danger"
                onClick={() => void cancelExport()}
                disabled={cancelling}
                data-testid="export-cancel"
              >
                {cancelling ? '正在取消…' : '取消导出'}
              </button>
            </div>
          </>
        )}

        {step === 'done' && doneEvent?.ok && (
          <>
            <div className="modal-body export-result" data-testid="export-success">
              <div className="result-icon ok">
                <Icon name="check" size={28} />
              </div>
              <h4>视频已导出</h4>
              <p className="result-path mono">{doneEvent.outputPath}</p>
              <div className="result-stats">
                <span>编码器：{encoderLabel(report, doneEvent.encoder)}</span>
                <span>文件大小：{formatBytes(doneEvent.fileSize)}</span>
                <span>耗时：{formatDuration((doneEvent.durationMs ?? 0) / 1000)}</span>
              </div>
              {doneEvent.logPath && <p className="result-log">日志：{doneEvent.logPath}</p>}
            </div>
            <div className="modal-footer">
              <button className="btn ghost" onClick={() => setStep('config')}>
                再次导出
              </button>
              <button
                className="btn"
                onClick={() => doneEvent.outputPath && void window.api.media.revealInFolder(doneEvent.outputPath)}
              >
                <Icon name="folder" size={14} />
                打开文件夹
              </button>
              <button className="btn primary" onClick={onClose}>
                完成
              </button>
            </div>
          </>
        )}

        {step === 'error' && (
          <>
            <div className="modal-body export-result">
              <div className="result-icon bad">
                <Icon name="alert" size={28} />
              </div>
              <h4>导出未完成</h4>
              <pre className="error-block">{errorText}</pre>
              {doneEvent?.logPath && <p className="result-log">完整日志：{doneEvent.logPath}</p>}
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={onClose}>
                关闭
              </button>
              <button className="btn primary" onClick={() => setStep('config')}>
                返回设置
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
