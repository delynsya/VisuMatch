import axios, { AxiosInstance } from 'axios';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { debugLog } from '../utils/debugLog.js';

export interface TranscribeResponse {
  duration: number;
  language: string;
  language_probability?: number | null;
  segments: {
    start: number;
    end: number;
    text: string;
    avg_logprob?: number | null;
    no_speech_prob?: number | null;
    compression_ratio?: number | null;
    low_confidence?: boolean;
    words?: { start: number; end: number; word: string; probability?: number | null }[];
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
  title_source?: string | null;
  title_is_confident?: boolean | null;
  audio_tempo_bpm?: number | null;
  audio_energy?: number | null;
  avoid_queries?: string[];
  fixed_visual_theme?: string | null;
}

export interface AudioContextSegment {
  start: number;
  end: number;
  search_query: string;
  keywords?: string[];
  backup_keywords?: string[];
  mood: string;
  reason: string;
}

export interface AudioContextResponse {
  source: 'llm' | 'fallback';
  keyword_source?: 'gemini' | 'fallback';
  fallback_reason?: string | null;
  fallback_category?: string | null;
  overall_mood: string;
  visual_theme?: string | null;
  theme_reused?: boolean;
  queries_deduplicated?: number;
  bpm_estimate: number;
  segments: AudioContextSegment[];
}

export interface SubtitleRefineRequest {
  segments: { start: number; end: number; text: string }[];
  audio_language: string;
  subtitle_language?: string | null;
  max_chars: number;
  max_lines: number;
}

export interface SubtitleRefineResponse {
  source: 'llm' | 'fallback';
  translated: boolean;
  fallback_reason?: string | null;
  lines: { start: number; end: number; text: string; type: 'lyric' | 'instrument' }[];
}

export interface LlmCheckResponse {
  llm_model?: string | null;
  llm_model_status?: string | null;
  llm_model_message?: string | null;
  llm_model_checked_at?: string | null;
}

export class AIClient {
  private client: AxiosInstance;
  private cachedWhisperInfo: { model: string; computeType: string; wordTimestamps: boolean } | null = null;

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
      const category = data?.error?.category || undefined;
      throw new AppError(status, errorCode, errorMessage, category);
    }
    throw new AppError(502, 'AI_SERVICE_UNAVAILABLE', err.message || 'Cannot reach AI service', 'network');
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

  /**
   * Start an ai-service transcription job (progress + cancellation). Returns
   * the job id; poll `getTranscribeJob` for status.
   */
  async startTranscribeJob(filePath: string, language: string): Promise<string> {
    const res = await this.client.post<{ job_id: string }>(
      '/v1/transcribe/jobs',
      { file_path: filePath, language },
      { timeout: 15000 },
    );
    return res.data.job_id;
  }

  async getTranscribeJob(jobId: string): Promise<{
    job_id: string;
    status: 'queued' | 'running' | 'cancelling' | 'done' | 'failed' | 'cancelled';
    stage: string;
    progress: number;
    eta_seconds?: number | null;
    error?: string | null;
    result?: TranscribeResponse | null;
  }> {
    const res = await this.client.get(`/v1/transcribe/jobs/${encodeURIComponent(jobId)}`, {
      timeout: 15000,
    });
    return res.data;
  }

  async cancelTranscribeJob(jobId: string): Promise<void> {
    try {
      await this.client.post(
        `/v1/transcribe/jobs/${encodeURIComponent(jobId)}/cancel`,
        {},
        { timeout: 10000 },
      );
    } catch {
      // Best effort: the job may already be finished.
    }
  }

  /**
   * Whisper model name reported by ai-service, used in the transcription cache
   * key so changing the model invalidates cached results. Cached per process.
   */
  async getWhisperModel(): Promise<string> {
    return (await this.getWhisperInfo()).model;
  }

  /**
   * Full transcription identity from ai-service (model + compute type + word
   * timestamps) so the cache key invalidates whenever any of them changes and
   * so the subtitle and B-roll paths share the exact same key components.
   * Cached per process.
   */
  async getWhisperInfo(): Promise<{
    model: string;
    computeType: string;
    wordTimestamps: boolean;
  }> {
    if (this.cachedWhisperInfo) return this.cachedWhisperInfo;
    try {
      const res = await this.client.get<{
        whisper_model?: string;
        whisper_compute_type?: string;
        whisper_word_timestamps?: boolean;
      }>('/health', { timeout: 5000 });
      this.cachedWhisperInfo = {
        model: String(res.data?.whisper_model || 'base'),
        computeType: String(res.data?.whisper_compute_type || 'default'),
        wordTimestamps: res.data?.whisper_word_timestamps !== false,
      };
    } catch {
      this.cachedWhisperInfo = { model: 'unknown', computeType: 'unknown', wordTimestamps: true };
    }
    return this.cachedWhisperInfo;
  }

  /**
   * Lightweight Gemini model validation via POST /v1/llm/check. The key is
   * sent only as a per-request header (never stored in ai-service) and the
   * endpoint uses models.get, so no generate quota is spent.
   */
  async checkLlmModel(llmApiKey: string, timeoutMs = 10000): Promise<LlmCheckResponse> {
    const res = await this.client.post<LlmCheckResponse>(
      '/v1/llm/check',
      {},
      {
        headers: { 'X-LLM-Api-Key': llmApiKey },
        timeout: timeoutMs,
      },
    );
    return res.data;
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

  /**
   * Ask Gemini to clean up Whisper transcript into subtitle lines. Throws on
   * failure so the caller can fall back to the deterministic splitter. A
   * missing key is treated as "not available" by the caller.
   *
   * One retry is attempted for transient failures (slow response / network /
   * generic provider error). Quota, model-not-found and invalid-key failures
   * are not retried because they will not succeed on a second attempt.
   */
  async refineSubtitles(
    payload: SubtitleRefineRequest,
    llmApiKey?: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<SubtitleRefineResponse> {
    const headers: Record<string, string> = {};
    if (llmApiKey) {
      headers['X-LLM-Api-Key'] = llmApiKey;
    }

    const transientCodes = new Set([
      'AI_SERVICE_UNAVAILABLE',
      'SUBTITLE_REFINE_FAILED',
      'LLM_UNAVAILABLE',
      'AI_SERVICE_ERROR',
    ]);
    const transientCategories = new Set(['network', 'slow_response', 'api_error']);
    const maxAttempts = 2;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const res = await this.client.post<SubtitleRefineResponse>('/v1/subtitle/refine', payload, {
          headers,
          timeout: 60000,
          signal: options.signal,
        });
        return res.data;
      } catch (err: any) {
        lastError = err;
        if (options.signal?.aborted) break;
        const status = err?.response?.status;
        const code = String(err?.response?.data?.error?.code || '');
        const category = String(err?.response?.data?.error?.category || '');
        const isTransient =
          status === 502 ||
          status === 504 ||
          err?.code === 'ECONNREFUSED' ||
          err?.code === 'ETIMEDOUT' ||
          transientCodes.has(code) ||
          transientCategories.has(category);
        const isPermanent =
          code === 'INVALID_LLM_KEY' ||
          code === 'LLM_MODEL_NOT_FOUND' ||
          category === 'quota' ||
          category === 'model_not_found' ||
          category === 'invalid_key';
        if (attempt >= maxAttempts || isPermanent || !isTransient) break;
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    }

    this.handleError(lastError);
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
