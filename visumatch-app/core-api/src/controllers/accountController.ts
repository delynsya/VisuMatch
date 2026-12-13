import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import {
  updateProfileSchema,
  changePasswordSchema,
  changeEmailCurrentSchema,
  changeEmailRequestSchema,
  changeEmailVerifySchema,
  deleteAccountSchema,
} from '../schemas/index.js';
import {
  createAndSendVerificationCode,
  serializeUser,
  effectivePlan,
} from './authController.js';
import {
  cleanupBrollAfterDeletion,
  collectProjectBrollIds,
} from '../services/brollStorageService.js';
import {
  getQuotaForUser,
  daysUntil,
  planLimits,
  trialEligibility,
} from '../services/subscriptionService.js';

const AVATAR_DIR = path.join(config.storageRoot, 'avatars');
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_MIME_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};
const AVATAR_EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function requireUser(request: FastifyRequest) {
  if (!request.user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Not authenticated');
  }
  return request.user;
}

function issueToken(user: {
  user_id: number;
  username: string;
  role: string;
  token_version: number;
}) {
  return jwt.sign(
    {
      userId: user.user_id,
      username: user.username,
      role: user.role,
      tv: user.token_version,
    },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn as any },
  );
}

async function removeFileIfExists(relativePath: string | null | undefined): Promise<void> {
  if (!relativePath) return;
  const root = path.resolve(config.storageRoot);
  const absolute = path.resolve(root, relativePath);
  if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) return;
  await fsp.rm(absolute, { force: true }).catch(() => undefined);
}

function avatarAbsolutePath(relativePath: string): string {
  return path.resolve(config.storageRoot, relativePath);
}

// ==========================================
// Profil
// ==========================================

export async function updateProfileHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const parseResult = updateProfileSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { username } = parseResult.data;

  const existing = await prisma.users.findUnique({ where: { username } });
  if (existing && existing.user_id !== current.userId) {
    throw new AppError(409, 'USERNAME_TAKEN', 'Username sudah digunakan');
  }

  const updated = await prisma.users.update({
    where: { user_id: current.userId },
    data: { username },
  });

  // Username ikut tersimpan di dalam JWT, jadi terbitkan token baru.
  const token = issueToken(updated);

  return reply.send({
    message: 'Profil berhasil diperbarui',
    token,
    user: serializeUser(updated),
  });
}

export async function uploadAvatarHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  if (!request.isMultipart()) {
    throw new AppError(400, 'INVALID_MULTIPART', 'Request harus multipart/form-data');
  }

  const data = await request.file({
    limits: { fileSize: MAX_AVATAR_BYTES, files: 1 },
  });
  if (!data) {
    throw new AppError(400, 'FILE_NOT_FOUND', 'File avatar tidak ditemukan');
  }

  const ext = AVATAR_MIME_EXT[data.mimetype];
  if (!ext) {
    data.file.resume();
    throw new AppError(422, 'UNSUPPORTED_MEDIA', 'Avatar harus berupa PNG, JPEG, atau WEBP');
  }

  await fsp.mkdir(AVATAR_DIR, { recursive: true });
  const fileName = `${current.userId}-${Date.now()}${ext}`;
  const absolute = path.join(AVATAR_DIR, fileName);

  try {
    await new Promise<void>((resolve, reject) => {
      const stream = fs.createWriteStream(absolute);
      data.file.on('limit', () => {
        stream.destroy();
        reject(new AppError(413, 'FILE_TOO_LARGE', 'Ukuran avatar maksimal 2 MB'));
      });
      data.file.on('error', reject);
      stream.on('error', reject);
      stream.on('finish', () => resolve());
      data.file.pipe(stream);
    });
  } catch (err) {
    await fsp.rm(absolute, { force: true }).catch(() => undefined);
    throw err;
  }

  if (data.file.truncated) {
    await fsp.rm(absolute, { force: true }).catch(() => undefined);
    throw new AppError(413, 'FILE_TOO_LARGE', 'Ukuran avatar maksimal 2 MB');
  }

  const stat = await fsp.stat(absolute).catch(() => null);
  if (!stat || stat.size === 0) {
    await fsp.rm(absolute, { force: true }).catch(() => undefined);
    throw new AppError(422, 'INVALID_AVATAR', 'File avatar tidak valid');
  }

  const previous = await prisma.users.findUnique({
    where: { user_id: current.userId },
    select: { avatar_path: true },
  });

  const relativePath = `avatars/${fileName}`;
  const updated = await prisma.users.update({
    where: { user_id: current.userId },
    data: { avatar_path: relativePath, avatar_updated_at: new Date() },
  });

  if (previous?.avatar_path) {
    await removeFileIfExists(previous.avatar_path);
  }

  return reply.send({
    message: 'Avatar berhasil diperbarui',
    user: serializeUser(updated),
  });
}

