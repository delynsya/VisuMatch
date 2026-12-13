import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  match: vi.fn(),
  projectFindUnique: vi.fn(),
  mediaFindFirst: vi.fn(),
}));

const mockConfig = vi.hoisted(() => ({
  mockAi: false,
  brollMaxConcurrentJobs: 2,
  storageRoot: process.cwd(),
  brollTranscribeTimeoutMinMs: 180000,
  brollTranscribeTimeoutFactor: 8,
  transcribeCacheTtlMs: 86400000,
}));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));
vi.mock('../src/utils/prisma.js', () => ({
  prisma: {
    projects: { findUnique: mocks.projectFindUnique, update: vi.fn() },
    media_ARoll: { findFirst: mocks.mediaFindFirst },
    external_BRoll: { create: vi.fn(), update: vi.fn() },
    timeline_EDL: { create: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    $transaction: vi.fn(async (fn: any) => fn({ timeline_EDL: { create: vi.fn(), deleteMany: vi.fn() }, projects: { update: vi.fn() } })),
  },
}));
vi.mock('../src/services/audioContextMatcher.js', () => ({
  audioContextMatcher: { match: mocks.match },
}));

import {
  autoBrollHandler,
  getAutoBrollJobHandler,
  cancelAutoBrollJobHandler,
} from '../src/controllers/aiBrollController.js';
import { clearBrollJobs } from '../src/services/brollJobStore.js';
import { AppError } from '../src/utils/errors.js';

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

function startRequest(userId = 7) {
  return {
    params: { id: '1' },
    user: { userId },
    isMultipart: () => false,
    body: { contextHint: 'test song' },
  } as any;
}

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('condition not met in time');
}

describe('Auto B-Roll async job', () => {
  beforeEach(() => {
    clearBrollJobs();
    vi.clearAllMocks();
    mocks.projectFindUnique.mockResolvedValue({
      project_id: 1,
      resolution: '1080p',
      ai_settings: null,
    });
    mocks.mediaFindFirst.mockResolvedValue({ media_id: 1 });
  });

  it('returns a job id immediately and reports progress until done', async () => {
    mocks.match.mockImplementation(async (_input: any, hooks: any) => {
      hooks?.onProgress?.({ stage: 'Mentranskripsi', progress: 20, etaSeconds: 10 });
      hooks?.onProgress?.({ stage: 'Memilih klip 1/2', progress: 60, detail: { index: 1, total: 2, query: 'q' } });
      return { success: true, analysis: { undo_token: 't' }, clips: [] };
    });

    const reply = fakeReply();
    await autoBrollHandler(startRequest(), reply);
    expect(reply.statusCode).toBe(202);
    const jobId = (reply.body as any).job_id;
    expect(jobId).toBeTruthy();

    await waitFor(async () => {
      const r = fakeReply();
      await getAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 7 } } as any, r);
      return r.body.status === 'done';
    });

    const statusReply = fakeReply();
    await getAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 7 } } as any, statusReply);
    expect(statusReply.body.progress).toBe(100);
    expect(statusReply.body.result).toBeTruthy();
    expect(statusReply.body.partial.length).toBeGreaterThan(0);
  });

  it('rejects reading another user\'s job', async () => {
    mocks.match.mockResolvedValue({ success: true, analysis: {}, clips: [] });
    const reply = fakeReply();
    await autoBrollHandler(startRequest(7), reply);
    const jobId = (reply.body as any).job_id;
    await waitFor(async () => {
      const r = fakeReply();
      await getAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 7 } } as any, r);
      return r.body.status === 'done';
    });

    let error: unknown = null;
    try {
      await getAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 999 } } as any, fakeReply());
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(404);
  });

  it('reports a conflict instead of overwriting', async () => {
    mocks.match.mockRejectedValue(
      new AppError(409, 'TIMELINE_CONFLICT', 'Rentang sudah berisi klip B-Roll.'),
    );
    const reply = fakeReply();
    await autoBrollHandler(startRequest(), reply);
    const jobId = (reply.body as any).job_id;

    await waitFor(async () => {
      const r = fakeReply();
      await getAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 7 } } as any, r);
      return r.body.status === 'conflict';
    });
    const statusReply = fakeReply();
    await getAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 7 } } as any, statusReply);
    expect(statusReply.body.conflict_message).toContain('klip');
  });

  it('cancels a running job and releases cleanly', async () => {
    let release: (() => void) | null = null;
    mocks.match.mockImplementation(
      (_input: any, hooks: any) =>
        new Promise((resolve) => {
          release = () => resolve({ success: true, analysis: {}, clips: [] });
          hooks?.onProgress?.({ stage: 'Mentranskripsi', progress: 20 });
        }),
    );

    const reply = fakeReply();
    await autoBrollHandler(startRequest(), reply);
    const jobId = (reply.body as any).job_id;

    const cancelReply = fakeReply();
    await cancelAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 7 } } as any, cancelReply);
    expect(cancelReply.body.status).toBe('cancelled');

    release?.();
    await waitFor(async () => {
      const r = fakeReply();
      await getAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 7 } } as any, r);
      return r.body.status === 'cancelled';
    });
  });

  it('rejects a second job while one is still running', async () => {
    let release: (() => void) | null = null;
    mocks.match.mockImplementation(
      (_input: any) =>
        new Promise((resolve) => {
          release = () => resolve({ success: true, analysis: {}, clips: [] });
        }),
    );

    const firstReply = fakeReply();
    await autoBrollHandler(startRequest(), firstReply);
    expect(firstReply.statusCode).toBe(202);

    let error: unknown = null;
    try {
      await autoBrollHandler(startRequest(), fakeReply());
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).statusCode).toBe(409);
    expect((error as AppError).code).toBe('JOB_IN_PROGRESS');

    release?.();
    await waitFor(async () => {
      const r = fakeReply();
      const jobId = (firstReply.body as any).job_id;
      await getAutoBrollJobHandler({ params: { id: '1', jobId }, user: { userId: 7 } } as any, r);
      return r.body.status === 'done';
    });
  });
});
