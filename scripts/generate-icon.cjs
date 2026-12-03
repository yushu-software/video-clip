#!/usr/bin/env node
/**
 * 用 Electron 渲染 resources/icon.svg，生成：
 *   resources/icon.png  (512×512，窗口/通用图标)
 *   resources/icon.ico  (16–256 多尺寸，Windows 可执行文件图标)
 *
 * 运行：npm run icon:generate
 * 依赖 Electron 的 Chromium 渲染，确保 SVG 滤镜/渐变效果一致。
 */
const { app, BrowserWindow, nativeImage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const svgPath = path.join(root, 'resources', 'icon.svg')
const PNG_PATH = path.join(root, 'resources', 'icon.png')
const ICO_PATH = path.join(root, 'resources', 'icon.ico')
const SIZE = 1024
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

app.disableHardwareAcceleration()
app.commandLine.appendSwitch('force-device-scale-factor', '1')

function buildIco(sizes, pngBuffers) {
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  sizes.forEach((size, index) => {
    const entry = 6 + index * 16
    header.writeUInt8(size >= 256 ? 0 : size, entry)
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1)
    header.writeUInt8(0, entry + 2)
    header.writeUInt8(0, entry + 3)
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(pngBuffers[index].length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += pngBuffers[index].length
  })
  return Buffer.concat([header, ...pngBuffers])
}

async function main() {
  const svg = fs.readFileSync(svgPath, 'utf8')
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:${SIZE}px;height:${SIZE}px;background:transparent;overflow:hidden}
    svg{display:block;width:${SIZE}px;height:${SIZE}px}
  </style></head><body>${svg}</body></html>`

  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true, backgroundThrottling: false }
  })
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  await new Promise((resolve) => setTimeout(resolve, 450))

  let image = nativeImage.createFromBuffer((await win.webContents.capturePage()).toPNG())
  const captured = image.getSize()
  if (captured.width !== SIZE || captured.height !== SIZE) {
    image = image.resize({ width: SIZE, height: SIZE, quality: 'best' })
  }
  if (image.isEmpty()) throw new Error('图标渲染结果为空')

  fs.writeFileSync(PNG_PATH, image.resize({ width: 512, height: 512, quality: 'best' }).toPNG())
  const buffers = ICO_SIZES.map((size) =>
    image.resize({ width: size, height: size, quality: 'best' }).toPNG()
  )
  fs.writeFileSync(ICO_PATH, buildIco(ICO_SIZES, buffers))
  console.log(`[icon] ${PNG_PATH}`)
  console.log(`[icon] ${ICO_PATH} (${ICO_SIZES.join(', ')})`)
  win.destroy()
}

app
  .whenReady()
  .then(main)
  .then(() => app.quit())
  .catch((error) => {
    console.error('[icon] 生成失败：', error)
    app.exit(1)
  })
