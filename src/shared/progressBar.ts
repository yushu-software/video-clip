/**
 * 进度条图层的纯函数内核：配置归一化、分段表格、像素几何、FFmpeg 图层生成。
 *
 * 配置中的尺寸均以 1080p 为基准，渲染时按输出分辨率同比缩放，
 * 保证 1080p / 720p / 4K 导出观感一致。
 */

import type { ChapterMarker, ProgressBarSegment, ProgressBarSettings } from './types'

export type { ProgressBarSegment }

export const PROGRESS_BAR_BASE_HEIGHT = 1080
export const PROGRESS_BAR_BASE_WIDTH = 1920

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/
const EPS = 1e-4

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function normalizeColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_COLOR.test(value) ? value.toLowerCase() : fallback
}

function normalizeString(value: unknown, fallback: string, maxLength: number): string {
  if (typeof value !== 'string') return fallback
  return value.trim().slice(0, maxLength)
}

function normalizeBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function defaultProgressBarSettings(enabled = false): ProgressBarSettings {
  return {
    enabled,
    position: 'bottom',
    heightPx: 64,
    marginPx: 10,
    fillColor: '#e8741c',
    backgroundColor: '#140a05',
    borderColor: '#ffffff',
    borderWidthPx: 2,
    cornerRadiusPx: 32,
    separatorColor: '#ffffff',
    textColor: '#ffffff',
    fontPath: '',
    fontSizePx: 26,
    reverse: false,
    showLabels: true,
    segments: [],
    showIcon: false,
    iconPath: '',
    iconWidthPx: 40,
    iconHeightPx: 40,
    iconOffsetXPx: 0,
    iconOffsetYPx: 0
  }
}

export function normalizeProgressBarSettings(raw: unknown): ProgressBarSettings {
  const defaults = defaultProgressBarSettings()
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProgressBarSettings>
  // 旧版配置带 widthPx；新版宽度自适应，旧项目一次性迁移到新的默认边距 0
  const legacyLayout = raw !== null && typeof raw === 'object' && 'widthPx' in raw
  // 旧版默认是黄条 + 蓝黑底；一次性迁移到新的橙棕渐变默认样式
  const legacyDefaultColors =
    typeof input.fillColor === 'string' &&
    input.fillColor.toLowerCase() === '#f5c518' &&
    typeof input.backgroundColor === 'string' &&
    input.backgroundColor.toLowerCase() === '#05070a'
  return {
    enabled: normalizeBool(input.enabled, defaults.enabled),
    position: input.position === 'top' ? 'top' : 'bottom',
    heightPx: clampNumber(input.heightPx, 4, 720, defaults.heightPx),
    marginPx: legacyLayout
      ? defaults.marginPx
      : clampNumber(input.marginPx, 0, 1080, defaults.marginPx),
    fillColor: legacyDefaultColors
      ? defaults.fillColor
      : normalizeColor(input.fillColor, defaults.fillColor),
    backgroundColor: legacyDefaultColors
      ? defaults.backgroundColor
      : normalizeColor(input.backgroundColor, defaults.backgroundColor),
    borderColor: normalizeColor(input.borderColor, defaults.borderColor),
    borderWidthPx: clampNumber(input.borderWidthPx, 0, 200, defaults.borderWidthPx),
    cornerRadiusPx: clampNumber(input.cornerRadiusPx, 0, 720, defaults.cornerRadiusPx),
    separatorColor: normalizeColor(input.separatorColor, defaults.separatorColor),
    textColor: normalizeColor(input.textColor, defaults.textColor),
    fontPath: normalizeString(input.fontPath, '', 600),
    fontSizePx: clampNumber(input.fontSizePx, 4, 240, defaults.fontSizePx),
    reverse: normalizeBool(input.reverse, defaults.reverse),
    showLabels: normalizeBool(input.showLabels, defaults.showLabels),
    segments: normalizeProgressBarSegments(input.segments),
    showIcon: normalizeBool(input.showIcon, defaults.showIcon),
    iconPath: normalizeString(input.iconPath, '', 600),
    iconWidthPx: clampNumber(input.iconWidthPx, 4, 720, defaults.iconWidthPx),
    iconHeightPx: clampNumber(input.iconHeightPx, 4, 720, defaults.iconHeightPx),
    iconOffsetXPx: clampNumber(input.iconOffsetXPx, -1080, 1080, defaults.iconOffsetXPx),
    iconOffsetYPx: clampNumber(input.iconOffsetYPx, -1080, 1080, defaults.iconOffsetYPx)
  }
}

