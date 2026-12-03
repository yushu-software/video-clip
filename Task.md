1. 架构总览
   本架构采用四层分离模型，将 UI 交互、系统调度、媒体处理和 AI 推理隔离在独立进程中，避免单一进程内存膨胀或阻塞导致编辑器卡死。

text
┌─────────────────────────────────────────────────────────────┐
│ Renderer Process (React) │
│ ├── 时间轴 UI / 预览播放器 / 属性面板 / 章节标记叠加层 │
│ ├── 状态管理（Zustand / Redux） │
│ └── contextBridge 暴露的受限 API（window.api.\*） │
└──────────────────────────┬──────────────────────────────────┘
│ IPC (typed invoke / event)
┌──────────────────────────▼──────────────────────────────────┐
│ Main Process (Electron / Node.js) │
│ ├── 窗口与菜单管理、文件对话框 │
│ ├── FFmpeg Sidecar 调度器（spawn / 任务队列 / 进度回调） │
│ ├── Python 子进程管理（Whisper / TTS） │
│ ├── LLM 调用层（Ollama 本地 / 可选云端 API） │
│ └── 项目持久化（JSON → SQLite 演进路径） │
└──────────────┬────────────────────────────┬─────────────────┘
│ │
┌──────────────▼──────────────┐ ┌──────────▼─────────────────┐
│ FFmpeg Sidecar (native) │ │ Python 子进程 (AI) │
│ ├── 解码 / 代理生成 │ │ ├── Faster-Whisper 转录 │
│ ├── 导出编码（NVENC/QSV/ │ │ ├── CosyVoice TTS 克隆 │
│ │ libx264 回退） │ │ └── 输出 JSON / WAV │
│ └── 流式管道（stdin/stdout）│ └────────────────────────────┘
└─────────────────────────────┘
关键设计决策：Electron 而非 Tauri。在 Windows 平台上，Electron 打包了 Chromium，不依赖系统 WebView2 的版本碎片，媒体处理场景下 WebCodecs 和 Canvas 渲染行为一致，且 @ffmpeg/ffmpeg、electron-builder 等生态成熟，对纯前端团队维护成本最低。包体积（100–300MB）在桌面剪辑工具的可接受范围内。

2. 进程职责与通信
   2.1 Renderer（React）
   职责：所有用户可见的 UI、时间轴交互、预览合成、章节标记渲染。

时间轴状态：采用不可变数据结构存储轨道、片段、标记。每次编辑产生新版本，通过 contextBridge 发送到主进程持久化。

预览渲染：使用 WebCodecs 解码 → Canvas 2D / WebGL 合成 → 显示。Electron 的 Chromium 对 WebCodecs 硬件解码支持完整，H.264/HEVC 可走 GPU 加速。

章节进度条：时间轴标尺上叠加标记旗标，播放器进度条下方显示章节分段。标记数据与项目状态同源，不参与视频时长计算。

安全边界：不直接暴露 ipcRenderer 或 Node API。preload.ts 仅导出白名单方法，例如：

typescript
window.api.ffmpeg.startExport(projectSnapshot) // 返回 jobId
window.api.ai.transcribe(audioPath) // 返回 Promise<Transcript>
window.api.project.save(snapshot)
2.2 Main Process（Node.js）
职责：系统级操作、子进程编排、任务队列、LLM 调用。

FFmpeg Sidecar 调度：维护一个有界并发任务队列（导出单任务串行，转码/代理最多 2–4 并发）。每个任务 spawn 一个独立的 ffmpeg.exe 进程，通过 stdout 解析进度，完成后回调 renderer。

FFmpeg 二进制分发：Windows 安装包内捆绑 ffmpeg.exe（带 libx264、NVENC、QSV 支持）。无需用户系统预装 FFmpeg，降低使用门槛。构建时从 BtbN/FFmpeg-Builds 拉取 win64-gpl 版本，随 extraResources 打包。

Python 子进程管理：TTS 和 Whisper 各一个独立进程池。首次调用时启动，空闲超时后退出。通过 stdin/stdout 交换 JSON 消息（非 HTTP，减少端口冲突和防火墙问题）。

LLM 调用：优先调用本地 Ollama（http://localhost:11434）做自动剪辑的语义分析。Ollama 在 Windows 上安装简单，支持 NVIDIA/AMD/CPU 推理。如果用户未安装，UI 提示并可回退到规则引擎（静音检测、固定时长切分）。

2.3 数据流示例：导出
text
User 点击导出
→ Renderer 序列化项目快照（轨道、片段、标记、效果参数）
→ IPC: window.api.ffmpeg.startExport(snapshot)
→ Main 生成 FFmpeg filter_complex 脚本 + 输入列表
→ spawn: ffmpeg -i input1 -i input2 -filter_complex "..." -c:v h264_nvenc -c:a aac out.mp4
→ stdout 解析 progress=00:01:23.45
→ IPC event: window.api.onExportProgress(jobId, percent)
→ 完成 → 回调 → Renderer 显示“导出完成”+ 打开文件夹按钮 3. 核心模块详述
3.1 媒体处理层（FFmpeg Sidecar）
功能 实现方式 Windows 注意事项
解码/代理 ffmpeg -i src -vf scale=640:-2 -c:v libx264 -preset ultrafast proxy.mp4 后台生成低分辨率代理，时间轴拖拽用代理，导出用原片
导出编码 探测硬件编码器：h264_nvenc → h264_qsv → h264_amf → libx264 首次运行时执行 1 帧试编码，缓存能力结果
音频处理 -af loudnorm / -af volume 声音克隆输出的 WAV 先经响度标准化再混入
流式管道 导出时使用 stdin 管道传入原始帧（可选，复杂转场场景） 简单剪辑用 filter_complex 即可，复杂合成再考虑帧管道
依赖分发：ffmpeg.exe 放在 resources/bin/win32-x64/，构建时通过 extraResources 复制到安装目录。启动时校验文件存在性，缺失则提示重新安装。

