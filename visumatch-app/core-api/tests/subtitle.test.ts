import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mediaFindFirst: vi.fn(),
  transcribe: vi.fn(),
  refineSubtitles: vi.fn(),
  getLlmApiKey: vi.fn(),
  startTranscribeJob: vi.fn(),
  getTranscribeJob: vi.fn(),
  cancelTranscribeJob: vi.fn(),
  getWhisperModel: vi.fn(),
  getWhisperInfo: vi.fn(),
}));

const mockConfig = vi.hoisted(() => ({
  mockAi: false,
  subtitleMaxChars: 42,
  subtitleMaxLines: 2,
  subtitleMinCueSec: 1,
  subtitleMaxCueSec: 7,
  subtitleInstrumentalGapSec: 3,
  subtitleInstrumentalText: '♪ Instrumen ♪',
  subtitleMusicText: '♪ Musik ♪',
  subtitleMaxAudioDurationSec: 1800,
  subtitleMaxLinesTotal: 500,
  subtitleHallucinationPhrases: [] as string[],
  subtitleSingleWordCtas: ['like', 'share', 'subscribe', 'subrek', 'subcribe'],
  subtitleNoSpeechThreshold: 0.6,
  subtitleAvgLogprobThreshold: -0.8,
  subtitleMaxTokenChangeRatio: 0.35,
  audioWindowsMaxCount: 50,
  brollTranscribeTimeoutMinMs: 180000,
  brollTranscribeTimeoutFactor: 8,
  transcribeCacheTtlMs: 86400000,
  storageRoot: process.cwd(),
}));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));
vi.mock('../src/utils/prisma.js', () => ({
  prisma: { media_ARoll: { findFirst: mocks.mediaFindFirst } },
}));
vi.mock('../src/integrations/aiClient.js', () => ({
  aiClient: {
    transcribe: mocks.transcribe,
    refineSubtitles: mocks.refineSubtitles,
    startTranscribeJob: mocks.startTranscribeJob,
    getTranscribeJob: mocks.getTranscribeJob,
    cancelTranscribeJob: mocks.cancelTranscribeJob,
    getWhisperModel: mocks.getWhisperModel,
    getWhisperInfo: mocks.getWhisperInfo,
  },
}));
vi.mock('../src/services/pipelineService.js', () => ({
  pipelineService: { getLlmApiKey: mocks.getLlmApiKey },
}));

import {
  buildSubtitles,
  buildLyricCues,
  classifyHallucination,
  cleanWhisperSegments,
  cleanWhisperSegmentsWithReport,
  DEFAULT_SUBTITLE_OPTIONS,
  isFaithfulToSource,
  isHallucination,
  markRepeatedCues,
  normalizeCueDurations,
  packWordsIntoChunks,
  splitTextIntoChunks,
  tokenChangeRatio,
  validateSameLanguage,
  validateTranslation,
  type SubtitleOptions,
} from '../src/services/subtitleService.js';
import { buildAssContent } from '../src/services/exportService.js';
import {
  clearSubtitleJobs,
  getSubtitleJob,
} from '../src/services/subtitleJobStore.js';
import { clearTranscriptionCache } from '../src/services/transcriptionService.js';
import {
  startAutoSubtitleHandler,
  getAutoSubtitleHandler,
  describeGeminiFailure,
} from '../src/controllers/subtitleController.js';
import { AppError } from '../src/utils/errors.js';

function options(overrides: Partial<SubtitleOptions> = {}): SubtitleOptions {
  return { ...DEFAULT_SUBTITLE_OPTIONS, duration: 30, ...overrides };
}

