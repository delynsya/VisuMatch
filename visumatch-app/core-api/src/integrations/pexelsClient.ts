import axios from 'axios';
import { prisma } from '../utils/prisma.js';
import { decrypt } from '../utils/crypto.js';

export type BRollProviderId =
  | 'pexels'
  | 'pixabay'
  | 'wikimedia'
  | 'internet_archive';

export interface BRollSearchResult {
  id: string;
  source: 'external' | 'internal';
  provider: BRollProviderId | null;
  title: string;
  thumbnail_url: string;
  preview_url: string;
  duration: number;
  width: number;
  height: number;
  tags: string[];
}

export interface ExternalSearchProvider {
  search(query: string, page: number, perPage: number, orientation: string): Promise<BRollSearchResult[]>;
}

export class PexelsClient implements ExternalSearchProvider {
  async getActiveApiKey(): Promise<string | null> {
    const configRow = await prisma.aPI_Configurations.findFirst({
      where: {
        provider_name: { equals: 'pexels' },
        is_active: true,
      },
    });

    if (!configRow) return null;
    const isEncryptedFormat = configRow.api_key.includes(':') && configRow.api_key.split(':').length === 3;
    if (isEncryptedFormat) {
      try {
        return decrypt(configRow.api_key);
      } catch {
        throw new Error('API key tidak dapat dibaca, masukkan ulang di panel Admin');
      }
    }
    return configRow.api_key;
  }

  async search(query: string, page = 1, perPage = 12, orientation = 'landscape'): Promise<BRollSearchResult[]> {
    const { results } = await this.searchWithMeta(query, page, perPage, orientation);
    return results;
  }

  /** Search plus `total_results` so callers can paginate and show totals. */
  async searchWithMeta(
    query: string,
    page = 1,
    perPage = 12,
    orientation = 'landscape',
  ): Promise<{ results: BRollSearchResult[]; total: number | null }> {
    const apiKey = await this.getActiveApiKey();
    if (!apiKey) {
      throw new Error('EXTERNAL_PROVIDER_NOT_CONFIGURED');
    }

    const response = await axios.get('https://api.pexels.com/v1/videos/search', {
      headers: {
        Authorization: apiKey,
      },
      params: {
        query,
        page,
        per_page: perPage,
        orientation,
      },
      timeout: 10000,
    });

    const videos = response.data?.videos || [];
    const totalResults = Number(response.data?.total_results);
    const results = videos.map((video: any) => {
      // Find best video file for preview
      const videoFile = video.video_files?.find((f: any) => f.quality === 'sd' || f.quality === 'hd') || video.video_files?.[0];
      return {
        id: `ext_${video.id}`,
        source: 'external',
        provider: 'pexels',
        title: video.url?.split('/').filter(Boolean).pop()?.replace(/-\d+$/, '').replace(/-/g, ' ') || 'Pexels Video',
        thumbnail_url: video.image || '',
        preview_url: videoFile?.link || '',
        duration: video.duration || 0,
        width: video.width || 1920,
        height: video.height || 1080,
        tags: video.tags?.map((t: any) => t.name || t) || [],
      };
    });

    return {
      results,
      total: Number.isFinite(totalResults) ? totalResults : null,
    };
  }
}

export const pexelsClient = new PexelsClient();
