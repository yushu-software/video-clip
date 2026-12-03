# VideoClip — 通用桌面视频剪辑器（MVP）

Electron + React + FFmpeg 实现的 Windows 桌面视频剪辑器。当前版本包含：

1. **基础剪辑 + FFmpeg 导出**：时间轴、预览播放、分割 / 裁剪 / 移动片段、H.264 MP4 导出，并验证 FFmpeg sidecar 调度稳定性（任务队列、进度、取消、硬件编码回退）。
2. **章节标记**：章节数据模型、时间轴旗标、播放器进度条分段色条、章节编辑与持久化，可选写入 MP4 章节元数据。
3. **进度条图层**：可配置的烧录式进度条（颜色、尺寸、字体、图标、分段文字），播放器实时叠加预览，导出时由 FFmpeg 合成到画面。
4. **AI 辅助粗剪**：FFmpeg 一键删静音、faster-whisper 转录 + 按文本粗剪 / 填充词删除、Ollama 自动剪辑建议、CosyVoice 声音克隆子进程接口。

![编辑器界面](docs/screenshots/editor.png)

## 功能清单

### 剪辑
- 导入视频（文件对话框 / 拖拽到窗口），ffprobe 自动探测时长、分辨率、帧率、音轨与缩略图
- 单视频轨道时间轴，显式片段起点，支持空隙（导出为黑场）
- 播放头分割（`S`）、拖动移动、左右边缘裁剪、删除、合拢删除、吸附、缩放、适应窗口
- 播放预览：播放头驱动、跨片段切换、空白区域黑场、音量 / 静音、逐帧步进
- 撤销 / 重做、自动保存、项目库（新建 / 打开 / 删除）

### 章节
- `ChapterMarker { id, time, title, color }` 数据模型，随项目 JSON 持久化
- 时间轴标尺显示章节旗标，双击旗标可编辑
- 播放器进度条直接渲染章节分段色条，点击 / 拖动即可定位
- 属性面板内联编辑标题、时间、颜色；点击时间轴「章节」按钮在播放头添加
- 导出时可选择写入 MP4 chapters（FFMETADATA1）；若首个章节不在 0 秒，会补写“片头”章节，使 MP4 章节结构与进度条分段一致

### 进度条图层
![进度条配置](docs/screenshots/progress-bar-dialog.png)

编辑器的章节色条只是参考；这里是把进度条**真正叠加进视频画面**的图层：

- 顶部「进度条」按钮或 `Ctrl+Shift+B` 打开配置面板，播放器实时预览
- 默认药丸圆角 + 白色边框 + 橙棕渐变填充 + 白色粗体文字；宽度始终与画面等宽（自适应）
- 位置（顶部/底部）、高度、边距（默认 10）、字号、圆角、边框颜色/粗细、反向进度、进度/背景/边框/分隔线/文字颜色；进度条颜色为渐变末端
- 独立分段表格：开始/结束时间、文本内容均可直接编辑；支持添加行、删除最后一行、清空表格，并可一键从项目章节导入
- 可选图标（PNG / JPG / GIF / WebP / AVIF / MP4），跟随进度末端移动，可设置尺寸与偏移
- 进度条宽度自动跟随画面（100%），高度/字号/边距以 1080p 为基准等比缩放
- 导出时 FFmpeg 用「颜色源 + geq 时间遮罩 + overlay」实现动态填充，并叠加分隔线、文字、图标；导出面板可临时关闭
- 详细说明见 [docs/progress-bar.md](docs/progress-bar.md)

### 导出
![导出面板](docs/screenshots/export.png)

- `filter_complex` 编译：逐片段 trim、等比缩放 + 黑边填充、统一帧率、concat 拼接
- 空隙自动补黑场 + 静音；无音轨素材自动补 `anullsrc`，保证音视频段一致
- 编码器探测：NVENC → QSV → AMF → libx264，1 帧试编码 + 7 天缓存
- 自动模式硬件编码失败自动回退 libx264，并提示原因
- `-progress pipe:1` 解析百分比 / 速度 / fps / 码率；支持取消（结束整个进程树）
- 导出任务串行队列；每次导出生成独立日志（`%APPDATA%/VideoClip/logs`）
- MP4 输出：H.264 + AAC、`yuv420p`、`+faststart`

### AI 辅助
- **一键删静音**：FFmpeg `silencedetect` 检测全时间轴素材，波纹删除并用 `Ctrl+Z` 整体撤销；无需 Python
- **Whisper 转录**：faster-whisper 常驻 Python 子进程，词级时间戳、转录缓存、GPU/CPU 自动选择、可取消
- **按转录粗剪**：勾选句子删除、保守填充词检测（嗯 / 呃 / 就是说…）、把选段设为章节、点击句子定位播放头
- **Ollama 建议**：读取本地模型列表，结构化 JSON 建议 → 用户逐条确认 → 一次性应用到时间轴；未安装时回退规则引擎
- **声音克隆**：CosyVoice 零样本克隆子进程接口、音色档案、参考音频自动转录、生成 WAV 试听 / 另存
- AI 环境与安装说明见 [docs/ai.md](docs/ai.md)

