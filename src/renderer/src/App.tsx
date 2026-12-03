import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import type { AppInfo, Project } from '@shared/types'
import { createEmptyProject } from '@shared/project'
import { timelineDuration } from '@shared/timeline'
import { useEditor } from './store/editor'
import {
  importMediaDialog,
  importMediaFromPaths,
  refreshMissingMedia
} from './lib/importMedia'
import { TopBar } from './components/TopBar'
import { MediaPanel } from './components/MediaPanel'
import { Player } from './components/Player'
import { Inspector } from './components/Inspector'
import { Timeline } from './components/Timeline'
import { StatusBar } from './components/StatusBar'
import { ProjectDialog } from './components/ProjectDialog'
import { ExportDialog } from './components/ExportDialog'
import { ChapterDialog } from './components/ChapterDialog'
import { AiDialog } from './components/AiDialog'
import { ProgressBarDialog } from './components/ProgressBarDialog'
import { UpdateBanner } from './components/UpdateBanner'
import { Toasts } from './components/Toasts'
import { Icon } from './components/Icon'

function exposeTestHooks(): void {
  window.__videoClipTest = {
    importPaths: async (paths: string[]) => {
      const result = await window.api.media.importPaths(paths)
      if (result.media.length > 0) useEditor.getState().importMedia(result.media)
      await refreshMissingMedia()
      return result
    },
    setPlayhead: (time: number) => useEditor.getState().setPlayhead(time),
    getState: () => {
      const state = useEditor.getState()
      return {
        project: state.project,
        playhead: state.playhead,
        playing: state.playing,
        selectedClipId: state.selectedClipId
      }
    }
  }
}

