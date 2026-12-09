import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { probeMedia, runFfmpeg } from '../utils/ffmpeg.js';
import { effectivePlan } from './subscriptionService.js';

export interface DetectedClipType {
  extension: '.mp4' | '.webm' | '.mov';
  mimeType: 'video/mp4' | 'video/webm' | 'video/quicktime';
}

export interface UserClipQuota {
  plan: 'free' | 'premium';
  limits: { maxClips: number; maxBytes: number };
  used: { clips: number; bytes: number };
  remaining: { clips: number; bytes: number };
  file_limits: { max_bytes: number; max_duration: number };
}

export interface UserClipDto {
  clip_id: number;
  user_id: number;
  project_id: number;
  original_name: string;
  display_name: string;
  mime_type: string;
  size_bytes: number;
  duration: number;
  width: number | null;
  height: number | null;
  created_at: Date;
  stream_path: string;
  thumbnail_path: string | null;
}

export function userClipStorageDir(userId: number, projectId: number): string {
  return path.join(config.storageRoot, 'user-clips', String(userId), String(projectId));
}

export function userClipRelativePath(userId: number, projectId: number, fileName: string): string {
  return `user-clips/${userId}/${projectId}/${fileName}`;
}

export function resolveStoragePath(relativePath: string): string {
  const root = path.resolve(config.storageRoot);
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new AppError(403, 'INVALID_ASSET_PATH', 'Path aset tidak valid.');
  }
  return resolved;
}

export function sanitizeOriginalName(fileName: string | undefined): string {
  const base = path.basename(String(fileName || 'clip'));
  const cleaned = base.replace(/[^a-zA-Z0-9._ -]/g, '_').replace(/\s+/g, ' ').trim();
  return (cleaned || 'clip').slice(0, 255);
}

export function sanitizeDisplayName(fileName: string | undefined): string {
  const original = sanitizeOriginalName(fileName);
  const withoutExtension = original.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  return (withoutExtension || 'Klip saya').slice(0, 150);
}

/**
 * Detect the real container type from file contents, not from the filename.
 * Only MP4/MOV (ISO BMFF) and WebM/MKV (EBML) are accepted; ffprobe later
 * confirms there is an actual video stream.
 */
export async function detectVideoFileType(filePath: string): Promise<DetectedClipType | null> {
  const handle = await fsp.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(64);
    await handle.read(buffer, 0, 64, 0);

    if (buffer.toString('ascii', 4, 8) === 'ftyp') {
      const brand = buffer.toString('ascii', 8, 12);
      if (brand === 'qt  ') {
        return { extension: '.mov', mimeType: 'video/quicktime' };
      }
      return { extension: '.mp4', mimeType: 'video/mp4' };
    }

    if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
      // Reject Matroska (.mkv); only WebM is supported by browsers.
      if (buffer.toString('latin1').toLowerCase().includes('matroska')) {
        return null;
      }
      return { extension: '.webm', mimeType: 'video/webm' };
    }

    return null;
  } finally {
    await handle.close();
  }
}

export async function generateClipThumbnail(sourcePath: string, destinationPath: string): Promise<boolean> {
  try {
    await runFfmpeg(
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        '0.1',
        '-i',
        sourcePath,
        '-frames:v',
        '1',
        '-vf',
        'scale=320:-2',
        '-q:v',
        '4',
        destinationPath,
      ],
      { timeoutMs: 30000 },
    );
    const stat = await fsp.stat(destinationPath);
    return stat.size > 0;
  } catch {
    await fsp.rm(destinationPath, { force: true }).catch(() => undefined);
    return false;
  }
}

export async function getUserClipQuota(userId: number): Promise<UserClipQuota> {
  const user = await prisma.users.findUnique({
    where: { user_id: userId },
    select: { plan: true, plan_expires_at: true },
  });
  const plan = effectivePlan(user || { plan: 'free' });

  const limits =
    plan === 'premium'
      ? { maxClips: config.premiumMaxUploadClips, maxBytes: config.premiumMaxUploadBytes }
      : { maxClips: config.freeMaxUploadClips, maxBytes: config.freeMaxUploadBytes };

  const aggregate = await prisma.userClip.aggregate({
    where: { user_id: userId },
    _count: { _all: true },
    _sum: { size_bytes: true },
  });

  const usedClips = aggregate._count._all || 0;
  const usedBytes = aggregate._sum.size_bytes || 0;

  return {
    plan,
    limits,
    used: { clips: usedClips, bytes: usedBytes },
    remaining: {
      clips: Math.max(0, limits.maxClips - usedClips),
      bytes: Math.max(0, limits.maxBytes - usedBytes),
    },
    file_limits: {
      max_bytes: config.maxUploadClipBytes,
      max_duration: config.maxUploadClipDuration,
    },
  };
}

