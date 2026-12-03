# AI 能力：Whisper 转录、静音粗剪、CosyVoice 克隆与 Ollama 建议

本版本接入了三项 AI 辅助能力，全部通过 Electron 主进程调度，渲染进程不直接接触
Python、模型或本地 HTTP 服务：

| 能力 | 实现 | 依赖 | 无依赖时 |
| --- | --- | --- | --- |
| 一键删除静音 | FFmpeg `silencedetect` + 波纹切割 | 仅 FFmpeg | 直接可用 |
| 转录 / 按文本粗剪 | faster-whisper Python 子进程 | Python 3.9+、faster-whisper | 按钮置灰并给出安装命令 |
| 填充词检测 | 词级时间戳 + 保守规则 | 转录结果 | — |
| 声音克隆 | CosyVoice Python 子进程 | Python、PyTorch、CosyVoice 模型 | 面板提示安装步骤 |
| AI 剪辑建议 | Ollama 本地模型 | Ollama + 任意指令模型 | 自动回退规则引擎 |

## 快速配置

```bash
# 1. 转录依赖（faster-whisper）
npm run ai:setup

# 2. 声音克隆基础依赖（PyTorch，体积较大）
node scripts/setup-ai.mjs --tts

# 3. Ollama（独立安装）
#    https://ollama.com  安装后：
ollama serve
ollama pull qwen2.5:7b
```

Python 解释器查找顺序：

1. `VIDEOCLIP_PYTHON` / `PYTHON_PATH` 环境变量；
2. Windows：`py -3` → `python` → `python3`；
3. 其他平台：`python3` → `python`。

应用内点击「AI 剪辑」右上角的「重新检测」可刷新能力探测结果。探测脚本为
`resources/python/capabilities.py`，不会自动安装任何包。

## 一键删除静音

- 时间轴工具栏的「删静音」按钮：对时间轴上**所有含音频素材**执行检测，然后一次性
  波纹删除，可用 `Ctrl+Z` 整体撤销。
- 默认参数：噪声阈值 `-35 dB`、最短静音 `0.35 秒`、两端保留 `0.12 秒`。
- 「AI 剪辑 → 转录粗剪」底部可调整参数并预览效果。
- 实现：FFmpeg `silencedetect` 解析 stderr 的 `silence_start` / `silence_end`，
  按余量收缩区间后映射回时间轴；章节标记会随删除整体前移，落在删除区间的标记吸附到切口。

静音检测不依赖 Whisper 或 Python，是低配机器上最稳的自动粗剪方式。

## Whisper 转录与按文本粗剪

流程：

1. 选择项目内**含音频**的素材与模型（默认 `small`）；
2. 主进程用 FFmpeg 提取 16 kHz 单声道 WAV；
3. `whisper_worker.py` 常驻进程加载 faster-whisper，输出词级时间戳；
4. 结果按「路径 + 文件大小 + mtime + 模型 + 语言」缓存到
   `%APPDATA%/VideoClip/cache/ai/transcripts/`。

转录完成后可以：

- 勾选句子 →「删除所选」：做波纹删除；
- 「删除填充词」：基于词级时间戳删除「嗯 / 呃 / 额 / 就是说 / 怎么说呢」等保守词表；
- 「设为章节」：把所选段落起点转换为时间轴位置并创建章节；
- 点击句子：把播放头定位到该句在时间轴上的位置。

GPU：worker 通过 `ctranslate2.get_cuda_device_count()` 自动选择
`cuda/float16` 或 `cpu/int8`。CUDA 需要 CUDA 12.x + cuDNN 8.x；CPU 的
`int8` 模式在所有平台可用，只是较慢。

## 声音克隆：CosyVoice ONNX 可行性评估

### 结论

**官方 CosyVoice 2 没有「纯 ONNX 端到端」导出。** 官方 `cosyvoice/bin/export_onnx.py`
只导出 flow decoder estimator（`flow.decoder.estimator.fp32.onnx`，opset 18），
另外 `campplus.onnx`（说话人嵌入）与 `speech_tokenizer_v2.onnx` 本身是 ONNX；
但 **Qwen2 文本 LLM 仍运行在 PyTorch**。因此即使加载全部 ONNX 组件，整体推理
依然依赖 PyTorch，纯 ONNX 部署无法省掉 PyTorch。

社区存在把三个 ONNX 文件打包的镜像（Hugging Face 上的 CosyVoice2-0.5B 变体）
以及第三方 JIT/ONNX/TensorRT 导出工具，但都不是官方端到端方案，接口与版本
稳定性无法保证。

### Windows 上的实际选择

| 方案 | 可行性 | 说明 |
| --- | --- | --- |
| PyTorch CPU（本项目） | ✅ 推荐 | `load_jit=False, load_trt=False, load_vllm=False, fp16=False`；无需 WSL2 |
| PyTorch CUDA | ✅ | 需匹配的 CUDA/cuDNN 与显存；首次加载较慢 |
| ONNX Runtime（部分组件） | ⚠️ 仅组件 | 官方只覆盖 flow / speaker / tokenizer；LLM 仍是 PyTorch |
| onnxruntime-directml | ⚠️ | 可给 ONNX 组件提供 AMD/Intel 加速，但无法覆盖 LLM |
| WSL2 + TensorRT | ✅ 但门槛高 | 不作为默认路径 |

