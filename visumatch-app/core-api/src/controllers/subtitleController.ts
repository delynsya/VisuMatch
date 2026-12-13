import { FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { aiClient } from '../integrations/aiClient.js';
import {
  transcribeWithProgress,
  TranscriptionCancelledError,
  TranscriptionTimeoutError,
} from '../services/transcriptionService.js';
import { pipelineService } from '../services/pipelineService.js';
import {
  buildSubtitles,
  cleanWhisperSegments,
  insertInstrumentalCues,
  markRepeatedCues,
  validateSameLanguage,
  validateTranslation,
  type SubtitleCue,
  type SubtitleOptions,
  type WhisperSegment,
} from '../services/subtitleService.js';
import {
  createSubtitleJob,
  getSubtitleJob,
  updateSubtitleJob,
  cancelSubtitleJob,
  serializeSubtitleJob,
  type SubtitleJob,
  type SubtitleRawSegment,
} from '../services/subtitleJobStore.js';

const MOCK_MODE_MESSAGE =
  'Transkripsi palsu aktif (MOCK_MODE), matikan untuk subtitle sungguhan';

// Accept any ISO 639-1/639-2 style code (2-3 letters). Unknown/invalid codes are
// rejected with a clear error instead of being silently coerced to "auto".
const LANGUAGE_CODE_RE = /^[a-z]{2,3}$/;

function resolveAudioLanguage(raw: unknown): string {
  const value = String(raw ?? 'auto').trim().toLowerCase();
  if (!value || value === 'auto') return 'auto';
  if (!LANGUAGE_CODE_RE.test(value)) {
    throw new AppError(
      422,
      'INVALID_LANGUAGE',
      `Kode bahasa audio tidak valid: '${value}'. Gunakan kode ISO 2-3 huruf (mis. id, en, jv).`,
    );
  }
  return value;
}

function resolveSubtitleLanguage(raw: unknown): string | null {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value || value === 'none') return null;
  if (!LANGUAGE_CODE_RE.test(value)) {
    throw new AppError(
      422,
      'INVALID_LANGUAGE',
      `Kode bahasa subtitle tidak valid: '${value}'. Gunakan kode ISO 2-3 huruf (mis. id, en).`,
    );
  }
  return value;
}

function countLowConfidence(cues: SubtitleCue[]): number {
  return cues.filter((cue) => cue.type === 'lyric' && cue.lowConfidence === true).length;
}

function buildRawSegments(cleaned: WhisperSegment[]): SubtitleRawSegment[] {
  return cleaned.map((segment) => ({
    start: segment.start,
    end: segment.end,
    text: segment.text,
    avg_logprob: segment.avg_logprob ?? null,
    no_speech_prob: segment.no_speech_prob ?? null,
    low_confidence: segment.lowConfidence === true,
  }));
}

/** Carry the low-confidence flag from the nearest source cue onto Gemini lines. */
function nearestLowConfidence(cue: SubtitleCue, sources: SubtitleCue[]): boolean {
  let best = false;
  let bestDist = Infinity;
  for (const source of sources) {
    const dist = Math.abs(source.start - cue.start);
    if (dist < bestDist) {
      bestDist = dist;
      best = source.lowConfidence === true;
    }
  }
  return best;
}

function parseProjectId(raw: string): number {
  const id = parseInt(raw, 10);
  if (Number.isNaN(id)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'Project ID must be a valid number');
  }
  return id;
}

// Bound how many subtitle jobs run at once (each triggers a Whisper job that the
// ai-service also serializes via MAX_CONCURRENT_TRANSCRIBE).
const MAX_CONCURRENT_JOBS = 2;
let activeJobs = 0;
const waiters: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
  if (activeJobs < MAX_CONCURRENT_JOBS) {
    activeJobs += 1;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  activeJobs += 1;
}

function releaseSlot(): void {
  activeJobs = Math.max(0, activeJobs - 1);
  const next = waiters.shift();
  if (next) next();
}