export const MAX_PROGRESS_BAR_SEGMENTS = 50

function cleanLabel(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function roundTime(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** 宽容地读取项目 JSON / UI 中的分段表格。保留用户的行顺序。 */
export function normalizeProgressBarSegments(raw: unknown): ProgressBarSegment[] {
  if (!Array.isArray(raw)) return []
  const segments: ProgressBarSegment[] = []
  const usedIds = new Set<string>()
  raw.forEach((item, index) => {
    if (segments.length >= MAX_PROGRESS_BAR_SEGMENTS) return
    if (!item || typeof item !== 'object') return
    const input = item as Partial<ProgressBarSegment>
    const start = Number(input.start)
    const end = Number(input.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) return
    if (start < 0 || end - start < 0.01) return
    const text =
      typeof input.text === 'string' && cleanLabel(input.text)
        ? cleanLabel(input.text).slice(0, 60)
        : `分段 ${index + 1}`
    let id =
      typeof input.id === 'string' && /^[\w-]{1,64}$/.test(input.id)
        ? input.id
        : `seg-${index}`
    while (usedIds.has(id)) id = `${id}-${index}`
    usedIds.add(id)
    segments.push({ id, start: roundTime(start), end: roundTime(end), text })
  })
  return segments
}

/** 从项目章节生成初始分段（用于旧项目迁移 / “从章节导入”）。 */
export function segmentsFromChapters(
  markers: ChapterMarker[],
  duration: number,
  leadTitle = '片头'
): ProgressBarSegment[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  const candidates = [...markers]
    .filter(
      (marker) =>
        Number.isFinite(marker.time) && marker.time >= 0 && marker.time < duration - EPS
    )
    .sort((a, b) => a.time - b.time)
  const valid: ChapterMarker[] = []
  for (const marker of candidates) {
    const previous = valid[valid.length - 1]
    if (previous && marker.time - previous.time <= EPS) continue
    valid.push(marker)
  }
  if (valid.length === 0) return []

  const segments: ProgressBarSegment[] = []
  const leadEnd = valid[0].time
  if (leadEnd > EPS) {
    segments.push({
      id: 'lead',
      start: 0,
      end: leadEnd,
      text: cleanLabel(leadTitle) || '片头'
    })
  }
  for (let i = 0; i < valid.length; i++) {
    const start = valid[i].time
    const end = valid[i + 1]?.time ?? duration
    if (end - start <= EPS) continue
    segments.push({
      id: valid[i].id,
      start,
      end,
      text: cleanLabel(valid[i].title) || `分段 ${i + 1}`
    })
  }
  return segments.slice(0, MAX_PROGRESS_BAR_SEGMENTS)
}

/** 供预览/导出使用的有效分段：裁剪到片长、移除空段并按开始时间排序。 */
export function renderableSegments(
  segments: ProgressBarSegment[],
  duration: number
): ProgressBarSegment[] {
  if (!Number.isFinite(duration) || duration <= 0) return []
  return segments
    .map((segment) => ({
      ...segment,
      start: Math.max(0, Math.min(segment.start, duration)),
      end: Math.max(0, Math.min(segment.end, duration))
    }))
    .filter((segment) => segment.end - segment.start > 0.005)
    .sort((a, b) => a.start - b.start || a.end - b.end)
}

/**
 * 新增行的默认区间：从现有分段的最大结束时间补到片尾。
 * 例如片长 170s，现有 0–20 / 2–100，则新增 100–170；
 * 若最大结束时间已经到达片尾，返回 null（调用方提示不能添加）。
 */
export function nextSegmentRange(
  segments: ProgressBarSegment[],
  duration: number
): { start: number; end: number } | null {
  if (!Number.isFinite(duration) || duration <= 0.05) return null
  const maxEnd = segments.reduce(
    (max, segment) => Math.max(max, Number.isFinite(segment.end) ? segment.end : 0),
    0
  )
  const start = Math.max(0, Math.min(maxEnd, duration))
  if (start >= duration - 0.05) return null
  if (duration - start < 0.05) return null
  return { start: roundTime(start), end: roundTime(duration) }
}

export interface ProgressBarRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ProgressBarLabelRect extends ProgressBarRect {
  text: string
  fontSize: number
}

export interface ProgressBarGeometry {
  /** 1080p 基准到当前输出分辨率的缩放系数 */
  scale: number
  bar: ProgressBarRect
  fill: ProgressBarRect
  /** 圆角半径（像素，0 = 直角） */
  radius: number
  /** 边框线宽（像素，0 = 无边框） */
  borderWidth: number
  separatorWidth: number
  /** 分隔线高度（居中对齐，略短于进度条） */
  separatorHeight: number
  /** 分隔线中心的 x 坐标 */
  separators: number[]
  labels: ProgressBarLabelRect[]
  icon: ProgressBarRect | null
  fontPx: number
}

/**
 * 计算进度条在指定输出尺寸下的像素几何。
 * ratio 为 0–1 的播放进度；DOM 预览和 FFmpeg 导出共用这套坐标语义。
 */
export function progressBarGeometry(
  settings: ProgressBarSettings,
  outputWidth: number,
  outputHeight: number,
  segments: ProgressBarSegment[],
  duration: number,
  ratio: number
): ProgressBarGeometry | null {
  if (
    !Number.isFinite(outputWidth) ||
    !Number.isFinite(outputHeight) ||
    outputWidth <= 0 ||
    outputHeight <= 0 ||
    !Number.isFinite(duration) ||
    duration <= 0
  ) {
    return null
  }
  const ordered = [...segments].sort((a, b) => a.start - b.start || a.end - b.end)
  const width = Math.round(outputWidth)
  const height = Math.round(outputHeight)
  // 同时受宽高约束，竖屏视频不会把进度条撑出画面
  const scale = Math.min(
    height / PROGRESS_BAR_BASE_HEIGHT,
    width / PROGRESS_BAR_BASE_WIDTH
  )
  if (!Number.isFinite(scale) || scale <= 0) return null

  // 宽度始终与画面同宽（自适应），高度/字号/边距按 1080p 基准缩放
  const barWidth = width
  // 高度取偶数，便于 yuv420 下 overlay/边框对齐，避免 1px 偏移
  let barHeight = Math.min(
    height,
    Math.max(2, Math.ceil((settings.heightPx * scale) / 2) * 2)
  )
  const margin = Math.max(
    0,
    Math.min(Math.round(settings.marginPx * scale), Math.max(0, height - barHeight))
  )
  barHeight = Math.max(2, Math.min(barHeight, height))
  const barX = 0
  const barY =
    settings.position === 'top'
      ? margin
      : Math.max(0, Math.min(height - barHeight, height - margin - barHeight))
  const bar: ProgressBarRect = { x: barX, y: barY, width: barWidth, height: barHeight }

  const radius = Math.min(barHeight / 2, Math.max(0, settings.cornerRadiusPx * scale))
  const maxBorder = Math.max(0, Math.floor(Math.min(barWidth, barHeight) / 2) - 1)
  const borderWidth =
    settings.borderWidthPx > 0
      ? Math.min(maxBorder, Math.max(1, Math.round(settings.borderWidthPx * scale)))
      : 0

  const progress = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0))
  const fillWidth = barWidth * progress
  const fill: ProgressBarRect = {
    x: Math.round(settings.reverse ? barX + barWidth - fillWidth : barX),
    y: barY,
    width: Math.round(fillWidth),
    height: barHeight
  }

  const fontPx = Math.max(
    4,
    Math.min(
      Math.round(settings.fontSizePx * scale),
      Math.max(4, Math.round(barHeight * 0.72))
    )
  )
  const separatorWidth = Math.max(1, Math.round(2 * scale))
  const separatorHeight = Math.max(1, Math.round(barHeight * 0.56))

  const separators: number[] = []
  for (let i = 0; i < ordered.length - 1; i++) {
    const boundary = ordered[i].end / duration
    if (boundary <= EPS || boundary >= 1 - EPS) continue
    const x = Math.round(
      barX + (settings.reverse ? 1 - boundary : boundary) * barWidth
    )
    if (!separators.includes(x)) separators.push(x)
  }
  separators.sort((a, b) => a - b)

  const labels: ProgressBarLabelRect[] = []
  if (settings.showLabels) {
    for (const segment of ordered) {
      const text = cleanLabel(segment.text)
      if (!text) continue
      const startRatio = segment.start / duration
      const endRatio = segment.end / duration
      const visualStart = settings.reverse ? 1 - endRatio : startRatio
      const visualWidth = Math.max(0, endRatio - startRatio)
      const labelWidth = visualWidth * barWidth
      if (labelWidth <= 1) continue
      labels.push({
        x: barX + visualStart * barWidth,
        y: barY,
        width: labelWidth,
        height: barHeight,
        text,
        fontSize: fontPx
      })
    }
  }

  let icon: ProgressBarRect | null = null
  if (settings.showIcon && settings.iconPath) {
    const iconWidth = Math.max(1, Math.round(settings.iconWidthPx * scale))
    const iconHeight = Math.max(1, Math.round(settings.iconHeightPx * scale))
    const tip = settings.reverse ? barX + barWidth - fillWidth : barX + fillWidth
    icon = {
      x: Math.round(
        tip - iconWidth / 2 + settings.iconOffsetXPx * scale
      ),
      y: Math.round(
        barY + barHeight / 2 - iconHeight / 2 + settings.iconOffsetYPx * scale
      ),
      width: iconWidth,
      height: iconHeight
    }
  }

  return {
    scale,
    bar,
    fill,
    radius,
    borderWidth,
    separatorWidth,
    separatorHeight,
    separators,
    labels,
    icon,
    fontPx
  }
}