### 自动更新
- NSIS 安装版集成 `electron-updater` + GitHub Releases：自动检查、用户确认后下载、重启安装
- 状态栏版本号可手动检查更新；导出任务进行中禁止安装；便携版作为手动更新渠道

## 技术架构

```
┌──────────────────────────────────────────────────────────┐
│ Renderer (React 19 + Zustand)                            │
│  时间轴 / 预览播放器 / 属性面板 / 章节叠加层 / 导出面板      │
│  window.api.*（preload 白名单，contextBridge）             │
└──────────────────────────┬───────────────────────────────┘
                           │ typed IPC invoke / event
┌──────────────────────────▼───────────────────────────────┐
│ Main (Electron / Node)                                    │
│  窗口与对话框 / 项目持久化 / vidclip:// 媒体协议            │
│  FFmpeg Sidecar 调度器（串行队列、进度、取消、回退）          │
│  编码器能力探测 + 缓存                                     │
│  AI 调度：静音 / Whisper / Ollama / CosyVoice              │
└──────────────┬───────────────────────────┬───────────────┘
               │ spawn                     │ HTTP / stdin+stdout
┌──────────────▼──────────────┐  ┌─────────▼─────────────────┐
│ ffmpeg / ffprobe            │  │ Python worker / Ollama     │
│ （捆绑优先，PATH 回退）       │  │ Whisper · CosyVoice        │
└─────────────────────────────┘  └───────────────────────────┘
```

关键设计：

- **主进程不解析媒体内容**，只编排 `ffmpeg/ffprobe` 子进程；渲染进程不接触 Node API。
- **纯函数内核**：时间轴运算（`src/shared/timeline.ts`）与导出计划编译（`src/shared/exportPlan.ts`）不依赖 Electron / DOM，便于单元测试和复用。
- **自定义协议 `vidclip://`**：只允许访问已导入/已加载项目中的绝对路径，并实现 HTTP Range，保证 `<video>` 拖动进度条可正常 seek。
- **项目 JSON**：`%APPDATA%/VideoClip/projects/<id>.json`，原子写入（临时文件 + rename），素材仅记录绝对路径，不复制。
- **媒体不复制**：代理 / 缩略图缓存位于 `%APPDATA%/VideoClip/cache/thumbnails`，可随时删除重建。

### 目录结构

```
src/
  main/            Electron 主进程
    index.ts       窗口、菜单、协议注册
    ipc.ts         IPC 路由
    ffmpeg.ts      FFmpeg 解析 / 进程执行 / 结束进程树
    capabilities.ts 编码器探测与缓存
    media.ts       ffprobe、缩略图、文件对话框
    protocol.ts    vidclip:// 协议 + Range
    projects.ts    项目 JSON 持久化
    exporter.ts    FFmpeg 任务队列与进度解析
    ai/            Python 桥、静音、Whisper、Ollama、CosyVoice、AI 设置
  preload/         contextBridge 白名单
  shared/          类型、时间轴运算、切割内核、进度条几何、AI 规则、导出计划（纯函数）
  renderer/        React UI、Zustand store、样式
resources/python/  capabilities / whisper_worker / tts_worker
tests/             单元测试 + 真实 FFmpeg 集成测试
e2e/               Playwright 驱动真实 Electron 的端到端测试
scripts/           FFmpeg 捆绑、Electron 二进制准备、AI 依赖安装
```

## 快速开始

### 环境要求

- Node.js ≥ 22.12（Electron 45 要求）
- FFmpeg（带 `libx264`；硬件编码可选）
  - 优先使用 `FFMPEG_PATH` 环境变量
  - 其次查找 `resources/bin/<platform>-<arch>/ffmpeg.exe`
  - 最后回退到系统 `PATH`
- Windows 10/11（本项目当前按 Windows 打包配置）
- AI 功能可选：Python 3.9+（Whisper / CosyVoice）、Ollama（自动剪辑建议）；一键删静音只需 FFmpeg

### 安装与运行

```bash
npm install
npm run dev
```

> Electron 45 将二进制改为懒下载。`npm install` 会通过 `postinstall` 准备二进制；若下载缓慢可改用镜像：
>
> ```bash
> ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js
> ```
>
> PowerShell：`$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"; node node_modules/electron/install.js`

指定 FFmpeg（Windows PowerShell）：

```powershell
$env:FFMPEG_PATH="D:\ffmpeg\bin\ffmpeg.exe"
npm run dev
```

