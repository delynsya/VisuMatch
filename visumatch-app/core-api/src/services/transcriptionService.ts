import crypto from 'crypto';
import fsp from 'fs/promises';
import path from 'path';
import { config } from '../config/env.js';
import { aiClient, TranscribeResponse } from '../integrations/aiClient.js';
import { enqueueHeavyJob } from './heavyQueue.js';

/**
 * Transcription orchestration: async ai-service job + progress + cancellation +
 * a per-audio cache.
 *
 * The cache has two layers:
 *  - an in-memory map (fast, per process),
 *  - an optional on-disk cache under STORAGE_ROOT, scoped per user + project so
 *    one user can never read another user's transcript.
 *
 * The disk cache is keyed by user + media + file content hash + model + compute
 * type + word timestamps + language, so trim/split/move edits on the timeline
 * never invalidate it. Its contents are lyrics, so it is never logged, it lives
 * outside git, it has a TTL, and it is removed when the media/project/account is
 * deleted.
 *
 * The timeout scales with audio length (never a fixed 5 minutes), so a long
 * song cannot fail merely because it exceeds 300000 ms.
 */

export class TranscriptionCancelledError extends Error {
  constructor() {
    super('Transcription cancelled');
    this.name = 'TranscriptionCancelledError';
  }
}

export class TranscriptionTimeoutError extends Error {
  timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`Transcription timed out after ${timeoutMs} ms`);
    this.name = 'TranscriptionTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export interface TranscriptionProgress {
  stage: string;
  progress: number;
  etaSeconds?: number | null;
  cached?: boolean;
}

interface CacheEntry {
  result: TranscribeResponse;
  expiresAt: number;
}

interface TranscriptionIdentity {
  cacheKey: string;
  identityKey: string;
  languageKey: string;
}

const cache = new Map<string, CacheEntry>();
const POLL_INTERVAL_MS = 1000;
const DISK_CACHE_DIR = 'transcription-cache';
const DISK_CACHE_VERSION = 1;
const MEASUREMENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_MEASURED_FACTOR = 0.1;
const MAX_MEASURED_FACTOR = 5;

let lastMeasured: { factor: number; at: number } | null = null;

export function computeTranscribeTimeoutMs(durationSec: number): number {
  const min = config.brollTranscribeTimeoutMinMs;
  const factor = config.brollTranscribeTimeoutFactor;
  const duration = Number(durationSec) > 0 ? Number(durationSec) : 0;
  const scaled = duration * 1000 * factor;
  return Math.max(min, Math.ceil(scaled));
}

/**
 * Rough transcription duration for the full source file. Uses the factor
 * measured from the last real job when available, otherwise the configured
 * default (0.8). This is always an estimate, shown as "perkiraan" in the UI.
 */
export function getTranscriptionEstimate(durationSec: number): {
  estimated_seconds: number;
  factor: number;
  source: 'measured' | 'config';
} {
  const duration = Number(durationSec) > 0 ? Number(durationSec) : 0;
  const measured =
    lastMeasured && Date.now() - lastMeasured.at < MEASUREMENT_TTL_MS
      ? lastMeasured.factor
      : null;
  const fallback = Number(config.transcribeEstimateFactor) > 0
    ? Number(config.transcribeEstimateFactor)
    : 0.8;
  const factor = measured ?? fallback;
  return {
    estimated_seconds: Math.max(0, Math.round(duration * factor)),
    factor,
    source: measured !== null ? 'measured' : 'config',
  };
}

/** Test/ops helper. */
export function resetTranscriptionEstimate(): void {
  lastMeasured = null;
}

function clampFactor(value: number): number {
  return Math.min(MAX_MEASURED_FACTOR, Math.max(MIN_MEASURED_FACTOR, value));
}

async function fileContentHash(absPath: string): Promise<string> {
  const stat = await fsp.stat(absPath);
  const size = stat.size;
  const hash = crypto.createHash('sha256');
  // Large files: hash first + last 2 MB plus the size (fast, still unique
  // enough to detect a different audio). Small files: hash the whole file.
  const CHUNK = 2 * 1024 * 1024;
  if (size <= 64 * 1024 * 1024) {
    hash.update(await fsp.readFile(absPath));
  } else {
    const handle = await fsp.open(absPath, 'r');
    try {
      const head = Buffer.alloc(CHUNK);
      const headRead = await handle.read(head, 0, CHUNK, 0);
      hash.update(head.subarray(0, headRead.bytesRead));
      const tail = Buffer.alloc(CHUNK);
      const tailRead = await handle.read(tail, 0, CHUNK, size - CHUNK);
      hash.update(tail.subarray(0, tailRead.bytesRead));
      hash.update(String(size));
    } finally {
      await handle.close();
    }
  }
  return hash.digest('hex');
}

function pruneCache(): void {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(key);
  }
}

function diskCachePath(cacheKey: string, userId: number, projectId: number | null): string {
  const fileName = `${crypto.createHash('sha256').update(cacheKey).digest('hex')}.json`;
  return path.join(
    transcriptionCacheUserDir(userId),
    projectId === null ? 'na' : String(projectId),
    fileName,
  );
}

