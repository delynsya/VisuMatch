import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
}));

vi.mock('../src/middlewares/auth.js', () => ({
  authenticate: async (request: any) => {
    request.user = { userId: Number(request.headers['x-test-user']) || 0 };
  },
  authorizeRole: () => async () => undefined,
  checkProjectOwnership: async () => undefined,
}));

vi.mock('../src/utils/prisma.js', () => ({
  prisma: {
    exportJob: {
      findUnique: mocks.findUnique,
      update: mocks.update,
    },
  },
}));

import { buildApp } from '../src/app.js';

describe('POST /exports/:jobId/cancel ownership', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    mocks.findUnique.mockReset();
    mocks.update.mockReset();
  });

  it('rejects a different user with 403 and never touches the job', async () => {
    mocks.findUnique.mockResolvedValue({
      job_id: 10,
      status: 'queued',
      file_path: null,
      project: { user_id: 1 },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/exports/10/cancel',
      headers: { 'x-test-user': '2' },
    });

    expect(res.statusCode).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('returns 404 for a job that does not exist', async () => {
    mocks.findUnique.mockResolvedValue(null);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/exports/999/cancel',
      headers: { 'x-test-user': '1' },
    });

    expect(res.statusCode).toBe(404);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('allows the owner to cancel a queued job', async () => {
    mocks.findUnique
      .mockResolvedValueOnce({
        job_id: 10,
        status: 'queued',
        file_path: null,
        project: { user_id: 1 },
      })
      .mockResolvedValueOnce({
        job_id: 10,
        status: 'cancelled',
        file_path: null,
        project: { user_id: 1 },
      });
    mocks.update.mockResolvedValue({});

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/exports/10/cancel',
      headers: { 'x-test-user': '1' },
    });

    expect(res.statusCode).toBe(200);
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(res.json().job.status).toBe('cancelled');
  });
});