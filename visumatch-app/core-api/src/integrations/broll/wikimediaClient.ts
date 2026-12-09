import { config } from '../../config/env.js';
import { brollHttp, BrollHttpClient } from './http.js';
import { TtlCache, buildCacheKey } from './cache.js';
import { evaluateLicense } from './licensePolicy.js';
import {
  buildRightsNotice,
  buildTags,
  cleanUrl,
  clampInt,
  sanitizeSearchTerm,
  stripHtml,
  truncate,
} from './text.js';
import type { BrollProvider, NormalizedBrollClip } from './types.js';

const COMMONS_ENDPOINT = 'https://commons.wikimedia.org/w/api.php';

const EXT_METADATA_FIELDS = [
  'LicenseShortName',
  'LicenseUrl',
  'Artist',
  'Credit',
  'AttributionRequired',
  'UsageTerms',
  'ImageDescription',
].join('|');

interface ExtMetadataValue {
  value?: unknown;
}

interface WikimediaImageInfo {
  url?: string;
  descriptionurl?: string;
  thumburl?: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number | string;
  mime?: string;
  extmetadata?: Record<string, ExtMetadataValue>;
}

interface WikimediaPage {
  pageid?: number;
  title?: string;
  imageinfo?: WikimediaImageInfo[];
}

interface WikimediaResponse {
  query?: {
    pages?: WikimediaPage[] | Record<string, WikimediaPage>;
  };
}

export interface WikimediaClientOptions {
  http?: BrollHttpClient;
  cache?: TtlCache<NormalizedBrollClip[]>;
  maxBytes?: number;
  maxDurationSec?: number;
}

function extValue(info: WikimediaImageInfo, key: string): string {
  const raw = info.extmetadata?.[key]?.value;
  return stripHtml(raw);
}

