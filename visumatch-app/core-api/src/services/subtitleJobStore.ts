import crypto from 'crypto';
import type { SubtitleCue } from './subtitleService.js';

/**
 * In-memory store for async auto-subtitle jobs. Jobs are short-lived (one
 * project generation) so persistence is not required; a restart simply loses
 * an in-flight job, which the user can retry.
 *
 * Every read is scoped by BOTH projectId and userId so one user can never read
 * another user's job status.
 */

export type SubtitleJobStatus = 'queued' | 'transcribing' | 'refining' | 'done' | 'failed' | 'cancelled';

export interface SubtitleRawSegment {
  start: number;
  end: number;
  text: string;
  avg_logprob?: number | null;
  no_speech_prob?: number | null;
  low_confidence?: boolean;
}

export interface SubtitleJobResult {
  cues: SubtitleCue[];
  source: 'gemini' | 'fallback';
  fallback_reason: string | null;
  /** Machine-readable reason for a Gemini fallback (quota, network, ...). */
  fallback_category?: string | null;
  translated: boolean;
  language: string | null;
  language_probability?: number | null;
  duration: number;
  /** Raw Whisper segments (for the "Teks mentah Whisper" review toggle). */
  raw_segments?: SubtitleRawSegment[];
  /** Count of kept cues flagged as low confidence. */
  low_confidence_count?: number;
  /** Cues removed as hallucinations, already placed on the timeline. */
  dropped_cues?: {
    start: number;
    end: number;
    text: string;
    reason: string;
  }[];
  /** Distinct source-audio cues (source time) for a re-alignable session. */
  source_cues?: {
    source_start: number;
    source_end: number;
    text: string;
    type: 'lyric' | 'instrument';
    low_confidence: boolean;
    repeated: boolean;
  }[];
  /** True when cue times are timeline time (mapped through audio windows). */
  timeline_mapped?: boolean;
  /** The audio windows the cues were mapped through. */
  audio_windows?: { source_start: number; source_end: number; timeline_start: number }[];
}

export interface SubtitleJob {
  id: string;
  projectId: number;
  userId: number;
  status: SubtitleJobStatus;
  progress: number;
  stage: string;
  error: string | null;
  result: SubtitleJobResult | null;
  createdAt: number;
  cancelled: boolean;
  controller: AbortController;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;
const store = new Map<string, SubtitleJob>();

function prune(now = Date.now(), ttlMs = DEFAULT_TTL_MS): void {
  for (const [id, job] of store) {
    if (now - job.createdAt > ttlMs) store.delete(id);
  }
}

export function createSubtitleJob(params: { projectId: number; userId: number }): SubtitleJob {
  prune();
  const job: SubtitleJob = {
    id: crypto.randomUUID(),
    projectId: params.projectId,
    userId: params.userId,
    status: 'queued',
    progress: 0,
    stage: 'Menunggu',
    error: null,
    result: null,
    createdAt: Date.now(),
    cancelled: false,
    controller: new AbortController(),
  };
  store.set(job.id, job);
  return job;
}

/**
 * Fetch a job only if it belongs to the given project AND user. Returns null
 * otherwise (caller responds 404) so ownership never leaks.
 */
export function getSubtitleJob(
  id: string,
  projectId: number,
  userId: number,
): SubtitleJob | null {
  prune();
  const job = store.get(String(id || ''));
  if (!job) return null;
  if (job.projectId !== projectId) return null;
  if (job.userId !== userId) return null;
  return job;
}

export function updateSubtitleJob(
  id: string,
  patch: Partial<Pick<SubtitleJob, 'status' | 'progress' | 'stage' | 'error' | 'result'>>,
): void {
  const job = store.get(id);
  if (!job) return;
  Object.assign(job, patch);
}

export function cancelSubtitleJob(id: string): void {
  const job = store.get(id);
  if (!job) return;
  job.cancelled = true;
  job.controller.abort();
  if (job.status !== 'done' && job.status !== 'failed') {
    job.status = 'cancelled';
    job.stage = 'Dibatalkan';
  }
}

/** Serialize a job for the status endpoint (never exposes internals). */
export function serializeSubtitleJob(job: SubtitleJob) {
  return {
    job_id: job.id,
    status: job.status,
    progress: job.progress,
    stage: job.stage,
    error: job.error,
    result: job.result,
  };
}

/** Test helper. */
export function clearSubtitleJobs(): void {
  store.clear();
}
