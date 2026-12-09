export interface LicenseEvaluation {
  allowed: boolean;
  name: string;
  url: string | null;
  attributionRequired: boolean;
  shareAlike: boolean;
  publicDomain: boolean;
}

const REJECT_PATTERNS: RegExp[] = [
  /non[- ]?commercial/,
  /by[- ]?nc/,
  /\bnc\b/,
  /by[- ]?nd/,
  /\bnd\b/,
  /no[- ]?deriv/,
  /all rights reserved/,
  /\bgfdl\b/,
  /fair use/,
];

const PUBLIC_DOMAIN_PATTERNS: RegExp[] = [
  /public domain/,
  /publicdomain/,
  /\/mark\//,
  /\bcc0\b/,
  /\/zero\//,
  /\bpd\b/,
  /\bpd-/,
  /pd-self/,
  /pd-old/,
  /pd-art/,
  /pd-us/,
];

const SHARE_ALIKE_PATTERNS: RegExp[] = [
  /by[- ]?sa/,
  /share[- ]?alike/,
  /\/by-sa\//,
];

const ATTRIBUTION_PATTERNS: RegExp[] = [
  /cc[- ]?by/,
  /\/by\//,
  /attribution/,
  /creative commons/,
];

function deriveName(rawName: string, rawUrl: string): string {
  const name = String(rawName || '').trim();
  if (name) return name;
  const url = String(rawUrl || '').toLowerCase();
  if (/\/zero\//.test(url)) return 'CC0';
  if (/\/mark\//.test(url) || /publicdomain/.test(url)) return 'Domain publik';
  if (/\/by-sa\//.test(url)) return 'CC BY-SA';
  if (/\/by\//.test(url)) return 'CC BY';
  return '';
}

/**
 * Only public domain / CC0, CC BY and CC BY-SA are accepted. Anything with a
 * non-commercial or no-derivatives clause, "all rights reserved", unknown or
 * missing license information is rejected.
 */
export function evaluateLicense(rawName: string, rawUrl?: string | null): LicenseEvaluation {
  const name = String(rawName || '').trim();
  const url = rawUrl ? String(rawUrl).trim() : '';
  const haystack = `${name} ${url}`.toLowerCase();
  const displayName = deriveName(name, url);

  const base: LicenseEvaluation = {
    allowed: false,
    name: displayName,
    url: url || null,
    attributionRequired: false,
    shareAlike: false,
    publicDomain: false,
  };

  if (!haystack.trim()) return base;

  if (REJECT_PATTERNS.some((pattern) => pattern.test(haystack))) {
    return base;
  }

  if (PUBLIC_DOMAIN_PATTERNS.some((pattern) => pattern.test(haystack))) {
    return {
      ...base,
      allowed: true,
      name: displayName || 'Domain publik',
      publicDomain: true,
    };
  }

  if (SHARE_ALIKE_PATTERNS.some((pattern) => pattern.test(haystack))) {
    return {
      ...base,
      allowed: true,
      name: displayName || 'CC BY-SA',
      attributionRequired: true,
      shareAlike: true,
    };
  }

  if (ATTRIBUTION_PATTERNS.some((pattern) => pattern.test(haystack))) {
    return {
      ...base,
      allowed: true,
      name: displayName || 'CC BY',
      attributionRequired: true,
    };
  }

  return base;
}

export function isAllowedLicense(rawName: string, rawUrl?: string | null): boolean {
  return evaluateLicense(rawName, rawUrl).allowed;
}
