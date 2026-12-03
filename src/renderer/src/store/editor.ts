import { create } from 'zustand'
import type {
  ChapterMarker,
  Clip,
  MediaInfo,
  ProgressBarSettings,
  Project,
  ProjectSettings,
  ToastKind
} from '@shared/types'
import { createEmptyProject, newId } from '@shared/project'
import { normalizeProgressBarSettings } from '@shared/progressBar'
import {
  MIN_CLIP_DURATION,
  clamp,
  moveClipTo,
  nextChapterColor,
  removeClip,
  sortClips,
  splitClips,
  timelineDuration,
  trimClipEnd,
  trimClipStart
} from '@shared/timeline'
import {
  applyAiEditsToProject,
  applySourceCutsToProject,
  type AiTimelineEdit,
  type SourceCut
} from '@shared/edits'

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error'

export interface EditResult {
  removedSeconds: number
  rangeCount: number
  chaptersAdded: number
}

export interface Toast {
  id: string
  kind: ToastKind
  message: string
  action?: { label: string; run: () => void }
}

interface EditorState {
  booted: boolean
  project: Project
  playhead: number
  playing: boolean
  selectedClipId: string | null
  selectedMarkerId: string | null
  pxPerSec: number
  snapEnabled: boolean
  saveStatus: SaveStatus
  missingPaths: string[]
  past: Project[]
  future: Project[]
  toasts: Toast[]

  setBooted: (value: boolean) => void
  loadProject: (project: Project) => void
  newProject: (name?: string) => void
  setProjectName: (name: string) => void
  setPlayhead: (time: number) => void
  setPlaying: (playing: boolean) => void
  togglePlaying: () => void
  selectClip: (id: string | null) => void
  selectMarker: (id: string | null) => void
  setPxPerSec: (px: number) => void
  toggleSnap: () => void
  importMedia: (media: MediaInfo[]) => void
  addMediaToTimeline: (path: string) => void
  removeMedia: (path: string) => void
  splitAtPlayhead: () => void
  deleteSelectedClip: (ripple?: boolean) => void
  beginHistory: () => void
  trimClipStart: (id: string, newStart: number) => void
  trimClipEnd: (id: string, newEnd: number) => void
  moveClip: (id: string, newStart: number) => void
  setClipTiming: (id: string, timing: { start?: number; inPoint?: number; outPoint?: number }) => void
  addMarker: (time?: number, title?: string, color?: string) => string | null
  updateMarker: (id: string, patch: Partial<Pick<ChapterMarker, 'title' | 'time' | 'color'>>) => void
  deleteMarker: (id: string) => void
  /** 按源素材时间删除区间，波纹作用于整个时间轴；返回实际删除时长（秒）。 */
  applySourceCuts: (cuts: SourceCut[]) => number
  /** AI / 规则建议：同一素材的删除区间 + 章节（源时间）一次性应用。 */
  applyAiEdits: (edit: AiTimelineEdit) => EditResult | null
  setSettings: (patch: Partial<ProjectSettings>) => void
  setProgressBar: (patch: Partial<ProgressBarSettings>) => void
  undo: () => void
  redo: () => void
  setMissingPaths: (paths: string[]) => void
  setSaveStatus: (status: SaveStatus) => void
  pushToast: (toast: { kind: ToastKind; message: string; action?: { label: string; run: () => void } }) => void
  dismissToast: (id: string) => void
  persist: () => Promise<void>
}

function roundEven(value: number): number {
  return Math.max(2, Math.round(value / 2) * 2)
}

function durationOf(project: Project): number {
  return timelineDuration(project.tracks[0]?.clips ?? [])
}

