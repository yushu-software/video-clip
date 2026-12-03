import { useEffect, useRef, useState, type ReactElement } from 'react'
import type { UpdaterState } from '@shared/types'
import { useEditor } from '@renderer/store/editor'
import { formatBytes } from '@renderer/lib/mediaUrl'
import { Icon } from './Icon'

export function UpdateBanner(): ReactElement | null {
  const pushToast = useEditor((s) => s.pushToast)
  const [state, setState] = useState<UpdaterState | null>(null)
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null)
  const [installing, setInstalling] = useState(false)
  const [startingDownload, setStartingDownload] = useState(false)
  const lastErrorRef = useRef<string | null>(null)

  useEffect(() => {
    let mounted = true
    const apply = (next: UpdaterState): void => {
      if (!mounted) return
      setState(next)
      if (next.status === 'available' && next.manual) {
        // 用户主动检查时重新展开被“稍后”隐藏的更新提示
        setDismissedVersion(null)
      }
      if (next.status === 'error' && next.manual && next.error) {
        if (lastErrorRef.current !== next.error) {
          lastErrorRef.current = next.error
          pushToast({ kind: 'error', message: `更新失败：${next.error}` })
        }
      } else {
        lastErrorRef.current = null
      }
    }
    void window.api.updater.getState().then(apply).catch(() => undefined)
    const off = window.api.updater.onState(apply)
    return () => {
      mounted = false
      off()
    }
  }, [pushToast])

  if (!state) return null
  if (!['available', 'downloading', 'downloaded'].includes(state.status)) return null

  const version = state.info?.version ?? ''
  if (dismissedVersion === version) return null

  const isDev = state.status === 'disabled'
  if (isDev) return null

  const progress = state.progress
  const percent = Math.min(100, Math.max(0, progress?.percent ?? 0))

  const dismiss = (): void => {
    setDismissedVersion(version)
  }

  const download = async (): Promise<void> => {
    setStartingDownload(true)
    try {
      await window.api.updater.download()
    } catch (error) {
      pushToast({
        kind: 'error',
        message: `下载更新失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setStartingDownload(false)
    }
  }

  const install = async (): Promise<void> => {
    setInstalling(true)
    try {
      await window.api.updater.install()
    } catch (error) {
      pushToast({
        kind: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
      setInstalling(false)
    }
  }

  return (
    <div className={`update-banner ${state.status}`} data-testid="update-banner">
      <span className="update-icon">
        <Icon name={state.status === 'downloaded' ? 'check' : 'download'} size={16} />
      </span>
      <div className="update-main">
        <div className="update-title">
          {state.status === 'available' && (
            <>
              发现新版本 <strong>v{version}</strong>
            </>
          )}
          {state.status === 'downloading' && (
            <>
              正在下载更新 <strong>v{version}</strong>
            </>
          )}
          {state.status === 'downloaded' && (
            <>
              更新已下载完成 <strong>v{version}</strong>，重启后生效
            </>
          )}
        </div>

        {state.status === 'downloading' && (
          <div className="update-progress-row">
            <div className="update-progress">
              <div className="update-progress-fill" style={{ width: `${percent}%` }} />
            </div>
            <span className="update-percent">{percent.toFixed(0)}%</span>
            {progress && progress.total > 0 && (
              <span className="update-size">
                {formatBytes(progress.transferred)} / {formatBytes(progress.total)}
              </span>
            )}
            {progress && progress.bytesPerSecond > 0 && (
              <span className="update-speed">{formatBytes(progress.bytesPerSecond)}/s</span>
            )}
          </div>
        )}

        {(state.status === 'available' || state.status === 'downloaded') && state.info?.releaseNotes && (
          <details className="update-notes-wrap">
            <summary>更新说明</summary>
            <div className="update-notes">{state.info.releaseNotes}</div>
          </details>
        )}
      </div>

      <div className="update-actions">
        {state.status === 'available' && (
          <>
            <button className="btn small ghost" onClick={dismiss}>
              稍后
            </button>
            <button
              className="btn small primary"
              onClick={() => void download()}
              disabled={startingDownload}
              data-testid="update-download"
            >
              <Icon name="download" size={13} />
              {startingDownload ? '准备中…' : '下载更新'}
            </button>
          </>
        )}
        {state.status === 'downloaded' && (
          <>
            <button className="btn small ghost" onClick={dismiss}>
              稍后
            </button>
            <button
              className="btn small primary"
              onClick={() => void install()}
              disabled={installing}
              data-testid="update-install"
            >
              <Icon name="refresh" size={13} />
              {installing ? '正在重启…' : '重启并安装'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