启用 AI 转录（可选）：

```bash
npm run ai:setup
```

声音克隆与 Ollama 的安装步骤见 [docs/ai.md](docs/ai.md)。

### 打包与 FFmpeg 捆绑

```bash
# 将本机 ffmpeg/ffprobe 及 shared 版本 DLL 复制到 resources/bin/<platform>-<arch>/
npm run ffmpeg:prepare

# 构建 Windows 免安装目录（release/win-unpacked）
npm run package

# 构建 NSIS 安装包 + portable
npm run dist
```

> 网络较慢时可复用已安装的 Electron 并指定镜像，避免重复下载：
>
> ```bash
> ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
>   npx electron-builder --win --dir -c.electronDist=node_modules/electron/dist
> ```

`electron-builder` 通过 `extraResources` 把 `resources/bin` 复制到安装目录的 `resources/bin`，启动时优先使用捆绑二进制；若缺少 DLL 或启动失败会自动回退系统 PATH。安装包未签名，SmartScreen 可能提示“仍要运行”。

应用图标由 [resources/icon.svg](resources/icon.svg) 渲染生成 `resources/icon.png`（窗口图标）和 `resources/icon.ico`（Windows 安装包 / 便携版图标）；修改 SVG 后运行 `npm run icon:generate` 重新生成。

已验证 `--dir` 打包产物（`release/win-unpacked`）可启动，并确认使用 `resources/bin/win32-x64/ffmpeg.exe` 完成 QSV 硬件导出。

## 数据与格式

项目 JSON 示例：

```json
{
  "id": "…",
  "name": "产品演示",
  "version": 1,
  "settings": { "width": 1920, "height": 1080, "fps": 30, "quality": "balanced" },
  "media": [
    { "path": "E:\\media\\a.mp4", "duration": 12.4, "width": 1920, "height": 1080, "fps": 30, "hasAudio": true }
  ],
  "tracks": [
    {
      "id": "…",
      "kind": "video",
      "name": "视频轨道",
      "clips": [
        {
          "id": "…",
          "sourcePath": "E:\\media\\a.mp4",
          "sourceName": "a.mp4",
          "sourceDuration": 12.4,
          "inPoint": 1.0,
          "outPoint": 8.5,
          "start": 0
        }
      ]
    }
  ],
  "markers": [
    { "id": "…", "time": 3.2, "title": "产品介绍", "color": "#f5a524" }
  ]
}
```

- 片段时长为 `outPoint - inPoint`，在时间轴上的位置由 `start` 显式给出，因此允许空隙。
- 章节标记不参与视频时长计算，仅用于编辑器章节色条和可选元数据导出；进度条图层使用独立的可编辑分段表格（可从章节导入）。
- 新版本项目 JSON 还包含 `progressBar` 图层配置；旧项目加载时会自动补全默认值（默认关闭），不会影响既有剪辑。

导出 filter graph 示例（一段素材 + 空隙黑场 + 静音补轨）：

```text
[0:v]setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=4,trim=duration=4,setpts=PTS-STARTPTS,
     scale=w=1920:h=1080:force_original_aspect_ratio=decrease:force_divisible_by=2,
     pad=w=1920:h=1080:x=(ow-iw)/2:y=(oh-ih)/2:color=black,setsar=1,fps=30,format=yuv420p[v0];
[0:a]asetpts=PTS-STARTPTS,apad=whole_dur=4,atrim=duration=4,asetpts=PTS-STARTPTS,
     aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[a0];
color=c=black:s=1920x1080:r=30:d=2,format=yuv420p,setsar=1[v1];
anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=2,…[a1];
[v0][a0][v1][a1]concat=n=2:v=1:a=1[outv][outa]
```

## 自动更新

从 **v0.2.0** 开始，NSIS 安装版支持基于 `electron-updater` + GitHub Releases 的自动更新：

- 安装版启动 10 秒后自动检查一次，之后每 4 小时检查一次；状态栏版本号也可手动触发检查。
- 发现新版本后先展示版本号与更新说明，由用户点击“下载更新”；下载完成后可选择“重启并安装”，或退出时自动安装。
- 导出任务进行中会阻止安装，避免中断编码。
- 自动检查失败保持静默，手动检查失败会提示原因；更新日志位于 `%APPDATA%/VideoClip/logs/updater.log`。
- **便携版 `portable.exe` 不支持自动更新**，需要手动下载新版本。
- v0.1.0 是没有内置更新器的版本，已有 0.1.0 安装需要手动安装一次 v0.2.0，之后才能自动更新。
- 安装包未签名，自动更新可以工作，但 Windows 仍可能弹出 SmartScreen 提示；正式分发建议配置代码签名。

### 发布新版本

