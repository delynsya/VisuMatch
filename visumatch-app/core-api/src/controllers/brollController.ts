import fs from 'fs';
import fsp from 'fs/promises';
import { FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { AppError } from '../utils/errors.js';
import {
  assertBrollOwnership,
  brollMimeType,
  resolveBrollStoragePath,
} from '../services/brollAssetService.js';
import { createBrollStreamToken, verifyBrollStreamToken } from '../services/brollStreamToken.js';

export type ParsedRange = { start: number; end: number } | null | 'invalid';

/**
 * Parse a single HTTP Range header. Returns null when no range was requested
 * (serve the whole file) and 'invalid' when the request must be answered 416.
 */
export function parseRangeHeader(range: string | undefined, size: number): ParsedRange {
  if (!range) return null;
  const match = String(range).trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return 'invalid';

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'invalid';

  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isInteger(start) || start < 0 || start >= size) return 'invalid';

  const end = rawEnd ? Number(rawEnd) : size - 1;
  if (!Number.isInteger(end) || end < start) return 'invalid';

  return { start, end: Math.min(end, size - 1) };
}

async function loadLocalBrollRow(brollId: number) {
  const row = await prisma.external_BRoll.findUnique({
    where: { b_roll_id: brollId },
    select: { b_roll_id: true, preview_path: true, storage_path: true, title: true },
  });
  if (!row) {
    throw new AppError(404, 'BROLL_NOT_FOUND', 'Klip B-Roll tidak ditemukan.');
  }
  const relative = row.preview_path || row.storage_path;
  if (!relative) {
    throw new AppError(409, 'BROLL_NOT_LOCAL', 'Klip ini belum tersedia sebagai file lokal.');
  }
  const absolute = resolveBrollStoragePath(relative);
  try {
    await fsp.access(absolute);
  } catch {
    throw new AppError(404, 'BROLL_FILE_MISSING', 'File klip tidak ditemukan di server.');
  }
  return { row, absolute };
}

export async function getBrollStreamTokenHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const brollId = parseInt(id, 10);
  if (!Number.isInteger(brollId) || brollId <= 0) {
    throw new AppError(400, 'INVALID_PARAMETER', 'ID klip tidak valid.');
  }

  const userId = request.user!.userId;
  // Ownership is verified both here and again when the stream is requested.
  await assertBrollOwnership(brollId, userId);
  await loadLocalBrollRow(brollId);

  const { token, expiresAt } = createBrollStreamToken(brollId, userId);
  return reply.send({
    token,
    url: `/api/v1/b-roll/${brollId}/stream?token=${encodeURIComponent(token)}`,
    expires_at: new Date(expiresAt).toISOString(),
  });
}

export async function streamBrollHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const brollId = parseInt(id, 10);
  if (!Number.isInteger(brollId) || brollId <= 0) {
    throw new AppError(400, 'INVALID_PARAMETER', 'ID klip tidak valid.');
  }

  const { token } = request.query as { token?: string };
  const payload = verifyBrollStreamToken(String(token || ''));
  if (!payload || payload.brollId !== brollId) {
    throw new AppError(401, 'INVALID_STREAM_TOKEN', 'Token stream tidak valid atau sudah kedaluwarsa.');
  }

  // Re-check ownership with the user bound into the signed token.
  await assertBrollOwnership(brollId, payload.userId);

  const { absolute } = await loadLocalBrollRow(brollId);
  const stats = await fsp.stat(absolute);
  const fileSize = stats.size;
  const contentType = brollMimeType(absolute);
  const parsed = parseRangeHeader(request.headers.range, fileSize);

  const baseHeaders: Record<string, string | number> = {
    'Accept-Ranges': 'bytes',
    'Content-Type': contentType,
    'Cache-Control': 'private, max-age=300',
    'Content-Disposition': 'inline',
  };

  if (parsed === 'invalid') {
    reply.status(416);
    reply.header('Content-Range', `bytes */${fileSize}`);
    reply.header('Cache-Control', 'private, no-store');
    return reply.send('Requested Range Not Satisfiable');
  }

  if (parsed) {
    const { start, end } = parsed;
    reply.status(206);
    reply.headers({
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Content-Length': end - start + 1,
    });
    return reply.send(fs.createReadStream(absolute, { start, end }));
  }

  reply.status(200);
  reply.headers({ ...baseHeaders, 'Content-Length': fileSize });
  return reply.send(fs.createReadStream(absolute));
}