export function App(): ReactElement {
  const booted = useEditor((s) => s.booted)
  const project = useEditor((s) => s.project)
  const saveStatus = useEditor((s) => s.saveStatus)
  const missingPaths = useEditor((s) => s.missingPaths)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [projectOpen, setProjectOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [chapterOpen, setChapterOpen] = useState(false)
  const [chapterMarkerId, setChapterMarkerId] = useState<string | null>(null)
  const [aiOpen, setAiOpen] = useState(false)
  const [progressBarOpen, setProgressBarOpen] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const bootRef = useRef(false)

  const clips = project.tracks[0]?.clips ?? []
  const canExport = clips.length > 0 && missingPaths.length === 0

  useEffect(() => {
    if (bootRef.current) return
    bootRef.current = true
    void (async () => {
      let info: AppInfo | null = null
      try {
        info = await window.api.app.info()
      } catch {
        info = null
      }
      if (!info) {
        useEditor.getState().loadProject(createEmptyProject())
        return
      }
      setAppInfo(info)
      if (info.e2e) exposeTestHooks()

      let loaded: Project | null = null
      const lastId = localStorage.getItem('lastProjectId')
      if (lastId) {
        try {
          loaded = await window.api.project.load(lastId)
        } catch {
          loaded = null
        }
      }
      const target = loaded ?? createEmptyProject()
      useEditor.getState().loadProject(target)
      if (loaded) localStorage.setItem('lastProjectId', loaded.id)
      await refreshMissingMedia()

      if (info.ffmpegError) {
        useEditor.getState().pushToast({
          kind: 'error',
          message: 'FFmpeg 未就绪，导出功能不可用。请检查 FFmpeg 安装或设置 FFMPEG_PATH。'
        })
      }
    })()
  }, [])

  // 自动保存（防抖）
  useEffect(() => {
    if (saveStatus !== 'dirty') return
    const timer = window.setTimeout(() => {
      void useEditor.getState().persist()
    }, 900)
    return () => window.clearTimeout(timer)
  }, [project, saveStatus])

  const handleImport = useCallback((): void => {
    void importMediaDialog()
  }, [])

  const openAddChapter = useCallback((): void => {
    setChapterMarkerId(null)
    setChapterOpen(true)
  }, [])

  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<string>).detail
      if (typeof detail === 'string' && detail) {
        setChapterMarkerId(detail)
        setChapterOpen(true)
      }
    }
    window.addEventListener('videoclip:edit-chapter', handler)
    return () => window.removeEventListener('videoclip:edit-chapter', handler)
  }, [])

  // 拖拽导入
  useEffect(() => {
    let depth = 0
    const hasFiles = (dataTransfer: DataTransfer | null): boolean =>
      dataTransfer ? Array.from(dataTransfer.types).includes('Files') : false

    const onDragEnter = (event: DragEvent): void => {
      if (!hasFiles(event.dataTransfer)) return
      event.preventDefault()
      depth += 1
      setDragActive(true)
    }
    const onDragOver = (event: DragEvent): void => {
      if (!hasFiles(event.dataTransfer)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (event: DragEvent): void => {
      if (!hasFiles(event.dataTransfer)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragActive(false)
    }
    const onDrop = (event: DragEvent): void => {
      if (!hasFiles(event.dataTransfer)) return
      event.preventDefault()
      depth = 0
      setDragActive(false)
      const files = Array.from(event.dataTransfer?.files ?? [])
      const paths = files
        .map((file) => window.api.media.pathForFile(file))
        .filter((path): path is string => Boolean(path))
      if (paths.length > 0) void importMediaFromPaths(paths)
    }

    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // 全局快捷键
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (projectOpen || exportOpen || chapterOpen || aiOpen || progressBarOpen) return

      const store = useEditor.getState()
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()

      if (mod) {
        if (key === 's') {
          event.preventDefault()
          void store.persist()
        } else if (key === 'z') {
          event.preventDefault()
          if (event.shiftKey) store.redo()
          else store.undo()
        } else if (key === 'y') {
          event.preventDefault()
          store.redo()
        } else if (key === 'o') {
          event.preventDefault()
          setProjectOpen(true)
        } else if (key === 'i') {
          event.preventDefault()
          handleImport()
        } else if (key === 'e') {
          event.preventDefault()
          if (canExport) setExportOpen(true)
        } else if (key === 'a' && event.shiftKey) {
          event.preventDefault()
          setAiOpen(true)
        } else if (key === 'b' && event.shiftKey) {
          event.preventDefault()
          setProgressBarOpen(true)
        }
        return
      }

      if (event.code === 'Space') {
        if (target?.closest('button, a')) return
        event.preventDefault()
        store.togglePlaying()
        return
      }
      if (key === 's') {
        event.preventDefault()
        store.splitAtPlayhead()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        store.deleteSelectedClip(event.shiftKey)
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const fps = store.project.settings.fps || 30
        const step = event.shiftKey ? 1 : 1 / fps
        store.setPlaying(false)
        store.setPlayhead(store.playhead + (event.key === 'ArrowRight' ? step : -step))
        return
      }
      if (event.key === 'Home') {
        event.preventDefault()
        store.setPlayhead(0)
      } else if (event.key === 'End') {
        event.preventDefault()
        store.setPlayhead(timelineDuration(store.project.tracks[0]?.clips ?? []))
      }
    }

    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    projectOpen,
    exportOpen,
    chapterOpen,
    aiOpen,
    progressBarOpen,
    canExport,
    handleImport,
    openAddChapter
  ])

  return (
    <div className="app">
      <TopBar
        onOpenProjects={() => setProjectOpen(true)}
        onImport={handleImport}
        onExport={() => setExportOpen(true)}
        onOpenAi={() => setAiOpen(true)}
        onOpenProgressBar={() => setProgressBarOpen(true)}
        canExport={canExport}
      />

      <UpdateBanner />

      {missingPaths.length > 0 && (
        <div className="missing-banner">
          <Icon name="warn" size={14} />
          <span>{missingPaths.length} 个素材文件缺失，相关片段无法预览或导出。</span>
          <button className="link-btn" onClick={() => void refreshMissingMedia()}>
            重新检查
          </button>
          <button className="link-btn" onClick={() => void window.api.media.revealInFolder(missingPaths[0])}>
            定位文件
          </button>
        </div>
      )}

      <main className="workspace">
        <MediaPanel onImport={handleImport} />
        <Player />
        <Inspector onAddMarker={openAddChapter} />
      </main>

      <Timeline onAddMarker={openAddChapter} />
      <StatusBar info={appInfo} />

      <ProjectDialog open={projectOpen} onClose={() => setProjectOpen(false)} />
      <ExportDialog open={exportOpen} onClose={() => setExportOpen(false)} />
      <AiDialog open={aiOpen} onClose={() => setAiOpen(false)} />
      <ProgressBarDialog open={progressBarOpen} onClose={() => setProgressBarOpen(false)} />
      <ChapterDialog
        open={chapterOpen}
        markerId={chapterMarkerId}
        onClose={() => {
          setChapterOpen(false)
          setChapterMarkerId(null)
        }}
      />

      <Toasts />

      {dragActive && (
        <div className="drop-overlay">
          <div className="drop-card">
            <Icon name="upload" size={30} />
            <strong>释放以导入媒体</strong>
            <span>支持 MP4 / MOV / MKV / WebM 等视频文件</span>
          </div>
        </div>
      )}

      {!booted && (
        <div className="boot-overlay">
          <div className="boot-logo">
            <Icon name="film" size={26} />
          </div>
          <div className="boot-text">正在加载项目…</div>
        </div>
      )}
    </div>
  )
}
