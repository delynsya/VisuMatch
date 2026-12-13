import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Readable } from 'stream';
import os from 'os';
import path from 'path';
import fsp from 'fs/promises';

const mocks = vi.hoisted(() => ({
  mediaCreate: vi.fn(),
  pipelineUpsert: vi.fn(),
  runPipeline: vi.fn(),
  parseFile: vi.fn(),
}));

const mockConfig = vi.hoisted(() => ({ storageRoot: '' }));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));
vi.mock('../src/utils/prisma.js', () => ({
  prisma: {
    media_ARoll: { create: mocks.mediaCreate },
    pipelineStatus: { upsert: mocks.pipelineUpsert },
  },
}));
vi.mock('../src/services/pipelineService.js', () => ({
  pipelineService: { runPipeline: mocks.runPipeline },
}));
vi.mock('music-metadata', () => ({ parseFile: mocks.parseFile }));

import { uploadARollHandler } from '../src/controllers/uploadController.js';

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

describe('Uploading an A-Roll only stores the file', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'visumatch-upload-'));
    mockConfig.storageRoot = tempRoot;
    vi.clearAllMocks();
    mocks.parseFile.mockResolvedValue({ format: { duration: 123.45 } });
    mocks.mediaCreate.mockResolvedValue({ media_id: 5, duration: 123.45 });
    mocks.pipelineUpsert.mockResolvedValue({});
  });

  afterEach(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  const makeRequest = () =>
    ({
      params: { id: '9' },
      user: { userId: 1 },
      file: async () => ({
        filename: 'song.mp3',
        mimetype: 'audio/mpeg',
        file: Readable.from([Buffer.from('fake-audio')]),
      }),
    }) as any;

  it('stores the media and does NOT trigger the pipeline', async () => {
    const reply = fakeReply();
    await uploadARollHandler(makeRequest(), reply);

    expect(reply.statusCode).toBe(201);
    expect(mocks.mediaCreate).toHaveBeenCalledTimes(1);
    const createArgs = mocks.mediaCreate.mock.calls[0][0];
    expect(createArgs.data.project_id).toBe(9);
    expect(createArgs.data.duration).toBe(123.45);

    // No automatic transcription/Gemini/B-Roll search chain.
    expect(mocks.runPipeline).not.toHaveBeenCalled();

    // Stale pipeline state is reset to idle.
    expect(mocks.pipelineUpsert).toHaveBeenCalledTimes(1);
    const upsertArgs = mocks.pipelineUpsert.mock.calls[0][0];
    expect(upsertArgs.update).toMatchObject({ stage: 'idle', status: 'idle' });

    expect(String(reply.body.message)).not.toMatch(/pipeline/i);
  });

  it('keeps the uploaded file on disk', async () => {
    const reply = fakeReply();
    await uploadARollHandler(makeRequest(), reply);

    const stored = path.join(tempRoot, 'aroll', '9', 'song.mp3');
    const stat = await fsp.stat(stored);
    expect(stat.isFile()).toBe(true);
  });
});
