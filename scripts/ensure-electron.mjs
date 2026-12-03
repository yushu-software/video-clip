#!/usr/bin/env node
/**
 * Electron 45 起二进制改为懒下载：npm install 后首次 require('electron') 才触发下载。
 * 该脚本在 postinstall 阶段提前准备二进制，并给出镜像提示。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electronDir = path.join(root, 'node_modules', 'electron')
if (!existsSync(path.join(electronDir, 'package.json'))) {
  // 依赖尚未安装完成（例如单独运行该脚本），直接跳过
  process.exit(0)
}

const relativeBinary =
  process.platform === 'win32'
    ? 'electron.exe'
    : process.platform === 'darwin'
      ? 'Electron.app/Contents/MacOS/Electron'
      : 'electron'
const binary = path.join(electronDir, 'dist', relativeBinary)

if (existsSync(binary)) {
  process.exit(0)
}

console.log('Electron binary missing, downloading (set ELECTRON_MIRROR for a faster mirror)...')
const result = spawnSync(process.execPath, [path.join(electronDir, 'install.js')], {
  stdio: 'inherit',
  env: process.env
})
if (result.status !== 0) {
  console.error(
    'Electron 下载失败。可尝试：\n' +
      '  ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js'
  )
  process.exit(result.status ?? 1)
}