export async function assertClipCountAvailable(userId: number): Promise<UserClipQuota> {
  const quota = await getUserClipQuota(userId);
  if (quota.used.clips + 1 > quota.limits.maxClips) {
    throw new AppError(
      403,
      'CLIP_LIMIT_REACHED',
      `Batas jumlah klip unggahan untuk plan ${quota.plan} adalah ${quota.limits.maxClips} klip. Hapus klip lama atau tingkatkan plan.`,
    );
  }
  return quota;
}

export async function assertClipBytesAvailable(
  userId: number,
  incomingBytes: number,
  quota?: UserClipQuota,
): Promise<UserClipQuota> {
  const current = quota || (await getUserClipQuota(userId));
  if (current.used.bytes + incomingBytes > current.limits.maxBytes) {
    const limitMb = Math.round(current.limits.maxBytes / (1024 * 1024));
    throw new AppError(
      403,
      'CLIP_STORAGE_LIMIT',
      `Total ukuran klip unggahan untuk plan ${current.plan} melebihi batas ${limitMb} MB. Hapus klip lama atau tingkatkan plan.`,
    );
  }
  return current;
}

export function buildStoredClipName(extension: string): { id: string; fileName: string; thumbnailName: string } {
  const id = crypto.randomUUID();
  return {
    id,
    fileName: `${id}${extension}`,
    thumbnailName: `${id}.jpg`,
  };
}

export function serializeUserClip(clip: {
  clip_id: number;
  user_id: number;
  project_id: number;
  original_name: string;
  display_name: string;
  mime_type: string;
  size_bytes: number;
  duration: number;
  width: number | null;
  height: number | null;
  created_at: Date;
  thumbnail_path: string | null;
}): UserClipDto {
  return {
    clip_id: clip.clip_id,
    user_id: clip.user_id,
    project_id: clip.project_id,
    original_name: clip.original_name,
    display_name: clip.display_name,
    mime_type: clip.mime_type,
    size_bytes: clip.size_bytes,
    duration: clip.duration,
    width: clip.width,
    height: clip.height,
    created_at: clip.created_at,
    stream_path: `/api/v1/user-clips/${clip.clip_id}/stream`,
    thumbnail_path: clip.thumbnail_path
      ? `/api/v1/user-clips/${clip.clip_id}/thumbnail`
      : null,
  };
}

export async function probeAndValidateClip(tempPath: string): Promise<{
  duration: number;
  width: number | null;
  height: number | null;
}> {
  const probe = await probeMedia(tempPath);
  if (!probe || !probe.hasVideo) {
    throw new AppError(
      422,
      'UNSUPPORTED_MEDIA',
      'File tidak memiliki video yang valid. Gunakan MP4, WebM, atau MOV.',
    );
  }
  if (!probe.duration || probe.duration <= 0) {
    throw new AppError(422, 'INVALID_CLIP_DURATION', 'Durasi klip tidak dapat dibaca.');
  }
  if (probe.duration > config.maxUploadClipDuration + 0.05) {
    const maxMinutes = Math.round((config.maxUploadClipDuration / 60) * 10) / 10;
    throw new AppError(
      422,
      'CLIP_TOO_LONG',
      `Durasi klip melebihi batas ${maxMinutes} menit (${config.maxUploadClipDuration} detik).`,
    );
  }
  return { duration: probe.duration, width: probe.width, height: probe.height };
}

export async function removeUserClipFiles(clip: { file_path: string; thumbnail_path: string | null }): Promise<void> {
  const targets = [clip.file_path, clip.thumbnail_path].filter(Boolean) as string[];
  for (const relative of targets) {
    try {
      await fsp.rm(resolveStoragePath(relative), { force: true });
    } catch {
      // Best-effort cleanup; DB row is the source of truth.
    }
  }
}
