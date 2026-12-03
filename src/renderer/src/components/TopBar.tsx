import { useEffect, useState, type ReactElement } from 'react'
import { useEditor } from '@renderer/store/editor'
import { Icon } from './Icon'

interface TopBarProps {
  onOpenProjects: () => void
  onImport: () => void
  onExport: () => void
  onOpenAi: () => void
  onOpenProgressBar: () => void
  canExport: boolean
}

const saveLabels: Record<string, string> = {
  saved: '已保存',
  dirty: '未保存',
  saving: '保存中…',
  error: '保存失败'
}

export function TopBar({
  onOpenProjects,
  onImport,
  onExport,
  onOpenAi,
  onOpenProgressBar,
  canExport
}: TopBarProps): ReactElement {
  const project = useEditor((s) => s.project)
  const saveStatus = useEditor((s) => s.saveStatus)
  const pastCount = useEditor((s) => s.past.length)
  const futureCount = useEditor((s) => s.future.length)
  const undo = useEditor((s) => s.undo)
  const redo = useEditor((s) => s.redo)
  const setProjectName = useEditor((s) => s.setProjectName)
  const persist = useEditor((s) => s.persist)
  const [name, setName] = useState(project.name)

  useEffect(() => {
    setName(project.name)
  }, [project.id, project.name])

  const commitName = (): void => {
    if (name.trim() && name.trim() !== project.name) setProjectName(name)
    else setName(project.name)
  }

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark">
          <Icon name="film" size={17} />
        </span>
        <span className="brand-name">VideoClip</span>
      </div>

      <div className="topbar-divider" />

      <button className="btn ghost" onClick={onOpenProjects} title="项目库 (Ctrl+O)">
        <Icon name="folder" />
        项目
      </button>

      <input
        className="project-name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={commitName}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            setName(project.name)
            e.currentTarget.blur()
          }
        }}
        spellCheck={false}
        aria-label="项目名称"
      />

      <span className={`save-chip ${saveStatus}`} title={saveStatus === 'error' ? '保存失败，请重试' : undefined}>
        <span className="save-dot" />
        {saveLabels[saveStatus]}
      </span>

      <div className="topbar-spacer" />

      <button className="icon-btn" onClick={undo} disabled={pastCount === 0} title="撤销 (Ctrl+Z)">
        <Icon name="undo" />
      </button>
      <button className="icon-btn" onClick={redo} disabled={futureCount === 0} title="重做 (Ctrl+Shift+Z)">
        <Icon name="redo" />
      </button>
      <button className="icon-btn" onClick={() => void persist()} title="立即保存 (Ctrl+S)">
        <Icon name="save" />
      </button>

      <div className="topbar-divider" />

      <button
        className="btn ghost"
        onClick={onOpenProgressBar}
        title="进度条图层 (Ctrl+Shift+B)"
      >
        <Icon name="progress" />
        进度条
      </button>
      <button className="btn ghost ai-entry" onClick={onOpenAi} title="AI 剪辑 (Ctrl+Shift+A)">
        <Icon name="sparkles" />
        AI 剪辑
      </button>
      <button className="btn" onClick={onImport} title="导入媒体 (Ctrl+I)">
        <Icon name="upload" />
        导入媒体
      </button>
      <button className="btn primary" onClick={onExport} disabled={!canExport} title="导出 H.264 MP4 (Ctrl+E)">
        <Icon name="download" />
        导出
      </button>
    </header>
  )
}
