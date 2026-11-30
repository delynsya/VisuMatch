import fsp from 'fs/promises';
import { createWriteStream } from 'fs';
import path from 'path';
import axios from 'axios';
import { pipeline } from 'stream/promises';
import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import {
  checkFfmpeg,
  probeMedia,
  runFfmpeg,
  FfmpegNotFoundError,
  FfmpegRunError,
} from '../utils/ffmpeg.js';

const EXPORTS_DIR = path.join(config.storageRoot, 'exports');
const EDITOR_STATE_DIR = path.join(config.storageRoot, 'project-editor');
const MIN_SEGMENT_SECONDS = 0.02;

export type ExportRatio = '16:9' | '9:16' | '1:1';
export type ExportResolution = '720p' | '1080p';

export class ExportUserError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ExportUserError';
    this.code = code;
  }
}

interface AudioClipState {
  id?: string;
  mediaId?: number | null;
  name?: string;
  src?: string | null;
  sourceDuration?: number;
  start?: number;
  offsetStart?: number;
  offsetEnd?: number;
  end?: number;
  sourceIn?: number;
  sourceOut?: number;
  volume?: number;
  muted?: boolean;
  fadeIn?: number;
  fadeOut?: number;
}

interface TextClipState {
  id?: string;
  text?: string;
  start?: number;
  duration?: number;
  end?: number;
  x?: number;
  y?: number;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  background?: boolean;
  backgroundColor?: string;
  backgroundOpacity?: number;
  fadeIn?: number;
  fadeOut?: number;
}

interface EditorState {
  audioClips?: AudioClipState[];
  textClips?: TextClipState[];
  brollFades?: Record<string, { fadeIn?: number; fadeOut?: number }>;
}

interface TimelineClip {
  edl_id: number;
  track_layer?: string;
  start_pos: number;
  end_pos: number;
  b_roll?: {
    source_url?: string | null;
    provider?: string | null;
    search_query?: string | null;
    duration?: number | null;
  } | null;
  asset?: {
    file_path?: string | null;
    title?: string | null;
  } | null;
}

interface MediaRow {
  media_id: number;
  file_name: string;
  file_path: string;
  duration: number;
}

interface VideoSegment {
  kind: 'broll' | 'aroll' | 'black';
  start: number;
  end: number;
  clip?: TimelineClip;
  fadeIn: number;
  fadeOut: number;
  sourcePath?: string;
}

interface AudioPlan {
  mediaPath: string;
  offsetStart: number;
  offsetEnd: number;
  start: number;
  length: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
}

interface ExportPlan {
  totalDuration: number;
  segments: VideoSegment[];
  audioPlans: AudioPlan[];
  primaryMedia: MediaRow | null;
  primaryMediaHasVideo: boolean;
  primaryMediaHasAudio: boolean;
}

export function ratioFromProjectResolution(resolution: string | null | undefined): ExportRatio {
  if (resolution === '720p') return '9:16';
  if (resolution === '1:1') return '1:1';
  return '16:9';
}

export function dimensionsFor(ratio: ExportRatio, resolution: ExportResolution): { width: number; height: number } {
  if (ratio === '9:16') {
    return resolution === '1080p' ? { width: 1080, height: 1920 } : { width: 720, height: 1280 };
  }
  if (ratio === '1:1') {
    return resolution === '1080p' ? { width: 1080, height: 1080 } : { width: 720, height: 720 };
  }
  return resolution === '1080p' ? { width: 1920, height: 1080 } : { width: 1280, height: 720 };
}

