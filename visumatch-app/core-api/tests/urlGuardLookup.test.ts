import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPinnedLookup, isPrivateIp } from '../src/integrations/broll/urlGuard.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const certPath = path.join(here, 'fixtures', 'tls', 'test-cert.pem');
const keyPath = path.join(here, 'fixtures', 'tls', 'test-key.pem');
const cert = fs.readFileSync(certPath);
const key = fs.readFileSync(keyPath);
const TEST_HOST = 'test.visumatch.local';

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address?: string | Array<{ address: string; family: number }>,
  family?: number,
) => void;

function callLookup(lookup: ReturnType<typeof createPinnedLookup>, options: unknown) {
  return new Promise<{ err: unknown; address: unknown; family: unknown }>((resolve) => {
    (lookup as unknown as (h: string, o: unknown, cb: LookupCallback) => void)(
      TEST_HOST,
      options,
      (err, address, family) => resolve({ err, address, family }),
    );
  });
}

describe('createPinnedLookup callback contract', () => {
  it('returns the array form when options.all is true (Node >= 20 contract)', async () => {
    const lookup = createPinnedLookup({ address: '8.8.8.8', family: 4 });
    const result = await callLookup(lookup, { all: true, hints: 0 });

    expect(result.err).toBeNull();
    expect(Array.isArray(result.address)).toBe(true);
    expect(result.address).toEqual([{ address: '8.8.8.8', family: 4 }]);
    expect(result.family).toBeUndefined();
  });

  it('returns the legacy form when options.all is false or absent', async () => {
    const lookup = createPinnedLookup({ address: '8.8.8.8', family: 4 });
    for (const options of [undefined, {}, { all: false }, { hints: 0 }]) {
      const result = await callLookup(lookup, options);
      expect(result.err).toBeNull();
      expect(result.address).toBe('8.8.8.8');
      expect(result.family).toBe(4);
    }
  });

  it('pins an IPv6 address in both callback shapes', async () => {
    const lookup = createPinnedLookup({ address: '2606:4700:4700::1111', family: 6 });
    const all = await callLookup(lookup, { all: true });
    expect(all.address).toEqual([{ address: '2606:4700:4700::1111', family: 6 }]);
    const single = await callLookup(lookup, { all: false });
    expect(single.address).toBe('2606:4700:4700::1111');
    expect(single.family).toBe(6);
  });
});

describe('Pinned lookup through a real https.request', () => {
  let server: https.Server;
  let port = 0;
  let lastServername: string | null = null;

  beforeAll(async () => {
    server = https.createServer({ cert, key }, (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    });
    server.on('secureConnection', (socket) => {
      lastServername = (socket as unknown as { servername?: string }).servername || null;
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (address && typeof address === 'object') port = address.port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('connects to the local TLS server with correct SNI and certificate verification', async () => {
    lastServername = null;

    const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = https.request(
        {
          hostname: TEST_HOST,
          port,
          path: '/',
          method: 'GET',
          // The validated, pinned address (loopback for the local test server).
          lookup: createPinnedLookup({ address: '127.0.0.1', family: 4 }) as never,
          ca: cert,
          servername: TEST_HOST,
          // Disable connection pooling so the lookup actually runs (matches the
          // production request, which uses agent: false).
          agent: false,
          // rejectUnauthorized is intentionally left at its secure default.
        },
        (res) => {
          let body = '';
          res.on('data', (chunk) => (body += chunk));
          res.on('end', () => resolve({ status: res.statusCode || 0, body }));
        },
      );
      req.on('error', reject);
      req.end();
    });

    expect(result.status).toBe(200);
    expect(result.body).toBe('ok');
    // SNI must use the original hostname, not the pinned IP.
    expect(lastServername).toBe(TEST_HOST);
  });

  it('fails with the legacy string-only lookup shape (regression guard)', async () => {
    // This reproduces the old bug: ignoring options.all and returning a string.
    // If createPinnedLookup ever regresses to that shape, the test above breaks
    // with the same "Invalid IP address: undefined" error verified here.
    const legacyLookup = (
      _hostname: string,
      _options: unknown,
      callback: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
    ) => callback(null, '127.0.0.1', 4);

    await expect(
      new Promise((resolve, reject) => {
        const req = https.request(
          {
            hostname: TEST_HOST,
            port,
            path: '/',
            lookup: legacyLookup as never,
            ca: cert,
            servername: TEST_HOST,
            agent: false,
          },
          resolve,
        );
        req.on('error', reject);
        req.end();
      }),
    ).rejects.toThrow(/Invalid IP address|ERR_INVALID|EAI_/);
  });
});

describe('Pinned address safety', () => {
  it('is only produced from validated, non-private DNS answers', () => {
    // resolvePinnedAddress rejects these before createPinnedLookup is used;
    // this documents the invariant the lookup relies on.
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('169.254.1.1')).toBe(true);
    expect(isPrivateIp('8.8.8.8')).toBe(false);
  });
});
