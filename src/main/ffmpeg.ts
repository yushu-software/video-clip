import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export type FfmpegSource = 'env' | 'bundled' | 'path'

export interface FfmpegInfo {
  ffmpeg: string
  ffprobe: string
  version: string
  source: FfmpegSource
}

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface BufferRunResult {
  code: number | null
  stdout: Buffer
  stderr: string
  timedOut: boolean
}

export function killProcessTree(child: ChildProcess | null | undefined): void {
  if (!child || child.pid === undefined) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
    } catch {
      /* ignore */
    }
  }
  // 兜底：即使 taskkill 失败也直接终止当前进程
  try {
    child.kill('SIGKILL')
  } catch {
    /* ignore */
  }
}

function collectString(stream: NodeJS.ReadableStream | null, onChunk: (chunk: string) => void): void {
  stream?.on('data', (data: Buffer) => onChunk(data.toString('utf8')))
}

export function runProcess(
  bin: string,
  args: string[],
  opts: { timeoutMs?: number; cwd?: string } = {}
): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let timer: NodeJS.Timeout | null = null
    let child: ChildProcess

    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut })
    }

    try {
      child = spawn(bin, args, {
        windowsHide: true,
        cwd: opts.cwd,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      resolve({
        code: null,
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false
      })
      return
    }

    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true
        killProcessTree(child)
      }, opts.timeoutMs)
    }

    collectString(child.stdout, (chunk) => {
      stdout += chunk
      if (stdout.length > 8_000_000) stdout = stdout.slice(-4_000_000)
    })
    collectString(child.stderr, (chunk) => {
      stderr += chunk
      if (stderr.length > 2_000_000) stderr = stderr.slice(-1_000_000)
    })
    child.on('error', (error) => {
      stderr += (stderr ? '\n' : '') + error.message
      finish(null)
    })
    child.on('close', (code) => finish(code))
  })
}

export function runProcessBuffer(
  bin: string,
  args: string[],
  opts: { timeoutMs?: number } = {}
): Promise<BufferRunResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let stderr = ''
    let timedOut = false
    let settled = false
    let timer: NodeJS.Timeout | null = null
    let child: ChildProcess

    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({ code, stdout: Buffer.concat(chunks), stderr, timedOut })
    }

    try {
      child = spawn(bin, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (error) {
      resolve({
        code: null,
        stdout: Buffer.alloc(0),
        stderr: error instanceof Error ? error.message : String(error),
        timedOut: false
      })
      return
    }

    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true
        killProcessTree(child)
      }, opts.timeoutMs)
    }

    child.stdout?.on('data', (data: Buffer) => {
      chunks.push(data)
      const total = chunks.reduce((n, c) => n + c.length, 0)
      if (total > 32_000_000) chunks.splice(0, chunks.length - 2)
    })
    collectString(child.stderr, (chunk) => {
      stderr += chunk
      if (stderr.length > 500_000) stderr = stderr.slice(-200_000)
    })
    child.on('error', (error) => {
      stderr += (stderr ? '\n' : '') + error.message
      finish(null)
    })
    child.on('close', (code) => finish(code))
  })
}

export function tailLines(text: string, count = 6, maxChars = 1200): string {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  return lines.slice(-count).join('\n').slice(-maxChars)
}

function parseVersionLine(stdout: string): string {
  const first = stdout.split(/\r?\n/)[0]?.trim() ?? 'ffmpeg (未知版本)'
  return first.slice(0, 220)
}

interface Candidate {
  ffmpeg: string
  ffprobe: string
  source: FfmpegSource
}

function candidates(): Candidate[] {
  const exe = process.platform === 'win32' ? '.exe' : ''
  const list: Candidate[] = []
  const seen = new Set<string>()
  const add = (candidate: Candidate): void => {
    const key = candidate.ffmpeg.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    list.push(candidate)
  }

  if (process.env.FFMPEG_PATH) {
    const ffmpeg = process.env.FFMPEG_PATH
    const dir = path.dirname(ffmpeg)
    add({
      ffmpeg,
      ffprobe: process.env.FFPROBE_PATH || path.join(dir, `ffprobe${exe}`),
      source: 'env'
    })
  }

  const archDir = `${process.platform}-${process.arch}`
  const dirs: string[] = []
  if (app.isPackaged) dirs.push(path.join(process.resourcesPath, 'bin', archDir))
  dirs.push(path.join(app.getAppPath(), 'resources', 'bin', archDir))
  dirs.push(path.join(process.cwd(), 'resources', 'bin', archDir))
  for (const dir of dirs) {
    const ffmpeg = path.join(dir, `ffmpeg${exe}`)
    if (existsSync(ffmpeg)) {
      add({ ffmpeg, ffprobe: path.join(dir, `ffprobe${exe}`), source: 'bundled' })
    }
  }

  add({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', source: 'path' })
  return list
}

let cachedInfo: FfmpegInfo | null = null
let cachedFailure: { message: string; at: number } | null = null

/**
 * 解析 FFmpeg sidecar：
 *  1. FFMPEG_PATH 环境变量
 *  2. 随应用打包的 resources/bin/<platform>-<arch>/
 *  3. 系统 PATH
 * 并对候选执行 -version 校验（打包的 shared 版本缺少 DLL 时会自动回退）。
 */
export async function getFfmpeg(force = false): Promise<FfmpegInfo> {
  if (!force && cachedInfo) return cachedInfo
  if (!force && cachedFailure && Date.now() - cachedFailure.at < 10_000) {
    throw new Error(cachedFailure.message)
  }

  const failures: string[] = []
  for (const candidate of candidates()) {
    const result = await runProcess(candidate.ffmpeg, ['-version'], { timeoutMs: 8000 })
    if (result.code !== 0) {
      failures.push(
        `${candidate.ffmpeg}: ${result.timedOut ? '启动超时' : tailLines(result.stderr, 1) || `退出码 ${result.code}`}`
      )
      continue
    }

    let ffprobe = candidate.ffprobe
    let probeOk = false
    for (const probeCandidate of [ffprobe, 'ffprobe']) {
      if (!probeCandidate) continue
      const probeResult = await runProcess(probeCandidate, ['-version'], { timeoutMs: 8000 })
      if (probeResult.code === 0) {
        ffprobe = probeCandidate
        probeOk = true
        break
      }
    }
    if (!probeOk) {
      failures.push(`ffprobe 不可用（与 ${candidate.ffmpeg} 同目录）`)
      continue
    }

    cachedInfo = {
      ffmpeg: candidate.ffmpeg,
      ffprobe,
      version: parseVersionLine(result.stdout),
      source: candidate.source
    }
    cachedFailure = null
    return cachedInfo
  }

  const message =
    '未找到可用的 FFmpeg。请设置 FFMPEG_PATH 环境变量，或运行 `npm run ffmpeg:prepare` 将 ffmpeg/ffprobe 复制到 resources/bin 目录。' +
    (failures.length ? `\n尝试结果：\n${failures.join('\n')}` : '')
  cachedFailure = { message, at: Date.now() }
  throw new Error(message)
}

export function getCachedFfmpegInfo(): FfmpegInfo | null {
  return cachedInfo
}
