#!/usr/bin/env python3
"""VideoClip AI 依赖探测脚本。

输出一行哨兵 + JSON，避免第三方库的日志污染 stdout。
所有字符串使用 ensure_ascii，规避 Windows 控制台编码问题。
"""

import contextlib
import importlib
import io
import json
import sys

SENTINEL = "__VIDEOCLIP_CAPABILITIES__"


def probe_package(name):
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            module = importlib.import_module(name)
        version = (
            getattr(module, "__version__", None)
            or getattr(module, "version", None)
            or "installed"
        )
        return {"version": str(version)[:120], "error": None}
    except BaseException as exc:  # noqa: BLE001 - 依赖缺失不应让探测崩溃
        return {"version": None, "error": f"{type(exc).__name__}: {exc}"[:500]}


def probe_torch():
    info = probe_package("torch")
    cuda = False
    if info["version"]:
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                import torch

                cuda = bool(torch.cuda.is_available())
        except BaseException:
            cuda = False
    return {"version": info["version"], "cuda": cuda, "error": info["error"]}


def main():
    result = {
        "python": sys.version.split()[0],
        "faster_whisper": probe_package("faster_whisper"),
        "cosyvoice": probe_package("cosyvoice"),
        "torch": probe_torch(),
        "onnxruntime": probe_package("onnxruntime"),
    }
    sys.stdout.write(SENTINEL + json.dumps(result, ensure_ascii=True) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