describe('Whisper cleanup (hallucination / repetition)', () => {
  it('drops hallucination phrases and empty/duplicate segments', () => {
    const cleaned = cleanWhisperSegments([
      { start: 0, end: 2, text: 'terima kasih sudah menonton' },
      { start: 2, end: 4, text: 'hello world' },
      { start: 4, end: 6, text: 'hello world' },
      { start: 6, end: 8, text: '   ' },
      { start: 8, end: 10, text: '♪' },
      { start: 10, end: 12, text: 'please subscribe' },
    ]);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0].text).toBe('hello world');
  });

  it('flags repeated-word hallucinations', () => {
    expect(isHallucination('la la la la')).toBe(true);
    expect(isHallucination('na na na na na')).toBe(true);
    expect(isHallucination('real lyrics here')).toBe(false);
  });

  // Synthetic fixtures only (no real song lyrics).
  it('keeps a legitimate refrain that recurs much later in time', () => {
    const cleaned = cleanWhisperSegments([
      { start: 10, end: 14, text: 'chorus line alpha', avg_logprob: -0.3 },
      { start: 20, end: 24, text: 'verse line beta', avg_logprob: -0.3 },
      { start: 60, end: 64, text: 'chorus line alpha', avg_logprob: -0.3 },
    ]);
    expect(cleaned.map((s) => s.text)).toEqual([
      'chorus line alpha',
      'verse line beta',
      'chorus line alpha',
    ]);
  });

  it('keeps a far-apart repeat even when it carries low confidence', () => {
    const cleaned = cleanWhisperSegments([
      { start: 10, end: 14, text: 'looping phrase', avg_logprob: -1.2, no_speech_prob: 0.8 },
      { start: 90, end: 94, text: 'looping phrase', avg_logprob: -1.2, no_speech_prob: 0.8 },
    ]);
    expect(cleaned).toHaveLength(2);
  });

  it('drops a consecutive low-confidence hallucination loop', () => {
    const cleaned = cleanWhisperSegments([
      { start: 10, end: 14, text: 'looping phrase', avg_logprob: -1.2, no_speech_prob: 0.8, lowConfidence: true },
      { start: 14.3, end: 18, text: 'looping phrase', avg_logprob: -1.2, no_speech_prob: 0.8, lowConfidence: true },
      { start: 18.3, end: 22, text: 'looping phrase', avg_logprob: -1.2, no_speech_prob: 0.8, lowConfidence: true },
    ]);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0].text).toBe('looping phrase');
  });

  it('keeps a high-confidence consecutive repeat (not a hallucination loop)', () => {
    const cleaned = cleanWhisperSegments([
      { start: 10, end: 14, text: 'chorus line alpha', avg_logprob: -0.2, no_speech_prob: 0.05 },
      { start: 14.2, end: 18, text: 'chorus line alpha', avg_logprob: -0.2, no_speech_prob: 0.05 },
    ]);
    expect(cleaned).toHaveLength(2);
  });
});

