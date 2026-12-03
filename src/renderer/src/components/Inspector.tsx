import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { ChapterMarker, Clip } from '@shared/types'
import { clipDuration, formatDuration, formatTimecode, timelineDuration } from '@shared/timeline'
import { useEditor } from '@renderer/store/editor'
import { Icon } from './Icon'

function ClipTimingForm({ clip }: { clip: Clip }): ReactElement {
  const setClipTiming = useEditor((s) => s.setClipTiming)
  const formRef = useRef<HTMLDivElement>(null)
  const [start, setStart] = useState(clip.start.toFixed(3))
  const [inPoint, setInPoint] = useState(clip.inPoint.toFixed(3))
  const [outPoint, setOutPoint] = useState(clip.outPoint.toFixed(3))

  useEffect(() => {
    const form = formRef.current
    if (form && form.contains(document.activeElement)) return
    setStart(clip.start.toFixed(3))
    setInPoint(clip.inPoint.toFixed(3))
    setOutPoint(clip.outPoint.toFixed(3))
  }, [clip.id, clip.start, clip.inPoint, clip.outPoint])

  const commit = (field: 'start' | 'inPoint' | 'outPoint', raw: string): void => {
    const value = parseFloat(raw)
    if (!Number.isFinite(value)) return
    setClipTiming(clip.id, { [field]: value })
  }

  return (
    <div className="timing-form" ref={formRef}>
      <label className="field">
        <span>时间轴起点</span>
        <input
          type="number"
          step="0.1"
          value={start}
          onChange={(e) => setStart(e.target.value)}
          onBlur={() => commit('start', start)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        <em>秒</em>
      </label>
      <label className="field">
        <span>入点</span>
        <input
          type="number"
          step="0.1"
          min={0}
          value={inPoint}
          onChange={(e) => setInPoint(e.target.value)}
          onBlur={() => commit('inPoint', inPoint)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        <em>秒</em>
      </label>
      <label className="field">
        <span>出点</span>
        <input
          type="number"
          step="0.1"
          min={0}
          value={outPoint}
          onChange={(e) => setOutPoint(e.target.value)}
          onBlur={() => commit('outPoint', outPoint)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        <em>秒</em>
      </label>
    </div>
  )
}

function ChapterRow({ marker, selected }: { marker: ChapterMarker; selected: boolean }): ReactElement {
  const updateMarker = useEditor((s) => s.updateMarker)
  const deleteMarker = useEditor((s) => s.deleteMarker)
  const selectMarker = useEditor((s) => s.selectMarker)
  const setPlayhead = useEditor((s) => s.setPlayhead)
  const setPlaying = useEditor((s) => s.setPlaying)
  const [title, setTitle] = useState(marker.title)
  const [time, setTime] = useState(marker.time.toFixed(2))

  useEffect(() => {
    setTitle(marker.title)
    setTime(marker.time.toFixed(2))
  }, [marker.id, marker.title, marker.time])

  const commitTitle = (): void => {
    if (title.trim() && title.trim() !== marker.title) updateMarker(marker.id, { title })
    else setTitle(marker.title)
  }

  const commitTime = (): void => {
    const value = parseFloat(time)
    if (Number.isFinite(value)) updateMarker(marker.id, { time: value })
    else setTime(marker.time.toFixed(2))
  }

  return (
    <div
      className={`chapter-row ${selected ? 'selected' : ''}`}
      onClick={() => selectMarker(marker.id)}
      data-testid="chapter-row"
    >
      <input
        type="color"
        className="chapter-color"
        value={marker.color}
        title="章节颜色"
        onChange={(e) => updateMarker(marker.id, { color: e.target.value })}
      />
      <div className="chapter-main">
        <input
          className="chapter-title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              setTitle(marker.title)
              e.currentTarget.blur()
            }
          }}
          aria-label="章节标题"
        />
        <div className="chapter-meta">
          <button
            className="chapter-time"
            title="跳转到章节"
            onClick={(e) => {
              e.stopPropagation()
              setPlaying(false)
              setPlayhead(marker.time)
              selectMarker(marker.id)
            }}
          >
            {formatDuration(marker.time)}
          </button>
          <input
            className="chapter-time-input"
            type="number"
            step="0.1"
            min={0}
            value={time}
            onChange={(e) => setTime(e.target.value)}
            onBlur={commitTime}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            aria-label="章节时间（秒）"
          />
        </div>
      </div>
      <button
        className="icon-btn small danger-hover"
        title="删除章节"
        onClick={(e) => {
          e.stopPropagation()
          deleteMarker(marker.id)
        }}
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  )
}

