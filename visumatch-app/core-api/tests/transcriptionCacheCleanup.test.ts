import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fsp from 'fs/promises';

const mockConfig = vi.hoisted(() => ({ storageRoot: '', mockAi: false }));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));

// projectController imports these; keep them inert for the deletion test.
const controllerMocks = vi.hoisted(() => ({
  projectFindUnique: vi.fn(),
  timelineDeleteMany: vi.fn(),
  projectDelete: vi.fn(),
  removeTranscriptionCacheForProject: vi.fn(),
}));

vi.mock('../src/utils/prisma.js', () => ({
  prisma: {
    projects: {
      findUnique: controllerMocks.projectFindUnique,
      delete: controllerMocks.projectDelete,
    },
    timeline_EDL: { deleteMany: controllerMocks.timelineDeleteMany },
    $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops as Promise<unknown>[])),
  },
}));
vi.mock('../src/services/brollStorageService.js', () => ({
  collectProjectBrollIds: vi.fn(async () => []),
  cleanupBrollAfterDeletion: vi.fn(async () => undefined),
}));
vi.mock('../src/services/transcriptionService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/transcriptionService.js')>();
  return { ...actual };
});

import {
  transcriptionCacheProjectDir,
  transcriptionCacheUserDir,
  removeTranscriptionCacheForProject,
  removeTranscriptionCacheForUser,
} from '../src/services/transcriptionService.js';
import { deleteProjectHandler } from '../src/controllers/projectController.js';

describe('Transcription cache cleanup helpers', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'visumatch-cache-cleanup-'));
    mockConfig.storageRoot = tempRoot;
  });

  afterEach(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  async function seedCache(userId: number, projectId: number) {
    const dir = path.join(tempRoot, 'transcription-cache', String(userId), String(projectId));
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'entry.json'), '{"lyrics":"synthetic"}');
    return dir;
  }

  it('builds cache dirs inside storage, scoped by user and project', () => {
    expect(transcriptionCacheUserDir(3)).toBe(
      path.join(tempRoot, 'transcription-cache', '3'),
    );
    expect(transcriptionCacheProjectDir(3, 9)).toBe(
      path.join(tempRoot, 'transcription-cache', '3', '9'),
    );
  });

  it('removes a project cache directory', async () => {
    const dir = await seedCache(3, 9);
    await removeTranscriptionCacheForProject(3, 9);
    await expect(fsp.access(dir)).rejects.toThrow();
  });

  it('removes the whole user cache directory (account deletion)', async () => {
    const dirA = await seedCache(3, 9);
    const dirB = await seedCache(3, 10);
    await removeTranscriptionCacheForUser(3);
    await expect(fsp.access(dirA)).rejects.toThrow();
    await expect(fsp.access(dirB)).rejects.toThrow();
    // Other users are untouched.
    const other = await seedCache(4, 9);
    await expect(fsp.access(other)).resolves.toBeUndefined();
  });

  it('deleteProjectHandler removes the cache and editor state (lyrics) for the project', async () => {
    const cacheDir = await seedCache(3, 9);
    const editorDir = path.join(tempRoot, 'project-editor');
    await fsp.mkdir(editorDir, { recursive: true });
    const editorFile = path.join(editorDir, '9.json');
    await fsp.writeFile(editorFile, JSON.stringify({ subtitleSession: { cues: [] } }));

    controllerMocks.projectFindUnique.mockResolvedValue({
      project_id: 9,
      user_id: 3,
      project_name: 'x',
    });
    controllerMocks.timelineDeleteMany.mockResolvedValue({ count: 0 });
    controllerMocks.projectDelete.mockResolvedValue({});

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
    await deleteProjectHandler({ params: { id: '9' }, log: { warn: vi.fn() } } as any, reply);

    await expect(fsp.access(cacheDir)).rejects.toThrow();
    await expect(fsp.access(editorFile)).rejects.toThrow();
  });
});

describe('delete-demo-user script wiring', () => {
  it('references the shared transcription cache helper', async () => {
    const source = await fsp.readFile(
      path.join(process.cwd(), 'src', 'scripts', 'delete-demo-user.ts'),
      'utf8',
    );
    expect(source).toContain('transcriptionCacheUserDir');
    expect(source).toContain("fileCandidates.add(transcriptionCacheUserDir(user.user_id))");
  });

  it('removes the project editor state (which stores subtitle lyrics)', async () => {
    const source = await fsp.readFile(
      path.join(process.cwd(), 'src', 'scripts', 'delete-demo-user.ts'),
      'utf8',
    );
    expect(source).toContain("'project-editor'");
    expect(source).toContain('`${project.project_id}.json`');
  });
});
