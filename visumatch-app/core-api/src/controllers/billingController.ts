import { FastifyRequest, FastifyReply, FastifyBaseLogger } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import {
  billingCheckoutSchema,
  billingNotificationSchema,
} from '../schemas/index.js';
import {
  createSnapTransaction,
  getMidtransStatus,
  cancelMidtransTransaction,
  verifySignature,
  isMidtransConfigured,
} from '../integrations/midtransClient.js';
import {
  PREMIUM_PACKAGES,
  findPremiumPackage,
  buildOrderId,
  applyPremiumPurchase,
  effectivePlan,
  trialEligibility,
  mapMidtransStatus,
  planLimits,
  type PaymentKind,
  type PaymentStatus,
} from '../services/subscriptionService.js';
import { serializeUser } from './authController.js';

function requireUser(request: FastifyRequest) {
  if (!request.user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Not authenticated');
  }
  return request.user;
}

function serializeTransaction(transaction: {
  order_id: string;
  kind: string;
  plan: string;
  duration_months: number;
  amount: number;
  currency: string;
  status: string;
  payment_type: string | null;
  snap_token: string | null;
  snap_redirect_url: string | null;
  auto_renew: boolean;
  created_at: Date;
  paid_at: Date | null;
  expires_at: Date | null;
}) {
  return {
    order_id: transaction.order_id,
    kind: transaction.kind,
    plan: transaction.plan,
    duration_months: transaction.duration_months,
    amount: transaction.amount,
    currency: transaction.currency,
    status: transaction.status,
    payment_type: transaction.payment_type,
    snap_token: transaction.snap_token,
    snap_redirect_url: transaction.snap_redirect_url,
    auto_renew: transaction.auto_renew,
    created_at: transaction.created_at,
    paid_at: transaction.paid_at,
    expires_at: transaction.expires_at,
  };
}

export async function getPlansHandler(request: FastifyRequest, reply: FastifyReply) {
  return reply.send({
    currency: 'IDR',
    plans: PREMIUM_PACKAGES,
    trial_days: config.premiumTrialDays,
    limits: planLimits(),
    auto_renew_available: true,
  });
}

export async function getBillingConfigHandler(request: FastifyRequest, reply: FastifyReply) {
  requireUser(request);

  return reply.send({
    client_key: config.midtransClientKey,
    snap_url: config.midtransSnapUrl,
    is_sandbox: config.midtransMode !== 'production',
    configured: isMidtransConfigured(),
  });
}

export async function checkoutHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const parseResult = billingCheckoutSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { months, auto_renew } = parseResult.data;
  const pkg = findPremiumPackage(months);
  if (!pkg) {
    throw new AppError(422, 'INVALID_PACKAGE', 'Paket Premium tidak tersedia');
  }

  const user = await prisma.users.findUnique({
    where: { user_id: current.userId },
    select: { username: true, email: true },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const orderId = buildOrderId(current.userId, 'P');
  const transaction = await prisma.paymentTransaction.create({
    data: {
      order_id: orderId,
      user_id: current.userId,
      kind: 'purchase',
      plan: 'premium',
      duration_months: pkg.months,
      amount: pkg.amount,
      currency: 'IDR',
      status: 'pending',
      gross_amount: pkg.amount,
      auto_renew,
      expires_at: new Date(Date.now() + config.midtransExpiryMinutes * 60 * 1000),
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

    request.log.info(
      { userId: current.userId, orderId, months, amount: pkg.amount },
      'Billing checkout created',
    );

    return reply.status(201).send({
      order_id: orderId,
      token: snap.token,
      redirect_url: snap.redirectUrl,
      amount: pkg.amount,
      currency: 'IDR',
      months: pkg.months,
      auto_renew,
    });
  } catch (err) {
    await prisma.paymentTransaction
      .update({
        where: { transaction_id: transaction.transaction_id },
        data: { status: 'failed', raw_status: 'snap_create_failed' },
      })
      .catch(() => undefined);
    throw err;
  }
}

export async function getTrialEligibilityHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const user = await prisma.users.findUnique({
    where: { user_id: current.userId },
    select: {
      plan: true,
      plan_expires_at: true,
      trial_used: true,
      trial_used_at: true,
      trial_ends_at: true,
      ever_purchased: true,
    },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  return reply.send(trialEligibility(user));
}

export async function startTrialHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const user = await prisma.users.findUnique({
    where: { user_id: current.userId },
    select: {
      plan: true,
      plan_expires_at: true,
      trial_used: true,
      trial_used_at: true,
      trial_ends_at: true,
      ever_purchased: true,
    },
  });
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
  }

  const eligibility = trialEligibility(user);
  if (eligibility.trial_used) {
    throw new AppError(409, 'TRIAL_ALREADY_USED', 'Masa coba Premium hanya dapat diklaim satu kali per akun');
  }
  if (eligibility.ever_purchased) {
    throw new AppError(409, 'TRIAL_NOT_AVAILABLE', 'Masa coba hanya untuk akun yang belum pernah berlangganan');
  }
  if (effectivePlan(user) === 'premium') {
    throw new AppError(409, 'ALREADY_PREMIUM', 'Akun Anda sudah Premium');
  }

  const orderId = buildOrderId(current.userId, 'T');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + config.premiumTrialDays * 24 * 60 * 60 * 1000);

  await prisma.paymentTransaction.create({
    data: {
      order_id: orderId,
      user_id: current.userId,
      kind: 'trial',
      plan: 'premium',
      duration_months: 0,
      amount: 0,
      currency: 'IDR',
      status: 'paid',
      gross_amount: 0,
      auto_renew: false,
      paid_at: now,
      expires_at: expiresAt,
    },
  });

  const updated = await applyPremiumPurchase({
    userId: current.userId,
    kind: 'trial',
    months: 0,
    autoRenew: false,
  });

  request.log.info({ userId: current.userId, orderId }, 'Premium trial started');

  return reply.status(201).send({
    message: `Masa coba Premium ${config.premiumTrialDays} hari dimulai`,
    user: serializeUser(updated),
    trial: trialEligibility(updated),
  });
}

export async function listTransactionsHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);

  const transactions = await prisma.paymentTransaction.findMany({
    where: { user_id: current.userId },
    orderBy: { created_at: 'desc' },
    take: 50,
  });

  return reply.send({
    transactions: transactions.map(serializeTransaction),
  });
}

