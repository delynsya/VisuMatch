import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { probeMedia, runFfmpeg } from '../utils/ffmpeg.js';
import { guardedOpenStream, UnsafeUrlError } from '../integrations/broll/urlGuard.js';
import { wikimediaClient } from '../integrations/broll/wikimediaClient.js';
import { internetArchiveClient } from '../integrations/broll/internetArchiveClient.js';
import type { NormalizedBrollClip } from '../integrations/broll/types.js';

const BROLL_DIR = path.join(config.storageRoot, 'broll');
const TEMP_DIR = path.join(BROLL_DIR, '.tmp');

const BROWSER_FRIENDLY_EXTENSIONS = new Set(['.mp4', '.webm']);
const ALLOWED_EXTENSIONS = new Set(['.mp4', '.m4v', '.webm', '.ogv', '.ogg', '.mov', '.mkv']);

export type LocalBrollProvider = 'wikimedia' | 'internet_archive';

export function isLocalBrollProvider(provider: string | null | undefined): provider is LocalBrollProvider {
  return provider === 'wikimedia' || provider === 'internet_archive';
}

export function isBrowserFriendlyExtension(ext: string): boolean {
  return BROWSER_FRIENDLY_EXTENSIONS.has(String(ext || '').toLowerCase());
}

export function brollContentKey(
  provider: string,
  externalId: string,
  externalFile?: string | null,
): string {
  return crypto
    .createHash('sha1')
    .update(`${provider}|${externalId}|${externalFile || ''}`)
    .digest('hex');
}

function extensionFromName(name: string | null | undefined): string {
  const match = String(name || '').match(/(\.[a-z0-9]{2,5})$/i);
  const ext = match ? `.${match[1].toLowerCase()}` : '';
  if (ext === '.m4v') return '.mp4';
  if (ext === '.ogg') return '.ogv';
  return ALLOWED_EXTENSIONS.has(ext) ? ext : '';
}

function extensionFromMime(mime: string | null | undefined): string {
  const value = String(mime || '').toLowerCase();
  if (value.includes('webm')) return '.webm';
  if (value.includes('ogg')) return '.ogv';
  if (value.includes('quicktime')) return '.mov';
  if (value.includes('matroska')) return '.mkv';
  if (value.includes('mp4') || value.includes('mpeg4')) return '.mp4';
  return '';
}

function resolveExtension(clip: NormalizedBrollClip): string {
  return (
    extensionFromName(clip.external_file) ||
    extensionFromMime(clip.format) ||
    '.mp4'
  );
}

/**
 * Determine the real container from ffprobe output. The provider filename is
 * only a fallback, because a mislabelled file would otherwise be served with
 * the wrong Content-Type and fail to play.
 */
function extensionFromProbe(
  probe: { formatName: string | null; formatLongName: string | null },
  declared: string,
): string {
  const name = String(probe.formatName || '').toLowerCase();
  const longName = String(probe.formatLongName || '').toLowerCase();

  if (!name && !longName) return declared;

  if (longName.includes('webm') || name.includes('webm')) {
    return longName.includes('matroska') && !longName.includes('webm') ? '.mkv' : '.webm';
  }
  if (longName.includes('matroska') || name.includes('matroska')) return '.mkv';
  if (longName.includes('quicktime') || name === 'mov') return '.mov';
  if (longName.includes('mp4') || name.includes('mp4') || name.includes('mpeg4')) return '.mp4';
  if (longName.includes('ogg') || name.includes('ogg')) return '.ogv';
  return declared;
}

export function resolveBrollStoragePath(relativePath: string): string {
  const root = path.resolve(config.storageRoot);
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new AppError(403, 'INVALID_ASSET_PATH', 'Path aset tidak valid.');
  }
  return resolved;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function resolveRemoteClip(
  provider: LocalBrollProvider,
  externalId: string,
  externalFile?: string | null,
): Promise<NormalizedBrollClip> {
  const clip =
    provider === 'wikimedia'
      ? await wikimediaClient.resolveByTitle(externalFile || externalId)
      : await internetArchiveClient.resolveByIdentifier(externalId, externalFile);

  if (!clip) {
    throw new AppError(
      404,
      'BROLL_SOURCE_UNAVAILABLE',
      'Klip tidak lagi tersedia di sumbernya atau lisensinya tidak diizinkan.',
    );
  }
  return clip;
}

