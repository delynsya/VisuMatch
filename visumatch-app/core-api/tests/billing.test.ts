import { describe, it, expect } from 'vitest';
import { computeSignature, verifySignature } from '../src/integrations/midtransClient.js';
import {
  PREMIUM_PACKAGES,
  buildOrderId,
  computeNewExpiry,
  effectivePlan,
  findPremiumPackage,
  mapMidtransStatus,
  trialEligibility,
} from '../src/services/subscriptionService.js';

describe('Midtrans signature', () => {
  const serverKey = 'SB-Mid-server-test-key';

  it('accepts a signature computed with the same server key', () => {
    const signature = computeSignature('VM-P-1-TEST', '200', '49000.00', serverKey);
    expect(
      verifySignature({
        orderId: 'VM-P-1-TEST',
        statusCode: '200',
        grossAmount: '49000.00',
        signatureKey: signature,
        serverKey,
      }),
    ).toBe(true);
  });

  it('rejects an invalid or mismatched signature', () => {
    expect(
      verifySignature({
        orderId: 'VM-P-1-TEST',
        statusCode: '200',
        grossAmount: '49000.00',
        signatureKey: 'deadbeef',
        serverKey,
      }),
    ).toBe(false);

    const signature = computeSignature('VM-P-1-TEST', '200', '49000.00', serverKey);
    expect(
      verifySignature({
        orderId: 'VM-P-1-TEST',
        statusCode: '200',
        grossAmount: '97000.00',
        signatureKey: signature,
        serverKey,
      }),
    ).toBe(false);
  });
});

describe('Midtrans status mapping', () => {
  it('maps settlement and accepted capture to paid', () => {
    expect(mapMidtransStatus('settlement')).toBe('paid');
    expect(mapMidtransStatus('capture', 'accept')).toBe('paid');
  });

  it('keeps challenge as pending and denies as failed', () => {
    expect(mapMidtransStatus('capture', 'challenge')).toBe('pending');
    expect(mapMidtransStatus('capture', 'deny')).toBe('failed');
    expect(mapMidtransStatus('deny')).toBe('failed');
    expect(mapMidtransStatus('failure')).toBe('failed');
  });

  it('maps cancel and expire', () => {
    expect(mapMidtransStatus('cancel')).toBe('cancelled');
    expect(mapMidtransStatus('expire')).toBe('expired');
    expect(mapMidtransStatus('pending')).toBe('pending');
  });
});

describe('Premium packages', () => {
  it('exposes the agreed prices', () => {
    expect(findPremiumPackage(1)?.amount).toBe(49000);
    expect(findPremiumPackage(2)?.amount).toBe(97000);
    expect(findPremiumPackage(3)?.amount).toBe(144900);
    expect(findPremiumPackage(6)).toBeNull();
    expect(PREMIUM_PACKAGES).toHaveLength(3);
  });
});

describe('Expiry calculation', () => {
  const now = new Date('2026-01-01T00:00:00.000Z');

  it('adds days from now when there is no active subscription', () => {
    const expiry = computeNewExpiry(null, 30, now);
    expect(expiry.toISOString()).toBe('2026-01-31T00:00:00.000Z');
  });

  it('extends from the current expiry when still active', () => {
    const current = new Date('2026-01-10T00:00:00.000Z');
    const expiry = computeNewExpiry(current, 30, now);
    expect(expiry.toISOString()).toBe('2026-02-09T00:00:00.000Z');
  });

  it('ignores an expired current expiry', () => {
    const current = new Date('2025-12-01T00:00:00.000Z');
    const expiry = computeNewExpiry(current, 7, now);
    expect(expiry.toISOString()).toBe('2026-01-08T00:00:00.000Z');
  });

  it('treats expired premium as free', () => {
    expect(effectivePlan({ plan: 'premium', plan_expires_at: new Date(Date.now() - 1000) })).toBe('free');
    expect(effectivePlan({ plan: 'premium', plan_expires_at: new Date(Date.now() + 1000) })).toBe('premium');
  });
});

describe('Trial eligibility', () => {
  it('offers the trial only to a free account that never used it or bought', () => {
    const result = trialEligibility({ plan: 'free' });
    expect(result.eligible).toBe(true);
    expect(result.offer_upgrade).toBe(false);
  });

  it('switches to an upgrade offer after the trial was used without a purchase', () => {
    const result = trialEligibility({
      plan: 'free',
      trial_used: true,
      trial_used_at: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(result.eligible).toBe(false);
    expect(result.offer_upgrade).toBe(true);
  });

  it('never offers the trial to an account that has purchased premium', () => {
    const result = trialEligibility({
      plan: 'free',
      ever_purchased: true,
      trial_used: true,
    });
    expect(result.eligible).toBe(false);
    expect(result.offer_upgrade).toBe(false);
  });

  it('marks an active trial as premium but not eligible again', () => {
    const result = trialEligibility({
      plan: 'premium',
      plan_expires_at: new Date(Date.now() + 86400000),
      trial_used: true,
      trial_ends_at: new Date(Date.now() + 86400000),
    });
    expect(result.trial_active).toBe(true);
    expect(result.eligible).toBe(false);
  });
});

describe('Order id', () => {
  it('is unique-ish and within Midtrans length limit', () => {
    const a = buildOrderId(42, 'P');
    const b = buildOrderId(42, 'P');
    expect(a).not.toBe(b);
    expect(a.length).toBeLessThanOrEqual(64);
    expect(a.startsWith('VM-P-42-')).toBe(true);
  });
});