export function sanitizeExportFileName(name: string | null | undefined, fallback: string): string {
  const raw = String(name || '').trim();
  let base = raw.replace(/\.mp4$/i, '');
  base = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) base = String(fallback || 'visumatch-export').trim() || 'visumatch-export';
  base = base.slice(0, 120);
  return `${base}.mp4`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function finiteNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function assTime(seconds: number): string {
  const totalCentis = Math.max(0, Math.round(seconds * 100));
  const centis = totalCentis % 100;
  const totalSeconds = Math.floor(totalCentis / 100);
  const secs = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function hexToAssColor(hex: string | null | undefined, fallback = '#FFFFFF'): string {
  const raw = String(hex || '').replace('#', '');
  const value =
    raw.length === 3
      ? raw
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : raw;
  const safe = /^[0-9a-fA-F]{6}$/.test(value) ? value : fallback.replace('#', '');
  const r = safe.slice(0, 2);
  const g = safe.slice(2, 4);
  const b = safe.slice(4, 6);
  return `&H${b}${g}${r}&`.toUpperCase();
}

function assAlpha(opacity: number): string {
  const alpha = Math.round((1 - clamp(opacity, 0, 1)) * 255);
  return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}&`;
}

function escapeAssText(text: string): string {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\\/g, '/')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\n/g, '\\N');
}

export interface AssBuildParams {
  width: number;
  height: number;
  totalDuration: number;
  textClips: TextClipState[];
  watermark: { text: string; fontSize: number; margin: number; alpha: number } | null;
}

export function buildAssContent(params: AssBuildParams): string {
  const { width, height, totalDuration, textClips, watermark } = params;
  const lines: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,3,0,0,5,10,10,10,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  for (const clip of textClips || []) {
    const text = String(clip.text || '').trim();
    if (!text) continue;

    const start = clamp(finiteNumber(clip.start, 0), 0, totalDuration);
    const rawEnd = clip.end != null ? finiteNumber(clip.end, start) : start + finiteNumber(clip.duration, 0);
    const end = clamp(rawEnd, start, totalDuration);
    if (end - start < 0.05) continue;

    const fontSize = Math.max(8, Math.round((height * clamp(finiteNumber(clip.fontSize, 5), 1, 40)) / 100));
    const x = Math.round((width * clamp(finiteNumber(clip.x, 50), 0, 100)) / 100);
    const y = Math.round((height * clamp(finiteNumber(clip.y, 50), 0, 100)) / 100);
    const color = hexToAssColor(clip.color, '#FFFFFF');
    const bold = clip.bold ? 1 : 0;
    const fadeIn = clamp(finiteNumber(clip.fadeIn, 0), 0, end - start);
    const fadeOut = clamp(finiteNumber(clip.fadeOut, 0), 0, Math.max(0, end - start - fadeIn));
    const fadeTag = fadeIn > 0 || fadeOut > 0
      ? `\\fad(${Math.round(fadeIn * 1000)},${Math.round(fadeOut * 1000)})`
      : '';
    const background = Boolean(clip.background);
    const padding = Math.max(2, Math.round(height * 0.012));
    const backgroundTag = background
      ? `\\bord${padding}\\3c${hexToAssColor(clip.backgroundColor, '#000000')}\\3a${assAlpha(finiteNumber(clip.backgroundOpacity, 0.65))}`
      : '\\bord0\\3a&HFF&';

    const textTag = `{\\an5\\pos(${x},${y})\\fs${fontSize}\\c${color}\\b${bold}\\shad0${backgroundTag}${fadeTag}}`;
    lines.push(`Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${textTag}${escapeAssText(text)}`);
  }

  if (watermark) {
    const fontSize = Math.max(12, Math.round(watermark.fontSize));
    const margin = Math.max(8, Math.round(watermark.margin));
    const x = Math.max(0, width - margin);
    const y = Math.max(0, height - margin);
    const tag = `{\\an3\\pos(${x},${y})\\fs${fontSize}\\c&HFFFFFF&\\b1\\shad0\\1a${assAlpha(watermark.alpha)}}`;
    lines.push(
      `Dialogue: 0,${assTime(0)},${assTime(totalDuration)},Default,,0,0,0,,${tag}${escapeAssText(watermark.text)}`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

function isAudioFileName(name: string | null | undefined): boolean {
  const ext = String(name || '').toLowerCase();
  return ['.mp3', '.wav', '.mpeg', '.ogg', '.m4a', '.aac', '.flac'].some((suffix) => ext.endsWith(suffix));
}

function resolveStoragePath(relativePath: string): string {
  const root = path.resolve(config.storageRoot);
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new ExportUserError('INVALID_ASSET_PATH', 'Path aset tidak valid.');
  }
  return resolved;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readEditorState(projectId: number, logger: FastifyBaseLogger): Promise<EditorState> {
  const statePath = path.join(EDITOR_STATE_DIR, `${projectId}.json`);
  try {
    const raw = await fsp.readFile(statePath, 'utf8');
    return JSON.parse(raw) as EditorState;
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      logger.warn({ err, projectId }, 'Failed to read editor state, continuing with empty state');
    }
    return {};
  }
}

async function downloadBrollToFile(url: string, destination: string, logger: FastifyBaseLogger): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ExportUserError('INVALID_CLIP_URL', 'URL klip B-Roll tidak valid.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ExportUserError('INVALID_CLIP_URL', 'URL klip B-Roll harus menggunakan http atau https.');
  }

  try {
    const response = await axios.get(url, {
      responseType: 'stream',
      timeout: 120000,
      maxContentLength: config.exportMaxDownloadBytes,
      maxBodyLength: config.exportMaxDownloadBytes,
      headers: { 'User-Agent': 'VisuMatch/1.0 (+video-export)' },
    });
    await pipeline(response.data, createWriteStream(destination));
    const stat = await fsp.stat(destination);
    if (stat.size <= 0) {
      throw new Error('File hasil unduhan kosong');
    }
  } catch (err: any) {
    logger.error({ err, url }, 'Failed to download B-Roll clip');
    throw new ExportUserError(
      'CLIP_DOWNLOAD_FAILED',
      'Gagal mengunduh salah satu klip B-Roll. Periksa koneksi server atau ganti klip tersebut, lalu coba lagi.',
    );
  }
}

function extensionFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.(mp4|mov|webm|mkv|m4v)$/i);
    if (match) return `.${match[1].toLowerCase()}`;
  } catch {
    // ignore
  }
  return '.mp4';
}

async function resolveBrollSource(
  clip: TimelineClip,
  index: number,
  tempDir: string,
  logger: FastifyBaseLogger,
): Promise<string> {
  if (clip.asset) {
    const filePath = String(clip.asset.file_path || '').trim();
    if (!filePath) {
      throw new ExportUserError('CLIP_SOURCE_MISSING', 'Ada klip aset internal yang tidak memiliki file.');
    }
    if (/^https?:\/\//i.test(filePath)) {
      const destination = path.join(tempDir, `clip-${index}${extensionFromUrl(filePath)}`);
      await downloadBrollToFile(filePath, destination, logger);
      return destination;
    }
    const resolved = resolveStoragePath(filePath);
    if (!(await pathExists(resolved))) {
      throw new ExportUserError(
        'ASSET_FILE_MISSING',
        `File aset internal "${clip.asset.title || path.basename(filePath)}" tidak ditemukan di server.`,
      );
    }
    return resolved;
  }

  const sourceUrl = String(clip.b_roll?.source_url || '').trim();
  if (!sourceUrl) {
    throw new ExportUserError('CLIP_SOURCE_MISSING', 'Ada klip B-Roll yang tidak memiliki sumber video.');
  }
  if (/^https?:\/\//i.test(sourceUrl)) {
    const destination = path.join(tempDir, `clip-${index}${extensionFromUrl(sourceUrl)}`);
    await downloadBrollToFile(sourceUrl, destination, logger);
    return destination;
  }

  const resolved = resolveStoragePath(sourceUrl);
  if (!(await pathExists(resolved))) {
    throw new ExportUserError('CLIP_SOURCE_MISSING', 'Sumber klip B-Roll tidak ditemukan.');
  }
  return resolved;
}

function addGapSegments(
  segments: VideoSegment[],
  start: number,
  end: number,
  arollDuration: number,
  primaryMediaPath: string | null,
  primaryMediaHasVideo: boolean,
): void {
  if (end - start < MIN_SEGMENT_SECONDS) return;

  const canUseArollVideo = Boolean(primaryMediaPath && primaryMediaHasVideo);
  if (!canUseArollVideo) {
    segments.push({ kind: 'black', start, end, fadeIn: 0, fadeOut: 0 });
    return;
  }

  const arollEnd = Math.min(end, arollDuration);
  if (arollEnd - start >= MIN_SEGMENT_SECONDS) {
    segments.push({ kind: 'aroll', start, end: arollEnd, fadeIn: 0, fadeOut: 0, sourcePath: primaryMediaPath! });
  }
  if (end - arollEnd >= MIN_SEGMENT_SECONDS) {
    segments.push({ kind: 'black', start: arollEnd, end, fadeIn: 0, fadeOut: 0 });
  }
}

async function buildExportPlan(
  projectId: number,
  timelineClips: TimelineClip[],
  mediaRows: MediaRow[],
  state: EditorState,
  tempDir: string,
  logger: FastifyBaseLogger,
): Promise<ExportPlan> {
  const primaryMedia = mediaRows[0] || null;
  let primaryMediaPath: string | null = null;
  let primaryMediaHasVideo = Boolean(primaryMedia && !isAudioFileName(primaryMedia.file_name));
  let primaryMediaHasAudio = Boolean(primaryMedia);

  if (primaryMedia) {
    primaryMediaPath = resolveStoragePath(primaryMedia.file_path);
    if (!(await pathExists(primaryMediaPath))) {
      throw new ExportUserError(
        'AROLL_FILE_MISSING',
        'File A-Roll tidak ditemukan di server. Unggah ulang A-Roll lalu coba ekspor lagi.',
      );
    }
    const probe = await probeMedia(primaryMediaPath);
    if (probe) {
      primaryMediaHasVideo = probe.hasVideo;
      primaryMediaHasAudio = probe.hasAudio;
    }
  }

  const brollClips = (timelineClips || [])
    .filter((clip) => Boolean(clip.b_roll || clip.asset))
    .map((clip) => ({
      ...clip,
      start: Math.max(0, finiteNumber(clip.start_pos, 0)),
      end: Math.max(0, finiteNumber(clip.end_pos, 0)),
    }))
    .filter((clip) => clip.end - clip.start >= MIN_SEGMENT_SECONDS)
    .sort((a, b) => a.start - b.start);

  const arollDuration = Math.max(0, finiteNumber(primaryMedia?.duration, 0));
  const maxClipEnd = brollClips.reduce((acc, clip) => Math.max(acc, clip.end), 0);
  const textClips = state.textClips || [];
  const audioClips = state.audioClips || [];
  const maxTextEnd = textClips.reduce(
    (acc, clip) => Math.max(acc, finiteNumber(clip.end, finiteNumber(clip.start, 0) + finiteNumber(clip.duration, 0))),
    0,
  );
  const maxAudioEnd = audioClips.reduce(
    (acc, clip) => Math.max(acc, finiteNumber(clip.end, finiteNumber(clip.start, 0) + (finiteNumber(clip.offsetEnd, 0) - finiteNumber(clip.offsetStart, 0)))),
    0,
  );

  const contentEnd = Math.max(maxClipEnd, maxTextEnd, maxAudioEnd);
  const totalDuration = contentEnd > 0 ? contentEnd : arollDuration;
  if (totalDuration < 0.1) {
    throw new ExportUserError('EMPTY_TIMELINE', 'Timeline masih kosong. Tambahkan klip B-Roll, audio, atau teks terlebih dahulu.');
  }
  if (arollDuration > 0 && maxClipEnd > arollDuration + 0.5) {
    throw new ExportUserError(
      'DURATION_MISMATCH',
      `Durasi klip B-Roll (${maxClipEnd.toFixed(2)} detik) melebihi durasi A-Roll (${arollDuration.toFixed(2)} detik). Perpendek klip lalu coba lagi.`,
    );
  }

  for (let index = 1; index < brollClips.length; index += 1) {
    if (brollClips[index].start < brollClips[index - 1].end - 0.01) {
      throw new ExportUserError('TIMELINE_OVERLAP', 'Ada klip B-Roll yang saling tumpang tindih. Rapikan posisi klip terlebih dahulu.');
    }
  }

  const segments: VideoSegment[] = [];
  let cursor = 0;
  for (const clip of brollClips) {
    const start = Math.max(0, clip.start);
    const end = Math.min(totalDuration, clip.end);
    if (end - start < MIN_SEGMENT_SECONDS) continue;

    if (start > cursor + 0.001) {
      addGapSegments(segments, cursor, start, arollDuration, primaryMediaPath, primaryMediaHasVideo);
    }

    const sourcePath = await resolveBrollSource(clip, segments.length, tempDir, logger);
    const fades = state.brollFades?.[String(clip.edl_id)] || {};
    const length = end - start;
    const fadeIn = clamp(finiteNumber(fades.fadeIn, 0), 0, length);
    const fadeOut = clamp(finiteNumber(fades.fadeOut, 0), 0, Math.max(0, length - fadeIn));
    segments.push({
      kind: 'broll',
      start,
      end,
      clip,
      fadeIn,
      fadeOut,
      sourcePath,
    });
    cursor = end;
  }

  if (segments.length === 0) {
    addGapSegments(segments, 0, totalDuration, arollDuration, primaryMediaPath, primaryMediaHasVideo);
  } else if (cursor < totalDuration - 0.001) {
    addGapSegments(segments, cursor, totalDuration, arollDuration, primaryMediaPath, primaryMediaHasVideo);
  }

  if (segments.length === 0) {
    throw new ExportUserError('EMPTY_TIMELINE', 'Tidak ada segmen video yang bisa dirender.');
  }

  const mediaById = new Map<number, MediaRow>();
  for (const media of mediaRows) mediaById.set(media.media_id, media);

  const audioPlans: AudioPlan[] = [];
  for (const clip of audioClips) {
    const media = (clip.mediaId != null ? mediaById.get(Number(clip.mediaId)) : null) || primaryMedia;
    if (!media) {
      logger.warn({ projectId }, 'Audio clip has no source media, skipping it in export');
      continue;
    }
    const mediaPath = resolveStoragePath(media.file_path);
    if (!(await pathExists(mediaPath))) {
      throw new ExportUserError('AUDIO_FILE_MISSING', 'File audio A-Roll tidak ditemukan di server.');
    }

    const sourceDuration = Math.max(0, finiteNumber(media.duration, 0));
    let offsetStart = Math.max(0, finiteNumber(clip.offsetStart, finiteNumber(clip.sourceIn, 0)));
    let offsetEnd = finiteNumber(clip.offsetEnd, finiteNumber(clip.sourceOut, sourceDuration));
    if (sourceDuration > 0) {
      offsetStart = clamp(offsetStart, 0, Math.max(0, sourceDuration - 0.05));
      offsetEnd = clamp(offsetEnd, offsetStart + 0.05, sourceDuration);
    }
    const length = offsetEnd - offsetStart;
    if (length < MIN_SEGMENT_SECONDS) continue;

    const start = Math.max(0, finiteNumber(clip.start, 0));
    if (start >= totalDuration) continue;

    const volume = clip.muted ? 0 : clamp(finiteNumber(clip.volume, 1), 0, 2);
    const fadeIn = clamp(finiteNumber(clip.fadeIn, 0), 0, length);
    const fadeOut = clamp(finiteNumber(clip.fadeOut, 0), 0, Math.max(0, length - fadeIn));

    audioPlans.push({
      mediaPath,
      offsetStart,
      offsetEnd,
      start,
      length,
      volume,
      fadeIn,
      fadeOut,
    });
  }

  if (!primaryMediaHasAudio && audioPlans.length > 0) {
    logger.warn({ projectId }, 'A-Roll has no audio stream, exporting silent audio track');
    audioPlans.length = 0;
  }

  return {
    totalDuration,
    segments,
    audioPlans,
    primaryMedia,
    primaryMediaHasVideo,
    primaryMediaHasAudio,
  };
}

interface InputState {
  args: string[];
  count: number;
}

function buildVideoFilters(
  plan: ExportPlan,
  width: number,
  height: number,
  inputState: InputState,
): { filters: string[]; videoLabels: string[] } {
  const filters: string[] = [];
  const videoLabels: string[] = [];
  const scaleChain = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=30,format=yuv420p,setsar=1`;

  plan.segments.forEach((segment, index) => {
    const length = Math.max(MIN_SEGMENT_SECONDS, segment.end - segment.start);
    const label = `[v${index}]`;

    if (segment.kind === 'broll' && segment.sourcePath) {
      const inputIndex = inputState.count;
      inputState.count += 1;
      inputState.args.push('-stream_loop', '-1', '-i', segment.sourcePath);
      let chain = `[${inputIndex}:v]trim=duration=${length.toFixed(3)},setpts=PTS-STARTPTS,${scaleChain}`;
      if (segment.fadeIn > 0) {
        chain += `,fade=t=in:st=0:d=${segment.fadeIn.toFixed(3)}`;
      }
      if (segment.fadeOut > 0) {
        chain += `,fade=t=out:st=${Math.max(0, length - segment.fadeOut).toFixed(3)}:d=${segment.fadeOut.toFixed(3)}`;
      }
      filters.push(`${chain}${label}`);
    } else if (segment.kind === 'aroll' && segment.sourcePath) {
      const inputIndex = inputState.count;
      inputState.count += 1;
      inputState.args.push(
        '-ss',
        segment.start.toFixed(3),
        '-t',
        length.toFixed(3),
        '-i',
        segment.sourcePath,
      );
      filters.push(
        `[${inputIndex}:v]trim=duration=${length.toFixed(3)},setpts=PTS-STARTPTS,${scaleChain}${label}`,
      );
    } else {
      filters.push(
        `color=c=black:s=${width}x${height}:r=30:d=${length.toFixed(3)},format=yuv420p,setsar=1${label}`,
      );
    }

    videoLabels.push(label);
  });

  return { filters, videoLabels };
}

