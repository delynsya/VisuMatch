import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

const mockConfig = vi.hoisted(() => ({
  heavyQueueMaxLength: 2,
  ffmpegPath: process.execPath,
  ffprobePath: 'ffprobe',
  exportLowPriority: false,
}));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));

import {
  enqueueHeavyJob,
  cancelHeavyJob,
  getHeavyQueueInfo,
  getHeavyQueueStats,
  resetHeavyQueueForTests,
  HeavyQueueCancelledError,
  HeavyQueueFullError,
} from '../src/services/heavyQueue.js';
import { runFfmpeg, FfmpegTimeoutError } from '../src/utils/ffmpeg.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 7));
}

describe('Global heavy queue', () => {
  beforeEach(() => {
    mockConfig.heavyQueueMaxLength = 2;
    resetHeavyQueueForTests();
  });

  afterEach(() => {
    resetHeavyQueueForTests();
  });

  it('runs one job at a time and rejects when the waiting queue is full', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const third = deferred<void>();

    const p1 = enqueueHeavyJob({
      id: 'job-1',
      kind: 'export',
      label: 'first',
      estimatedMs: 1000,
      run: () => first.promise,
    });
    await tick();
    expect(getHeavyQueueStats().running).toBe(1);

    const p2 = enqueueHeavyJob({
      id: 'job-2',
      kind: 'export',
      label: 'second',
      estimatedMs: 1000,
      run: () => second.promise,
    });
    const p3 = enqueueHeavyJob({
      id: 'job-3',
      kind: 'export',
      label: 'third',
      estimatedMs: 1000,
      run: () => third.promise,
    });

    expect(getHeavyQueueStats().waiting).toBe(2);
    expect(() =>
      enqueueHeavyJob({
        id: 'job-4',
        kind: 'export',
        label: 'fourth',
        estimatedMs: 1000,
        run: async () => undefined,
      }),
    ).toThrow(HeavyQueueFullError);

    first.resolve();
    await tick();
    second.resolve();
    await tick();
    third.resolve();
    await Promise.all([p1, p2, p3]);
    expect(getHeavyQueueStats()).toEqual({ running: 0, waiting: 0, max_length: 2 });
  });

  it('reports 1-based position and an estimated wait while queued', async () => {
    const first = deferred<void>();
    const p1 = enqueueHeavyJob({
      id: 'eta-1',
      kind: 'export',
      label: 'first',
      estimatedMs: 10_000,
      run: () => first.promise,
    });
    await tick();

    const p2 = enqueueHeavyJob({
      id: 'eta-2',
      kind: 'transcribe-local',
      label: 'second',
      estimatedMs: 5000,
      run: async () => undefined,
    });
    const p3 = enqueueHeavyJob({
      id: 'eta-3',
      kind: 'transcribe-local',
      label: 'third',
      estimatedMs: 5000,
      run: async () => undefined,
    });

    const secondInfo = getHeavyQueueInfo('eta-2');
    expect(secondInfo.state).toBe('queued');
    expect(secondInfo.position).toBe(1);
    expect(secondInfo.queue_length).toBe(2);
    expect(secondInfo.estimated_wait_seconds).toBeGreaterThan(0);

    const thirdInfo = getHeavyQueueInfo('eta-3');
    expect(thirdInfo.position).toBe(2);
    expect(thirdInfo.estimated_wait_seconds).toBeGreaterThanOrEqual(
      secondInfo.estimated_wait_seconds!,
    );

    first.resolve();
    await p1;
    await p2;
    await p3;
  });

  it('cancelling a queued job removes it, releases its place, and rejects clearly', async () => {
    const first = deferred<void>();
    const p1 = enqueueHeavyJob({
      id: 'cancel-running',
      kind: 'export',
      label: 'first',
      estimatedMs: 5000,
      run: () => first.promise,
    });
    await tick();

    const p2 = enqueueHeavyJob({
      id: 'cancel-waiting',
      kind: 'transcribe-local',
      label: 'second',
      estimatedMs: 5000,
      run: async () => undefined,
    });

    expect(cancelHeavyJob('cancel-waiting')).toBe(true);
    await expect(p2).rejects.toBeInstanceOf(HeavyQueueCancelledError);
    expect(getHeavyQueueInfo('cancel-waiting').state).toBe('not_found');
    expect(getHeavyQueueStats().waiting).toBe(0);

    first.resolve();
    await p1;
  });

  it('cancelling a running job cleans its temporary files and releases the slot', async () => {
    const started = deferred<void>();
    let tempDir: string | null = null;

    const p1 = enqueueHeavyJob({
      id: 'cancel-cleanup',
      kind: 'export',
      label: 'temp cleanup',
      estimatedMs: 10_000,
      run: async (ctx) => {
        tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'visumatch-heavy-'));
        await fsp.writeFile(path.join(tempDir, 'clip.mp4'), 'temporary');
        started.resolve();
        try {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 10_000);
            ctx.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(new HeavyQueueCancelledError(ctx.id));
              },
              { once: true },
            );
          });
        } finally {
          await fsp.rm(tempDir!, { recursive: true, force: true });
        }
      },
    });

    await started.promise;
    const dir = tempDir!;
    await fsp.access(path.join(dir, 'clip.mp4'));
    expect(cancelHeavyJob('cancel-cleanup')).toBe(true);
    await expect(p1).rejects.toBeInstanceOf(HeavyQueueCancelledError);
    await expect(fsp.access(dir)).rejects.toBeTruthy();
    expect(getHeavyQueueStats().running).toBe(0);
  });

  it('a timeout kills the child process and frees the slot for the next job', async () => {
    const scriptPath = path.join(os.tmpdir(), `visumatch-timeout-${process.pid}.cjs`);
    const pidPath = path.join(os.tmpdir(), `visumatch-timeout-${process.pid}.pid`);
    await fsp.writeFile(
      scriptPath,
      [
        "const fs = require('fs');",
        `fs.writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));`,
        'setTimeout(() => {}, 15000);',
      ].join('\n'),
      'utf8',
    );

    try {
      const timedOut = deferred<unknown>();
      const p1 = enqueueHeavyJob({
        id: 'timeout-job',
        kind: 'export',
        label: 'timeout',
        estimatedMs: 1000,
        run: () =>
          runFfmpeg([scriptPath], { timeoutMs: 2000 }).catch((err) => {
            timedOut.resolve(err);
            throw err;
          }),
      });

      const error = await timedOut.promise;
      expect(error).toBeInstanceOf(FfmpegTimeoutError);
      await expect(p1).rejects.toBeInstanceOf(FfmpegTimeoutError);

      const pid = Number(await fsp.readFile(pidPath, 'utf8'));
      expect(Number.isFinite(pid)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(() => process.kill(pid, 0)).toThrow();

      const next = await enqueueHeavyJob({
        id: 'after-timeout',
        kind: 'export',
        label: 'next',
        estimatedMs: 1000,
        run: async () => 'ok',
      });
      expect(next).toBe('ok');
    } finally {
      await fsp.rm(scriptPath, { force: true });
      await fsp.rm(pidPath, { force: true });
    }
  });
});