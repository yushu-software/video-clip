import { app, dialog, type BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { getFfmpeg, killProcessTree, tailLines } from './ffmpeg'
import { getEncoderReport, labelForEncoder } from './capabilities'
import { probeMedia } from './media'
import { normalizeProject } from '../shared/project'
import {
  buildChapterMetadata,
  buildExportPlan,
  buildFfmpegArgs,
  type ExportPlan,
  type ProgressBarRenderInput
} from '../shared/exportPlan'
import { resolveProgressBarFont } from './progressBar'
import { IPC } from '../shared/ipc'
import type {
  EncoderId,
  EncoderPreference,
  ExportDoneEvent,
  ExportFallbackEvent,
  ExportProgressEvent,
  ExportRequest,
  Project
} from '../shared/types'

type SendFn = (channel: string, payload: unknown) => void

interface Job {
  id: string
  request: ExportRequest
  project: Project
  plan: ExportPlan
  encoders: EncoderId[]
  outputPath: string
  chapterFile: string | null
  logPath: string
  proc: ChildProcess | null
  cancelled: boolean
  doneEmitted: boolean
  startedAt: number
}

function parseTimeString(value: string): number {
  const parts = value.trim().split(':')
  if (parts.length !== 3) return 0
  const [h, m, s] = parts.map((p) => parseFloat(p))
  if (![h, m, s].every((n) => Number.isFinite(n))) return 0
  return h * 3600 + m * 60 + s
}

function parseBitrate(value: string): number | null {
  const match = /([\d.]+)\s*kbits\/s/i.exec(value)
  if (!match) return null
  const parsed = parseFloat(match[1])
  return Number.isFinite(parsed) ? Math.round(parsed) : null
}

function sanitizeFileName(name: string): string {
  return (
    name
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80) || '未命名项目'
  )
}

export function defaultOutputPath(projectName: string): string {
  const base = sanitizeFileName(projectName)
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  let dir: string
  try {
    dir = app.getPath('videos')
  } catch {
    dir = app.getPath('documents')
  }
  return path.join(dir, `${base}-${stamp}.mp4`)
}

export async function chooseOutputPath(
  win: BrowserWindow | null,
  suggested: string
): Promise<string | null> {
  const options = {
    title: '导出视频',
    defaultPath: suggested,
    filters: [{ name: 'MP4 视频', extensions: ['mp4'] }]
  }
  const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return null
  return result.filePath.toLowerCase().endsWith('.mp4') ? result.filePath : `${result.filePath}.mp4`
}

function encoderPreferenceToId(pref: EncoderPreference): EncoderId | null {
  if (pref === 'cpu') return 'libx264'
  if (pref === 'nvenc') return 'h264_nvenc'
  if (pref === 'qsv') return 'h264_qsv'
  if (pref === 'amf') return 'h264_amf'
  return null
}

