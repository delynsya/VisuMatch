import { describe, it, expect } from 'vitest';
import { effectivePlan, serializeUser } from '../src/controllers/authController.js';
import {
  updateProfileSchema,
  changePasswordSchema,
  changeEmailRequestSchema,
  changeEmailVerifySchema,
  deleteAccountSchema,
} from '../src/schemas/index.js';

describe('Account helpers', () => {
  it('treats expired premium as free', () => {
    expect(effectivePlan({ plan: 'free' })).toBe('free');
    expect(effectivePlan({ plan: 'premium', plan_expires_at: null })).toBe('premium');
    expect(
      effectivePlan({ plan: 'premium', plan_expires_at: new Date(Date.now() + 86400000) }),
    ).toBe('premium');
    expect(
      effectivePlan({ plan: 'premium', plan_expires_at: new Date(Date.now() - 86400000) }),
    ).toBe('free');
  });

  it('serializes pending email without exposing secrets', () => {
    const result = serializeUser({
      user_id: 7,
      username: 'creator',
      email: 'creator@example.com',
      role: 'Creator',
      plan: 'free',
      plan_expires_at: null,
      avatar_updated_at: null,
      pending_email: 'new@example.com',
    });

    expect(result.has_pending_email).toBe(true);
    expect(result.pending_email).toBe('new@example.com');
    expect(result).not.toHaveProperty('password_hash');
  });
});

describe('Account schemas', () => {
  it('validates username rules', () => {
    expect(updateProfileSchema.safeParse({ username: 'valid_name' }).success).toBe(true);
    expect(updateProfileSchema.safeParse({ username: 'ab' }).success).toBe(false);
    expect(updateProfileSchema.safeParse({ username: 'bad name' }).success).toBe(false);
  });

  it('enforces password strength', () => {
    expect(
      changePasswordSchema.safeParse({
        current_password: 'OldPass123',
        new_password: 'NewPass123',
      }).success,
    ).toBe(true);
    expect(
      changePasswordSchema.safeParse({
        current_password: 'OldPass123',
        new_password: 'short',
      }).success,
    ).toBe(false);
    expect(
      changePasswordSchema.safeParse({
        current_password: 'OldPass123',
        new_password: 'onlyletters',
      }).success,
    ).toBe(false);
  });

  it('validates email change payloads', () => {
    expect(changeEmailRequestSchema.safeParse({ new_email: 'new@example.com' }).success).toBe(true);
    expect(changeEmailRequestSchema.safeParse({ new_email: 'not-an-email' }).success).toBe(false);
    expect(changeEmailVerifySchema.safeParse({ code: '123456' }).success).toBe(true);
    expect(changeEmailVerifySchema.safeParse({ code: '12ab56' }).success).toBe(false);
  });

  it('requires a password before account deletion', () => {
    expect(deleteAccountSchema.safeParse({ password: '' }).success).toBe(false);
    expect(deleteAccountSchema.safeParse({ password: 'Password123' }).success).toBe(true);
  });
});