3.2 AI 推理层（Python 子进程）
声音克隆：CosyVoice 2/3 官方无 Windows 原生支持，GPU 相关包（DeepSpeed、TensorRT）仅 Linux。Windows 上可行的方案是 WSL2，但这对终端用户要求过高。

替代方案：使用 ONNX Runtime 的 Windows GPU 版本加载 CosyVoice 的 ONNX 导出模型，或者选择对 Windows 更友好的 TTS 引擎（如 Chatterbox 的 ONNX 版本）。如果坚持 CosyVoice，架构上保留 Python 子进程接口，内部实现可以用 WSL2 桥接，但需要在安装引导中明确说明。

Whisper 转录：faster-whisper 在 Windows 上可用，device="cuda" 需 CUDA 12.x 和 cuDNN 8.x。CPU 模式（compute_type="int8"）可用但速度较慢。建议在设置中检测 GPU，自动选择 cuda/float16 或 cpu/int8。

3.3 章节进度条（纯前端）
数据模型：

typescript
interface ChapterMarker {
id: string;
time: number; // 秒
title: string;
color: string;
}
持久化在项目 JSON 的 markers 数组中。渲染层在时间轴标尺上绘制紧凑旗标，播放器进度条下方绘制分段色条。导出时可选：是否将章节信息写入 MP4 元数据（-metadata:s:v 或 chapter track）。

3.4 AI 自动剪辑（Main Process + Ollama）
流程：

Whisper 转录 → 词级时间戳 JSON。

Main 将转录文本 + 时间戳 + 可选的项目摘要发送给 Ollama（默认 qwen2.5:7b 或 deepseek-r1:7b）。

LLM 返回结构化 JSON：{ suggestions: [{ type: "delete", start: 12.3, end: 14.1, reason: "填充词" }, { type: "chapter", time: 45.0, title: "产品介绍" }] }。

Renderer 将这些建议渲染为可确认的预览标记，用户点击“应用”后才修改时间轴。

实际媒体操作仍由 FFmpeg 调度器执行，AI 不直接写 FFmpeg 命令。

4. 项目持久化
   阶段一（MVP）：JSON 文件存储在 %APPDATA%/视频剪辑/项目/<id>.json。包含：

tracks: 视频/音频轨道数组

clips: 片段（源路径、入出点、变换参数）

markers: 章节/标记

settings: 分辨率、帧率、导出预设

阶段二（项目复杂后）：迁移到 SQLite。片段和标记用表存储，媒体文件路径仍指向文件系统。迁移时机：当单个项目片段数超过 ~500 或 JSON 文件超过 ~5MB 时触发。

媒体文件管理：导入的素材不复制到项目目录，仅记录绝对路径。代理文件存在 %APPDATA%/视频剪辑/cache/<hash>/，可随时清除重建。

5. 构建与分发（Windows）
   环节 方案
   打包工具 electron-builder，target 为 NSIS 安装包 + portable exe
   FFmpeg 捆绑 BtbN win64-gpl shared 版本，仅提取 ffmpeg.exe 及必要 DLL
   Python 环境 不捆绑完整 Python。Whisper 和 TTS 的 ONNX 推理使用 onnxruntime-node 或独立的 python-embed 最小分发。如果必须 Python，用 python-embed + 预装依赖打包，体积约 150–200MB
   代码签名 可选（未签名时 SmartScreen 会拦截，需用户点击“仍要运行”）
   自动更新 electron-updater + GitHub Releases
   安装包预估体积：Electron 基础 ~120MB + FFmpeg ~80MB + ONNX 模型（Whisper small ~500MB，TTS ~300MB）≈ 1GB 左右。这是本地 AI 能力的必要代价。如果模型按需下载，安装包可控制在 ~300MB。

6. 关键风险与应对
   风险 影响 应对
   CosyVoice 无官方 Windows 支持 声音克隆功能可能无法在纯 Windows 环境运行 优先评估 ONNX 导出方案；备用 Chatterbox ONNX；UI 中明确标注“需要 WSL2”的替代路径
   4K 长视频预览卡顿 编辑体验下降 强制生成 640p 代理，时间轴默认走代理；导出前提示用户预览为代理画质
   Ollama 用户安装率低 AI 自动剪辑不可用 内置规则引擎兜底（静音切除、固定时长分章）；首次使用 AI 功能时引导下载 Ollama
   FFmpeg 硬件编码器兼容性 导出失败或画质异常 启动探测 + 回退链：NVENC → QSV → AMF → libx264；设置中允许手动强制软件编码
7. 实施优先级

Whisper 转录 + 静音/填充词检测（第 3–4 月）：接入 faster-whisper，实现“一键删除静音”和“按转录粗剪”。

声音克隆（第 4–5 月）：评估 CosyVoice ONNX 可行性，落地 TTS 子进程接口。

LLM 自动剪辑建议（第 5–6 月）：Ollama 集成，AI 建议 → 用户确认 → 执行。
