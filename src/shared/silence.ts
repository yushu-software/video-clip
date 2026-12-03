import { normalizeRanges, type TimeRange } from './cut'
import type { SilenceSettings } from './ai'

/**
 * 解析 FFmpeg `silencedetect` 的输出（stderr）。
 *
 * 示例：
 *   [silencedetect @ 0000] silence_start: 1.234
 *   [silencedetect @ 0000] silence_end: 3.456 | silence_duration: 2.222
 *
 * 尾部未闭合的静音会一直持续到素材结束。解析后按 paddingSec 收缩区间，
 * 避免切掉语音起止的呼吸声 / 尾音。
 */
export function parseSilenceLog(
  stderr: string,
  duration: number,
  settings: Pick<SilenceSettings, 'paddingSec'>
): TimeRange[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  const padding = Math.max(0, Number(settings.paddingSec) || 0)
  const ranges: TimeRange[] = []
  let pendingStart: number | null = null

  const lines = stderr.split(/\r?\n/)
  for (const line of lines) {
    const match = /silence_(start|end):\s*(-?\d+(?:\.\d+)?)/.exec(line)
    if (!match) continue
    const value = parseFloat(match[2])
    if (!Number.isFinite(value)) continue
    if (match[1] === 'start') {
      if (pendingStart === null) pendingStart = Math.max(0, Math.min(value, duration))
    } else if (pendingStart !== null) {
      const end = Math.max(0, Math.min(value, duration))
      if (end > pendingStart) ranges.push({ start: pendingStart, end })
      pendingStart = null
    }
  }
  if (pendingStart !== null && duration > pendingStart) {
    ranges.push({ start: pendingStart, end: duration })
  }

  const padded: TimeRange[] = []
  for (const range of ranges) {
    const start = range.start + padding
    const end = range.end - padding
    if (end - start >= 0.08) padded.push({ start, end })
  }
  return normalizeRanges(padded, duration)
}