describe('Hallucination gating for closing/CTA phrases', () => {
  const config = {
    closingPhrases: [],
    singleWordCtas: ['like', 'share', 'subscribe'],
    noSpeechThreshold: 0.6,
    avgLogprobThreshold: -0.8,
  };

  it('drops a CTA phrase only when the segment looks like non-speech', () => {
    const verdict = classifyHallucination(
      'like and subscribe',
      { start: 0, end: 2, text: 'like and subscribe', avg_logprob: -1.4, no_speech_prob: 0.9 },
      config,
    );
    expect(verdict.drop).toBe(true);
    expect(verdict.reason).toBe('cta_non_speech');
  });

  it('keeps the same CTA phrase when it is high-confidence speech', () => {
    const verdict = classifyHallucination(
      'like and subscribe',
      { start: 0, end: 2, text: 'like and subscribe', avg_logprob: -0.2, no_speech_prob: 0.05 },
      config,
    );
    expect(verdict.drop).toBe(false);
  });

  it('never drops a legitimate one-word lyric without non-speech evidence', () => {
    // "like" alone is a valid lyric; it must survive when confidence is normal.
    const kept = classifyHallucination(
      'like',
      { start: 0, end: 1, text: 'like', avg_logprob: -0.3, no_speech_prob: 0.1 },
      config,
    );
    expect(kept.drop).toBe(false);

    const dropped = classifyHallucination(
      'like',
      { start: 0, end: 1, text: 'like', avg_logprob: -1.5, no_speech_prob: 0.95 },
      config,
    );
    expect(dropped.drop).toBe(true);
    expect(dropped.reason).toBe('single_word_cta');
  });

  it('always drops junk regardless of confidence', () => {
    expect(classifyHallucination('[music]').drop).toBe(true);
    expect(classifyHallucination('♪').drop).toBe(true);
    expect(classifyHallucination('la la la la').drop).toBe(true);
  });

  it('reports dropped segments (with reason) for the review screen', () => {
    const report = cleanWhisperSegmentsWithReport(
      [
        { start: 0, end: 2, text: 'like and subscribe', avg_logprob: -1.5, no_speech_prob: 0.9 },
        { start: 2, end: 6, text: 'real lyric line', avg_logprob: -0.2, no_speech_prob: 0.05 },
      ],
      config,
    );
    expect(report.kept.map((s) => s.text)).toEqual(['real lyric line']);
    expect(report.dropped).toHaveLength(1);
    expect(report.dropped[0].reason).toBe('cta_non_speech');
  });

  it('uses configured extra closing phrases', () => {
    const verdict = classifyHallucination(
      'terima kasih telah menonton',
      { start: 0, end: 2, text: 'terima kasih telah menonton', avg_logprob: -1.2, no_speech_prob: 0.8 },
      { ...config, closingPhrases: ['terima kasih telah menonton'] },
    );
    expect(verdict.drop).toBe(true);
  });
});

describe('describeGeminiFailure', () => {
  it('maps quota, network, slow_response, model_not_found and api_error', () => {
    expect(
      describeGeminiFailure({ code: 'LLM_UNAVAILABLE', category: 'quota', message: 'quota exceeded' })
        .category,
    ).toBe('quota');
    expect(
      describeGeminiFailure({ code: 'AI_SERVICE_UNAVAILABLE', message: 'ECONNREFUSED' }).category,
    ).toBe('network');
    expect(
      describeGeminiFailure({ message: 'Gemini API call timed out after 45s' }).category,
    ).toBe('slow_response');
    expect(
      describeGeminiFailure({ code: 'LLM_MODEL_NOT_FOUND', message: 'model not found' }).category,
    ).toBe('model_not_found');
    expect(describeGeminiFailure({ message: 'something odd happened' }).category).toBe('api_error');
  });

  it('produces a human-readable Indonesian reason', () => {
    const result = describeGeminiFailure({ category: 'quota', message: 'rate limit' });
    expect(result.message).toContain('kuota');
  });
});

describe('Repeated-line marker for the review screen', () => {
  it('marks a recurring chorus as repeated without removing it', () => {
    const cues = markRepeatedCues([
      { start: 10, end: 14, text: 'chorus line alpha', type: 'lyric' },
      { start: 20, end: 24, text: 'verse line beta', type: 'lyric' },
      { start: 60, end: 64, text: 'chorus line alpha', type: 'lyric' },
      { start: 64, end: 66, text: '♪ Instrumen ♪', type: 'instrument' },
    ]);
    expect(cues[0].repeated).toBe(false);
    expect(cues[1].repeated).toBe(false);
    expect(cues[2].repeated).toBe(true);
    expect(cues[3].repeated).toBeUndefined();
  });

  it('flags the recurring refrain through the full build pipeline', () => {
    const result = buildSubtitles(
      [
        { start: 10, end: 14, text: 'chorus line alpha', avg_logprob: -0.3 },
        { start: 20, end: 24, text: 'verse line beta', avg_logprob: -0.3 },
        { start: 60, end: 64, text: 'chorus line alpha', avg_logprob: -0.3 },
      ],
      options({ duration: 70 }),
    );
    const repeats = result.cues.filter((c) => c.type === 'lyric' && c.repeated === true);
    expect(repeats).toHaveLength(1);
    expect(repeats[0].text).toBe('chorus line alpha');
  });
});

