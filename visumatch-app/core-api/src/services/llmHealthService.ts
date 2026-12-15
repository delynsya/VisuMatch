import { prisma } from '../utils/prisma.js';
import { decrypt } from '../utils/crypto.js';
import { aiClient } from '../integrations/aiClient.js';

export type LlmCheckStatus = 'ok' | 'tidak ditemukan' | 'tidak dapat diperiksa';

export interface LlmCheckResult {
  llm_model: string | null;
  llm_model_status: LlmCheckStatus;
  llm_model_message: string | null;
  llm_model_checked_at: string;
}

export interface LlmCheckLogger {
  info: (message: string) => void;
  warn: (message: string) => void;
}

const LLM_PROVIDERS = ['gemini', 'openai', 'llm'];
const STATUS_OK: LlmCheckStatus = 'ok';
const STATUS_NOT_FOUND: LlmCheckStatus = 'tidak ditemukan';
const STATUS_UNCHECKED: LlmCheckStatus = 'tidak dapat diperiksa';

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeStatus(raw: unknown): LlmCheckStatus {
  if (raw === STATUS_OK) return STATUS_OK;
  if (raw === STATUS_NOT_FOUND) return STATUS_NOT_FOUND;
  return STATUS_UNCHECKED;
}

function redactKey(value: string | null, apiKey: string): string | null {
  if (!value) return value;
  if (!apiKey) return value;
  return value.split(apiKey).join('***');
}

function buildResult(
  status: LlmCheckStatus,
  model: string | null,
  message: string | null,
  checkedAt?: string | null,
): LlmCheckResult {
  return {
    llm_model: model,
    llm_model_status: status,
    llm_model_message: message,
    llm_model_checked_at: checkedAt || nowIso(),
  };
}

function logResult(result: LlmCheckResult, logger?: LlmCheckLogger): void {
  const line =
    `LLM model check: status=${result.llm_model_status} ` +
    `model=${result.llm_model ?? '-'} ` +
    `checked_at=${result.llm_model_checked_at}` +
    (result.llm_model_message ? ` message=${result.llm_model_message}` : '');
  if (result.llm_model_status === STATUS_OK) {
    (logger ?? console).info(line);
  } else {
    (logger ?? console).warn(line);
  }
}

async function loadActiveLlmKey(): Promise<{ key: string } | { error: string }> {
  const configRow = await prisma.aPI_Configurations.findFirst({
    where: {
      provider_name: { in: [...LLM_PROVIDERS] },
      is_active: true,
    },
    orderBy: { config_id: 'desc' },
  });

  if (!configRow) {
    return { error: 'API key LLM aktif tidak ditemukan di API_Configurations.' };
  }

  try {
    const key = decrypt(configRow.api_key).trim();
    if (!key) {
      return { error: 'API key LLM gagal didekripsi (hasil kosong).' };
    }
    return { key };
  } catch {
    return { error: 'API key LLM gagal didekripsi.' };
  }
}

export async function checkLlmHealth(logger?: LlmCheckLogger): Promise<LlmCheckResult> {
  let apiKey = '';

  try {
    let loaded: { key: string } | { error: string };
    try {
      loaded = await loadActiveLlmKey();
    } catch {
      const result = buildResult(
        STATUS_UNCHECKED,
        null,
        'Gagal membaca konfigurasi API key LLM dari database.',
      );
      logResult(result, logger);
      return result;
    }

    if ('error' in loaded) {
      const result = buildResult(STATUS_UNCHECKED, null, loaded.error);
      logResult(result, logger);
      return result;
    }

    apiKey = loaded.key;

    const response = await aiClient.checkLlmModel(apiKey);
    const result = buildResult(
      normalizeStatus(response?.llm_model_status),
      response?.llm_model ?? null,
      redactKey(response?.llm_model_message ?? null, apiKey),
      response?.llm_model_checked_at,
    );
    logResult(result, logger);
    return result;
  } catch (err: any) {
    const httpStatus = err?.response?.status;
    const code = typeof err?.code === 'string' ? err.code : undefined;
    const detail = httpStatus ? `HTTP ${httpStatus}` : code || 'tidak dapat menghubungi ai-service';
    const result = buildResult(
      STATUS_UNCHECKED,
      null,
      redactKey(`Pemeriksaan model LLM tidak dapat diperiksa: ${detail}.`, apiKey),
    );
    logResult(result, logger);
    return result;
  }
}

/**
 * Non-blocking startup check. Callers must not await this before listening;
 * it never throws, so a failure cannot fail startup.
 */
export async function startStartupLlmHealthCheck(logger?: LlmCheckLogger): Promise<void> {
  try {
    await checkLlmHealth(logger);
  } catch {
    (logger ?? console).warn(
      'LLM model check: status=tidak dapat diperiksa model=- checked_at=' +
        `${nowIso()} message=Pemeriksaan saat startup gagal dijalankan.`,
    );
  }
}
