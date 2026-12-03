#!/usr/bin/env python3
"""CosyVoice 零样本声音克隆常驻子进程。

协议与 whisper_worker.py 相同：stdin / stdout 行分隔 JSON。

说明：官方 CosyVoice 只提供局部的 ONNX 导出（campplus / speech tokenizer /
flow estimator），LLM 仍为 PyTorch。Windows 上推荐 PyTorch CPU
（load_jit=False, load_trt=False）；ONNX 评估见 docs/ai.md。
"""

import contextlib
import importlib.util
import json
import os
import sys
import traceback
import wave

STDERR = sys.stderr

_cosyvoice = None
_cosyvoice_key = None


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def quiet():
    return contextlib.redirect_stdout(STDERR)


def load_cosyvoice(model_dir):
    global _cosyvoice, _cosyvoice_key
    if _cosyvoice is not None and _cosyvoice_key == model_dir:
        return _cosyvoice
    if not os.path.isdir(model_dir):
        raise FileNotFoundError(f"CosyVoice 模型目录不存在: {model_dir}")

    errors = []
    with quiet():
        try:
            from cosyvoice.cli.cosyvoice import CosyVoice2

            try:
                model = CosyVoice2(
                    model_dir,
                    load_jit=False,
                    load_trt=False,
                    load_vllm=False,
                    fp16=False,
                )
            except TypeError:
                model = CosyVoice2(model_dir, load_jit=False, load_trt=False, fp16=False)
            _cosyvoice = model
            _cosyvoice_key = model_dir
            return model
        except BaseException as exc:  # noqa: BLE001
            errors.append(f"CosyVoice2: {type(exc).__name__}: {exc}")

        try:
            from cosyvoice.cli.cosyvoice import CosyVoice

            try:
                model = CosyVoice(model_dir, load_jit=False, load_trt=False, fp16=False)
            except TypeError:
                model = CosyVoice(model_dir, load_jit=False, load_trt=False)
            _cosyvoice = model
            _cosyvoice_key = model_dir
            return model
        except BaseException as exc:  # noqa: BLE001
            errors.append(f"CosyVoice: {type(exc).__name__}: {exc}")

    raise RuntimeError(
        "无法加载 CosyVoice 模型。请确认已安装 cosyvoice 且模型目录正确。"
        + " | ".join(errors)[:3000]
    )


def load_prompt_wav(path):
    import numpy as np
    import torch

    with wave.open(path, "rb") as reader:
        channels = reader.getnchannels()
        rate = reader.getframerate()
        frames = reader.readframes(reader.getnframes())
    if rate != 16000 or channels != 1:
        raise ValueError(f"参考音频必须是 16kHz 单声道 WAV（当前 {rate}Hz/{channels}ch）")
    samples = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    return torch.from_numpy(samples).unsqueeze(0)


def split_text(text, max_len=120):
    chunks = []
    current = ""
    for char in text:
        current += char
        if char in "。！？!?；;，,、\n" or len(current) >= max_len:
            if current.strip():
                chunks.append(current.strip())
            current = ""
    if current.strip():
        chunks.append(current.strip())
    return chunks


def synthesize(request_id, params):
    import numpy as np
    import torch

    text = (params.get("text") or "").strip()
    prompt_text = (params.get("promptText") or "").strip()
    prompt_path = params.get("promptWav")
    model_dir = params.get("modelDir")
    output_path = params.get("outputPath")
    if not text:
        raise ValueError("合成文字为空")
    if not prompt_text:
        raise ValueError("参考文本为空")
    if not prompt_path or not os.path.isfile(prompt_path):
        raise ValueError("参考音频不存在")
    if not model_dir:
        raise ValueError("缺少 CosyVoice 模型目录")
    if not output_path:
        raise ValueError("缺少输出路径")

    emit(
        {
            "id": request_id,
            "type": "progress",
            "stage": "loading",
            "percent": 0,
            "message": "加载 CosyVoice 模型（首次较慢）",
        }
    )
    model = load_cosyvoice(model_dir)
    prompt = load_prompt_wav(prompt_path)
    sample_rate = int(getattr(model, "sample_rate", 24000) or 24000)

    chunks = split_text(text)
    if not chunks:
        raise ValueError("合成文字为空")

    parts = []
    for index, chunk in enumerate(chunks):
        with quiet():
            outputs = list(
                model.inference_zero_shot(chunk, prompt_text, prompt, stream=False)
            )
        for output in outputs:
            speech = output.get("tts_speech") if isinstance(output, dict) else None
            if speech is not None:
                parts.append(speech)
        emit(
            {
                "id": request_id,
                "type": "progress",
                "stage": "synthesizing",
                "percent": (index + 1) / len(chunks) * 100.0,
                "message": f"合成 {index + 1}/{len(chunks)}",
            }
        )

    if not parts:
        raise RuntimeError("CosyVoice 未返回音频数据")
    audio = torch.cat(parts, dim=-1) if len(parts) > 1 else parts[0]
    audio = audio.detach().cpu().float().reshape(-1).numpy()
    pcm = np.clip(audio, -1.0, 1.0)
    pcm = (pcm * 32767.0).astype(np.int16)

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    with wave.open(output_path, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(sample_rate)
        writer.writeframes(pcm.tobytes())

    duration = len(pcm) / float(sample_rate)
    return {
        "path": output_path,
        "sampleRate": sample_rate,
        "durationSec": round(duration, 3),
        "chunks": len(chunks),
    }


def handle(request):
    method = request.get("method")
    params = request.get("params") or {}
    if method == "ping":
        return {"pong": True}
    if method == "status":
        return {
            "provider": "cosyvoice",
            "onnxruntime": importlib.util.find_spec("onnxruntime") is not None,
        }
    if method == "synthesize":
        return synthesize(request.get("id"), params)
    raise ValueError(f"未知方法: {method}")


def main():
    emit({"type": "ready", "data": {"python": sys.version.split()[0]}})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        request = None
        try:
            request = json.loads(line)
            data = handle(request)
            emit({"id": request.get("id"), "type": "result", "data": data})
        except BaseException as exc:  # noqa: BLE001
            request_id = request.get("id") if isinstance(request, dict) else None
            emit(
                {
                    "id": request_id,
                    "type": "error",
                    "error": f"{type(exc).__name__}: {exc}",
                    "log": traceback.format_exc()[-4000:],
                }
            )


if __name__ == "__main__":
    main()