export async function deleteAvatarHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const user = await prisma.users.findUnique({
    where: { user_id: current.userId },
    select: { avatar_path: true },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const updated = await prisma.users.update({
    where: { user_id: current.userId },
    data: { avatar_path: null, avatar_updated_at: null },
  });

  await removeFileIfExists(user.avatar_path);

  return reply.send({
    message: 'Avatar dihapus',
    user: serializeUser(updated),
  });
}

export async function getAvatarHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const user = await prisma.users.findUnique({
    where: { user_id: current.userId },
    select: { avatar_path: true },
  });

  if (!user?.avatar_path) {
    throw new AppError(404, 'AVATAR_NOT_FOUND', 'Avatar belum diatur');
  }

  const absolute = avatarAbsolutePath(user.avatar_path);
  const root = path.resolve(config.storageRoot);
  if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) {
    throw new AppError(403, 'FORBIDDEN', 'Invalid avatar path');
  }

  let stat;
  try {
    stat = await fsp.stat(absolute);
  } catch {
    throw new AppError(404, 'AVATAR_NOT_FOUND', 'File avatar tidak ditemukan');
  }

  const ext = path.extname(absolute).toLowerCase();
  const contentType = AVATAR_EXT_MIME[ext] || 'application/octet-stream';

  reply.header('Content-Type', contentType);
  reply.header('Content-Length', stat.size);
  reply.header('Cache-Control', 'private, max-age=60');

  return reply.send(fs.createReadStream(absolute));
}

// ==========================================
// Keamanan
// ==========================================

export async function changePasswordHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const parseResult = changePasswordSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { current_password, new_password } = parseResult.data;

  const user = await prisma.users.findUnique({ where: { user_id: current.userId } });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const isCurrentValid = await bcrypt.compare(current_password, user.password_hash);
  if (!isCurrentValid) {
    throw new AppError(400, 'INVALID_CURRENT_PASSWORD', 'Kata sandi saat ini tidak cocok');
  }

  const isSameAsOld = await bcrypt.compare(new_password, user.password_hash);
  if (isSameAsOld) {
    throw new AppError(422, 'PASSWORD_UNCHANGED', 'Kata sandi baru harus berbeda dari kata sandi lama');
  }

  const passwordHash = await bcrypt.hash(new_password, 10);
  const updated = await prisma.users.update({
    where: { user_id: user.user_id },
    data: {
      password_hash: passwordHash,
      token_version: { increment: 1 },
    },
  });

  const token = issueToken(updated);
  request.log.info({ userId: updated.user_id }, 'User changed password');

  return reply.send({
    message: 'Kata sandi berhasil diubah. Sesi lain telah dikeluarkan.',
    token,
    user: serializeUser(updated),
  });
}

export async function logoutAllHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  await prisma.users.update({
    where: { user_id: current.userId },
    data: { token_version: { increment: 1 } },
  });

  request.log.info({ userId: current.userId }, 'User logged out from all devices');

  return reply.send({
    message: 'Semua perangkat telah dikeluarkan. Silakan masuk kembali.',
  });
}

// ==========================================
// Ganti email
// ==========================================

// Generic message so a wrong guess never reveals the real address.
const EMAIL_MISMATCH_MESSAGE = 'Email saat ini tidak cocok.';
const EMAIL_MISMATCH_WINDOW_MS = 15 * 60 * 1000;
const EMAIL_MISMATCH_MAX = 5;
const emailMismatchAttempts = new Map<number, number[]>();

function assertEmailAttemptsAllowed(userId: number): void {
  const now = Date.now();
  const recent = (emailMismatchAttempts.get(userId) || []).filter(
    (timestamp) => now - timestamp < EMAIL_MISMATCH_WINDOW_MS,
  );
  if (recent.length >= EMAIL_MISMATCH_MAX) {
    emailMismatchAttempts.set(userId, recent);
    throw new AppError(
      429,
      'EMAIL_ATTEMPT_LIMIT',
      'Terlalu banyak percobaan. Coba lagi beberapa saat lagi.',
    );
  }
  emailMismatchAttempts.set(userId, recent);
}

