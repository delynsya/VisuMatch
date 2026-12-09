import { FastifyRequest, FastifyReply } from 'fastify';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { pipeline } from 'stream/promises';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { renameUserClipSchema } from '../schemas/index.js';
import {
  assertClipBytesAvailable,
  assertClipCountAvailable,
  buildStoredClipName,
  detectVideoFileType,
  generateClipThumbnail,
  getUserClipQuota,
  probeAndValidateClip,
  removeUserClipFiles,
  resolveStoragePath,
  sanitizeDisplayName,
  sanitizeOriginalName,
  serializeUserClip,
  userClipRelativePath,
  userClipStorageDir,
} from '../services/userClipService.js';

function maxUploadMegabytes(): number {
  return Math.round(config.maxUploadClipBytes / (1024 * 1024));
}

export async function uploadUserClipHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);
  if (Number.isNaN(projectId)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'Project ID must be a valid number');
  }

  const userId = request.user!.userId;

  // Count quota can be checked before streaming the file.
  await assertClipCountAvailable(userId);

  let data;
  try {
    data = await request.file({
      limits: { fileSize: config.maxUploadClipBytes },
    });
  } catch (err: any) {
    if (err?.statusCode === 413 || err?.code === 'FST_REQ_FILE_TOO_LARGE') {
      throw new AppError(
        413,
        'FILE_TOO_LARGE',
        `Ukuran file melebihi batas ${maxUploadMegabytes()} MB.`,
      );
    }
    throw err;
  }

  if (!data) {
    throw new AppError(400, 'FILE_NOT_FOUND', 'No file was uploaded');
  }

  const tempDir = path.join(config.storageRoot, 'user-clips', '_tmp');
  await fsp.mkdir(tempDir, { recursive: true });
  const tempPath = path.join(tempDir, `${crypto.randomUUID()}.upload`);

  let finalPath: string | null = null;
  let thumbnailPath: string | null = null;

  try {
    await pipeline(data.file, fs.createWriteStream(tempPath));

    if (data.file.truncated) {
      throw new AppError(
        413,
        'FILE_TOO_LARGE',
        `Ukuran file melebihi batas ${maxUploadMegabytes()} MB.`,
      );
    }

    const stat = await fsp.stat(tempPath);
    if (stat.size <= 0) {
      throw new AppError(422, 'EMPTY_FILE', 'File yang diunggah kosong.');
    }

    const detected = await detectVideoFileType(tempPath);
    if (!detected) {
      throw new AppError(
        422,
        'UNSUPPORTED_MEDIA',
        'Format file tidak didukung. Gunakan video MP4, WebM, atau MOV.',
      );
    }

    const probe = await probeAndValidateClip(tempPath);
    const quota = await assertClipBytesAvailable(userId, stat.size);

    const names = buildStoredClipName(detected.extension);
    const directory = userClipStorageDir(userId, projectId);
    await fsp.mkdir(directory, { recursive: true });

    finalPath = path.join(directory, names.fileName);
    await fsp.rename(tempPath, finalPath);

    const thumbnailAbsolute = path.join(directory, names.thumbnailName);
    const hasThumbnail = await generateClipThumbnail(finalPath, thumbnailAbsolute);
    thumbnailPath = hasThumbnail
      ? userClipRelativePath(userId, projectId, names.thumbnailName)
      : null;

    const clip = await prisma.userClip.create({
      data: {
        user_id: userId,
        project_id: projectId,
        original_name: sanitizeOriginalName(data.filename),
        display_name: sanitizeDisplayName(data.filename),
        file_path: userClipRelativePath(userId, projectId, names.fileName),
        thumbnail_path: thumbnailPath,
        mime_type: detected.mimeType,
        size_bytes: Math.round(stat.size),
        duration: Math.round(probe.duration * 100) / 100,
        width: probe.width,
        height: probe.height,
      },
    });

    return reply.status(201).send({
      clip: serializeUserClip(clip),
      quota: await getUserClipQuota(userId),
    });
  } catch (err) {
    await fsp.rm(tempPath, { force: true }).catch(() => undefined);
    if (finalPath) {
      await fsp.rm(finalPath, { force: true }).catch(() => undefined);
    }
    if (thumbnailPath) {
      try {
        await fsp.rm(resolveStoragePath(thumbnailPath), { force: true });
      } catch {
        // ignore
      }
    }
    throw err;
  }
}

export async function listUserClipsHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);
  if (Number.isNaN(projectId)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'Project ID must be a valid number');
  }

  const userId = request.user!.userId;
  const clips = await prisma.userClip.findMany({
    where: { user_id: userId, project_id: projectId },
    orderBy: { created_at: 'desc' },
  });

  return reply.send({
    clips: clips.map(serializeUserClip),
    quota: await getUserClipQuota(userId),
  });
}

