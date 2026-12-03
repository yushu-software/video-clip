import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from 'react'
import type { ProgressBarSegment, ProgressBarSettings } from '@shared/types'
import {
  MAX_PROGRESS_BAR_SEGMENTS,
  defaultProgressBarSettings,
  nextSegmentRange,
  segmentsFromChapters
} from '@shared/progressBar'
import { newId } from '@shared/project'
import { formatDuration, timelineDuration } from '@shared/timeline'
import { useEditor } from '@renderer/store/editor'
import { useElementSize } from '@renderer/lib/elementSize'
import { Icon } from './Icon'
import { ProgressBarOverlay } from './ProgressBarOverlay'

interface ProgressBarDialogProps {
  open: boolean
  onClose: () => void
}

function fileName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath
}

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function ColorField({
  label,
  value,
  onChange
}: {
  label: string
  value: string
  onChange: (value: string) => void
}): ReactElement {
  return (
    <label className="field pb-color-field">
      <span>{label}</span>
      <div className="pb-color-control">
        <input type="color" value={value} onChange={(event) => onChange(event.target.value)} />
        <span className="mono">{value.toUpperCase()}</span>
      </div>
    </label>
  )
}

function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  onCommit,
  disabled
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onCommit: (value: number) => void
  disabled?: boolean
}): ReactElement {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => {
    setDraft(String(value))
  }, [value])

  const commit = (): void => {
    const parsed = parseFloat(draft)
    if (!Number.isFinite(parsed)) {
      setDraft(String(value))
      return
    }
    const next = Math.min(max, Math.max(min, parsed))
    setDraft(String(next))
    onCommit(next)
  }

  return (
    <label className="field">
      <span>{label}</span>
      <div className="pb-number-row">
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
        />
        {unit && <em>{unit}</em>}
      </div>
    </label>
  )
}

function SegmentRow({
  segment,
  index,
  selected,
  duration,
  onSelect,
  onChange,
  onDelete
}: {
  segment: ProgressBarSegment
  index: number
  selected: boolean
  duration: number
  onSelect: () => void
  onChange: (patch: Partial<Pick<ProgressBarSegment, 'start' | 'end' | 'text'>>) => void
  onDelete: () => void
}): ReactElement {
  const [title, setTitle] = useState(segment.text)
  const [start, setStart] = useState(segment.start.toFixed(2))
  const [end, setEnd] = useState(segment.end.toFixed(2))

  useEffect(() => {
    setTitle(segment.text)
    setStart(segment.start.toFixed(2))
    setEnd(segment.end.toFixed(2))
  }, [segment.id, segment.text, segment.start, segment.end])

  const commitText = (): void => {
    const next = title.trim()
    if (!next) {
      setTitle(segment.text)
      return
    }
    if (next !== segment.text) onChange({ text: next })
  }

  const commitStart = (): void => {
    const parsed = parseFloat(start)
    if (!Number.isFinite(parsed)) {
      setStart(segment.start.toFixed(2))
      return
    }
    const next = Math.min(
      Math.max(0, parsed),
      Math.max(0, Math.min(segment.end - 0.01, duration - 0.01))
    )
    setStart(next.toFixed(2))
    if (Math.abs(next - segment.start) > 0.0005) onChange({ start: next })
  }

  const commitEnd = (): void => {
    const parsed = parseFloat(end)
    if (!Number.isFinite(parsed)) {
      setEnd(segment.end.toFixed(2))
      return
    }
    const next = Math.max(
      Math.min(segment.start + 0.01, duration),
      Math.min(parsed, duration)
    )
    setEnd(next.toFixed(2))
    if (Math.abs(next - segment.end) > 0.0005) onChange({ end: next })
  }

  return (
    <div
      className={`pb-segment-row ${selected ? 'selected' : ''}`}
      onClick={onSelect}
      data-testid="pb-segment-row"
    >
      <span className="pb-segment-index mono">{index + 1}</span>
      <input
        className="pb-segment-num"
        type="number"
        min={0}
        max={Math.max(0, duration)}
        step={0.1}
        value={start}
        onChange={(event) => setStart(event.target.value)}
        onBlur={commitStart}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            setStart(segment.start.toFixed(2))
            event.currentTarget.blur()
          }
        }}
        title="分段开始时间（秒）"
        aria-label={`第 ${index + 1} 段开始时间`}
      />
      <input
        className="pb-segment-num"
        type="number"
        min={0}
        max={Math.max(0, duration)}
        step={0.1}
        value={end}
        onChange={(event) => setEnd(event.target.value)}
        onBlur={commitEnd}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            setEnd(segment.end.toFixed(2))
            event.currentTarget.blur()
          }
        }}
        title="分段结束时间（秒）"
        aria-label={`第 ${index + 1} 段结束时间`}
      />
      <input
        className="pb-segment-text"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={commitText}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            setTitle(segment.text)
            event.currentTarget.blur()
          }
        }}
        maxLength={60}
        aria-label={`第 ${index + 1} 段文字`}
      />
      <button
        className="icon-btn small danger-hover"
        title="删除该分段"
        onClick={(event) => {
          event.stopPropagation()
          onDelete()
        }}
      >
        <Icon name="close" size={12} />
      </button>
    </div>
  )
}

