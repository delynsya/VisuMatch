import crypto from 'crypto';
import axios from 'axios';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';

export interface SnapTransactionParams {
  orderId: string;
  amount: number;
  itemName: string;
  durationMonths: number;
  customer: {
    firstName: string;
    email?: string | null;
  };
}

export interface SnapTransactionResult {
  token: string;
  redirectUrl: string | null;
}

export interface MidtransStatusResult {
  orderId: string;
  transactionStatus: string;
  fraudStatus: string | null;
  transactionId: string | null;
  paymentType: string | null;
  grossAmount: string | null;
}

export function midtransServerKey(): string {
  return config.midtransServerKey || '';
}

export function isMidtransConfigured(): boolean {
  return Boolean(config.midtransServerKey && config.midtransClientKey);
}

/**
 * Safe diagnostic summary. Never includes the full server key.
 */
export function midtransConfigSummary() {
  const key = midtransServerKey();
  return {
    serverKeyPrefix: key.slice(0, 8),
    serverKeyLength: key.length,
    isProduction: config.midtransMode === 'production',
    snapBase: config.midtransSnapBase,
    apiBase: config.midtransApiBase,
    looksLikeClientKey: /client/i.test(key.slice(0, 24)),
  };
}

export function computeSignature(
  orderId: string,
  statusCode: string,
  grossAmount: string,
  serverKey: string,
): string {
  return crypto
    .createHash('sha512')
    .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
    .digest('hex');
}

export function verifySignature(params: {
  orderId: string;
  statusCode: string;
  grossAmount: string;
  signatureKey: string;
  serverKey?: string;
}): boolean {
  const key = params.serverKey ?? midtransServerKey();
  if (!key || !params.signatureKey) return false;

  const expected = computeSignature(params.orderId, params.statusCode, params.grossAmount, key);
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const actualBuffer = Buffer.from(params.signatureKey, 'utf8');

  if (expectedBuffer.length !== actualBuffer.length) return false;
  return crypto.timingSafeEqual(expectedBuffer, actualBuffer);
}

function basicAuthHeader(): string {
  return `Basic ${Buffer.from(`${midtransServerKey()}:`).toString('base64')}`;
}

export async function createSnapTransaction(
  params: SnapTransactionParams,
): Promise<SnapTransactionResult> {
  if (!isMidtransConfigured()) {
    throw new AppError(
      503,
      'PAYMENT_NOT_CONFIGURED',
      'Pembayaran belum dikonfigurasi. Set MIDTRANS_SERVER_KEY dan MIDTRANS_CLIENT_KEY di core-api/.env, lalu restart server.',
    );
  }

  if (/client/i.test(midtransServerKey().slice(0, 24))) {
    throw new AppError(
      503,
      'PAYMENT_CONFIG_INVALID',
      'MIDTRANS_SERVER_KEY berisi Client Key. Gunakan Server Key sandbox dari dashboard Midtrans (bukan Client Key).',
    );
  }

  try {
    const response = await axios.post(
      `${config.midtransSnapBase}/snap/v1/transactions`,
      {
        transaction_details: {
          order_id: params.orderId,
          gross_amount: params.amount,
        },
        item_details: [
          {
            id: `premium-${params.durationMonths}m`,
            price: params.amount,
            quantity: 1,
            name: params.itemName.slice(0, 50),
          },
        ],
        customer_details: {
          first_name: params.customer.firstName.slice(0, 50),
          email: params.customer.email || undefined,
        },
        expiry: {
          unit: 'minutes',
          duration: config.midtransExpiryMinutes,
        },
      },
      {
        headers: {
          Authorization: basicAuthHeader(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        timeout: 15000,
      },
    );

    const token = response.data?.token;
    if (!token) {
      throw new Error('Respons Snap tidak berisi token');
    }

    return {
      token,
      redirectUrl: response.data?.redirect_url || null,
    };
  } catch (err: any) {
    const status = err?.response?.status;
    const detail =
      err?.response?.data?.error_messages?.join?.(', ') ||
      err?.response?.data?.status_message ||
      err?.message ||
      'Unknown error';

    if (status === 401 || status === 403) {
      throw new AppError(
        502,
        'PAYMENT_GATEWAY_UNAUTHORIZED',
        'Midtrans menolak kredensial (401/403). Pastikan MIDTRANS_SERVER_KEY berisi Server Key sandbox yang benar (bukan Client Key), tanpa spasi/kutip/newline, lalu restart core-api agar .env dimuat ulang.',
      );
    }

    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', `Gagal membuat transaksi Midtrans: ${detail}`);
  }
}

export interface MidtransCancelResult {
  ok: boolean;
  transactionStatus: string | null;
  message?: string;
}

export async function cancelMidtransTransaction(orderId: string): Promise<MidtransCancelResult> {
  if (!isMidtransConfigured()) {
    return { ok: false, transactionStatus: null, message: 'Pembayaran belum dikonfigurasi.' };
  }

  try {
    const response = await axios.post(
      `${config.midtransApiBase}/v2/${encodeURIComponent(orderId)}/cancel`,
      {},
      {
        headers: {
          Authorization: basicAuthHeader(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        timeout: 15000,
      },
    );

    const transactionStatus = String(
      response.data?.transaction_status || response.data?.status_code || '',
    ).toLowerCase();
    return { ok: true, transactionStatus: transactionStatus || 'cancel' };
  } catch (err: any) {
    const status = err?.response?.status;
    const detail =
      err?.response?.data?.status_message ||
      err?.response?.data?.error_messages?.join?.(', ') ||
      err?.message ||
      'Unknown error';

    // 404 = transaction unknown; 412 = status no longer cancellable. Both mean
    // there is nothing left to cancel.
    if (status === 404 || status === 412) {
      return { ok: false, transactionStatus: null, message: detail };
    }

    if (status === 401 || status === 403) {
      return {
        ok: false,
        transactionStatus: null,
        message:
          'Midtrans menolak permintaan pembatalan (401/403). Pastikan izin Cancel aktif untuk Server Key dan kredensial sudah benar.',
      };
    }

    return { ok: false, transactionStatus: null, message: detail };
  }
}

export async function getMidtransStatus(orderId: string): Promise<MidtransStatusResult | null> {
  if (!isMidtransConfigured()) return null;

  try {
    const response = await axios.get(`${config.midtransApiBase}/v2/${encodeURIComponent(orderId)}/status`, {
      headers: {
        Authorization: basicAuthHeader(),
        Accept: 'application/json',
      },
      timeout: 15000,
    });

    return {
      orderId: response.data?.order_id || orderId,
      transactionStatus: String(response.data?.transaction_status || ''),
      fraudStatus: response.data?.fraud_status ? String(response.data.fraud_status) : null,
      transactionId: response.data?.transaction_id ? String(response.data.transaction_id) : null,
      paymentType: response.data?.payment_type ? String(response.data.payment_type) : null,
      grossAmount: response.data?.gross_amount ? String(response.data.gross_amount) : null,
    };
  } catch (err) {
    return null;
  }
}
