import { app, shell } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { normalizeProject } from '../shared/project'
import { timelineDuration } from '../shared/timeline'
import { registerMediaPaths } from './protocol'
import type { Project, ProjectSummary, SaveProjectResult } from '../shared/types'

export function projectsDir(): string {
  return path.join(app.getPath('userData'), 'projects')
}

async function ensureDir(): Promise<string> {
  const dir = projectsDir()
  await fs.mkdir(dir, { recursive: true })
  return dir
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[\w-]{1,64}$/.test(id)
}

function projectFile(id: string): string {
  return path.join(projectsDir(), `${id}.json`)
}

export async function saveProject(project: Project): Promise<SaveProjectResult> {
  try {
    const normalized = normalizeProject(project)
    if (!validId(normalized.id)) {
      return { ok: false, error: '项目 ID 无效' }
    }
    const dir = await ensureDir()
    const target = path.join(dir, `${normalized.id}.json`)
    const payload: Project = {
      ...normalized,
      updatedAt: new Date().toISOString()
    }
    const temp = path.join(dir, `.${normalized.id}.${process.pid}.${Date.now()}.tmp`)
    await fs.writeFile(temp, JSON.stringify(payload, null, 2), 'utf8')
    await fs.rename(temp, target)
    registerMediaPaths(normalized.media.map((m) => m.path))
    if (normalized.progressBar.iconPath) {
      registerMediaPaths([normalized.progressBar.iconPath])
    }
    return { ok: true, path: target }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function loadProject(id: string): Promise<Project | null> {
  if (!validId(id)) return null
  try {
    const raw = await fs.readFile(projectFile(id), 'utf8')
    const project = normalizeProject(JSON.parse(raw))
    registerMediaPaths(project.media.map((m) => m.path))
    registerMediaPaths(project.tracks.flatMap((t) => t.clips.map((c) => c.sourcePath)))
    if (project.progressBar.iconPath) {
      registerMediaPaths([project.progressBar.iconPath])
    }
    return project
  } catch {
    return null
  }
}

export async function listProjects(): Promise<ProjectSummary[]> {
  try {
    const dir = await ensureDir()
    const entries = await fs.readdir(dir)
    const summaries: ProjectSummary[] = []
    for (const entry of entries) {
      if (!entry.endsWith('.json') || entry.startsWith('.')) continue
      const file = path.join(dir, entry)
      try {
        const [raw, stat] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)])
        const project = normalizeProject(JSON.parse(raw))
        summaries.push({
          id: project.id,
          name: project.name,
          createdAt: project.createdAt,
          updatedAt: stat.mtime.toISOString(),
          clipCount: project.tracks[0]?.clips.length ?? 0,
          duration: timelineDuration(project.tracks[0]?.clips ?? []),
          mediaCount: project.media.length
        })
      } catch {
        /* 跳过损坏的项目文件 */
      }
    }
    summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return summaries
  } catch {
    return []
  }
}

export async function deleteProject(id: string): Promise<{ ok: boolean; error?: string }> {
  if (!validId(id)) return { ok: false, error: '项目 ID 无效' }
  try {
    await fs.unlink(projectFile(id))
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function revealProjectsFolder(): Promise<void> {
  const dir = await ensureDir()
  await shell.openPath(dir)
}
