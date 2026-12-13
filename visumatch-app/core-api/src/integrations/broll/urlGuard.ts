import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { config } from '../../config/env.js';

export type UnsafeUrlCode =
  | 'INVALID_URL'
  | 'UNSUPPORTED_PROTOCOL'
  | 'URL_CREDENTIALS_NOT_ALLOWED'
  | 'UNSUPPORTED_PORT'
  | 'HOST_NOT_ALLOWED'
  | 'PRIVATE_ADDRESS'
  | 'DNS_LOOKUP_FAILED'
  | 'REDIRECT_WITHOUT_LOCATION'
  | 'TOO_MANY_REDIRECTS';

export class UnsafeUrlError extends Error {
  readonly code: UnsafeUrlCode;

  constructor(code: UnsafeUrlCode, message?: string) {
    super(message || code);
    this.name = 'UnsafeUrlError';
    this.code = code;
  }
}

export interface DnsAddress {
  address: string;
  family: number;
}

export type DnsLookup = (hostname: string) => Promise<DnsAddress[]>;

export interface GuardedResponse {
  status: number;
  headers: Record<string, unknown>;
  data: unknown;
}

/**
 * The request receives the exact IP that was validated, so the socket connects
 * to that address instead of performing a second DNS lookup (DNS rebinding
 * protection). Implementations must pin the connection to `pinned`.
 */
export type GuardedRequest = (url: string, pinned: DnsAddress) => Promise<GuardedResponse>;

export interface GuardedStream {
  status: number;
  headers: Record<string, unknown>;
  stream: NodeJS.ReadableStream;
  finalUrl: string;
}

