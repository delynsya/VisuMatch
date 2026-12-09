import axios, { AxiosInstance } from 'axios';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { debugLog } from '../utils/debugLog.js';

export interface TranscribeResponse {
  duration: number;
  language: string;
  segments: {
    start: number;
    end: number;
    text: string;
  }[];
}

export interface ExtractKeywordsResponse {
  source: 'llm' | 'fallback';
  keywords: {
    keyword: string;
    search_query_en: string;
    start: number;
    end: number;
    segment_index: number;
  }[];
}

export interface SuggestAlternativeResponse {
  keyword: string;
  search_query_en: string;
}

export interface NormalizeQueryResponse {
  source: 'llm' | 'fallback';
  search_query_en: string;
  tokens: string[];
}

export interface KeywordSuggestionResponse {
  source: 'llm';
  keywords: string[];
}

export interface AudioContextRequest {
  song_title?: string | null;
  artist?: string | null;
  genre?: string | null;
  context_hint?: string | null;
  mood_hint?: string | null;
  transcript?: string | null;
  duration: number;
  language: string;
  aspect_ratio: string;
  range_start?: number;
  range_end?: number | null;
  max_clips?: number;
  min_clip_duration?: number;
  max_clip_duration?: number;
}

export interface AudioContextSegment {
  start: number;
  end: number;
  search_query: string;
  keywords?: string[];
  mood: string;
  reason: string;
}

export interface AudioContextResponse {
  source: 'llm' | 'fallback';
  keyword_source?: 'gemini' | 'fallback';
  fallback_reason?: string | null;
  overall_mood: string;
  bpm_estimate: number;
  segments: AudioContextSegment[];
}

