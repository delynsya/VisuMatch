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
  storageRoot: path.resolve(process.env.STORAGE_ROOT || '../storage'),
  corsOrigin: process.env.CORS_ORIGIN || '',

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

