import fsp from 'fs/promises';
import path from 'path';
import axios from 'axios';
import { parseFile } from 'music-metadata';
import { prisma } from '../utils/prisma.js';
import { aiClient, AudioContextSegment } from '../integrations/aiClient.js';
import { dynamicExternalSearchProvider } from '../integrations/externalSearchProvider.js';
import { BRollSearchResult } from '../integrations/pexelsClient.js';
import { pipelineService } from './pipelineService.js';
import {
  hasUsableTags,
  rankBrollResults,
  scoreBrollRelevance,
  MIN_RELEVANCE_SCORE,
  MIN_ACCEPTABLE_SCORE,
} from './brollRelevance.js';
import { AppError } from '../utils/errors.js';
import { config } from '../config/env.js';
import { debugLog } from '../utils/debugLog.js';

export interface AudioContextMatchInput {
  projectId: number;
  /** Absolute path on disk (used for ID3 parsing / fingerprinting). */
  absoluteFilePath?: string;
  /** Path relative to STORAGE_ROOT (used by the Python AI service). */
  relativeFilePath?: string;
  originalFileName?: string;
  manualContextHint?: string;
  aspectRatio?: string;
  durationHint?: number;
  language?: string;
  rangeStart?: number;
  rangeEnd?: number;
  maxClips?: number;
  minClipDuration?: number;
  maxClipDuration?: number;
  append?: boolean;
}

export interface AudioMetadataInfo {
  songTitle: string;
  artist: string | null;
  genre: string | null;
  bpm: number | null;
  duration: number;
  contextSource: 'id3' | 'fingerprint' | 'manual' | 'filename';
}

export interface AudioContextAnalysis {
  song_title: string;
  artist: string | null;
  genre: string | null;
  mood: string;
  bpm: number;
  duration: number;
  context_source: AudioMetadataInfo['contextSource'];
  llm_source: 'llm' | 'fallback';
  transcription: {
    attempted: boolean;
    used: boolean;
    reason?: string;
  };
  segments: AudioContextSegment[];
}

export interface AudioContextMatchResult {
  success: boolean;
  analysis: AudioContextAnalysis & {
    range_start?: number;
    range_end?: number;
    requested_max_clips?: number;
    appended?: boolean;
    api_calls?: { gemini: number; pixabay: number };
  };
  media: {
    media_id: number;
    file_name: string;
    duration: number;
    detected_song_title: string | null;
    detected_mood: string | null;
    bpm_tempo: number | null;
  } | null;
  clips: unknown[];
  warnings: string[];
}

interface MoodRule {
  mood: string;
  keywords: string[];
  queries: string[];
  bpm: number;
}

const MOOD_RULES: MoodRule[] = [
  {
    mood: 'high energy',
    keywords: ['drift', 'racing', 'race', 'tokyo', 'neon', 'energy', 'energetic', 'fast', 'edm', 'rock', 'hype', 'adrenaline', 'speed'],
    queries: [
      'night city neon lights',
      'car drifting smoke',
      'jdm car racing',
      'tokyo street night',
      'speedometer close up',
      'crowd concert lights',
    ],
    bpm: 128,
  },
  {
    mood: 'calm',
    keywords: ['calm', 'chill', 'lofi', 'lo-fi', 'ambient', 'slow', 'relax', 'relaxing', 'peaceful', 'soft', 'acoustic', 'sunset'],
    queries: [
      'calm ocean waves sunset',
      'misty forest aerial',
      'slow clouds time lapse',
      'coffee morning light',
      'quiet lake reflection',
    ],
    bpm: 72,
  },
  {
    mood: 'melancholic',
    keywords: ['sad', 'melancholic', 'melancholy', 'rain', 'lonely', 'nostalgia', 'nostalgic', 'emotional', 'blue'],
    queries: [
      'rain on window city',
      'lonely street night',
      'silhouette sunset',
      'empty room shadows',
      'foggy road headlights',
    ],
    bpm: 76,
  },
  {
    mood: 'epic',
    keywords: ['epic', 'cinematic', 'orchestral', 'trailer', 'dramatic', 'heroic', 'battle', 'powerful'],
    queries: [
      'mountain aerial cinematic',
      'storm clouds time lapse',
      'desert dunes sunset',
      'ocean cliffs drone',
      'dramatic sky sunrise',
    ],
    bpm: 92,
  },
  {
    mood: 'dark',
    keywords: ['dark', 'horror', 'mystery', 'mysterious', 'gritty', 'industrial', 'techno', 'underground'],
    queries: [
      'dark alley neon rain',
      'smoke low light portrait',
      'underground tunnel lights',
      'night skyline storm',
      'black and white street',
    ],
    bpm: 110,
  },
];