async function downloadToFile(
  url: string,
  destination: string,
  maxBytes: number,
  timeoutMs?: number,
): Promise<number> {
  let response;
  try {
    response = await guardedOpenStream(url, timeoutMs ? { timeoutMs } : {});
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      throw new AppError(400, 'BROLL_URL_REJECTED', 'URL klip tidak lolos pemeriksaan keamanan.');
    }
    const raw = String((err as any)?.message || '');
    if (/timed? ?out|timeout/i.test(raw)) {
      throw new AppError(504, 'BROLL_DOWNLOAD_TIMEOUT', 'Unduhan klip melewati batas waktu.');
    }
    throw new AppError(502, 'BROLL_DOWNLOAD_FAILED', 'Gagal mengunduh klip dari sumbernya.');
  }

  if (response.status < 200 || response.status >= 300) {
    (response.stream as unknown as { destroy?: () => void }).destroy?.();
    if (response.status === 403 || response.status === 429) {
      throw new AppError(
        502,
        'BROLL_SOURCE_REJECTED',
        `Sumber klip menolak permintaan (HTTP ${response.status}).`,
      );
    }
    throw new AppError(
      502,
      'BROLL_DOWNLOAD_FAILED',
      `Sumber klip mengembalikan respons gagal (HTTP ${response.status}).`,
    );
  }

  const declaredLength = Number(response.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    (response.stream as unknown as { destroy?: () => void }).destroy?.();
    throw new AppError(413, 'BROLL_TOO_LARGE', 'Ukuran klip melebihi batas unduhan.');
  }

  const contentType = String(response.headers['content-type'] || '').toLowerCase();
  if (
    contentType &&
    !/^(video\/|application\/octet-stream|binary\/|application\/mp4)/.test(contentType)
  ) {
    (response.stream as unknown as { destroy?: () => void }).destroy?.();
    throw new AppError(415, 'BROLL_INVALID_CONTENT_TYPE', 'Sumber tidak mengembalikan file video.');
  }

  let received = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > maxBytes) {
        callback(new AppError(413, 'BROLL_TOO_LARGE', 'Ukuran klip melebihi batas unduhan.'));
        return;
      }
      callback(null, chunk);
    },
  });

  await pipeline(response.stream as NodeJS.ReadableStream, limiter, createWriteStream(destination));
  if (received <= 0) {
    throw new AppError(502, 'BROLL_EMPTY_FILE', 'Sumber klip mengembalikan file kosong.');
  }
  return received;
}

async function transcodePreview(originalPath: string, previewPath: string): Promise<void> {
  await runFfmpeg(
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      originalPath,
      '-vf',
      "scale='min(1280,iw)':-2",
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      previewPath,
    ],
    { timeoutMs: 10 * 60 * 1000 },
  );
}

interface EnsureLocalBrollParams {
  provider: LocalBrollProvider;
  externalId: string;
  externalFile?: string | null;
  searchQuery?: string;
  /** Per-download timeout override (auto-generate uses a tighter budget). */
  downloadTimeoutMs?: number;
  /** Per-clip size cap override (auto-generate uses a smaller cap). */
  maxBytesOverride?: number;
}

interface ExternalBrollRow {
  b_roll_id: number;
  storage_path: string | null;
  preview_path: string | null;
}

async function findReusableRow(
  provider: LocalBrollProvider,
  externalId: string,
  externalFile: string | null,
): Promise<ExternalBrollRow | null> {
  const row = await prisma.external_BRoll.findFirst({
    where: {
      provider,
      external_id: externalId.slice(0, 255),
      external_file: externalFile,
      storage_path: { not: null },
    },
    select: { b_roll_id: true, storage_path: true, preview_path: true },
    orderBy: { b_roll_id: 'desc' },
  });
  if (!row?.storage_path) return null;
  if (!(await pathExists(resolveBrollStoragePath(row.storage_path)))) return null;
  if (row.preview_path && !(await pathExists(resolveBrollStoragePath(row.preview_path)))) {
    return null;
  }
  return row;
}

/**
 * Download a legal-source clip to server storage (synchronous), validate it
 * with ffprobe, create a browser-friendly preview when needed, and persist the
 * license metadata. Files are content-addressed so identical clips can be
 * shared safely between users/projects; cleanup only removes unreferenced files.
 */