export interface GuardedRequestOptions {
  allowedHosts?: string[];
  maxRedirects?: number;
  lookup?: DnsLookup;
  request?: GuardedRequest;
  /** Per-request timeout in ms. Defaults to config.brollDownloadTimeoutMs. */
  timeoutMs?: number;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * A host is allowed when it matches an allowlisted domain exactly or is a
 * subdomain of it. "archive.org" therefore allows "ia800.us.archive.org" but
 * never "archive.org.evil.example" or "evilarchive.org".
 */
export function isAllowedHost(hostname: string, allowedHosts: string[]): boolean {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  return allowedHosts.some((raw) => {
    const allowed = String(raw || '').toLowerCase().replace(/\.$/, '');
    if (!allowed) return false;
    return host === allowed || host.endsWith(`.${allowed}`);
  });
}

/**
 * Reject loopback, private, link-local, CGNAT and reserved ranges for both
 * IPv4 and IPv6 (including IPv4-mapped IPv6).
 */
export function isPrivateIp(ip: string): boolean {
  const value = String(ip || '').trim().toLowerCase();
  const family = net.isIP(value);
  if (family === 4) {
    const parts = value.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (family === 6) {
    if (value === '::1' || value === '::') return true;
    if (value.startsWith('fe80') || value.startsWith('fec0')) return true;
    if (/^f[cd][0-9a-f]{2}:/.test(value)) return true;
    const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    const mappedHex = value.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const high = parseInt(mappedHex[1], 16);
      const low = parseInt(mappedHex[2], 16);
      const octets = [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
      return isPrivateIp(octets);
    }
    return false;
  }

  // Not a valid IP literal: treat as unsafe.
  return true;
}

export function validateDownloadUrl(
  rawUrl: string,
  allowedHosts: string[] = config.brollDownloadAllowedHosts,
): URL {
  let url: URL;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw new UnsafeUrlError('INVALID_URL', 'URL tidak valid.');
  }

  if (url.protocol !== 'https:') {
    throw new UnsafeUrlError('UNSUPPORTED_PROTOCOL', 'Hanya URL HTTPS yang diizinkan.');
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError('URL_CREDENTIALS_NOT_ALLOWED', 'URL tidak boleh memuat kredensial.');
  }
  if (url.port && url.port !== '443') {
    throw new UnsafeUrlError('UNSUPPORTED_PORT', 'Port URL tidak diizinkan.');
  }
  if (!isAllowedHost(url.hostname, allowedHosts)) {
    throw new UnsafeUrlError('HOST_NOT_ALLOWED', `Host "${url.hostname}" tidak ada di allowlist.`);
  }
  if (net.isIP(url.hostname) && isPrivateIp(url.hostname)) {
    throw new UnsafeUrlError('PRIVATE_ADDRESS', 'Alamat IP privat/loopback tidak diizinkan.');
  }

  return url;
}

async function defaultLookup(hostname: string): Promise<DnsAddress[]> {
  return dns.lookup(hostname, { all: true, verbatim: true });
}

export async function assertPublicResolution(
  url: URL,
  lookup: DnsLookup = defaultLookup,
): Promise<void> {
  await resolvePinnedAddress(url, lookup);
}

/**
 * Resolve the host and return the single address that must be used for the
 * actual connection. Every resolved address is checked first, so a host with
 * mixed public/private answers is rejected.
 */
export async function resolvePinnedAddress(
  url: URL,
  lookup: DnsLookup = defaultLookup,
): Promise<DnsAddress> {
  if (net.isIP(url.hostname)) {
    if (isPrivateIp(url.hostname)) {
      throw new UnsafeUrlError('PRIVATE_ADDRESS', 'Alamat IP privat/loopback tidak diizinkan.');
    }
    return { address: url.hostname, family: net.isIP(url.hostname) };
  }

  let addresses: DnsAddress[];
  try {
    addresses = await lookup(url.hostname);
  } catch {
    throw new UnsafeUrlError('DNS_LOOKUP_FAILED', 'Gagal memetakan host tujuan.');
  }

  if (!addresses.length) {
    throw new UnsafeUrlError('DNS_LOOKUP_FAILED', 'Host tujuan tidak memiliki alamat IP.');
  }
  for (const entry of addresses) {
    if (isPrivateIp(entry.address)) {
      throw new UnsafeUrlError('PRIVATE_ADDRESS', 'Host tujuan mengarah ke alamat privat/loopback.');
    }
  }

  return addresses[0];
}

export async function assertSafeDownloadUrl(
  rawUrl: string,
  options: GuardedRequestOptions = {},
): Promise<URL> {
  const url = validateDownloadUrl(rawUrl, options.allowedHosts);
  await assertPublicResolution(url, options.lookup);
  return url;
}

/**
 * Build a `lookup` implementation that always returns the already-validated,
 * pinned address produced by `resolvePinnedAddress` (which rejects private,
 * loopback and link-local answers before a socket is ever opened).
 *
 * Node >= 20 calls `lookup` with `options.all === true` and expects
 * `callback(null, [{ address, family }])`; the legacy shape
 * `callback(null, address, family)` is only used when `options.all` is falsy.
 * Returning the wrong shape makes Node throw "Invalid IP address: undefined".
 *
 * TLS is intentionally left untouched: `hostname` (and therefore SNI and the
 * certificate name check) stays the original host, and certificate
 * verification is never disabled. Only DNS resolution is pinned.
 */
export function createPinnedLookup(pinned: DnsAddress) {
  return (
    _hostname: string,
    options: unknown,
    callback: (
      err: NodeJS.ErrnoException | null,
      address?: string | DnsAddress[],
      family?: number,
    ) => void,
  ) => {
    if (!pinned || !pinned.address) {
      callback(new Error('Pinned address is missing'));
      return;
    }

    const wantsAll =
      Boolean(options) &&
      typeof options === 'object' &&
      Boolean((options as { all?: unknown }).all);

    if (wantsAll) {
      callback(null, [{ address: pinned.address, family: pinned.family }]);
      return;
    }
    callback(null, pinned.address, pinned.family);
  };
}

async function defaultRequest(url: string, pinned: DnsAddress): Promise<GuardedResponse> {
  const target = new URL(url);
  return new Promise<GuardedResponse>((resolve, reject) => {
    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: { 'User-Agent': config.brollUserAgent, 'Accept-Encoding': 'identity' },
        lookup: createPinnedLookup(pinned) as any,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total <= 1024 * 1024) chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: (res.headers || {}) as Record<string, unknown>,
            data: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );
    req.setTimeout(config.brollDownloadTimeoutMs, () => {
      req.destroy(new Error('Download request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

function headerLocation(headers: Record<string, unknown>): string | null {
  const raw = headers?.location ?? headers?.Location;
  if (Array.isArray(raw)) return raw.length ? String(raw[0]) : null;
  return raw ? String(raw) : null;
}

/**
 * Follow redirects manually so every hop is validated against the allowlist
 * and private-IP checks. Redirect count is bounded to prevent loops.
 */
export async function guardedRequest(
  rawUrl: string,
  options: GuardedRequestOptions = {},
): Promise<GuardedResponse> {
  const allowedHosts = options.allowedHosts ?? config.brollDownloadAllowedHosts;
  const maxRedirects = options.maxRedirects ?? config.brollMaxRedirects;
  const request = options.request ?? defaultRequest;
  const lookup = options.lookup ?? defaultLookup;

  let current = String(rawUrl || '').trim();

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = validateDownloadUrl(current, allowedHosts);
    const pinned = await resolvePinnedAddress(url, lookup);

    const response = await request(url.toString(), pinned);
    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    const location = headerLocation(response.headers);
    if (!location) {
      throw new UnsafeUrlError('REDIRECT_WITHOUT_LOCATION', 'Redirect tanpa header Location.');
    }
    current = new URL(location, url).toString();
  }

  throw new UnsafeUrlError('TOO_MANY_REDIRECTS', 'Jumlah redirect melebihi batas.');
}

async function defaultOpenStream(
  url: string,
  pinned: DnsAddress,
  timeoutMs: number = config.brollDownloadTimeoutMs,
): Promise<GuardedStream> {
  const target = new URL(url);
  return new Promise<GuardedStream>((resolve, reject) => {
    const req = https.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 443,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: { 'User-Agent': config.brollUserAgent, 'Accept-Encoding': 'identity' },
        lookup: createPinnedLookup(pinned) as any,
        agent: false,
      },
      (res) => {
        resolve({
          status: res.statusCode || 0,
          headers: (res.headers || {}) as Record<string, unknown>,
          stream: res,
          finalUrl: url,
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Download request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Open a streaming download with the same per-hop SSRF validation and pinned
 * DNS resolution as `guardedRequest`. Non-redirect responses are returned so
 * the caller can enforce size limits while piping to disk.
 */
export async function guardedOpenStream(
  rawUrl: string,
  options: GuardedRequestOptions = {},
): Promise<GuardedStream> {
  const allowedHosts = options.allowedHosts ?? config.brollDownloadAllowedHosts;
  const maxRedirects = options.maxRedirects ?? config.brollMaxRedirects;
  const lookup = options.lookup ?? defaultLookup;
  const timeoutMs =
    Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : config.brollDownloadTimeoutMs;
  const openStream = defaultOpenStream;

  let current = String(rawUrl || '').trim();

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = validateDownloadUrl(current, allowedHosts);
    const pinned = await resolvePinnedAddress(url, lookup);

    const response = await openStream(url.toString(), pinned, timeoutMs);
    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    // Drain/close the redirect body before following it.
    const stream = response.stream as unknown as NodeJS.ReadableStream & { resume?: () => void };
    stream.resume?.();

    const location = headerLocation(response.headers);
    if (!location) {
      throw new UnsafeUrlError('REDIRECT_WITHOUT_LOCATION', 'Redirect tanpa header Location.');
    }
    current = new URL(location, url).toString();
  }

  throw new UnsafeUrlError('TOO_MANY_REDIRECTS', 'Jumlah redirect melebihi batas.');
}
