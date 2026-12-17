import { config } from '../config/env.js';

/**
 * One global lock for heavy work on a small server (2 vCPU / 4 GB, no GPU).
 *
 * Export (FFmpeg) and LOCAL speech-to-text both go through this queue so only
 * one heavy job runs at a time. Hosted STT (when configured) must NOT use this
 * lock: it does not consume local CPU/RAM.
 *
 * The queue is intentionally in-memory: a restart fails stale export jobs via
 * the existing recovery path and loses in-flight subtitle jobs, both of which
 * the user can retry.
 */

export type HeavyJobKind = 'export' | 'transcribe-local';

export class HeavyQueueFullError extends Error {
  public readonly limit: number;

  constructor(limit: number) {
    super(`Antrean pekerjaan berat penuh (maksimal ${limit}). Coba lagi setelah salah satu pekerjaan selesai.`);
    this.name = 'HeavyQueueFullError';
    this.limit = limit;
  }
}

export class HeavyQueueCancelledError extends Error {
  public readonly jobId: string;

  constructor(jobId: string) {
    super('Pekerjaan dibatalkan.');
    this.name = 'HeavyQueueCancelledError';
    this.jobId = jobId;
  }
}

export interface HeavyJobContext {
  readonly id: string;
  readonly signal: AbortSignal;
  isCancelled(): boolean;
  throwIfCancelled(): void;
}

export interface HeavyJobOptions<T> {
  id: string;
  kind: HeavyJobKind;
  label: string;
  /** Rough duration in ms, used only for the visible ETA. */
  estimatedMs: number;
  run: (ctx: HeavyJobContext) => Promise<T>;
}

export interface HeavyQueueInfo {
  state: 'running' | 'queued' | 'not_found';
  /** 1-based position while queued; 0 while running; null when not found. */
  position: number | null;
  queue_length: number;
  /** Rough seconds until this job starts (or finishes, while running). */
  estimated_wait_seconds: number | null;
}

interface QueueEntry {
  id: string;
  kind: HeavyJobKind;
  label: string;
  estimatedMs: number;
  createdAt: number;
  controller: AbortController;
  cancelled: boolean;
  run: (ctx: HeavyJobContext) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

let running: { entry: QueueEntry; startedAt: number } | null = null;
const waiting: QueueEntry[] = [];
const byId = new Map<string, QueueEntry>();

function maxQueueLength(): number {
  const raw = Number((config as { heavyQueueMaxLength?: number }).heavyQueueMaxLength);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 5;
}

function makeContext(entry: QueueEntry): HeavyJobContext {
  return {
    id: entry.id,
    signal: entry.controller.signal,
    isCancelled: () => entry.cancelled || entry.controller.signal.aborted,
    throwIfCancelled: () => {
      if (entry.cancelled || entry.controller.signal.aborted) {
        throw new HeavyQueueCancelledError(entry.id);
      }
    },
  };
}

function pump(): void {
  if (running || waiting.length === 0) return;

  const entry = waiting.shift()!;
  if (entry.cancelled || entry.controller.signal.aborted) {
    byId.delete(entry.id);
    entry.reject(new HeavyQueueCancelledError(entry.id));
    pump();
    return;
  }

  running = { entry, startedAt: Date.now() };
  const ctx = makeContext(entry);

  void Promise.resolve()
    .then(() => entry.run(ctx))
    .then(
      (value) => {
        entry.resolve(value);
      },
      (error) => {
        entry.reject(error);
      },
    )
    .finally(() => {
      byId.delete(entry.id);
      running = null;
      pump();
    });
}

/** Throw before creating a job when the visible queue is already full. */
export function assertHeavyQueueCapacity(): void {
  const limit = maxQueueLength();
  if (waiting.length >= limit) {
    throw new HeavyQueueFullError(limit);
  }
}

export function enqueueHeavyJob<T>(options: HeavyJobOptions<T>): Promise<T> {
  if (byId.has(options.id)) {
    throw new Error(`Pekerjaan berat dengan id "${options.id}" sudah ada di antrean.`);
  }
  assertHeavyQueueCapacity();

  let resolveFn: (value: unknown) => void = () => undefined;
  let rejectFn: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve as (value: unknown) => void;
    rejectFn = reject;
  });

  const entry: QueueEntry = {
    id: options.id,
    kind: options.kind,
    label: options.label,
    estimatedMs: Math.max(1000, Number(options.estimatedMs) || 0),
    createdAt: Date.now(),
    controller: new AbortController(),
    cancelled: false,
    run: options.run as (ctx: HeavyJobContext) => Promise<unknown>,
    resolve: resolveFn,
    reject: rejectFn,
  };

  byId.set(entry.id, entry);
  waiting.push(entry);
  pump();
  return promise;
}

/**
 * Cancel a queued or running job. A queued job is removed immediately; a
 * running job receives an abort signal (the runner must stop its process and
 * clean its temp files) and releases the slot when it settles.
 */
export function cancelHeavyJob(id: string): boolean {
  const entry = byId.get(id);
  if (!entry) return false;

  entry.cancelled = true;
  try {
    entry.controller.abort();
  } catch {
    // ignore
  }

  if (!running || running.entry !== entry) {
    const index = waiting.indexOf(entry);
    if (index >= 0) waiting.splice(index, 1);
    byId.delete(entry.id);
    entry.reject(new HeavyQueueCancelledError(entry.id));
  }
  return true;
}

export function getHeavyQueueInfo(id: string): HeavyQueueInfo {
  const entry = byId.get(id);
  const queueLength = waiting.length;
  if (!entry) {
    return { state: 'not_found', position: null, queue_length: queueLength, estimated_wait_seconds: null };
  }

  if (running && running.entry === entry) {
    const elapsed = Math.max(0, Date.now() - running.startedAt);
    const remaining = Math.max(0, entry.estimatedMs - elapsed);
    return {
      state: 'running',
      position: 0,
      queue_length: queueLength,
      estimated_wait_seconds: Math.ceil(remaining / 1000),
    };
  }

  const index = waiting.indexOf(entry);
  if (index < 0) {
    return { state: 'not_found', position: null, queue_length: queueLength, estimated_wait_seconds: null };
  }

  let aheadMs = 0;
  if (running) {
    const elapsed = Math.max(0, Date.now() - running.startedAt);
    aheadMs += Math.max(0, running.entry.estimatedMs - elapsed);
  }
  for (let i = 0; i < index; i += 1) {
    aheadMs += waiting[i].estimatedMs;
  }

  return {
    state: 'queued',
    position: index + 1,
    queue_length: queueLength,
    estimated_wait_seconds: Math.ceil(aheadMs / 1000),
  };
}

export function getHeavyQueueStats(): { running: number; waiting: number; max_length: number } {
  return { running: running ? 1 : 0, waiting: waiting.length, max_length: maxQueueLength() };
}

/** Test helper: forget every entry (in-flight runners keep their own state). */
export function resetHeavyQueueForTests(): void {
  for (const entry of waiting) {
    entry.reject(new HeavyQueueCancelledError(entry.id));
  }
  waiting.length = 0;
  if (running) {
    try {
      running.entry.controller.abort();
    } catch {
      // ignore
    }
  }
  running = null;
  byId.clear();
}