1. Electron + FFmpeg + React 实现通用桌面剪辑软件
   - Electron 主进程：负责窗口管理、文件系统访问、调用本地 FFmpeg 二进制。
   - React 渲染进程：负责剪辑界面、时间轴、预览播放器 UI。
2. 本次实现目标：
   1. 基础剪辑 + FFmpeg 导出：时间轴、预览、切分/裁剪、导出 H.264。验证 FFmpeg sidecar 调度稳定性。
   2. 章节进度条：数据模型 + UI 叠加层，工作量最小，立即提升编辑体验。