// Neutral fallback only. Deliberately avoids nature/landscape so an unknown
// title never silently turns into beaches, mountains or forests.
const DEFAULT_QUERIES = [
  'cinematic city street',
  'urban lifestyle cinematic',
  'abstract light bokeh',
  'slow motion lights',
  'cinematic b roll',
];

interface ThemeRule {
  theme: string;
  keywords: string[];
  queries: string[];
}

// Explicit visual themes that must win over generic mood when the song title
// clearly references them (e.g. "Tokyo Drift" -> racing, "Ocean Waves" -> nature).
const THEME_RULES: ThemeRule[] = [
  {
    theme: 'racing',
    keywords: [
      'drift', 'drifting', 'racing', 'race', 'racer', 'car', 'cars', 'jdm', 'tokyo',
      'speed', 'speeding', 'motor', 'motorcycle', 'motorsport', 'highway', 'drive',
      'streetracing', 'nightdrive', 'turbo', 'engine',
    ],
    queries: [
      'car drifting smoke',
      'jdm car racing',
      'night city car street',
      'tokyo street night',
      'speedometer close up',
    ],
  },
  {
    theme: 'nature',
    keywords: [
      'nature', 'forest', 'mountain', 'ocean', 'sea', 'beach', 'river', 'waterfall',
      'jungle', 'wildlife', 'landscape', 'desert', 'snow', 'lake', 'sunset', 'sunrise',
      'sky', 'valley', 'island', 'rainforest',
    ],
    queries: [
      'aerial forest landscape',
      'ocean waves beach',
      'mountain peak drone',
      'river waterfall nature',
      'sunset sky landscape',
    ],
  },
  {
    theme: 'city',
    keywords: [
      'city', 'urban', 'street', 'downtown', 'skyline', 'neon', 'night', 'traffic',
      'subway', 'rooftop', 'skyscraper',
    ],
    queries: [
      'city street night',
      'neon city skyline',
      'urban street lifestyle',
      'downtown traffic',
      'city lights bokeh',
    ],
  },
];

const TITLE_NOISE_TOKENS = new Set([
  'audio', 'video', 'music', 'mv', 'official', 'lyrics', 'lyric', 'hd', 'hq',
  '4k', '1080p', '720p', 'mp3', 'wav', 'mp4', 'm4a', 'download', 'ytshorts',
  'savetube', 'youtube', 'vevo',
]);