function buildAudioFilters(
  plan: ExportPlan,
  inputState: InputState,
): { filters: string[]; audioLabel: string } {
  const filters: string[] = [];
  const audioLabels: string[] = [];

  plan.audioPlans.forEach((audio, index) => {
    const inputIndex = inputState.count;
    inputState.count += 1;
    inputState.args.push(
      '-ss',
      audio.offsetStart.toFixed(3),
      '-t',
      audio.length.toFixed(3),
      '-i',
      audio.mediaPath,
    );

    const delayMs = Math.round(audio.start * 1000);
    let chain = `[${inputIndex}:a]asetpts=PTS-STARTPTS,volume=${audio.volume.toFixed(3)}`;
    if (audio.fadeIn > 0) {
      chain += `,afade=t=in:st=0:d=${audio.fadeIn.toFixed(3)}`;
    }
    if (audio.fadeOut > 0) {
      chain += `,afade=t=out:st=${Math.max(0, audio.length - audio.fadeOut).toFixed(3)}:d=${audio.fadeOut.toFixed(3)}`;
    }
    if (delayMs > 0) {
      chain += `,adelay=${delayMs}:all=1`;
    }
    const label = `[a${index}]`;
    filters.push(`${chain}${label}`);
    audioLabels.push(label);
  });

  if (audioLabels.length === 0) {
    const inputIndex = inputState.count;
    inputState.count += 1;
    inputState.args.push(
      '-f',
      'lavfi',
      '-t',
      plan.totalDuration.toFixed(3),
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=48000',
    );
    filters.push(
      `[${inputIndex}:a]atrim=0:${plan.totalDuration.toFixed(3)},asetpts=PTS-STARTPTS[aout]`,
    );
    return { filters, audioLabel: '[aout]' };
  }

  const total = plan.totalDuration.toFixed(3);
  if (audioLabels.length === 1) {
    filters.push(
      `${audioLabels[0]}apad=whole_dur=${total},atrim=0:${total},asetpts=PTS-STARTPTS[aout]`,
    );
  } else {
    filters.push(
      `${audioLabels.join('')}amix=inputs=${audioLabels.length}:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=${total},atrim=0:${total},asetpts=PTS-STARTPTS[aout]`,
    );
  }
  return { filters, audioLabel: '[aout]' };
}