async function readDiskCache(
  cacheKey: string,
  userId: number | null | undefined,
  projectId: number | null | undefined,
): Promise<CacheEntry | null> {
  if (userId === null || userId === undefined) return null;
  const filePath = diskCachePath(cacheKey, userId, projectId ?? null);
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as {
      version?: number;
      expiresAt?: number;
      result?: TranscribeResponse;
    };
    if (parsed?.version !== DISK_CACHE_VERSION) return null;
    if (!parsed.result || typeof parsed.result !== 'object') return null;
    if (!Number.isFinite(parsed.expiresAt) || Number(parsed.expiresAt) <= Date.now()) {
      await fsp.rm(filePath, { force: true }).catch(() => undefined);
      return null;
    }
    return { result: parsed.result, expiresAt: Number(parsed.expiresAt) };
  } catch {
    // Missing/unreadable/corrupt cache is not an error: just transcribe again.
    return null;
  }
}

async function writeDiskCache(
  cacheKey: string,
  userId: number | null | undefined,
  projectId: number | null | undefined,
  entry: CacheEntry,
): Promise<void> {
  if (userId === null || userId === undefined) return;
  const filePath = diskCachePath(cacheKey, userId, projectId ?? null);
  try {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    await fsp.writeFile(
      filePath,
      JSON.stringify({ version: DISK_CACHE_VERSION, expiresAt: entry.expiresAt, result: entry.result }),
      'utf8',
    );
  } catch {
    // Disk cache is best-effort; a write failure must never break generation.
  }
}

/** Directory that holds every cached transcript for one user. */
export function transcriptionCacheUserDir(userId: number): string {
  return path.join(config.storageRoot, DISK_CACHE_DIR, String(userId));
}

/** Directory that holds cached transcripts for one project owned by a user. */
export function transcriptionCacheProjectDir(userId: number, projectId: number): string {
  return path.join(config.storageRoot, DISK_CACHE_DIR, String(userId), String(projectId));
}

