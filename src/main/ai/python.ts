import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { killProcessTree, runProcess, tailLines } from '../ffmpeg'

export interface PythonInfo {
  command: string
  argsPrefix: string[]
  version: string
}

let cachedPython: PythonInfo | null | undefined
let pythonFailure: { message: string; at: number } | null = null

function pythonCandidates(): { command: string; argsPrefix: string[] }[] {
  const candidates: { command: string; argsPrefix: string[] }[] = []
  const envPath = process.env.VIDEOCLIP_PYTHON || process.env.PYTHON_PATH
  if (envPath) candidates.push({ command: envPath, argsPrefix: [] })
  if (process.platform === 'win32') {
    candidates.push({ command: 'py', argsPrefix: ['-3'] })
    candidates.push({ command: 'python', argsPrefix: [] })
    candidates.push({ command: 'python3', argsPrefix: [] })
  } else {
    candidates.push({ command: 'python3', argsPrefix: [] })
    candidates.push({ command: 'python', argsPrefix: [] })
  }
  return candidates
}

/** 查找可用的 Python 解释器；结果缓存，失败缓存 30 秒避免反复等待。 */
export async function findPython(force = false): Promise<PythonInfo> {
  if (!force && cachedPython) return cachedPython
  if (!force && pythonFailure && Date.now() - pythonFailure.at < 30_000) {
    throw new Error(pythonFailure.message)
  }

  const failures: string[] = []
  for (const candidate of pythonCandidates()) {
    const result = await runProcess(
      candidate.command,
      [...candidate.argsPrefix, '--version'],
      { timeoutMs: 6000 }
    )
    const output = `${result.stdout}\n${result.stderr}`.trim()
    const match = /Python\s+(\d+)\.(\d+)\.(\d+)/i.exec(output)
    if (result.code === 0 && match) {
      const major = Number(match[1])
      const minor = Number(match[2])
      if (major < 3 || (major === 3 && minor < 9)) {
        failures.push(`${candidate.command}: Python ${match[1]}.${match[2]} 版本过低（需要 3.9+）`)
        continue
      }
      cachedPython = {
        command: candidate.command,
        argsPrefix: candidate.argsPrefix,
        version: `${match[1]}.${match[2]}.${match[3]}`
      }
      pythonFailure = null
      return cachedPython
    }
    failures.push(
      `${candidate.command}: ${
        result.timedOut ? '启动超时' : tailLines(output, 1) || `退出码 ${result.code}`
      }`
    )
  }

  const message =
    '未找到 Python 3.9+。AI 转录与声音克隆需要 Python：请安装 Python 后确保 python 命令可用，' +
    '或设置 VIDEOCLIP_PYTHON 环境变量指向 python.exe。' +
    (failures.length ? `\n尝试结果：\n${failures.join('\n')}` : '')
  pythonFailure = { message, at: Date.now() }
  throw new Error(message)
}

export function getCachedPython(): PythonInfo | null {
  return cachedPython ?? null
}

/** resources/python 在开发目录与安装包中的位置。 */
export function pythonScriptPath(name: string): string {
  const candidates: string[] = []
  if (app.isPackaged) candidates.push(path.join(process.resourcesPath, 'python', name))
  candidates.push(path.join(app.getAppPath(), 'resources', 'python', name))
  candidates.push(path.join(process.cwd(), 'resources', 'python', name))
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(
    `缺少 AI 子进程脚本 ${name}。请重新安装应用，或确认 resources/python 目录存在。`
  )
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  onProgress?: (message: WorkerMessage) => void
  timer: NodeJS.Timeout
}

interface WorkerMessage {
  id?: string
  type?: string
  percent?: number
  stage?: string
  message?: string
  data?: unknown
  error?: string
  log?: string
}

const REQUEST_TIMEOUT_MS = 60 * 60 * 1000
const IDLE_TIMEOUT_MS = 15 * 60 * 1000

/**
 * 常驻 Python 子进程客户端：stdin/stdout 交换行分隔 JSON。
 * 一个 worker 同时只执行一个请求（在 worker 内串行），模型在进程内缓存。
 */
export class PythonBridge {
  private readonly scriptName: string
  private readonly label: string
  private child: ChildProcess | null = null
  private starting: Promise<void> | null = null
  private buffer = ''
  private stderr = ''
  private pending = new Map<string, PendingRequest>()
  private readyResolvers: { resolve: () => void; reject: (error: Error) => void }[] = []
  private idleTimer: NodeJS.Timeout | null = null
  private disposed = false

  constructor(scriptName: string, label: string) {
    this.scriptName = scriptName
    this.label = label
  }

  get running(): boolean {
    return Boolean(this.child)
  }

