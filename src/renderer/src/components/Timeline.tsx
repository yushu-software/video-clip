import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactElement
} from 'react'
import {
  clamp,
  formatDuration,
  layoutClips,
  snapTime,
  timelineDuration,
  type LaidOutClip
} from '@shared/timeline'
import { DEFAULT_SILENCE_SETTINGS } from '@shared/ai'
import { useEditor } from '@renderer/store/editor'
import { useThumbnail } from '@renderer/lib/thumbnail'
import { Icon } from './Icon'

type ClipMode = 'move' | 'trim-start' | 'trim-end'

interface ClipGesture {
  kind: 'clip'
  clipId: string
  mode: ClipMode
  startX: number
  origStart: number
  origEnd: number
  targets: number[]
  moved: boolean
}

interface SeekGesture {
  kind: 'seek'
}

type Gesture = ClipGesture | SeekGesture

const TICK_INTERVALS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]

function rulerLabel(time: number, major: number): string {
  if (major < 1) {
    const minutes = Math.floor(time / 60)
    const seconds = time % 60
    return `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`
  }
  return formatDuration(time)
}

function ClipBlock({
  item,
  pxPerSec,
  selected,
  offline,
  onPointerDown
}: {
  item: LaidOutClip
  pxPerSec: number
  selected: boolean
  offline: boolean
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
}): ReactElement {
  const thumb = useThumbnail(item.clip.sourcePath, 0.5)
  const width = Math.max(8, (item.end - item.start) * pxPerSec)

  return (
    <div
      className={`clip ${selected ? 'selected' : ''} ${offline ? 'offline' : ''}`}
      style={{ left: item.start * pxPerSec, width }}
      onPointerDown={onPointerDown}
      data-testid="timeline-clip"
      data-clip-id={item.clip.id}
      title={`${item.clip.sourceName}\n时间轴: ${item.start.toFixed(2)}s - ${item.end.toFixed(2)}s\n入点 ${item.clip.inPoint.toFixed(2)}s / 出点 ${item.clip.outPoint.toFixed(2)}s`}
    >
      <div
        className="clip-film"
        style={thumb ? { backgroundImage: `url(${thumb})` } : undefined}
      />
      <div className="clip-shade" />
      <div className="clip-content">
        <span className="clip-name">{item.clip.sourceName}</span>
        <span className="clip-duration">{formatDuration(item.end - item.start)}</span>
      </div>
      {offline && (
        <span className="clip-offline" title="素材文件缺失">
          <Icon name="warn" size={12} />
        </span>
      )}
      <div className="trim-handle trim-start" data-handle="trim-start" title="拖动调整入点" />
      <div className="trim-handle trim-end" data-handle="trim-end" title="拖动调整出点" />
    </div>
  )
}

