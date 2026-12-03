import { describe, expect, it } from 'vitest'
import {
  buildRuleSuggestions,
  findFillerHits,
  findFillerRanges,
  findTranscriptGaps,
  formatTranscriptForPrompt,
  normalizeAiSettings,
  normalizeSilenceSettings,
  normalizeSuggestions,
  normalizeTranscript,
  type Transcript
} from '../src/shared/ai'

function transcript(): Transcript {
  const words = (items: [string, number, number][]) =>
    items.map(([text, start, end]) => ({ text, start, end, probability: 0.9 }))
  return {
    mediaPath: 'C:/media/a.mp4',
    mediaName: 'a.mp4',
    language: 'zh',
    languageProbability: 0.98,
    duration: 30,
    model: 'small',
    engine: 'faster-whisper',
    createdAt: '2026-01-01T00:00:00.000Z',
    segments: [
      {
        id: 's1',
        start: 0,
        end: 2,
        text: '大家好',
        words: words([
          ['大家', 0, 1],
          ['好', 1, 2]
        ])
      },
      {
        id: 's2',
        start: 2.1,
        end: 4,
        text: '嗯',
        words: words([['嗯', 2.1, 2.4]])
      },
      {
        id: 's3',
        start: 5,
        end: 8,
        text: '就是说我们开始吧',
        words: words([
          ['就是说', 5, 5.8],
          ['我们', 5.9, 6.4],
          ['开始', 6.5, 7],
          ['吧', 7.1, 7.4]
        ])
      },
      {
        id: 's4',
        start: 12,
        end: 30,
        text: '第二段内容',
        words: []
      }
    ]
  }
}

describe('normalizeTranscript', () => {
  it('keeps valid segments and words, dropping invalid ones', () => {
    const result = normalizeTranscript({
      mediaPath: 'C:/a.mp4',
      duration: 10,
      language: 'zh',
      segments: [
        {
          start: 0,
          end: 2,
          text: '你好',
          words: [
            { text: '你', start: 0.5, end: 0.2, probability: 2 },
            { text: '', start: 0, end: 0.5 },
            { text: '好', start: 0.5, end: 1, probability: 0.5 }
          ]
        },
        { start: 5, end: 4, text: '无效' },
        { start: 3, end: 4, text: '  ' }
      ]
    })
    expect(result).not.toBeNull()
    expect(result!.segments).toHaveLength(1)
    expect(result!.segments[0].text).toBe('你好')
    expect(result!.segments[0].words).toHaveLength(1)
    expect(result!.segments[0].words[0]).toMatchObject({ text: '好', start: 0.5, end: 1 })
    expect(result!.mediaName).toBe('a.mp4')
  })

  it('rejects transcripts without usable segments', () => {
    expect(normalizeTranscript({ mediaPath: 'a.mp4', duration: 4, segments: [] })).toBeNull()
    expect(normalizeTranscript(null)).toBeNull()
    expect(normalizeTranscript({ mediaPath: 'a.mp4', duration: 0, segments: [] })).toBeNull()
  })
})

