import type { ReactElement } from 'react'
import type { MediaInfo } from '@shared/types'
import { useEditor } from '@renderer/store/editor'
import { useThumbnail } from '@renderer/lib/thumbnail'
import { formatDuration } from '@shared/timeline'
import { Icon } from './Icon'

function MediaRow({ media, offline }: { media: MediaInfo; offline: boolean }): ReactElement {
  const thumb = useThumbnail(media.path, 0.5)
  const addMediaToTimeline = useEditor((s) => s.addMediaToTimeline)
  const removeMedia = useEditor((s) => s.removeMedia)

  return (
    <div className={`media-row ${offline ? 'offline' : ''}`} onDoubleClick={() => addMediaToTimeline(media.path)}>
      <div
        className="media-thumb"
        style={thumb ? { backgroundImage: `url(${thumb})` } : undefined}
      >
        {!thumb && <Icon name="film" size={18} />}
        <span className="media-duration">{formatDuration(media.duration)}</span>
      </div>
      <div className="media-meta">
        <div className="media-name" title={media.path}>
          {media.name}
        </div>
        <div className="media-sub">
          {media.width}×{media.height}
          {media.hasAudio ? ' · 含音频' : ' · 无音频'}
          {offline && <span className="offline-tag">文件缺失</span>}
        </div>
      </div>
      <div className="media-actions">
        <button
          className="icon-btn small"
          title="添加到时间轴末尾"
          onClick={() => addMediaToTimeline(media.path)}
          data-testid="media-add"
        >
          <Icon name="plus" size={14} />
        </button>
        <button
          className="icon-btn small danger-hover"
          title="从媒体库移除"
          onClick={() => removeMedia(media.path)}
        >
          <Icon name="close" size={13} />
        </button>
      </div>
    </div>
  )
}

export function MediaPanel({ onImport }: { onImport: () => void }): ReactElement {
  const media = useEditor((s) => s.project.media)
  const missing = useEditor((s) => s.missingPaths)
  const missingSet = new Set(missing)

  return (
    <aside className="media-panel">
      <div className="panel-header">
        <span>
          媒体库 <span className="panel-count">{media.length}</span>
        </span>
        <button className="icon-btn small" onClick={onImport} title="导入媒体 (Ctrl+I)">
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="media-list">
        {media.length === 0 && (
          <div className="panel-empty">
            <Icon name="film" size={26} />
            <p>还没有素材</p>
            <button className="btn small" onClick={onImport}>
              <Icon name="upload" size={14} />
              导入视频
            </button>
            <span className="hint">也可以将文件直接拖进窗口</span>
          </div>
        )}
        {media.map((item) => (
          <MediaRow key={item.path} media={item} offline={missingSet.has(item.path)} />
        ))}
      </div>
      <div className="panel-footnote">双击素材可添加到时间轴</div>
    </aside>
  )
}
