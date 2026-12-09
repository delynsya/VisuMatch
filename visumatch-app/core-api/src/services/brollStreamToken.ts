import crypto from 'crypto';
import { config } from '../config/env.js';

const TOKEN_VERSION = 'v1';

function resolveSecret(): Buffer {
  const configured = String(config.brollStreamSecret || '').trim();
  if (configured) return Buffer.from(configured, 'utf8');
  // Keep the app usable in development without a configured secret. Tokens
  // become invalid after a restart, which is acceptable for a fallback.
  console.warn(
    '[broll] BROLL_STREAM_SECRET belum diisi; memakai secret sementara per-proses untuk token stream.',
  );
  return crypto.randomBytes(48);
}

const streamSecret = resolveSecret();

function base64UrlEncode(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

function base64UrlDecode(value: string): Buffer {
  return Buffer.from(value, 'base64url');
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', streamSecret).update(payload).digest('base64url');
}

export interface BrollStreamTokenPayload {
  brollId: number;
  userId: number;
  exp: number;
}

export interface BrollStreamToken {
  token: string;
  expiresAt: number;
}

export function createBrollStreamToken(
  brollId: number,
  userId: number,
  options: { ttlSec?: number; nowMs?: number } = {},
): BrollStreamToken {
  const ttlSec = Math.max(30, Math.floor(options.ttlSec ?? config.brollStreamTokenTtlSec));
  const nowMs = options.nowMs ?? Date.now();
  const exp = Math.floor(nowMs / 1000) + ttlSec;
  const payload = `${TOKEN_VERSION}.${Math.trunc(brollId)}.${Math.trunc(userId)}.${exp}`;
  const token = `${base64UrlEncode(payload)}.${sign(payload)}`;
  return { token, expiresAt: exp * 1000 };
}

/**
 * Verify signature (constant-time) and expiry. Returns null for any malformed
 * or tampered token instead of throwing, so callers can answer 401/403.
 */
export function verifyBrollStreamToken(
  token: string,
  options: { nowMs?: number } = {},
): BrollStreamTokenPayload | null {
  const raw = String(token || '').trim();
  const parts = raw.split('.');
  if (parts.length !== 2) return null;

  const [encodedPayload, providedSig] = parts;
  let payload: string;
  try {
    payload = base64UrlDecode(encodedPayload).toString('utf8');
  } catch {
    return null;
  }

  const expectedSig = sign(payload);
  const providedBuffer = Buffer.from(providedSig);
  const expectedBuffer = Buffer.from(expectedSig);
  if (providedBuffer.length !== expectedBuffer.length) return null;
  if (!crypto.timingSafeEqual(providedBuffer, expectedBuffer)) return null;

  const fields = payload.split('.');
  if (fields.length !== 4 || fields[0] !== TOKEN_VERSION) return null;

  const brollId = Number(fields[1]);
  const userId = Number(fields[2]);
  const exp = Number(fields[3]);
  if (!Number.isInteger(brollId) || !Number.isInteger(userId) || !Number.isInteger(exp)) {
    return null;
  }

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  if (exp <= nowSec) return null;

  return { brollId, userId, exp };
}
