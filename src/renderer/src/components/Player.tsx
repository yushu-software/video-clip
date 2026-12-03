import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement
} from 'react'
import {
  chapterAt,
  findClipAtLayout,
  formatTimecode,
  layoutClips,
  timelineDuration
} from '@shared/timeline'
import { useEditor } from '@renderer/store/editor'
import { mediaUrl } from '@renderer/lib/mediaUrl'
import { importMediaDialog } from '@renderer/lib/importMedia'
import { useElementSize } from '@renderer/lib/elementSize'
import { Icon } from './Icon'
import { ChapterBar } from './ChapterBar'
import { ProgressBarOverlay } from './ProgressBarOverlay'

export function Player(): ReactElement {
  const project = useEditor((s) => s.project)
  const playing = useEditor((s) => s.playing)
  const playhead = useEditor((s) => s.playhead)
  const missingPaths = useEditor((s) => s.missingPaths)
  const togglePlaying = useEditor((s) => s.togglePlaying)

  const clips = project.tracks[0]?.clips ?? []
  const duration = timelineDuration(clips)
  const layout = useMemo(() => layoutClips(clips), [clips])
  const active = useMemo(() => findClipAtLayout(layout, playhead), [layout, playhead])
  const currentChapter = useMemo(
    () => chapterAt(project.markers, playhead),
    [project.markers, playhead]
  )
  const fps = project.settings.fps || 30
  const missingSet = useMemo(() => new Set(missingPaths), [missingPaths])

  const videoRef = useRef<HTMLVideoElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const stageSize = useElementSize(stageRef)
  const loadedPathRef = useRef<string | null>(null)
  const pendingSeekRef = useRef<number | null>(null)
  const errorShownRef = useRef<Set<string>>(new Set())

  const [volume, setVolume] = useState(() => {
    const stored = Number(localStorage.getItem('videoclip.volume'))
    return Number.isFinite(stored) && stored > 0 ? Math.min(1, stored) : 0.8
  })
  const [muted, setMuted] = useState(() => localStorage.getItem('videoclip.muted') === '1')

  const ensureSource = useCallback(
    (sourcePath: string, time: number, play: boolean, threshold = 0.2): void => {
      const video = videoRef.current
      if (!video) return
      if (loadedPathRef.current !== sourcePath) {
        loadedPathRef.current = sourcePath
        pendingSeekRef.current = time
        video.src = mediaUrl(sourcePath)
        if (play) void video.play().catch(() => undefined)
        return
      }
      if (Math.abs(video.currentTime - time) > threshold) {
        try {
          video.currentTime = time
        } catch {
          /* 元数据尚未加载 */
        }
      }
      if (play && video.paused) void video.play().catch(() => undefined)
    },
    []
  )

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    video.volume = volume
    video.muted = muted
    localStorage.setItem('videoclip.volume', String(volume))
    localStorage.setItem('videoclip.muted', muted ? '1' : '0')
  }, [volume, muted])

  // 暂停时把视频定位到播放头
  useEffect(() => {
    const video = videoRef.current
    if (!video || playing) return
    if (!active) {
      video.pause()
      return
    }
    const mapped = active.clip.inPoint + (playhead - active.start)
    // 暂停时逐帧步进需要精确 seek，不能用播放时的容差
    ensureSource(active.clip.sourcePath, mapped, false, 0.01)
  }, [playing, active, playhead, ensureSource])

  // 播放循环：以视频时钟为基准，并把播放头映射回时间轴
  useEffect(() => {
    if (!playing) {
      videoRef.current?.pause()
      return
    }
    let raf = 0
    let stopped = false
    let last = performance.now()

    const tick = (): void => {
      if (stopped) return
      const video = videoRef.current
      const store = useEditor.getState()
      if (!video) return

      const now = performance.now()
      const dt = Math.min(0.25, Math.max(0, (now - last) / 1000))
      last = now

      const currentLayout = layoutClips(store.project.tracks[0]?.clips ?? [])
      const total = currentLayout.reduce((max, item) => Math.max(max, item.end), 0)
      let time = store.playhead
      const item = findClipAtLayout(currentLayout, time)

      if (!item) {
        video.pause()
        time = Math.min(time + dt, total)
        store.setPlayhead(time)
        if (time >= total - 1e-4) {
          store.setPlaying(false)
          return
        }
      } else {
        const mapped = item.clip.inPoint + (time - item.start)
        ensureSource(item.clip.sourcePath, mapped, true)

        const advancing =
          loadedPathRef.current === item.clip.sourcePath &&
          video.readyState >= 2 &&
          !video.paused &&
          !video.seeking &&
          !video.ended

        if (advancing) {
          if (video.currentTime >= item.clip.outPoint - 0.012) {
            time = item.end
          } else {
            time = Math.min(item.end, item.start + (video.currentTime - item.clip.inPoint))
          }
          const target = item.clip.inPoint + (time - item.start)
          if (Math.abs(video.currentTime - target) > 0.4) {
            try {
              video.currentTime = target
            } catch {
              /* ignore */
            }
          }
        } else {
          time = Math.min(time + dt, item.end)
        }

        store.setPlayhead(time)
        if (time >= total - 1e-4) {
          store.setPlayhead(total)
          store.setPlaying(false)
          video.pause()
          return
        }
      }
      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
    }
  }, [playing, ensureSource])

  const handleLoadedMetadata = (): void => {
    const video = videoRef.current
    if (!video) return
    pendingSeekRef.current = null
    const store = useEditor.getState()
    const currentLayout = layoutClips(store.project.tracks[0]?.clips ?? [])
    const item = findClipAtLayout(currentLayout, store.playhead)
    if (item && item.clip.sourcePath === loadedPathRef.current) {
      const target = Math.min(
        Math.max(item.clip.inPoint + (store.playhead - item.start), item.clip.inPoint),
        item.clip.outPoint
      )
      try {
        video.currentTime = target
      } catch {
        /* ignore */
      }
    }
    if (store.playing) void video.play().catch(() => undefined)
  }

  const handleVideoError = (): void => {
    const path = active?.clip.sourcePath
    if (!path || errorShownRef.current.has(path)) return
    errorShownRef.current.add(path)
    useEditor.getState().pushToast({
      kind: 'error',
      message: `无法预览素材：${active?.clip.sourceName ?? '未知文件'}`
    })
  }

  const skip = (delta: number): void => {
    const store = useEditor.getState()
    store.setPlayhead(store.playhead + delta)
  }

  const activeMissing = active ? missingSet.has(active.clip.sourcePath) : false

  // 预览画面按项目输出比例居中（导出时视频会被 letterbox 到同一比例），
  // 进度条图层覆盖在这块“输出画面”上，而不是整个舞台。
  const overlayFrame = useMemo(() => {
    const stageWidth = stageSize.width
    const stageHeight = stageSize.height
    if (stageWidth <= 0 || stageHeight <= 0) return null
    const aspect = project.settings.width / project.settings.height
    if (!Number.isFinite(aspect) || aspect <= 0) return null
    let width = stageWidth
    let height = stageWidth / aspect
    if (height > stageHeight) {
      height = stageHeight
      width = stageHeight * aspect
    }
    return {
      left: (stageWidth - width) / 2,
      top: (stageHeight - height) / 2,
      width,
      height
    }
  }, [stageSize, project.settings.width, project.settings.height])
  const progressRatio = duration > 0 ? Math.min(1, Math.max(0, playhead / duration)) : 0

  return (
    <section className="preview-panel">
      <div className="stage-wrap">
        <div
          className="stage"
          ref={stageRef}
          data-testid="preview-stage"
          onClick={() => {
            if (clips.length > 0) togglePlaying()
          }}
        >
          <video
            ref={videoRef}
            className={`preview-video ${active && !activeMissing ? 'visible' : 'hidden'}`}
            preload="auto"
            playsInline
            onLoadedMetadata={handleLoadedMetadata}
            onError={handleVideoError}
          />

          {clips.length === 0 && (
            <div className="stage-empty">
              <div className="stage-empty-icon">
                <Icon name="film" size={34} />
              </div>
              <h2>开始你的剪辑</h2>
              <p>导入视频后会自动加入时间轴，也可以直接把文件拖进窗口。</p>
              <button className="btn primary" onClick={(e) => { e.stopPropagation(); void importMediaDialog() }}>
                <Icon name="upload" />
                导入媒体
              </button>
            </div>
          )}

          {clips.length > 0 && activeMissing && (
            <div className="stage-empty">
              <div className="stage-empty-icon warn">
                <Icon name="warn" size={30} />
              </div>
              <h2>素材文件缺失</h2>
              <p className="mono">{active?.clip.sourcePath}</p>
            </div>
          )}

          {clips.length > 0 && !active && !activeMissing && playhead < duration - 1e-4 && (
            <div className="stage-gap">空白区域</div>
          )}

          {overlayFrame && clips.length > 0 && project.progressBar.enabled && (
            <div
              className="progress-overlay-frame"
              style={overlayFrame}
              data-testid="progress-overlay"
            >
              <ProgressBarOverlay
                settings={project.progressBar}
                duration={duration}
                ratio={progressRatio}
                width={overlayFrame.width}
                height={overlayFrame.height}
              />
            </div>
          )}

          {clips.length > 0 && !playing && (
            <button
              className="stage-play"
              onClick={(e) => {
                e.stopPropagation()
                togglePlaying()
              }}
              title="播放 (Space)"
              data-testid="stage-play"
            >
              <Icon name="play" size={26} />
            </button>
          )}
        </div>
      </div>

      <div className="transport">
        <div className="transport-row">
          <button className="play-btn" onClick={togglePlaying} title="播放 / 暂停 (Space)" data-testid="play-button">
            <Icon name={playing ? 'pause' : 'play'} size={17} />
          </button>
          <button className="icon-btn" onClick={() => skip(-5)} title="后退 5 秒">
            <Icon name="back5" />
          </button>
          <button className="icon-btn" onClick={() => skip(5)} title="前进 5 秒">
            <Icon name="forward5" />
          </button>

          <div className="timecode" data-testid="timecode">
            <span className="timecode-current">{formatTimecode(playhead, fps)}</span>
            <span className="timecode-sep">/</span>
            <span className="timecode-total">{formatTimecode(duration, fps)}</span>
          </div>

          <div className="transport-spacer" />

          <div className={`chapter-now ${currentChapter ? 'has-chapter' : ''}`} title="当前章节">
            <span
              className="chapter-dot"
              style={{ background: currentChapter?.color ?? '#3a4354' }}
            />
            {currentChapter?.title ?? (project.markers.length > 0 ? '片头' : '未分章')}
          </div>

          <div className="volume-group">
            <button className="icon-btn" onClick={() => setMuted((m) => !m)} title={muted ? '取消静音' : '静音'}>
              <Icon name={muted || volume === 0 ? 'mute' : 'volume'} />
            </button>
            <input
              className="volume-slider"
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => {
                const next = Number(e.target.value)
                setVolume(next)
                if (next > 0) setMuted(false)
              }}
              aria-label="音量"
            />
          </div>
        </div>

        <ChapterBar />
      </div>
    </section>
  )
}
