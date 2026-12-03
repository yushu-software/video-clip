import {
  formatTranscriptForPrompt,
  normalizeSuggestions,
  type AiEditSuggestion,
  type OllamaInfo,
  type SuggestRequest
} from '../../shared/ai'

const CHECK_TIMEOUT_MS = 3000
const GENERATE_TIMEOUT_MS = 180_000

function normalizeUrl(raw: string): string {
  const url = String(raw || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Ollama 地址必须以 http:// 或 https:// 开头')
  }
  return url
}

async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; body: unknown; text: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    const text = await response.text()
    let body: unknown = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = null
    }
    return { ok: response.ok, status: response.status, body, text }
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    if (name === 'AbortError') throw new Error('连接 Ollama 超时')
    throw new Error(
      `无法连接 Ollama（${url}）。请确认已安装并启动 Ollama（ollama serve）。`
    )
  } finally {
    clearTimeout(timer)
  }
}

interface TagsResponse {
  models?: { name?: string; model?: string }[]
}

export async function getOllamaInfo(baseUrl: string): Promise<OllamaInfo> {
  let url: string
  try {
    url = normalizeUrl(baseUrl)
  } catch (error) {
    return {
      available: false,
      url: String(baseUrl ?? ''),
      models: [],
      error: error instanceof Error ? error.message : String(error)
    }
  }
  try {
    const result = await fetchJson(
      `${url}/api/tags`,
      { method: 'GET' },
      CHECK_TIMEOUT_MS
    )
    if (!result.ok) {
      return {
        available: false,
        url,
        models: [],
        error: `Ollama 返回 HTTP ${result.status}：${result.text.slice(0, 200)}`
      }
    }
    const tags = (result.body ?? {}) as TagsResponse
    const models = Array.from(
      new Set(
        (Array.isArray(tags.models) ? tags.models : [])
          .map((model) => model.name || model.model || '')
          .filter((name): name is string => Boolean(name))
      )
    ).sort((a, b) => a.localeCompare(b))
    return { available: true, url, models, error: null }
  } catch (error) {
    return {
      available: false,
      url,
      models: [],
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

const SYSTEM_PROMPT = `你是一名专业的视频粗剪助手。用户会提供一段带时间戳的语音转录文本（时间单位为秒）。
请找出适合删除的片段和适合作为章节的位置，只输出 JSON，不要输出任何解释或 Markdown。

删除建议的标准（保守）：
- 填充词、口头禅、无意义的语气词；
- 明显的口误、重复语句；
- 长时间停顿（转录文本中相邻句子之间的大段空档可由时间戳推断）；
- 明确与主题无关、可整段删去的离题内容。
不要因为句子短、语气平淡就删除；不要删除包含关键信息的句子。每条删除区间不要短于 0.15 秒。

章节建议：3–8 个，标题简洁（不超过 20 个字），能概括该段内容。

输出格式：
{"suggestions":[{"type":"delete","start":12.3,"end":14.1,"reason":"填充词"},{"type":"chapter","time":45.0,"title":"产品介绍"}]}
时间必须落在转录文本覆盖的范围内。如果没有可删除内容，返回 {"suggestions":[]}。`

interface ChatResponse {
  message?: { content?: string }
  response?: string
  error?: string
}

function stripJsonFence(text: string): string {
  let value = text.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(value)
  if (fence) value = fence[1].trim()
  const start = value.indexOf('{')
  const end = value.lastIndexOf('}')
  if (start >= 0 && end > start) return value.slice(start, end + 1)
  return value
}

export interface OllamaSuggestOutcome {
  suggestions: AiEditSuggestion[]
  model: string
}

/** 调用 Ollama 生成剪辑建议；失败时抛出可直接展示给用户的中文错误。 */
export async function suggestWithOllama(request: SuggestRequest): Promise<OllamaSuggestOutcome> {
  const url = normalizeUrl(request.ollamaUrl)
  const model = String(request.model || '').trim()
  if (!model) throw new Error('未选择 Ollama 模型')
  const transcriptText = formatTranscriptForPrompt(request.transcript, 14000)
  if (!transcriptText) throw new Error('转录文本为空，无法生成建议')

  const userPrompt =
    `项目名称：${request.projectName || '未命名项目'}\n` +
    `素材时长：${request.transcript.duration.toFixed(1)} 秒\n\n` +
    `转录文本：\n${transcriptText}`

  const result = await fetchJson(
    `${url}/api/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userPrompt }
        ],
        stream: false,
        format: 'json',
        options: { temperature: 0.2, num_ctx: 8192 }
      })
    },
    GENERATE_TIMEOUT_MS
  )

  if (!result.ok) {
    const detail =
      (result.body as ChatResponse | null)?.error || result.text.slice(0, 400) || ''
    if (/not found|pull/i.test(detail)) {
      throw new Error(`Ollama 模型「${model}」未安装。请先运行：ollama pull ${model}`)
    }
    throw new Error(`Ollama 生成失败（HTTP ${result.status}）：${detail}`)
  }

  const chat = (result.body ?? {}) as ChatResponse
  const content = chat.message?.content ?? chat.response ?? ''
  if (!content.trim()) throw new Error('Ollama 返回了空内容')

  let parsed: unknown
  try {
    parsed = JSON.parse(stripJsonFence(content))
  } catch {
    throw new Error('Ollama 返回的内容不是有效 JSON，请尝试更换模型或重试')
  }

  const suggestions = normalizeSuggestions(parsed, request.transcript.duration, 'ollama')
  return { suggestions, model }
}
