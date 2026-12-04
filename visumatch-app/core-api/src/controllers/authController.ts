import { FastifyRequest, FastifyReply } from 'fastify';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import {
  registerSchema,
  verifyEmailSchema,
  resendCodeSchema,
  loginSchema,
} from '../schemas/index.js';
import { sendVerificationEmail, maskEmail } from '../integrations/mailer.js';

export function serializeUser(user: {
  user_id: number;
  username: string;
  email: string | null;
  role: string;
  plan: string;
  plan_expires_at?: Date | null;
  avatar_updated_at?: Date | null;
  pending_email?: string | null;
  auto_renew?: boolean;
  trial_used?: boolean | null;
  trial_used_at?: Date | null;
  trial_started_at?: Date | null;
  trial_ends_at?: Date | null;
  ever_purchased?: boolean | null;
  created_at?: Date;
}) {
  return {
    user_id: user.user_id,
    username: user.username,
    // Email is only exposed masked so the raw address never reaches the client.
    masked_email: user.email ? maskEmail(user.email) : null,
    masked_pending_email: user.pending_email ? maskEmail(user.pending_email) : null,
    role: user.role,
    plan: user.plan,
    plan_expires_at: user.plan_expires_at ?? null,
    avatar_updated_at: user.avatar_updated_at ?? null,
    has_pending_email: Boolean(user.pending_email),
    auto_renew: Boolean(user.auto_renew),
    trial_used: Boolean(user.trial_used || user.trial_used_at),
    trial_used_at: user.trial_used_at ?? null,
    trial_started_at: user.trial_started_at ?? null,
    trial_ends_at: user.trial_ends_at ?? null,
    ever_purchased: Boolean(user.ever_purchased),
    created_at: user.created_at,
  };
}

export { effectivePlan } from '../services/subscriptionService.js';

export async function createAndSendVerificationCode(
  userId: number,
  email: string,
  purpose = 'verify_email',
): Promise<void> {
  const rawCode = crypto.randomInt(100000, 1000000).toString();
  const codeHash = await bcrypt.hash(rawCode, 10);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes from now

  const verification = await prisma.email_Verifications.create({
    data: {
      user_id: userId,
      code_hash: codeHash,
      purpose,
      expires_at: expiresAt,
      attempts: 0,
    },
  });

  try {
    await sendVerificationEmail(email, rawCode);
  } catch (err) {
    await prisma.email_Verifications.delete({
      where: { verification_id: verification.verification_id },
    }).catch(() => {});
    throw err;
  }
}

export async function registerHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = registerSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { username, email, password } = parseResult.data;

  // Check if an existing user has this username
  const existingUsername = await prisma.users.findUnique({
    where: { username },
  });

  if (existingUsername) {
    // If username is taken by a different user
    throw new AppError(409, 'USERNAME_TAKEN', 'Username sudah digunakan');
  }

  // Check if an existing user has this email
  const existingEmail = await prisma.users.findUnique({
    where: { email },
  });

  if (existingEmail) {
    // If user already exists and email is verified -> conflict
    if (existingEmail.email_verified_at) {
      throw new AppError(409, 'EMAIL_TAKEN', 'Email sudah digunakan');
    }

    // If user already exists but not verified, treat as resend code
    // Check resend throttle: jeda minimal 60 detik
    const lastVerification = await prisma.email_Verifications.findFirst({
      where: { user_id: existingEmail.user_id, purpose: 'verify_email' },
      orderBy: { created_at: 'desc' },
    });

    if (lastVerification) {
      const diffSec = (Date.now() - new Date(lastVerification.created_at).getTime()) / 1000;
      if (diffSec < 60) {
        throw new AppError(429, 'RESEND_TOO_SOON', 'Harap tunggu 60 detik sebelum meminta kode baru');
      }
    }

    await createAndSendVerificationCode(existingEmail.user_id, email);

    return reply.status(201).send({
      message: 'Kode verifikasi dikirim',
      email: maskEmail(email),
    });
  }

  // Brand new registration: Role is always Creator
  const passwordHash = await bcrypt.hash(password, 10);

  const newUser = await prisma.users.create({
    data: {
      username,
      email,
      password_hash: passwordHash,
      role: 'Creator',
      email_verified_at: null,
    },
  });

  try {
    await createAndSendVerificationCode(newUser.user_id, email);
  } catch (err) {
    await prisma.users.delete({
      where: { user_id: newUser.user_id },
    }).catch(() => {});
    throw err;
  }

  return reply.status(201).send({
    message: 'Kode verifikasi dikirim',
    email: maskEmail(email),
  });
}

