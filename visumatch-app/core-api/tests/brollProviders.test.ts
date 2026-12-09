import { describe, it, expect } from 'vitest';
import { evaluateLicense } from '../src/integrations/broll/licensePolicy.js';
import {
  parseWikimediaResponse,
  WikimediaClient,
} from '../src/integrations/broll/wikimediaClient.js';
import {
  InternetArchiveClient,
  sanitizeLuceneQuery,
  parseRuntimeSeconds,
} from '../src/integrations/broll/internetArchiveClient.js';
import { aggregateBrollSources, dedupeAndOrder } from '../src/integrations/broll/aggregator.js';
import { TtlCache } from '../src/integrations/broll/cache.js';
import type { BrollHttpClient } from '../src/integrations/broll/http.js';
import type { NormalizedBrollClip } from '../src/integrations/broll/types.js';

function clip(id: string, provider: NormalizedBrollClip['provider']): NormalizedBrollClip {
  return {
    id,
    external_id: id,
    source: 'external',
    provider,
    title: id,
    thumbnail_url: `https://example.com/${id}.jpg`,
    preview_url: `https://example.com/${id}.mp4`,
    duration: 5,
    width: 1920,
    height: 1080,
    tags: [id],
  };
}

describe('License policy', () => {
  it('allows public domain, CC0, CC BY and CC BY-SA', () => {
    expect(evaluateLicense('Public domain').allowed).toBe(true);
    expect(evaluateLicense('CC0', 'https://creativecommons.org/publicdomain/zero/1.0/').allowed).toBe(true);
    expect(evaluateLicense('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0').allowed).toBe(true);
    const shareAlike = evaluateLicense('CC BY-SA 4.0', 'https://creativecommons.org/licenses/by-sa/4.0');
    expect(shareAlike.allowed).toBe(true);
    expect(shareAlike.shareAlike).toBe(true);
    expect(shareAlike.attributionRequired).toBe(true);
  });

  it('marks attribution for CC BY', () => {
    const license = evaluateLicense('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0');
    expect(license.attributionRequired).toBe(true);
    expect(license.shareAlike).toBe(false);
  });

  it('rejects non-commercial, no-derivatives, all rights reserved and unknown licenses', () => {
    expect(evaluateLicense('CC BY-NC 4.0', 'https://creativecommons.org/licenses/by-nc/4.0').allowed).toBe(false);
    expect(evaluateLicense('CC BY-ND 4.0', 'https://creativecommons.org/licenses/by-nd/4.0').allowed).toBe(false);
    expect(evaluateLicense('CC BY-NC-SA 4.0').allowed).toBe(false);
    expect(evaluateLicense('All rights reserved').allowed).toBe(false);
    expect(evaluateLicense('GFDL').allowed).toBe(false);
    expect(evaluateLicense('').allowed).toBe(false);
  });
});

const wikimediaResponse = {
  query: {
    pages: [
      {
        pageid: 1,
        title: 'File:Jakarta train.webm',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/a/aa/Jakarta_train.webm?utm_source=x',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Jakarta_train.webm',
            thumburl: 'https://thumb.wikimedia.org/wikipedia/commons/a/aa/Jakarta_train.webm.jpg',
            size: 1_000_000,
            width: 1920,
            height: 1080,
            duration: 20,
            mime: 'video/webm',
            extmetadata: {
              LicenseShortName: { value: 'CC BY 4.0' },
              LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0' },
              Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Alice">Alice</a>' },
              ImageDescription: { value: 'A train in Jakarta' },
              AttributionRequired: { value: 'true' },
            },
          },
        ],
      },
      {
        pageid: 2,
        title: 'File:Concert stage.webm',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/b/bb/Concert.webm',
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Concert.webm',
            thumburl: 'https://thumb.wikimedia.org/wikipedia/commons/b/bb/Concert.webm.jpg',
            size: 2_000_000,
            width: 1920,
            height: 1080,
            duration: 30,
            mime: 'video/webm',
            extmetadata: {
              LicenseShortName: { value: 'CC BY-SA 4.0' },
              LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' },
              Artist: { value: 'Bob' },
              ImageDescription: { value: 'A singer on stage' },
              AttributionRequired: { value: 'true' },
            },
          },
        ],
      },
      {
        pageid: 3,
        title: 'File:NonCommercial.webm',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/c/cc/NC.webm',
            size: 1_000_000,
            width: 1920,
            height: 1080,
            duration: 10,
            mime: 'video/webm',
            extmetadata: {
              LicenseShortName: { value: 'CC BY-NC 4.0' },
              LicenseUrl: { value: 'https://creativecommons.org/licenses/by-nc/4.0' },
            },
          },
        ],
      },
      {
        pageid: 4,
        title: 'File:Too big.webm',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/d/dd/Big.webm',
            size: 200 * 1024 * 1024,
            width: 1920,
            height: 1080,
            duration: 10,
            mime: 'video/webm',
            extmetadata: {
              LicenseShortName: { value: 'CC BY 4.0' },
              LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0' },
            },
          },
        ],
      },
      {
        pageid: 5,
        title: 'File:Unknown license.webm',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/e/ee/Unknown.webm',
            size: 1_000_000,
            width: 1920,
            height: 1080,
            duration: 10,
            mime: 'video/webm',
            extmetadata: {},
          },
        ],
      },
      {
        pageid: 6,
        title: 'File:Too long.webm',
        imageinfo: [
          {
            url: 'https://upload.wikimedia.org/wikipedia/commons/f/ff/Long.webm',
            size: 1_000_000,
            width: 1920,
            height: 1080,
            duration: 900,
            mime: 'video/webm',
            extmetadata: {
              LicenseShortName: { value: 'CC BY 4.0' },
              LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0' },
            },
          },
        ],
      },
    ],
  },
};