export async function getTransactionHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);
  const { orderId } = request.params as { orderId: string };

  const transaction = await prisma.paymentTransaction.findUnique({
    where: { order_id: orderId },
  });

  if (!transaction || transaction.user_id !== current.userId) {
    throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Transaksi tidak ditemukan');
  }

  return reply.send({ transaction: serializeTransaction(transaction) });
}

export interface MidtransNotificationPayload {
  order_id: string;
  status_code: string;
  gross_amount: string;
  signature_key: string;
  transaction_status: string;
  fraud_status?: string | null;
  transaction_id?: string | null;
  payment_type?: string | null;
}

interface TransactionStatusInput {
  status: PaymentStatus;
  rawStatus: string;
  transactionId: string | null;
  paymentType: string | null;
}

async function applyTransactionStatus(
  transaction: {
    transaction_id: number;
    order_id: string;
    user_id: number;
    kind: string;
    duration_months: number;
    auto_renew: boolean;
    midtrans_transaction_id: string | null;
    payment_type: string | null;
    status: string;
  },
  input: TransactionStatusInput,
  logger: FastifyBaseLogger,
): Promise<void> {
  // Once paid, never downgrade the row from a late pending/expire callback.
  if (transaction.status === 'paid') return;

  if (input.status === 'paid') {
    const updated = await prisma.paymentTransaction.updateMany({
      where: { transaction_id: transaction.transaction_id, status: { not: 'paid' } },
      data: {
        status: 'paid',
        raw_status: input.rawStatus,
        midtrans_transaction_id: input.transactionId,
        payment_type: input.paymentType,
        paid_at: new Date(),
      },
    });

    if (updated.count > 0) {
      const kind = (['purchase', 'trial', 'renewal'].includes(transaction.kind)
        ? transaction.kind
        : 'purchase') as PaymentKind;

      await applyPremiumPurchase({
        userId: transaction.user_id,
        kind,
        months: transaction.duration_months,
        autoRenew: transaction.auto_renew,
      });

      logger.info(
        {
          orderId: transaction.order_id,
          userId: transaction.user_id,
          kind,
          months: transaction.duration_months,
        },
        'Payment settled and premium applied',
      );
    }
    return;
  }

  await prisma.paymentTransaction.updateMany({
    where: { transaction_id: transaction.transaction_id, status: { not: 'paid' } },
    data: {
      status: input.status,
      raw_status: input.rawStatus,
      midtrans_transaction_id: input.transactionId,
      payment_type: input.paymentType,
    },
  });
}

export async function processMidtransNotification(
  payload: MidtransNotificationPayload,
  logger: FastifyBaseLogger,
): Promise<{ status: PaymentStatus; order_id: string }> {
  const valid = verifySignature({
    orderId: payload.order_id,
    statusCode: String(payload.status_code),
    grossAmount: String(payload.gross_amount),
    signatureKey: payload.signature_key,
  });

  if (!valid) {
    logger.warn({ orderId: payload.order_id }, 'Rejected Midtrans notification with invalid signature');
    throw new AppError(403, 'INVALID_SIGNATURE', 'Signature notifikasi Midtrans tidak valid');
  }

  const transaction = await prisma.paymentTransaction.findUnique({
    where: { order_id: payload.order_id },
  });
  if (!transaction) {
    throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Transaksi tidak ditemukan');
  }

  const notifiedAmount = Number(payload.gross_amount);
  const expectedAmount = transaction.gross_amount ?? transaction.amount;
  if (Number.isFinite(notifiedAmount) && Math.round(notifiedAmount) !== expectedAmount) {
    logger.warn(
      { orderId: payload.order_id, notifiedAmount, expectedAmount },
      'Rejected Midtrans notification with mismatched amount',
    );
    throw new AppError(422, 'AMOUNT_MISMATCH', 'Nominal notifikasi tidak sesuai dengan transaksi');
  }

  let status = mapMidtransStatus(payload.transaction_status, payload.fraud_status);
  let rawStatus = payload.transaction_status;
  let transactionId = payload.transaction_id ?? transaction.midtrans_transaction_id;
  let paymentType = payload.payment_type ?? transaction.payment_type;

  // Trust the authoritative Core API status when available.
  if (config.midtransVerifyStatus) {
    const remote = await getMidtransStatus(payload.order_id);
    if (remote) {
      status = mapMidtransStatus(remote.transactionStatus, remote.fraudStatus);
      rawStatus = remote.transactionStatus;
      transactionId = remote.transactionId ?? transactionId;
      paymentType = remote.paymentType ?? paymentType;
    }
  }

  await applyTransactionStatus(
    transaction,
    { status, rawStatus, transactionId, paymentType },
    logger,
  );

  return { status, order_id: transaction.order_id };
}

