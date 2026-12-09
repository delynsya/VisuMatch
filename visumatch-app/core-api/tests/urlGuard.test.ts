import { describe, it, expect } from 'vitest';
import {
  isAllowedHost,
  isPrivateIp,
  validateDownloadUrl,
  guardedRequest,
  resolvePinnedAddress,
  UnsafeUrlError,
  type DnsLookup,
  type GuardedRequest,
  type GuardedResponse,
} from '../src/integrations/broll/urlGuard.js';

const allowedHosts = ['upload.wikimedia.org', 'archive.org'];

const publicLookup: DnsLookup = async () => [{ address: '207.241.224.2', family: 4 }];

function expectCode(promise: Promise<unknown>, code: string) {
  return expect(promise).rejects.toMatchObject({ code });
}

describe('SSRF host allowlist', () => {
  it('accepts allowlisted hosts and their subdomains only', () => {
    expect(isAllowedHost('archive.org', allowedHosts)).toBe(true);
    expect(isAllowedHost('ia800.us.archive.org', allowedHosts)).toBe(true);
    expect(isAllowedHost('upload.wikimedia.org', allowedHosts)).toBe(true);
    expect(isAllowedHost('ARCHIVE.ORG', allowedHosts)).toBe(true);

    expect(isAllowedHost('archive.org.evil.example', allowedHosts)).toBe(false);
    expect(isAllowedHost('evilarchive.org', allowedHosts)).toBe(false);
    expect(isAllowedHost('upload.wikimedia.org.evil.example', allowedHosts)).toBe(false);
    expect(isAllowedHost('thumb.wikimedia.org', allowedHosts)).toBe(false);
  });

  it('rejects non-https, credentials, unexpected ports and disallowed hosts', () => {
    expect(() => validateDownloadUrl('http://archive.org/x.mp4', allowedHosts)).toThrow(UnsafeUrlError);
    expect(() => validateDownloadUrl('https://user:pass@archive.org/x.mp4', allowedHosts)).toThrow(
      UnsafeUrlError,
    );
    expect(() => validateDownloadUrl('https://archive.org:8080/x.mp4', allowedHosts)).toThrow(
      UnsafeUrlError,
    );
    expect(() => validateDownloadUrl('https://evil.example/x.mp4', allowedHosts)).toThrow(UnsafeUrlError);
    expect(() => validateDownloadUrl('not a url', allowedHosts)).toThrow(UnsafeUrlError);
  });
});

