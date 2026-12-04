import crypto from 'crypto';
import type { FastifyBaseLogger } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { createSnapTransaction } from '../integrations/midtransClient.js';
import { sendPremiumExpiryEmail } from '../integrations/mailer.js';

export type EffectivePlan = 'free' | 'premium';
export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'cancelled';
export type PaymentKind = 'purchase' | 'trial' | 'renewal';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PremiumPackage {
  months: number;
  amount: number;
  label: string;
}

export const PREMIUM_PACKAGES: PremiumPackage[] = [
  { months: 1, amount: 49000, label: '1 Bulan' },
  { months: 2, amount: 97000, label: '2 Bulan' },
  { months: 3, amount: 144900, label: '3 Bulan' },
];

export function planLimits() {
  return {
    free: {
      dailyExports: config.freeDailyExportLimit,
      maxProjects: config.freeMaxProjects,
    },
    premium: {
      dailyExports: config.premiumDailyExportLimit,
      maxProjects: config.premiumMaxProjects,
    },
  } as const;
}

export function effectivePlan(user: { plan: string; plan_expires_at?: Date | null }): EffectivePlan {
  if (user.plan !== 'premium') return 'free';
  if (user.plan_expires_at && new Date(user.plan_expires_at).getTime() <= Date.now()) {
    return 'free';
  }
  return 'premium';
}

export function daysUntil(date: Date | string | null | undefined, now = new Date()): number | null {
  if (!date) return null;
  const target = new Date(date).getTime();
  if (!Number.isFinite(target)) return null;
  return Math.max(0, Math.ceil((target - now.getTime()) / DAY_MS));
}

export function startOfToday(now = new Date()): Date {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}

export function computeNewExpiry(
  currentExpiry: Date | null | undefined,
  days: number,
  now = new Date(),
): Date {
  const current = currentExpiry ? new Date(currentExpiry).getTime() : 0;
  const base = Math.max(now.getTime(), Number.isFinite(current) ? current : 0);
  return new Date(base + days * DAY_MS);
}

export function mapMidtransStatus(transactionStatus: string, fraudStatus?: string | null): PaymentStatus {
  const status = String(transactionStatus || '').toLowerCase();
  const fraud = String(fraudStatus || '').toLowerCase();

  switch (status) {
    case 'settlement':
      return 'paid';
    case 'capture':
      if (fraud === 'challenge') return 'pending';
      if (fraud === 'deny') return 'failed';
      return 'paid';
    case 'pending':
      return 'pending';
    case 'deny':
    case 'failure':
    case 'refund':
    case 'partial_refund':
      return 'failed';
    case 'cancel':
      return 'cancelled';
    case 'expire':
      return 'expired';
    default:
      return 'pending';
  }
}

export function findPremiumPackage(months: number): PremiumPackage | null {
  return PREMIUM_PACKAGES.find((pkg) => pkg.months === months) || null;
}

export function buildOrderId(userId: number, prefix: 'P' | 'R' | 'T'): string {
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `VM-${prefix}-${userId}-${Date.now().toString(36).toUpperCase()}-${suffix}`.slice(0, 64);
}

export async function getEffectivePlanForUser(userId: number): Promise<EffectivePlan> {
  const user = await prisma.users.findUnique({
    where: { user_id: userId },
    select: { plan: true, plan_expires_at: true },
  });
  return user ? effectivePlan(user) : 'free';
}

export async function getQuotaForUser(userId: number) {
  const user = await prisma.users.findUnique({
    where: { user_id: userId },
    select: { plan: true, plan_expires_at: true },
  });

  const plan = user ? effectivePlan(user) : 'free';
  const limits = planLimits()[plan];

  const [projectCount, usedToday] = await Promise.all([
    prisma.projects.count({ where: { user_id: userId } }),
    prisma.exportJob.count({
      where: {
        project: { user_id: userId },
        created_at: { gte: startOfToday() },
      },
    }),
  ]);

  return {
    plan,
    limits,
    projects: {
      used: projectCount,
      limit: limits.maxProjects,
      remaining: Math.max(0, limits.maxProjects - projectCount),
    },
    exports_today: {
      used: usedToday,
      limit: limits.dailyExports,
      remaining: Math.max(0, limits.dailyExports - usedToday),
    },
  };
}