因此本项目的落地方式是：

- 保留 **provider 无关的 Python 子进程接口**：`synthesize` 请求携带文本、参考 WAV、
  参考文本、模型目录与输出路径；
- 当前 provider 为 `cosyvoice`（优先 `CosyVoice2`，自动回退 `CosyVoice` v1）；
- 能力面板单独报告 `onnxruntime` 版本，未来官方提供端到端 ONNX 时可在 worker 内
  增加一个新 provider，Node / IPC / UI 不需要改协议。

### 安装 CosyVoice

```bash
git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git
cd CosyVoice
pip install -r requirements.txt
# 下载 CosyVoice2-0.5B（ModelScope / Hugging Face）
```

然后在应用内「声音克隆」填写模型目录，或设置环境变量：

```powershell
$env:COSYVOICE_MODEL_DIR="D:\models\CosyVoice2-0.5B"
```

参考音频要求：3–30 秒、单人、清晰、与参考文本严格一致（只取前 30 秒）。零样本克隆
需要参考文本，应用内可用 Whisper 自动识别参考音频前 30 秒并填入。

生成的配音保存为独立 WAV（缓存目录 `cache/ai/tts/`），可试听/另存。当前时间轴只支持
视频轨道，尚未把 TTS 音频直接混入项目；可先用外部工具混音，或等待后续音频轨版本。

## Ollama AI 建议

- 主进程调用 `POST /api/tags` 获取模型列表，`POST /api/chat` 生成结构化 JSON；
- 提示词要求模型只返回：
  `{"suggestions":[{"type":"delete","start":12.3,"end":14.1,"reason":"填充词"},{"type":"chapter","time":45.0,"title":"产品介绍"}]}`
- 返回结果在共享层做严格校验（时间范围、最短 0.15 秒、去重、上限 200 条）；
- UI 逐条展示，默认全选，**用户点击「应用选中建议」后才修改时间轴**；
- Ollama 不可用或返回异常时，自动回退到规则引擎（填充词 + 长转录空档），并显示原因；
- AI 不会直接生成 FFmpeg 命令，所有修改仍通过时间轴模型完成。

模型推荐：`qwen2.5:7b`（中文、结构化输出稳定）。更小的模型可能返回无效时间戳，
会被校验层丢弃。

## 数据与目录

```
%APPDATA%/VideoClip/
  ai/settings.json        # Ollama 地址/模型、Whisper 默认参数、静音参数
  ai/voices.json          # 声音克隆音色档案
  cache/ai/transcripts/   # 转录缓存
  cache/ai/tts/           # 生成的配音 WAV
  logs/                   # 导出日志（既有）
```

Python worker 脚本随应用打包在 `resources/python/`，模型不随安装包分发。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| 未找到 Python | 安装 Python 3.9+，或设置 `VIDEOCLIP_PYTHON` |
| faster-whisper 安装失败 | 升级 pip；Windows 需要可用的 C++ 运行库 |
| 转录很慢 | 换 `small` / `base` 模型；GPU 环境确认 CUDA/cuDNN 匹配 |
| CosyVoice 加载失败 | 检查模型目录是否包含 `cosyvoice2.yaml`；查看 worker 返回的 traceback |
| 声音不像 | 参考音频换成 3–30 秒、无噪声、与文本严格一致的片段 |
| Ollama 未连接 | `ollama serve` 是否运行；地址是否是 `http://127.0.0.1:11434` |
| 建议时间戳全被丢弃 | 换更大的模型；转录语言是否与模型一致 |

## 参考

- [CosyVoice 官方仓库](https://github.com/FunAudioLLM/CosyVoice) 与
  [`export_onnx.py`](https://huggingface.co/kevinwang676/CosyVoice2/blob/main/cosyvoice/bin/export_onnx.py)
- [预导出的 CosyVoice2 ONNX 文件（社区镜像）](https://onnx.bimant.com/models/mindlogicinc/CosyVoice2-v1.0)
- [CosyVoice2 Windows 本地部署步骤](https://sunkaiyuan.blog.csdn.net/article/details/146533536)
- [CosyVoice 零样本克隆流程](https://deepwiki.com/FunAudioLLM/CosyVoice/5.1.2-zero-shot-voice-cloning)

## 相关代码

```
src/shared/cut.ts          波纹切割 / 源时间映射 / 章节重映射（纯函数）
src/shared/ai.ts           类型、填充词、规则建议、Ollama 结果校验（纯函数）
src/shared/silence.ts      silencedetect 输出解析（纯函数）
src/main/ai/               Python 桥、能力探测、转录、静音、TTS、Ollama、设置
resources/python/          capabilities / whisper_worker / tts_worker
src/renderer/src/components/AiDialog.tsx
```