describe('Word-timestamp line timing', () => {
  const opts = options({ maxChars: 20, minCueDuration: 1, maxCueDuration: 7 });

  it('anchors a line to the first/last spoken word, not the padded segment', () => {
    const cues = buildLyricCues(
      [
        {
          start: 0,
          end: 20,
          text: 'one two three four',
          words: [
            { start: 12.3, end: 12.9, word: 'one' },
            { start: 13.0, end: 13.5, word: 'two' },
            { start: 14.0, end: 14.6, word: 'three' },
            { start: 15.0, end: 15.6, word: 'four' },
          ],
        },
      ],
      opts,
    );
    expect(cues.length).toBeGreaterThanOrEqual(1);
    // Segment.start is 0 but the first word is at 12.3s.
    expect(cues[0].start).toBeCloseTo(12.3, 3);
  });

  it('splits long lines on word boundaries', () => {
    const words = [
      { start: 10.0, end: 10.4, word: 'alpha' },
      { start: 10.5, end: 10.9, word: 'bravo' },
      { start: 11.0, end: 11.4, word: 'charlie' },
      { start: 11.5, end: 11.9, word: 'delta' },
    ];
    const chunks = packWordsIntoChunks(words, 12);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.map((w) => w.word).join(' ').length).toBeLessThanOrEqual(12);
    }
    const cues = buildLyricCues(
      [{ start: 10, end: 12, text: 'alpha bravo charlie delta', words }],
      options({ maxChars: 12, minCueDuration: 1, maxCueDuration: 7 }),
    );
    expect(cues.length).toBe(chunks.length);
    expect(cues[0].start).toBeCloseTo(10.0, 3);
  });

  it('falls back to proportional timing when word timestamps are missing', () => {
    const cues = buildLyricCues([{ start: 0, end: 10, text: 'one two three' }], opts);
    expect(cues.length).toBe(1);
    expect(cues[0].start).toBeCloseTo(0, 3);
    expect(cues[0].end).toBeCloseTo(7, 3); // capped at maxCueDuration
  });

  it('keeps start fixed, clamps duration to 1..7s and never overlaps the next line', () => {
    const cues = normalizeCueDurations(
      [
        { start: 5.0, end: 5.2, text: 'a', type: 'lyric' },
        { start: 6.0, end: 30.0, text: 'b', type: 'lyric' },
        { start: 20.0, end: 20.5, text: 'c', type: 'lyric' },
      ],
      { minCueDuration: 1, maxCueDuration: 7 },
    );
    expect(cues[0].start).toBeCloseTo(5.0, 3);
    expect(cues[0].end - cues[0].start).toBeGreaterThanOrEqual(1 - 1e-6);
    expect(cues[0].end).toBeLessThanOrEqual(6.0 + 1e-6); // clamped to next start
    expect(cues[1].start).toBeCloseTo(6.0, 3);
    expect(cues[1].end - cues[1].start).toBeLessThanOrEqual(7 + 1e-6);
    expect(cues[2].end - cues[2].start).toBeGreaterThanOrEqual(1 - 1e-6);
  });
});

describe('Preview and ASS export share the same timeline times', () => {
  it('writes ASS dialogue start/end equal to each clip start/end', () => {
    const ass = buildAssContent({
      width: 1280,
      height: 720,
      totalDuration: 60,
      textClips: [
        { text: 'line one', start: 3.5, end: 6.25, x: 50, y: 84 },
        { text: 'line two', start: 10, end: 12 },
      ],
      watermark: null,
    });
    const dialogue = ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
    expect(dialogue).toHaveLength(2);
    expect(dialogue[0]).toContain('0:00:03.50,0:00:06.25');
    expect(dialogue[1]).toContain('0:00:10.00,0:00:12.00');
  });
});

