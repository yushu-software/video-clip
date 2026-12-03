import { useState, type ReactElement } from 'react'
import type { AppInfo } from '@shared/types'
import { useEditor } from '@renderer/store/editor'
import { Icon } from './Icon'

export function StatusBar({ info }: { info: AppInfo | null }): ReactElement {
  const version = info?.ffmpegVersion?.match(/ffmpeg version\s+(\S+)/)?.[1] ?? null
  const pushToast = useEditor((s) => s.pushToast)
  const [checking, setChecking] = useState(false)

  const checkForUpdates = async (): Promise<void> => {
    if (checking) return
    setChecking(true)
    try {
      const state = await window.api.updater.check()
      if (state.status === 'not-available') {
        pushToast({ kind: 'info', message: `当前已是最新版本 v${state.currentVersion}` })
      } else if (state.status === 'disabled') {
        pushToast({ kind: 'info', message: '开发模式下不检查更新，请使用打包版本测试' })
      } else if (state.status === 'available' && state.info) {
        pushToast({ kind: 'info', message: `发现新版本 v${state.info.version}` })
      }
    } catch (error) {
      pushToast({
        kind: 'error',
        message: `检查更新失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setChecking(false)
    }
  }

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
      <button
        className="status-item status-version"
        onClick={() => void checkForUpdates()}
        disabled={checking}
        title="检查更新"
      >
        <Icon name="refresh" size={11} className={checking ? 'spin' : undefined} />
        v{info?.version ?? '…'}
      </button>
    </footer>
  )
}