function subtitleOptions(duration: number, lowConfidence: boolean): SubtitleOptions {
  return {
    duration,
    maxChars: config.subtitleMaxChars,
    maxLines: config.subtitleMaxLines,
    minCueDuration: config.subtitleMinCueSec,
    maxCueDuration: config.subtitleMaxCueSec,
    instrumentalGap: config.subtitleInstrumentalGapSec,
    instrumentalText: config.subtitleInstrumentalText,
    musicText: config.subtitleMusicText,
    lowConfidence,
  };
}

function clampCues(cues: SubtitleCue[], duration: number): SubtitleCue[] {
  return cues
    .map((cue) => ({
      ...cue,
      start: Math.max(0, Math.min(cue.start, duration)),
      end: Math.max(0, Math.min(cue.end, duration)),
    }))
    .filter((cue) => cue.end - cue.start >= 0.1 && cue.text.trim().length > 0);
}

interface RunParams {
  job: SubtitleJob;
  relativeFilePath: string;
  mediaDuration: number;
  mediaId: number | null;
  audioLanguage: string; // 'auto' | code
  subtitleLanguage: string | null;
}

async function runJob(params: RunParams): Promise<void> {
  const { job, relativeFilePath, mediaDuration, mediaId, audioLanguage, subtitleLanguage } = params;
  const isCancelled = () => job.cancelled;

  try {
    updateSubtitleJob(job.id, { status: 'transcribing', progress: 10, stage: 'Mentranskripsi audio (Whisper)' });

    const transcribeLanguage = audioLanguage === 'auto' ? '' : audioLanguage;
    const transcript = await transcribeWithProgress({
      mediaId,
      relativeFilePath,
      language: transcribeLanguage,
      durationSec: mediaDuration,
      isCancelled,
      onProgress: (p) => {
        // Map transcription progress (0..100) into the 10..68 band.
        const mapped = 10 + Math.round((Math.min(100, Math.max(0, p.progress)) / 100) * 58);
        updateSubtitleJob(job.id, {
          status: 'transcribing',
          progress: mapped,
          stage: p.cached ? 'Memakai cache transkripsi' : `Transkripsi: ${p.stage}`,
        });
      },
    });

    if (isCancelled()) return;

    const duration = Number(mediaDuration) > 0 ? Number(mediaDuration) : Number(transcript.duration) || 0;
    const detectedLanguage =
      transcript.language || (audioLanguage !== 'auto' ? audioLanguage : 'id');

    const cleaned: WhisperSegment[] = cleanWhisperSegments(transcript.segments || []);
    const rawSegments = buildRawSegments(cleaned);
    const lowConfidence = cleaned.length === 0 && duration <= 0;
    const options = subtitleOptions(duration, lowConfidence);
    const rule = buildSubtitles(cleaned, options);

    updateSubtitleJob(job.id, { status: 'refining', progress: 70, stage: 'Merapikan subtitle' });

    const sourceText = cleaned.map((segment) => segment.text).join(' ');
    const wantsTranslation = Boolean(
      subtitleLanguage && subtitleLanguage !== detectedLanguage,
    );

    const baseResult = {
      language: detectedLanguage,
      language_probability: transcript.language_probability ?? null,
      duration,
      raw_segments: rawSegments,
    };

    if (config.subtitleDebug) {
      console.log(
        `[subtitle-debug] whisper detected=${detectedLanguage} p=${transcript.language_probability ?? 'n/a'} ` +
          `segments=${cleaned.length} coverage=${cleaned[0]?.start ?? 0}-${cleaned[cleaned.length - 1]?.end ?? 0}`,
      );
      console.log(`[subtitle-debug] whisper raw text: ${sourceText}`);
    }

    // Instrumental-only tracks need no Gemini pass.
    if (rule.instrumentalOnly || rule.cues.every((cue) => cue.type === 'instrument')) {
      updateSubtitleJob(job.id, {
        status: 'done',
        progress: 100,
        stage: 'Selesai',
        result: {
          cues: clampCues(rule.cues, duration),
          source: 'fallback',
          fallback_reason: 'Tidak ada vokal terdeteksi; hanya penanda instrumen.',
          translated: false,
          ...baseResult,
          low_confidence_count: countLowConfidence(rule.cues),
        },
      });
      return;
    }

    let llmApiKey: string | undefined;
    try {
      llmApiKey = await pipelineService.getLlmApiKey();
    } catch {
      llmApiKey = undefined;
    }

    if (isCancelled()) return;

    if (!llmApiKey) {
      updateSubtitleJob(job.id, {
        status: 'done',
        progress: 100,
        stage: 'Selesai',
        result: {
          cues: clampCues(rule.cues, duration),
          source: 'fallback',
          fallback_reason: 'Gemini tidak dikonfigurasi; memakai pemecahan aturan Whisper.',
          translated: false,
          ...baseResult,
          low_confidence_count: countLowConfidence(rule.cues),
        },
      });
      return;
    }

    // Send the already-split lyric cues so timing stays stable and Gemini only
    // cleans up punctuation/capitalization (or translates).
    const sourceLyricCues = rule.cues.filter((cue) => cue.type === 'lyric');

    try {
      const refined = await aiClient.refineSubtitles(
        {
          segments: sourceLyricCues.map((cue) => ({ start: cue.start, end: cue.end, text: cue.text })),
          audio_language: detectedLanguage,
          subtitle_language: wantsTranslation ? subtitleLanguage : null,
          max_chars: options.maxChars,
          max_lines: options.maxLines,
        },
        llmApiKey,
        { signal: job.controller.signal },
      );

      if (isCancelled()) return;

      const geminiLyrics: SubtitleCue[] = (refined.lines || [])
        .filter((line) => line.type !== 'instrument')
        .map((line) => ({
          start: Number(line.start),
          end: Number(line.end),
          text: String(line.text || '').trim(),
          type: 'lyric' as const,
        }))
        .filter((line) => line.text && line.end > line.start)
        .map((line) => ({
          ...line,
          lowConfidence: nearestLowConfidence(line, sourceLyricCues),
        }));

      const validation = wantsTranslation
        ? validateTranslation(geminiLyrics, sourceLyricCues)
        : validateSameLanguage(geminiLyrics, sourceText, config.subtitleMaxTokenChangeRatio ?? 0.35);

      if (config.subtitleDebug) {
        console.log(
          `[subtitle-debug] gemini lines=${geminiLyrics.length} ok=${validation.ok} reason=${validation.reason ?? '-'} ` +
            `translated=${wantsTranslation} text=${geminiLyrics.map((l) => l.text).join(' | ')}`,
        );
      }

      if (!validation.ok || geminiLyrics.length === 0) {
        updateSubtitleJob(job.id, {
          status: 'done',
          progress: 100,
          stage: 'Selesai',
          result: {
            cues: clampCues(rule.cues, duration),
            source: 'fallback',
            fallback_reason:
              validation.reason === 'new_words'
                ? 'Hasil Gemini memuat kata baru di luar transkrip; memakai transkrip Whisper.'
                : validation.reason === 'excessive_changes'
                  ? 'Hasil Gemini mengubah terlalu banyak kata; memakai transkrip Whisper.'
                  : validation.reason === 'line_count_mismatch' || validation.reason === 'timing_mismatch'
                    ? 'Hasil terjemahan Gemini tidak cocok jumlah/waktu baris; memakai transkrip Whisper.'
                    : 'Hasil Gemini tidak valid; memakai transkrip Whisper.',
            translated: false,
            ...baseResult,
            low_confidence_count: countLowConfidence(rule.cues),
          },
        });
        return;
      }

      // Same-language cleanup must keep the word-accurate timing: Gemini only
      // fixes punctuation/capitalization, so adopt the source cue timing when
      // the line count is unchanged (otherwise keep Gemini's own timing).
      let timedLyrics = geminiLyrics;
      if (!wantsTranslation && geminiLyrics.length === sourceLyricCues.length) {
        timedLyrics = geminiLyrics.map((line, index) => ({
          ...line,
          start: sourceLyricCues[index].start,
          end: sourceLyricCues[index].end,
        }));
      }

      const merged = markRepeatedCues(insertInstrumentalCues(timedLyrics, duration, options));
      updateSubtitleJob(job.id, {
        status: 'done',
        progress: 100,
        stage: 'Selesai',
        result: {
          cues: clampCues(merged, duration),
          source: 'gemini',
          fallback_reason: null,
          translated: wantsTranslation,
          ...baseResult,
          low_confidence_count: countLowConfidence(merged),
        },
      });
    } catch (err: any) {
      if (isCancelled()) return;
      updateSubtitleJob(job.id, {
        status: 'done',
        progress: 100,
        stage: 'Selesai',
        result: {
          cues: clampCues(rule.cues, duration),
          source: 'fallback',
          fallback_reason: `Gemini gagal (${err?.message || 'error'}); memakai pemecahan aturan Whisper.`,
          translated: false,
          ...baseResult,
          low_confidence_count: countLowConfidence(rule.cues),
        },
      });
    }
  } catch (err: any) {
    if (isCancelled() || err instanceof TranscriptionCancelledError) {
      updateSubtitleJob(job.id, { status: 'cancelled', progress: 100, stage: 'Dibatalkan' });
      return;
    }
    if (err instanceof TranscriptionTimeoutError) {
      updateSubtitleJob(job.id, {
        status: 'failed',
        progress: 100,
        stage: 'Gagal',
        error: `Transkripsi melebihi batas waktu (${Math.round(err.timeoutMs / 1000)} dtk). Coba audio lebih pendek atau naikkan BROLL_TRANSCRIBE_TIMEOUT_MS.`,
      });
      return;
    }
    updateSubtitleJob(job.id, {
      status: 'failed',
      progress: 100,
      stage: 'Gagal',
      error: err?.message || 'Gagal membuat subtitle.',
    });
  } finally {
    releaseSlot();
  }
}