function buildFilterGraph(
  plan: ExportPlan,
  width: number,
  height: number,
  assFileName: string | null,
): { inputArgs: string[]; filterGraph: string } {
  const inputState: InputState = { args: [], count: 0 };
  const { filters: videoFilters, videoLabels } = buildVideoFilters(plan, width, height, inputState);
  const { filters: audioFilters, audioLabel } = buildAudioFilters(plan, inputState);

  const filters = [...videoFilters, ...audioFilters];

  let videoOutputLabel: string;
  if (videoLabels.length === 1) {
    videoOutputLabel = videoLabels[0];
  } else {
    filters.push(
      `${videoLabels.join('')}concat=n=${videoLabels.length}:v=1:a=0[vcat]`,
    );
    videoOutputLabel = '[vcat]';
  }

  if (assFileName) {
    filters.push(`${videoOutputLabel}ass=${assFileName}[vout]`);
    videoOutputLabel = '[vout]';
  }

  if (videoOutputLabel !== '[vout]') {
    filters.push(`${videoOutputLabel}null[vout]`);
    videoOutputLabel = '[vout]';
  }

  return {
    inputArgs: inputState.args,
    filterGraph: filters.join(';'),
  };
}

async function writeAssFile(
  plan: ExportPlan,
  width: number,
  height: number,
  watermark: boolean,
  state: EditorState,
  tempDir: string,
): Promise<string | null> {
  const textClips = (state.textClips || []).filter((clip) => String(clip.text || '').trim());
  const hasWatermark = Boolean(watermark);
  if (textClips.length === 0 && !hasWatermark) return null;

  const watermarkConfig = hasWatermark
    ? {
        text: config.exportWatermarkText,
        fontSize: Math.max(14, Math.round(width * 0.022)),
        margin: Math.max(12, Math.round(width * 0.018)),
        alpha: 0.55,
      }
    : null;

  const content = buildAssContent({
    width,
    height,
    totalDuration: plan.totalDuration,
    textClips,
    watermark: watermarkConfig,
  });

  const fileName = 'overlay.ass';
  await fsp.writeFile(path.join(tempDir, fileName), content, 'utf8');
  return fileName;
}