describe('Wikimedia Commons parsing', () => {
  it('normalizes fields and drops disallowed licenses, oversize and over-duration clips', () => {
    const results = parseWikimediaResponse(wikimediaResponse, {
      maxBytes: 50 * 1024 * 1024,
      maxDurationSec: 300,
      orientation: 'landscape',
    });

    expect(results).toHaveLength(2);
    const first = results[0];
    expect(first.provider).toBe('wikimedia');
    expect(first.title).toBe('Jakarta train');
    expect(first.license_name).toBe('CC BY 4.0');
    expect(first.license_url).toBe('https://creativecommons.org/licenses/by/4.0');
    expect(first.creator).toBe('Alice');
    expect(first.attribution_required).toBe(true);
    expect(first.preview_url).toBe('https://upload.wikimedia.org/wikipedia/commons/a/aa/Jakarta_train.webm');
    expect(first.page_url).toBe('https://commons.wikimedia.org/wiki/File:Jakarta_train.webm');
    expect(first.size_bytes).toBe(1_000_000);
    expect(first.rights_notice).toBeNull();
    expect(first.tags.join(' ').toLowerCase()).toContain('jakarta');

    const second = results[1];
    expect(second.share_alike).toBe(true);
    expect(second.rights_notice).toContain('Lisensi hak cipta tidak menggantikan');
  });

  it('sends a descriptive User-Agent and video search parameters', async () => {
    let captured: { url: string; config?: any } | null = null;
    const http: BrollHttpClient = {
      get: async (url, config) => {
        captured = { url, config };
        return { data: wikimediaResponse };
      },
    };

    const client = new WikimediaClient({
      http,
      cache: new TtlCache(1000),
      maxBytes: 50 * 1024 * 1024,
      maxDurationSec: 300,
    });

    const results = await client.search('jakarta', 1, 5, 'landscape');
    expect(results).toHaveLength(2);
    expect(captured?.url).toContain('commons.wikimedia.org');
    expect(captured?.config?.params?.gsrsearch).toContain('filetype:video');
    expect(captured?.config?.headers?.['User-Agent']).toBeTruthy();
  });
});

const iaSearchResponse = {
  response: {
    docs: [
      {
        identifier: 'pd-item',
        title: 'Old Train Documentary',
        creator: 'Archive Org',
        licenseurl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        mediatype: 'movies',
        subject: ['train', 'documentary'],
        description: 'Historic train footage',
      },
      {
        identifier: 'nc-item',
        title: 'Non commercial clip',
        licenseurl: 'https://creativecommons.org/licenses/by-nc/4.0/',
        mediatype: 'movies',
      },
      {
        identifier: 'no-license',
        title: 'No license item',
        mediatype: 'movies',
      },
      {
        identifier: 'collection-item',
        title: 'A collection',
        licenseurl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        mediatype: 'collection',
      },
    ],
  },
};

function iaHttp(maxBytes = 10 * 1024 * 1024): BrollHttpClient {
  return {
    get: async (url) => {
      if (url.includes('advancedsearch')) {
        return { data: iaSearchResponse };
      }
      if (url.includes('/metadata/pd-item')) {
        return {
          data: {
            metadata: { title: 'Old Train Documentary', runtime: '2:00' },
            files: [
              { name: 'Old Train Documentary.mp4', format: 'MPEG4', size: '5000000', source: 'original' },
              { name: 'Old Train Documentary.ia.mp4', format: 'h.264 IA', size: '3000000', source: 'derivative' },
              { name: 'Old Train Documentary.ogv', format: 'Ogg Video', size: '9000000', source: 'derivative' },
            ],
          },
        };
      }
      throw new Error(`Unexpected metadata request: ${url} (maxBytes=${maxBytes})`);
    },
  };
}