function titleFromPage(title: string): string {
  return String(title || '')
    .replace(/^File:/i, '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
}

function normalizePages(
  pages: WikimediaPage[] | Record<string, WikimediaPage> | undefined,
): WikimediaPage[] {
  if (!pages) return [];
  if (Array.isArray(pages)) return pages;
  return Object.values(pages);
}

function matchesOrientation(width: number, height: number, orientation: string): boolean {
  if (!width || !height) return true;
  if (orientation === 'any') return true;
  if (orientation === 'portrait') return height > width;
  if (orientation === 'square') {
    const ratio = width / height;
    return ratio >= 0.9 && ratio <= 1.1;
  }
  return width >= height;
}

/**
 * Pure parser for a Commons `query` response. Exposed for unit tests.
 */
export function parseWikimediaResponse(
  data: WikimediaResponse,
  options: { maxBytes?: number; maxDurationSec?: number; orientation?: string } = {},
): NormalizedBrollClip[] {
  const maxBytes = options.maxBytes ?? config.brollMaxDownloadBytes;
  const maxDurationSec = options.maxDurationSec ?? config.brollMaxDurationSec;
  const orientation = options.orientation || 'landscape';
  const results: NormalizedBrollClip[] = [];

  for (const page of normalizePages(data.query?.pages)) {
    const info = page.imageinfo?.[0];
    if (!info) continue;
    if (!String(info.mime || '').toLowerCase().startsWith('video/')) continue;

    const previewUrl = cleanUrl(info.url);
    if (!previewUrl) continue;

    const license = evaluateLicense(extValue(info, 'LicenseShortName'), extValue(info, 'LicenseUrl'));
    if (!license.allowed) continue;

    const sizeBytes = Number(info.size) || 0;
    if (maxBytes > 0 && sizeBytes > maxBytes) continue;

    const duration = Number(info.duration) || 0;
    if (maxDurationSec > 0 && duration > maxDurationSec) continue;

    const width = Number(info.width) || 0;
    const height = Number(info.height) || 0;
    if (!matchesOrientation(width, height, orientation)) continue;

    const title = titleFromPage(String(page.title || ''));
    const description = extValue(info, 'ImageDescription');
    const creator = truncate(extValue(info, 'Artist') || extValue(info, 'Credit'), 200);
    const pageUrl = cleanUrl(info.descriptionurl) || null;
    const attributionRequired =
      license.attributionRequired || extValue(info, 'AttributionRequired').toLowerCase() === 'true';

    results.push({
      id: `wm_${page.pageid ?? title}`,
      external_id: String(page.pageid ?? title),
      external_file: String(page.title || ''),
      source: 'external',
      provider: 'wikimedia',
      title: title || 'Wikimedia Commons video',
      thumbnail_url: cleanUrl(info.thumburl),
      preview_url: previewUrl,
      duration,
      width,
      height,
      size_bytes: sizeBytes || null,
      format: String(info.mime || '').split('/')[1] || null,
      creator: creator || null,
      page_url: pageUrl,
      license_name: license.name,
      license_url: license.url,
      attribution_required: attributionRequired,
      share_alike: license.shareAlike,
      public_domain: license.publicDomain,
      rights_notice: buildRightsNotice(title, description),
      tags: buildTags(title, description),
    });
  }

  return results;
}

export class WikimediaClient implements BrollProvider {
  readonly name = 'wikimedia' as const;

  private readonly http: BrollHttpClient;
  private readonly cache: TtlCache<NormalizedBrollClip[]>;
  private readonly maxBytes: number;
  private readonly maxDurationSec: number;

  constructor(options: WikimediaClientOptions = {}) {
    this.http = options.http ?? brollHttp;
    this.cache =
      options.cache ?? new TtlCache<NormalizedBrollClip[]>(config.brollCacheTtlSec * 1000, 300);
    this.maxBytes = options.maxBytes ?? config.brollMaxDownloadBytes;
    this.maxDurationSec = options.maxDurationSec ?? config.brollMaxDurationSec;
  }

  async search(
    query: string,
    page = 1,
    perPage = 12,
    orientation = 'landscape',
  ): Promise<NormalizedBrollClip[]> {
    const trimmed = sanitizeSearchTerm(query, 100);
    if (!trimmed) return [];

    const limit = clampInt(perPage, 3, 20, 12);
    const safePage = clampInt(page, 1, 50, 1);
    const cacheKey = buildCacheKey('wikimedia', trimmed, safePage, limit, orientation);
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const params: Record<string, unknown> = {
      action: 'query',
      format: 'json',
      formatversion: '2',
      generator: 'search',
      gsrsearch: `${trimmed} filetype:video`,
      gsrnamespace: 6,
      gsrlimit: limit,
      prop: 'imageinfo',
      iiprop: 'url|size|mime|extmetadata',
      iiurlwidth: 320,
      iiextmetadatafilter: EXT_METADATA_FIELDS,
      iiextmetadatalanguage: 'en',
    };
    if (safePage > 1) params.gsroffset = (safePage - 1) * limit;

    const response = await this.http.get(COMMONS_ENDPOINT, {
      params,
      headers: { 'User-Agent': config.brollUserAgent },
    });

    const results = parseWikimediaResponse(response.data as WikimediaResponse, {
      maxBytes: this.maxBytes,
      maxDurationSec: this.maxDurationSec,
      orientation,
    });

    this.cache.set(cacheKey, results);
    return results;
  }

  /**
   * Re-resolve a file chosen from search results. The client never trusts the
   * URL sent by the browser: the title is queried again and the license is
   * re-evaluated before any download happens.
   */
  async resolveByTitle(title: string): Promise<NormalizedBrollClip | null> {
    const normalized = String(title || '').trim();
    if (!normalized) return null;

    const response = await this.http.get(COMMONS_ENDPOINT, {
      params: {
        action: 'query',
        format: 'json',
        formatversion: '2',
        titles: normalized,
        prop: 'imageinfo',
        iiprop: 'url|size|mime|extmetadata',
        iiurlwidth: 320,
        iiextmetadatafilter: EXT_METADATA_FIELDS,
        iiextmetadatalanguage: 'en',
      },
      headers: { 'User-Agent': config.brollUserAgent },
    });

    const results = parseWikimediaResponse(response.data as WikimediaResponse, {
      maxBytes: this.maxBytes,
      maxDurationSec: this.maxDurationSec,
      orientation: 'any',
    });
    return results[0] ?? null;
  }
}

export const wikimediaClient = new WikimediaClient();