export async function ensureLocalBrollClip(params: EnsureLocalBrollParams) {
  const provider = params.provider;
  const externalId = String(params.externalId || '').trim();
  if (!externalId) {
    throw new AppError(400, 'MISSING_EXTERNAL_ID', 'ID klip sumber tidak tersedia.');
  }
  if (!isLocalBrollProvider(provider)) {
    throw new AppError(400, 'INVALID_PROVIDER', 'Sumber klip tidak didukung untuk unduhan lokal.');
  }

  const requestedFile = params.externalFile ? String(params.externalFile).trim() : null;
  const existing = await findReusableRow(provider, externalId, requestedFile);
  if (existing) return existing;

  const clip = await resolveRemoteClip(provider, externalId, requestedFile);
  const resolvedFile = clip.external_file ? String(clip.external_file) : null;

  if (resolvedFile !== requestedFile) {
    const reusable = await findReusableRow(provider, externalId, resolvedFile);
    if (reusable) return reusable;
  }

  const key = brollContentKey(provider, externalId, resolvedFile);
  let ext = resolveExtension(clip);
  const providerDir = path.join(BROLL_DIR, provider);

  await fsp.mkdir(providerDir, { recursive: true });
  await fsp.mkdir(TEMP_DIR, { recursive: true });

  const tempPath = path.join(TEMP_DIR, `${key}-${crypto.randomUUID()}.tmp`);
  const maxBytes =
    Number(params.maxBytesOverride) > 0
      ? Number(params.maxBytesOverride)
      : config.brollMaxDownloadBytes;

  try {
    let originalAbs = path.join(providerDir, `${key}${ext}`);

    if (!(await pathExists(originalAbs))) {
      const size = await downloadToFile(
        clip.preview_url,
        tempPath,
        maxBytes,
        params.downloadTimeoutMs,
      );

      const probe = await probeMedia(tempPath);
      if (!probe || !probe.hasVideo) {
        throw new AppError(422, 'BROLL_INVALID_MEDIA', 'File dari sumber bukan video yang valid.');
      }
      if (!probe.duration || probe.duration <= 0) {
        throw new AppError(422, 'BROLL_INVALID_MEDIA', 'Durasi video tidak dapat dibaca.');
      }
      if (probe.duration > config.brollMaxDurationSec + 0.05) {
        const maxMinutes = Math.round((config.brollMaxDurationSec / 60) * 10) / 10;
        throw new AppError(
          422,
          'BROLL_TOO_LONG',
          `Durasi klip melebihi batas ${maxMinutes} menit.`,
        );
      }

      // Trust the container reported by ffprobe over the provider filename.
      ext = extensionFromProbe(probe, ext);
      originalAbs = path.join(providerDir, `${key}${ext}`);

      if (await pathExists(originalAbs)) {
        await fsp.rm(tempPath, { force: true }).catch(() => undefined);
      } else {
        try {
          await fsp.rename(tempPath, originalAbs);
        } catch (renameErr) {
          // Another concurrent add may have produced the same shared file.
          if (await pathExists(originalAbs)) {
            await fsp.rm(tempPath, { force: true }).catch(() => undefined);
          } else {
            throw renameErr;
          }
        }
      }

      clip.duration = probe.duration;
      clip.width = probe.width || clip.width || 0;
      clip.height = probe.height || clip.height || 0;
      clip.size_bytes = size;
    }

    const browserFriendly = isBrowserFriendlyExtension(ext);
    const previewAbs = browserFriendly
      ? originalAbs
      : path.join(providerDir, `${key}.preview.mp4`);
    const originalRelative = path
      .relative(config.storageRoot, originalAbs)
      .split(path.sep)
      .join('/');
    const previewRelative = browserFriendly
      ? originalRelative
      : path.relative(config.storageRoot, previewAbs).split(path.sep).join('/');

    if (!browserFriendly && !(await pathExists(previewAbs))) {
      await transcodePreview(originalAbs, previewAbs);
      if (!(await pathExists(previewAbs))) {
        throw new AppError(
          502,
          'BROLL_PREVIEW_FAILED',
          'Gagal membuat versi preview yang bisa diputar browser.',
        );
      }
    }

    const created = await prisma.external_BRoll.create({
      data: {
        source_url: String(clip.preview_url).slice(0, 1000),
        provider,
        search_query: String(params.searchQuery || '').slice(0, 100) || 'b-roll',
        thumbnail_url: clip.thumbnail_url ? String(clip.thumbnail_url).slice(0, 1000) : null,
        duration: clip.duration || 0,
        external_id: externalId.slice(0, 255),
        external_file: resolvedFile,
        tags: clip.tags?.length ? clip.tags.join(', ').slice(0, 2000) : null,
        title: clip.title ? String(clip.title).slice(0, 255) : null,
        creator: clip.creator ? String(clip.creator).slice(0, 255) : null,
        license_name: clip.license_name ? String(clip.license_name).slice(0, 100) : null,
        license_url: clip.license_url ? String(clip.license_url).slice(0, 500) : null,
        source_page_url: clip.page_url ? String(clip.page_url).slice(0, 500) : null,
        attribution_required: Boolean(clip.attribution_required),
        share_alike: Boolean(clip.share_alike),
        public_domain: Boolean(clip.public_domain),
        rights_notice: clip.rights_notice ? String(clip.rights_notice) : null,
        size_bytes: clip.size_bytes || null,
        format: ext.replace(/^\./, ''),
        mime_type: browserFriendly
          ? ext === '.webm'
            ? 'video/webm'
            : 'video/mp4'
          : 'video/ogg',
        width: clip.width || null,
        height: clip.height || null,
        storage_path: originalRelative,
        preview_path: previewRelative,
        downloaded_at: new Date(),
      },
    });

    return created;
  } catch (err) {
    await fsp.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * A user may only stream a B-Roll row that is referenced by a timeline item in
 * one of their own projects.
 */
export async function assertBrollOwnership(brollId: number, userId: number): Promise<void> {
  const ref = await prisma.timeline_EDL.findFirst({
    where: { b_roll_id: brollId, project: { user_id: userId } },
    select: { edl_id: true },
  });
  if (!ref) {
    throw new AppError(403, 'BROLL_FORBIDDEN', 'Klip ini bukan milik proyek Anda.');
  }
}

export function brollMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.webm') return 'video/webm';
  if (ext === '.ogv' || ext === '.ogg') return 'video/ogg';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.mkv') return 'video/x-matroska';
  return 'video/mp4';
}
