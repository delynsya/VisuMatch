import 'dotenv/config';
import path from 'path';

const isProduction = process.env.NODE_ENV === 'production';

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

  // Midtrans (sandbox)
  midtransMock: process.env.MIDTRANS_MOCK !== 'false',
  midtransMode: process.env.MIDTRANS_MODE || 'sandbox',
  midtransServerKey: process.env.MIDTRANS_SERVER_KEY || '',
  midtransClientKey: process.env.MIDTRANS_CLIENT_KEY || '',
  midtransSnapUrl: process.env.MIDTRANS_SNAP_URL || 'https://app.sandbox.midtrans.com/snap/snap.js',
  midtransApiBase: process.env.MIDTRANS_API_BASE || 'https://api.sandbox.midtrans.com',
  midtransSnapBase: process.env.MIDTRANS_SNAP_BASE || 'https://app.sandbox.midtrans.com',
  midtransVerifyStatus: process.env.MIDTRANS_VERIFY_STATUS !== 'false',
  midtransExpiryMinutes: positiveInt(process.env.MIDTRANS_EXPIRY_MINUTES, 1440),
};

