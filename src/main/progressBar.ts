import { dialog, type BrowserWindow } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { registerMediaPaths } from './protocol'

function fontCandidates(): string[] {
  const candidates: string[] = []
  if (process.platform === 'win32') {
    const fonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts')
    candidates.push(
      path.join(fonts, 'msyhbd.ttc'),
      path.join(fonts, 'msyh.ttc'),
      path.join(fonts, 'simhei.ttf'),
      path.join(fonts, 'simsun.ttc'),
      path.join(fonts, 'segoeuib.ttf'),
      path.join(fonts, 'segoeui.ttf'),
      path.join(fonts, 'arialbd.ttf'),
      path.join(fonts, 'arial.ttf')
    )
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/System/Library/Fonts/PingFang.ttc',
      '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
      '/System/Library/Fonts/Helvetica.ttc',
      '/Library/Fonts/Arial.ttf'
    )
  } else {
    candidates.push(
      '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
      '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf'
    )
  }
  return candidates
}

/** 进度条 drawtext 使用的字体；优先使用用户选择，否则寻找系统中文字体。 */
export function resolveProgressBarFont(preferred: string | null | undefined): string | null {
  const custom = typeof preferred === 'string' ? preferred.trim() : ''
  if (custom && existsSync(custom)) return path.resolve(custom)
  for (const candidate of fontCandidates()) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

export type ProgressBarAssetKind = 'icon' | 'font'

/** 让用户选择进度条图标或字体，图标路径同时注册到 vidclip:// 以便预览。 */
export async function pickProgressBarAsset(
  win: BrowserWindow | null,
  kind: ProgressBarAssetKind
): Promise<string | null> {
  const options: Electron.OpenDialogOptions =
    kind === 'font'
      ? {
          title: '选择进度条字体',
          properties: ['openFile'],
          filters: [{ name: '字体文件', extensions: ['ttf', 'ttc', 'otf'] }]
        }
      : {
          title: '选择进度条图标',
          properties: ['openFile'],
          filters: [
            {
              name: '图片 / 动画 / 视频',
              extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'mp4', 'webm', 'mov', 'mkv']
            },
            { name: '所有文件', extensions: ['*'] }
          ]
        }
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  const selected = path.resolve(result.filePaths[0])
  if (kind === 'icon') registerMediaPaths([selected])
  return selected
}
