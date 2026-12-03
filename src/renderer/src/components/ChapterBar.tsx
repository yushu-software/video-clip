import { useRef, type PointerEvent, type ReactElement } from 'react'
import { chapterSegments, timelineDuration } from '@shared/timeline'
import { useEditor } from '@renderer/store/editor'

/**
 * 播放器进度条 + 章节分段色条。
 * 点击/拖动可定位播放头；章节段显示标题，精确复现项目 markers 数据。
 */
export function ChapterBar(): ReactElement {
  const project = useEditor((s) => s.project)
  const playhead = useEditor((s) => s.playhead)
  const duration = timelineDuration(project.tracks[0]?.clips ?? [])
  const segments = chapterSegments(project.markers, duration)
  const barRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)

  const seekAt = (clientX: number): void => {
    const el = barRef.current
    if (!el || duration <= 0) return
    const rect = el.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)))
    useEditor.getState().setPlayhead(ratio * duration)
  }

  const handleDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (duration <= 0) return
    event.preventDefault()
    draggingRef.current = true
    event.currentTarget.setPointerCapture(event.pointerId)
    useEditor.getState().setPlaying(false)
    seekAt(event.clientX)
  }

  const handleMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!draggingRef.current) return
    seekAt(event.clientX)
  }

  const handleUp = (event: PointerEvent<HTMLDivElement>): void => {
    draggingRef.current = false
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const ratio = duration > 0 ? Math.min(1, Math.max(0, playhead / duration)) : 0

  return (
    <div
      className="chapter-bar"
      ref={barRef}
      onPointerDown={handleDown}
      onPointerMove={handleMove}
      onPointerUp={handleUp}
      onPointerCancel={handleUp}
      data-testid="chapter-bar"
      title="点击或拖动定位播放头"
    >
      <div className="chapter-track">
        {segments.map((segment, index) => {
          const width = ((segment.end - segment.start) / duration) * 100
          return (
            <div
              key={`${segment.markerId ?? 'lead'}-${index}`}
              className="chapter-segment"
              style={{ left: `${(segment.start / duration) * 100}%`, width: `${width}%`, background: segment.color }}
              title={`${segment.title} · ${segment.start.toFixed(1)}s - ${segment.end.toFixed(1)}s`}
            >
              {width > 7 && <span className="chapter-label">{segment.title}</span>}
            </div>
          )
        })}
        {segments.length === 0 && <div className="chapter-segment empty" />}
      </div>
      <div className="chapter-playhead" style={{ left: `${ratio * 100}%` }} />
    </div>
  )
}
