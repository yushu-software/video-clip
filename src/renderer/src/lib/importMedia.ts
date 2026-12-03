import type { ImportMediaResult } from '@shared/types'
import { useEditor } from '@renderer/store/editor'
import { fileName } from './mediaUrl'

export async function refreshMissingMedia(): Promise<void> {
  const project = useEditor.getState().project
  const paths = Array.from(
    new Set(project.tracks.flatMap((track) => track.clips.map((clip) => clip.sourcePath)))
  )
  try {
    const missing = await window.api.media.checkMissing(paths)
    useEditor.getState().setMissingPaths(missing)
  } catch {
    /* 忽略检查失败 */
  }
}

export function applyImportResult(result: ImportMediaResult): void {
  if (result.canceled) return
  const store = useEditor.getState()
  if (result.media.length > 0) {
    store.importMedia(result.media)
    store.pushToast({
      kind: 'success',
      message: `已导入 ${result.media.length} 个素材${result.errors.length ? `，${result.errors.length} 个失败` : ''}`
    })
  }
  for (const error of result.errors.slice(0, 3)) {
    store.pushToast({
      kind: 'error',
      message: `导入失败（${fileName(error.path)}）：${error.error}`
    })
  }
  void refreshMissingMedia()
}

export async function importMediaDialog(): Promise<void> {
  try {
    const result = await window.api.media.importDialog()
    applyImportResult(result)
  } catch (error) {
    useEditor.getState().pushToast({
      kind: 'error',
      message: `导入失败：${error instanceof Error ? error.message : String(error)}`
    })
  }
}

export async function importMediaFromPaths(paths: string[]): Promise<void> {
  if (paths.length === 0) return
  try {
    const result = await window.api.media.importPaths(paths)
    applyImportResult(result)
  } catch (error) {
    useEditor.getState().pushToast({
      kind: 'error',
      message: `导入失败：${error instanceof Error ? error.message : String(error)}`
    })
  }
}
