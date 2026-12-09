import { describe, it, expect } from 'vitest';
import {
  collectCreditItems,
  collectCreditWarnings,
  escapeHtml,
  formatCreditHtml,
  formatCreditText,
  safeExternalUrl,
  sanitizeExternalText,
} from '../src/services/creditsService.js';

const rows = [
  {
    b_roll_id: 1,
    title: 'Jakarta Train <script>alert(1)</script>',
    creator: 'Alice & Bob',
    license_name: 'CC BY 4.0',
    license_url: 'https://creativecommons.org/licenses/by/4.0',
    source_page_url: 'https://commons.wikimedia.org/wiki/File:Jakarta_train.webm',
    provider: 'wikimedia',
    attribution_required: true,
    share_alike: false,
    public_domain: false,
    search_query: 'jakarta',
  },
  {
    b_roll_id: 2,
    title: 'Public domain clip',
    creator: 'Archive',
    license_name: 'CC0',
    license_url: 'https://creativecommons.org/publicdomain/zero/1.0/',
    source_page_url: 'https://archive.org/details/pd-item',
    provider: 'internet_archive',
    attribution_required: false,
    share_alike: false,
    public_domain: true,
    search_query: 'train',
  },
  {
    b_roll_id: 3,
    title: 'Concert stage',
    creator: 'Carol',
    license_name: 'CC BY-SA 4.0',
    license_url: 'https://creativecommons.org/licenses/by-sa/4.0',
    source_page_url: 'https://commons.wikimedia.org/wiki/File:Concert.webm',
    provider: 'wikimedia',
    attribution_required: true,
    share_alike: true,
    public_domain: false,
    search_query: 'concert',
  },
  {
    b_roll_id: 1,
    title: 'Duplicate row for same clip',
    creator: 'Alice & Bob',
    license_name: 'CC BY 4.0',
    license_url: 'https://creativecommons.org/licenses/by/4.0',
    source_page_url: 'https://commons.wikimedia.org/wiki/File:Jakarta_train.webm',
    provider: 'wikimedia',
    attribution_required: true,
    share_alike: false,
    public_domain: false,
    search_query: 'jakarta',
  },
];

describe('External text sanitization and escaping', () => {
  it('strips tags and control characters from upstream text', () => {
    expect(sanitizeExternalText('Hello <b>world</b>')).toBe('Hello world');
    expect(sanitizeExternalText('line\u0000break\n\ttab')).toBe('line break tab');
    expect(sanitizeExternalText('<script>alert(1)</script>clip')).toBe('alert(1) clip');
  });

  it('truncates long text', () => {
    const result = sanitizeExternalText('a'.repeat(50), 10);
    expect(result.length).toBeLessThanOrEqual(11);
    expect(result.endsWith('…')).toBe(true);
  });

  it('escapes HTML metacharacters', () => {
    expect(escapeHtml('<a href="x">&\'</a>')).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;',
    );
  });

  it('allows only http/https URLs', () => {
    expect(safeExternalUrl('https://commons.wikimedia.org/wiki/File:X')).toBe(
      'https://commons.wikimedia.org/wiki/File:X',
    );
    expect(safeExternalUrl('http://archive.org/details/x')).toBe('http://archive.org/details/x');
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,<script>')).toBeNull();
    expect(safeExternalUrl('')).toBeNull();
  });
});

describe('Credit text generation', () => {
  it('lists only clips that require attribution and dedupes shared clips', () => {
    const items = collectCreditItems(rows);
    expect(items.map((item) => item.b_roll_id)).toEqual([1, 3]);
    expect(items.find((item) => item.b_roll_id === 2)).toBeUndefined();
  });

  it('formats readable credit text with creator, license and source URL', () => {
    const items = collectCreditItems(rows);
    const text = formatCreditText('Proyek Uji', items);

    expect(text).toContain('Kredit B-Roll — Proyek Uji');
    expect(text).toContain('1. Jakarta Train alert(1)');
    expect(text).toContain('Pembuat: Alice & Bob');
    expect(text).toContain('Lisensi: CC BY 4.0 (https://creativecommons.org/licenses/by/4.0)');
    expect(text).toContain('Sumber: https://commons.wikimedia.org/wiki/File:Jakarta_train.webm');
    expect(text).toContain('Dari: Wikimedia Commons');
    expect(text).toContain('share alike');
    // Raw tags must never leak into the plain-text credits.
    expect(text).not.toContain('<script>');
  });

  it('returns a friendly message when no attribution is needed', () => {
    const text = formatCreditText('Proyek Uji', []);
    expect(text).toContain('Tidak ada klip yang memerlukan atribusi.');
  });

  it('escapes every untrusted field in the HTML credits', () => {
    const items = collectCreditItems(rows);
    const html = formatCreditHtml('Proyek <b>Uji</b>', items);

    expect(html).toContain('Proyek Uji');
    expect(html).not.toContain('<script>');
    expect(html).toContain('Alice &amp; Bob');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it('summarizes attribution and share-alike warnings', () => {
    const warnings = collectCreditWarnings(collectCreditItems(rows));
    expect(warnings.attribution_required).toBe(true);
    expect(warnings.share_alike).toBe(true);
    expect(warnings.count).toBe(2);
  });
});