export function ProgressBarDialog({ open, onClose }: ProgressBarDialogProps): ReactElement | null {
  const project = useEditor((s) => s.project)
  const playhead = useEditor((s) => s.playhead)
  const setProgressBar = useEditor((s) => s.setProgressBar)
  const pushToast = useEditor((s) => s.pushToast)
  const settings = project.progressBar
  const duration = timelineDuration(project.tracks[0]?.clips ?? [])
  const segments = settings.segments

  const [previewRatio, setPreviewRatio] = useState(0.5)
  const [defaultFont, setDefaultFont] = useState<string | null>(null)
  const [picking, setPicking] = useState<'icon' | 'font' | null>(null)
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const previewSize = useElementSize(previewRef, open)

  const previewFrame = useMemo(() => {
    const width = previewSize.width
    const height = previewSize.height
    if (width <= 0 || height <= 0) return null
    const aspect = project.settings.width / project.settings.height
    if (!Number.isFinite(aspect) || aspect <= 0) return null
    let frameWidth = width
    let frameHeight = width / aspect
    if (frameHeight > height) {
      frameHeight = height
      frameWidth = height * aspect
    }
    return {
      left: (width - frameWidth) / 2,
      top: (height - frameHeight) / 2,
      width: frameWidth,
      height: frameHeight
    }
  }, [previewSize, project.settings.width, project.settings.height])

  useEffect(() => {
    if (!open) return
    void window.api.progressBar
      .defaultFont()
      .then(setDefaultFont)
      .catch(() => setDefaultFont(null))
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !picking) {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, picking, onClose])

  if (!open) return null

  const update = (patch: Partial<ProgressBarSettings>): void => setProgressBar(patch)

  const setSegments = (next: ProgressBarSegment[]): void => {
    update({ segments: next })
  }

  const updateSegment = (
    id: string,
    patch: Partial<Pick<ProgressBarSegment, 'start' | 'end' | 'text'>>
  ): void => {
    setSegments(segments.map((segment) => (segment.id === id ? { ...segment, ...patch } : segment)))
  }

  const deleteSegment = (id: string): void => {
    setSegments(segments.filter((segment) => segment.id !== id))
    if (selectedSegmentId === id) setSelectedSegmentId(null)
  }

  const addSegment = (): void => {
    if (duration <= 0.05) {
      pushToast({ kind: 'info', message: '时间轴为空，无法添加分段' })
      return
    }
    if (segments.length >= MAX_PROGRESS_BAR_SEGMENTS) {
      pushToast({ kind: 'info', message: `最多支持 ${MAX_PROGRESS_BAR_SEGMENTS} 个分段` })
      return
    }
    const range = nextSegmentRange(segments, duration)
    if (!range) {
      pushToast({ kind: 'info', message: '当前分段已覆盖到片尾，无法添加新行' })
      return
    }
    const segment: ProgressBarSegment = {
      id: newId(),
      start: range.start,
      end: range.end,
      text: `分段 ${segments.length + 1}`
    }
    setSegments([...segments, segment])
    setSelectedSegmentId(segment.id)
  }

  const deleteLastSegment = (): void => {
    if (segments.length === 0) return
    const removed = segments[segments.length - 1]
    setSegments(segments.slice(0, -1))
    if (selectedSegmentId === removed.id) setSelectedSegmentId(null)
  }

  const clearSegments = (): void => {
    if (segments.length === 0) return
    setSegments([])
    setSelectedSegmentId(null)
    pushToast({ kind: 'info', message: '分段表格已清空' })
  }

  const importChapters = (): void => {
    const imported = segmentsFromChapters(project.markers, duration, '片头')
    if (imported.length === 0) {
      pushToast({ kind: 'info', message: '项目还没有章节，请先添加章节或手动添加分段' })
      return
    }
    setSegments(imported)
    setSelectedSegmentId(imported[0]?.id ?? null)
    pushToast({ kind: 'success', message: `已从章节导入 ${imported.length} 个分段` })
  }

  const pickAsset = async (kind: 'icon' | 'font'): Promise<void> => {
    setPicking(kind)
    try {
      const selected = await window.api.progressBar.pickAsset(kind)
      if (!selected) return
      if (kind === 'font') update({ fontPath: selected })
      else update({ iconPath: selected, showIcon: true })
    } catch (error) {
      pushToast({ kind: 'error', message: `选择文件失败：${errText(error)}` })
    } finally {
      setPicking(null)
    }
  }

  const reset = (): void => {
    setProgressBar({ ...defaultProgressBarSettings(settings.enabled) })
    pushToast({ kind: 'info', message: '进度条样式已恢复默认' })
  }

  const usePlayhead = (): void => {
    if (duration > 0) setPreviewRatio(Math.min(1, Math.max(0, playhead / duration)))
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal progress-bar-dialog" role="dialog" aria-modal="true" data-testid="progress-bar-dialog">
        <div className="modal-header">
          <div className="ai-title">
            <span className="ai-title-icon progress-icon-tile">
              <Icon name="progress" size={17} />
            </span>
            <div>
              <h3>进度条图层</h3>
              <span className="ai-subtitle">配置后实时叠加在预览画面，导出时烧录进视频</span>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <Icon name="close" />
          </button>
        </div>

        <div className="modal-body pb-body">
          <section className="pb-preview-card">
            <div className="pb-preview-toolbar">
              <label className="checkbox-row pb-enable">
                <input
                  type="checkbox"
                  checked={settings.enabled}
                  onChange={(event) => update({ enabled: event.target.checked })}
                  data-testid="progress-enable"
                />
                启用进度条图层
              </label>
              <div className="pb-preview-progress">
                <span className="pb-preview-label">预览进度</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(previewRatio * 100)}
                  onChange={(event) => setPreviewRatio(Number(event.target.value) / 100)}
                  aria-label="预览进度"
                />
                <span className="mono">{Math.round(previewRatio * 100)}%</span>
                <button className="link-btn" onClick={usePlayhead} type="button">
                  使用播放头 {formatDuration(playhead)}
                </button>
              </div>
              <div className="pb-preview-spacer" />
              {!settings.enabled && <span className="ai-chip bad">未启用</span>}
              <span className="ai-chip">
                输出 {project.settings.width}×{project.settings.height}
              </span>
            </div>

            <div
              className="pb-preview-stage"
              ref={previewRef}
              style={{ aspectRatio: `${project.settings.width} / ${project.settings.height}` }}
            >
              <div className="pb-preview-backdrop">
                <Icon name="film" size={22} />
                <span>视频画面预览</span>
              </div>
              {previewFrame && (
                <div className="pb-preview-frame" style={previewFrame}>
                  <ProgressBarOverlay
                    settings={settings}
                    duration={duration}
                    ratio={previewRatio}
                    width={previewFrame.width}
                    height={previewFrame.height}
                  />
                </div>
              )}
            </div>
            <div className="pb-preview-hint">
              尺寸以 1080p 为基准等比缩放；导出分辨率变化时进度条比例保持不变。
            </div>
          </section>

          <section className="ai-card">
            <div className="ai-card-title">
              <Icon name="flag" size={15} />
              分段设置
              <span className="panel-count">{segments.length}</span>
              <div className="ai-toolbar-spacer" />
              <button
                className="btn small"
                onClick={importChapters}
                type="button"
                title="用项目章节替换当前分段表格"
                data-testid="progress-import-chapters"
              >
                <Icon name="flag" size={13} />
                从章节导入
              </button>
            </div>
            <div className="pb-segment-note">
              直接编辑开始时间、结束时间和文字内容。「添加行」会从当前最大结束时间补到片尾；
              已覆盖片尾时无法继续添加。
            </div>
            <div className="pb-segment-head">
              <span>#</span>
              <span>开始（秒）</span>
              <span>结束（秒）</span>
              <span>文本内容</span>
              <span />
            </div>
            {segments.length === 0 ? (
              <div className="ai-empty">
                表格为空。点击下方「添加行」手动填写，或「从章节导入」使用项目章节。
              </div>
            ) : (
              <div className="pb-segment-list">
                {segments.map((segment, index) => (
                  <SegmentRow
                    key={segment.id}
                    segment={segment}
                    index={index}
                    selected={selectedSegmentId === segment.id}
                    duration={duration}
                    onSelect={() => setSelectedSegmentId(segment.id)}
                    onChange={(patch) => updateSegment(segment.id, patch)}
                    onDelete={() => deleteSegment(segment.id)}
                  />
                ))}
              </div>
            )}
            <div className="pb-segment-actions">
              <button
                className="btn small"
                onClick={addSegment}
                type="button"
                data-testid="progress-add-row"
              >
                <Icon name="plus" size={13} />
                添加行
              </button>
              <button
                className="btn small"
                onClick={deleteLastSegment}
                type="button"
                disabled={segments.length === 0}
                data-testid="progress-delete-last"
              >
                删除最后一行
              </button>
              <button
                className="btn small"
                onClick={clearSegments}
                type="button"
                disabled={segments.length === 0}
                data-testid="progress-clear-rows"
              >
                清空表格
              </button>
              <div className="ai-toolbar-spacer" />
              <span className="ai-card-hint">最多 {MAX_PROGRESS_BAR_SEGMENTS} 行 · 可按行独立编辑</span>
            </div>
          </section>

          <section className="ai-card">
            <div className="ai-card-title">
              <Icon name="settings" size={15} />
              基本样式
              <span className="ai-card-hint">宽度随画面自适应，高度/边距/字号按导出画面缩放</span>
            </div>
            <div className="pb-style-grid">
              <label className="field">
                <span>位置</span>
                <select
                  value={settings.position}
                  onChange={(event) => update({ position: event.target.value as 'top' | 'bottom' })}
                >
                  <option value="bottom">底部</option>
                  <option value="top">顶部</option>
                </select>
              </label>
              <label className="field">
                <span>宽度</span>
                <input
                  value="自适应（100%）"
                  readOnly
                  disabled
                  title="与画面等宽，随导出分辨率自动变化"
                />
              </label>
              <NumberField
                label="高度"
                value={settings.heightPx}
                min={4}
                max={720}
                unit="px"
                onCommit={(value) => update({ heightPx: value })}
              />
              <NumberField
                label={settings.position === 'top' ? '顶部边距' : '底部边距'}
                value={settings.marginPx}
                min={0}
                max={1080}
                unit="px"
                onCommit={(value) => update({ marginPx: value })}
              />
              <NumberField
                label="边框粗细"
                value={settings.borderWidthPx}
                min={0}
                max={200}
                unit="px"
                onCommit={(value) => update({ borderWidthPx: value })}
              />
              <NumberField
                label="圆角"
                value={settings.cornerRadiusPx}
                min={0}
                max={720}
                unit="px"
                onCommit={(value) => update({ cornerRadiusPx: value })}
              />
              <NumberField
                label="字号"
                value={settings.fontSizePx}
                min={4}
                max={240}
                unit="px"
                onCommit={(value) => update({ fontSizePx: value })}
              />
              <label className="checkbox-row pb-check">
                <input
                  type="checkbox"
                  checked={settings.reverse}
                  onChange={(event) => update({ reverse: event.target.checked })}
                />
                反向进度
              </label>
              <label className="checkbox-row pb-check">
                <input
                  type="checkbox"
                  checked={settings.showLabels}
                  onChange={(event) => update({ showLabels: event.target.checked })}
                />
                显示分段文字
              </label>
            </div>

            <div className="pb-color-grid">
              <ColorField
                label="进度条颜色"
                value={settings.fillColor}
                onChange={(value) => update({ fillColor: value })}
              />
              <ColorField
                label="背景颜色"
                value={settings.backgroundColor}
                onChange={(value) => update({ backgroundColor: value })}
              />
              <ColorField
                label="边框颜色"
                value={settings.borderColor}
                onChange={(value) => update({ borderColor: value })}
              />
              <ColorField
                label="分隔线颜色"
                value={settings.separatorColor}
                onChange={(value) => update({ separatorColor: value })}
              />
              <ColorField
                label="文字颜色"
                value={settings.textColor}
                onChange={(value) => update({ textColor: value })}
              />
            </div>

            <div className="pb-segment-note">
              圆角最大为条高的一半；边框粗细为 0 时隐藏。进度条颜色是渐变末端，左端会自动加深形成渐变。
            </div>
            <div className="pb-asset-row">
              <label className="field">
                <span>字体文件</span>
                <div className="path-row">
                  <input
                    value={settings.fontPath}
                    readOnly
                    placeholder={defaultFont ? `自动：${fileName(defaultFont)}` : '自动（系统字体）'}
                    title={settings.fontPath || defaultFont || undefined}
                  />
                  <button
                    className="btn small"
                    onClick={() => void pickAsset('font')}
                    disabled={picking !== null}
                  >
                    <Icon name="folder" size={13} />
                    选择字体
                  </button>
                  {settings.fontPath && (
                    <button className="btn small" onClick={() => update({ fontPath: '' })}>
                      自动
                    </button>
                  )}
                </div>
              </label>
            </div>
          </section>

          <section className="ai-card">
            <div className="ai-card-title">
              <Icon name="image" size={15} />
              图标
              <span className="ai-card-hint">支持 PNG / JPG / GIF / WebP / AVIF / MP4，跟随进度末端移动</span>
            </div>
            <label className="checkbox-row pb-check">
              <input
                type="checkbox"
                checked={settings.showIcon}
                onChange={(event) => update({ showIcon: event.target.checked })}
              />
              启用进度条图标
            </label>
            <label className="field">
              <span>图标文件</span>
              <div className="path-row">
                <input
                  value={settings.iconPath}
                  readOnly
                  placeholder="选择图片 / 动画 / 视频"
                  title={settings.iconPath || undefined}
                />
                <button
                  className="btn small"
                  onClick={() => void pickAsset('icon')}
                  disabled={picking !== null}
                >
                  <Icon name="folder" size={13} />
                  选择图标
                </button>
              </div>
            </label>
            <div className="pb-style-grid pb-icon-grid">
              <NumberField
                label="图标宽度"
                value={settings.iconWidthPx}
                min={4}
                max={720}
                unit="px"
                onCommit={(value) => update({ iconWidthPx: value })}
              />
              <NumberField
                label="图标高度"
                value={settings.iconHeightPx}
                min={4}
                max={720}
                unit="px"
                onCommit={(value) => update({ iconHeightPx: value })}
              />
              <NumberField
                label="末端偏移 X"
                value={settings.iconOffsetXPx}
                min={-1080}
                max={1080}
                unit="px"
                onCommit={(value) => update({ iconOffsetXPx: value })}
              />
              <NumberField
                label="末端偏移 Y"
                value={settings.iconOffsetYPx}
                min={-1080}
                max={1080}
                unit="px"
                onCommit={(value) => update({ iconOffsetYPx: value })}
              />
            </div>
          </section>

          <div className="ai-note info">
            <Icon name="info" size={14} />
            <div className="ai-note-body">
              进度条是项目级图层：播放器实时预览，导出时由 FFmpeg 合成到最终画面，
              不修改原始素材。分段为独立数据，可用「从章节导入」快速生成后再自由调整。
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <span className="footer-hint">
            导出时自动烧录 · 可在导出面板关闭
          </span>
          <button className="btn" onClick={reset}>
            恢复默认
          </button>
          <button className="btn primary" onClick={onClose} data-testid="progress-done">
            完成
          </button>
        </div>
      </div>
    </div>
  )
}
