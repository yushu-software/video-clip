import { useMemo, type ReactElement } from 'react'
import type { ProgressBarSettings } from '@shared/types'
import {
  progressBarFillGradient,
  progressBarGeometry,
  renderableSegments
} from '@shared/progressBar'
import { mediaUrl } from '@renderer/lib/mediaUrl'

const VIDEO_ICON_EXTENSIONS = ['mp4', 'webm', 'mov', 'mkv', 'm4v']

function isVideoIcon(iconPath: string): boolean {
  const ext = /\.([a-z0-9]+)$/i.exec(iconPath)?.[1]?.toLowerCase() ?? ''
  return VIDEO_ICON_EXTENSIONS.includes(ext)
}

export interface ProgressBarOverlayProps {
  settings: ProgressBarSettings
  duration: number
  ratio: number
  /** 叠加区域（即视频画面）的 CSS 像素尺寸 */
  width: number
  height: number
  className?: string
}

/**
 * 播放器 / 配置面板中的进度条图层预览。
 * 与导出共用 progressBarGeometry，保证预览位置和烧录结果一致。
 */
export function ProgressBarOverlay({
  settings,
  duration,
  ratio,
  width,
  height,
  className
}: ProgressBarOverlayProps): ReactElement | null {
  const segments = useMemo(
    () => renderableSegments(settings.segments, duration),
    [settings.segments, duration]
  )
  const geometry = useMemo(
    () => progressBarGeometry(settings, width, height, segments, duration, ratio),
    [settings, width, height, segments, duration, ratio]
  )

  if (!geometry || width <= 0 || height <= 0) return null
  const {
    bar,
    fill,
    icon,
    labels,
    separators,
    separatorWidth,
    separatorHeight,
    radius,
    borderWidth
  } = geometry
  const labelPadding = Math.max(1, Math.round(2 * geometry.scale))
  const gradient = progressBarFillGradient(settings.fillColor)
  const fillGradient = settings.reverse
    ? `linear-gradient(270deg, ${gradient.start}, ${gradient.end})`
    : `linear-gradient(90deg, ${gradient.start}, ${gradient.end})`

  return (
    <div
      className={`progress-bar-overlay ${className ?? ''}`}
      style={{ width, height }}
      aria-hidden="true"
    >
      <div
        className="pb-bar"
        style={{
          left: bar.x,
          top: bar.y,
          width: bar.width,
          height: bar.height,
          background: settings.backgroundColor,
          borderRadius: radius
        }}
      >
        <div
          className="pb-fill"
          style={{
            left: fill.x - bar.x,
            width: fill.width,
            height: bar.height,
            background: fillGradient
          }}
        />
        {separators.map((x, index) => (
          <div
            key={`sep-${index}-${x}`}
            className="pb-separator"
            style={{
              left: x - bar.x - Math.floor(separatorWidth / 2),
              top: (bar.height - separatorHeight) / 2,
              width: separatorWidth,
              height: separatorHeight,
              background: settings.separatorColor
            }}
          />
        ))}
        {labels.map((label, index) => (
          <div
            key={`label-${index}-${label.x}`}
            className="pb-label"
            style={{
              left: label.x - bar.x,
              width: label.width,
              height: bar.height,
              fontSize: label.fontSize,
              color: settings.textColor,
              padding: `0 ${labelPadding}px`
            }}
            title={label.text}
          >
            <span className="pb-label-text">{label.text}</span>
          </div>
        ))}
        {borderWidth > 0 && (
          <div
            className="pb-border"
            style={{
              borderRadius: radius,
              boxShadow: `inset 0 0 0 ${borderWidth}px ${settings.borderColor}`
            }}
          />
        )}
      </div>

      {icon && settings.showIcon && settings.iconPath && (
        isVideoIcon(settings.iconPath) ? (
          <video
            className="pb-icon"
            src={mediaUrl(settings.iconPath)}
            style={{ left: icon.x, top: icon.y, width: icon.width, height: icon.height }}
            autoPlay
            loop
            muted
            playsInline
          />
        ) : (
          <img
            className="pb-icon"
            src={mediaUrl(settings.iconPath)}
            style={{ left: icon.x, top: icon.y, width: icon.width, height: icon.height }}
            alt=""
            draggable={false}
          />
        )
      )}
    </div>
  )
}
