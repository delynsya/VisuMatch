import { prisma } from '../utils/prisma.js';
import { pexelsClient, ExternalSearchProvider, BRollSearchResult } from './pexelsClient.js';
import { pixabayClient } from './pixabayClient.js';
import { debugLog } from '../utils/debugLog.js';

export type ActiveStockProvider = 'pexels' | 'pixabay';

async function loadActiveStockProviders(): Promise<ActiveStockProvider[]> {
  const activeConfigs = await prisma.aPI_Configurations.findMany({
    where: {
      provider_name: { in: ['pexels', 'pixabay'] },
      is_active: true,
    },
  });

  const names = new Set(activeConfigs.map((config) => config.provider_name.toLowerCase()));
  const providers: ActiveStockProvider[] = [];
  if (names.has('pexels')) providers.push('pexels');
  if (names.has('pixabay')) providers.push('pixabay');
  return providers;
}

export class DynamicExternalSearchProvider implements ExternalSearchProvider {
  constructor(
    public pexels: ExternalSearchProvider = pexelsClient,
    public pixabay: ExternalSearchProvider = pixabayClient,
    private getActiveProviders: () => Promise<ActiveStockProvider[]> = loadActiveStockProviders,
  ) {}

  async search(query: string, page = 1, perPage = 12, orientation = 'landscape'): Promise<BRollSearchResult[]> {
    const activeProviders = await this.getActiveProviders();
    if (activeProviders.length === 0) {
      throw new Error('EXTERNAL_PROVIDER_NOT_CONFIGURED');
    }

    const clients: Array<{ name: ActiveStockProvider; client: ExternalSearchProvider }> =
      activeProviders.map((name) => ({
        name,
        client: name === 'pexels' ? this.pexels : this.pixabay,
      }));

    // Query every active stock source in isolation and merge the results. The
    // previous "Pexels first, Pixabay only as a fallback" behaviour silently
    // dropped relevant Pixabay clips whenever Pexels returned any hit, even
    // when those Pexels hits were irrelevant and later filtered out.
    const settled = await Promise.allSettled(
      clients.map(({ client }) => client.search(query, page, perPage, orientation)),
    );

    const results: BRollSearchResult[] = [];
    const failures: string[] = [];
    let firstError: unknown = null;

    settled.forEach((outcome, index) => {
      const name = clients[index].name;
      if (outcome.status === 'fulfilled') {
        results.push(...(outcome.value || []));
        return;
      }
      firstError = firstError ?? outcome.reason;
      failures.push(name);
      debugLog('stock', 'provider request failed', {
        provider: name,
        query,
        error: (outcome.reason as any)?.message || String(outcome.reason),
      });
    });

    // If every provider failed, surface the failure so the aggregator can add
    // a warning. A single failing provider must not hide the other's results.
    if (results.length === 0 && failures.length === clients.length) {
      throw firstError instanceof Error ? firstError : new Error('EXTERNAL_SEARCH_FAILED');
    }

    return results;
  }
}

export const dynamicExternalSearchProvider = new DynamicExternalSearchProvider();