describe('Subtitle splitting and timing', () => {
  it('splits into chunks under the character limit', () => {
    const chunks = splitTextIntoChunks(
      'this is a fairly long line that should be split across several cues nicely',
      20,
    );
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(20);
  });

  it('clamps cue duration between min and max', () => {
    const result = buildSubtitles([{ start: 0, end: 30, text: 'one two three four five six seven eight nine ten' }], options());
    const lyrics = result.cues.filter((cue) => cue.type === 'lyric');
    expect(lyrics.length).toBeGreaterThan(1);
    for (const cue of lyrics) {
      expect(cue.end - cue.start).toBeGreaterThanOrEqual(1 - 0.01);
      expect(cue.end - cue.start).toBeLessThanOrEqual(7 + 0.01);
    }
  });
});

describe('Instrumental markers', () => {
  it('inserts "♪ Instrumen ♪" for gaps longer than 3 seconds', () => {
    const result = buildSubtitles(
      [
        { start: 0, end: 2, text: 'intro line' },
        { start: 10, end: 12, text: 'after long gap' },
      ],
      options({ duration: 20 }),
    );
    const instruments = result.cues.filter((cue) => cue.type === 'instrument');
    // Gap 2->10 (>3s) and outro 12->20 (>3s).
    expect(instruments.length).toBe(2);
    expect(instruments[0].text).toBe('♪ Instrumen ♪');
  });

  it('uses one "♪ Instrumen ♪" for a fully instrumental track', () => {
    const result = buildSubtitles([], options({ duration: 40 }));
    expect(result.instrumentalOnly).toBe(true);
    expect(result.cues).toHaveLength(1);
    expect(result.cues[0]).toMatchObject({ start: 0, end: 40, text: '♪ Instrumen ♪' });
  });

  it('uses "♪ Musik ♪" when confidence is low', () => {
    const result = buildSubtitles([], options({ duration: 0, lowConfidence: true }));
    // duration 0 -> no cue but lowConfidence flagged; with a known duration:
    const withDuration = buildSubtitles([], options({ duration: 25, lowConfidence: true }));
    expect(result.lowConfidence).toBe(true);
    expect(withDuration.cues[0].text).toBe('♪ Musik ♪');
  });
});