describe('SSRF private address detection', () => {
  it('flags loopback, private, link-local, CGNAT and reserved IPv4 ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '127.1.2.3',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.1.1',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('flags loopback, link-local, ULA and IPv4-mapped IPv6', () => {
    for (const ip of ['::1', '::', 'fe80::1', 'fec0::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('allows public IPv4 and IPv6 addresses', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '207.241.224.2', '2606:4700:4700::1111']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('rejects a hostname that resolves to a private address', async () => {
    const lookup: DnsLookup = async () => [{ address: '127.0.0.1', family: 4 }];
    await expectCode(
      guardedRequest('https://archive.org/x.mp4', { allowedHosts, lookup, request: async () => ({ status: 200, headers: {}, data: null }) }),
      'PRIVATE_ADDRESS',
    );
  });

  it('rejects when any resolved address is private', async () => {
    const lookup: DnsLookup = async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '192.168.0.10', family: 4 },
    ];
    await expectCode(
      guardedRequest('https://archive.org/x.mp4', { allowedHosts, lookup, request: async () => ({ status: 200, headers: {}, data: null }) }),
      'PRIVATE_ADDRESS',
    );
  });
});

describe('SSRF DNS pinning', () => {
  it('returns the validated address that must be used for the connection', async () => {
    const lookup: DnsLookup = async () => [
      { address: '207.241.224.2', family: 4 },
      { address: '207.241.224.3', family: 4 },
    ];
    const pinned = await resolvePinnedAddress(new URL('https://archive.org/x.mp4'), lookup);
    expect(pinned).toEqual({ address: '207.241.224.2', family: 4 });
  });

  it('passes the validated IP to the request so no second DNS lookup can rebind', async () => {
    const lookup: DnsLookup = async () => [{ address: '207.241.224.2', family: 4 }];
    let seenPinned: { address: string; family: number } | null = null;
    const request: GuardedRequest = async (_url, pinned) => {
      seenPinned = pinned;
      return { status: 200, headers: {}, data: 'ok' };
    };

    await guardedRequest('https://archive.org/download/id/clip.mp4', {
      allowedHosts,
      lookup,
      request,
    });

    expect(seenPinned).toEqual({ address: '207.241.224.2', family: 4 });
  });

  it('rejects before any connection when the DNS answer is private (rebinding attempt)', async () => {
    const lookup: DnsLookup = async () => [{ address: '127.0.0.1', family: 4 }];
    let called = false;
    const request: GuardedRequest = async () => {
      called = true;
      return { status: 200, headers: {}, data: 'should not happen' };
    };

    await expectCode(
      guardedRequest('https://archive.org/download/id/clip.mp4', {
        allowedHosts,
        lookup,
        request,
      }),
      'PRIVATE_ADDRESS',
    );
    expect(called).toBe(false);
  });

  it('pins the IP literal when the URL host is an IP address', async () => {
    let seenPinned: { address: string; family: number } | null = null;
    const request: GuardedRequest = async (_url, pinned) => {
      seenPinned = pinned;
      return { status: 200, headers: {}, data: 'ok' };
    };

    await guardedRequest('https://8.8.8.8/x.mp4', {
      allowedHosts: ['8.8.8.8'],
      lookup: async () => {
        throw new Error('lookup must not run for IP literals');
      },
      request,
    });

    expect(seenPinned).toEqual({ address: '8.8.8.8', family: 4 });
  });
});

describe('SSRF guarded redirects', () => {  it('follows an allowlisted redirect chain and returns the final response', async () => {
    const responses: Record<string, GuardedResponse> = {
      'https://archive.org/download/id/clip.mp4': {
        status: 302,
        headers: { location: 'https://ia800.us.archive.org/download/id/clip.mp4' },
        data: null,
      },
      'https://ia800.us.archive.org/download/id/clip.mp4': {
        status: 200,
        headers: {},
        data: 'video-bytes',
      },
    };
    const request: GuardedRequest = async (url) => responses[url] ?? { status: 404, headers: {}, data: null };

    const response = await guardedRequest('https://archive.org/download/id/clip.mp4', {
      allowedHosts,
      lookup: publicLookup,
      request,
    });

    expect(response.status).toBe(200);
    expect(response.data).toBe('video-bytes');
  });

  it('rejects a redirect to a host outside the allowlist', async () => {
    const request: GuardedRequest = async () => ({
      status: 302,
      headers: { location: 'https://evil.example/steal.mp4' },
      data: null,
    });

    await expectCode(
      guardedRequest('https://archive.org/download/id/clip.mp4', {
        allowedHosts,
        lookup: publicLookup,
        request,
      }),
      'HOST_NOT_ALLOWED',
    );
  });

  it('rejects a redirect to a private IP literal', async () => {
    const request: GuardedRequest = async () => ({
      status: 302,
      headers: { location: 'https://127.0.0.1/internal' },
      data: null,
    });

    await expectCode(
      guardedRequest('https://archive.org/download/id/clip.mp4', {
        allowedHosts,
        lookup: publicLookup,
        request,
      }),
      'HOST_NOT_ALLOWED',
    );
  });

  it('stops after the configured number of redirects', async () => {
    const request: GuardedRequest = async (url) => ({
      status: 302,
      headers: { location: `${url}?hop=1` },
      data: null,
    });

    await expectCode(
      guardedRequest('https://archive.org/download/id/clip.mp4', {
        allowedHosts,
        maxRedirects: 2,
        lookup: publicLookup,
        request,
      }),
      'TOO_MANY_REDIRECTS',
    );
  });

  it('rejects a redirect without a Location header', async () => {
    const request: GuardedRequest = async () => ({ status: 302, headers: {}, data: null });
    await expectCode(
      guardedRequest('https://archive.org/download/id/clip.mp4', {
        allowedHosts,
        lookup: publicLookup,
        request,
      }),
      'REDIRECT_WITHOUT_LOCATION',
    );
  });
});
