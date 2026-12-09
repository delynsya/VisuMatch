import axios from 'axios';
import { config } from '../../config/env.js';

export interface BrollHttpClient {
  get(
    url: string,
    config?: {
      params?: Record<string, unknown>;
      timeout?: number;
      headers?: Record<string, string>;
    },
  ): Promise<{ data: any }>;
}

export const brollHttp: BrollHttpClient = axios.create({
  timeout: config.brollHttpTimeoutMs,
  headers: {
    'User-Agent': config.brollUserAgent,
    Accept: 'application/json',
    'Accept-Encoding': 'gzip',
  },
});