export async function renameUserClipHandler(request: FastifyRequest, reply: FastifyReply) {
  const { clipId } = request.params as { clipId: string };
  const id = parseInt(clipId, 10);
  if (Number.isNaN(id)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'clipId must be a valid number');
  }

  const parseResult = renameUserClipSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const userId = request.user!.userId;
  const clip = await prisma.userClip.findUnique({ where: { clip_id: id } });
  if (!clip || clip.user_id !== userId) {
    throw new AppError(404, 'CLIP_NOT_FOUND', 'Klip tidak ditemukan');
  }

  const updated = await prisma.userClip.update({
    where: { clip_id: id },
    data: { display_name: parseResult.data.display_name },
  });

  return reply.send({ clip: serializeUserClip(updated) });
}

export async function deleteUserClipHandler(request: FastifyRequest, reply: FastifyReply) {
  const { clipId } = request.params as { clipId: string };
  const id = parseInt(clipId, 10);
  if (Number.isNaN(id)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'clipId must be a valid number');
  }

  const userId = request.user!.userId;
  const clip = await prisma.userClip.findUnique({
    where: { clip_id: id },
    include: { _count: { select: { timelines: true } } },
  });
  if (!clip || clip.user_id !== userId) {
    throw new AppError(404, 'CLIP_NOT_FOUND', 'Klip tidak ditemukan');
  }

  const rawForce = (request.query as { force?: string })?.force;
  const force = String(rawForce || '').toLowerCase() === 'true' || String(rawForce) === '1';
  const usageCount = clip._count.timelines;

  if (usageCount > 0 && !force) {
    return reply.status(409).send({
      error: {
        code: 'CLIP_IN_USE',
        message:
          'Klip ini masih dipakai di timeline. Konfirmasi untuk menghapus klip dari timeline lalu menghapus unggahannya.',
        usage_count: usageCount,
      },
    });
  }

  let removedTimelineClips = 0;
  await prisma.$transaction(async (tx) => {
    if (usageCount > 0) {
      const removed = await tx.timeline_EDL.deleteMany({ where: { user_clip_id: id } });
      removedTimelineClips = removed.count;
    }
    await tx.userClip.delete({ where: { clip_id: id } });
    await tx.projects.update({
      where: { project_id: clip.project_id },
      data: { updated_at: new Date() },
    });
  });

  await removeUserClipFiles(clip);

  return reply.send({
    success: true,
    clip_id: id,
    removed_timeline_clips: removedTimelineClips,
  });
}

export async function streamUserClipHandler(request: FastifyRequest, reply: FastifyReply) {
  const { clipId } = request.params as { clipId: string };
  const id = parseInt(clipId, 10);
  if (Number.isNaN(id)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'clipId must be a valid number');
  }

  const clip = await prisma.userClip.findUnique({ where: { clip_id: id } });
  if (!clip || clip.user_id !== request.user!.userId) {
    throw new AppError(404, 'CLIP_NOT_FOUND', 'Klip tidak ditemukan');
  }

  const targetFilePath = resolveStoragePath(clip.file_path);
  let stats;
  try {
    stats = await fsp.stat(targetFilePath);
  } catch {
    throw new AppError(404, 'FILE_NOT_FOUND', 'File klip tidak ditemukan di server');
  }

  const fileSize = stats.size;
  const range = request.headers.range;

  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Content-Disposition', `inline; filename="user-clip-${clip.clip_id}"`);

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    if (
      Number.isNaN(start) ||
      start >= fileSize ||
      (parts[1] && (Number.isNaN(end) || end < start || end >= fileSize))
    ) {
      reply.header('Content-Range', `bytes */${fileSize}`);
      return reply.status(416).send('Requested Range Not Satisfiable');
    }

    const chunksize = end - start + 1;
    reply.status(206);
    reply.headers({
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunksize,
      'Content-Type': clip.mime_type,
    });
    return reply.send(fs.createReadStream(targetFilePath, { start, end }));
  }

  reply.status(200);
  reply.headers({
    'Accept-Ranges': 'bytes',
    'Content-Length': fileSize,
    'Content-Type': clip.mime_type,
  });
  return reply.send(fs.createReadStream(targetFilePath));
}

export async function thumbnailUserClipHandler(request: FastifyRequest, reply: FastifyReply) {
  const { clipId } = request.params as { clipId: string };
  const id = parseInt(clipId, 10);
  if (Number.isNaN(id)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'clipId must be a valid number');
  }

  const clip = await prisma.userClip.findUnique({ where: { clip_id: id } });
  if (!clip || clip.user_id !== request.user!.userId) {
    throw new AppError(404, 'CLIP_NOT_FOUND', 'Klip tidak ditemukan');
  }
  if (!clip.thumbnail_path) {
    throw new AppError(404, 'THUMBNAIL_NOT_FOUND', 'Thumbnail tidak tersedia');
  }

  const targetFilePath = resolveStoragePath(clip.thumbnail_path);
  let stats;
  try {
    stats = await fsp.stat(targetFilePath);
  } catch {
    throw new AppError(404, 'THUMBNAIL_NOT_FOUND', 'Thumbnail tidak ditemukan di server');
  }

  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('Content-Type', 'image/jpeg');
  reply.header('Content-Length', stats.size);
  reply.header('Cache-Control', 'private, max-age=3600');
  return reply.send(fs.createReadStream(targetFilePath));
}