export async function verifyEmailHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = verifyEmailSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { email, code } = parseResult.data;

  const user = await prisma.users.findUnique({
    where: { email },
  });

  if (!user) {
    throw new AppError(400, 'INVALID_CODE', 'Kode verifikasi tidak valid');
  }

  // Find latest active code for this email (not consumed)
  const verification = await prisma.email_Verifications.findFirst({
    where: {
      user_id: user.user_id,
      purpose: 'verify_email',
      consumed_at: null,
    },
    orderBy: { created_at: 'desc' },
  });

  if (!verification) {
    throw new AppError(400, 'INVALID_CODE', 'Kode verifikasi tidak ditemukan atau sudah digunakan');
  }

  // Check if attempts >= 5
  if (verification.attempts >= 5) {
    // Invalidate code by consuming it
    await prisma.email_Verifications.update({
      where: { verification_id: verification.verification_id },
      data: { consumed_at: new Date() },
    });
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Terlalu banyak percobaan yang salah. Silakan minta kode baru');
  }

  // Check expiration
  if (new Date() > new Date(verification.expires_at)) {
    throw new AppError(400, 'CODE_EXPIRED', 'Kode verifikasi telah kedaluwarsa');
  }

  // Verify bcrypt hash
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

  // Valid: mark consumed and update email_verified_at
  const now = new Date();
  await prisma.email_Verifications.update({
    where: { verification_id: verification.verification_id },
    data: { consumed_at: now },
  });

  const updatedUser = await prisma.users.update({
    where: { user_id: user.user_id },
    data: { email_verified_at: now },
  });

  const token = jwt.sign(
    {
      userId: updatedUser.user_id,
      username: updatedUser.username,
      role: updatedUser.role,
      tv: updatedUser.token_version,
    },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn as any }
  );

  return reply.send({
    token,
    user: serializeUser(updatedUser),
  });
}

export async function resendCodeHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = resendCodeSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { email } = parseResult.data;

  const user = await prisma.users.findUnique({
    where: { email },
  });

  // Always return generic response to avoid leaking registered emails
  const genericResponse = {
    message: 'Jika email terdaftar, kode verifikasi baru telah dikirim',
  };

  if (!user || user.email_verified_at) {
    return reply.send(genericResponse);
  }

  // Check rate limit: max 5 times per hour per email
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const hourCount = await prisma.email_Verifications.count({
    where: {
      user_id: user.user_id,
      purpose: 'verify_email',
      created_at: { gte: oneHourAgo },
    },
  });

  if (hourCount >= 5) {
    throw new AppError(429, 'RATE_LIMIT_EXCEEDED', 'Batas pengiriman kode tercapai (maks 5 kali per jam)');
  }

  // Jeda minimal 60 detik sejak kode terakhir
  const lastVerification = await prisma.email_Verifications.findFirst({
    where: {
      user_id: user.user_id,
      purpose: 'verify_email',
    },
    orderBy: { created_at: 'desc' },
  });

  if (lastVerification) {
    const diffSec = (Date.now() - new Date(lastVerification.created_at).getTime()) / 1000;
    if (diffSec < 60) {
      throw new AppError(429, 'RESEND_TOO_SOON', 'Harap tunggu 60 detik sebelum meminta kode baru');
    }
  }

  await createAndSendVerificationCode(user.user_id, email);

  return reply.send(genericResponse);
}

export async function loginHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = loginSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw new AppError(400, 'INVALID_INPUT', 'Username or email and password are required');
  }

  const { username, email, password } = parseResult.data;
  const identifier = username || email!;

  const user = await prisma.users.findFirst({
    where: {
      OR: [
        { username: identifier },
        { email: identifier },
      ],
    },
  });

  // Generic credential error
  if (!user) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
  }

  if (!user.is_active) {
    throw new AppError(403, 'ACCOUNT_INACTIVE', 'Akun ini sudah tidak aktif.');
  }

  const isPasswordValid = await bcrypt.compare(password, user.password_hash);
  if (!isPasswordValid) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
  }

  // Check email verified
  if (!user.email_verified_at) {
    throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Email belum diverifikasi');
  }

  const token = jwt.sign(
    {
      userId: user.user_id,
      username: user.username,
      role: user.role,
      tv: user.token_version,
    },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn as any }
  );

  return reply.send({
    token,
    user: serializeUser(user),
  });
}

export async function upgradePremiumHandler(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Not authenticated');
  }

  const user = await prisma.users.findUnique({
    where: { user_id: request.user.userId },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  // Premium tanpa tanggal berakhir dianggap lifetime dan tidak perlu diperpanjang.
  if (user.plan === 'premium' && !user.plan_expires_at) {
    return reply.send({
      message: 'Akun sudah Premium',
      user: serializeUser(user),
    });
  }

  const now = Date.now();
  const currentExpiry = user.plan_expires_at ? new Date(user.plan_expires_at).getTime() : 0;
  const base = Math.max(now, currentExpiry);
  const planExpiresAt = new Date(base + 30 * 24 * 60 * 60 * 1000);

  const updated = await prisma.users.update({
    where: { user_id: user.user_id },
    data: { plan: 'premium', plan_expires_at: planExpiresAt },
  });

  request.log.info({ userId: updated.user_id, planExpiresAt }, 'User upgraded to Premium');

  return reply.send({
    message: 'Akun berhasil diupgrade ke Premium selama 30 hari. Ekspor 1080p tanpa watermark sekarang tersedia.',
    user: serializeUser(updated),
  });
}

export async function meHandler(request: FastifyRequest, reply: FastifyReply) {
  if (!request.user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Not authenticated');
  }

  const user = await prisma.users.findUnique({
    where: { user_id: request.user.userId },
    select: {
      user_id: true,
      username: true,
      email: true,
      role: true,
      plan: true,
      plan_expires_at: true,
      avatar_updated_at: true,
      pending_email: true,
      auto_renew: true,
      trial_used: true,
      trial_used_at: true,
      trial_started_at: true,
      trial_ends_at: true,
      ever_purchased: true,
      created_at: true,
    },
  });

  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  return reply.send({
    user: serializeUser(user),
  });
}