function formatCommand(bin: string, args: string[]): string {
  return [bin, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ')
}

/**
 * FFmpeg Sidecar 调度器：
 * - 导出任务串行执行（有界并发队列）
 * - 解析 -progress pipe:1 的 stdout 输出
 * - 自动模式下硬件编码失败时回退 libx264
 * - 取消时结束整个进程树
 */
export class ExportManager {
  private queue: Job[] = []
  private running: Job | null = null
  private readonly send: SendFn

  constructor(send: SendFn) {
    this.send = send
  }

  async start(request: ExportRequest): Promise<{ jobId: string }> {
    const project = normalizeProject(request.project)
    const clips = project.tracks[0]?.clips ?? []
    if (clips.length === 0) throw new Error('时间轴为空，无法导出')

    const outputPath = path.resolve(request.outputPath)
    if (!outputPath.toLowerCase().endsWith('.mp4')) {
      throw new Error('导出文件必须使用 .mp4 扩展名')
    }
    await fs.mkdir(path.dirname(outputPath), { recursive: true })

    const missing: string[] = []
    for (const clip of clips) {
      try {
        await fs.access(clip.sourcePath)
      } catch {
        missing.push(clip.sourceName || clip.sourcePath)
      }
    }
    if (missing.length > 0) {
      throw new Error(`以下素材文件已丢失，无法导出：\n${Array.from(new Set(missing)).join('\n')}`)
    }

    // 补全缺失的媒体信息（决定是否存在音频流）
    const known = new Map(project.media.map((m) => [m.path, m]))
    for (const clip of clips) {
      if (!known.has(clip.sourcePath)) {
        try {
          const info = await probeMedia(clip.sourcePath)
          project.media.push(info)
          known.set(info.path, info)
        } catch (error) {
          throw new Error(
            `无法读取素材 ${clip.sourceName}：${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
    }

    let progressBarInput: ProgressBarRenderInput | null = null
    const progressBar = project.progressBar
    if (progressBar.enabled) {
      let fontFile: string | null = null
      if (progressBar.showLabels) {
        fontFile = resolveProgressBarFont(progressBar.fontPath)
        if (!fontFile) {
          throw new Error(
            '进度条需要字体文件。请在「进度条」面板选择字体，或在系统中安装微软雅黑 / 黑体。'
          )
        }
      }
      let iconFile: string | null = null
      if (progressBar.showIcon) {
        if (!progressBar.iconPath) {
          throw new Error('已启用进度条图标，但尚未选择图标文件')
        }
        try {
          await fs.access(progressBar.iconPath)
        } catch {
          throw new Error(`进度条图标文件不存在：${progressBar.iconPath}`)
        }
        iconFile = progressBar.iconPath
      }
      progressBarInput = {
        settings: progressBar,
        fontFile,
        iconFile
      }
    }

    const plan = buildExportPlan(
      clips,
      project.media,
      {
        width: request.width,
        height: request.height,
        fps: request.fps,
        quality: request.quality
      },
      progressBarInput
    )
    if (plan.duration <= 0.05) throw new Error('时间轴为空，无法导出')

    const report = await getEncoderReport()
    const requested = encoderPreferenceToId(request.encoder)
    let encoders: EncoderId[]
    if (request.encoder === 'auto') {
      encoders = report.preferred === 'libx264' ? ['libx264'] : [report.preferred, 'libx264']
    } else if (requested) {
      const descriptor = report.encoders.find((e) => e.id === requested)
      if (!descriptor?.available) {
        throw new Error(
          `${labelForEncoder(requested)} 当前不可用：${descriptor?.error ?? '硬件或驱动不支持'}`
        )
      }
      encoders = [requested]
    } else {
      encoders = [report.preferred]
    }

    const jobId = crypto.randomUUID()
    let chapterFile: string | null = null
    if (request.includeChapters) {
      const metadata = buildChapterMetadata(project.markers, plan.duration)
      if (metadata) {
        const dir = path.join(app.getPath('temp'), 'videoclip-exports')
        await fs.mkdir(dir, { recursive: true })
        chapterFile = path.join(dir, `chapters-${jobId}.txt`)
        await fs.writeFile(chapterFile, metadata, 'utf8')
      }
    }

    const logDir = path.join(app.getPath('userData'), 'logs')
    await fs.mkdir(logDir, { recursive: true }).catch(() => undefined)

    const job: Job = {
      id: jobId,
      request: { ...request, project, outputPath },
      project,
      plan,
      encoders,
      outputPath,
      chapterFile,
      logPath: path.join(logDir, `export-${jobId}.log`),
      proc: null,
      cancelled: false,
      doneEmitted: false,
      startedAt: Date.now()
    }

    this.queue.push(job)
    void this.pump()
    return { jobId }
  }

  isBusy(): boolean {
    return Boolean(this.running) || this.queue.length > 0
  }

  /** 应用退出时终止子进程，避免遗留 ffmpeg 继续写文件。 */
  dispose(): void {
    for (const job of this.queue) {
      job.cancelled = true
      if (job.chapterFile) void fs.unlink(job.chapterFile).catch(() => undefined)
    }
    this.queue = []
    if (this.running) {
      this.running.cancelled = true
      killProcessTree(this.running.proc)
    }
  }

  cancel(jobId: string): void {
    const queuedIndex = this.queue.findIndex((j) => j.id === jobId)
    if (queuedIndex >= 0) {
      const [job] = this.queue.splice(queuedIndex, 1)
      job.cancelled = true
      this.emitDone(job, { ok: false, error: '已取消导出' })
      return
    }
    if (this.running?.id === jobId) {
      this.running.cancelled = true
      killProcessTree(this.running.proc)
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return
    const job = this.queue.shift()
    if (!job) return
    this.running = job
    try {
      await this.execute(job)
    } catch (error) {
      await this.appendLog(
        job,
        `\n[调度器异常] ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`
      )
      this.emitDone(job, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        logPath: job.logPath
      })
    } finally {
      this.running = null
      void this.cleanup(job)
      void this.pump()
    }
  }

  private async execute(job: Job): Promise<void> {
    job.startedAt = Date.now()
    const ffmpeg = await getFfmpeg()
    await this.appendLog(
      job,
      `[VideoClip 导出]\n时间: ${new Date().toISOString()}\nFFmpeg: ${ffmpeg.ffmpeg}\n` +
        `输出: ${job.outputPath}\n时长: ${job.plan.duration.toFixed(3)}s\n` +
        `编码器顺序: ${job.encoders.join(' -> ')}\n`
    )

    let lastError = ''
    for (let attempt = 0; attempt < job.encoders.length; attempt++) {
      if (job.cancelled) break
      const encoder = job.encoders[attempt]
      await this.appendLog(job, `\n=== 尝试编码器 ${encoder} ===\n`)
      this.emitProgress(job, 0, null, null, null, true)

      const result = await this.runAttempt(job, ffmpeg.ffmpeg, encoder)
      if (result.ok) {
        const stat = await fs.stat(job.outputPath).catch(() => null)
        await this.appendLog(job, `\n=== 导出成功 (${encoder}) ===\n`)
        this.emitDone(job, {
          ok: true,
          outputPath: job.outputPath,
          encoder,
          durationMs: Date.now() - job.startedAt,
          fileSize: stat?.size,
          logPath: job.logPath
        })
        return
      }

      lastError = result.error ?? '未知错误'
      await this.appendLog(job, `\n[失败] ${lastError}\n`)
      if (job.cancelled) break

      const next = job.encoders[attempt + 1]
      if (next) {
        const fallback: ExportFallbackEvent = {
          jobId: job.id,
          from: encoder,
          to: next,
          reason: lastError
        }
        this.safeSend(IPC.exportFallback, fallback)
        await this.appendLog(job, `[回退] ${encoder} -> ${next}\n`)
      }
    }

    if (job.cancelled) {
      this.emitDone(job, { ok: false, error: '已取消导出', logPath: job.logPath })
    } else {
      this.emitDone(job, {
        ok: false,
        error: lastError || '导出失败',
        logPath: job.logPath
      })
    }
  }

  private runAttempt(
    job: Job,
    ffmpegBin: string,
    encoder: EncoderId
  ): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      const args = buildFfmpegArgs(job.plan, {
        outputPath: job.outputPath,
        encoder,
        quality: job.request.quality,
        chapterFile: job.chapterFile,
        title: job.project.name
      })
      void this.appendLog(job, `\n$ ${formatCommand(ffmpegBin, args)}\n`)

      let child: ChildProcess
      try {
        child = spawn(ffmpegBin, args, {
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        })
      } catch (error) {
        resolve({ ok: false, error: error instanceof Error ? error.message : String(error) })
        return
      }
      job.proc = child

      let stdoutBuffer = ''
      let stderr = ''
      let spawnError: string | null = null
      let lastEmitAt = 0
      let outputSeconds = 0
      let speed: string | null = null
      let fps: number | null = null
      let bitrate: number | null = null

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuffer += chunk.toString('utf8')
        if (stdoutBuffer.length > 1_000_000) stdoutBuffer = stdoutBuffer.slice(-200_000)
        const lines = stdoutBuffer.split(/\r?\n/)
        stdoutBuffer = lines.pop() ?? ''
        for (const line of lines) {
          const eq = line.indexOf('=')
          if (eq <= 0) continue
          const key = line.slice(0, eq).trim()
          const value = line.slice(eq + 1).trim()
          if (key === 'out_time_us' || key === 'out_time_ms') {
            const micros = Number(value)
            if (Number.isFinite(micros) && micros >= 0) outputSeconds = micros / 1_000_000
          } else if (key === 'out_time') {
            const parsed = parseTimeString(value)
            if (parsed > 0) outputSeconds = parsed
          } else if (key === 'speed') {
            speed = value === 'N/A' ? null : value
          } else if (key === 'fps') {
            const parsed = parseFloat(value)
            fps = Number.isFinite(parsed) ? parsed : null
          } else if (key === 'bitrate') {
            bitrate = parseBitrate(value)
          }
        }
        const now = Date.now()
        if (now - lastEmitAt >= 200) {
          lastEmitAt = now
          this.emitProgress(job, outputSeconds, speed, fps, bitrate)
        }
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
        if (stderr.length > 200_000) stderr = stderr.slice(-100_000)
      })

      child.on('error', (error) => {
        spawnError = error.message
      })

      child.on('close', (code) => {
        job.proc = null
        void this.appendLog(job, `\n[ffmpeg stderr]\n${stderr}\n[退出码] ${code}\n`)
        if (job.cancelled) {
          resolve({ ok: false, error: '已取消导出' })
          return
        }
        if (code === 0) {
          this.emitProgress(job, job.plan.duration, speed, fps, bitrate, true)
          resolve({ ok: true })
          return
        }

        const meaningful = stderr
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) =>
            /error|invalid|failed|unable|could not|no such|not found|unsupported|denied/i.test(l)
          )
          .slice(-5)
          .join('\n')
        const error =
          spawnError ||
          meaningful ||
          tailLines(stderr, 5, 1000) ||
          `FFmpeg 退出码 ${code}`
        resolve({ ok: false, error })
      })
    })
  }

  private emitProgress(
    job: Job,
    seconds: number,
    speed: string | null,
    fps: number | null,
    bitrate: number | null,
    force = false
  ): void {
    const duration = Math.max(0.001, job.plan.duration)
    const clamped = Math.min(Math.max(seconds, 0), duration)
    const percent = Math.min(99.9, (clamped / duration) * 100)
    const event: ExportProgressEvent = {
      jobId: job.id,
      percent: force && clamped >= duration ? 100 : Math.round(percent * 10) / 10,
      timeSec: clamped,
      durationSec: job.plan.duration,
      speed,
      fps,
      bitrateKbps: bitrate
    }
    this.safeSend(IPC.exportProgress, event)
  }

  private emitDone(job: Job, payload: Omit<ExportDoneEvent, 'jobId'>): void {
    if (job.doneEmitted) return
    job.doneEmitted = true
    this.safeSend(IPC.exportDone, { ...payload, jobId: job.id })
  }

  private async cleanup(job: Job): Promise<void> {
    if (job.chapterFile) {
      await fs.unlink(job.chapterFile).catch(() => undefined)
      job.chapterFile = null
    }
  }

  private async appendLog(job: Job, text: string): Promise<void> {
    try {
      await fs.appendFile(job.logPath, text, 'utf8')
    } catch {
      /* 日志失败不影响导出 */
    }
  }

  private safeSend(channel: string, payload: unknown): void {
    try {
      this.send(channel, payload)
    } catch {
      /* 窗口可能已关闭 */
    }
  }
}
