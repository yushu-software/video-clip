# VideoClip AI 子进程

本目录包含主进程调用的 Python worker：

| 文件 | 作用 | 依赖 |
| --- | --- | --- |
| `capabilities.py` | 一次性探测 Python / faster-whisper / CosyVoice / ONNX Runtime | 无（缺失的包会报告 error） |
| `whisper_worker.py` | faster-whisper 常驻转录进程 | `faster-whisper` |
| `tts_worker.py` | CosyVoice 零样本声音克隆进程 | `cosyvoice` + PyTorch |

协议统一为 **stdin / stdout 行分隔 JSON**：

```json
{"id":"req-1","method":"transcribe","params":{...}}
{"id":"req-1","type":"progress","stage":"transcribing","percent":42.5}
{"id":"req-1","type":"result","data":{...}}
{"id":"req-1","type":"error","error":"...","log":"traceback..."}
```

进程启动后先输出 `{"type":"ready"}`。Node 端见 `src/main/ai/python.ts`。

## 安装

```bash
# 只安装转录依赖
node scripts/setup-ai.mjs

# 额外安装声音克隆基础依赖（PyTorch 较大）
node scripts/setup-ai.mjs --tts
```

> Python 需 3.9+。可用 `VIDEOCLIP_PYTHON` 或 `PYTHON_PATH` 指定解释器。
> 打包版通过 `extraResources` 将本目录复制到 `resources/python`。

## faster-whisper

首次转录会自动下载模型（small ≈ 500 MB）。可通过 `HF_HOME` 指定缓存目录。
CUDA 可用时 worker 自动使用 `cuda/float16`，否则回退 `cpu/int8`。
