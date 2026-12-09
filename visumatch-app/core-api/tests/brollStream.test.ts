import { describe, it, expect } from 'vitest';
import {
  createBrollStreamToken,
  verifyBrollStreamToken,
} from '../src/services/brollStreamToken.js';
import { parseRangeHeader } from '../src/controllers/brollController.js';
import {
  brollContentKey,
  isBrowserFriendlyExtension,
  isLocalBrollProvider,
} from '../src/services/brollAssetService.js';
import { SearchService } from '../src/services/searchService.js';
import type { ExternalSearchProvider } from '../src/integrations/pexelsClient.js';
import type { InternalSearchRepository } from '../src/repositories/internalSearchRepository.js';

describe('B-Roll stream token', () => {
  it('signs and verifies a token round-trip', () => {
    const { token, expiresAt } = createBrollStreamToken(42, 7, { ttlSec: 600 });
    const payload = verifyBrollStreamToken(token);
    expect(payload).not.toBeNull();
    expect(payload?.brollId).toBe(42);
    expect(payload?.userId).toBe(7);
    expect(expiresAt).toBeGreaterThan(Date.now());
  });

  it('rejects a tampered payload', () => {
    const { token } = createBrollStreamToken(42, 7, { ttlSec: 600 });
    const [payload, sig] = token.split('.');
    const decoded = Buffer.from(payload, 'base64url').toString('utf8');
    const tampered = Buffer.from(decoded.replace('.42.', '.43.'), 'utf8').toString('base64url');
    expect(verifyBrollStreamToken(`${tampered}.${sig}`)).toBeNull();
  });

  it('rejects a tampered signature', () => {
    const { token } = createBrollStreamToken(42, 7, { ttlSec: 600 });
    const [payload] = token.split('.');
    expect(verifyBrollStreamToken(`${payload}.deadbeef`)).toBeNull();
  });

  it('rejects an expired token', () => {
    const now = Date.now();
    const { token } = createBrollStreamToken(42, 7, { ttlSec: 60, nowMs: now });
    expect(verifyBrollStreamToken(token, { nowMs: now + 61_000 })).toBeNull();
  });

  it('rejects malformed tokens', () => {
    expect(verifyBrollStreamToken('')).toBeNull();
    expect(verifyBrollStreamToken('abc')).toBeNull();
    expect(verifyBrollStreamToken('a.b.c')).toBeNull();
  });
});

describe('B-Roll stream Range parsing', () => {
  it('returns null when no range is requested', () => {
    expect(parseRangeHeader(undefined, 1000)).toBeNull();
  });

  it('parses closed, open-ended and suffix ranges', () => {
    expect(parseRangeHeader('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRangeHeader('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRangeHeader('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
  });

  it('clamps the end to the file size', () => {
    expect(parseRangeHeader('bytes=900-5000', 1000)).toEqual({ start: 900, end: 999 });
  });

  it('rejects unsatisfiable or malformed ranges', () => {
    expect(parseRangeHeader('bytes=1000-', 1000)).toBe('invalid');
    expect(parseRangeHeader('bytes=500-100', 1000)).toBe('invalid');
    expect(parseRangeHeader('items=0-10', 1000)).toBe('invalid');
    expect(parseRangeHeader('bytes=-', 1000)).toBe('invalid');
  });
});

describe('B-Roll local clip helpers', () => {
  it('recognises local providers only', () => {
    expect(isLocalBrollProvider('wikimedia')).toBe(true);
    expect(isLocalBrollProvider('internet_archive')).toBe(true);
    expect(isLocalBrollProvider('pixabay')).toBe(false);
    expect(isLocalBrollProvider('pexels')).toBe(false);
  });

  it('treats mp4/webm as browser friendly', () => {
    expect(isBrowserFriendlyExtension('.mp4')).toBe(true);
    expect(isBrowserFriendlyExtension('.webm')).toBe(true);
    expect(isBrowserFriendlyExtension('.ogv')).toBe(false);
  });

  it('builds a stable content key', () => {
    const a = brollContentKey('internet_archive', 'item-1', 'clip.mp4');
    const b = brollContentKey('internet_archive', 'item-1', 'clip.mp4');
    const c = brollContentKey('internet_archive', 'item-1', 'clip.ogv');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('Pexels without an API key', () => {
  const internalRepo: InternalSearchRepository = {
    search: async () => [],
  };

  it('is skipped silently for the Pexels source', async () => {
    const notConfigured = async () => {
      throw new Error('EXTERNAL_PROVIDER_NOT_CONFIGURED');
    };
    const provider = {
      search: notConfigured,
      pexels: { search: notConfigured },
      pixabay: { search: async () => [] },
    } as unknown as ExternalSearchProvider;

    const service = new SearchService(provider, internalRepo, []);
    const res = await service.searchBroll({
      query: 'pantai',
      source: 'pexels',
      page: 1,
      perPage: 10,
      orientation: 'landscape',
    });

    expect(res.results).toEqual([]);
    expect(res.warnings).toEqual([]);
  });
});