/* ---------- FFmpeg 图层生成 ---------- */

function fmt(value: number): string {
  return (Math.round(value * 1000) / 1000).toString()
}

function ffmpegColor(hex: string): string {
  return `0x${HEX_COLOR.test(hex) ? hex.slice(1) : 'ffffff'}`
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const value = HEX_COLOR.test(hex) ? hex.slice(1) : 'ffffff'
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16)
  }
}

/** 进度条填充渐变：左端自动加深，右端为用户选择的颜色。 */
export function progressBarFillGradient(fillColor: string): { start: string; end: string } {
  const end = normalizeColor(fillColor, '#e8741c')
  const { r, g, b } = hexToRgb(end)
  const darken = (channel: number): string =>
    Math.max(0, Math.min(255, Math.round(channel * 0.18)))
      .toString(16)
      .padStart(2, '0')
  return { start: `#${darken(r)}${darken(g)}${darken(b)}`, end }
}

/** drawtext 的文本转义（filtergraph 语法）。 */
export function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\r?\n/g, ' ')
}

function escapeFontPath(fontFile: string): string {
  return fontFile
    .replace(/\\/g, '/')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/,/g, '\\,')
}

function truncateLabel(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  const chars = Array.from(text)
  if (chars.length <= maxChars) return text
  if (maxChars <= 1) return '…'
  return `${chars.slice(0, maxChars - 1).join('')}…`
}

