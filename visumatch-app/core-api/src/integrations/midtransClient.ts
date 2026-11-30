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
  mock: boolean;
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
  if (config.midtransServerKey) return config.midtransServerKey;
  return config.midtransMock ? 'SB-Mid-server-mock' : '';
}

export function isMidtransConfigured(): boolean {
  return config.midtransMock || Boolean(config.midtransServerKey && config.midtransClientKey);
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
  if (config.midtransMock) {
    return {
      token: `mock-${params.orderId}`,
      redirectUrl: null,
      mock: true,
    };
  }

  if (!isMidtransConfigured()) {
    throw new AppError(
      503,
      'PAYMENT_NOT_CONFIGURED',
      'Pembayaran belum dikonfigurasi. Set MIDTRANS_SERVER_KEY dan MIDTRANS_CLIENT_KEY, atau aktifkan MIDTRANS_MOCK untuk pengembangan.',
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
      mock: false,
    };
  } catch (err: any) {
    const detail =
      err?.response?.data?.error_messages?.join?.(', ') ||
      err?.response?.data?.status_message ||
      err?.message ||
      'Unknown error';
    throw new AppError(502, 'PAYMENT_GATEWAY_ERROR', `Gagal membuat transaksi Midtrans: ${detail}`);
  }
}

export async function getMidtransStatus(orderId: string): Promise<MidtransStatusResult | null> {
  if (config.midtransMock) return null;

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
