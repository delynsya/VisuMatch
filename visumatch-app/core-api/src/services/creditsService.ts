export interface CreditSourceRow {
  b_roll_id: number;
  title?: string | null;
  creator?: string | null;
  license_name?: string | null;
  license_url?: string | null;
  source_page_url?: string | null;
  provider?: string | null;
  attribution_required?: boolean | null;
  share_alike?: boolean | null;
  public_domain?: boolean | null;
  search_query?: string | null;
}

export interface CreditItem {
  b_roll_id: number;
  title: string;
  creator: string;
  license_name: string;
  license_url: string | null;
  source_page_url: string | null;
  provider: string;
  share_alike: boolean;
}

export interface CreditWarnings {
  attribution_required: boolean;
  share_alike: boolean;
  count: number;
}

const PROVIDER_LABELS: Record<string, string> = {
  wikimedia: 'Wikimedia Commons',
  internet_archive: 'Internet Archive',
  pixabay: 'Pixabay',
  pexels: 'Pexels',
};

/**
 * Strip tags, control characters and collapse whitespace. Values coming from
 * upstream APIs are untrusted and must never be rendered as raw HTML.
 */
export function sanitizeExternalText(value: unknown, maxLength = 300): string {
  const text = String(value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength).trim()}…` : text;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Only http/https URLs may be emitted into links or credit text. */
export function safeExternalUrl(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function providerLabel(provider: string | null | undefined): string {
  const key = String(provider || '').toLowerCase();
  return PROVIDER_LABELS[key] || (key ? key : 'Sumber eksternal');
}

/**
 * Only clips that require attribution (CC BY / CC BY-SA) are listed. Public
 * domain / CC0 clips do not need a credit line.
 */
export function collectCreditItems(rows: CreditSourceRow[]): CreditItem[] {
  const seen = new Set<number>();
  const items: CreditItem[] = [];

  for (const row of rows || []) {
    if (!row || seen.has(row.b_roll_id)) continue;
    const shareAlike = Boolean(row.share_alike);
    const attribution = Boolean(row.attribution_required) || shareAlike;
    if (!attribution || row.public_domain) continue;

    seen.add(row.b_roll_id);
    items.push({
      b_roll_id: row.b_roll_id,
      title: sanitizeExternalText(row.title || row.search_query, 200) || 'Klip B-Roll',
      creator: sanitizeExternalText(row.creator, 200) || 'Tidak diketahui',
      license_name: sanitizeExternalText(row.license_name, 100) || 'Lisensi tidak diketahui',
      license_url: safeExternalUrl(row.license_url),
      source_page_url: safeExternalUrl(row.source_page_url),
      provider: providerLabel(row.provider),
      share_alike: shareAlike,
    });
  }

  return items;
}

export function collectCreditWarnings(items: CreditItem[]): CreditWarnings {
  return {
    attribution_required: items.length > 0,
    share_alike: items.some((item) => item.share_alike),
    count: items.length,
  };
}

export function formatCreditText(projectName: string, items: CreditItem[]): string {
  const lines: string[] = [];
  const name = sanitizeExternalText(projectName, 120) || 'Proyek VisuMatch';
  lines.push(`Kredit B-Roll — ${name}`);
  lines.push('');

  if (items.length === 0) {
    lines.push('Tidak ada klip yang memerlukan atribusi.');
    return lines.join('\n');
  }

  items.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.title}`);
    lines.push(`   Pembuat: ${item.creator}`);
    const licenseLine = item.license_url
      ? `${item.license_name} (${item.license_url})`
      : item.license_name;
    lines.push(`   Lisensi: ${licenseLine}`);
    if (item.source_page_url) lines.push(`   Sumber: ${item.source_page_url}`);
    lines.push(`   Dari: ${item.provider}`);
    lines.push('');
  });

  if (items.some((item) => item.share_alike)) {
    lines.push(
      'Peringatan: salah satu klip berlisensi CC BY-SA. Aturan "share alike" dapat memengaruhi lisensi karya turunan.',
    );
  }

  return lines.join('\n').trimEnd();
}

export function formatCreditHtml(projectName: string, items: CreditItem[]): string {
  const name = escapeHtml(sanitizeExternalText(projectName, 120) || 'Proyek VisuMatch');
  if (items.length === 0) {
    return `<p>Kredit B-Roll — ${name}</p><p>Tidak ada klip yang memerlukan atribusi.</p>`;
  }

  const entries = items
    .map((item) => {
      const license = item.license_url
        ? `<a href="${escapeHtml(item.license_url)}" rel="noopener noreferrer" target="_blank">${escapeHtml(
            item.license_name,
          )}</a>`
        : escapeHtml(item.license_name);
      const source = item.source_page_url
        ? `<a href="${escapeHtml(item.source_page_url)}" rel="noopener noreferrer" target="_blank">${escapeHtml(
            item.source_page_url,
          )}</a>`
        : '—';
      return (
        `<li><strong>${escapeHtml(item.title)}</strong><br>` +
        `Pembuat: ${escapeHtml(item.creator)}<br>` +
        `Lisensi: ${license}<br>` +
        `Sumber: ${source}<br>` +
        `Dari: ${escapeHtml(item.provider)}</li>`
      );
    })
    .join('');

  const shareAlike = items.some((item) => item.share_alike)
    ? '<p><strong>Peringatan:</strong> salah satu klip berlisensi CC BY-SA. Aturan "share alike" dapat memengaruhi lisensi karya turunan.</p>'
    : '';

  return `<div><p>Kredit B-Roll — ${name}</p><ol>${entries}</ol>${shareAlike}</div>`;
}