/** 生成 FFmpeg geq 使用的圆角矩形内部判定表达式（1=内部，0=外部）。 */
function roundedRectExpr(
  offsetX: number,
  offsetY: number,
  width: number,
  height: number,
  radius: number
): string {
  if (width <= 0 || height <= 0) return '0'
  const x0 = offsetX
  const y0 = offsetY
  const x1 = offsetX + width
  const y1 = offsetY + height
  const r = Math.max(0, Math.min(radius, width / 2, height / 2))
  if (r <= 0.001) {
    return (
      `if(gte(Y,${fmt(y0)}),if(lt(Y,${fmt(y1)}),` +
      `if(lt(X,${fmt(x1)}),if(gte(X,${fmt(x0)}),1,0),0),0),0)`
    )
  }
  const left = x0 + r
  const right = x1 - r
  const top = y0 + r
  const bottom = y1 - r
  const circle = (cx: number, cy: number): string =>
    `if(lte(pow(X-${fmt(cx)},2)+pow(Y-${fmt(cy)},2),${fmt(r * r)}),1,0)`
  const body =
    `if(lt(X,${fmt(left)}),` +
    `if(lt(Y,${fmt(top)}),${circle(left, top)},` +
    `if(gte(Y,${fmt(bottom)}),${circle(left, bottom)},1)),` +
    `if(gte(X,${fmt(right)}),` +
    `if(lt(Y,${fmt(top)}),${circle(right, top)},` +
    `if(gte(Y,${fmt(bottom)}),${circle(right, bottom)},1)),1))`
  return `if(gte(Y,${fmt(y0)}),if(lt(Y,${fmt(y1)}),${body},0),0)`
}

