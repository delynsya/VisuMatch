import dotenv from 'dotenv';
import path from 'path';

// Load core-api/.env explicitly (independent of the current working directory)
// and always override stale shell values. This must happen before any config
// value (including Midtrans credentials) is read.
dotenv.config({
  path: path.resolve(__dirname, '../../.env'),
  override: true,
});

const isProduction = process.env.NODE_ENV === 'production';

function cleanEnvValue(raw: string | undefined): string {
  return String(raw || '')
    .replace(/^\s*["']|["']\s*$/g, '')
    .replace(/[\r\n\t]/g, '')
    .trim();
}

function cleanSecret(raw: string | undefined): string {
  return cleanEnvValue(raw).replace(/\s+/g, '');
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} belum diisi. Salin .env.example ke .env lalu isi nilainya.`
    );
  }
  return value;
}

const jwtSecret = required('JWT_SECRET');
const encryptionKey = required('ENCRYPTION_KEY');
const internalServiceToken = required('INTERNAL_SERVICE_TOKEN');

const smtpPort = parseInt(process.env.SMTP_PORT || '587', 10);

function positiveInt(raw: string | undefined, fallback: number): number {
  const parsed = parseInt(raw || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function ratio(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : fallback;
}

function positiveNumber(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function negativeNumber(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed < 0 ? parsed : fallback;
}

function nonNegativeInt(raw: string | undefined, fallback: number): number {
  const parsed = parseInt(raw || '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function oneOf<T extends string>(raw: string | undefined, allowed: readonly T[], fallback: T): T {
  const value = String(raw || '').trim().toLowerCase();
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

const storageRoot = path.resolve(process.env.STORAGE_ROOT || '../storage');
const exportTempRoot = process.env.EXPORT_TEMP_ROOT
  ? path.resolve(process.env.EXPORT_TEMP_ROOT)
  : path.join(storageRoot, 'export-tmp');

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  host: process.env.HOST || '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  encryptionKey,
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://localhost:8001',
  internalServiceToken,
  mockAi: process.env.MOCK_AI === 'true',
  storageRoot,
  corsOrigin: process.env.CORS_ORIGIN || '',

  // Heavy-work governance for a small server (2 vCPU / 4 GB, no GPU).
  // Hosted STT (when added) bypasses the global heavy lock.
  sttProvider: oneOf(process.env.STT_PROVIDER, ['local', 'hosted'] as const, 'local'),
  heavyQueueMaxLength: nonNegativeInt(process.env.HEAVY_QUEUE_MAX_LENGTH, 5),

  // SMTP Settings
  smtpHost: (process.env.SMTP_HOST || '').trim(),
  smtpPort: Number.isNaN(smtpPort) ? 587 : smtpPort,
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: (process.env.SMTP_USER || '').trim(),
  smtpPass: process.env.SMTP_PASS || '',
  mailFrom: (process.env.MAIL_FROM || 'VisuMatch <no-reply@visumatch.local>').replace(/^["']|["']$/g, '').trim(),

  // Production Admin Seeder
  adminUsername: process.env.ADMIN_USERNAME,
  adminEmail: process.env.ADMIN_EMAIL,
  adminPassword: process.env.ADMIN_PASSWORD,

  // Video export (FFmpeg)
  ffmpegPath: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobePath: process.env.FFPROBE_PATH || 'ffprobe',
  exportRetentionHours: positiveInt(process.env.EXPORT_RETENTION_HOURS, 6),
  exportConcurrency: positiveInt(process.env.EXPORT_CONCURRENCY, 1),
  exportWatermarkText: process.env.EXPORT_WATERMARK_TEXT || 'VisuMatch',
  exportMaxDownloadBytes: positiveInt(process.env.EXPORT_MAX_DOWNLOAD_BYTES, 500 * 1024 * 1024),
  // Front-door limits: reject requests that are too large for this server.
  exportMaxDurationSec: positiveInt(process.env.EXPORT_MAX_DURATION_SEC, 900),
  exportDefaultResolution: oneOf(
    process.env.EXPORT_DEFAULT_RESOLUTION,
    ['720p', '1080p'] as const,
    '720p',
  ),
  exportMaxResolution: oneOf(
    process.env.EXPORT_MAX_RESOLUTION,
    ['720p', '1080p'] as const,
    '1080p',
  ),
  exportMaxClips: positiveInt(process.env.EXPORT_MAX_CLIPS, 80),
  exportMaxLayers: positiveInt(process.env.EXPORT_MAX_LAYERS, 4),
  exportMaxTextClips: positiveInt(process.env.EXPORT_MAX_TEXT_CLIPS, 40),
  // FFmpeg resource usage: light preset and a hard thread cap.
  exportThreads: positiveInt(process.env.EXPORT_THREADS, 2),
  exportPreset: process.env.EXPORT_PRESET || 'veryfast',
  exportTimeoutMs: positiveInt(process.env.EXPORT_TIMEOUT_MS, 30 * 60 * 1000),
  exportTempRoot,
  exportTempTtlMs: positiveInt(process.env.EXPORT_TEMP_TTL_MS, 6 * 60 * 60 * 1000),
  // Linux low-priority wrapper (ignored on Windows).
  exportLowPriority: process.env.EXPORT_LOW_PRIORITY !== 'false',
  exportNiceLevel: nonNegativeInt(process.env.EXPORT_NICE_LEVEL, 10),
  exportIoniceClass: nonNegativeInt(process.env.EXPORT_IONICE_CLASS, 2),
  exportIoniceLevel: nonNegativeInt(process.env.EXPORT_IONICE_LEVEL, 7),
  exportSystemdScope: process.env.EXPORT_SYSTEMD_SCOPE !== 'false',
  exportMemoryMax: process.env.EXPORT_MEMORY_MAX || '1500M',
  exportCpuQuota: process.env.EXPORT_CPU_QUOTA || '150%',

  // Plan limits
  freeDailyExportLimit: positiveInt(process.env.FREE_DAILY_EXPORT_LIMIT, 3),
  premiumDailyExportLimit: positiveInt(process.env.PREMIUM_DAILY_EXPORT_LIMIT, 30),
  freeMaxProjects: positiveInt(process.env.FREE_MAX_PROJECTS, 5),
  premiumMaxProjects: positiveInt(process.env.PREMIUM_MAX_PROJECTS, 50),
  premiumTrialDays: positiveInt(process.env.PREMIUM_TRIAL_DAYS, 7),
  expiryReminderDays: positiveInt(process.env.EXPIRY_REMINDER_DAYS, 3),

  // Uploaded B-Roll clips (per file + per-plan quota)
  maxUploadClipBytes: positiveInt(process.env.MAX_UPLOAD_CLIP_MB, 200) * 1024 * 1024,
  maxUploadClipDuration: positiveInt(process.env.MAX_UPLOAD_CLIP_DURATION_SEC, 300),
  freeMaxUploadClips: positiveInt(process.env.FREE_MAX_UPLOAD_CLIPS, 5),
  freeMaxUploadBytes: positiveInt(process.env.FREE_MAX_UPLOAD_BYTES_MB, 500) * 1024 * 1024,
  premiumMaxUploadClips: positiveInt(process.env.PREMIUM_MAX_UPLOAD_CLIPS, 50),
  premiumMaxUploadBytes: positiveInt(process.env.PREMIUM_MAX_UPLOAD_BYTES_MB, 5120) * 1024 * 1024,

  // Legal B-Roll sources (Wikimedia Commons / Internet Archive)
  // The User-Agent must identify the application and a contact address so it
  // complies with the Wikimedia/Internet Archive automation policies. No
  // personal contact is hard-coded here; set it through the environment.
  brollUserAgent: process.env.BROLL_USER_AGENT || 'VisuMatch/1.0',
  brollHttpTimeoutMs: positiveInt(process.env.BROLL_HTTP_TIMEOUT_MS, 12000),
  brollCacheTtlSec: positiveInt(process.env.BROLL_CACHE_TTL_SEC, 300),
  brollMaxDownloadBytes: positiveInt(process.env.BROLL_MAX_DOWNLOAD_MB, 100) * 1024 * 1024,
  brollMaxDurationSec: positiveInt(process.env.BROLL_MAX_DURATION_SEC, 300),
  brollDownloadTimeoutMs: positiveInt(process.env.BROLL_DOWNLOAD_TIMEOUT_MS, 120000),
  brollMaxRedirects: positiveInt(process.env.BROLL_MAX_REDIRECTS, 3),
  brollDownloadAllowedHosts: (process.env.BROLL_DOWNLOAD_ALLOWED_HOSTS || 'upload.wikimedia.org,archive.org')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean),
  brollWikimediaEnabled: process.env.BROLL_WIKIMEDIA_ENABLED !== 'false',
  brollInternetArchiveEnabled: process.env.BROLL_INTERNET_ARCHIVE_ENABLED !== 'false',
  // Auto-generated B-roll may reuse the same clip at most this many times.
  // Manual clips added by the user are never limited or counted.
  brollAutoMaxReuse: positiveInt(process.env.BROLL_AUTO_MAX_REUSE, 2),
  // Optional audio fingerprinting (AudD) is OFF by default: the title must come
  // from the user's own ID3 tags or file name, never from a third-party catalog.
  brollFingerprintEnabled: process.env.BROLL_FINGERPRINT_ENABLED === 'true',

  // Auto-generate only: allow Wikimedia/Internet Archive as sources. Turning
  // this off affects auto-generate ONLY; manual search and /search keep using
  // these sources. Default true.
  brollAutoUseOpenSources: process.env.BROLL_AUTO_USE_OPEN_SOURCES !== 'false',
  // Auto-generate only: smaller per-clip size cap (pre-filtered from metadata)
  // because downloads are slow. Manual add/search keep BROLL_MAX_DOWNLOAD_MB.
  brollAutoMaxDownloadBytes:
    positiveInt(process.env.BROLL_AUTO_MAX_DOWNLOAD_MB, 30) * 1024 * 1024,
  // Auto-generate only: per-download and total download time budget.
  brollAutoDownloadTimeoutMs: positiveInt(process.env.BROLL_AUTO_DOWNLOAD_TIMEOUT_MS, 60000),
  brollAutoTotalDownloadTimeoutMs: positiveInt(
    process.env.BROLL_AUTO_TOTAL_DOWNLOAD_TIMEOUT_MS,
    180000,
  ),
  // Auto-generate only: cap the number of heavy (open-source) downloads.
  brollAutoMaxHeavyDownloads: positiveInt(process.env.BROLL_AUTO_MAX_HEAVY_DOWNLOADS, 4),

  // Auto subtitle (Whisper transcript + optional Gemini cleanup)
  subtitleMaxChars: positiveInt(process.env.SUBTITLE_MAX_CHARS, 42),
  subtitleMaxLines: positiveInt(process.env.SUBTITLE_MAX_LINES, 2),
  subtitleMinCueSec: positiveInt(process.env.SUBTITLE_MIN_CUE_SEC, 1),
  subtitleMaxCueSec: positiveInt(process.env.SUBTITLE_MAX_CUE_SEC, 7),
  subtitleInstrumentalGapSec: positiveInt(process.env.SUBTITLE_INSTRUMENTAL_GAP_SEC, 3),
  subtitleInstrumentalText: process.env.SUBTITLE_INSTRUMENTAL_TEXT || '♪ Instrumen ♪',
  subtitleMusicText: process.env.SUBTITLE_MUSIC_TEXT || '♪ Musik ♪',
  // Reject very long audio before running (costly) transcription.
  subtitleMaxAudioDurationSec: positiveInt(process.env.SUBTITLE_MAX_AUDIO_DURATION_SEC, 1800),
  // Upper bound on subtitle lines to keep the timeline sane.
  subtitleMaxLinesTotal: positiveInt(process.env.SUBTITLE_MAX_LINES_TOTAL, 500),
  // Reject a Gemini cleanup that rewrites too many words (0..1 of tokens) and
  // fall back to the raw Whisper transcript instead.
  subtitleMaxTokenChangeRatio: ratio(process.env.SUBTITLE_MAX_TOKEN_CHANGE_RATIO, 0.35),
  // Verbose subtitle diagnostics (raw vs refined text, confidence). No secrets.
  subtitleDebug: process.env.SUBTITLE_DEBUG === 'true',
  // Extra closing/CTA phrases that Whisper tends to hallucinate on
  // instrumental parts (comma separated). Only dropped when the segment is
  // flagged as non-speech (low confidence / high no_speech), never a real lyric.
  subtitleHallucinationPhrases: (process.env.SUBTITLE_HALLUCINATION_PHRASES || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
  // Single-word calls to action ("like", "share", ...). Dropped only when the
  // segment itself looks like non-speech, so a genuine one-word lyric survives.
  subtitleSingleWordCtas: (process.env.SUBTITLE_SINGLE_WORD_CTAS || 'like,share,subscribe,subrek,subcribe')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
  subtitleNoSpeechThreshold: ratio(process.env.SUBTITLE_NO_SPEECH_THRESHOLD, 0.6),
  subtitleAvgLogprobThreshold: negativeNumber(process.env.SUBTITLE_AVG_LOGPROB_THRESHOLD, -0.8),

  // Transcription timeout scales with audio length instead of a fixed 5 min.
  // timeout = max(minMs, audioDurationSec * 1000 * factor).
  brollTranscribeTimeoutMinMs: positiveInt(process.env.BROLL_TRANSCRIBE_TIMEOUT_MS, 180000),
  brollTranscribeTimeoutFactor: positiveInt(process.env.BROLL_TRANSCRIBE_TIMEOUT_FACTOR, 8),
  // Max auto-generate jobs running at once (each may transcribe + download).
  brollMaxConcurrentJobs: positiveInt(process.env.BROLL_MAX_CONCURRENT_JOBS, 2),
  // How long a successful transcription result is reused (per audio/language/model).
  transcribeCacheTtlMs: positiveInt(process.env.TRANSCRIBE_CACHE_TTL_SEC, 86400) * 1000,
  // Rough transcription time estimate: seconds of processing per second of the
  // full source file. Default 0.8 (a medium model took ~0.8x audio duration on
  // the reference machine). Calibrated at runtime from the last real job.
  transcribeEstimateFactor: positiveNumber(process.env.TRANSCRIBE_ESTIMATE_FACTOR, 0.8),
  // Safety cap on audio windows accepted from the timeline editor.
  audioWindowsMaxCount: positiveInt(process.env.AUDIO_WINDOWS_MAX_COUNT, 50),
  // Dedicated secret for short-lived B-Roll stream tokens. Never reuse
  // JWT_SECRET or ENCRYPTION_KEY. When empty, an ephemeral per-process secret
  // is generated (tokens stop working after a restart).
  brollStreamSecret: cleanSecret(process.env.BROLL_STREAM_SECRET),
  brollStreamTokenTtlSec: positiveInt(process.env.BROLL_STREAM_TOKEN_TTL_SEC, 900),

  // Midtrans (sandbox)
  midtransMode: cleanEnvValue(process.env.MIDTRANS_MODE) || 'sandbox',
  midtransServerKey: cleanSecret(process.env.MIDTRANS_SERVER_KEY),
  midtransClientKey: cleanSecret(process.env.MIDTRANS_CLIENT_KEY),
  midtransSnapUrl:
    cleanEnvValue(process.env.MIDTRANS_SNAP_URL) ||
    'https://app.sandbox.midtrans.com/snap/snap.js',
  midtransApiBase:
    cleanEnvValue(process.env.MIDTRANS_API_BASE) ||
    'https://api.sandbox.midtrans.com',
  midtransSnapBase:
    cleanEnvValue(process.env.MIDTRANS_SNAP_BASE) ||
    'https://app.sandbox.midtrans.com',
  midtransVerifyStatus: process.env.MIDTRANS_VERIFY_STATUS !== 'false',
  midtransExpiryMinutes: positiveInt(process.env.MIDTRANS_EXPIRY_MINUTES, 1440),
};

