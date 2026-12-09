import { config } from '../../config/env.js';
import { brollHttp, BrollHttpClient } from './http.js';
import { TtlCache, buildCacheKey } from './cache.js';
import { evaluateLicense } from './licensePolicy.js';
import {
  buildRightsNotice,
  buildTags,
  clampInt,
  firstString,
  normalizeArray,
  stripHtml,
  truncate,
} from './text.js';
import type { BrollProvider, NormalizedBrollClip } from './types.js';

const SEARCH_ENDPOINT = 'https://archive.org/advancedsearch.php';
const METADATA_ENDPOINT = 'https://archive.org/metadata';
const THUMBNAIL_ENDPOINT = 'https://archive.org/services/img';
const DOWNLOAD_ENDPOINT = 'https://archive.org/download';
const DETAILS_ENDPOINT = 'https://archive.org/details';

const SEARCH_FIELDS = ['identifier', 'title', 'creator', 'licenseurl', 'mediatype', 'subject', 'description'];
const VIDEO_EXTENSION = /\.(mp4|m4v|webm|ogv|ogg)$/i;
const EXCLUDED_FILE = /(^|\/)(__ia_thumb|.*_files\.xml|.*\.torrent|.*\.sqlite|.*\.zip)$/i;

export interface IaSearchDoc {
  identifier?: string;
  title?: unknown;
  creator?: unknown;
  licenseurl?: string;
  mediatype?: string;
  subject?: unknown;
  description?: unknown;
}

interface IaSearchResponse {
  response?: {
    docs?: IaSearchDoc[];
    numFound?: number;
  };
}

export interface IaFile {
  name?: string;
  format?: string;
  size?: string | number;
  source?: string;
  length?: string | number;
  width?: string | number;
  height?: string | number;
}

export interface IaMetadata {
  metadata?: {
    identifier?: string;
    title?: unknown;
    creator?: unknown;
    licenseurl?: string;
    subject?: unknown;
    description?: unknown;
    mediatype?: string;
    runtime?: string;
  };
  files?: IaFile[];
}

export interface InternetArchiveClientOptions {
  http?: BrollHttpClient;
  cache?: TtlCache<NormalizedBrollClip[]>;
  metadataCache?: TtlCache<IaMetadata | null>;
  maxBytes?: number;
  maxDurationSec?: number;
  metadataConcurrency?: number;
}

/**
 * Strip Lucene control characters so user input cannot change the query shape.
 */
