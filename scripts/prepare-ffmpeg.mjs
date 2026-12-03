#!/usr/bin/env node
/**
 * 将本机 FFmpeg（含 shared 版本所需 DLL）复制到 resources/bin/<platform>-<arch>/，
 * 供 electron-builder 通过 extraResources 打进安装包。
 *
 * 用法：
 *   npm run ffmpeg:prepare
 *   FFMPEG_SOURCE_DIR=D:\\ffmpeg\\bin npm run ffmpeg:prepare
 *   npm run ffmpeg:prepare -- --force
 */
import { execFileSync, execSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const platform = process.platform
const arch = process.arch
const exe = platform === 'win32' ? '.exe' : ''
const targetDir = path.join(root, 'resources', 'bin', `${platform}-${arch}`)
const force = process.argv.includes('--force')

function resolveSourceDir() {
  const candidates = [process.env.FFMPEG_SOURCE_DIR, process.env.FFMPEG_PATH && path.dirname(process.env.FFMPEG_PATH)]
  for (const candidate of candidates) {
    if (candidate && existsSync(path.join(candidate, `ffmpeg${exe}`))) return path.resolve(candidate)
  }
  try {
    const command = platform === 'win32' ? 'where ffmpeg' : 'which ffmpeg'
    const output = execSync(command, { encoding: 'utf8' })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)[0]
    if (output) return path.dirname(output)
  } catch {
    /* ignore */
  }
  return null
}

const sourceDir = resolveSourceDir()
if (!sourceDir) {
  console.error('未找到 FFmpeg。请安装 FFmpeg 并加入 PATH，或设置 FFMPEG_SOURCE_DIR 指向包含 ffmpeg/ffprobe 的目录。')
  process.exit(1)
}

const targetFfmpeg = path.join(targetDir, `ffmpeg${exe}`)
if (existsSync(targetFfmpeg) && !force) {
  console.log(`已存在：${targetFfmpeg}`)
  console.log('如需重新复制，请追加 --force')
  process.exit(0)
}

mkdirSync(targetDir, { recursive: true })
const files = readdirSync(sourceDir).filter(
  (name) => name === `ffmpeg${exe}` || name === `ffprobe${exe}` || name.toLowerCase().endsWith('.dll')
)
if (!files.includes(`ffmpeg${exe}`) || !files.includes(`ffprobe${exe}`)) {
  console.error(`源目录缺少 ffmpeg/ffprobe：${sourceDir}`)
  process.exit(1)
}

let total = 0
for (const name of files) {
  const from = path.join(sourceDir, name)
  const to = path.join(targetDir, name)
  copyFileSync(from, to)
  total += statSync(to).size
  console.log(`复制 ${name}`)
}

try {
  const version = execFileSync(targetFfmpeg, ['-version'], { encoding: 'utf8' }).split(/\r?\n/)[0]
  console.log(`\n完成：${version}`)
  console.log(`目标目录：${targetDir}（${(total / 1024 / 1024).toFixed(1)} MB）`)
} catch (error) {
  console.error('复制完成，但目标 ffmpeg 无法启动（可能缺少依赖 DLL）：', error.message)
  process.exit(1)
}
