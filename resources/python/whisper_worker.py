#!/usr/bin/env python3
"""faster-whisper 常驻子进程。

协议：stdin / stdout 行分隔 JSON。
  请求: {"id": "...", "method": "transcribe", "params": {...}}
  进度: {"id": "...", "type": "progress", "stage": "loading|transcribing", "percent": 12.5}
  结果: {"id": "...", "type": "result", "data": {...}}
  错误: {"id": "...", "type": "error", "error": "...", "log": "..."}
"""

import json
import sys
import traceback

_model = None
_model_key = None


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def load_model(name, device, compute_type):
    global _model, _model_key
    key = (name, device, compute_type)
    if _model is not None and _model_key == key:
        return _model

    from faster_whisper import WhisperModel

    _model = None
    _model_key = None
    _model = WhisperModel(name, device=device, compute_type=compute_type)
    _model_key = key
    return _model


def choose_device(requested):
    if requested and requested != "auto":
        return requested
    try:
        import ctranslate2

        if ctranslate2.get_cuda_device_count() > 0:
            return "cuda"
    except Exception:
        pass
    return "cpu"


def choose_compute(requested, device):
    if requested and requested != "auto":
        return requested
    return "float16" if device == "cuda" else "int8"


def transcribe(request_id, params):
    audio_path = params.get("audioPath")
    if not audio_path:
        raise ValueError("缺少 audioPath")
    model_name = params.get("model") or "small"
    language = params.get("language") or None
    if language in ("auto", ""):
        language = None
    device = choose_device(params.get("device"))
    compute_type = choose_compute(params.get("computeType"), device)

    emit(
        {
            "id": request_id,
            "type": "progress",
            "stage": "loading",
            "percent": 0,
            "message": f"加载模型 {model_name}（首次使用会自动下载，{device}/{compute_type}）",
        }
    )
    try:
        model = load_model(model_name, device, compute_type)
    except Exception as exc:  # noqa: BLE001
        # 检测到 CUDA 但 cuDNN / 驱动不匹配时，回退 CPU 而不是直接失败
        if device != "cuda":
            raise
        emit(
            {
                "id": request_id,
                "type": "progress",
                "stage": "loading",
                "percent": 0,
                "message": f"CUDA 加载失败，回退 CPU：{type(exc).__name__}",
            }
        )
        device = "cpu"
        compute_type = "int8"
        model = load_model(model_name, device, compute_type)

    emit(
        {
            "id": request_id,
            "type": "progress",
            "stage": "transcribing",
            "percent": 0,
            "message": "开始转录",
        }
    )
    segments_iter, info = model.transcribe(
        audio_path,
        language=language,
        word_timestamps=True,
        vad_filter=bool(params.get("vadFilter", True)),
        beam_size=5,
        condition_on_previous_text=False,
    )

    duration = float(getattr(info, "duration", 0) or 0)
    segments = []
    for segment in segments_iter:
        words = []
        for word in segment.words or []:
            words.append(
                {
                    "text": word.word,
                    "start": round(float(word.start), 3),
                    "end": round(float(word.end), 3),
                    "probability": (
                        round(float(word.probability), 4)
                        if getattr(word, "probability", None) is not None
                        else None
                    ),
                }
            )
        segments.append(
            {
                "start": round(float(segment.start), 3),
                "end": round(float(segment.end), 3),
                "text": (segment.text or "").strip(),
                "words": words,
            }
        )
        percent = min(99.0, (float(segment.end) / duration * 100.0) if duration > 0 else 0.0)
        emit(
            {
                "id": request_id,
                "type": "progress",
                "stage": "transcribing",
                "percent": percent,
                "message": f"已转录 {len(segments)} 段",
            }
        )

    if not segments:
        raise RuntimeError("未识别到语音内容（可能是纯音乐或静音素材）")

    if duration <= 0:
        duration = segments[-1]["end"]

    return {
        "language": getattr(info, "language", None) or "unknown",
        "languageProbability": getattr(info, "language_probability", None),
        "duration": round(duration, 3),
        "segments": segments,
    }


def handle(request):
    request_id = request.get("id")
    method = request.get("method")
    params = request.get("params") or {}
    if method == "ping":
        return {"pong": True}
    if method == "transcribe":
        return transcribe(request_id, params)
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
        except BaseException as exc:  # noqa: BLE001 - 错误必须回传给 Node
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
