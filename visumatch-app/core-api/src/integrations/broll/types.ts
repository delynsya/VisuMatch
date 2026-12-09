import type { BRollSearchResult } from '../pexelsClient.js';

export type BrollProviderName = 'pixabay' | 'pexels' | 'wikimedia' | 'internet_archive';

export interface NormalizedBrollClip extends BRollSearchResult {
  provider: BrollProviderName;
  external_id: string;
  external_file?: string | null;
  size_bytes?: number | null;
  format?: string | null;
  creator?: string | null;
  page_url?: string | null;
  license_name?: string | null;
  license_url?: string | null;
  attribution_required?: boolean;
  share_alike?: boolean;
  public_domain?: boolean;
  rights_notice?: string | null;
}

export interface BrollProvider {
  readonly name: BrollProviderName;
  search(
    query: string,
    page: number,
    perPage: number,
    orientation: string,
  ): Promise<NormalizedBrollClip[]>;
}

export interface BrollSourceTask {
  name: string;
  run: () => Promise<NormalizedBrollClip[]>;
}

export interface AggregatedBrollSearch {
  results: NormalizedBrollClip[];
  warnings: string[];
  failedSources: string[];
}

export const PROVIDER_PRIORITY: Record<string, number> = {
  pixabay: 0,
  pexels: 1,
  wikimedia: 2,
  internet_archive: 3,
};

export function providerPriority(provider: string | null | undefined): number {
  const key = String(provider || '').toLowerCase();
  return PROVIDER_PRIORITY[key] ?? 99;
}