export async function notificationHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = billingNotificationSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const result = await processMidtransNotification(
    parseResult.data as MidtransNotificationPayload,
    request.log,
  );

  return reply.send({ status: 'ok', order_id: result.order_id, transaction_status: result.status });
}

/**
 * Polling fallback for localhost development where Midtrans cannot reach the
 * webhook. Pulls the authoritative status straight from the Core API.
 */
export async function syncTransactionHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);
  const { orderId } = request.params as { orderId: string };

  const transaction = await prisma.paymentTransaction.findUnique({
    where: { order_id: orderId },
  });

  if (!transaction || transaction.user_id !== current.userId) {
    throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Transaksi tidak ditemukan');
  }

  if (transaction.status === 'paid') {
    return reply.send({ transaction: serializeTransaction(transaction), synced: false });
  }

  const remote = await getMidtransStatus(orderId);
  if (remote) {
    const status = mapMidtransStatus(remote.transactionStatus, remote.fraudStatus);
    await applyTransactionStatus(
      transaction,
      {
        status,
        rawStatus: remote.transactionStatus,
        transactionId: remote.transactionId,
        paymentType: remote.paymentType,
      },
      request.log,
    );
  }

  const refreshed = await prisma.paymentTransaction.findUnique({ where: { order_id: orderId } });
  return reply.send({
    transaction: serializeTransaction(refreshed ?? transaction),
    synced: Boolean(remote),
  });
}

/**
 * Cancel a pending transaction. Requires the Midtrans Server Key to have the
 * "Cancel" permission enabled; otherwise Midtrans returns 401/403 and we surface
 * a clear message.
 */
export async function cancelTransactionHandler(request: FastifyRequest, reply: FastifyReply) {
  const current = requireUser(request);
  const { orderId } = request.params as { orderId: string };

  const transaction = await prisma.paymentTransaction.findUnique({
    where: { order_id: orderId },
  });

  if (!transaction || transaction.user_id !== current.userId) {
    throw new AppError(404, 'TRANSACTION_NOT_FOUND', 'Transaksi tidak ditemukan');
  }

  if (transaction.status === 'paid') {
    throw new AppError(409, 'TRANSACTION_ALREADY_PAID', 'Transaksi sudah lunas dan tidak dapat dibatalkan');
  }

  if (transaction.status === 'cancelled') {
    return reply.send({ transaction: serializeTransaction(transaction), cancelled: false });
  }

  if (transaction.status !== 'pending') {
    throw new AppError(409, 'TRANSACTION_NOT_PENDING', 'Hanya transaksi pending yang dapat dibatalkan');
  }

  const result = await cancelMidtransTransaction(orderId);
  if (!result.ok) {
    // The transaction may already be expired/cancelled at Midtrans. Refresh the
    // authoritative status before surfacing an error so the history is correct.
    const remote = await getMidtransStatus(orderId);
    if (remote) {
      const status = mapMidtransStatus(remote.transactionStatus, remote.fraudStatus);
      if (['expired', 'cancelled', 'failed', 'paid'].includes(status)) {
        await applyTransactionStatus(
          transaction,
          {
            status,
            rawStatus: remote.transactionStatus,
            transactionId: remote.transactionId,
            paymentType: remote.paymentType,
          },
          request.log,
        );
        const refreshed = await prisma.paymentTransaction.findUnique({
          where: { order_id: orderId },
        });
        return reply.send({
          transaction: serializeTransaction(refreshed ?? transaction),
          cancelled: status === 'cancelled',
        });
      }
    }

    throw new AppError(
      502,
      'PAYMENT_CANCEL_FAILED',
      `Gagal membatalkan transaksi di Midtrans: ${result.message || 'tidak diketahui'}`,
    );
  }

  const updated = await prisma.paymentTransaction.update({
    where: { order_id: orderId },
    data: {
      status: 'cancelled',
      raw_status: result.transactionStatus || 'cancel',
    },
  });

  request.log.info({ orderId, userId: current.userId }, 'Pending payment cancelled');

  return reply.send({ transaction: serializeTransaction(updated), cancelled: true });
}