function recordEmailMismatch(userId: number): void {
  const now = Date.now();
  const recent = (emailMismatchAttempts.get(userId) || []).filter(
    (timestamp) => now - timestamp < EMAIL_MISMATCH_WINDOW_MS,
  );
  recent.push(now);
  emailMismatchAttempts.set(userId, recent);
}

function clearEmailMismatch(userId: number): void {
  emailMismatchAttempts.delete(userId);
}

function isCurrentEmailMatch(
  storedEmail: string | null,
  candidate: string,
): boolean {
  if (!storedEmail) return false;
  return storedEmail.trim().toLowerCase() === candidate.trim().toLowerCase();
}

export async function verifyCurrentEmailHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const parseResult = changeEmailCurrentSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const user = await prisma.users.findUnique({
    where: { user_id: current.userId },
    select: { user_id: true, email: true },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  assertEmailAttemptsAllowed(user.user_id);

  if (!isCurrentEmailMatch(user.email, parseResult.data.current_email)) {
    recordEmailMismatch(user.user_id);
    throw new AppError(400, 'EMAIL_MISMATCH', EMAIL_MISMATCH_MESSAGE);
  }

  clearEmailMismatch(user.user_id);

  return reply.send({ valid: true });
}

export async function requestEmailChangeHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const parseResult = changeEmailRequestSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { current_email: currentEmail, new_email: newEmail } = parseResult.data;

  const user = await prisma.users.findUnique({ where: { user_id: current.userId } });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  // Re-check the typed current email so the new address is only accepted once
  // the user has proven they know the account's current email.
  assertEmailAttemptsAllowed(user.user_id);
  if (!isCurrentEmailMatch(user.email, currentEmail)) {
    recordEmailMismatch(user.user_id);
    throw new AppError(400, 'EMAIL_MISMATCH', EMAIL_MISMATCH_MESSAGE);
  }
  clearEmailMismatch(user.user_id);

  if (user.email && user.email.toLowerCase() === newEmail.toLowerCase()) {
    throw new AppError(422, 'EMAIL_UNCHANGED', 'Email baru sama dengan email saat ini');
  }

  const existing = await prisma.users.findUnique({ where: { email: newEmail } });
  if (existing && existing.user_id !== user.user_id) {
    throw new AppError(409, 'EMAIL_TAKEN', 'Email sudah digunakan akun lain');
  }

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const hourCount = await prisma.email_Verifications.count({
    where: {
      user_id: user.user_id,
      purpose: 'change_email',
      created_at: { gte: oneHourAgo },
    },
  });
  if (hourCount >= 5) {
    throw new AppError(429, 'RATE_LIMIT_EXCEEDED', 'Batas permintaan ganti email tercapai (maks 5 kali per jam)');
  }

  const lastRequest = await prisma.email_Verifications.findFirst({
    where: { user_id: user.user_id, purpose: 'change_email' },
    orderBy: { created_at: 'desc' },
  });
  if (lastRequest) {
    const diffSec = (Date.now() - new Date(lastRequest.created_at).getTime()) / 1000;
    if (diffSec < 60) {
      throw new AppError(429, 'RESEND_TOO_SOON', 'Harap tunggu 60 detik sebelum meminta kode baru');
    }
  }

  await prisma.users.update({
    where: { user_id: user.user_id },
    data: { pending_email: newEmail },
  });

  try {
    await createAndSendVerificationCode(user.user_id, newEmail, 'change_email');
  } catch (err) {
    await prisma.users
      .update({ where: { user_id: user.user_id }, data: { pending_email: null } })
      .catch(() => undefined);
    throw err;
  }

  request.log.info({ userId: user.user_id }, 'Email change verification requested');

  return reply.send({
    message: 'Kode verifikasi dikirim ke email baru',
    has_pending_email: true,
  });
}

