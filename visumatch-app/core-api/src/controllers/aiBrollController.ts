import { FastifyRequest, FastifyReply } from 'fastify';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { pipeline } from 'stream/promises';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { audioContextMatcher } from '../services/audioContextMatcher.js';
import { debugLog } from '../utils/debugLog.js';

const ALLOWED_EXTENSIONS = new Set(['.mp3', '.wav', '.mp4', '.m4a', '.mov', '.webm', '.ogg']);
const ALLOWED_ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1']);

interface UploadedFileInfo {
  absolutePath: string;
  relativePath: string;
  originalFileName: string;
}

function parseDuration(value: unknown, fallback = 30): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.max(parsed, 3), 3600);
}

function defaultAspectRatio(resolution?: string | null): string {
  if (resolution === '720p') return '9:16';
  if (resolution === '1:1') return '1:1';
  return '16:9';
}

function parseNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function parseBoolean(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

export async function autoBrollHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);

  if (Number.isNaN(projectId)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'Project ID must be a valid number');
  }

  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
    include: { ai_settings: true },
  });

  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  const fields: Record<string, string> = {};
  let uploadedFile: UploadedFileInfo | undefined;

  if (request.isMultipart()) {
    for await (const part of request.parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'file' || uploadedFile) {
          part.file.resume();
          continue;
        }

        const originalFileName = part.filename || 'audio-upload';
        const extension = path.extname(originalFileName).toLowerCase();

        if (!ALLOWED_EXTENSIONS.has(extension)) {
          part.file.resume();
          throw new AppError(
            422,
            'UNSUPPORTED_MEDIA',
            'Format file tidak didukung. Gunakan .mp3, .wav, atau .mp4.'
          );
        }

        const sanitizedBase = path
          .basename(originalFileName, extension)
          .replace(/[^a-zA-Z0-9._-]/g, '_')
          .slice(0, 120);

        const storedFileName = `${Date.now()}-${sanitizedBase || 'audio'}${extension}`;
        const projectStorageDir = path.join(config.storageRoot, 'audio-context', String(projectId));
        await fsp.mkdir(projectStorageDir, { recursive: true });

        const absolutePath = path.join(projectStorageDir, storedFileName);
        await pipeline(part.file, fs.createWriteStream(absolutePath));

        if (part.file.truncated) {
          await fsp.unlink(absolutePath).catch(() => undefined);
          throw new AppError(413, 'FILE_TOO_LARGE', 'Ukuran file melebihi batas unggahan.');
        }

        uploadedFile = {
          absolutePath,
          relativePath: `audio-context/${projectId}/${storedFileName}`,
          originalFileName,
        };
      } else {
        fields[part.fieldname] = String(part.value ?? '').trim();
      }
    }
  } else {
    const body = (request.body || {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(body)) {
      fields[key] = String(value ?? '').trim();
    }
  }

  const contextHint =
    fields.contextHint || fields.context_hint || fields.manualContextHint || fields.song_title || '';
  const requestedAspectRatio = fields.aspectRatio || fields.aspect_ratio || '';
  const aspectRatio = ALLOWED_ASPECT_RATIOS.has(requestedAspectRatio)
    ? requestedAspectRatio
    : defaultAspectRatio(project.resolution);

  const rangeStart = parseNumber(fields.rangeStart ?? fields.range_start, 0, 0, 3600);
  const rawRangeEnd = fields.rangeEnd ?? fields.range_end;
  const rangeEnd =
    rawRangeEnd !== undefined && rawRangeEnd !== ''
      ? parseNumber(rawRangeEnd, 0, 0, 3600)
      : undefined;
  const maxClips = Math.round(parseNumber(fields.maxClips ?? fields.max_clips, 12, 1, 60));
  const minClipDuration = parseNumber(
    fields.minClipDuration ?? fields.min_clip_duration,
    3,
    1,
    20
  );
  const maxClipDuration = Math.max(
    minClipDuration,
    parseNumber(fields.maxClipDuration ?? fields.max_clip_duration, 6, 2, 30)
  );
  const append = parseBoolean(fields.append, false);

  debugLog('auto-broll-request', 'received upload/fields', {
    projectId,
    uploadedFileName: uploadedFile?.originalFileName || null,
    fields,
    contextHint,
    aspectRatio,
    rangeStart,
    rangeEnd,
    maxClips,
    minClipDuration,
    maxClipDuration,
    append,
  });

  if (!uploadedFile && contextHint.trim().length < 2) {
    throw new AppError(
      422,
      'MISSING_AUDIO_CONTEXT',
      'Unggah file audio/video atau isi judul lagu/suasana (contoh: "Tokyo Drift - High Energy").'
    );
  }

  try {
    const result = await audioContextMatcher.match({
      projectId,
      absoluteFilePath: uploadedFile?.absolutePath,
      relativeFilePath: uploadedFile?.relativePath,
      originalFileName: uploadedFile?.originalFileName,
      manualContextHint: contextHint || undefined,
      aspectRatio,
      durationHint: parseDuration(fields.duration),
      language: fields.language || project.ai_settings?.language || 'id',
      rangeStart,
      rangeEnd,
      maxClips,
      minClipDuration,
      maxClipDuration,
      append,
    });

    return reply.status(201).send(result);
  } catch (err) {
    if (uploadedFile) {
      await fsp.unlink(uploadedFile.absolutePath).catch(() => undefined);
    }
    throw err;
  }
}