export function Inspector({ onAddMarker }: { onAddMarker: () => void }): ReactElement {
  const project = useEditor((s) => s.project)
  const selectedClipId = useEditor((s) => s.selectedClipId)
  const selectedMarkerId = useEditor((s) => s.selectedMarkerId)
  const clips = project.tracks[0]?.clips ?? []
  const clip = clips.find((c) => c.id === selectedClipId) ?? null
  const duration = timelineDuration(clips)
  const setPlayhead = useEditor((s) => s.setPlayhead)
  const deleteSelectedClip = useEditor((s) => s.deleteSelectedClip)
  const splitAtPlayhead = useEditor((s) => s.splitAtPlayhead)

  return (
    <aside className="inspector">
      <div className="panel-header">属性</div>

      {clip ? (
        <div className="inspector-section">
          <div className="clip-summary">
            <div className="clip-summary-icon">
              <Icon name="film" size={18} />
            </div>
            <div>
              <div className="clip-summary-name" title={clip.sourcePath}>
                {clip.sourceName}
              </div>
              <div className="clip-summary-sub">
                {formatDuration(clipDuration(clip))} · 源 {formatDuration(clip.sourceDuration)}
              </div>
            </div>
          </div>
          <ClipTimingForm clip={clip} />
          <div className="inspector-actions">
            <button className="btn small" onClick={() => setPlayhead(clip.start)}>
              <Icon name="chevronLeft" size={13} />
              定位到片段
            </button>
            <button className="btn small" onClick={splitAtPlayhead} title="在播放头处分割 (S)">
              <Icon name="scissors" size={13} />
              分割
            </button>
            <button className="btn small danger" onClick={() => deleteSelectedClip(false)}>
              <Icon name="trash" size={13} />
              删除
            </button>
          </div>
          <div className="inspector-kbd-hint">
            <span>
              <kbd>Space</kbd> 播放
            </span>
            <span>
              <kbd>S</kbd> 分割
            </span>
            <span>
              <kbd>←/→</kbd> 逐帧
            </span>
          </div>
        </div>
      ) : (
        <div className="inspector-section">
          <div className="project-stats">
            <div className="stat">
              <span className="stat-label">时长</span>
              <span className="stat-value mono">{formatTimecode(duration, project.settings.fps)}</span>
            </div>
            <div className="stat">
              <span className="stat-label">分辨率</span>
              <span className="stat-value">
                {project.settings.width}×{project.settings.height}
              </span>
            </div>
            <div className="stat">
              <span className="stat-label">帧率</span>
              <span className="stat-value">{project.settings.fps} fps</span>
            </div>
            <div className="stat">
              <span className="stat-label">片段 / 素材</span>
              <span className="stat-value">
                {clips.length} / {project.media.length}
              </span>
            </div>
          </div>
          <p className="inspector-empty">在时间轴中选择一个片段以编辑入点、出点与位置。</p>
        </div>
      )}

      <div className="inspector-section chapters-section">
        <div className="section-heading">
          <span>
            章节 <span className="panel-count">{project.markers.length}</span>
          </span>
          <button className="icon-btn small" onClick={onAddMarker} title="在播放头处添加章节 (M)" data-testid="inspector-add-marker">
            <Icon name="plus" size={15} />
          </button>
        </div>

        {project.markers.length === 0 ? (
          <div className="chapters-empty">
            <Icon name="flag" size={18} />
            <p>还没有章节标记</p>
            <span>按 M 或点击 + 在播放头处添加，章节会显示在播放器进度条下方。</span>
          </div>
        ) : (
          <div className="chapter-list">
            {project.markers.map((marker) => (
              <ChapterRow key={marker.id} marker={marker} selected={selectedMarkerId === marker.id} />
            ))}
          </div>
        )}
      </div>
    </aside>
  )
}
