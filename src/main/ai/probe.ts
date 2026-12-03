import { runProcess, tailLines } from '../ffmpeg'
import { findPython, pythonScriptPath } from './python'

export interface PythonProbe {
  python: {
    available: boolean
    command: string | null
    version: string | null
    error: string | null
  }
  fasterWhisper: {
    available: boolean
    version: string | null
    error: string | null
  }
  cosyvoice: {
    available: boolean
    version: string | null
    error: string | null
  }
  torch: {
    available: boolean
    version: string | null
    cuda: boolean
  }
  onnxRuntime: {
    available: boolean
    version: string | null
  }
}

interface RawPackage {
  version?: string | null
  error?: string | null
  torch?: string | null
  cuda?: boolean
}

interface RawProbe {
  python?: string
  faster_whisper?: RawPackage
  cosyvoice?: RawPackage
  torch?: RawPackage
  onnxruntime?: RawPackage
}

const SENTINEL = '__VIDEOCLIP_CAPABILITIES__'
const CACHE_MS = 5 * 60 * 1000

let cache: { value: PythonProbe; at: number } | null = null

function unavailable(version: string | null, error: string | null): PythonProbe {
  return {
    python: {
      available: false,
      command: null,
      version,
      error
    },
    fasterWhisper: { available: false, version: null, error: error ?? 'Python 不可用' },
    cosyvoice: { available: false, version: null, error: error ?? 'Python 不可用' },
    torch: { available: false, version: null, cuda: false },
    onnxRuntime: { available: false, version: null }
  }
}

function parseProbeOutput(stdout: string): RawProbe | null {
  const index = stdout.lastIndexOf(SENTINEL)
  if (index < 0) return null
  const json = stdout.slice(index + SENTINEL.length).trim().split(/\r?\n/)[0]
  try {
    return JSON.parse(json) as RawProbe
  } catch {
    return null
  }
}

/**
 * 一次性探测 Python 环境中的 AI 依赖（faster-whisper / CosyVoice / ONNX Runtime）。
 * 结果缓存 5 分钟；安装依赖后可在 UI 中强制刷新。
 */
export async function probePython(force = false): Promise<PythonProbe> {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache.value

  let python
  try {
    python = await findPython(force)
  } catch (error) {
    const value = unavailable(null, error instanceof Error ? error.message : String(error))
    cache = { value, at: Date.now() }
    return value
  }

  try {
    const script = pythonScriptPath('capabilities.py')
    const result = await runProcess(
      python.command,
      [...python.argsPrefix, '-u', script],
      { timeoutMs: 60_000 }
    )
    const raw = parseProbeOutput(result.stdout)
    if (!raw) {
      const detail =
        tailLines(result.stderr, 4, 800) ||
        tailLines(result.stdout, 2, 400) ||
        `退出码 ${result.code ?? '未知'}`
      const value = unavailable(python.version, `能力探测失败：${detail}`)
      value.python = {
        available: true,
        command: python.command,
        version: python.version,
        error: `能力探测失败：${detail}`
      }
      cache = { value, at: Date.now() }
      return value
    }

    const faster = raw.faster_whisper ?? {}
    const cosy = raw.cosyvoice ?? {}
    const torch = raw.torch ?? {}
    const onnx = raw.onnxruntime ?? {}
    const value: PythonProbe = {
      python: {
        available: true,
        command: python.command,
        version: raw.python || python.version,
        error: null
      },
      fasterWhisper: {
        available: Boolean(faster.version),
        version: faster.version ?? null,
        error: faster.version ? null : faster.error ?? '未安装 faster-whisper'
      },
      cosyvoice: {
        available: Boolean(cosy.version),
        version: cosy.version ?? null,
        error: cosy.version ? null : cosy.error ?? '未安装 cosyvoice'
      },
      torch: {
        available: Boolean(torch.version),
        version: torch.version ?? null,
        cuda: Boolean(torch.cuda)
      },
      onnxRuntime: {
        available: Boolean(onnx.version),
        version: onnx.version ?? null
      }
    }
    cache = { value, at: Date.now() }
    return value
  } catch (error) {
    const value = unavailable(
      python.version,
      `能力探测失败：${error instanceof Error ? error.message : String(error)}`
    )
    value.python = {
      available: true,
      command: python.command,
      version: python.version,
      error: value.python.error
    }
    cache = { value, at: Date.now() }
    return value
  }
}