export function sanitizeLuceneQuery(query: string): string {
  return String(query || '')
    .replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

export function parseRuntimeSeconds(value: unknown): number {
  if (value == null) return 0;
  const raw = String(value).trim();
  if (!raw) return 0;
  if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw);
  const parts = raw.split(':').map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function fileExtension(name: string): string {
  const match = String(name || '').match(/\.([a-z0-9]{2,5})$/i);
  return match ? match[1].toLowerCase() : '';
}

function fileScore(file: IaFile): number {
  const ext = fileExtension(String(file.name || ''));
  const format = String(file.format || '').toLowerCase();
  let score = 0;
  if (ext === 'mp4' || ext === 'm4v') score += 4;
  else if (ext === 'webm') score += 3;
  else if (ext === 'ogv' || ext === 'ogg') score += 2;
  else return -1;

  if (format.includes('h.264') || format.includes('mpeg4') || format.includes('mp4')) score += 1;
  if (String(file.source || '').toLowerCase() === 'derivative') score += 2;
  return score;
}

function pickVideoFile(files: IaFile[], maxBytes: number): IaFile | null {
  const candidates = (files || [])
    .filter((file) => {
      const name = String(file.name || '');
      if (!name || !VIDEO_EXTENSION.test(name) || EXCLUDED_FILE.test(name)) return false;
      const size = Number(file.size);
      if (maxBytes > 0 && Number.isFinite(size) && size > maxBytes) return false;
      return fileScore(file) >= 0;
    })
    .sort((a, b) => {
      const scoreDiff = fileScore(b) - fileScore(a);
      if (scoreDiff !== 0) return scoreDiff;
      return (Number(a.size) || 0) - (Number(b.size) || 0);
    });

  return candidates[0] || null;
}

function encodePath(name: string): string {
  return String(name)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function pickPreferredFile(files: IaFile[], preferredFile: string | null | undefined, maxBytes: number): IaFile | null {
  const preferred = String(preferredFile || '').trim();
  if (preferred) {
    const match = (files || []).find((file) => String(file.name || '') === preferred);
    if (match && VIDEO_EXTENSION.test(String(match.name || '')) && fileScore(match) >= 0) {
      const size = Number(match.size);
      if (!(maxBytes > 0 && Number.isFinite(size) && size > maxBytes)) {
        return match;
      }
    }
  }
  return pickVideoFile(files, maxBytes);
}

function parseItem(
  identifier: string,
  doc: IaSearchDoc,
  metadata: IaMetadata | null,
  options: { maxBytes: number; maxDurationSec: number; preferredFile?: string | null },
): NormalizedBrollClip | null {
  const meta = metadata?.metadata || {};
  const licenseUrl = String(doc.licenseurl || meta.licenseurl || '').trim();
  const license = evaluateLicense('', licenseUrl);
  if (!license.allowed) return null;

  const file = pickPreferredFile(metadata?.files || [], options.preferredFile, options.maxBytes);
  if (!file) return null;

  const title = stripHtml(doc.title || meta.title) || 'Internet Archive video';
  const description = stripHtml(doc.description || meta.description);
  const creator = truncate(firstString(doc.creator) || firstString(meta.creator), 200);
  const sizeBytes = Number(file.size) || 0;
  const duration = Number(file.length) || parseRuntimeSeconds(meta.runtime) || 0;

  if (options.maxDurationSec > 0 && duration > options.maxDurationSec) return null;

  const fileName = String(file.name || '');
  const previewUrl = `${DOWNLOAD_ENDPOINT}/${encodeURIComponent(identifier)}/${encodePath(fileName)}`;

  return {
    id: `ia_${identifier}`,
    external_id: identifier,
    external_file: fileName,
    source: 'external',
    provider: 'internet_archive',
    title,
    thumbnail_url: `${THUMBNAIL_ENDPOINT}/${encodeURIComponent(identifier)}`,
    preview_url: previewUrl,
    duration,
    width: Number(file.width) || 0,
    height: Number(file.height) || 0,
    size_bytes: sizeBytes || null,
    format: fileExtension(fileName) || null,
    creator: creator || null,
    page_url: `${DETAILS_ENDPOINT}/${encodeURIComponent(identifier)}`,
    license_name: license.name,
    license_url: license.url,
    attribution_required: license.attributionRequired,
    share_alike: license.shareAlike,
    public_domain: license.publicDomain,
    rights_notice: buildRightsNotice(title, description, ...normalizeArray(doc.subject)),
    tags: buildTags(title, description, ...normalizeArray(doc.subject)),
  };
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export class InternetArchiveClient implements BrollProvider {
  readonly name = 'internet_archive' as const;

  private readonly http: BrollHttpClient;
  private readonly cache: TtlCache<NormalizedBrollClip[]>;
  private readonly metadataCache: TtlCache<IaMetadata | null>;
  private readonly maxBytes: number;
  private readonly maxDurationSec: number;
  private readonly metadataConcurrency: number;

  constructor(options: InternetArchiveClientOptions = {}) {
    this.http = options.http ?? brollHttp;
    this.cache =
      options.cache ?? new TtlCache<NormalizedBrollClip[]>(config.brollCacheTtlSec * 1000, 300);
    this.metadataCache =
      options.metadataCache ?? new TtlCache<IaMetadata | null>(config.brollCacheTtlSec * 1000, 500);
    this.maxBytes = options.maxBytes ?? config.brollMaxDownloadBytes;
    this.maxDurationSec = options.maxDurationSec ?? config.brollMaxDurationSec;
    this.metadataConcurrency = options.metadataConcurrency ?? 2;
  }

  private async fetchMetadata(identifier: string): Promise<IaMetadata | null> {
    const cached = this.metadataCache.get(identifier);
    if (cached !== undefined) return cached;

    try {
      const response = await this.http.get(`${METADATA_ENDPOINT}/${encodeURIComponent(identifier)}`, {
        headers: { 'User-Agent': config.brollUserAgent },
      });
      const data = (response.data || null) as IaMetadata | null;
      this.metadataCache.set(identifier, data);
      return data;
    } catch {
      this.metadataCache.set(identifier, null);
      return null;
    }
  }

  async search(
    query: string,
    page = 1,
    perPage = 12,
    orientation = 'landscape',
  ): Promise<NormalizedBrollClip[]> {
    const sanitized = sanitizeLuceneQuery(query);
    if (!sanitized) return [];

    const limit = clampInt(perPage, 3, 20, 12);
    const safePage = clampInt(page, 1, 50, 1);
    const cacheKey = buildCacheKey('ia', sanitized, safePage, limit, orientation);
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const response = await this.http.get(SEARCH_ENDPOINT, {
      params: {
        q: `mediatype:movies AND (${sanitized})`,
        fl: SEARCH_FIELDS,
        rows: limit,
        page: safePage,
        output: 'json',
      },
      headers: { 'User-Agent': config.brollUserAgent },
    });

    const docs = ((response.data as IaSearchResponse)?.response?.docs || []).filter((doc) => {
      if (!doc.identifier) return false;
      if (doc.mediatype && doc.mediatype !== 'movies') return false;
      return evaluateLicense('', String(doc.licenseurl || '')).allowed;
    });

    const maxItems = Math.min(docs.length, 10);
    const selected = docs.slice(0, maxItems);

    const results = await mapWithConcurrency(selected, this.metadataConcurrency, async (doc) => {
      const identifier = String(doc.identifier);
      const metadata = await this.fetchMetadata(identifier);
      return parseItem(identifier, doc, metadata, {
        maxBytes: this.maxBytes,
        maxDurationSec: this.maxDurationSec,
      });
    });

    const clips = results.filter((clip): clip is NormalizedBrollClip => Boolean(clip));
    this.cache.set(cacheKey, clips);
    return clips;
  }

  /**
   * Re-resolve an item chosen from search results. The item metadata is
   * fetched again and the license is re-checked, so the browser-supplied
   * download URL is never trusted.
   */
  async resolveByIdentifier(
    identifier: string,
    preferredFile?: string | null,
  ): Promise<NormalizedBrollClip | null> {
    const id = String(identifier || '').trim();
    if (!id) return null;

    const metadata = await this.fetchMetadata(id);
    if (!metadata) return null;

    const meta = metadata.metadata || {};
    const doc: IaSearchDoc = {
      identifier: id,
      title: meta.title,
      creator: meta.creator,
      licenseurl: meta.licenseurl,
      mediatype: meta.mediatype || 'movies',
      subject: meta.subject,
      description: meta.description,
    };
    if (doc.mediatype !== 'movies') return null;

    return parseItem(id, doc, metadata, {
      maxBytes: this.maxBytes,
      maxDurationSec: this.maxDurationSec,
      preferredFile,
    });
  }
}

export const internetArchiveClient = new InternetArchiveClient();