export async function verifyEmailChangeHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const parseResult = changeEmailVerifySchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { code } = parseResult.data;

  const user = await prisma.users.findUnique({ where: { user_id: current.userId } });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }
  if (!user.pending_email) {
    throw new AppError(400, 'NO_PENDING_EMAIL', 'Tidak ada permintaan ganti email yang aktif');
  }

  const verification = await prisma.email_Verifications.findFirst({
    where: {
      user_id: user.user_id,
      purpose: 'change_email',
      consumed_at: null,
    },
    orderBy: { created_at: 'desc' },
  });

  if (!verification) {
    throw new AppError(400, 'INVALID_CODE', 'Kode verifikasi tidak ditemukan atau sudah digunakan');
  }

  if (verification.attempts >= 5) {
    await prisma.email_Verifications.update({
      where: { verification_id: verification.verification_id },
      data: { consumed_at: new Date() },
    });
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Terlalu banyak percobaan yang salah. Silakan minta kode baru');
  }

  if (new Date() > new Date(verification.expires_at)) {
    throw new AppError(400, 'CODE_EXPIRED', 'Kode verifikasi telah kedaluwarsa');
  }

  const isValid = await bcrypt.compare(code, verification.code_hash);
  if (!isValid) {
    const updatedAttempts = verification.attempts + 1;
    await prisma.email_Verifications.update({
      where: { verification_id: verification.verification_id },
      data: {
        attempts: updatedAttempts,
        consumed_at: updatedAttempts >= 5 ? new Date() : null,
      },
    });

    if (updatedAttempts >= 5) {
      throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Terlalu banyak percobaan yang salah. Silakan minta kode baru');
    }

    throw new AppError(400, 'INVALID_CODE', 'Kode verifikasi salah');
  }

  const newEmail = user.pending_email;
  const existing = await prisma.users.findUnique({ where: { email: newEmail } });
  if (existing && existing.user_id !== user.user_id) {
    throw new AppError(409, 'EMAIL_TAKEN', 'Email sudah digunakan akun lain');
  }

  const now = new Date();
  await prisma.email_Verifications.update({
    where: { verification_id: verification.verification_id },
    data: { consumed_at: now },
  });

  const updated = await prisma.users.update({
    where: { user_id: user.user_id },
    data: {
      email: newEmail,
      email_verified_at: now,
      pending_email: null,
      token_version: { increment: 1 },
    },
  });

  const token = issueToken(updated);
  request.log.info({ userId: updated.user_id }, 'User email changed');

  return reply.send({
    message: 'Email berhasil diperbarui',
    token,
    user: serializeUser(updated),
  });
}

export async function cancelEmailChangeHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  await prisma.users.update({
    where: { user_id: current.userId },
    data: { pending_email: null },
  });

  await prisma.email_Verifications.updateMany({
    where: { user_id: current.userId, purpose: 'change_email', consumed_at: null },
    data: { consumed_at: new Date() },
  });

  return reply.send({
    message: 'Permintaan ganti email dibatalkan',
    has_pending_email: false,
  });
}

// ==========================================
// Langganan
// ==========================================

export async function getSubscriptionHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const user = await prisma.users.findUnique({
    where: { user_id: current.userId },
    select: {
      plan: true,
      plan_expires_at: true,
      auto_renew: true,
      trial_used: true,
      trial_used_at: true,
      trial_started_at: true,
      trial_ends_at: true,
      ever_purchased: true,
      premium_expiry_notified_at: true,
    },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const plan = effectivePlan(user);
  const expiresAt = user.plan_expires_at ? new Date(user.plan_expires_at) : null;
  const daysRemaining = plan === 'premium' ? daysUntil(expiresAt) : null;
  const quota = await getQuotaForUser(current.userId);
  const trial = trialEligibility(user);

  return reply.send({
    plan,
    stored_plan: user.plan,
    plan_expires_at: expiresAt,
    is_premium: plan === 'premium',
    days_remaining: daysRemaining,
    is_lifetime: user.plan === 'premium' && !user.plan_expires_at,
    auto_renew: user.auto_renew,
    trial_available: trial.eligible,
    trial,
    expiry_soon: plan === 'premium' && daysRemaining !== null && daysRemaining <= config.expiryReminderDays,
    limits: planLimits()[plan],
    quota,
  });
}

export async function cancelSubscriptionHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const user = await prisma.users.findUnique({ where: { user_id: current.userId } });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  if (!user.auto_renew) {
    return reply.send({
      message: 'Perpanjangan otomatis sudah tidak aktif.',
      user: serializeUser(user),
    });
  }

  const updated = await prisma.users.update({
    where: { user_id: user.user_id },
    data: { auto_renew: false },
  });

  request.log.info({ userId: updated.user_id }, 'User disabled Premium auto-renew');

  return reply.send({
    message:
      'Perpanjangan otomatis dibatalkan. Premium tetap aktif sampai tanggal berakhir, lalu akun kembali ke Free.',
    user: serializeUser(updated),
  });
}