describe('Internet Archive parsing', () => {
  it('keeps only items with an explicit allowed license', async () => {
    const client = new InternetArchiveClient({
      http: iaHttp(),
      cache: new TtlCache(1000),
      metadataCache: new TtlCache(1000),
      maxBytes: 10 * 1024 * 1024,
      maxDurationSec: 300,
    });

    const results = await client.search('train', 1, 10, 'landscape');
    expect(results).toHaveLength(1);
    const clipResult = results[0];
    expect(clipResult.provider).toBe('internet_archive');
    expect(clipResult.license_name).toBe('CC0');
    expect(clipResult.public_domain).toBe(true);
    expect(clipResult.creator).toBe('Archive Org');
    expect(clipResult.duration).toBe(120);
    expect(clipResult.preview_url).toBe(
      'https://archive.org/download/pd-item/Old%20Train%20Documentary.ia.mp4',
    );
    expect(clipResult.page_url).toBe('https://archive.org/details/pd-item');
    expect(clipResult.format).toBe('mp4');
    expect(clipResult.size_bytes).toBe(3_000_000);
  });

  it('skips items whose only video files exceed the size limit', async () => {
    const client = new InternetArchiveClient({
      http: iaHttp(),
      cache: new TtlCache(1000),
      metadataCache: new TtlCache(1000),
      maxBytes: 2 * 1024 * 1024,
      maxDurationSec: 300,
    });

    const results = await client.search('train', 1, 10, 'landscape');
    expect(results).toHaveLength(0);
  });

  it('sanitizes Lucene control characters and parses runtime', () => {
    expect(sanitizeLuceneQuery('train) OR (evil:*')).toBe('train OR evil');
    expect(parseRuntimeSeconds('2:00')).toBe(120);
    expect(parseRuntimeSeconds('1:02:03')).toBe(3723);
    expect(parseRuntimeSeconds('90')).toBe(90);
  });
});

describe('B-Roll aggregator', () => {
  it('orders by source priority and removes duplicates', () => {
    const pixabay = clip('pix_1', 'pixabay');
    const wikimedia = clip('wm_1', 'wikimedia');
    const ia = clip('ia_1', 'internet_archive');
    const ordered = dedupeAndOrder([ia, wikimedia, pixabay, pixabay]);

    expect(ordered.map((entry) => entry.id)).toEqual(['pix_1', 'wm_1', 'ia_1']);
  });

  it('isolates a failing source and reports it as a warning', async () => {
    const outcome = await aggregateBrollSources([
      { name: 'stock', run: async () => [clip('pix_1', 'pixabay')] },
      { name: 'wikimedia', run: async () => [clip('wm_1', 'wikimedia')] },
      {
        name: 'internet_archive',
        run: async () => {
          throw new Error('upstream exploded');
        },
      },
    ]);

    expect(outcome.results.map((entry) => entry.provider)).toEqual(['pixabay', 'wikimedia']);
    expect(outcome.warnings).toContain('SOURCE_FAILED:internet_archive');
    expect(outcome.failedSources).toContain('internet_archive');
  });

  it('maps stock provider failures to the existing warning codes', async () => {
    const notConfigured = await aggregateBrollSources([
      {
        name: 'stock',
        run: async () => {
          throw new Error('EXTERNAL_PROVIDER_NOT_CONFIGURED');
        },
      },
    ]);
    expect(notConfigured.warnings).toContain('EXTERNAL_PROVIDER_NOT_CONFIGURED');

    const failed = await aggregateBrollSources([
      {
        name: 'stock',
        run: async () => {
          throw new Error('Pixabay API key tidak valid');
        },
      },
    ]);
    expect(failed.warnings[0]).toContain('EXTERNAL_SEARCH_FAILED');
    expect(failed.warnings[0]).toContain('Pixabay API key tidak valid');
  });

  it('times out a slow source without failing the whole search', async () => {
    const outcome = await aggregateBrollSources(
      [
        { name: 'wikimedia', run: async () => [clip('wm_1', 'wikimedia')] },
        {
          name: 'internet_archive',
          run: () => new Promise<NormalizedBrollClip[]>(() => undefined),
        },
      ],
      { timeoutMs: 20 },
    );

    expect(outcome.results).toHaveLength(1);
    expect(outcome.warnings).toContain('SOURCE_FAILED:internet_archive');
  });
});
