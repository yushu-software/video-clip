import { useEffect, useState, type ReactElement } from 'react'
import type { ProjectSummary } from '@shared/types'
import { formatDuration } from '@shared/timeline'
import { useEditor } from '@renderer/store/editor'
import { refreshMissingMedia } from '@renderer/lib/importMedia'
import { Icon } from './Icon'

interface ProjectDialogProps {
  open: boolean
  onClose: () => void
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function ProjectDialog({ open, onClose }: ProjectDialogProps): ReactElement | null {
  const currentProjectId = useEditor((s) => s.project.id)
  const saveStatus = useEditor((s) => s.saveStatus)
  const persist = useEditor((s) => s.persist)
  const loadProject = useEditor((s) => s.loadProject)
  const newProject = useEditor((s) => s.newProject)
  const pushToast = useEditor((s) => s.pushToast)
  const [summaries, setSummaries] = useState<ProjectSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [confirmId, setConfirmId] = useState<string | null>(null)

  const refresh = async (): Promise<void> => {
    setLoading(true)
    try {
      const list = await window.api.project.list()
      setSummaries(list)
    } catch {
      setSummaries([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setConfirmId(null)
    void refresh()
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const openProject = async (id: string): Promise<void> => {
    if (id === currentProjectId) {
      onClose()
      return
    }
    if (saveStatus === 'dirty' || saveStatus === 'error') await persist()
    const project = await window.api.project.load(id)
    if (!project) {
      pushToast({ kind: 'error', message: '项目文件损坏或不存在' })
      return
    }
    loadProject(project)
    localStorage.setItem('lastProjectId', project.id)
    void refreshMissingMedia()
    onClose()
  }

  const createNew = async (): Promise<void> => {
    if (saveStatus === 'dirty' || saveStatus === 'error') await persist()
    newProject()
    onClose()
  }

  const removeProject = async (id: string): Promise<void> => {
    const result = await window.api.project.remove(id)
    if (!result.ok) {
      pushToast({ kind: 'error', message: `删除失败：${result.error ?? '未知错误'}` })
      return
    }
    if (id === currentProjectId) {
      newProject()
    }
    setConfirmId(null)
    await refresh()
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal project-dialog" data-testid="project-dialog">
        <div className="modal-header">
          <h3>项目库</h3>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <Icon name="close" />
          </button>
        </div>

        <div className="modal-body project-body">
          <button className="new-project-card" onClick={() => void createNew()} data-testid="new-project">
            <span className="new-project-icon">
              <Icon name="plus" size={20} />
            </span>
            <div>
              <strong>新建项目</strong>
              <span>从空白时间轴开始</span>
            </div>
          </button>

          {loading && <div className="project-loading">正在读取项目…</div>}

          {!loading && summaries.length === 0 && (
            <div className="project-empty">
              <Icon name="folder" size={26} />
              <p>还没有保存的项目</p>
              <span>项目会自动保存到本地项目库</span>
            </div>
          )}

          <div className="project-list">
            {summaries.map((summary) => (
              <div
                key={summary.id}
                className={`project-row ${summary.id === currentProjectId ? 'current' : ''}`}
                onClick={() => void openProject(summary.id)}
                data-testid="project-row"
              >
                <div className="project-row-icon">
                  <Icon name="film" size={17} />
                </div>
                <div className="project-row-main">
                  <div className="project-row-title">
                    {summary.name}
                    {summary.id === currentProjectId && <span className="current-tag">当前</span>}
                  </div>
                  <div className="project-row-meta">
                    {formatDuration(summary.duration)} · {summary.clipCount} 个片段 · {summary.mediaCount} 个素材 ·{' '}
                    {formatDate(summary.updatedAt)}
                  </div>
                </div>
                <button
                  className={`icon-btn small danger-hover ${confirmId === summary.id ? 'confirm' : ''}`}
                  title={confirmId === summary.id ? '再次点击确认删除' : '删除项目'}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (confirmId === summary.id) void removeProject(summary.id)
                    else setConfirmId(summary.id)
                  }}
                >
                  {confirmId === summary.id ? <span className="confirm-text">确认</span> : <Icon name="trash" size={14} />}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="modal-footer">
          <button className="btn ghost" onClick={() => void window.api.project.revealFolder()}>
            <Icon name="folder" size={14} />
            打开项目文件夹
          </button>
          <button className="btn" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