const GENERIC_TITLE_TOKENS = new Set([
  'audio', 'video', 'track', 'song', 'untitled', 'final', 'new', 'copy', 'music',
  'lagu', 'test', 'recording', 'output', 'mix', 'master', 'take',
]);

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function cleanTitleFromFilename(fileName?: string): string {
  if (!fileName) return '';

  // Remove the media extension and known downloader suffixes such as
  // ".savetube.me" without stripping legitimate dotted titles (e.g. "Mr.Brightside").
  const base = fileName
    .replace(/\.(mp3|wav|mp4|m4a|mov|webm|ogg|aac|flac)$/i, '')
    .replace(/\.(savetube|y2mate|youtube|youtu|vevo|soundcloud|mp3juices)(\.[a-z]{2,4})?$/i, '');

  const cleaned = base
    .replace(/^\d{1,3}[\s._-]+/, '')
    .replace(/[\[(].*?[\])]/g, ' ')
    .replace(/[_.-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const tokens = cleaned
    .split(' ')
    .filter((token) => {
      const lower = token.toLowerCase();
      if (!lower) return false;
      if (/^\d+$/.test(lower)) return false;
      if (/^v\d+$/i.test(lower)) return false;
      if (TITLE_NOISE_TOKENS.has(lower)) return false;
      return true;
    });

  const result = tokens.join(' ').trim();
  return isGarbageTitle(result) ? '' : result;
}

function isGarbageTitle(title?: string): boolean {
  if (!title) return true;
  const tokens = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) return true;
  return tokens.every(
    (token) => GENERIC_TITLE_TOKENS.has(token) || /^\d+$/.test(token) || /^v\d+$/.test(token)
  );
}

function detectTheme(text: string): ThemeRule | null {
  if (!text) return null;
  const lower = text.toLowerCase();
  const tokens = new Set(lower.replace(/[-/]/g, ' ').split(/\s+/).filter(Boolean));

  for (const rule of THEME_RULES) {
    const tokenHit = rule.keywords.some((keyword) => tokens.has(keyword));
    const phraseHit = rule.keywords.some(
      (keyword) => keyword.includes(' ') && lower.includes(keyword)
    );
    if (tokenHit || phraseHit) {
      return rule;
    }
  }

  return null;
}

function orientationFromAspectRatio(aspectRatio?: string): 'landscape' | 'portrait' | 'square' {
  if (aspectRatio === '9:16') return 'portrait';
  if (aspectRatio === '1:1') return 'square';
  return 'landscape';
}

function detectMood(text: string): MoodRule {
  const lower = text.toLowerCase();
  const tokens = new Set(lower.replace(/[-/]/g, ' ').split(/\s+/).filter(Boolean));

  for (const rule of MOOD_RULES) {
    const tokenHit = rule.keywords.some((keyword) => tokens.has(keyword));
    const phraseHit = rule.keywords.some((keyword) => keyword.length > 3 && lower.includes(keyword));
    if (tokenHit || phraseHit) {
      return rule;
    }
  }

  return { mood: 'neutral', keywords: [], queries: DEFAULT_QUERIES, bpm: 100 };
}

function roundTime(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Build a bounded, gapless B-roll plan inside [windowStart, windowEnd].
 * Clip count, clip length and window are enforced here so a request can never
 * flood the timeline or cover the whole song by accident.
 */
function buildWindowPlan(
  rawSegments: AudioContextSegment[],
  windowStart: number,
  windowEnd: number,
  maxClips: number,
  minClipDuration: number,
  maxClipDuration: number
): AudioContextSegment[] {
  const safeEnd = Math.max(windowStart + 0.5, windowEnd);
  const start = clamp(windowStart, 0, safeEnd - 0.5);
  const end = safeEnd;
  const limit = Math.max(1, Math.round(maxClips));
  const low = Math.max(0.5, minClipDuration);
  const high = Math.max(low, maxClipDuration);

  const prepared = (rawSegments || [])
    .filter((item) => item && (typeof item.search_query === 'string' || Array.isArray(item.keywords)))
    .map((item) => {
      const keywords = Array.isArray(item.keywords)
        ? item.keywords
            .map((keyword) => String(keyword).trim().slice(0, 80))
            .filter(Boolean)
            .slice(0, 6)
        : [];
      const rawQuery = typeof item.search_query === 'string' ? item.search_query.trim() : '';
      const query = rawQuery || keywords.slice(0, 3).join(' ');
      return {
        start: clamp(Number(item.start) || 0, start, end),
        end: clamp(Number(item.end) || 0, start, end),
        search_query: query.slice(0, 100),
        keywords,
        mood: (item.mood || 'neutral').trim().slice(0, 100),
        reason: (item.reason || '').trim(),
      };
    })
    .filter((item) => item.search_query.length > 0)
    .sort((a, b) => a.start - b.start);

  const sourceAt = (cursor: number): AudioContextSegment | null => {
    for (const item of prepared) {
      if (item.start <= cursor && cursor < item.end) return item;
    }
    const preceding = prepared.filter((item) => item.start <= cursor);
    if (preceding.length > 0) return preceding[preceding.length - 1];
    return prepared[0] || null;
  };

  const desired = Math.min(Math.max((end - start) / limit, low), high);
  const result: AudioContextSegment[] = [];
  let cursor = start;
  let index = 0;

  while (cursor < end - 0.05 && result.length < limit) {
    let stop = Math.min(cursor + desired, end);
    if (end - stop < 1.0) stop = end;
    if (stop - cursor < 0.5) break;
    const source = sourceAt(cursor);
    result.push({
      start: roundTime(cursor),
      end: roundTime(stop),
      search_query: source?.search_query || 'cinematic b roll',
      keywords: source?.keywords || [],
      mood: source?.mood || 'neutral',
      reason: source?.reason || 'Window plan',
    });
    cursor = stop;
    index += 1;
  }

  return result;
}

function buildHeuristicPlan(
  metadata: AudioMetadataInfo,
  transcriptText: string | undefined,
  windowStart: number,
  windowEnd: number,
  maxClips: number,
  minClipDuration: number,
  maxClipDuration: number
): { overallMood: string; bpm: number; segments: AudioContextSegment[] } {
  const text = [metadata.songTitle, metadata.artist, metadata.genre, transcriptText]
    .filter(Boolean)
    .join(' ');
  const rule = detectMood(text);
  const titleText = [metadata.songTitle, metadata.artist, metadata.genre]
    .filter(Boolean)
    .join(' ');
  const theme = detectTheme(titleText) || detectTheme(text);
  const queries = theme?.queries || (rule.mood !== 'neutral' ? rule.queries : DEFAULT_QUERIES);
  const bpm = metadata.bpm || rule.bpm;

  const end = Math.max(windowStart + 0.5, windowEnd);
  const limit = Math.max(1, Math.round(maxClips));
  const low = Math.max(0.5, minClipDuration);
  const high = Math.max(low, maxClipDuration);
  const desired = Math.min(Math.max((end - windowStart) / limit, low), high);
  const segments: AudioContextSegment[] = [];
  let cursor = Math.max(0, windowStart);
  let index = 0;

  while (cursor < end - 0.05 && segments.length < limit) {
    let stop = Math.min(cursor + desired, end);
    if (end - stop < 1.0) stop = end;
    if (stop - cursor < 0.5) break;
    const query = queries[index % queries.length];
    segments.push({
      start: roundTime(cursor),
      end: roundTime(stop),
      search_query: query,
      keywords: queries.slice(0, 6),
      mood: rule.mood,
      reason: theme
        ? `Fallback theme match from song title (${theme.theme})`
        : 'Fallback mood match from song title, genre, and context hint',
    });
    cursor = stop;
    index += 1;
  }

  return { overallMood: rule.mood, bpm, segments };
}
function moodRuleFor(mood: string): MoodRule {
  return (
    MOOD_RULES.find((rule) => rule.mood === mood) || {
      mood: mood || 'neutral',
      keywords: [],
      queries: DEFAULT_QUERIES,
      bpm: 100,
    }
  );
}

/**
 * Build a tiered list of stock queries for a segment:
 * specific query -> AI keywords -> slightly broader phrase -> same-theme mood
 * queries -> neutral cinematic defaults. Never jumps to an unrelated theme.
 */
function buildQueryCandidates(
  segment: AudioContextSegment,
  moodRule: MoodRule,
  themeRule: ThemeRule | null
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const push = (value?: string): void => {
    const query = (value || '').trim().slice(0, 100);
    if (!query) return;
    const key = query.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(query);
  };

  push(segment.search_query);

  for (const keyword of segment.keywords || []) {
    push(keyword);
  }

  // Broaden progressively by dropping the last word (e.g. "car drifting smoke"
  // -> "car drifting"), which keeps the subject but widens the search.
  const words = segment.search_query.split(/\s+/).filter(Boolean);
  if (words.length >= 3) {
    push(words.slice(0, words.length - 1).join(' '));
  }

  for (const query of moodRule.queries) {
    push(query);
  }

  if (themeRule) {
    for (const query of themeRule.queries) {
      push(query);
    }
  }

  for (const query of DEFAULT_QUERIES) {
    push(query);
  }

  return candidates.slice(0, 10);
}

/**
 * Optional hook for audio fingerprinting (AudD API).
 * Only runs when AUDD_API_KEY is configured and ID3 metadata is missing.
 */
async function fingerprintAudio(
  absoluteFilePath: string
): Promise<{ title?: string; artist?: string; genre?: string } | null> {
  const apiKey = process.env.AUDD_API_KEY;
  if (!apiKey) return null;

  try {
    const buffer = await fsp.readFile(absoluteFilePath);
    const form = new FormData();
    form.append('api_token', apiKey);
    form.append('return', 'timecode,apple_music,deezer,spotify');
    form.append('file', new Blob([buffer]), path.basename(absoluteFilePath));

    const res = await axios.post('https://api.audd.io/', form, {
      timeout: 15000,
      maxBodyLength: Infinity,
    });

    if (res.data?.status === 'success' && res.data?.result) {
      const result = res.data.result;
      return {
        title: result.title || undefined,
        artist: result.artist || undefined,
        genre: result.apple_music?.genreNames?.[0] || undefined,
      };
    }
  } catch (err) {
    // Fingerprinting is a best-effort enhancement; never fail the request.
  }

  return null;
}

async function extractMetadata(input: AudioContextMatchInput): Promise<AudioMetadataInfo> {
  let title: string | undefined;
  let artist: string | undefined;
  let genre: string | undefined;
  let bpm: number | null = null;
  let duration: number | undefined;
  let contextSource: AudioMetadataInfo['contextSource'] = 'filename';

  if (input.absoluteFilePath) {
    try {
      const metadata = await parseFile(input.absoluteFilePath, {
        duration: true,
        skipCovers: true,
      });

      const id3Title = metadata.common.title?.trim();
      artist = metadata.common.artist?.trim();
      genre = metadata.common.genre?.[0]?.trim();
      duration = metadata.format.duration;
      bpm = typeof metadata.common.bpm === 'number' ? metadata.common.bpm : null;

      // Prefer real ID3 metadata, but ignore obviously useless tag values.
      if (id3Title && !isGarbageTitle(id3Title)) {
        title = id3Title;
        contextSource = 'id3';
      }
    } catch (err) {
      // Unsupported / corrupt tags -> continue with filename / manual fallback.
    }
  }

  if (!title && input.absoluteFilePath) {
    const fingerprint = await fingerprintAudio(input.absoluteFilePath);
    if (fingerprint?.title) {
      title = fingerprint.title;
      artist = artist || fingerprint.artist;
      genre = genre || fingerprint.genre;
      contextSource = 'fingerprint';
    }
  }

  if (!title) {
    const manualHint = input.manualContextHint?.trim();
    const filenameTitle = cleanTitleFromFilename(input.originalFileName);

    // A user-supplied title is the preferred fallback when ID3 is missing.
    if (manualHint && !isGarbageTitle(manualHint)) {
      title = manualHint;
      contextSource = 'manual';
    } else if (filenameTitle) {
      title = filenameTitle;
      contextSource = 'filename';
    }
  }

  if (!title) {
    title = 'Untitled Audio';
  }

  debugLog('metadata', 'resolved song title', {
    title,
    artist: artist || null,
    genre: genre || null,
    contextSource,
    originalFileName: input.originalFileName || null,
    manualContextHint: input.manualContextHint || null,
  });

  const safeDuration =
    duration && duration > 0
      ? duration
      : input.durationHint && input.durationHint > 0
        ? input.durationHint
        : 30;

  if (bpm !== null && (bpm < 40 || bpm > 220)) {
    bpm = null;
  }

  return {
    songTitle: title.slice(0, 255),
    artist: artist ? artist.slice(0, 255) : null,
    genre: genre ? genre.slice(0, 100) : null,
    bpm,
    duration: Number(safeDuration.toFixed(2)),
    contextSource,
  };
}

async function tryTranscribe(
  input: AudioContextMatchInput,
  language: string
): Promise<{ attempted: boolean; used: boolean; text?: string; reason?: string }> {
  if (!input.relativeFilePath) {
    return { attempted: false, used: false, reason: 'no_file_uploaded' };
  }

  // In mock mode the AI service returns canned narration that would pollute
  // song analysis, so we skip STT and rely on metadata/mood instead.
  if (config.mockAi) {
    return { attempted: false, used: false, reason: 'mock_ai_mode' };
  }

  try {
    const res = await aiClient.transcribe(input.relativeFilePath, language);
    const text = res.segments
      .map((segment) => segment.text)
      .join(' ')
      .trim();

    if (!text) {
      return { attempted: true, used: false, reason: 'instrumental_or_silent' };
    }

    return { attempted: true, used: true, text };
  } catch (err: any) {
    return {
      attempted: true,
      used: false,
      reason: err?.message || 'transcription_failed',
    };
  }
}

async function persistDetectedMetadata(
  input: AudioContextMatchInput,
  metadata: AudioMetadataInfo,
  mood: string,
  bpm: number
): Promise<AudioContextMatchResult['media']> {
  const latestMedia = await prisma.media_ARoll.findFirst({
    where: { project_id: input.projectId },
    orderBy: { uploaded_at: 'desc' },
  });

  if (latestMedia) {
    const updated = await prisma.media_ARoll.update({
      where: { media_id: latestMedia.media_id },
      data: {
        detected_song_title: metadata.songTitle,
        detected_mood: mood.slice(0, 100),
        bpm_tempo: bpm,
      },
    });

    return {
      media_id: updated.media_id,
      file_name: updated.file_name,
      duration: updated.duration,
      detected_song_title: updated.detected_song_title,
      detected_mood: updated.detected_mood,
      bpm_tempo: updated.bpm_tempo,
    };
  }

  if (!input.relativeFilePath || !input.originalFileName) {
    return null;
  }

  const created = await prisma.media_ARoll.create({
    data: {
      project_id: input.projectId,
      file_name: input.originalFileName.slice(0, 255),
      file_path: input.relativeFilePath.slice(0, 500),
      duration: metadata.duration,
      detected_song_title: metadata.songTitle,
      detected_mood: mood.slice(0, 100),
      bpm_tempo: metadata.bpm,
    },
  });

  return {
    media_id: created.media_id,
    file_name: created.file_name,
    duration: created.duration,
    detected_song_title: created.detected_song_title,
    detected_mood: created.detected_mood,
    bpm_tempo: created.bpm_tempo,
  };
}

export class AudioContextMatcherService {
  async match(input: AudioContextMatchInput): Promise<AudioContextMatchResult> {
    const warnings: string[] = [];
    const language = input.language || 'id';
    const aspectRatio = input.aspectRatio || '16:9';

    const metadata = await extractMetadata(input);
    const duration = metadata.duration;

    // Only analyze/fetch inside the requested window (defaults to the full song).
    const rangeStart = clamp(input.rangeStart ?? 0, 0, Math.max(0, duration - 0.5));
    const requestedEnd = input.rangeEnd ?? duration;
    const rangeEnd = clamp(requestedEnd, rangeStart + 0.5, duration);
    const maxClips = Math.max(1, Math.round(input.maxClips ?? 12));
    const minClipDuration = Math.max(1, input.minClipDuration ?? 3);
    const maxClipDuration = Math.max(minClipDuration, input.maxClipDuration ?? 6);
    const append = Boolean(input.append);
    const windowDuration = Number((rangeEnd - rangeStart).toFixed(2));

    // 1. Optional speech-to-text (instrumental audio simply skips this).
    const transcription = await tryTranscribe(input, language);
    if (transcription.attempted && !transcription.used) {
      warnings.push(
        `Transkripsi dilewati (${transcription.reason || 'tidak ada vokal'}). Analisis beralih ke mood & metadata musik.`
      );
    }

    // 2. Structured LLM context & mood engine (with local fallback).
    const hintText = [
      metadata.songTitle,
      metadata.artist,
      metadata.genre,
      input.manualContextHint,
    ]
      .filter(Boolean)
      .join(' ');
    const moodHint = detectMood(hintText);
    const titleTheme = detectTheme(hintText);

    debugLog('context-hints', 'title/mood hints resolved before AI call', {
      song_title: metadata.songTitle,
      mood_hint: moodHint.mood,
      title_theme: titleTheme?.theme || null,
    });

    const llmApiKey = await pipelineService.getLlmApiKey();
    let llmSource: 'llm' | 'fallback' = 'fallback';
    let overallMood: string;
    let bpm: number;
    let segments: AudioContextSegment[];
    let geminiCalls = 0;
    let pixabayCalls = 0;

    try {
      const analysisPayload = {
        song_title: metadata.songTitle,
        artist: metadata.artist,
        genre: metadata.genre,
        context_hint: input.manualContextHint || null,
        mood_hint: moodHint.mood,
        transcript: transcription.text || null,
        duration,
        language,
        aspect_ratio: aspectRatio,
        range_start: rangeStart,
        range_end: rangeEnd,
        max_clips: maxClips,
        min_clip_duration: minClipDuration,
        max_clip_duration: maxClipDuration,
      };

      debugLog('ai-payload', 'sending audio-context payload to ai-service', {
        ...analysisPayload,
        transcript_length: transcription.text?.length || 0,
        llm_key_configured: Boolean(llmApiKey),
      });

      geminiCalls += 1;
      const llmResult = await aiClient.analyzeAudioContext(analysisPayload, llmApiKey);

      debugLog('ai-result', 'raw audio-context result from ai-service', {
        source: llmResult.source,
        overall_mood: llmResult.overall_mood,
        bpm_estimate: llmResult.bpm_estimate,
        segments: llmResult.segments,
      });

      const normalized = buildWindowPlan(
        llmResult.segments,
        rangeStart,
        rangeEnd,
        maxClips,
        minClipDuration,
        maxClipDuration
      );
      if (normalized.length === 0) {
        throw new Error('LLM returned an empty segment plan');
      }

      llmSource = llmResult.source;
      overallMood = llmResult.overall_mood || normalized[0].mood || 'neutral';
      bpm = metadata.bpm || llmResult.bpm_estimate || 100;
      segments = normalized;
    } catch (err: any) {
      warnings.push(
        `LLM context engine tidak tersedia (${err?.message || 'unknown error'}). Menggunakan analisis mood heuristik.`
      );
      const fallback = buildHeuristicPlan(
        metadata,
        transcription.text,
        rangeStart,
        rangeEnd,
        maxClips,
        minClipDuration,
        maxClipDuration
      );
      debugLog('ai-fallback', 'heuristic fallback plan active', {
        reason: err?.message || 'unknown error',
        mood: fallback.overallMood,
        queries: fallback.segments.map((segment) => segment.search_query),
      });
      overallMood = fallback.overallMood;
      bpm = fallback.bpm;
      segments = fallback.segments;
    }

    // 3. Persist detected song metadata on Media_ARoll.
    const media = await persistDetectedMetadata(input, metadata, overallMood, bpm);

    // 4. Fetch B-Roll from Pexels/Pixabay for every planned segment.
    const orientation = orientationFromAspectRatio(aspectRatio);
    const fetched: { segment: AudioContextSegment; result: BRollSearchResult; bRollId: number }[] = [];

    const moodRule = moodRuleFor(overallMood);

    for (const segment of segments) {
      const candidates = buildQueryCandidates(segment, moodRule, titleTheme);
      let chosen: BRollSearchResult | null = null;
      let usedQuery = '';
      let usedTier = -1;
      let bestOverall:
        | { result: BRollSearchResult; score: number; query: string; tier: number }
        | null = null;

      for (let tier = 0; tier < candidates.length; tier += 1) {
        const query = candidates[tier];
        try {
          pixabayCalls += 1;
          const results = await dynamicExternalSearchProvider.search(query, 1, 6, orientation);
          debugLog('pixabay-result', 'stock provider hit count', {
            query,
            tier,
            hits: results?.length || 0,
          });

          if (!results || results.length === 0) continue;

          // Pexels does not expose tags, so keep provider relevance order.
          if (!hasUsableTags(results)) {
            chosen = results[0];
            usedQuery = query;
            usedTier = tier;
            break;
          }

          const best = rankBrollResults(query, results)[0];
          if (best) {
            if (!bestOverall || best.score > bestOverall.score) {
              bestOverall = { result: best.result, score: best.score, query, tier };
            }
            if (best.score >= MIN_RELEVANCE_SCORE) {
              chosen = best.result;
              usedQuery = query;
              usedTier = tier;
              break;
            }
          }
        } catch (err: any) {
          if (err?.message === 'EXTERNAL_PROVIDER_NOT_CONFIGURED') {
            throw new AppError(
              503,
              'EXTERNAL_PROVIDER_NOT_CONFIGURED',
              'API key Pexels/Pixabay belum dikonfigurasi. Tambahkan API key di panel Admin terlebih dahulu.'
            );
          }

          const status = err?.response?.status;
          if (status === 429) {
            warnings.push('Kuota API Pexels/Pixabay tercapai (429). Sebagian segmen dilewati.');
            break;
          }

          debugLog('pixabay-error', 'stock provider request failed', {
            query,
            tier,
            error: err?.message || 'provider error',
          });
        }
      }

      if (!chosen && bestOverall && bestOverall.score >= MIN_ACCEPTABLE_SCORE) {
        chosen = bestOverall.result;
        usedQuery = bestOverall.query;
        usedTier = bestOverall.tier;
        warnings.push(
          `Relevansi rendah untuk "${segment.search_query}". Memakai klip dengan skor ${bestOverall.score.toFixed(
            2
          )} dari query yang lebih umum "${bestOverall.query}".`
        );
      }

      if (!chosen) {
        warnings.push(
          `Tidak ada hasil video yang relevan untuk "${segment.search_query}" (semua fallback tema dicoba).`
        );
        continue;
      }

      debugLog('pixabay-query', 'final segment query used for stock provider', {
        start: segment.start,
        end: segment.end,
        original_query: segment.search_query,
        final_query: usedQuery,
        tier: usedTier,
        relevance_score: scoreBrollRelevance(usedQuery, chosen.tags || []),
        pixabay_id: chosen.id,
        video_tags: chosen.tags || [],
        keywords: segment.keywords || [],
        mood: segment.mood,
        reason: segment.reason,
        orientation,
        candidates,
      });

      try {
        const bRoll = await prisma.external_BRoll.create({
          data: {
            source_url: (chosen.preview_url || chosen.thumbnail_url || '').slice(0, 500),
            provider: chosen.provider || 'pexels',
            search_query: usedQuery.slice(0, 100),
            mood: segment.mood.slice(0, 100),
            thumbnail_url: chosen.thumbnail_url ? chosen.thumbnail_url.slice(0, 500) : null,
            duration: chosen.duration || null,
            external_id: chosen.id ? String(chosen.id).slice(0, 100) : null,
            tags:
              Array.isArray(chosen.tags) && chosen.tags.length > 0
                ? chosen.tags.join(', ').slice(0, 2000)
                : null,
          },
        });

        fetched.push({ segment, result: chosen, bRollId: bRoll.b_roll_id });
      } catch (err: any) {
        warnings.push(`Gagal menyimpan B-Roll untuk "${usedQuery}": ${err?.message || 'database error'}`);
      }
    }

    if (fetched.length === 0) {
      throw new AppError(
        502,
        'BROLL_FETCH_FAILED',
        'Tidak ada klip B-Roll yang berhasil diambil. Periksa kuota/API key provider atau koneksi internet.'
      );
    }

    // 5. Sync Timeline_EDL track V2 atomically.
    // Append mode keeps existing clips and only inserts non-overlapping results,
    // so "Generate lagi" can extend the timeline window by window.
    let toCreate = fetched;
    if (append) {
      const existing = await prisma.timeline_EDL.findMany({
        where: { project_id: input.projectId, track_layer: 'V2' },
        select: { start_pos: true, end_pos: true },
      });
      toCreate = fetched.filter(
        (item) =>
          !existing.some(
            (clip) => item.segment.start < clip.end_pos && item.segment.end > clip.start_pos
          )
      );
      if (toCreate.length === 0) {
        warnings.push(
          'Rentang yang dipilih sudah terisi klip B-Roll. Geser rentang untuk menambah hasil baru.'
        );
      }
    }

    const clips = await prisma.$transaction(async (tx) => {
      if (!append) {
        // Replace only the clips inside the selected window; keep the rest.
        await tx.timeline_EDL.deleteMany({
          where: {
            project_id: input.projectId,
            track_layer: 'V2',
            AND: [
              { start_pos: { lt: rangeEnd } },
              { end_pos: { gt: rangeStart } },
            ],
          },
        });
      }

      const createdClips = [];
      for (const item of toCreate) {
        const clip = await tx.timeline_EDL.create({
          data: {
            project_id: input.projectId,
            track_layer: 'V2',
            start_pos: item.segment.start,
            end_pos: item.segment.end,
            b_roll_id: item.bRollId,
            asset_id: null,
          },
          include: {
            b_roll: true,
            asset: true,
          },
        });
        createdClips.push(clip);
      }

      await tx.projects.update({
        where: { project_id: input.projectId },
        data: { updated_at: new Date() },
      });

      return createdClips;
    });

    debugLog('auto-broll-summary', 'bounded generation summary', {
      window_start: rangeStart,
      window_end: rangeEnd,
      window_duration: windowDuration,
      max_clips: maxClips,
      clip_duration: [minClipDuration, maxClipDuration],
      planned_segments: segments.length,
      created_clips: clips.length,
      gemini_calls: geminiCalls,
      pixabay_calls: pixabayCalls,
      append,
    });

    return {
      success: true,
      analysis: {
        song_title: metadata.songTitle,
        artist: metadata.artist,
        genre: metadata.genre,
        mood: overallMood,
        bpm,
        duration,
        context_source: metadata.contextSource,
        llm_source: llmSource,
        transcription: {
          attempted: transcription.attempted,
          used: transcription.used,
          reason: transcription.reason,
        },
        segments,
        range_start: rangeStart,
        range_end: rangeEnd,
        requested_max_clips: maxClips,
        appended: append,
        api_calls: { gemini: geminiCalls, pixabay: pixabayCalls },
      },
      media,
      clips,
      warnings,
    };
  }
}

export const audioContextMatcher = new AudioContextMatcherService();
