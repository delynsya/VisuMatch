import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import os from 'os';
import path from 'path';
import fsp from 'fs/promises';

const mockConfig = vi.hoisted(() => ({ storageRoot: '' }));

vi.mock('../src/config/env.js', () => ({ config: mockConfig }));
vi.mock('../src/utils/prisma.js', () => ({ prisma: {} }));
vi.mock('../src/controllers/authController.js', () => ({
  createAndSendVerificationCode: vi.fn(),
  serializeUser: vi.fn(),
  effectivePlan: vi.fn(),
}));
vi.mock('../src/services/brollStorageService.js', () => ({
  cleanupBrollAfterDeletion: vi.fn(),
  collectProjectBrollIds: vi.fn(),
}));

import { removeProjectArtifacts } from '../src/controllers/accountController.js';

describe('Account deletion removes the transcription cache', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'visumatch-account-'));
    mockConfig.storageRoot = tempRoot;
  });

  afterEach(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  it('removes transcription-cache/<userId>/<projectId> along with project files', async () => {
    const userId = 3;
    const projectId = 9;
    const cacheDir = path.join(tempRoot, 'transcription-cache', String(userId), String(projectId));
    const arollDir = path.join(tempRoot, 'aroll', String(projectId));
    await fsp.mkdir(cacheDir, { recursive: true });
    await fsp.writeFile(path.join(cacheDir, 'entry.json'), '{"lyrics":"synthetic"}');
    await fsp.mkdir(arollDir, { recursive: true });

    const logger = { warn: vi.fn(), info: vi.fn() };
    await removeProjectArtifacts([projectId], userId, logger as any);

    await expect(fsp.access(cacheDir)).rejects.toThrow();
    await expect(fsp.access(arollDir)).rejects.toThrow();
  });

  it('removes the editor state file that stores subtitle lyrics', async () => {
    const userId = 3;
    const projectId = 9;
    const editorDir = path.join(tempRoot, 'project-editor');
    await fsp.mkdir(editorDir, { recursive: true });
    const editorFile = path.join(editorDir, `${projectId}.json`);
    await fsp.writeFile(editorFile, JSON.stringify({ subtitleSession: { cues: [] } }));

    const logger = { warn: vi.fn(), info: vi.fn() };
    await removeProjectArtifacts([projectId], userId, logger as any);

    await expect(fsp.access(editorFile)).rejects.toThrow();
  });
});
