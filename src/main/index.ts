import { app, BrowserWindow, Menu, session } from 'electron'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { registerIpc, type MainServices } from './ipc'
import { handleMediaProtocol, registerMediaScheme } from './protocol'
import { getEncoderReport } from './capabilities'

if (process.env.VIDEO_CLIP_USER_DATA) {
  app.setPath('userData', process.env.VIDEO_CLIP_USER_DATA)
}
app.setName('VideoClip')
// 剪辑器中的预览播放在程序化切换片段时也应由用户首次交互授权后继续
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

registerMediaScheme()

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let services: MainServices | null = null

function appIconPath(): string | undefined {
  const candidate = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(app.getAppPath(), 'resources', 'icon.png')
  return existsSync(candidate) ? candidate : undefined
}

function createWindow(): void {
  // E2E 模式使用 15×15 置顶角落窗口，避免测试窗口遮挡用户桌面；
  // 页面通过 CDP Emulation 获得正常的测试视口。
  const tinyTestWindow = process.env.VIDEO_CLIP_E2E_TINY_WINDOW === '1'
  mainWindow = new BrowserWindow({
    width: tinyTestWindow ? 15 : 1440,
    height: tinyTestWindow ? 15 : 900,
    x: tinyTestWindow ? 0 : undefined,
    y: tinyTestWindow ? 0 : undefined,
    minWidth: tinyTestWindow ? 1 : 1180,
    minHeight: tinyTestWindow ? 1 : 720,
    frame: !tinyTestWindow,
    resizable: !tinyTestWindow,
    skipTaskbar: tinyTestWindow,
    show: false,
    backgroundColor: '#0b0d10',
    title: 'VideoClip — 通用视频剪辑器',
    icon: appIconPath(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    if (tinyTestWindow) {
      // 不抢焦点，避免打断用户正在进行的其他工作
      mainWindow?.showInactive()
      // Windows 可能会对窗口尺寸做最小限制，显示后再强制一次
      mainWindow?.setBounds({ x: 0, y: 0, width: 15, height: 15 })
    } else {
      mainWindow?.show()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const win = mainWindow
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    // 仅允许重新加载当前页面，阻止渲染进程导航到任意地址
    if (url !== win.webContents.getURL()) event.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

if (gotLock) {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.meiyunchao.videoclip')
    Menu.setApplicationMenu(null)

    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false)
    })

    handleMediaProtocol()
    services = registerIpc(() => mainWindow)
    createWindow()

    // 后台预热 FFmpeg 与编码器探测，避免用户打开导出面板时等待
    setTimeout(() => {
      void getEncoderReport(false).catch(() => undefined)
    }, 1200)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('before-quit', () => {
    services?.exportManager.dispose()
    services?.updater.dispose()
    services?.ai.dispose()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