// ==========================================
// Hapus akun
// ==========================================

export async function removeProjectArtifacts(
  projectIds: number[],
  userId: number,
  logger: FastifyRequest['log'],
): Promise<void> {
  for (const projectId of projectIds) {
    const targets = [
      path.join(config.storageRoot, 'aroll', String(projectId)),
      path.join(config.storageRoot, 'audio-context', String(projectId)),
      path.join(config.storageRoot, 'user-clips', String(userId), String(projectId)),
      // Cached transcripts (lyrics) must not survive account deletion.
      path.join(config.storageRoot, 'transcription-cache', String(userId), String(projectId)),
    ];
    for (const target of targets) {
      await fsp.rm(target, { recursive: true, force: true }).catch((err) => {
        logger.warn({ err, target }, 'Failed to remove project storage during account deletion');
      });
    }
    await fsp
      .rm(path.join(config.storageRoot, 'project-editor', `${projectId}.json`), { force: true })
      .catch(() => undefined);
  }
}

export async function deleteAccountHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  if (current.role === 'Admin') {
    throw new AppError(403, 'ADMIN_DELETE_NOT_ALLOWED', 'Akun Admin tidak dapat dihapus dari halaman ini');
  }

  const parseResult = deleteAccountSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const user = await prisma.users.findUnique({ where: { user_id: current.userId } });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const isPasswordValid = await bcrypt.compare(parseResult.data.password, user.password_hash);
  if (!isPasswordValid) {
    throw new AppError(400, 'INVALID_PASSWORD', 'Kata sandi tidak cocok');
  }

  const projects = await prisma.projects.findMany({
    where: { user_id: user.user_id },
    select: { project_id: true },
  });
  const projectIds = projects.map((project) => project.project_id);

  const exportJobs = projectIds.length
    ? await prisma.exportJob.findMany({
        where: { project_id: { in: projectIds }, file_path: { not: null } },
        select: { file_path: true },
      })
    : [];
  for (const job of exportJobs) {
    await removeFileIfExists(job.file_path);
  }

  if (projectIds.length > 0) {
    // Remove timeline rows first so the user_clip FK (RESTRICT) cannot block
    // the project cascade during account deletion. Collect B-Roll references
    // first so downloaded files can be garbage-collected afterwards.
    const brollIds = await collectProjectBrollIds(projectIds).catch(() => []);
    await prisma.timeline_EDL.deleteMany({ where: { project_id: { in: projectIds } } });
    await prisma.projects.deleteMany({ where: { project_id: { in: projectIds } } });
    await cleanupBrollAfterDeletion(brollIds).catch((err) => {
      request.log.warn({ err }, 'B-Roll storage cleanup failed during account deletion');
    });
  }
  await removeProjectArtifacts(projectIds, user.user_id, request.log);

  const now = new Date();
  const suffix = `${user.user_id}_${now.getTime().toString(36)}`;
  const anonymizedUsername = `deleted_${suffix}`.slice(0, 50);
  const anonymizedEmail = `deleted_${suffix}@deleted.local`.slice(0, 255);

  await prisma.email_Verifications.deleteMany({ where: { user_id: user.user_id } });
  await removeFileIfExists(user.avatar_path);

  await prisma.users.update({
    where: { user_id: user.user_id },
    data: {
      username: anonymizedUsername,
      email: anonymizedEmail,
      password_hash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
      plan: 'free',
      plan_expires_at: null,
      pending_email: null,
      avatar_path: null,
      avatar_updated_at: null,
      token_version: { increment: 1 },
      is_active: false,
      deleted_at: now,
    },
  });

  request.log.info(
    { userId: user.user_id, deletedProjects: projectIds.length },
    'User account soft-deleted',
  );

  return reply.send({
    message: 'Akun berhasil dihapus. Anda telah keluar dari semua perangkat.',
  });
}