export const useEditor = create<EditorState>((set, get) => {
  const pushHistory = (project: Project): Project[] => {
    const past = get().past
    if (past[past.length - 1] === project) return past
    return [...past.slice(-59), project]
  }

  const applyProject = (next: Project, record = true): void => {
    const state = get()
    const duration = durationOf(next)
    set({
      project: { ...next, updatedAt: new Date().toISOString() },
      past: record ? pushHistory(state.project) : state.past,
      future: record ? [] : state.future,
      saveStatus: 'dirty',
      playhead: Math.min(state.playhead, duration)
    })
  }

  const applyClips = (nextClips: Clip[], record = true): void => {
    const state = get()
    const track = state.project.tracks[0]
    applyProject(
      {
        ...state.project,
        tracks: [{ ...track, clips: sortClips(nextClips) }]
      },
      record
    )
  }

  const clampPlayhead = (time: number): number => {
    const duration = durationOf(get().project)
    return clamp(time, 0, duration)
  }

  return {
    booted: false,
    project: createEmptyProject(),
    playhead: 0,
    playing: false,
    selectedClipId: null,
    selectedMarkerId: null,
    pxPerSec: 90,
    snapEnabled: true,
    saveStatus: 'saved',
    missingPaths: [],
    past: [],
    future: [],
    toasts: [],

    setBooted: (value) => set({ booted: value }),

    loadProject: (project) =>
      set({
        project,
        playhead: 0,
        playing: false,
        selectedClipId: null,
        selectedMarkerId: null,
        saveStatus: 'saved',
        missingPaths: [],
        past: [],
        future: [],
        booted: true
      }),

    newProject: (name = '未命名项目') => {
      set({
        project: createEmptyProject(name),
        playhead: 0,
        playing: false,
        selectedClipId: null,
        selectedMarkerId: null,
        saveStatus: 'dirty',
        missingPaths: [],
        past: [],
        future: []
      })
      void get().persist()
    },

    setProjectName: (name) => {
      const trimmed = name.trim().slice(0, 120)
      if (!trimmed || trimmed === get().project.name) return
      applyProject({ ...get().project, name: trimmed }, false)
    },

    setPlayhead: (time) => set({ playhead: clampPlayhead(time) }),

    setPlaying: (playing) => {
      if (playing) {
        const duration = durationOf(get().project)
        if (duration <= 0) return
        if (get().playhead >= duration - 0.001) set({ playhead: 0 })
        set({ playing: true })
      } else {
        set({ playing: false })
      }
    },

    togglePlaying: () => {
      if (get().playing) set({ playing: false })
      else get().setPlaying(true)
    },

    selectClip: (id) => set({ selectedClipId: id, selectedMarkerId: id ? null : get().selectedMarkerId }),
    selectMarker: (id) => set({ selectedMarkerId: id, selectedClipId: id ? null : get().selectedClipId }),

    setPxPerSec: (px) => set({ pxPerSec: clamp(px, 4, 800) }),
    toggleSnap: () => set({ snapEnabled: !get().snapEnabled }),

    importMedia: (mediaList) => {
      if (!mediaList.length) return
      const state = get()
      const project = state.project
      const mediaByPath = new Map(project.media.map((m) => [m.path, m]))
      const media = [...project.media]
      const toAdd: MediaInfo[] = []
      for (const info of mediaList) {
        const existing = mediaByPath.get(info.path)
        if (existing) {
          toAdd.push(existing)
        } else {
          mediaByPath.set(info.path, info)
          media.push(info)
          toAdd.push(info)
        }
      }

      const currentClips = project.tracks[0]?.clips ?? []
      let settings = project.settings
      let name = project.name
      if (currentClips.length === 0 && toAdd.length > 0) {
        const first = toAdd[0]
        settings = {
          ...settings,
          width: roundEven(first.width),
          height: roundEven(first.height),
          fps: Math.max(1, Math.round(first.fps || 30))
        }
        if (name === '未命名项目') {
          name = first.name.replace(/\.[^.]+$/, '') || name
        }
      }

      let cursor = timelineDuration(currentClips)
      const appended: Clip[] = []
      for (const info of toAdd) {
        const duration = Math.max(MIN_CLIP_DURATION, info.duration)
        appended.push({
          id: newId(),
          sourcePath: info.path,
          sourceName: info.name,
          sourceDuration: info.duration,
          inPoint: 0,
          outPoint: duration,
          start: cursor
        })
        cursor += duration
      }

      applyProject(
        {
          ...project,
          name,
          settings,
          media,
          tracks: [
            {
              ...project.tracks[0],
              clips: sortClips([...currentClips, ...appended])
            }
          ]
        },
        true
      )
      set({ selectedClipId: appended[appended.length - 1]?.id ?? null })
    },

    addMediaToTimeline: (sourcePath) => {
      const state = get()
      const info = state.project.media.find((m) => m.path === sourcePath)
      if (!info) return
      const clips = state.project.tracks[0]?.clips ?? []
      const start = timelineDuration(clips)
      const clip: Clip = {
        id: newId(),
        sourcePath: info.path,
        sourceName: info.name,
        sourceDuration: info.duration,
        inPoint: 0,
        outPoint: Math.max(MIN_CLIP_DURATION, info.duration),
        start
      }
      applyClips([...clips, clip], true)
      set({ selectedClipId: clip.id, selectedMarkerId: null, playhead: start })
    },

    removeMedia: (sourcePath) => {
      const state = get()
      const used = state.project.tracks[0]?.clips.some((c) => c.sourcePath === sourcePath)
      if (used) {
        get().pushToast({ kind: 'error', message: '该素材正在时间轴中使用，请先删除相关片段' })
        return
      }
      applyProject(
        { ...state.project, media: state.project.media.filter((m) => m.path !== sourcePath) },
        true
      )
    },

    splitAtPlayhead: () => {
      const state = get()
      const clips = state.project.tracks[0]?.clips ?? []
      const result = splitClips(clips, state.playhead)
      if (!result) {
        get().pushToast({ kind: 'info', message: '播放头必须位于片段内部（距边缘至少 0.1 秒）' })
        return
      }
      applyClips(result.clips, true)
      set({ selectedClipId: result.rightId, selectedMarkerId: null })
    },

    deleteSelectedClip: (ripple = false) => {
      const state = get()
      const id = state.selectedClipId
      if (!id) return
      const clips = state.project.tracks[0]?.clips ?? []
      applyClips(removeClip(clips, id, ripple), true)
      set({ selectedClipId: null })
    },

    beginHistory: () => {
      const state = get()
      set({ past: pushHistory(state.project), future: [] })
    },

    trimClipStart: (id, newStart) => {
      applyClips(trimClipStart(get().project.tracks[0].clips, id, newStart), false)
    },

    trimClipEnd: (id, newEnd) => {
      applyClips(trimClipEnd(get().project.tracks[0].clips, id, newEnd), false)
    },

    moveClip: (id, newStart) => {
      applyClips(moveClipTo(get().project.tracks[0].clips, id, newStart), false)
    },

    setClipTiming: (id, timing) => {
      let clips = get().project.tracks[0].clips
      const clip = clips.find((c) => c.id === id)
      if (!clip) return
      if (typeof timing.start === 'number' && Number.isFinite(timing.start)) {
        clips = moveClipTo(clips, id, timing.start)
      }
      if (typeof timing.inPoint === 'number' && Number.isFinite(timing.inPoint)) {
        const current = clips.find((c) => c.id === id)
        if (current) {
          clips = trimClipStart(clips, id, current.start + (timing.inPoint - current.inPoint))
        }
      }
      if (typeof timing.outPoint === 'number' && Number.isFinite(timing.outPoint)) {
        const current = clips.find((c) => c.id === id)
        if (current) {
          clips = trimClipEnd(clips, id, current.start + (timing.outPoint - current.inPoint))
        }
      }
      applyClips(clips, true)
    },

    addMarker: (time, title, color) => {
      const state = get()
      const duration = durationOf(state.project)
      // 标记必须落在片段范围内，恰好等于片尾的标记无法形成分段
      const maxTime = duration > 0 ? Math.max(0, duration - 0.001) : 0
      const markerTime = clamp(time ?? state.playhead, 0, maxTime)
      const marker: ChapterMarker = {
        id: newId(),
        time: Math.round(markerTime * 1000) / 1000,
        title: (title ?? '').trim() || `章节 ${state.project.markers.length + 1}`,
        color: color || nextChapterColor(state.project.markers)
      }
      applyProject(
        {
          ...state.project,
          markers: [...state.project.markers, marker].sort((a, b) => a.time - b.time)
        },
        true
      )
      set({ selectedMarkerId: marker.id, selectedClipId: null })
      return marker.id
    },

    updateMarker: (id, patch) => {
      const state = get()
      const duration = durationOf(state.project)
      const markers = state.project.markers
        .map((marker) => {
          if (marker.id !== id) return marker
          const next: ChapterMarker = { ...marker }
          if (patch.title !== undefined) next.title = patch.title.trim().slice(0, 120) || marker.title
          if (patch.color !== undefined) next.color = patch.color
          if (patch.time !== undefined) {
            const maxTime = duration > 0 ? Math.max(0, duration - 0.001) : 0
            next.time = Math.round(clamp(patch.time, 0, maxTime) * 1000) / 1000
          }
          return next
        })
        .sort((a, b) => a.time - b.time)
      applyProject({ ...state.project, markers }, true)
    },

    deleteMarker: (id) => {
      const state = get()
      applyProject(
        { ...state.project, markers: state.project.markers.filter((m) => m.id !== id) },
        true
      )
      if (state.selectedMarkerId === id) set({ selectedMarkerId: null })
    },

    applySourceCuts: (cuts) => {
      const state = get()
      const result = applySourceCutsToProject(state.project, cuts)
      if (!result) return 0
      applyProject(result.project, true)
      const nextClips = result.project.tracks[0]?.clips ?? []
      if (state.selectedClipId && !nextClips.some((clip) => clip.id === state.selectedClipId)) {
        set({ selectedClipId: null })
      }
      return result.removedSeconds
    },

    applyAiEdits: (edit) => {
      const state = get()
      const result = applyAiEditsToProject(state.project, edit)
      if (!result) return null
      applyProject(result.project, true)

      const nextClips = result.project.tracks[0]?.clips ?? []
      const firstAddedId = result.addedMarkerIds[0]
      if (firstAddedId) {
        set({ selectedMarkerId: firstAddedId, selectedClipId: null })
      } else if (
        state.selectedClipId &&
        !nextClips.some((clip) => clip.id === state.selectedClipId)
      ) {
        set({ selectedClipId: null })
      }
      return {
        removedSeconds: result.removedSeconds,
        rangeCount: result.rangeCount,
        chaptersAdded: result.chaptersAdded
      }
    },

    setSettings: (patch) => {
      const state = get()
      const importSettings = state.project.settings
      const next: ProjectSettings = {
        width: roundEven(clamp(patch.width ?? importSettings.width, 16, 7680)),
        height: roundEven(clamp(patch.height ?? importSettings.height, 16, 4320)),
        fps: clamp(Math.round(patch.fps ?? importSettings.fps), 1, 240),
        quality: patch.quality ?? importSettings.quality
      }
      applyProject({ ...state.project, settings: next }, false)
    },

    setProgressBar: (patch) => {
      const state = get()
      const progressBar = normalizeProgressBarSettings({
        ...state.project.progressBar,
        ...patch
      })
      applyProject({ ...state.project, progressBar }, false)
    },

    undo: () => {
      const state = get()
      if (state.past.length === 0) return
      const previous = state.past[state.past.length - 1]
      const duration = durationOf(previous)
      const clipStillExists =
        state.selectedClipId && previous.tracks[0].clips.some((c) => c.id === state.selectedClipId)
      set({
        project: previous,
        past: state.past.slice(0, -1),
        future: [state.project, ...state.future].slice(0, 60),
        saveStatus: 'dirty',
        playhead: Math.min(state.playhead, duration),
        selectedClipId: clipStillExists ? state.selectedClipId : null,
        playing: false
      })
    },

    redo: () => {
      const state = get()
      if (state.future.length === 0) return
      const next = state.future[0]
      const duration = durationOf(next)
      set({
        project: next,
        past: [...state.past, state.project].slice(-60),
        future: state.future.slice(1),
        saveStatus: 'dirty',
        playhead: Math.min(state.playhead, duration),
        playing: false
      })
    },

    setMissingPaths: (paths) => set({ missingPaths: paths }),
    setSaveStatus: (status) => set({ saveStatus: status }),

    pushToast: (toast) => {
      const id = newId()
      set((state) => ({ toasts: [...state.toasts, { ...toast, id }].slice(-4) }))
      setTimeout(() => get().dismissToast(id), 5500)
    },

    dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

    persist: async () => {
      const state = get()
      if (state.saveStatus === 'saving') return
      if (state.saveStatus === 'saved') return
      const snapshot = state.project
      set({ saveStatus: 'saving' })
      try {
        const result = await window.api.project.save(snapshot)
        if (result.ok) {
          localStorage.setItem('lastProjectId', snapshot.id)
          set((current) =>
            current.project === snapshot ? { saveStatus: 'saved' } : { saveStatus: 'dirty' }
          )
        } else {
          set({ saveStatus: 'error' })
          get().pushToast({ kind: 'error', message: `保存失败：${result.error ?? '未知错误'}` })
        }
      } catch (error) {
        set({ saveStatus: 'error' })
        get().pushToast({
          kind: 'error',
          message: `保存失败：${error instanceof Error ? error.message : String(error)}`
        })
      }
    }
  }
})