export function progressBarIconInputArgs(iconPath: string): string[] {
  const ext = (/\.([a-z0-9]+)$/i.exec(iconPath)?.[1] ?? '').toLowerCase()
  if (ext === 'gif') return ['-ignore_loop', '0', '-i', iconPath]
  if (['mp4', 'webm', 'mov', 'mkv', 'm4v'].includes(ext)) {
    return ['-stream_loop', '-1', '-i', iconPath]
  }
  return ['-loop', '1', '-i', iconPath]
}

export interface ProgressBarChainOptions {
  settings: ProgressBarSettings
  segments: ProgressBarSegment[]
  duration: number
  width: number
  height: number
  /** 输出帧率（用于生成动态填充源） */
  fps?: number
  /** 字体文件；为空时跳过所有文字 */
  fontFile: string | null
  /** 上游视频标签，默认 concatv */
  inputLabel?: string
  /** 图标在 FFmpeg 输入列表中的索引；为空表示不叠加图标 */
  iconInputIndex?: number | null
}

/**
 * 生成烧录到视频上的进度条 filter 链。
 * 动态填充通过“颜色源 + geq 时间遮罩 + overlay”实现：
 * drawbox 的 t 变量是线宽而不是时间，不能用来做进度动画。
 * 输入标签由调用方指定，输出固定为 [outv]。
 */
