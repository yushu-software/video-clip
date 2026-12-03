2. 本次实现目标：
   1. Whisper 转录 + 静音/填充词检测：接入 faster-whisper，实现“一键删除静音”和“按转录粗剪”。
   2. 声音克隆：评估 CosyVoice ONNX 可行性，落地 TTS 子进程接口。
   3. LLM 自动剪辑建议：Ollama 集成，AI 建议 → 用户确认 → 执行。
