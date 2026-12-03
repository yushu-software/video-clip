import type { ReactElement } from 'react'
import type { AppInfo } from '@shared/types'
import { Icon } from './Icon'

export function StatusBar({ info }: { info: AppInfo | null }): ReactElement {
  const version = info?.ffmpegVersion?.match(/ffmpeg version\s+(\S+)/)?.[1] ?? null

  return (
    <footer className="statusbar">
      <span className="status-item">
        <Icon name="save" size={12} />
        项目自动保存于本地
      </span>
      <span className="status-item">
        <Icon name="film" size={12} />
        H.264 · AAC · MP4
      </span>
      <div className="status-spacer" />
      {info?.ffmpegPath ? (
        <span className="status-item ffmpeg-ok" title={`${info.ffmpegPath}\n${info.ffmpegVersion ?? ''}`}>
          <span className="status-dot" />
          FFmpeg {version ?? '就绪'}
        </span>
      ) : (
        <span className="status-item ffmpeg-bad" title={info?.ffmpegError ?? undefined}>
          <Icon name="warn" size={12} />
          FFmpeg 未就绪
        </span>
      )}
      <span className="status-item status-muted">
        {info ? `${info.platform}-${info.arch}` : '—'}
      </span>
      <span className="status-item status-muted">v{info?.version ?? '0.1.0'}</span>
    </footer>
  )
}