export function buildProgressBarChains(options: ProgressBarChainOptions): string[] {
  const { settings, segments, duration, width, height, fontFile } = options
  const geometry = progressBarGeometry(settings, width, height, segments, duration, 0)
  if (!geometry) return []

  const { bar, fontPx, separatorHeight, radius, borderWidth } = geometry
  const fps = Math.max(1, Math.round(options.fps ?? 30))
  const bg = hexToRgb(settings.backgroundColor)
  const borderRgb = hexToRgb(settings.borderColor)
  const gradient = progressBarFillGradient(settings.fillColor)
  const startRgb = hexToRgb(gradient.start)
  const endRgb = hexToRgb(gradient.end)
  // geq 使用大写的 T（时间）与 X/Y（像素坐标）
  const progressExpr = `min(max(T/${fmt(duration)},0),1)`
  const fillCondition = settings.reverse
    ? `gte(X,${fmt(bar.width)}*(1-${progressExpr}))`
    : `lt(X,${fmt(bar.width)}*${progressExpr})`
  const gradientExpr = settings.reverse
    ? `if(gt(${progressExpr},0.001),min(max((${fmt(bar.width)}-X)/(${fmt(bar.width)}*${progressExpr}),0),1),0)`
    : `if(gt(${progressExpr},0.001),min(max(X/(${fmt(bar.width)}*${progressExpr}),0),1),0)`
  const outerExpr = roundedRectExpr(0, 0, bar.width, bar.height, radius)
  const innerExpr =
    borderWidth > 0
      ? roundedRectExpr(
          borderWidth,
          borderWidth,
          bar.width - borderWidth * 2,
          bar.height - borderWidth * 2,
          Math.max(0, radius - borderWidth)
        )
      : outerExpr
  const borderExpr = borderWidth > 0 ? `if(${outerExpr},if(${innerExpr},0,1),0)` : '0'
  const fillR = `${startRgb.r}+(${endRgb.r}-${startRgb.r})*${gradientExpr}`
  const fillG = `${startRgb.g}+(${endRgb.g}-${startRgb.g})*${gradientExpr}`
  const fillB = `${startRgb.b}+(${endRgb.b}-${startRgb.b})*${gradientExpr}`
  const rExpr = `if(${borderExpr},${borderRgb.r},if(${fillCondition},${fillR},${bg.r}))`
  const gExpr = `if(${borderExpr},${borderRgb.g},if(${fillCondition},${fillG},${bg.g}))`
  const bExpr = `if(${borderExpr},${borderRgb.b},if(${fillCondition},${fillB},${bg.b}))`

  const chains: string[] = [
    `nullsrc=s=${bar.width}x${bar.height}:r=${fps}:d=${fmt(duration)},format=rgba,` +
      `geq=r='${rExpr}':g='${gExpr}':b='${bExpr}':a='255*${outerExpr}'[pbpill]`
  ]

  const overlayFilters: string[] = []
  const separatorOffset = Math.floor(geometry.separatorWidth / 2)
  const separatorY = bar.y + Math.round((bar.height - separatorHeight) / 2)
  for (const x of geometry.separators) {
    overlayFilters.push(
      `drawbox=x=${x - separatorOffset}:y=${separatorY}:w=${geometry.separatorWidth}:h=${separatorHeight}:color=${ffmpegColor(settings.separatorColor)}:t=fill`
    )
  }

  if (settings.showLabels && fontFile) {
    for (const label of geometry.labels) {
      const usableWidth = Math.max(1, label.width - 6 * geometry.scale)
      const maxChars = Math.max(1, Math.floor(usableWidth / Math.max(1, fontPx)))
      const text = truncateLabel(label.text, maxChars)
      if (!text) continue
      const centerX = label.x + label.width / 2
      const centerY = bar.y + bar.height / 2
      overlayFilters.push(
        `drawtext=fontfile='${escapeFontPath(fontFile)}':text='${escapeDrawtext(text)}':` +
          `fontcolor=${ffmpegColor(settings.textColor)}:fontsize=${fontPx}:` +
          `x='${fmt(centerX)}-text_w/2':y='${fmt(centerY)}-text_h/2':expansion=none`
      )
    }
  }

  const iconIndex = options.iconInputIndex
  const hasIcon = iconIndex !== null && iconIndex !== undefined && geometry.icon !== null
  const compositeLabel = hasIcon ? 'pbbar' : 'outv'
  // 药丸形背景+渐变填充由同一个动态源生成；按主视频时长重复末帧
  const compositeFilters = [
    `[${options.inputLabel ?? 'concatv'}][pbpill]overlay=x=${bar.x}:y=${bar.y}:eval=frame:eof_action=repeat`,
    ...overlayFilters
  ]
  chains.push(`${compositeFilters.join(',')}[${compositeLabel}]`)

  if (hasIcon && geometry.icon) {
    const icon = geometry.icon
    const overlayProgress = `min(max(t/${fmt(duration)},0),1)`
    const tipExpr = settings.reverse
      ? `${fmt(bar.x)}+${fmt(bar.width)}-${fmt(bar.width)}*${overlayProgress}`
      : `${fmt(bar.x)}+${fmt(bar.width)}*${overlayProgress}`
    const iconXExpr = `${tipExpr}-${fmt(icon.width / 2)}+${fmt(settings.iconOffsetXPx * geometry.scale)}`
    chains.push(
      `[${iconIndex}:v]scale=w=${icon.width}:h=${icon.height}:flags=bicubic,format=rgba[pbicon]`
    )
    chains.push(
      `[pbbar][pbicon]overlay=x='${iconXExpr}':y=${icon.y}:eval=frame:shortest=1[outv]`
    )
  }

  return chains
}
