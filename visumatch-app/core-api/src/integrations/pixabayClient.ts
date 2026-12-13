import axios from 'axios';
import { prisma } from '../utils/prisma.js';
import { decrypt } from '../utils/crypto.js';
import { ExternalSearchProvider, BRollSearchResult } from './pexelsClient.js';
import { AppError } from '../utils/errors.js';
import { debugLog } from '../utils/debugLog.js';

export class PixabayClient implements ExternalSearchProvider {
  async getActiveApiKey(): Promise<string | null> {
    const configRow = await prisma.aPI_Configurations.findFirst({
      where: {
        provider_name: { equals: 'pixabay' },
        is_active: true,
      },
    });

    if (!configRow) return null;
    
    // Check if ciphertext appears to be encrypted (iv:tag:data)
    const isEncryptedFormat = configRow.api_key.includes(':') && configRow.api_key.split(':').length === 3;
    if (isEncryptedFormat) {
      try {
        return decrypt(configRow.api_key);
      } catch (err) {
        throw new AppError(400, 'INVALID_API_KEY_DECRYPTION', 'API key tidak dapat dibaca, masukkan ulang di panel Admin');
      }
    }

    // If not stored in iv:tag:data format, return directly (e.g. plaintext in test/mock)
    return configRow.api_key;
  }

  async search(query: string, page = 1, perPage = 12, orientation = 'landscape'): Promise<BRollSearchResult[]> {
    const { results } = await this.searchWithMeta(query, page, perPage, orientation);
    return results;
  }

  /**
   * Search plus total-hit metadata. Pixabay caps accessible results at 500 per
   * query (totalHits), so callers can show "of N" and detect the API limit.
   */
  async searchWithMeta(
    query: string,
    page = 1,
    perPage = 12,
    orientation = 'landscape',
  ): Promise<{ results: BRollSearchResult[]; total: number | null; capped: boolean }> {
    const trimmedQuery = (query || '').trim().slice(0, 100);
    if (!trimmedQuery) {
      return { results: [], total: 0, capped: false };
    }

    const validatedPage = Math.max(1, Math.floor(Number(page) || 1));
    const validatedPerPage = Math.min(200, Math.max(3, Math.floor(Number(perPage) || 12)));

    const apiKey = await this.getActiveApiKey();
    if (!apiKey) {
      throw new Error('EXTERNAL_PROVIDER_NOT_CONFIGURED');
    }

    try {
      debugLog('pixabay', 'sending request', {
        q: trimmedQuery,
        page: validatedPage,
        per_page: validatedPerPage,
      });

      const response = await axios.get('https://pixabay.com/api/videos/', {
        params: {
          key: apiKey,
          q: trimmedQuery,
          page: validatedPage,
          per_page: validatedPerPage,
          safesearch: 'true',
        },
        timeout: 10000,
      });

      const hits = response.data?.hits || [];
      const totalHits = Number(response.data?.totalHits);
      const total = Number.isFinite(totalHits) ? totalHits : null;
      debugLog('pixabay', 'response received', { q: trimmedQuery, hits: hits.length, totalHits });
      const results = hits.map((hit: any) => {
        const videos = hit.videos || {};
        const chosenVideo = videos.medium?.url ? videos.medium : (videos.small?.url ? videos.small : null);
        const previewUrl = chosenVideo?.url || videos.large?.url || videos.tiny?.url || '';
        const thumbnailUrl = videos.tiny?.thumbnail || '';
        const tags = hit.tags ? hit.tags.split(',').map((t: string) => t.trim()).filter(Boolean) : [];
        const width = chosenVideo?.width || 1920;
        const height = chosenVideo?.height || 1080;

        return {
          id: `ext_${hit.id}`,
          source: 'external' as const,
          provider: 'pixabay' as const,
          title: tags.slice(0, 3).join(' ') || 'Pixabay Video',
          thumbnail_url: thumbnailUrl,
          preview_url: previewUrl,
          duration: hit.duration || 0,
          width,
          height,
          tags,
        };
      });
      return { results, total, capped: total !== null && total > 500 };
    } catch (err: any) {
      if (err instanceof AppError) {
        throw err;
      }

      if (err.response) {
        const status = err.response.status;
        let responseData = err.response.data;
        if (typeof responseData === 'object') {
          try {
            responseData = JSON.stringify(responseData);
          } catch {
            responseData = String(responseData);
          }
        }
        console.error(`[Pixabay Error] HTTP Status: ${status}, Message: ${responseData}`);

        if (status === 400) {
          const rawMsg = typeof responseData === 'string' ? responseData.toLowerCase() : '';
          if (rawMsg.includes('key') || rawMsg.includes('invalid') || rawMsg.includes('auth')) {
            throw new AppError(400, 'PIXABAY_INVALID_API_KEY', 'Pixabay API key tidak valid atau tidak terautentikasi');
          }
          throw new AppError(400, 'PIXABAY_BAD_REQUEST', 'Parameter pencarian Pixabay tidak valid');
        }

        if (status === 401 || status === 403) {
          throw new AppError(status, 'PIXABAY_INVALID_API_KEY', 'Pixabay API key tidak valid atau tidak diizinkan');
        }

        if (status === 429) {
          throw new AppError(429, 'PIXABAY_RATE_LIMIT_EXCEEDED', 'Batas permintaan Pixabay terlampaui (100 requests per 60 seconds). Silakan coba lagi nanti.');
        }

        throw new AppError(status >= 500 ? 502 : status, 'PIXABAY_ERROR', `Pixabay error: ${responseData || 'Unknown error'}`);
      }

      throw err;
    }
  }
}

export const pixabayClient = new PixabayClient();
