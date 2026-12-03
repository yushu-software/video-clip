#!/usr/bin/env node
/**
 * 端到端验证：启动真实 Electron 应用，导入两段测试视频，
 * 播放/分割/裁剪、添加章节，然后通过 FFmpeg sidecar 导出并校验产物。
 *
 * 运行前需先构建：npm run build
 * 运行：npm run e2e
 */
import { execFileSync, execSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmpDir = path.join(root, 'e2e', '.tmp')
const fixtureDir = path.join(tmpDir, 'fixtures')
const userDataDir = path.join(tmpDir, 'user-data')
const outputDir = path.join(tmpDir, 'output')
const artifactDir = path.join(tmpDir, 'artifacts')
const outputPath = path.join(outputDir, 'e2e-export.mp4')

function log(message) {
  console.log(`[e2e] ${message}`)
}

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`)
}

function resolveTool(name) {
  try {
    const result = execSync(`where ${name}`, { encoding: 'utf8' })
    const first = result
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)[0]
    if (first) return first
  } catch {
    /* fall through */
  }
  return name
}

const ffmpegPath = resolveTool('ffmpeg')
const ffprobePath = resolveTool('ffprobe')
log(`ffmpeg: ${ffmpegPath}`)
log(`ffprobe: ${ffprobePath}`)

for (const dir of [fixtureDir, outputDir, artifactDir]) fs.mkdirSync(dir, { recursive: true })
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(userDataDir, { recursive: true })
fs.rmSync(outputPath, { force: true })

const fixtureA = path.join(fixtureDir, 'clip-a.mp4')
const fixtureB = path.join(fixtureDir, 'clip-b.mp4')

function generateFixtures() {
  if (fs.existsSync(fixtureA) && fs.existsSync(fixtureB)) return
  log('生成测试素材…')
  execFileSync(
    ffmpegPath,
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', fixtureA
    ],
    { stdio: 'inherit' }
  )
  execFileSync(
    ffmpegPath,
    [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'smptebars=size=640x360:rate=30:duration=4',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=4',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-shortest', fixtureB
    ],
    { stdio: 'inherit' }
  )
}

generateFixtures()

const electronBinary = require('electron')
const consoleErrors = []
const mainLogs = []
let app
let page
let failed = false

try {
  log('启动 Electron…')
  app = await electron.launch({
    executablePath: electronBinary,
    args: ['.'],
    cwd: root,
    timeout: 60_000,
    env: {
      ...process.env,
      VIDEO_CLIP_USER_DATA: userDataDir,
      VIDEO_CLIP_E2E: '1',
      VIDEO_CLIP_E2E_TINY_WINDOW: '1',
      FFMPEG_PATH: ffmpegPath
    }
  })
  app.process().stderr?.on('data', (data) => mainLogs.push(data.toString()))

  page = await app.firstWindow()
  // 测试窗口本身只有 15×15，置于屏幕左上角；用 CDP 模拟 1440×900 视口，
  // 保证测试不遮挡用户桌面且 UI 布局/截图仍是正常尺寸。
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1440,
    screenHeight: 900
  })
  const windowMetrics = await page.evaluate(() => ({
    inner: [window.innerWidth, window.innerHeight],
    outer: [window.outerWidth, window.outerHeight],
    position: [window.screenX, window.screenY]
  }))
  assert(windowMetrics.inner[0] === 1440 && windowMetrics.inner[1] === 900, 'CDP 视口模拟失败')
  assert(windowMetrics.outer[0] <= 120 && windowMetrics.outer[1] <= 120, `测试窗口未保持小尺寸：${windowMetrics.outer}`)
  assert(windowMetrics.position[0] <= 10 && windowMetrics.position[1] <= 10, `测试窗口未位于左上角：${windowMetrics.position}`)
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))

  await page.waitForSelector('[data-testid="preview-stage"]', { timeout: 30_000 })
  await page.waitForSelector('.boot-overlay', { state: 'detached', timeout: 30_000 })
  await page.waitForFunction(() => Boolean(window.__videoClipTest), null, { timeout: 30_000 })
  log('应用启动完成')

  const isolation = await page.evaluate(() => ({
    require: typeof window.require,
    process: typeof window.process,
    pathForFile: typeof window.api?.media?.pathForFile
  }))
  assert(
    isolation.require === 'undefined' && isolation.process === 'undefined',
    `渲染进程不应暴露 Node API：${JSON.stringify(isolation)}`
  )
  assert(isolation.pathForFile === 'function', 'preload 媒体 API 未正确暴露')

  const initialState = await page.evaluate(() => window.__videoClipTest.getState())
  assert(initialState.project.tracks[0].clips.length === 0, '初始项目应为空')

  log('导入测试素材…')
  const importResult = await page.evaluate(
    (paths) => window.__videoClipTest.importPaths(paths),
    [fixtureA, fixtureB]
  )
  assert(importResult.media.length === 2, '应导入 2 个素材')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="timeline-clip"]').length === 2,
    null,
    { timeout: 20_000 }
  )

  let state = await page.evaluate(() => window.__videoClipTest.getState())
  assert(state.project.tracks[0].clips.length === 2, '时间轴应有 2 个片段')
  assert(Math.abs(state.project.tracks[0].clips[1].start - 5) < 0.05, '第二段应从 5 秒开始')
  const totalTimecode = await page.locator('[data-testid="timecode"] .timecode-total').innerText()
  assert(totalTimecode === '00:00:09:00', `总时长应为 9 秒，实际 ${totalTimecode}`)

  log('验证 AI 能力探测 / 静音 IPC / AI 面板…')
  const capabilities = await page.evaluate(() => window.api.ai.capabilities(true))
  assert(typeof capabilities.python?.available === 'boolean', 'AI 能力探测缺少 Python 状态')
  assert(typeof capabilities.fasterWhisper?.available === 'boolean', 'AI 能力探测缺少 Whisper 状态')
  assert(typeof capabilities.cosyvoice?.available === 'boolean', 'AI 能力探测缺少 CosyVoice 状态')
  assert(typeof capabilities.ollama?.available === 'boolean', 'AI 能力探测缺少 Ollama 状态')

  const silence = await page.evaluate(
    (mediaPath) =>
      window.api.ai.detectSilence({
        mediaPath,
        settings: { noiseDb: -35, minSilenceSec: 0.35, paddingSec: 0.12 }
      }),
    fixtureA
  )
  assert(silence.duration > 4 && silence.duration < 6, `静音检测时长异常：${silence.duration}`)
  assert(Array.isArray(silence.ranges), '静音检测应返回区间数组')

  const settingsRoundtrip = await page.evaluate(async () => {
    const before = await window.api.ai.getSettings()
    const after = await window.api.ai.setSettings({ whisperModel: before.whisperModel })
    return { before, after }
  })
  assert(
    settingsRoundtrip.after.whisperModel === settingsRoundtrip.before.whisperModel,
    'AI 设置读写不一致'
  )

  await page.getByRole('button', { name: 'AI 剪辑', exact: true }).click()
  await page.waitForSelector('.ai-dialog', { timeout: 15_000 })
  await page.waitForFunction(
    () => document.querySelector('.ai-tabs')?.textContent?.includes('声音克隆'),
    null,
    { timeout: 10_000 }
  )
  await page.waitForSelector('.ai-dialog .ai-card', { timeout: 10_000 })
  await page.screenshot({ path: path.join(artifactDir, 'ai-transcript.png') })
  await page.getByRole('button', { name: '声音克隆', exact: false }).first().click()
  await page.waitForSelector('.ai-dialog .ai-card', { timeout: 10_000 })
  await page.screenshot({ path: path.join(artifactDir, 'ai-dialog.png') })
  await page.keyboard.press('Escape')
  await page.waitForSelector('.ai-dialog', { state: 'detached', timeout: 10_000 })

  log('验证预览播放（自定义协议 + 视频解码）…')
  await page.click('[data-testid="play-button"]')
  await page.waitForFunction(
    () => {
      const video = document.querySelector('video')
      return Boolean(video) && video.readyState >= 2 && !video.paused && video.currentTime > 0.2
    },
    null,
    { timeout: 25_000 }
  )
  await page.waitForTimeout(350)
  state = await page.evaluate(() => window.__videoClipTest.getState())
  assert(state.playing && state.playhead > 0.2, '播放头应随视频前进')
  await page.click('[data-testid="play-button"]')
  await page.waitForTimeout(150)

  log('在 2.5s 处分割…')
  await page.evaluate(() => window.__videoClipTest.setPlayhead(2.5))
  await page.click('[data-testid="split-button"]')
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="timeline-clip"]').length === 3,
    null,
    { timeout: 10_000 }
  )

  log('拖动第一段右边缘进行裁剪…')
  const firstClip = page.locator('[data-testid="timeline-clip"]').first()
  await firstClip.hover()
  await page.evaluate(() => {
    window.__lastPointerTarget = null
    window.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target
        window.__lastPointerTarget = {
          className: typeof target.className === 'string' ? target.className : '',
          handle: target.dataset ? target.dataset.handle ?? null : null
        }
      },
      true
    )
  })
  const handleBox = await firstClip.locator('[data-handle="trim-end"]').boundingBox()
  assert(handleBox, '找不到第一段右侧裁剪手柄')
  const handleX = handleBox.x + handleBox.width / 2
  const handleY = handleBox.y + handleBox.height / 2
  await page.mouse.move(handleX, handleY)
  await page.mouse.down()
  // 分步移动：Playwright 单次 steps 移动在 Electron 下不一定产生逐帧 pointermove
  for (let step = 1; step <= 12; step++) {
    await page.mouse.move(handleX - step * 3.2, handleY)
    await page.waitForTimeout(20)
  }
  await page.mouse.up()
  await page.waitForTimeout(250)
  const pointerTarget = await page.evaluate(() => window.__lastPointerTarget)
  assert(
    pointerTarget?.handle === 'trim-end',
    `裁剪手势未命中手柄：${JSON.stringify(pointerTarget)}`
  )
  state = await page.evaluate(() => window.__videoClipTest.getState())
  const firstClipAfter = state.project.tracks[0].clips.find((c) => c.start < 0.01)
  const firstDuration = firstClipAfter.outPoint - firstClipAfter.inPoint
  assert(firstDuration < 2.4 && firstDuration > 0.8, `裁剪后片段时长异常：${firstDuration}`)

  log('添加两个章节标记…')
  await page.evaluate(() => window.__videoClipTest.setPlayhead(2.5))
  await page.keyboard.press('m')
  await page.waitForSelector('[data-testid="chapter-dialog"]')
  await page.fill('[data-testid="chapter-title"]', '产品介绍')
  await page.click('[data-testid="chapter-confirm"]')
  await page.waitForSelector('[data-testid="chapter-dialog"]', { state: 'detached' })

  await page.evaluate(() => window.__videoClipTest.setPlayhead(7))
  await page.keyboard.press('m')
  await page.waitForSelector('[data-testid="chapter-dialog"]')
  await page.fill('[data-testid="chapter-title"]', '演示环节')
  await page.click('[data-testid="chapter-confirm"]')
  await page.waitForSelector('[data-testid="chapter-dialog"]', { state: 'detached' })

  state = await page.evaluate(() => window.__videoClipTest.getState())
  assert(state.project.markers.length === 2, '应有 2 个章节标记')
  await page.waitForFunction(
    () => document.querySelectorAll('.chapter-segment').length === 3,
    null,
    { timeout: 5000 }
  )
  const flagCount = await page.locator('[data-testid="marker-flag"]').count()
  assert(flagCount === 2, `时间轴标尺应有 2 个章节旗标，实际 ${flagCount}`)

  await page.screenshot({ path: path.join(artifactDir, 'editor.png') })

  log('打开导出面板…')
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.waitForSelector('[data-testid="export-dialog"]')
  await page.fill('[data-testid="export-output-path"]', outputPath)
  await page.waitForFunction(
    () => {
      const start = document.querySelector('[data-testid="export-start"]')
      const error = document.querySelector('[data-testid="export-error"]')
      return Boolean(start && !start.disabled) || Boolean(error)
    },
    null,
    { timeout: 90_000 }
  )
  const errorText = await page.locator('[data-testid="export-error"]').count()
  if (errorText > 0) {
    const message = await page.locator('[data-testid="export-error"]').innerText()
    throw new Error(`导出面板报错：${message}`)
  }
  const encoderOptions = await page.locator('.encoder-option').count()
  assert(encoderOptions === 5, `应显示 5 个编码器选项，实际 ${encoderOptions}`)
  await page.screenshot({ path: path.join(artifactDir, 'export-dialog.png') })

  log('开始导出…')
  await page.click('[data-testid="export-start"]')
  await page.waitForSelector('[data-testid="export-progress"]', { timeout: 15_000 })
  await page.waitForSelector('[data-testid="export-success"]', { timeout: 180_000 })
  await page.screenshot({ path: path.join(artifactDir, 'export-success.png') })
  log('导出完成')

  assert(fs.existsSync(outputPath), '导出文件不存在')
  const probe = JSON.parse(
    execFileSync(
      ffprobePath,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', outputPath],
      { encoding: 'utf8' }
    )
  )
  const video = probe.streams.find((stream) => stream.codec_type === 'video')
  const audio = probe.streams.find((stream) => stream.codec_type === 'audio')
  assert(video?.codec_name === 'h264', `视频编码应为 h264，实际 ${video?.codec_name}`)
  assert(audio?.codec_name === 'aac', `音频编码应为 aac，实际 ${audio?.codec_name}`)
  assert(video.width === 640 && video.height === 360, `分辨率应为 640x360，实际 ${video.width}x${video.height}`)

  const finalState = await page.evaluate(() => window.__videoClipTest.getState())
  const clips = finalState.project.tracks[0].clips
  const expectedDuration = clips.reduce(
    (max, clip) => Math.max(max, clip.start + (clip.outPoint - clip.inPoint)),
    0
  )
  const actualDuration = parseFloat(probe.format.duration)
  assert(
    Math.abs(actualDuration - expectedDuration) < 0.35,
    `导出时长 ${actualDuration} 与时间轴 ${expectedDuration} 不一致`
  )
  assert(probe.chapters?.length === 3, `导出章节数应为 3，实际 ${probe.chapters?.length}`)
  const titles = probe.chapters.map((chapter) => chapter.tags?.title)
  assert(
    titles.join('/') === '片头/产品介绍/演示环节',
    `章节标题异常：${titles.join(' / ')}`
  )
  assert(Math.abs(parseFloat(probe.chapters[1].start_time) - 2.5) < 0.2, '“产品介绍”应在 2.5s 附近')
  assert(Math.abs(parseFloat(probe.chapters[2].start_time) - 7) < 0.2, '“演示环节”应在 7s 附近')

  log(`导出产物校验通过：${(fs.statSync(outputPath).size / 1024 / 1024).toFixed(2)} MB, ${actualDuration.toFixed(2)}s`)

  log('验证一键删静音 UI 流程…')
  await page.keyboard.press('Escape')
  await page.waitForSelector('[data-testid="export-dialog"]', { state: 'detached', timeout: 10_000 })
  await page.click('[data-testid="remove-silence-button"]')
  await page.waitForFunction(
    () => {
      const button = document.querySelector('[data-testid="remove-silence-button"]')
      return Boolean(button && !button.disabled && button.textContent?.includes('删静音'))
    },
    null,
    { timeout: 60_000 }
  )

  assert(consoleErrors.length === 0, `渲染进程存在错误：\n${consoleErrors.join('\n')}`)
  log('全部端到端检查通过 ✅')
} catch (error) {
  failed = true
  console.error(`[e2e] 失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  if (page) {
    await page
      .screenshot({ path: path.join(artifactDir, 'failure.png') })
      .catch(() => undefined)
  }
  if (consoleErrors.length) console.error('[e2e] renderer errors:', consoleErrors)
  if (mainLogs.length) console.error('[e2e] main process stderr:', mainLogs.join(''))
  process.exitCode = 1
} finally {
  if (app) await app.close().catch(() => undefined)
  fs.writeFileSync(
    path.join(artifactDir, 'console-errors.log'),
    consoleErrors.length ? consoleErrors.join('\n\n') : 'none',
    'utf8'
  )
  if (!failed) {
    for (const file of [
      'editor.png',
      'ai-transcript.png',
      'ai-dialog.png',
      'export-dialog.png',
      'export-success.png'
    ]) {
      const full = path.join(artifactDir, file)
      if (fs.existsSync(full)) log(`截图：${full}`)
    }
  }
}