describe('fillers', () => {
  it('detects filler words and multi-token phrases with padding', () => {
    const hits = findFillerHits(transcript(), 0.05)
    expect(hits.map((hit) => hit.text)).toEqual(['嗯', '就是说'])
    expect(hits[0].start).toBeCloseTo(2.05, 5)
    expect(hits[1].end).toBeCloseTo(5.85, 5)
  })

  it('detects filler phrases split across multiple tokens', () => {
    const t = transcript()
    t.segments = [
      {
        id: 's',
        start: 0,
        end: 2,
        text: '就是说我们开始',
        words: [
          { text: '就是', start: 0, end: 0.4, probability: 1 },
          { text: '说', start: 0.4, end: 0.7, probability: 1 },
          { text: '我们', start: 0.8, end: 1.2, probability: 1 }
        ]
      }
    ]
    const hits = findFillerHits(t, 0)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ text: '就是说', start: 0, end: 0.7 })
  })

  it('merges adjacent filler ranges', () => {
    const t = transcript()
    t.segments = [
      {
        id: 's',
        start: 0,
        end: 1,
        text: '嗯呃',
        words: [
          { text: '嗯', start: 0, end: 0.2, probability: 1 },
          { text: '呃', start: 0.22, end: 0.4, probability: 1 }
        ]
      }
    ]
    const ranges = findFillerRanges(t, 0.05)
    expect(ranges).toHaveLength(1)
    expect(ranges[0].start).toBe(0)
    expect(ranges[0].end).toBeCloseTo(0.45, 5)
  })

  it('deletes segments that consist only of fillers when no word timestamps exist', () => {
    const t = transcript()
    t.segments = [
      {
        id: 's',
        start: 1,
        end: 2,
        text: '嗯。',
        words: []
      }
    ]
    expect(findFillerHits(t)).toEqual([{ start: 0.97, end: 2.03, text: '嗯。' }])
  })

  it('finds long gaps between transcript segments', () => {
    const gaps = findTranscriptGaps(transcript(), 3, 0.2)
    expect(gaps).toEqual([{ start: 8.2, end: 11.8 }])
  })

  it('builds rule suggestions from fillers and gaps', () => {
    const suggestions = buildRuleSuggestions(transcript())
    expect(suggestions.some((s) => s.type === 'delete' && s.reason.includes('填充词'))).toBe(true)
    expect(suggestions.some((s) => s.type === 'delete' && s.reason.includes('转录空档'))).toBe(true)
    expect(suggestions.every((s) => s.source === 'rules')).toBe(true)
  })
})

describe('normalizeSuggestions', () => {
  it('accepts arrays or { suggestions }, clamps times and dedupes', () => {
    const result = normalizeSuggestions(
      {
        suggestions: [
          { type: 'delete', start: -2, end: 3, reason: '  填充词  ' },
          { type: 'delete', start: -2, end: 3, reason: '重复' },
          { type: 'chapter', time: 99, title: '  结尾  ', reason: '收尾' },
          { type: 'chapter', time: 99, title: '结尾' },
          { type: 'delete', start: 4, end: 4.05 },
          { type: 'unknown' }
        ]
      },
      10,
      'ollama',
      () => 'id'
    )
    expect(result).toHaveLength(2)
    expect(result[0]).toMatchObject({ type: 'delete', start: 0, end: 3, reason: '填充词' })
    expect(result[1]).toMatchObject({ type: 'chapter', time: 9.999, title: '结尾' })
  })

  it('returns empty for invalid duration', () => {
    expect(normalizeSuggestions([{ type: 'delete', start: 0, end: 1 }], 0)).toEqual([])
  })
})

describe('settings normalization', () => {
  it('clamps silence settings', () => {
    expect(normalizeSilenceSettings({ noiseDb: -200, minSilenceSec: -1, paddingSec: 9 })).toEqual({
      noiseDb: -80,
      minSilenceSec: 0.1,
      paddingSec: 1
    })
  })

  it('normalizes AI settings and nested silence', () => {
    const settings = normalizeAiSettings({
      ollamaUrl: 'http://localhost:11434///',
      ollamaModel: ' qwen2.5:7b ',
      whisperModel: 'large-v3',
      whisperLanguage: 'zh',
      silence: { noiseDb: -40, minSilenceSec: 0.5, paddingSec: 0.2 }
    })
    expect(settings.ollamaUrl).toBe('http://localhost:11434')
    expect(settings.ollamaModel).toBe('qwen2.5:7b')
    expect(settings.whisperModel).toBe('large-v3')
    expect(settings.silence).toEqual({ noiseDb: -40, minSilenceSec: 0.5, paddingSec: 0.2 })
  })
})

describe('prompt formatting', () => {
  it('formats timestamped lines and respects the character budget', () => {
    const full = formatTranscriptForPrompt(transcript(), 10_000)
    expect(full).toContain('[0.00-2.00] 大家好')
    expect(full).toContain('[5.00-8.00] 就是说我们开始吧')
    const small = formatTranscriptForPrompt(transcript(), 40)
    expect(small.split('\n').length).toBeLessThan(full.split('\n').length)
  })
})
