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
  await page.click('[data-testid="add-marker-button"]')
  await page.waitForSelector('[data-testid="chapter-dialog"]')
  await page.fill('[data-testid="chapter-title"]', '产品介绍')
  await page.click('[data-testid="chapter-confirm"]')
  await page.waitForSelector('[data-testid="chapter-dialog"]', { state: 'detached' })

  await page.evaluate(() => window.__videoClipTest.setPlayhead(7))
  await page.click('[data-testid="add-marker-button"]')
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

  log('配置进度条图层…')
  await page.getByRole('button', { name: '进度条', exact: true }).click()
  await page.waitForSelector('[data-testid="progress-bar-dialog"]', { timeout: 10_000 })
  await page.check('[data-testid="progress-enable"]')
  assert((await page.locator('.pb-segment-row').count()) === 0, '新项目进度条分段应为空')
  await page.click('[data-testid="progress-import-chapters"]')
  await page.waitForFunction(
    () => document.querySelectorAll('.pb-segment-row').length === 3,
    null,
    { timeout: 5000 }
  )
  const firstSegmentRow = page.locator('[data-testid="pb-segment-row"]').first()
  await firstSegmentRow.locator('.pb-segment-text').fill('开篇')
  await firstSegmentRow.locator('.pb-segment-text').press('Enter')
  const durationSec = await page.evaluate(() => {
    const clips = window.__videoClipTest.getState().project.tracks[0].clips
    return clips.reduce((max, clip) => Math.max(max, clip.start + clip.outPoint - clip.inPoint), 0)
  })

  // 分段已覆盖到片尾时，添加行应被拒绝
  await page.click('[data-testid="progress-add-row"]')
  await page.waitForTimeout(150)
  assert((await page.locator('.pb-segment-row').count()) === 3, '覆盖片尾后不应添加新行')

  // 腾出片尾空间后，新增行应从最大结束时间补到片尾
  const lastRow = page.locator('[data-testid="pb-segment-row"]').last()
  await lastRow.locator('.pb-segment-num').nth(1).fill('8')
  await lastRow.locator('.pb-segment-num').nth(1).press('Enter')
  await page.waitForFunction(() => {
    const segments = window.__videoClipTest.getState().project.progressBar.segments
    return Math.abs((segments.at(-1)?.end ?? 0) - 8) < 0.05
  })
  await page.click('[data-testid="progress-add-row"]')
  await page.waitForFunction(
    () => document.querySelectorAll('.pb-segment-row').length === 4,
    null,
    { timeout: 5000 }
  )
  const addedRange = await page.evaluate(() => {
    const segments = window.__videoClipTest.getState().project.progressBar.segments
    const last = segments.at(-1)
    return last ? { start: last.start, end: last.end } : null
  })
  assert(
    addedRange && Math.abs(addedRange.start - 8) < 0.05 && Math.abs(addedRange.end - durationSec) < 0.1,
    `新增行区间异常：${JSON.stringify(addedRange)}，片长 ${durationSec}`
  )
  await page.click('[data-testid="progress-delete-last"]')
  await page.waitForFunction(
    () => document.querySelectorAll('.pb-segment-row').length === 3,
    null,
    { timeout: 5000 }
  )
  await page
    .locator('[data-testid="pb-segment-row"]')
    .last()
    .locator('.pb-segment-num')
    .nth(1)
    .fill(durationSec.toFixed(2))
  await page.locator('[data-testid="pb-segment-row"]').last().locator('.pb-segment-num').nth(1).press('Enter')
  await page.locator('[data-testid="pb-segment-row"]').nth(1).click()

  const segmentRows = await page.locator('.pb-segment-row').count()
  assert(segmentRows === 3, `进度条应有 3 个分段（开篇 + 2 章节），实际 ${segmentRows}`)
  const segmentState = await page.evaluate(() => window.__videoClipTest.getState())
  assert(
    segmentState.project.progressBar.segments[0]?.text === '开篇',
    `分段文字编辑未生效：${JSON.stringify(segmentState.project.progressBar.segments)}`
  )
  await page.waitForSelector('.pb-preview-frame .pb-bar', { timeout: 10_000 })
  const previewBar = await page.locator('.pb-preview-frame .pb-bar').boundingBox()
  assert(previewBar && previewBar.width > 100 && previewBar.height > 5, '进度条预览未正确渲染')
  await page.screenshot({ path: path.join(artifactDir, 'progress-bar-dialog.png') })
  await page.click('[data-testid="progress-done"]')
  await page.waitForSelector('[data-testid="progress-bar-dialog"]', { state: 'detached' })
  await page.waitForSelector('[data-testid="progress-overlay"]', { timeout: 10_000 })

  await page.screenshot({ path: path.join(artifactDir, 'editor.png') })

  log('打开导出面板…')
  await page.getByRole('button', { name: '导出', exact: true }).click()
  await page.waitForSelector('[data-testid="export-dialog"]')
  await page.check('[data-testid="export-progress-toggle"]')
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

  log('校验导出画面中的进度条图层…')
  const sampleOutputPixel = (x, y) => {
    const buffer = execFileSync(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        '4.5',
        '-i',
        outputPath,
        '-frames:v',
        '1',
        '-vf',
        `crop=1:1:${x}:${y},format=rgb24`,
        '-f',
        'rawvideo',
        '-'
      ],
      { maxBuffer: 1024 * 1024 }
    )
    return [buffer[0], buffer[1], buffer[2]]
  }
  // 640x360 输出：药丸形全宽、底部贴边（y=339..360），4.5s 时约填充一半
  const progressGradientStart = sampleOutputPixel(30, 341)
  const progressGradientEnd = sampleOutputPixel(300, 341)
  const progressBackgroundPixel = sampleOutputPixel(600, 341)
  assert(
    progressGradientEnd[0] > progressGradientStart[0] + 60,
    `进度条渐变色异常：${progressGradientStart} -> ${progressGradientEnd}`
  )
  assert(progressGradientEnd[0] > 160, `进度条填充色异常：${progressGradientEnd}`)
  assert(progressGradientEnd[2] < 90, `进度条填充色异常：${progressGradientEnd}`)
  assert(
    progressBackgroundPixel[0] < 60 &&
      progressBackgroundPixel[1] < 60 &&
      progressBackgroundPixel[2] < 60,
    `进度条背景色异常：${progressBackgroundPixel}`
  )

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
      'progress-bar-dialog.png',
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
