import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { CHAPTER_COLORS } from '@shared/types'
import { clamp, formatDuration, nextChapterColor, timelineDuration } from '@shared/timeline'
import { useEditor } from '@renderer/store/editor'
import { Icon } from './Icon'

interface ChapterDialogProps {
  open: boolean
  markerId: string | null
  onClose: () => void
}

export function ChapterDialog({ open, markerId, onClose }: ChapterDialogProps): ReactElement | null {
  const project = useEditor((s) => s.project)
  const playhead = useEditor((s) => s.playhead)
  const addMarker = useEditor((s) => s.addMarker)
  const updateMarker = useEditor((s) => s.updateMarker)
  const [title, setTitle] = useState('')
  const [time, setTime] = useState('0')
  const [color, setColor] = useState<string>(CHAPTER_COLORS[0])
  const inputRef = useRef<HTMLInputElement>(null)
  const duration = timelineDuration(project.tracks[0]?.clips ?? [])
  const existing = markerId ? project.markers.find((m) => m.id === markerId) : null

  useEffect(() => {
    if (!open) return
    const marker = markerId ? useEditor.getState().project.markers.find((m) => m.id === markerId) : null
    const initialTime = marker?.time ?? useEditor.getState().playhead
    setTitle(marker?.title ?? `章节 ${useEditor.getState().project.markers.length + 1}`)
    setTime(initialTime.toFixed(2))
    setColor(marker?.color ?? nextChapterColor(useEditor.getState().project.markers))
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open, markerId])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  if (!open) return null

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const parsed = parseFloat(time)
    const fallbackTime = existing?.time ?? playhead
    const target = Number.isFinite(parsed) ? clamp(parsed, 0, duration) : fallbackTime
    if (existing) {
      updateMarker(existing.id, { title, time: target, color })
    } else {
      addMarker(target, title, color)
    }
    onClose()
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <form className="modal chapter-dialog" onSubmit={submit} data-testid="chapter-dialog">
        <div className="modal-header">
          <h3>{existing ? '编辑章节' : '添加章节'}</h3>
          <button type="button" className="icon-btn" onClick={onClose} title="关闭">
            <Icon name="close" />
          </button>
        </div>

        <div className="modal-body">
          <label className="field full">
            <span>章节标题</span>
            <input
              ref={inputRef}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              placeholder="例如：产品介绍"
              data-testid="chapter-title"
            />
          </label>

          <label className="field full">
            <span>时间点（秒）</span>
            <input
              type="number"
              step="0.1"
              min={0}
              max={duration}
              value={time}
              onChange={(e) => setTime(e.target.value)}
              data-testid="chapter-time"
            />
            <em className="field-hint">
              {formatDuration(Math.max(0, parseFloat(time) || 0))} · 片长 {formatDuration(duration)}
            </em>
          </label>

          <div className="field full">
            <span>颜色</span>
            <div className="color-palette">
              {CHAPTER_COLORS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`color-swatch ${color === option ? 'selected' : ''}`}
                  style={{ background: option }}
                  onClick={() => setColor(option)}
                  aria-label={`选择颜色 ${option}`}
                />
              ))}
              <input
                type="color"
                className="color-custom"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                title="自定义颜色"
              />
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn primary" data-testid="chapter-confirm">
            {existing ? '保存' : '添加章节'}
          </button>
        </div>
      </form>
    </div>
  )
}