function extractErrorDetails(err: unknown): { code: string; message: string; stderr?: string } {
  if (err instanceof ExportUserError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof FfmpegNotFoundError) {
    return {
      code: 'FFMPEG_NOT_FOUND',
      message:
        'FFmpeg tidak ditemukan di server. Pasang FFmpeg dan pastikan ada di PATH, atau set FFMPEG_PATH. Lihat README untuk cara pasang di Windows.',
    };
  }
  if (err instanceof FfmpegRunError) {
    return {
      code: 'FFMPEG_RENDER_FAILED',
      message:
        'Render video gagal. Coba turunkan resolusi, perpendek klip, atau ganti klip yang rusak lalu ekspor ulang.',
      stderr: err.stderr,
    };
  }
  return {
    code: 'EXPORT_FAILED',
    message: 'Ekspor video gagal karena kesalahan tak terduga. Hubungi admin dengan menyertakan ID job.',
  };
}

async function updateJobProgress(jobId: number, progress: number): Promise<void> {
  await prisma.exportJob
    .update({
      where: { job_id: jobId },
      data: { progress: clamp(progress, 0, 100) },
    })
    .catch(() => undefined);
}

async function renderExportJob(jobId: number, logger: FastifyBaseLogger): Promise<void> {
  const job = await prisma.exportJob.findUnique({
    where: { job_id: jobId },
    include: {
      project: {
        include: {
          media_aroll: { orderBy: { uploaded_at: 'desc' } },
          timeline_edl: {
            include: { b_roll: true, asset: true },
            orderBy: [{ track_layer: 'asc' }, { start_pos: 'asc' }],
          },
        },
      },
    },
  });

  if (!job) {
    logger.warn({ jobId }, 'Export job not found when starting render');
    return;
  }
  if (job.status !== 'queued') {
    logger.warn({ jobId, status: job.status }, 'Export job is not queued, skipping');
    return;
  }

  let tempDir: string | null = null;
  try {
    const ffmpeg = await checkFfmpeg();
    if (!ffmpeg.available) {
      throw new ExportUserError(
        'FFMPEG_NOT_FOUND',
        'FFmpeg tidak ditemukan di server. Pasang FFmpeg dan pastikan ada di PATH, atau set FFMPEG_PATH. Lihat README untuk cara pasang di Windows.',
      );
    }

    await prisma.exportJob.update({
      where: { job_id: jobId },
      data: { status: 'rendering', progress: 0, error_message: null },
    });

    await fsp.mkdir(EXPORTS_DIR, { recursive: true });
    tempDir = await fsp.mkdtemp(path.join(EXPORTS_DIR, `tmp-${jobId}-`));

    const projectId = job.project_id;
    const state = await readEditorState(projectId, logger);
    const mediaRows = (job.project.media_aroll || []).map((media) => ({
      media_id: media.media_id,
      file_name: media.file_name,
      file_path: media.file_path,
      duration: media.duration,
    })) as MediaRow[];
    const timelineClips = (job.project.timeline_edl || []) as unknown as TimelineClip[];

    const plan = await buildExportPlan(projectId, timelineClips, mediaRows, state, tempDir, logger);
    const ratio = (job.ratio as ExportRatio) || ratioFromProjectResolution(job.project.resolution);
    const resolution = (job.resolution as ExportResolution) || '720p';
    const { width, height } = dimensionsFor(ratio, resolution);

    const assFileName = await writeAssFile(plan, width, height, job.watermark, state, tempDir);
    const { inputArgs, filterGraph } = buildFilterGraph(plan, width, height, assFileName);

    const outputPath = path.join(tempDir, 'output.mp4');
    const args = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-progress',
      'pipe:1',
      '-nostats',
      ...inputArgs,
      '-filter_complex',
      filterGraph,
      '-map',
      '[vout]',
      '-map',
      '[aout]',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '20',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      '-t',
      plan.totalDuration.toFixed(3),
      outputPath,
    ];

    let lastProgressAt = 0;
    logger.info(
      {
        jobId,
        projectId,
        width,
        height,
        duration: plan.totalDuration,
        segments: plan.segments.length,
        audioClips: plan.audioPlans.length,
        watermark: job.watermark,
      },
      'Starting ffmpeg render',
    );

    await runFfmpeg(args, {
      cwd: tempDir,
      timeoutMs: 30 * 60 * 1000,
      onProgress: (seconds) => {
        const now = Date.now();
        if (now - lastProgressAt < 500) return;
        lastProgressAt = now;
        const percent = plan.totalDuration > 0 ? (seconds / plan.totalDuration) * 100 : 0;
        void updateJobProgress(jobId, Math.max(1, Math.min(99, percent)));
      },
      onStderr: (chunk) => {
        logger.debug({ jobId, stderr: chunk.trim() }, 'ffmpeg stderr');
      },
    });

    const finalPath = path.join(EXPORTS_DIR, `${jobId}.mp4`);
    await fsp.rm(finalPath, { force: true }).catch(() => undefined);
    await fsp.rename(outputPath, finalPath);

    const relativePath = path.relative(config.storageRoot, finalPath).split(path.sep).join('/');
    const retentionHours = Math.max(1, config.exportRetentionHours);
    const expiresAt = new Date(Date.now() + retentionHours * 60 * 60 * 1000);

    await prisma.exportJob.update({
      where: { job_id: jobId },
      data: {
        status: 'done',
        progress: 100,
        file_path: relativePath,
        file_name: job.file_name,
        completed_at: new Date(),
        expires_at: expiresAt,
        error_message: null,
      },
    });

    logger.info({ jobId, filePath: relativePath, expiresAt }, 'Export job completed');
  } catch (err) {
    const details = extractErrorDetails(err);
    logger.error(
      {
        jobId,
        code: details.code,
        err,
        stderr: details.stderr,
      },
      'Export job failed',
    );
    await prisma.exportJob
      .update({
        where: { job_id: jobId },
        data: {
          status: 'failed',
          error_message: `${details.message} (Job #${jobId})`,
          completed_at: new Date(),
        },
      })
      .catch(() => undefined);
  } finally {
    if (tempDir) {
      await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

interface QueuedJob {
  jobId: number;
  logger: FastifyBaseLogger;
}

const queue: QueuedJob[] = [];
let running = 0;

async function processQueue(): Promise<void> {
  if (running >= Math.max(1, config.exportConcurrency)) return;
  const next = queue.shift();
  if (!next) return;

  running += 1;
  try {
    await renderExportJob(next.jobId, next.logger);
  } catch (err) {
    next.logger.error({ jobId: next.jobId, err }, 'Unexpected error while processing export job');
    await prisma.exportJob
      .update({
        where: { job_id: next.jobId },
        data: {
          status: 'failed',
          error_message: 'Ekspor gagal karena kesalahan tak terduga. Silakan coba lagi.',
          completed_at: new Date(),
        },
      })
      .catch(() => undefined);
  } finally {
    running -= 1;
    void processQueue();
  }
}

export function enqueueExportJob(jobId: number, logger: FastifyBaseLogger): void {
  queue.push({ jobId, logger });
  void processQueue();
}

let cleanupTimer: NodeJS.Timeout | null = null;
let cleanupRunning = false;

async function cleanupOrphanTempDirs(logger: FastifyBaseLogger): Promise<void> {
  try {
    const entries = await fsp.readdir(EXPORTS_DIR, { withFileTypes: true });
    const retentionMs = Math.max(1, config.exportRetentionHours) * 60 * 60 * 1000;
    const cutoff = Date.now() - retentionMs;
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('tmp-')) continue;
      const fullPath = path.join(EXPORTS_DIR, entry.name);
      try {
        const stat = await fsp.stat(fullPath);
        if (stat.mtimeMs < cutoff) {
          await fsp.rm(fullPath, { recursive: true, force: true });
          logger.info({ path: fullPath }, 'Removed orphan export temp directory');
        }
      } catch {
        // ignore individual entry errors
      }
    }
  } catch (err: any) {
    if (err?.code !== 'ENOENT') {
      logger.warn({ err }, 'Failed to clean orphan export temp directories');
    }
  }
}

