/**
 * Auto-subtitle text processing.
 *
 * Whisper is the single source of truth for words and timing. This module:
 *  - cleans hallucinated / repeated transcript segments,
 *  - splits text into short subtitle cues (<= maxChars) with clamped timing,
 *  - inserts "♪ Instrumen ♪" cues for long instrumental gaps,
 *  - validates Gemini's refined output tolerantly (spelling/punctuation fixes
 *    are allowed; genuinely new words are rejected).
 *
 * It is pure (no I/O) so it is fully unit-testable.
 */

export interface WhisperWord {
  start: number;
  end: number;
  word: string;
  probability?: number | null;
}

export interface WhisperSegment {
  start: number;
  end: number;
  text: string;
  avg_logprob?: number | null;
  no_speech_prob?: number | null;
  compression_ratio?: number | null;
  lowConfidence?: boolean;
  words?: WhisperWord[];
}

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
  type: 'lyric' | 'instrument';
  /** Kept but uncertain (low Whisper confidence) — surface for user review. */
  lowConfidence?: boolean;
  /** Same line text appeared earlier (e.g. a recurring chorus) — review hint. */
  repeated?: boolean;
}

export interface SubtitleOptions {
  duration: number;
  maxChars: number;
  maxLines: number;
  minCueDuration: number;
  maxCueDuration: number;
  instrumentalGap: number;
  instrumentalText: string;
  musicText: string;
  /** When true (e.g. unknown duration / no speech detected) prefer ♪ Musik ♪. */
  lowConfidence?: boolean;
}

export const DEFAULT_SUBTITLE_OPTIONS: Omit<SubtitleOptions, 'duration'> = {
  maxChars: 42,
  maxLines: 2,
  minCueDuration: 1,
  maxCueDuration: 7,
  instrumentalGap: 3,
  instrumentalText: '♪ Instrumen ♪',
  musicText: '♪ Musik ♪',
  lowConfidence: false,
};

// Common Whisper hallucination phrases on music/instrumental audio.
const HALLUCINATION_EXACT = new Set([
  '',
  '...',
  '…',
  '♪',
  'musik',
  'music',
  '[musik]',
  '[music]',
  '(musik)',
  '(music)',
  'thank you',
  'thanks',
  'thank you for watching',
  'thanks for watching',
  'please subscribe',
  'like and subscribe',
  'subscribe',
  'terima kasih',
  'sampai jumpa',
]);