export class AIClient {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: config.aiServiceUrl,
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': config.internalServiceToken,
      },
    });
  }

  private async callWithRetry<T>(fn: () => Promise<T>, retries = 2, delay = 500): Promise<T> {
    try {
      return await fn();
    } catch (err: any) {
      const status = err.response?.status;
      if (retries > 0 && (status === 502 || status === 504 || err.code === 'ECONNREFUSED' || err.code === 'ETIMEDOUT')) {
        await new Promise((res) => setTimeout(res, delay));
        return this.callWithRetry(fn, retries - 1, delay * 2);
      }
      this.handleError(err);
    }
  }

  private handleError(err: any): never {
    if (err.response) {
      const { status, data } = err.response;
      const errorCode = data?.error?.code || 'AI_SERVICE_ERROR';
      const errorMessage = data?.error?.message || 'Error occurred in AI service';
      throw new AppError(status, errorCode, errorMessage);
    }
    throw new AppError(502, 'AI_SERVICE_UNAVAILABLE', err.message || 'Cannot reach AI service');
  }

  async transcribe(filePath: string, language: string): Promise<TranscribeResponse> {
    if (config.mockAi) {
      debugLog('ai-client', 'MOCK_AI active: returning neutral mock transcript');
      return {
        duration: 30.0,
        language,
        segments: [
          { start: 0.0, end: 10.0, text: 'Mock transcription segment one.' },
          { start: 10.0, end: 20.0, text: 'Mock transcription segment two.' },
          { start: 20.0, end: 30.0, text: 'Mock transcription segment three.' },
        ],
      };
    }

    return this.callWithRetry(async () => {
      const res = await this.client.post<TranscribeResponse>(
        '/v1/transcribe',
        { file_path: filePath, language },
        { timeout: 300000 } // 5 minutes timeout
      );
      return res.data;
    });
  }

  async extractKeywords(
    segments: { start: number; end: number; text: string }[],
    language: string,
    sensitivityLevel: number,
    llmApiKey?: string
  ): Promise<ExtractKeywordsResponse> {
    if (config.mockAi) {
      debugLog('ai-client', 'MOCK_AI active: returning neutral mock keywords');
      return {
        source: 'llm',
        keywords: [
          { keyword: 'city street', search_query_en: 'city street', start: 0.0, end: 10.0, segment_index: 0 },
          { keyword: 'urban lights', search_query_en: 'urban lights', start: 10.0, end: 20.0, segment_index: 1 },
          { keyword: 'cinematic motion', search_query_en: 'cinematic motion', start: 20.0, end: 30.0, segment_index: 2 },
        ],
      };
    }

    const headers: Record<string, string> = {};
    if (llmApiKey) {
      headers['X-LLM-Api-Key'] = llmApiKey;
    }

    return this.callWithRetry(async () => {
      const res = await this.client.post<ExtractKeywordsResponse>(
        '/v1/keywords/extract',
        { segments, language, sensitivity_level: sensitivityLevel },
        { headers, timeout: 60000 }
      );
      return res.data;
    });
  }

  async suggestAlternative(
    segmentText: string,
    previousKeyword: string,
    language: string,
    llmApiKey?: string
  ): Promise<SuggestAlternativeResponse> {
    if (config.mockAi) {
      return {
        keyword: 'ombak laut',
        search_query_en: 'ocean waves aerial view',
      };
    }

    const headers: Record<string, string> = {};
    if (llmApiKey) {
      headers['X-LLM-Api-Key'] = llmApiKey;
    }

    return this.callWithRetry(async () => {
      const res = await this.client.post<SuggestAlternativeResponse>(
        '/v1/keywords/suggest-alternative',
        { segment_text: segmentText, previous_keyword: previousKeyword, language },
        { headers, timeout: 30000 }
      );
      return res.data;
    });
  }

  async analyzeAudioContext(
    payload: AudioContextRequest,
    llmApiKey?: string
  ): Promise<AudioContextResponse> {
    const headers: Record<string, string> = {};
    if (llmApiKey) {
      headers['X-LLM-Api-Key'] = llmApiKey;
    }

    return this.callWithRetry(async () => {
      const res = await this.client.post<AudioContextResponse>(
        '/v1/audio/context-segments',
        payload,
        { headers, timeout: 60000 }
      );
      return res.data;
    });
  }

  async normalizeQuery(query: string, language = 'id', llmApiKey?: string): Promise<NormalizeQueryResponse> {
    if (config.mockAi) {
      return {
        source: 'fallback',
        search_query_en: query,
        tokens: query.split(/\s+/),
      };
    }

    const headers: Record<string, string> = {};
    if (llmApiKey) {
      headers['X-LLM-Api-Key'] = llmApiKey;
    }

    try {
      // strictly 3 seconds timeout with graceful degradation
      const res = await this.client.post<NormalizeQueryResponse>(
        '/v1/query/normalize',
        { query, language },
        { headers, timeout: 3000 }
      );
      return res.data;
    } catch (err) {
      // Graceful fallback to original query
      return {
        source: 'fallback',
        search_query_en: query,
        tokens: query.split(/\s+/).filter(Boolean),
      };
    }
  }

  /**
   * Ask Gemini for 4-6 generic stock-search keywords. Never blocks the main
   * search: any failure (no key, timeout, invalid JSON) returns an empty list.
   */
  async suggestSearchKeywords(
    query: string,
    llmApiKey?: string,
    timeoutMs = 4000,
  ): Promise<string[]> {
    if (config.mockAi || !llmApiKey) {
      return [];
    }

    try {
      const res = await this.client.post<KeywordSuggestionResponse>(
        '/v1/query/suggest-keywords',
        { query },
        {
          headers: { 'X-LLM-Api-Key': llmApiKey },
          timeout: timeoutMs,
        },
      );
      const keywords = Array.isArray(res.data?.keywords) ? res.data.keywords : [];
      return keywords
        .map((keyword) => String(keyword || '').trim())
        .filter((keyword) => keyword.length > 0)
        .slice(0, 6);
    } catch (err: any) {
      debugLog('ai-client', 'keyword suggestion unavailable', {
        query,
        error: err?.message || 'unknown error',
      });
      return [];
    }
  }
}

export const aiClient = new AIClient();
