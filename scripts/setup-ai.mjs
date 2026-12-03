#!/usr/bin/env node
/**
 * 安装 VideoClip 的 Python AI 依赖。
 *
 *   node scripts/setup-ai.mjs        # faster-whisper（转录）
 *   node scripts/setup-ai.mjs --tts  # 额外安装 torch / torchaudio / numpy
 *
 * CosyVoice 本体需手动克隆官方仓库；脚本会给出指引。
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const withTts = process.argv.includes('--tts')
const python = process.env.VIDEOCLIP_PYTHON || process.env.PYTHON_PATH || 'python'

function run(args, label) {
  console.log(`\n[ai-setup] ${label}`)
  console.log(`$ ${python} ${args.join(' ')}`)
  execFileSync(python, args, { stdio: 'inherit', cwd: root })
}

try {
  run(['--version'], '检查 Python')
  run(['-m', 'pip', 'install', '--upgrade', 'pip'], '升级 pip')
  run(
    ['-m', 'pip', 'install', '-r', path.join('resources', 'python', 'requirements-whisper.txt')],
    '安装 faster-whisper'
  )
  if (withTts) {
    run(
      ['-m', 'pip', 'install', '-r', path.join('resources', 'python', 'requirements-tts.txt')],
      '安装 PyTorch / numpy'
    )
    console.log(`
[ai-setup] CosyVoice 本体还需要：
  1. git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git
  2. cd CosyVoice && pip install -r requirements.txt
  3. 下载 CosyVoice2-0.5B 模型（modelscope / huggingface）
  4. 启动应用后，在「AI 剪辑 → 声音克隆」中填写模型目录，
     或设置环境变量 COSYVOICE_MODEL_DIR
详细说明见 docs/ai.md。
`)
  } else {
    console.log('\n[ai-setup] 完成。声音克隆依赖可追加 --tts 安装。')
  }
} catch (error) {
  console.error(`\n[ai-setup] 安装失败：${error instanceof Error ? error.message : error}`)
  console.error('请确认 Python 3.9+ 可用，或设置 VIDEOCLIP_PYTHON 指向 python.exe。')
  process.exit(1)
}
