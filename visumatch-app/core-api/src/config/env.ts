import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ override: true });

const isProduction = process.env.NODE_ENV === 'production';

const jwtSecret = process.env.JWT_SECRET || (isProduction ? '' : '370503792820872b02572a2de83fc2e95c520b0d80807e48712308a1e0ca9ddf');
if (isProduction && !jwtSecret) {
  throw new Error('JWT_SECRET must be defined when NODE_ENV=production');
}

const encryptionKey = process.env.ENCRYPTION_KEY || (isProduction ? '' : 'c092ad69ae09def51851688678ee9ae96185482e8362659dfdea3715f4b669d0');
if (isProduction && !encryptionKey) {
  throw new Error('ENCRYPTION_KEY must be defined when NODE_ENV=production');
}

const smtpPort = parseInt(process.env.SMTP_PORT || '587', 10);

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  host: process.env.HOST || '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  encryptionKey,
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://localhost:8001',
  internalServiceToken: process.env.INTERNAL_SERVICE_TOKEN || 'visumatch-rahasia-2026-abc123xyz789',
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
};

