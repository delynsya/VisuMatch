import { describe, it, expect } from 'vitest';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  detectVideoFileType,
  sanitizeDisplayName,
  sanitizeOriginalName,
} from '../src/services/userClipService.js';

async function writeTemp(name: string, buffer: Buffer): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'visumatch-clip-'));
  const filePath = path.join(dir, name);
  await fsp.writeFile(filePath, buffer);
  return filePath;
}

function isoBmff(brand: string): Buffer {
  const buffer = Buffer.alloc(16);
  buffer.write('ftyp', 4, 'ascii');
  buffer.write(brand, 8, 'ascii');
  return buffer;
}

describe('User clip content sniffing', () => {
  it('detects MP4 from the ftyp box regardless of filename', async () => {
    const filePath = await writeTemp('renamed.txt', isoBmff('isom'));
    try {
      expect(await detectVideoFileType(filePath)).toEqual({
        extension: '.mp4',
        mimeType: 'video/mp4',
      });
    } finally {
      await fsp.rm(path.dirname(filePath), { recursive: true, force: true });
    }
  });

  it('detects MOV from the qt brand', async () => {
    const filePath = await writeTemp('renamed.bin', isoBmff('qt  '));
    try {
      expect(await detectVideoFileType(filePath)).toEqual({
        extension: '.mov',
        mimeType: 'video/quicktime',
      });
    } finally {
      await fsp.rm(path.dirname(filePath), { recursive: true, force: true });
    }
  });

  it('detects WebM from the EBML signature', async () => {
    const filePath = await writeTemp(
      'renamed.dat',
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00, 0x00, 0x00]),
    );
    try {
      expect(await detectVideoFileType(filePath)).toEqual({
        extension: '.webm',
        mimeType: 'video/webm',
      });
    } finally {
      await fsp.rm(path.dirname(filePath), { recursive: true, force: true });
    }
  });

  it('rejects a text file renamed to .mp4', async () => {
    const filePath = await writeTemp('fake.mp4', Buffer.from('not a video at all'));
    try {
      expect(await detectVideoFileType(filePath)).toBeNull();
    } finally {
      await fsp.rm(path.dirname(filePath), { recursive: true, force: true });
    }
  });
});

describe('User clip name sanitizing', () => {
  it('strips path traversal from original names', () => {
    expect(sanitizeOriginalName('../../evil.mp4')).toBe('evil.mp4');
    expect(sanitizeOriginalName('..\\..\\evil.mp4')).toBe('evil.mp4');
  });

  it('creates a display name without the extension', () => {
    expect(sanitizeDisplayName('My Holiday Clip.mp4')).toBe('My Holiday Clip');
    expect(sanitizeDisplayName('../../x')).toBe('x');
  });
});
