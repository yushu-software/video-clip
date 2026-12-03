import { app } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import path from 'node:path'
import {
  normalizeAiSettings,
  type AiSettings,
  type TtsVoiceDraft,
  type TtsVoiceProfile
} from '../../shared/ai'

function aiDir(): string {
  return path.join(app.getPath('userData'), 'ai')
}

function settingsFile(): string {
  return path.join(aiDir(), 'settings.json')
}

function voicesFile(): string {
  return path.join(aiDir(), 'voices.json')
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(temp, JSON.stringify(value, null, 2), 'utf8')
  await fs.rename(temp, file)
}

let settingsCache: AiSettings | null = null

export async function getAiSettings(): Promise<AiSettings> {
  if (settingsCache) return settingsCache
  try {
    settingsCache = normalizeAiSettings(JSON.parse(await fs.readFile(settingsFile(), 'utf8')))
  } catch {
    settingsCache = normalizeAiSettings(null)
  }
  return settingsCache
}

export async function updateAiSettings(patch: Partial<AiSettings>): Promise<AiSettings> {
  const current = await getAiSettings()
  const merged = normalizeAiSettings({
    ...current,
    ...patch,
    silence: patch.silence ? { ...current.silence, ...patch.silence } : current.silence
  })
  settingsCache = merged
  await writeJsonAtomic(settingsFile(), merged)
  return merged
}

function normalizeVoice(raw: unknown): TtsVoiceProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const voice = raw as Partial<TtsVoiceProfile>
  if (typeof voice.id !== 'string' || !voice.id) return null
  if (typeof voice.referenceAudioPath !== 'string' || !voice.referenceAudioPath) return null
  return {
    id: voice.id,
    name: typeof voice.name === 'string' && voice.name.trim() ? voice.name.trim().slice(0, 40) : '音色',
    provider: 'cosyvoice',
    referenceAudioPath: voice.referenceAudioPath,
    referenceText: typeof voice.referenceText === 'string' ? voice.referenceText.slice(0, 2000) : '',
    modelDir:
      typeof voice.modelDir === 'string' && voice.modelDir.trim() ? voice.modelDir.trim() : null,
    createdAt: typeof voice.createdAt === 'string' ? voice.createdAt : new Date().toISOString()
  }
}

export async function listVoices(): Promise<TtsVoiceProfile[]> {
  try {
    const raw = JSON.parse(await fs.readFile(voicesFile(), 'utf8')) as unknown
    if (!Array.isArray(raw)) return []
    return raw
      .map(normalizeVoice)
      .filter((voice): voice is TtsVoiceProfile => voice !== null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  } catch {
    return []
  }
}

export async function saveVoice(draft: TtsVoiceDraft): Promise<TtsVoiceProfile[]> {
  const name = String(draft?.name ?? '').trim().slice(0, 40)
  const referenceAudioPath = String(draft?.referenceAudioPath ?? '').trim()
  const referenceText = String(draft?.referenceText ?? '').trim().slice(0, 2000)
  if (!name) throw new Error('请填写音色名称')
  if (!referenceAudioPath) throw new Error('请选择参考音频')
  if (!referenceText) throw new Error('请填写参考音频对应的文字（CosyVoice 零样本克隆需要）')
  await fs.access(referenceAudioPath).catch(() => {
    throw new Error('参考音频文件不存在')
  })

  const voices = await listVoices()
  const existing = draft.id ? voices.find((voice) => voice.id === draft.id) : undefined
  const voice: TtsVoiceProfile = {
    id: existing?.id ?? crypto.randomUUID(),
    name,
    provider: 'cosyvoice',
    referenceAudioPath: path.resolve(referenceAudioPath),
    referenceText,
    modelDir:
      typeof draft.modelDir === 'string' && draft.modelDir.trim()
        ? draft.modelDir.trim().slice(0, 500)
        : null,
    createdAt: existing?.createdAt ?? new Date().toISOString()
  }
  const next = existing
    ? voices.map((item) => (item.id === voice.id ? voice : item))
    : [...voices, voice]
  await writeJsonAtomic(voicesFile(), next)
  return next
}

export async function deleteVoice(id: string): Promise<TtsVoiceProfile[]> {
  const voices = await listVoices()
  const next = voices.filter((voice) => voice.id !== id)
  await writeJsonAtomic(voicesFile(), next)
  return next
}

/** 按环境变量 / 常见目录寻找 CosyVoice 模型。 */
export function detectCosyVoiceModelDir(): string | null {
  const candidates: (string | null | undefined)[] = [
    process.env.COSYVOICE_MODEL_DIR,
    process.env.VIDEOCLIP_COSYVOICE_DIR,
    app.isPackaged ? path.join(process.resourcesPath, 'models', 'CosyVoice2-0.5B') : null,
    path.join(app.getAppPath(), 'resources', 'models', 'CosyVoice2-0.5B'),
    path.join(app.getAppPath(), 'resources', 'models', 'CosyVoice-300M'),
    path.join(process.cwd(), 'pretrained_models', 'CosyVoice2-0.5B'),
    path.join(process.cwd(), 'pretrained_models', 'CosyVoice-300M')
  ]
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return null
}