const HALLUCINATION_PATTERNS: RegExp[] = [
  /^(terima kasih|thanks?)\b.*(menonton|mendengarkan|watch)/i,
  /^(jangan lupa )?(like|subscribe|subrek|subcribe)/i,
  /^sampai jumpa/i,
  /^selamat datang di (channel|video)/i,
  /^(this is|it's) (a |an )?(music|song)/i,
  /^(instrumental|musik|music) (only|instrumental)/i,
];

/**
 * Closing / call-to-action phrases Whisper commonly hallucinates over
 * instrumental parts. These are only dropped when the segment itself looks like
 * non-speech, so a real lyric that happens to contain the same words survives.
 */
const CLOSING_PHRASE_PATTERNS: RegExp[] = [
  /^(please\s+)?(jangan lupa )?(like|share|subscribe|subrek|subcribe)\b/i,
  /^(like|share|subscribe)[\s,]+(and|&)[\s,]+(share|subscribe)/i,
  /^(terima kasih|thanks?|thank you)\b.*(menonton|mendengarkan|watch|tonton)/i,
  /^(terima kasih|thanks?|thank you)[.!… ]*$/i,
  /^(sampai jumpa|see you|bye)\b/i,
  /^(selamat datang di|welcome to|welcome back to)\b/i,
  /^(semoga (bermanfaat|menghibur)|hope you (enjoy|liked))/i,
];

/** Pure junk that is always dropped regardless of confidence. */
const ALWAYS_DROP_PATTERNS: RegExp[] = [
  /^(instrumental|musik|music) (only|instrumental)/i,
  /^(this is|it's) (a |an )?(music|song)/i,
];

const JUNK_EXACT = new Set([
  '',
  '...',
  '…',
  '♪',
  'musik',
  'music',
  '[musik]',
  '[music]',
  '(musik)',
  '(music)',
]);

export interface HallucinationConfig {
  /** Extra multi-word closing/CTA phrases (lowercase). */
  closingPhrases: string[];
  /** Single-word CTAs dropped only when the segment looks like non-speech. */
  singleWordCtas: string[];
  /** no_speech_prob at or above this is treated as non-speech. */
  noSpeechThreshold: number;
  /** avg_logprob at or below this is treated as low confidence. */
  avgLogprobThreshold: number;
}

export const DEFAULT_HALLUCINATION_CONFIG: HallucinationConfig = {
  closingPhrases: [],
  singleWordCtas: ['like', 'share', 'subscribe', 'subrek', 'subcribe'],
  noSpeechThreshold: 0.6,
  avgLogprobThreshold: -0.8,
};

function collapseWhitespace(value: string): string {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function wordTokens(value: string): string[] {
  return (collapseWhitespace(value).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) as string[];
}

/** True when the segment carries no usable confidence metadata at all. */
function hasConfidenceMetadata(segment: WhisperSegment): boolean {
  return (
    segment.lowConfidence === true ||
    Number.isFinite(Number(segment.avg_logprob)) ||
    Number.isFinite(Number(segment.no_speech_prob))
  );
}

/**
 * A segment is "non-speech" when Whisper itself is unsure: low average
 * log-probability, a high no-speech probability, a very high compression ratio
 * (repetition), or an explicit low-confidence flag.
 */
export function looksLikeNonSpeech(
  segment: WhisperSegment,
  config: HallucinationConfig = DEFAULT_HALLUCINATION_CONFIG,
): boolean {
  if (segment.lowConfidence === true) return true;
  const avgLogprob = Number(segment.avg_logprob);
  const noSpeech = Number(segment.no_speech_prob);
  const compression = Number(segment.compression_ratio);
  if (Number.isFinite(avgLogprob) && avgLogprob <= config.avgLogprobThreshold) return true;
  if (Number.isFinite(noSpeech) && noSpeech >= config.noSpeechThreshold) return true;
  if (Number.isFinite(compression) && compression >= 2.4) return true;
  return false;
}

export function isHallucination(text: string): boolean {
  const normalized = collapseWhitespace(text);
  const lowered = normalized.toLowerCase();
  if (HALLUCINATION_EXACT.has(lowered)) return true;
  if (!/[\p{L}\p{N}]/u.test(normalized)) return true;
  if (HALLUCINATION_PATTERNS.some((pattern) => pattern.test(normalized))) return true;

  const words = wordTokens(normalized);
  if (words.length >= 3 && new Set(words).size === 1) return true;
  if (words.length >= 4 && new Set(words).size / words.length < 0.35) return true;
  return false;
}

export interface HallucinationVerdict {
  drop: boolean;
  /** Why it was dropped, for the review screen (Indonesian, user-facing). */
  reason?: 'cta_non_speech' | 'single_word_cta' | 'junk' | 'repeat_loop';
}

/**
 * Decide whether a segment is a hallucination. Closing/CTA phrases and
 * single-word CTAs are only dropped when the segment looks like non-speech (or,
 * for multi-word CTAs, when Whisper supplied no confidence metadata at all).
 * Junk (empty, no letters, repeated words) is always dropped. Legitimate lyrics
 * are never removed.
 */
export function classifyHallucination(
  text: string,
  segment: WhisperSegment = { start: 0, end: 0, text },
  config: HallucinationConfig = DEFAULT_HALLUCINATION_CONFIG,
): HallucinationVerdict {
  const normalized = collapseWhitespace(text);
  const lowered = normalized.toLowerCase();
  if (!normalized || !/[\p{L}\p{N}]/u.test(normalized)) {
    return { drop: true, reason: 'junk' };
  }
  if (JUNK_EXACT.has(lowered)) {
    return { drop: true, reason: 'junk' };
  }
  if (ALWAYS_DROP_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { drop: true, reason: 'junk' };
  }
  // Repetition/duplicate-word junk (e.g. "la la la la").
  const words = wordTokens(normalized);
  if (words.length >= 3 && new Set(words).size === 1) return { drop: true, reason: 'junk' };
  if (words.length >= 4 && new Set(words).size / words.length < 0.35) {
    return { drop: true, reason: 'junk' };
  }

  const nonSpeech = looksLikeNonSpeech(segment, config);

  // Single-word CTAs are checked before the closing patterns so "like" is only
  // dropped with explicit non-speech evidence, never as a generic closing line.
  if (words.length === 1 && config.singleWordCtas.includes(words[0])) {
    if (nonSpeech) return { drop: true, reason: 'single_word_cta' };
    return { drop: false };
  }

  // Multi-word closing / CTA phrases.
  const isClosing =
    CLOSING_PHRASE_PATTERNS.some((pattern) => pattern.test(normalized)) ||
    config.closingPhrases.some((phrase) => phrase && lowered.includes(phrase));
  if (isClosing) {
    // Drop only when the segment looks like non-speech; if Whisper gave no
    // confidence metadata at all we fall back to the legacy behaviour.
    if (nonSpeech || !hasConfidenceMetadata(segment)) {
      return { drop: true, reason: 'cta_non_speech' };
    }
    return { drop: false };
  }

  return { drop: false };
}

// Two identical lines this close in time (seconds) are treated as a Whisper
// loop and collapsed. The same line recurring after a larger gap is kept as a
// legitimate refrain/chorus.
const LOOP_MAX_GAP_SEC = 2;

export interface DroppedSegment {
  start: number;
  end: number;
  text: string;
  reason: NonNullable<HallucinationVerdict['reason']>;
}

export interface CleanWhisperReport {
  kept: WhisperSegment[];
  /** Segments removed as likely hallucinations, for review + restore. */
  dropped: DroppedSegment[];
}

/**
 * Drop empty/hallucinated segments and back-to-back repeats (Whisper loops),
 * while KEEPING a legitimate refrain that recurs much later in time. Confidence
 * metadata is preserved and used to flag uncertain segments for review.
 *
 * A repeat is collapsed only when it directly follows the previous kept line in
 * time (gap <= LOOP_MAX_GAP_SEC) AND is either low-confidence or carries no
 * confidence metadata at all. A high-confidence repeat after a real gap (chorus)
 * is always preserved.
 */
export function cleanWhisperSegmentsWithReport(
  segments: WhisperSegment[],
  config: HallucinationConfig = DEFAULT_HALLUCINATION_CONFIG,
): CleanWhisperReport {
  const kept: WhisperSegment[] = [];
  const dropped: DroppedSegment[] = [];
  let previousKey = '';
  let previousEnd = Number.NEGATIVE_INFINITY;
  for (const segment of segments || []) {
    const text = collapseWhitespace(segment?.text);
    if (!text) continue;
    const start = Number(segment.start);
    const end = Number(segment.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

    const verdict = classifyHallucination(text, segment, config);
    if (verdict.drop) {
      dropped.push({ start, end, text, reason: verdict.reason || 'junk' });
      continue;
    }

    const avgLogprob = Number(segment.avg_logprob);
    const noSpeech = Number(segment.no_speech_prob);
    const compression = Number(segment.compression_ratio);
    const hasConfidence = hasConfidenceMetadata(segment);
    const lowConfidence = looksLikeNonSpeech(segment, config);

    const key = text.toLowerCase();
    const isNearPrevious = start - previousEnd <= LOOP_MAX_GAP_SEC;
    const isLoop = key === previousKey && isNearPrevious && (lowConfidence || !hasConfidence);

    // Advance the time cursor to this segment so a continuous loop stays
    // collapsed, even across several dropped repeats.
    previousEnd = end;
    if (isLoop) {
      dropped.push({ start, end, text, reason: 'repeat_loop' });
      continue;
    }
    previousKey = key;

    kept.push({
      start,
      end,
      text,
      avg_logprob: Number.isFinite(avgLogprob) ? avgLogprob : undefined,
      no_speech_prob: Number.isFinite(noSpeech) ? noSpeech : undefined,
      compression_ratio: Number.isFinite(compression) ? compression : undefined,
      lowConfidence,
      words: Array.isArray(segment.words)
        ? segment.words
            .map((word) => ({
              start: Number(word.start),
              end: Number(word.end),
              word: collapseWhitespace(word.word),
              probability: Number.isFinite(Number(word.probability)) ? Number(word.probability) : undefined,
            }))
            .filter(
              (word) =>
                word.word &&
                Number.isFinite(word.start) &&
                Number.isFinite(word.end) &&
                word.end >= word.start,
            )
        : undefined,
    });
  }
  return { kept: kept.sort((a, b) => a.start - b.start), dropped };
}

export function cleanWhisperSegments(
  segments: WhisperSegment[],
  config: HallucinationConfig = DEFAULT_HALLUCINATION_CONFIG,
): WhisperSegment[] {
  return cleanWhisperSegmentsWithReport(segments, config).kept;
}

/**
 * Flag lyric cues whose text already appeared earlier in the cue list (e.g. a
 * recurring chorus). This is informational only — nothing is removed — so the
 * review screen can mark repeated lines without hiding a legitimate refrain.
 */
export function markRepeatedCues(cues: SubtitleCue[]): SubtitleCue[] {
  const seen = new Set<string>();
  return cues.map((cue) => {
    if (cue.type !== 'lyric') return cue;
    const key = collapseWhitespace(cue.text).toLowerCase();
    const repeated = key.length > 0 && seen.has(key);
    if (key) seen.add(key);
    return { ...cue, repeated };
  });
}

/**
 * Split text into chunks of at most `maxChars`, preferring word boundaries.
 * Long single words are hard-cut. `maxLines` bounds how many chunks one segment
 * may produce (extra text continues in following cues).
 */
export function splitTextIntoChunks(text: string, maxChars: number): string[] {
  const limit = Math.max(8, Math.floor(maxChars) || 42);
  const words = collapseWhitespace(text).split(' ').filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  const push = () => {
    if (current) {
      chunks.push(current);
      current = '';
    }
  };

  for (const word of words) {
    if (word.length > limit) {
      push();
      for (let i = 0; i < word.length; i += limit) {
        chunks.push(word.slice(i, i + limit));
      }
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= limit) {
      current = candidate;
    } else {
      push();
      current = word;
    }
  }
  push();
  return chunks.length ? chunks : [];
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

/**
 * Distribute a segment's [start, end] across chunks proportional to their
 * character length. Each cue is clamped to [minCueDuration, maxCueDuration] and
 * kept inside the segment where possible. When word timestamps are unavailable
 * this is the proportional-by-character fallback required by the spec.
 */
export function distributeTimes(
  start: number,
  end: number,
  chunks: string[],
  options: { minCueDuration: number; maxCueDuration: number },
): Array<{ start: number; end: number }> {
  if (chunks.length === 0) return [];
  if (chunks.length === 1) {
    const s = start;
    const e = Math.max(s + options.minCueDuration, end);
    return [{ start: s, end: Math.min(e, s + options.maxCueDuration) }];
  }

  const totalChars = chunks.reduce((acc, chunk) => acc + Math.max(1, chunk.length), 0);
  const span = Math.max(0, end - start);
  const result: Array<{ start: number; end: number }> = [];
  let cursor = start;

  for (let i = 0; i < chunks.length; i += 1) {
    const share = Math.max(1, chunks[i].length) / totalChars;
    let duration = span * share;
    duration = clamp(duration, options.minCueDuration, options.maxCueDuration);
    let cueEnd = i === chunks.length - 1 ? Math.max(cursor + options.minCueDuration, end) : cursor + duration;
    cueEnd = Math.min(cueEnd, cursor + options.maxCueDuration);
    if (cueEnd <= cursor) cueEnd = cursor + options.minCueDuration;
    result.push({ start: round3(cursor), end: round3(cueEnd) });
    cursor = cueEnd;
  }
  return result;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Greedily pack words into chunks whose joined text is <= `maxChars`, splitting
 * only on word boundaries (a single over-long word is hard-cut).
 */
export function packWordsIntoChunks(words: WhisperWord[], maxChars: number): WhisperWord[][] {
  const limit = Math.max(8, Math.floor(maxChars) || 42);
  const chunks: WhisperWord[][] = [];
  let current: WhisperWord[] = [];
  let currentLen = 0;
  for (const word of words) {
    const text = collapseWhitespace(word.word);
    if (!text) continue;
    if (text.length > limit) {
      if (current.length) {
        chunks.push(current);
        current = [];
        currentLen = 0;
      }
      chunks.push([{ ...word, word: text }]);
      continue;
    }
    const add = current.length ? text.length + 1 : text.length;
    if (current.length && currentLen + add > limit) {
      chunks.push(current);
      current = [{ ...word, word: text }];
      currentLen = text.length;
    } else {
      current.push({ ...word, word: text });
      currentLen += add;
    }
  }
  if (current.length) chunks.push(current);
  return chunks;
}

/**
 * Normalise display durations without ever moving a cue's start (which is the
 * first spoken word): enforce a minimum ~1s and a maximum ~7s, and never overlap
 * the next cue. When a cue is short, the end may be extended toward the next
 * cue's start (but no further).
 */
export function normalizeCueDurations(
  cues: SubtitleCue[],
  options: { minCueDuration: number; maxCueDuration: number },
): SubtitleCue[] {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const minDur = Math.max(0.1, options.minCueDuration);
  const maxDur = Math.max(minDur, options.maxCueDuration);
  return sorted.map((cue, index) => {
    const start = cue.start;
    const nextStart = index + 1 < sorted.length ? sorted[index + 1].start : null;
    let end = cue.end;
    if (end - start < minDur) end = start + minDur;
    if (end - start > maxDur) end = start + maxDur;
    if (nextStart != null && end > nextStart) end = nextStart;
    if (end <= start) {
      const room = nextStart != null ? Math.max(0.1, nextStart - start) : minDur;
      end = start + Math.min(minDur, room);
    }
    return { ...cue, start: round3(start), end: round3(end) };
  });
}

/**
 * Build deterministic lyric cues from cleaned Whisper segments.
 *
 * When per-word timestamps are available the line start is the first spoken
 * word and the line end is the last spoken word, split on word boundaries. This
 * removes the drift caused by character-proportional splitting inside a coarse
 * (or leading-silence-padded) Whisper segment. Proportional-by-character timing
 * is kept only as a fallback when word timestamps are unavailable.
 */
export function buildLyricCues(
  segments: WhisperSegment[],
  options: SubtitleOptions,
): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  for (const segment of segments) {
    const words = (segment.words || []).filter((word) => word && word.word);
    if (words.length > 0) {
      const chunks = packWordsIntoChunks(words, options.maxChars);
      for (const chunk of chunks) {
        if (chunk.length === 0) continue;
        const first = chunk[0];
        const last = chunk[chunk.length - 1];
        const text = collapseWhitespace(chunk.map((word) => word.word).join(' '));
        if (!text) continue;
        cues.push({
          start: round3(first.start),
          end: round3(Math.max(last.end, first.start)),
          text,
          type: 'lyric',
          lowConfidence: segment.lowConfidence === true,
        });
      }
      continue;
    }

    const chunks = splitTextIntoChunks(segment.text, options.maxChars);
    if (chunks.length === 0) continue;
    const times = distributeTimes(segment.start, segment.end, chunks, {
      minCueDuration: options.minCueDuration,
      maxCueDuration: options.maxCueDuration,
    });
    chunks.forEach((chunk, index) => {
      const time = times[index];
      if (!time) return;
      cues.push({
        start: time.start,
        end: time.end,
        text: chunk,
        type: 'lyric',
        lowConfidence: segment.lowConfidence === true,
      });
    });
  }
  return normalizeCueDurations(cues, options);
}

/**
 * Insert instrumental cues for gaps longer than `instrumentalGap`, including
 * the intro (before the first lyric) and outro (after the last lyric).
 */
export function insertInstrumentalCues(
  lyricCues: SubtitleCue[],
  duration: number,
  options: SubtitleOptions,
): SubtitleCue[] {
  const total = Math.max(0, Number(duration) || 0);
  const gapThreshold = Math.max(0.5, options.instrumentalGap);
  const result: SubtitleCue[] = [];
  const makeInstrument = (start: number, end: number): SubtitleCue => ({
    start: round3(start),
    end: round3(end),
    text: options.instrumentalText,
    type: 'instrument',
  });

  let cursor = 0;
  for (const cue of lyricCues) {
    if (cue.start - cursor > gapThreshold) {
      result.push(makeInstrument(cursor, cue.start));
    }
    result.push(cue);
    cursor = Math.max(cursor, cue.end);
  }
  if (total - cursor > gapThreshold) {
    result.push(makeInstrument(cursor, total));
  }
  return result;
}

export interface BuildSubtitleResult {
  cues: SubtitleCue[];
  instrumentalOnly: boolean;
  lowConfidence: boolean;
}

/**
 * Full deterministic pipeline: clean -> lyric cues -> instrumental gaps.
 * If the whole track has no lyrics, emit a single instrument/music cue.
 */
export function buildSubtitles(
  segments: WhisperSegment[],
  options: SubtitleOptions,
  config: HallucinationConfig = DEFAULT_HALLUCINATION_CONFIG,
): BuildSubtitleResult {
  const cleaned = cleanWhisperSegments(segments, config);
  const lyricCues = buildLyricCues(cleaned, options);

  if (lyricCues.length === 0) {
    const total = Math.max(0, Number(options.duration) || 0);
    const lowConfidence = Boolean(options.lowConfidence) || total <= 0;
    const text = lowConfidence ? options.musicText : options.instrumentalText;
    const cues: SubtitleCue[] =
      total > 0
        ? [{ start: 0, end: round3(total), text, type: 'instrument' }]
        : [];
    return { cues, instrumentalOnly: true, lowConfidence };
  }

  const withGaps = insertInstrumentalCues(lyricCues, options.duration, options);
  return { cues: markRepeatedCues(withGaps), instrumentalOnly: false, lowConfidence: false };
}

// ---------------------------------------------------------------------------
// Gemini output validation
// ---------------------------------------------------------------------------

/**
 * Optimal string alignment distance (Levenshtein + adjacent transposition as a
 * single edit). A simple typo like "tehre" -> "there" therefore counts as one
 * edit, which matches the "small spelling tolerance" requirement.
 */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const d: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) d[i][0] = i;
  for (let j = 0; j <= n; j += 1) d[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[m][n];
}

function allowedEdits(token: string): number {
  if (token.length <= 3) return 0;
  if (token.length <= 6) return 1;
  return 2;
}

function isSameWord(outputToken: string, sourceToken: string): boolean {
  if (outputToken === sourceToken) return true;
  return levenshtein(outputToken, sourceToken) <= allowedEdits(sourceToken);
}

/**
 * True when every word in the Gemini output has a close match in the source
 * transcript (spelling/punctuation/capitalization fixes are tolerated; a
 * genuinely new word makes this return false).
 */
export function isFaithfulToSource(outputText: string, sourceText: string): boolean {
  const sourceTokens = new Set(wordTokens(sourceText));
  if (sourceTokens.size === 0) return wordTokens(outputText).length === 0;
  const sourceList = Array.from(sourceTokens);
  for (const token of wordTokens(outputText)) {
    const found = sourceList.some((source) => isSameWord(token, source));
    if (!found) return false;
  }
  return true;
}

/**
 * Token-level edit distance (insert/delete/substitute), used to measure how
 * much a cleanup rewrote the transcript (dropped/reordered words included).
 */
function tokenEditDistance(a: string[], b: string[]): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    const cur = new Array<number>(n + 1);
    cur[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}

/**
 * Fraction (0..1) of the source transcript that the cleanup changed, measured
 * as token-level edit distance normalised by the source token count. A cleanup
 * that only fixes spelling/punctuation is ~0; dropping or rewriting many words
 * pushes it toward 1. Used to reject an unfaithful Gemini cleanup.
 */
export function tokenChangeRatio(outputText: string, sourceText: string): number {
  const outputTokens = wordTokens(outputText);
  const sourceTokens = wordTokens(sourceText);
  if (sourceTokens.length === 0) return outputTokens.length === 0 ? 0 : 1;
  return Math.min(1, tokenEditDistance(outputTokens, sourceTokens) / sourceTokens.length);
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

/**
 * Same-language validation: every output cue must only use words from the
 * source transcript, and the overall rewrite must stay within `maxChangeRatio`
 * (0..1) of tokens. Cue count may differ (Gemini may re-split), but the text
 * must be faithful to the Whisper transcript.
 */
export function validateSameLanguage(
  cues: SubtitleCue[],
  sourceText: string,
  maxChangeRatio = 0.5,
): ValidationResult {
  if (!cues.length) return { ok: false, reason: 'empty' };
  const lyricTexts: string[] = [];
  for (const cue of cues) {
    if (cue.type === 'instrument') continue;
    if (!isFaithfulToSource(cue.text, sourceText)) {
      return { ok: false, reason: 'new_words' };
    }
    lyricTexts.push(cue.text);
  }
  if (lyricTexts.length === 0) return { ok: false, reason: 'empty' };
  const changeRatio = tokenChangeRatio(lyricTexts.join(' '), sourceText);
  if (changeRatio > maxChangeRatio) {
    return { ok: false, reason: 'excessive_changes' };
  }
  return { ok: true };
}

/**
 * Translation validation: the output must keep the same number of lines and
 * (approximately) the same timing as the source cues. Text is not compared.
 */
export function validateTranslation(
  cues: SubtitleCue[],
  sourceCues: SubtitleCue[],
  toleranceSeconds = 0.35,
): ValidationResult {
  const sourceLyrics = sourceCues.filter((cue) => cue.type === 'lyric');
  const outputLyrics = cues.filter((cue) => cue.type === 'lyric');
  if (outputLyrics.length !== sourceLyrics.length) {
    return { ok: false, reason: 'line_count_mismatch' };
  }
  for (let i = 0; i < outputLyrics.length; i += 1) {
    const a = outputLyrics[i];
    const b = sourceLyrics[i];
    if (Math.abs(a.start - b.start) > toleranceSeconds || Math.abs(a.end - b.end) > toleranceSeconds) {
      return { ok: false, reason: 'timing_mismatch' };
    }
  }
  return { ok: true };
}