async function runCleanup(logger: FastifyBaseLogger): Promise<void> {
  if (cleanupRunning) return;
  cleanupRunning = true;
  try {
    await fsp.mkdir(EXPORTS_DIR, { recursive: true });
    const now = new Date();
    const expired = await prisma.exportJob.findMany({
      where: {
        expires_at: { lt: now },
        file_path: { not: null },
      },
    });

    for (const job of expired) {
      if (!job.file_path) continue;
      const absolute = path.resolve(config.storageRoot, job.file_path);
      const root = path.resolve(config.storageRoot);
      if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) continue;
      await fsp.rm(absolute, { force: true }).catch(() => undefined);
      await prisma.exportJob
        .update({ where: { job_id: job.job_id }, data: { file_path: null } })
        .catch(() => undefined);
      logger.info({ jobId: job.job_id }, 'Removed expired export file');
    }

    await cleanupOrphanTempDirs(logger);
  } catch (err) {
    logger.error({ err }, 'Export cleanup failed');
  } finally {
    cleanupRunning = false;
  }
}

async function recoverStaleJobs(logger: FastifyBaseLogger): Promise<void> {
  try {
    const result = await prisma.exportJob.updateMany({
      where: { status: { in: ['queued', 'rendering'] } },
      data: {
        status: 'failed',
        error_message:
          'Ekspor terhenti karena server direstart sebelum render selesai. Silakan jalankan ekspor ulang.',
        completed_at: new Date(),
      },
    });
    if (result.count > 0) {
      logger.warn({ count: result.count }, 'Marked stale export jobs as failed after restart');
    }
  } catch (err) {
    logger.error({ err }, 'Failed to recover stale export jobs');
  }
}

export function startExportCleanup(logger: FastifyBaseLogger): void {
  if (cleanupTimer) return;
  void recoverStaleJobs(logger);
  void runCleanup(logger);
  cleanupTimer = setInterval(() => {
    void runCleanup(logger);
  }, 60 * 60 * 1000);
  cleanupTimer.unref?.();
}