/** Remove every cached transcript for one project owned by `userId`. */
export async function removeTranscriptionCacheForProject(
  userId: number,
  projectId: number,
): Promise<void> {
  const dir = transcriptionCacheProjectDir(userId, projectId);
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

/** Remove every cached transcript for one user (account deletion). */
export async function removeTranscriptionCacheForUser(userId: number): Promise<void> {
  const dir = transcriptionCacheUserDir(userId);
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

async function buildIdentity(params: {
  mediaId: number | null;
  relativeFilePath: string;
  language: string;
}): Promise<TranscriptionIdentity> {
  const absPath = config.storageRoot
    ? path.resolve(config.storageRoot, params.relativeFilePath)
    : params.relativeFilePath;
  const whisper = await aiClient.getWhisperInfo();
  let contentHash = 'unknown';
  try {
    contentHash = await fileContentHash(absPath);
  } catch {
    // File may be transient; fall back to path-based key.
    contentHash = `path:${params.relativeFilePath}`;
  }

  // The cache key must include every factor that changes the transcript:
  // media, language, model, compute type and whether word timestamps are on.
  // Both the auto-subtitle and B-roll paths build the key the same way here,
  // so one audio is transcribed once per model/language combination.
  const languageKey = (params.language || 'auto').trim().toLowerCase() || 'auto';
  const identityKey = `${params.mediaId ?? 'na'}|${whisper.model}|${whisper.computeType}|${
    whisper.wordTimestamps ? 'wt1' : 'wt0'
  }|${contentHash}`;
  return { cacheKey: `${identityKey}|${languageKey}`, identityKey, languageKey };
}

export interface TranscribeParams {
  mediaId: number | null;
  relativeFilePath: string;
  language: string;
  durationSec: number;
  /** Owner of the cache entry. Without it, only the in-memory cache is used. */
  userId?: number | null;
  /** Project the media belongs to (cache directory). */
  projectId?: number | null;
  onProgress?: (progress: TranscriptionProgress) => void;
  isCancelled?: () => boolean;
  signal?: AbortSignal;
}

/**
 * Local STT (faster-whisper on this server) is heavy and shares the global
 * lock with export. A hosted STT provider is external and must not take it.
 */
export function isLocalSttProvider(): boolean {
  const provider = String((config as { sttProvider?: string }).sttProvider || 'local').toLowerCase();
  return provider !== 'hosted';
}

export interface GovernedTranscribeParams extends TranscribeParams {
  /** Stable id (e.g. the subtitle job id) so the UI can show queue position. */
  queueId?: string;
}

/**
 * Transcribe through the global heavy lock when STT is local. A cached
 * transcript bypasses the lock; a hosted provider bypasses it entirely.
 */
export async function transcribeWithGovernance(
  params: GovernedTranscribeParams,
): Promise<TranscribeResponse> {
  if (!isLocalSttProvider()) {
    return transcribeWithProgress(params);
  }

  if (!config.mockAi) {
    try {
      const cached = await peekTranscriptionCache({
        mediaId: params.mediaId,
        relativeFilePath: params.relativeFilePath,
        language: params.language,
        userId: params.userId,
        projectId: params.projectId,
      });
      if (cached.cached) return transcribeWithProgress(params);
    } catch {
      // Cache check is best-effort; fall through and transcribe normally.
    }
  }

  const estimate = getTranscriptionEstimate(params.durationSec);
  const id = params.queueId
    ? `subtitle:${params.queueId}`
    : `transcribe:${crypto.randomUUID()}`;

  return enqueueHeavyJob({
    id,
    kind: 'transcribe-local',
    label: 'Transkripsi lokal (Whisper)',
    estimatedMs: Math.max(10_000, estimate.estimated_seconds * 1000),
    run: (ctx) =>
      transcribeWithProgress({
        ...params,
        isCancelled: () => Boolean(params.isCancelled?.()) || ctx.isCancelled(),
      }),
  });
}

/** Check whether a transcript already exists without starting a Whisper job. */
export async function peekTranscriptionCache(params: {
  mediaId: number | null;
  relativeFilePath: string;
  language: string;
  userId?: number | null;
  projectId?: number | null;
}): Promise<{ cached: boolean; expiresAt: number | null }> {
  if (config.mockAi) return { cached: false, expiresAt: null };
  try {
    const identity = await buildIdentity(params);
    pruneCache();
    const memory = cache.get(identity.cacheKey);
    if (memory && memory.expiresAt > Date.now()) {
      return { cached: true, expiresAt: memory.expiresAt };
    }
    const disk = await readDiskCache(identity.cacheKey, params.userId, params.projectId);
    if (disk) return { cached: true, expiresAt: disk.expiresAt };
  } catch {
    // ai-service/whisper info unavailable: treat as not cached.
  }
  return { cached: false, expiresAt: null };
}

export async function transcribeWithProgress(
  params: TranscribeParams,
): Promise<TranscribeResponse> {
  const { mediaId, relativeFilePath, language, durationSec } = params;
  const onProgress = params.onProgress || (() => undefined);

  // Mock mode returns canned text; callers that need real text handle it.
  if (config.mockAi) {
    return aiClient.transcribe(relativeFilePath, language);
  }

  const identity = await buildIdentity({ mediaId, relativeFilePath, language });
  const { cacheKey, identityKey, languageKey } = identity;
  pruneCache();
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    onProgress({ stage: 'Cache transkripsi', progress: 100, etaSeconds: 0, cached: true });
    return cached.result;
  }

  const diskCached = await readDiskCache(cacheKey, params.userId, params.projectId);
  if (diskCached && diskCached.expiresAt > Date.now()) {
    cache.set(cacheKey, diskCached);
    onProgress({ stage: 'Cache transkripsi', progress: 100, etaSeconds: 0, cached: true });
    return diskCached.result;
  }

  if (params.isCancelled?.() || params.signal?.aborted) {
    throw new TranscriptionCancelledError();
  }

  const timeoutMs = computeTranscribeTimeoutMs(durationSec);
  const started = Date.now();
  const jobId = await aiClient.startTranscribeJob(relativeFilePath, language);

  try {
    for (;;) {
      if (params.isCancelled?.() || params.signal?.aborted) {
        await aiClient.cancelTranscribeJob(jobId);
        throw new TranscriptionCancelledError();
      }
      if (Date.now() - started > timeoutMs) {
        await aiClient.cancelTranscribeJob(jobId);
        throw new TranscriptionTimeoutError(timeoutMs);
      }

      const status = await aiClient.getTranscribeJob(jobId);
      onProgress({
        stage: status.stage || 'Mentranskripsi',
        progress: Number(status.progress) || 0,
        etaSeconds: status.eta_seconds ?? null,
      });

      if (status.status === 'done' && status.result) {
        const expiresAt = Date.now() + config.transcribeCacheTtlMs;
        const entry = { result: status.result, expiresAt };
        cache.set(cacheKey, entry);
        // Alias under the detected language so a later forced-language request
        // (e.g. B-roll "id") reuses an earlier auto-detect result that resolved
        // to the same language, instead of re-transcribing the same audio.
        const detected = String(status.result.language || '').trim().toLowerCase();
        if (detected && detected !== languageKey) {
          cache.set(`${identityKey}|${detected}`, entry);
        }

        const elapsedSec = Math.max(0.001, (Date.now() - started) / 1000);
        if (durationSec > 0) {
          lastMeasured = { factor: clampFactor(elapsedSec / durationSec), at: Date.now() };
        }

        await writeDiskCache(cacheKey, params.userId, params.projectId, entry);
        if (detected && detected !== languageKey) {
          await writeDiskCache(`${identityKey}|${detected}`, params.userId, params.projectId, entry);
        }
        return status.result;
      }
      if (status.status === 'failed') {
        throw new Error(status.error || 'Transcription failed');
      }
      if (status.status === 'cancelled') {
        throw new TranscriptionCancelledError();
      }

      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  } catch (err) {
    // Ensure the ai-service job stops when we give up (timeout/cancel/error).
    await aiClient.cancelTranscribeJob(jobId).catch(() => undefined);
    throw err;
  }
}

/** Test/ops helper. */
export function clearTranscriptionCache(): void {
  cache.clear();
}