export async function startAutoSubtitleHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseProjectId(id);

  // Never build subtitles from mock data.
  if (config.mockAi) {
    throw new AppError(422, 'MOCK_MODE_ACTIVE', MOCK_MODE_MESSAGE);
  }

  const body = (request.body || {}) as Record<string, unknown>;
  const audioLanguage = resolveAudioLanguage(body.audioLanguage ?? body.audio_language);
  const subtitleLanguage = resolveSubtitleLanguage(body.subtitleLanguage ?? body.subtitle_language);

  const media = await prisma.media_ARoll.findFirst({
    where: { project_id: projectId },
    orderBy: { uploaded_at: 'desc' },
  });
  if (!media) {
    throw new AppError(422, 'NO_AUDIO', 'Unggah audio/video A-Roll terlebih dahulu.');
  }

  const duration = Number(media.duration) || 0;
  if (duration > 0 && duration > config.subtitleMaxAudioDurationSec) {
    const maxMinutes = Math.round((config.subtitleMaxAudioDurationSec / 60) * 10) / 10;
    throw new AppError(
      422,
      'AUDIO_TOO_LONG',
      `Durasi audio melebihi batas subtitle (${maxMinutes} menit).`,
    );
  }

  const job = createSubtitleJob({ projectId, userId: request.user!.userId });
  updateSubtitleJob(job.id, { status: 'queued', progress: 5, stage: 'Menunggu antrean' });

  // Fire and forget; the status endpoint reports progress.
  void (async () => {
    await acquireSlot();
    if (job.cancelled) {
      releaseSlot();
      return;
    }
    await runJob({
      job,
      relativeFilePath: media.file_path,
      mediaDuration: duration,
      mediaId: media.media_id,
      audioLanguage,
      subtitleLanguage,
    });
  })();

  return reply.status(202).send({ job_id: job.id, status: 'queued' });
}

export async function getAutoSubtitleHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id, jobId } = request.params as { id: string; jobId: string };
  const projectId = parseProjectId(id);
  const job = getSubtitleJob(jobId, projectId, request.user!.userId);
  if (!job) {
    // Same response whether missing or not owned: never leak existence.
    throw new AppError(404, 'SUBTITLE_JOB_NOT_FOUND', 'Job subtitle tidak ditemukan.');
  }
  return reply.send(serializeSubtitleJob(job));
}

export async function cancelAutoSubtitleHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id, jobId } = request.params as { id: string; jobId: string };
  const projectId = parseProjectId(id);
  const job = getSubtitleJob(jobId, projectId, request.user!.userId);
  if (!job) {
    throw new AppError(404, 'SUBTITLE_JOB_NOT_FOUND', 'Job subtitle tidak ditemukan.');
  }
  cancelSubtitleJob(job.id);
  return reply.send(serializeSubtitleJob(job));
}