  async request<T>(
    id: string,
    method: string,
    params: Record<string, unknown>,
    onProgress?: (message: WorkerMessage) => void
  ): Promise<T> {
    if (this.disposed) throw new Error(`${this.label}子进程已关闭`)
    await this.ensureStarted()
    const child = this.child
    if (!child?.stdin || !child.stdin.writable) throw new Error(`${this.label}子进程不可用`)

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${this.label}执行超时`))
        // 超时后 worker 可能仍被占用，直接结束进程，下一次请求重启
        this.interrupt()
      }, REQUEST_TIMEOUT_MS)
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        onProgress,
        timer
      })
      try {
        child.stdin!.write(`${JSON.stringify({ id, method, params })}\n`)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
      this.resetIdleTimer()
    })
  }

  /** 中断当前工作（杀死进程），下一次请求会自动重新启动。 */
  interrupt(): void {
    this.shutdown(new Error(`${this.label}已取消`))
  }

  dispose(): void {
    this.disposed = true
    this.shutdown(new Error(`${this.label}子进程已关闭`))
  }

  private shutdown(error: Error): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    this.rejectAll(error)
    const child = this.child
    this.child = null
    this.starting = null
    if (child) killProcessTree(child)
  }

  private async ensureStarted(): Promise<void> {
    if (this.child) return
    if (this.starting) return this.starting
    this.starting = this.start()
    try {
      await this.starting
    } finally {
      this.starting = null
    }
  }

  private async start(): Promise<void> {
    const python = await findPython()
    const script = pythonScriptPath(this.scriptName)
    if (this.disposed) throw new Error(`${this.label}子进程已关闭`)

    const child = spawn(python.command, [...python.argsPrefix, '-u', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONUNBUFFERED: '1'
      }
    })
    this.child = child
    this.buffer = ''
    this.stderr = ''

    const ready = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`${this.label}子进程启动超时`))
      }, 30_000)
      this.readyResolvers.push({
        resolve: () => {
          clearTimeout(timeout)
          resolve()
        },
        reject: (error) => {
          clearTimeout(timeout)
          reject(error)
        }
      })
    })

    child.stdout?.on('data', (data: Buffer) => {
      this.buffer += data.toString('utf8')
      // 转录结果可能是单行超大 JSON，不能按体积截断未完成的行
      const lines = this.buffer.split(/\r?\n/)
      this.buffer = lines.pop() ?? ''
      for (const line of lines) this.handleLine(line)
      if (this.buffer.length > 64_000_000) this.buffer = ''
    })
    child.stderr?.on('data', (data: Buffer) => {
      this.stderr += data.toString('utf8')
      if (this.stderr.length > 200_000) this.stderr = this.stderr.slice(-100_000)
    })
    child.on('error', (error) => {
      if (this.child === child) this.fail(error)
    })
    child.on('exit', (code) => {
      if (this.child !== child) return
      if (this.idleTimer) {
        clearTimeout(this.idleTimer)
        this.idleTimer = null
      }
      const suffix = tailLines(this.stderr, 8, 2000)
      const error = new Error(
        `${this.label}子进程已退出（退出码 ${code ?? '未知'}）${suffix ? `\n${suffix}` : ''}`
      )
      this.child = null
      this.starting = null
      this.rejectAll(error)
    })

    this.resetIdleTimer()
    try {
      await ready
    } catch (error) {
      this.shutdown(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
  }

  private handleLine(rawLine: string): void {
    const line = rawLine.trim()
    if (!line) return
    let message: WorkerMessage
    try {
      message = JSON.parse(line) as WorkerMessage
    } catch {
      // 非 JSON 输出（第三方库日志）并入诊断信息
      this.stderr += `\n[stdout] ${line}`
      return
    }

    if (message.type === 'ready') {
      for (const resolver of this.readyResolvers.splice(0)) resolver.resolve()
      return
    }

    const id = typeof message.id === 'string' ? message.id : ''
    const pending = id ? this.pending.get(id) : undefined
    if (!pending) return

    if (message.type === 'progress') {
      pending.onProgress?.(message)
      this.resetIdleTimer()
      return
    }

    clearTimeout(pending.timer)
    this.pending.delete(id)
    if (message.type === 'error') {
      const log = message.log ?? message.message ?? ''
      pending.reject(
        new Error(`${message.error ?? `${this.label}执行失败`}${log ? `\n${log}` : ''}`)
      )
    } else {
      pending.resolve(message.data)
    }
    this.resetIdleTimer()
  }

  private fail(error: Error): void {
    this.rejectAll(error)
    const child = this.child
    this.child = null
    this.starting = null
    if (child) killProcessTree(child)
  }

  private rejectAll(error: Error): void {
    this.readyResolvers.splice(0).forEach((resolver) => resolver.reject(error))
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    if (!this.child) return
    this.idleTimer = setTimeout(() => {
      // 空闲只结束进程，保留桥接对象，下次请求会自动重启
      if (this.pending.size === 0) this.shutdown(new Error(`${this.label}子进程空闲退出`))
    }, IDLE_TIMEOUT_MS)
  }
}
