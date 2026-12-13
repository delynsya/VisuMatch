import crypto from 'crypto';

/**
 * In-memory store for async auto B-Roll generation jobs (mirrors the subtitle
 * job store). Reads are scoped by project + user so one user can never read
 * another user's job.
 */

export type BrollJobStatus =
  | 'queued'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'conflict';

export interface BrollJobPartial {
  index: number;
  total: number;
  query: string;
  title?: string;
  provider?: string;
}

export interface BrollJob {
  id: string;
  projectId: number;
  userId: number;
  status: BrollJobStatus;
  progress: number;
  stage: string;
  etaSeconds: number | null;
  error: string | null;
  conflictMessage: string | null;
  result: unknown;
  partial: BrollJobPartial[];
  createdAt: number;
  cancelled: boolean;
}

const DEFAULT_TTL_MS = 30 * 60 * 1000;
const store = new Map<string, BrollJob>();

function prune(now = Date.now(), ttlMs = DEFAULT_TTL_MS): void {
  for (const [id, job] of store) {
    if (now - job.createdAt > ttlMs) store.delete(id);
  }
}

export function createBrollJob(params: { projectId: number; userId: number }): BrollJob {
  prune();
  const job: BrollJob = {
    id: crypto.randomUUID(),
    projectId: params.projectId,
    userId: params.userId,
    status: 'queued',
    progress: 0,
    stage: 'Menunggu antrean',
    etaSeconds: null,
    error: null,
    conflictMessage: null,
    result: null,
    partial: [],
    createdAt: Date.now(),
    cancelled: false,
  };
  store.set(job.id, job);
  return job;
}

export function getBrollJob(id: string, projectId: number, userId: number): BrollJob | null {
  prune();
  const job = store.get(String(id || ''));
  if (!job) return null;
  if (job.projectId !== projectId) return null;
  if (job.userId !== userId) return null;
  return job;
}

/**
 * A project may only have one generate job in flight at a time. This stops
 * double-clicks and two tabs from racing two transcriptions/downloads.
 */
export function findActiveJobByProject(projectId: number, userId: number): BrollJob | null {
  prune();
  for (const job of store.values()) {
    if (job.projectId !== projectId) continue;
    if (job.userId !== userId) continue;
    if (job.cancelled) continue;
    if (job.status === 'queued' || job.status === 'running') return job;
  }
  return null;
}

export function updateBrollJob(
  id: string,
  patch: Partial<
    Pick<
      BrollJob,
      'status' | 'progress' | 'stage' | 'etaSeconds' | 'error' | 'conflictMessage' | 'result' | 'partial'
    >
  >,
): void {
  const job = store.get(id);
  if (!job) return;
  Object.assign(job, patch);
}

export function cancelBrollJob(id: string): void {
  const job = store.get(id);
  if (!job) return;
  job.cancelled = true;
  if (job.status !== 'done' && job.status !== 'failed') {
    job.status = 'cancelled';
    job.stage = 'Dibatalkan';
  }
}

export function serializeBrollJob(job: BrollJob) {
  return {
    job_id: job.id,
    status: job.status,
    progress: job.progress,
    stage: job.stage,
    eta_seconds: job.etaSeconds,
    error: job.error,
    conflict_message: job.conflictMessage,
    result: job.result,
    partial: job.partial,
  };
}

export function clearBrollJobs(): void {
  store.clear();
}