export async function applyPremiumPurchase(params: {
  userId: number;
  kind: PaymentKind;
  months: number;
  autoRenew: boolean;
}) {
  const user = await prisma.users.findUnique({
    where: { user_id: params.userId },
    select: { plan: true, plan_expires_at: true },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const now = new Date();
  const active = effectivePlan(user) === 'premium' ? user.plan_expires_at : null;
  const days = params.kind === 'trial' ? config.premiumTrialDays : params.months * 30;
  const expiresAt = computeNewExpiry(active, days, now);

  const data: Record<string, unknown> = {
    plan: 'premium',
    plan_expires_at: expiresAt,
    auto_renew: params.kind === 'trial' ? false : params.autoRenew,
    premium_expiry_notified_at: null,
  };
  if (params.kind === 'trial') {
    data.trial_used = true;
    data.trial_used_at = now;
    data.trial_started_at = now;
    data.trial_ends_at = expiresAt;
  } else {
    // A paid purchase (or renewal) permanently marks the account as a buyer,
    // so the trial offer never shows again.
    data.ever_purchased = true;
  }

  return prisma.users.update({
    where: { user_id: params.userId },
    data,
  });
}

export interface TrialEligibility {
  /** True only when the account can still claim the one-time free trial. */
  eligible: boolean;
  /** True when the trial was already used but no purchase exists yet. */
  offer_upgrade: boolean;
  trial_days: number;
  trial_used: boolean;
  ever_purchased: boolean;
  trial_ends_at: Date | null;
  trial_active: boolean;
}

export function trialEligibility(user: {
  plan: string;
  plan_expires_at?: Date | null;
  trial_used?: boolean | null;
  trial_used_at?: Date | null;
  trial_ends_at?: Date | null;
  ever_purchased?: boolean | null;
}): TrialEligibility {
  const plan = effectivePlan(user);
  const trialUsed = Boolean(user.trial_used || user.trial_used_at);
  const everPurchased = Boolean(user.ever_purchased);
  const trialEndsAt = user.trial_ends_at ?? null;
  const trialActive = plan === 'premium' && !everPurchased && Boolean(trialEndsAt);

  return {
    eligible: plan === 'free' && !trialUsed && !everPurchased,
    offer_upgrade: plan === 'free' && trialUsed && !everPurchased,
    trial_days: config.premiumTrialDays,
    trial_used: trialUsed,
    ever_purchased: everPurchased,
    trial_ends_at: trialEndsAt,
    trial_active: trialActive,
  };
}

export async function cancelAutoRenew(userId: number) {
  return prisma.users.update({
    where: { user_id: userId },
    data: { auto_renew: false },
  });
}

let maintenanceTimer: NodeJS.Timeout | null = null;
let maintenanceRunning = false;

async function downgradeExpired(logger: FastifyBaseLogger): Promise<void> {
  const result = await prisma.users.updateMany({
    where: {
      plan: 'premium',
      plan_expires_at: { lt: new Date() },
    },
    data: {
      plan: 'free',
      plan_expires_at: null,
      auto_renew: false,
    },
  });

  if (result.count > 0) {
    logger.info({ count: result.count }, 'Downgraded expired premium accounts to free');
  }
}

async function sendExpiryReminders(logger: FastifyBaseLogger): Promise<void> {
  const now = new Date();
  const threshold = new Date(now.getTime() + config.expiryReminderDays * DAY_MS);

  const users = await prisma.users.findMany({
    where: {
      plan: 'premium',
      is_active: true,
      plan_expires_at: { gte: now, lte: threshold },
      premium_expiry_notified_at: null,
    },
    select: {
      user_id: true,
      username: true,
      email: true,
      plan_expires_at: true,
      auto_renew: true,
    },
  });

  for (const user of users) {
    if (!user.email || !user.plan_expires_at) continue;

    try {
      let renewalOrderId: string | null = null;
      let renewalUrl: string | null = null;

      if (user.auto_renew) {
        const pending = await prisma.paymentTransaction.findFirst({
          where: { user_id: user.user_id, kind: 'renewal', status: 'pending' },
          orderBy: { created_at: 'desc' },
        });

        if (!pending) {
          const lastPaid = await prisma.paymentTransaction.findFirst({
            where: {
              user_id: user.user_id,
              status: 'paid',
              kind: { in: ['purchase', 'renewal'] },
            },
            orderBy: { created_at: 'desc' },
          });
          const months = lastPaid?.duration_months || 1;
          const pkg = findPremiumPackage(months) || PREMIUM_PACKAGES[0];
          const orderId = buildOrderId(user.user_id, 'R');

          const transaction = await prisma.paymentTransaction.create({
            data: {
              order_id: orderId,
              user_id: user.user_id,
              kind: 'renewal',
              plan: 'premium',
              duration_months: pkg.months,
              amount: pkg.amount,
              currency: 'IDR',
              status: 'pending',
              gross_amount: pkg.amount,
              auto_renew: true,
            },
          });

          try {
            const snap = await createSnapTransaction({
              orderId,
              amount: pkg.amount,
              itemName: `VisuMatch Premium ${pkg.label}`,
              durationMonths: pkg.months,
              customer: { firstName: user.username, email: user.email },
            });
            await prisma.paymentTransaction.update({
              where: { transaction_id: transaction.transaction_id },
              data: {
                snap_token: snap.token,
                snap_redirect_url: snap.redirectUrl,
              },
            });
            renewalOrderId = orderId;
            renewalUrl = snap.redirectUrl;
          } catch (err) {
            logger.warn({ err, userId: user.user_id }, 'Failed to create auto-renew invoice');
          }
        }
      }

      const daysLeft = daysUntil(user.plan_expires_at, now) ?? 0;
      await sendPremiumExpiryEmail(
        user.email,
        user.username,
        user.plan_expires_at,
        daysLeft,
        renewalOrderId,
        renewalUrl,
      );

      await prisma.users.update({
        where: { user_id: user.user_id },
        data: { premium_expiry_notified_at: now },
      });
    } catch (err) {
      logger.warn({ err, userId: user.user_id }, 'Failed to send premium expiry reminder');
    }
  }
}

async function runMaintenance(logger: FastifyBaseLogger): Promise<void> {
  if (maintenanceRunning) return;
  maintenanceRunning = true;
  try {
    await downgradeExpired(logger);
    await sendExpiryReminders(logger);
  } catch (err) {
    logger.error({ err }, 'Plan maintenance failed');
  } finally {
    maintenanceRunning = false;
  }
}

export function startPlanMaintenance(logger: FastifyBaseLogger): void {
  if (maintenanceTimer) return;
  void runMaintenance(logger);
  maintenanceTimer = setInterval(() => {
    void runMaintenance(logger);
  }, 60 * 60 * 1000);
  maintenanceTimer.unref?.();
}

export async function runPlanMaintenanceOnce(logger: FastifyBaseLogger): Promise<void> {
  await runMaintenance(logger);
}