describe('Tolerant Gemini validation', () => {
  it('accepts spelling/punctuation/capitalization fixes', () => {
    expect(isFaithfulToSource('Hello, World!', 'hello world')).toBe(true);
    expect(isFaithfulToSource('tehre is a lgiht', 'there is a light')).toBe(true); // small typos
  });

  it('rejects genuinely new words', () => {
    expect(isFaithfulToSource('hello world completely new', 'hello world')).toBe(false);
    const result = validateSameLanguage(
      [{ start: 0, end: 3, text: 'hello world invented lyric', type: 'lyric' }],
      'hello world',
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('new_words');
  });

  it('measures how much a cleanup changed the transcript', () => {
    expect(tokenChangeRatio('Hello, World!', 'hello world')).toBe(0);
    expect(tokenChangeRatio('one two three', 'one two three four five')).toBeCloseTo(0.4, 5);
  });

  it('rejects a cleanup that drops/rewrites too many words', () => {
    const result = validateSameLanguage(
      [{ start: 0, end: 5, text: 'one two three', type: 'lyric' }],
      'one two three four five six seven eight nine ten',
      0.35,
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('excessive_changes');
  });

  it('validates translation by line count and timing', () => {
    const source = [
      { start: 0, end: 3, text: 'hello', type: 'lyric' as const },
      { start: 3, end: 6, text: 'world', type: 'lyric' as const },
    ];
    const good = [
      { start: 0, end: 3, text: 'halo', type: 'lyric' as const },
      { start: 3, end: 6, text: 'dunia', type: 'lyric' as const },
    ];
    expect(validateTranslation(good, source).ok).toBe(true);

    const wrongCount = [{ start: 0, end: 6, text: 'halo dunia', type: 'lyric' as const }];
    expect(validateTranslation(wrongCount, source).reason).toBe('line_count_mismatch');

    const wrongTiming = [
      { start: 0, end: 2, text: 'halo', type: 'lyric' as const },
      { start: 4, end: 6, text: 'dunia', type: 'lyric' as const },
    ];
    expect(validateTranslation(wrongTiming, source).reason).toBe('timing_mismatch');
  });
});

// ---------------------------------------------------------------------------
// Controller behaviour
// ---------------------------------------------------------------------------

function fakeReply() {
  const reply: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send(payload: unknown) {
      reply.body = payload;
      return reply;
    },
  };
  return reply;
}

async function waitForJob(projectId: number, userId: number, jobId: string, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const job = getSubtitleJob(jobId, projectId, userId);
    if (job && ['done', 'failed', 'cancelled'].includes(job.status)) return job;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('job did not finish in time');
}

describe('Auto subtitle controller', () => {
  beforeEach(() => {
    clearSubtitleJobs();
    clearTranscriptionCache();
    vi.clearAllMocks();
    mockConfig.mockAi = false;
    mocks.mediaFindFirst.mockResolvedValue({
      media_id: 1,
      file_path: 'audio/song.mp3',
      duration: 30,
    });
    mocks.getLlmApiKey.mockResolvedValue('test-llm-key');
    mocks.transcribe.mockResolvedValue({
      duration: 30,
      language: 'en',
      segments: [{ start: 0, end: 5, text: 'hello world' }],
    });
    // transcriptionService now drives ai-service transcription jobs.
    mocks.getWhisperModel.mockResolvedValue('base');
    mocks.getWhisperInfo.mockResolvedValue({ model: 'base', computeType: 'default', wordTimestamps: true });
    mocks.startTranscribeJob.mockResolvedValue('job-1');
    mocks.cancelTranscribeJob.mockResolvedValue(undefined);
    mocks.getTranscribeJob.mockResolvedValue({
      job_id: 'job-1',
      status: 'done',
      stage: 'Selesai',
      progress: 100,
      eta_seconds: 0,
      error: null,
      result: {
        duration: 30,
        language: 'en',
        segments: [{ start: 0, end: 5, text: 'hello world' }],
      },
    });
    mocks.refineSubtitles.mockResolvedValue({
      source: 'llm',
      translated: false,
      lines: [{ start: 0, end: 5, text: 'Hello, World!', type: 'lyric' }],
    });
  });

  it('rejects when MOCK_MODE is active', async () => {
    mockConfig.mockAi = true;
    const reply = fakeReply();
    let error: unknown = null;
    try {
      await startAutoSubtitleHandler(
        { params: { id: '1' }, user: { userId: 7 }, body: {} } as any,
        reply,
      );
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(422);
    expect((error as AppError).message).toBe(
      'Transkripsi palsu aktif (MOCK_MODE), matikan untuk subtitle sungguhan',
    );
  });

  it('rejects an invalid audio language code instead of silently using auto', async () => {
    const reply = fakeReply();
    let error: unknown = null;
    try {
      await startAutoSubtitleHandler(
        { params: { id: '1' }, user: { userId: 7 }, body: { audioLanguage: 'xx1' } } as any,
        reply,
      );
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(422);
    expect((error as AppError).code).toBe('INVALID_LANGUAGE');
  });

  it('produces Gemini-refined subtitles for the happy path', async () => {
    const reply = fakeReply();
    await startAutoSubtitleHandler(
      { params: { id: '1' }, user: { userId: 7 }, body: {} } as any,
      reply,
    );
    expect(reply.statusCode).toBe(202);
    const jobId = (reply.body as any).job_id;
    const job = await waitForJob(1, 7, jobId);
    expect(job.status).toBe('done');
    expect(job.result?.source).toBe('gemini');
    expect(job.result?.cues.some((cue) => cue.text.includes('Hello'))).toBe(true);
  });

  it('does not let another user read the job', async () => {
    const reply = fakeReply();
    await startAutoSubtitleHandler(
      { params: { id: '1' }, user: { userId: 7 }, body: {} } as any,
      reply,
    );
    const jobId = (reply.body as any).job_id;
    await waitForJob(1, 7, jobId);

    let error: unknown = null;
    try {
      await getAutoSubtitleHandler(
        { params: { id: '1', jobId }, user: { userId: 999 } } as any,
        fakeReply(),
      );
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(404);
  });

  it('falls back when Gemini output contains new words', async () => {
    mocks.refineSubtitles.mockResolvedValue({
      source: 'llm',
      translated: false,
      lines: [{ start: 0, end: 5, text: 'hello world invented lyric', type: 'lyric' }],
    });
    const reply = fakeReply();
    await startAutoSubtitleHandler(
      { params: { id: '1' }, user: { userId: 7 }, body: {} } as any,
      reply,
    );
    const job = await waitForJob(1, 7, (reply.body as any).job_id);
    expect(job.result?.source).toBe('fallback');
    expect(job.result?.fallback_reason).toContain('kata baru');
    expect(job.result?.cues.some((cue) => cue.text.includes('hello world'))).toBe(true);
  });

  it('falls back when Gemini is truncated (finish reason not normal)', async () => {
    mocks.refineSubtitles.mockRejectedValue(
      new Error('Gemini response incomplete (finish_reason=MAX_TOKENS)'),
    );
    const reply = fakeReply();
    await startAutoSubtitleHandler(
      { params: { id: '1' }, user: { userId: 7 }, body: {} } as any,
      reply,
    );
    const job = await waitForJob(1, 7, (reply.body as any).job_id);
    expect(job.result?.source).toBe('fallback');
    expect(job.result?.fallback_reason).toContain('Gemini gagal');
    expect(job.result?.cues.some((cue) => cue.text.includes('hello world'))).toBe(true);
  });

  it('falls back when Gemini is not configured', async () => {
    mocks.getLlmApiKey.mockResolvedValue(undefined);
    const reply = fakeReply();
    await startAutoSubtitleHandler(
      { params: { id: '1' }, user: { userId: 7 }, body: {} } as any,
      reply,
    );
    const job = await waitForJob(1, 7, (reply.body as any).job_id);
    expect(job.result?.source).toBe('fallback');
    expect(job.result?.fallback_reason).toContain('tidak dikonfigurasi');
  });

  it('marks translated output for a different subtitle language', async () => {
    mocks.refineSubtitles.mockResolvedValue({
      source: 'llm',
      translated: true,
      lines: [{ start: 0, end: 5, text: 'halo dunia', type: 'lyric' }],
    });
    const reply = fakeReply();
    await startAutoSubtitleHandler(
      {
        params: { id: '1' },
        user: { userId: 7 },
        body: { audioLanguage: 'en', subtitleLanguage: 'id' },
      } as any,
      reply,
    );
    const job = await waitForJob(1, 7, (reply.body as any).job_id);
    expect(job.result?.source).toBe('gemini');
    expect(job.result?.translated).toBe(true);
  });

  it('returns review cues in timeline time and drops audio outside the used windows', async () => {
    // Intro 0-10 is trimmed away; only source 10-30 is used, placed at 0.
    mocks.mediaFindFirst.mockResolvedValue({
      media_id: 1,
      file_path: 'audio/song.mp3',
      duration: 30,
    });
    mocks.getLlmApiKey.mockResolvedValue(undefined);
    mocks.getTranscribeJob.mockResolvedValue({
      job_id: 'job-1',
      status: 'done',
      stage: 'Selesai',
      progress: 100,
      eta_seconds: 0,
      error: null,
      result: {
        duration: 30,
        language: 'en',
        segments: [
          { start: 0, end: 5, text: 'intro line' },
          { start: 12, end: 16, text: 'middle line' },
        ],
      },
    });

    const reply = fakeReply();
    await startAutoSubtitleHandler(
      {
        params: { id: '1' },
        user: { userId: 7 },
        body: {
          audioWindows: [{ sourceStart: 10, sourceEnd: 30, timelineStart: 0 }],
        },
      } as any,
      reply,
    );
    const job = await waitForJob(1, 7, (reply.body as any).job_id);

    expect(job.result?.timeline_mapped).toBe(true);
    const texts = (job.result?.cues || []).map((cue) => cue.text);
    expect(texts).toContain('middle line');
    expect(texts).not.toContain('intro line');
    // Source 12-16 -> timeline 2-6.
    const middle = (job.result?.cues || []).find((cue) => cue.text === 'middle line');
    expect(middle?.start).toBeCloseTo(2, 3);
    expect(middle?.end).toBeCloseTo(6, 3);

    // The result also carries the distinct SOURCE cues (original file time) so
    // the client can store a re-alignable session without re-transcribing.
    const sourceMiddle = (job.result?.source_cues || []).find(
      (cue) => cue.text === 'middle line',
    );
    expect(sourceMiddle?.source_start).toBeCloseTo(12, 3);
    expect(sourceMiddle?.source_end).toBeCloseTo(16, 3);
    expect(
      (job.result?.source_cues || []).some((cue) => cue.text === 'intro line'),
    ).toBe(false);
  });

  it('duplicates a cue that falls in two used windows', async () => {
    mocks.mediaFindFirst.mockResolvedValue({
      media_id: 1,
      file_path: 'audio/song.mp3',
      duration: 30,
    });
    mocks.getLlmApiKey.mockResolvedValue(undefined);
    mocks.getTranscribeJob.mockResolvedValue({
      job_id: 'job-1',
      status: 'done',
      stage: 'Selesai',
      progress: 100,
      eta_seconds: 0,
      error: null,
      result: {
        duration: 30,
        language: 'en',
        segments: [{ start: 8, end: 12, text: 'spanning line' }],
      },
    });

    const reply = fakeReply();
    await startAutoSubtitleHandler(
      {
        params: { id: '1' },
        user: { userId: 7 },
        body: {
          audioWindows: [
            { sourceStart: 0, sourceEnd: 10, timelineStart: 0 },
            { sourceStart: 10, sourceEnd: 20, timelineStart: 100 },
          ],
        },
      } as any,
      reply,
    );
    const job = await waitForJob(1, 7, (reply.body as any).job_id);
    const spanning = (job.result?.cues || []).filter((cue) => cue.text === 'spanning line');
    expect(spanning).toHaveLength(2);
    expect(spanning.map((cue) => Math.round(cue.start)).sort((a, b) => a - b)).toEqual([8, 100]);
  });

  it('reports a clear Gemini failure category instead of only 502', async () => {
    mocks.refineSubtitles.mockRejectedValue(
      Object.assign(new Error('Gemini API quota/rate limit (code=429)'), {
        statusCode: 502,
        code: 'LLM_UNAVAILABLE',
        category: 'quota',
      }),
    );
    const reply = fakeReply();
    await startAutoSubtitleHandler(
      { params: { id: '1' }, user: { userId: 7 }, body: {} } as any,
      reply,
    );
    const job = await waitForJob(1, 7, (reply.body as any).job_id);
    expect(job.result?.source).toBe('fallback');
    expect(job.result?.fallback_category).toBe('quota');
    expect(job.result?.fallback_reason).toContain('kuota');
  });
});