export function Timeline({ onAddMarker }: { onAddMarker: () => void }): ReactElement {
  const project = useEditor((s) => s.project)
  const clips = project.tracks[0]?.clips ?? []
  const markers = project.markers
  const layout = useMemo(() => layoutClips(clips), [clips])
  const duration = timelineDuration(clips)
  const playhead = useEditor((s) => s.playhead)
  const playing = useEditor((s) => s.playing)
  const storedPxPerSec = useEditor((s) => s.pxPerSec)
  const setPxPerSec = useEditor((s) => s.setPxPerSec)
  const snapEnabled = useEditor((s) => s.snapEnabled)
  const toggleSnap = useEditor((s) => s.toggleSnap)
  const selectedClipId = useEditor((s) => s.selectedClipId)
  const selectedMarkerId = useEditor((s) => s.selectedMarkerId)
  const missingPaths = useEditor((s) => s.missingPaths)
  const splitAtPlayhead = useEditor((s) => s.splitAtPlayhead)
  const deleteSelectedClip = useEditor((s) => s.deleteSelectedClip)
  const selectMarker = useEditor((s) => s.selectMarker)
  const missingSet = useMemo(() => new Set(missingPaths), [missingPaths])

  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const gestureRef = useRef<Gesture | null>(null)
  const [viewportWidth, setViewportWidth] = useState(900)
  const [silenceBusy, setSilenceBusy] = useState(false)

  // 超长时间轴限制像素宽度，避免浏览器布局爆炸
  const maxPxPerSec = useMemo(() => {
    if (duration <= 0) return 800
    return Math.max(4, Math.min(800, 320_000 / duration))
  }, [duration])
  const pxPerSec = Math.min(storedPxPerSec, maxPxPerSec)

  const contentWidth = Math.max(viewportWidth, duration * pxPerSec + 160)
  const visibleMarkers = useMemo(
    () => markers.filter((m) => m.time >= 0 && m.time <= Math.max(duration, 0) + 0.001),
    [markers, duration]
  )

  const envRef = useRef({ pxPerSec, snapEnabled, duration })
  envRef.current = { pxPerSec, snapEnabled, duration }

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width
      if (width) setViewportWidth(width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const clientXToTime = useCallback((clientX: number): number => {
    const element = contentRef.current
    if (!element) return 0
    const rect = element.getBoundingClientRect()
    const env = envRef.current
    return clamp((clientX - rect.left) / env.pxPerSec, 0, env.duration)
  }, [])

  useEffect(() => {
    const onMove = (event: PointerEvent): void => {
      const gesture = gestureRef.current
      if (!gesture) return
      if (gesture.kind === 'seek') {
        useEditor.getState().setPlayhead(clientXToTime(event.clientX))
        return
      }
      const env = envRef.current
      const dx = event.clientX - gesture.startX
      if (!gesture.moved) {
        if (Math.abs(dx) < 3) return
        gesture.moved = true
        const store = useEditor.getState()
        store.beginHistory()
        store.setPlaying(false)
      }
      const delta = dx / env.pxPerSec
      const store = useEditor.getState()
      if (gesture.mode === 'move') {
        let target = Math.max(0, gesture.origStart + delta)
        if (env.snapEnabled) target = snapTime(target, gesture.targets, 8 / env.pxPerSec)
        store.moveClip(gesture.clipId, target)
      } else if (gesture.mode === 'trim-start') {
        let target = gesture.origStart + delta
        if (env.snapEnabled) target = snapTime(target, gesture.targets, 8 / env.pxPerSec)
        store.trimClipStart(gesture.clipId, target)
      } else {
        let target = gesture.origEnd + delta
        if (env.snapEnabled) target = snapTime(target, gesture.targets, 8 / env.pxPerSec)
        store.trimClipEnd(gesture.clipId, target)
      }
    }
    const onUp = (): void => {
      gestureRef.current = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [clientXToTime])

  // 播放时自动滚动跟随播放头
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !playing) return
    const x = playhead * pxPerSec
    const left = element.scrollLeft
    const right = left + element.clientWidth
    if (x < left + 36 || x > right - 90) {
      element.scrollLeft = Math.max(0, x - element.clientWidth * 0.35)
    }
  }, [playhead, playing, pxPerSec])

  const beginSeek = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.preventDefault()
    const store = useEditor.getState()
    store.setPlaying(false)
    store.selectClip(null)
    store.selectMarker(null)
    store.setPlayhead(clientXToTime(event.clientX))
    gestureRef.current = { kind: 'seek' }
  }

  const beginClipGesture = (event: ReactPointerEvent<HTMLDivElement>, item: LaidOutClip): void => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const handle = (event.target as HTMLElement).dataset.handle
    const mode: ClipMode =
      handle === 'trim-start' ? 'trim-start' : handle === 'trim-end' ? 'trim-end' : 'move'
    const store = useEditor.getState()
    store.selectClip(item.clip.id)
    store.setPlaying(false)
    const targets: number[] = [0, store.playhead, ...visibleMarkers.map((m) => m.time)]
    for (const other of layout) {
      if (other.clip.id === item.clip.id) continue
      targets.push(other.start, other.end)
    }
    gestureRef.current = {
      kind: 'clip',
      clipId: item.clip.id,
      mode,
      startX: event.clientX,
      origStart: item.start,
      origEnd: item.end,
      targets,
      moved: false
    }
  }

  const ticks = useMemo(() => {
    const timelineSpan = Math.max(duration, contentWidth / Math.max(1, pxPerSec))
    const major =
      TICK_INTERVALS.find((i) => i * pxPerSec >= 64 && timelineSpan / i <= 300) ??
      TICK_INTERVALS[TICK_INTERVALS.length - 1]
    const minorStep = major / 5
    const showMinor = minorStep * pxPerSec >= 9
    const step = showMinor ? minorStep : major
    const count = Math.min(2000, Math.ceil(timelineSpan / step) + 1)
    const list: { time: number; major: boolean; label: string }[] = []
    for (let i = 0; i < count; i++) {
      const time = i * step
      const isMajor = Math.abs(time / major - Math.round(time / major)) < 1e-6
      list.push({ time, major: isMajor, label: isMajor ? rulerLabel(time, major) : '' })
    }
    return list
  }, [pxPerSec, duration, contentWidth])

  const fitToWindow = (): void => {
    if (duration <= 0) return
    const target = (viewportWidth - 140) / duration
    setPxPerSec(clamp(target, 4, 800))
  }

  /** 一键删静音：对时间轴上所有含音频素材执行 FFmpeg silencedetect，再整体波纹删除。 */
  const removeSilenceQuick = async (): Promise<void> => {
    const store = useEditor.getState()
    const currentClips = store.project.tracks[0]?.clips ?? []
    if (currentClips.length === 0) return
    const mediaByPath = new Map(store.project.media.map((media) => [media.path, media]))
    const paths = Array.from(new Set(currentClips.map((clip) => clip.sourcePath))).filter(
      (sourcePath) => mediaByPath.get(sourcePath)?.hasAudio !== false
    )
    if (paths.length === 0) {
      store.pushToast({ kind: 'info', message: '时间轴素材没有音频轨道，无法检测静音' })
      return
    }
    setSilenceBusy(true)
    try {
      const cuts: { sourcePath: string; ranges: { start: number; end: number }[] }[] = []
      let rangeCount = 0
      for (const sourcePath of paths) {
        const media = mediaByPath.get(sourcePath)
        const result = await window.api.ai.detectSilence({
          mediaPath: sourcePath,
          duration: media?.duration,
          settings: DEFAULT_SILENCE_SETTINGS
        })
        if (result.ranges.length > 0) {
          cuts.push({ sourcePath, ranges: result.ranges })
          rangeCount += result.ranges.length
        }
      }
      if (cuts.length === 0) {
        store.pushToast({ kind: 'info', message: '未检测到符合条件的静音' })
        return
      }
      const removed = store.applySourceCuts(cuts)
      if (removed > 0) {
        store.pushToast({
          kind: 'success',
          message: `已删除 ${rangeCount} 处静音，缩短 ${removed.toFixed(1)} 秒（Ctrl+Z 撤销）`
        })
      } else {
        store.pushToast({ kind: 'info', message: '检测到静音，但相关素材不在时间轴上' })
      }
    } catch (error) {
      store.pushToast({
        kind: 'error',
        message: `静音检测失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setSilenceBusy(false)
    }
  }

  return (
    <section className="timeline">
      <div className="timeline-toolbar">
        <button className="tool-btn" onClick={splitAtPlayhead} title="在播放头处分割 (S)" data-testid="split-button">
          <Icon name="scissors" />
          分割
          <kbd>S</kbd>
        </button>
        <button
          className="tool-btn"
          onClick={() => deleteSelectedClip(false)}
          disabled={!selectedClipId}
          title="删除片段，保留空隙 (Delete)"
          data-testid="delete-button"
        >
          <Icon name="trash" />
          删除
        </button>
        <button
          className="tool-btn"
          onClick={() => deleteSelectedClip(true)}
          disabled={!selectedClipId}
          title="删除片段并合拢后续内容 (Shift+Delete)"
        >
          <Icon name="ripple" />
          合拢
        </button>
        <div className="toolbar-divider" />
        <button className="tool-btn accent" onClick={onAddMarker} title="在播放头处添加章节 (M)" data-testid="add-marker-button">
          <Icon name="flag" />
          章节
          <kbd>M</kbd>
        </button>
        <button
          className="tool-btn"
          onClick={() => void removeSilenceQuick()}
          disabled={silenceBusy || layout.length === 0}
          title="一键检测并删除时间轴上所有素材的静音（默认 -35dB / 0.35 秒）"
          data-testid="remove-silence-button"
        >
          <Icon name="waveform" className={silenceBusy ? 'spin' : undefined} />
          {silenceBusy ? '检测中…' : '删静音'}
        </button>
        <button
          className={`tool-btn ${snapEnabled ? 'active' : ''}`}
          onClick={toggleSnap}
          title="吸附到片段边缘 / 播放头"
          data-testid="snap-button"
        >
          <Icon name="magnet" />
          吸附
        </button>

        <div className="toolbar-spacer" />

        <span className="timeline-meta">
          {layout.length} 个片段 · {formatDuration(duration)} · {project.settings.width}×{project.settings.height}
        </span>

        <div className="zoom-group">
          <button
            className="icon-btn small"
            onClick={() => setPxPerSec(pxPerSec / 1.25)}
            title="缩小时间轴"
          >
            <Icon name="zoomOut" size={15} />
          </button>
          <input
            className="zoom-slider"
            type="range"
            min={4}
            max={Math.max(8, Math.round(maxPxPerSec))}
            step={1}
            value={Math.round(Math.min(maxPxPerSec, pxPerSec))}
            onChange={(e) => setPxPerSec(Number(e.target.value))}
            aria-label="时间轴缩放"
          />
          <button
            className="icon-btn small"
            onClick={() => setPxPerSec(pxPerSec * 1.25)}
            title="放大时间轴"
          >
            <Icon name="zoomIn" size={15} />
          </button>
          <button className="icon-btn small" onClick={fitToWindow} title="适应窗口">
            <Icon name="fit" size={15} />
          </button>
        </div>
      </div>

      <div className="timeline-scroll" ref={scrollRef}>
        <div className="timeline-content" ref={contentRef} style={{ width: contentWidth }}>
          <div className="ruler" onPointerDown={beginSeek} data-testid="timeline-ruler">
            {ticks.map((tick) => (
              <div
                key={tick.time}
                className={`tick ${tick.major ? 'major' : 'minor'}`}
                style={{ left: tick.time * pxPerSec }}
              >
                {tick.label && <span className="tick-label">{tick.label}</span>}
              </div>
            ))}
            {visibleMarkers.map((marker) => (
              <button
                key={marker.id}
                className={`marker-flag ${selectedMarkerId === marker.id ? 'selected' : ''}`}
                style={{ left: marker.time * pxPerSec, color: marker.color }}
                title={`${marker.title} · ${formatDuration(marker.time)}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  const store = useEditor.getState()
                  store.setPlaying(false)
                  store.setPlayhead(marker.time)
                  selectMarker(marker.id)
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  window.dispatchEvent(
                    new CustomEvent<string>('videoclip:edit-chapter', { detail: marker.id })
                  )
                }}
                data-testid="marker-flag"
              >
                <span className="marker-flag-body" />
                <span className="marker-flag-stem" />
              </button>
            ))}
          </div>

          <div className="track" onPointerDown={beginSeek} data-testid="timeline-track">
            {layout.map((item) => (
              <ClipBlock
                key={item.clip.id}
                item={item}
                pxPerSec={pxPerSec}
                selected={selectedClipId === item.clip.id}
                offline={missingSet.has(item.clip.sourcePath)}
                onPointerDown={(event) => beginClipGesture(event, item)}
              />
            ))}
            {visibleMarkers.map((marker) => (
              <div
                key={`line-${marker.id}`}
                className="marker-line"
                style={{ left: marker.time * pxPerSec, background: marker.color }}
              />
            ))}
            {layout.length === 0 && (
              <div className="track-empty">
                <Icon name="film" size={18} />
                导入媒体或将素材添加到时间轴
              </div>
            )}
          </div>

          <div className="playhead" style={{ left: playhead * pxPerSec }} data-testid="playhead">
            <span className="playhead-handle" />
          </div>
        </div>
      </div>
    </section>
  )
}