```bash
# 1. 更新版本号（会自动修改 package.json / package-lock.json）
npm version patch --no-git-tag-version

# 2. 提交并打 tag
git add -A
git commit -m "release: vX.Y.Z"
git tag vX.Y.Z
git push origin main --tags
```

推送 tag 后，GitHub Actions（[.github/workflows/release.yml](.github/workflows/release.yml)）会自动：

1. 在 Windows runner 上安装依赖并下载静态 FFmpeg；
2. 执行 `npm run build` 和 `electron-builder --win --publish never`；
3. 创建 GitHub Release，上传安装版、便携版、`latest.yml` 和 `.blockmap`。

更新器通过公开仓库的 `releases/latest/download/latest.yml` 检查版本，因此**仓库必须保持公开**；如果将来改回私有，需要改用带鉴权的通用更新源。本地也可执行 `npm run release`（需要 `GH_TOKEN`）直接发布。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Space` | 播放 / 暂停 |
| `S` | 在播放头处分割 |
| `Delete` | 删除选中片段（保留空隙） |
| `Shift + Delete` | 删除并合拢后续片段 |
| `← / →` | 逐帧后退 / 前进 |
| `Shift + ← / →` | 后退 / 前进 1 秒 |
| `Home / End` | 跳到时间轴开头 / 结尾 |
| `Ctrl + S` | 立即保存 |
| `Ctrl + Z` / `Ctrl + Shift + Z` | 撤销 / 重做 |
| `Ctrl + O` | 项目库 |
| `Ctrl + I` | 导入媒体 |
| `Ctrl + E` | 导出 |
| `Ctrl + Shift + B` | 打开进度条图层配置 |
| `Ctrl + Shift + A` | 打开 AI 剪辑面板 |

## 测试与验证

```bash
npm run typecheck   # 主进程 / 渲染进程 TypeScript 类型检查
npm test            # 90 个单元测试 + 4 个真实 FFmpeg 集成测试
npm run e2e         # 构建后启动真实 Electron 走完整流程
```

- **90 个单元测试**：时间轴分割 / 裁剪 / 移动 / 重叠消解 / 合拢删除、章节分段、时间码、项目 JSON 容错、波纹切割与源时间映射、填充词 / 转录空档检测、AI 建议校验、静音日志解析、进度条分段归一化 / 章节导入 / 几何 / FFmpeg 转义、旧项目分段迁移、导出参数与 FFMETADATA 转义。
- **4 个 FFmpeg 集成测试**：生成测试视频，真实执行导出的 `filter_complex`，用 ffprobe 校验编码、时长、空隙、无音轨补静音、章节元数据与帧数；验证 `silencedetect` 的真实输出；烧录进度条并采样导出帧，校验填充色/背景色与图标输入索引。
- **端到端测试**：Playwright 启动 Electron，导入素材 → AI 能力探测 / 静音 IPC → 播放（校验自定义协议）→ 分割 → 拖动裁剪 → 添加两个章节 → 配置进度条图层（从章节导入分段、测试添加/删除行）→ 导出 → 用 ffprobe 校验 H.264/AAC、分辨率、时长、MP4 章节标题，并采样导出画面确认进度条已烧录。
  - 测试窗口固定为 15×15 并位于屏幕左上角、不抢焦点；通过 CDP Emulation 提供 1440×900 的测试视口，因此不会遮挡或干扰桌面上的其他工作。
  - 会同时校验渲染进程未暴露 `require` / `process`，preload API 正常。

E2E 还会保存界面截图与导出结果截图到 `e2e/.tmp/artifacts/`。

## 已知限制与后续规划

- 单视频轨道；暂不支持转场、滤镜、多轨音频混音、字幕。
- 预览为顺序播放单 `<video>` 元素，跨源片段切换会有极短加载停顿；4K 素材建议后续加代理。
- Chromium 预览能力受限：MP4(H.264/AAC)、WebM、部分 MOV 可直接预览；MKV 或 ProRes 等编码可能只支持导出、无法预览。
- 无音频波形显示、无片段缩略图胶片带。
- 进度条渐变为单色自动加深，暂不支持多色段/多角度渐变；边框为单色描边；图标无 alpha 通道时会遮挡下方画面；详细限制见 [docs/progress-bar.md](docs/progress-bar.md)。
- AI 能力依赖本机环境：Whisper / CosyVoice 需要 Python，AI 建议需要 Ollama；应用内会显示检测结果和安装指引。
- 声音克隆使用官方 PyTorch 推理；CosyVoice 没有官方纯 ONNX 端到端导出，评估详见 [docs/ai.md](docs/ai.md)。
- 配音输出为独立 WAV；时间轴目前只有视频轨道，暂不支持把 TTS 音频直接混入导出。
- 安装包未签名；首次运行可能触发 SmartScreen。

## 许可证

见 [LICENSE](LICENSE)。
