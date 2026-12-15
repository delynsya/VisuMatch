/**
 * Title detection helpers for the auto B-roll planner.
 *
 * A title is only taken from the user's own file: ID3 tags first, then the file
 * name when it still looks like a real title. Garbage such as "audio_final_v2",
 * random numbers, quality tags or downloader suffixes is rejected.
 */

const TITLE_NOISE_TOKENS = new Set([
  'audio', 'video', 'music', 'mv', 'official', 'lyrics', 'lyric', 'hd', 'hq',
  '4k', '1080p', '720p', 'mp3', 'wav', 'mp4', 'm4a', 'download', 'ytshorts',
  'savetube', 'youtube', 'vevo',
]);

const GENERIC_TITLE_TOKENS = new Set([
  'audio', 'video', 'track', 'song', 'untitled', 'final', 'new', 'copy', 'music',
  'lagu', 'test', 'recording', 'output', 'mix', 'master', 'take', 'mixdown',
  'bounce', 'demo', 'temp', 'tmp', 'file', 'export', 'render', 'edit', 'version',
]);

/** Quality/format noise that never belongs to a song title. */
const TITLE_FORMAT_TOKEN_RE = /^(?:\d{3,4}p|\d{1,3}k|\d{1,3}hz|\d{2,3}kbps|v\d+)$/i;
/** Random hex/uuid fragments, e.g. "a3f9c2". */
const TITLE_HASH_TOKEN_RE = /^[a-f0-9]{6,}$/i;

export function isGarbageTitle(title?: string): boolean {
  if (!title) return true;
  const tokens = title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) return true;
  if (tokens.join(' ').length < 3) return true;
  return tokens.every(
    (token) =>
      GENERIC_TITLE_TOKENS.has(token) ||
      /^\d+$/.test(token) ||
      /^v\d+$/.test(token) ||
      TITLE_FORMAT_TOKEN_RE.test(token) ||
      TITLE_HASH_TOKEN_RE.test(token),
  );
}

/**
 * Derive a likely song title from a file name. Returns an empty string when the
 * name does not look like a title (e.g. "audio_final_v2", "recording_001").
 */
export function cleanTitleFromFilename(fileName?: string): string {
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
      if (TITLE_FORMAT_TOKEN_RE.test(lower)) return false;
      if (TITLE_HASH_TOKEN_RE.test(lower)) return false;
      if (/\d{4,}/.test(lower)) return false;
      if (TITLE_NOISE_TOKENS.has(lower)) return false;
      if (GENERIC_TITLE_TOKENS.has(lower)) return false;
      return true;
    });

  const result = tokens.join(' ').trim();
  return isGarbageTitle(result) ? '' : result;
}
