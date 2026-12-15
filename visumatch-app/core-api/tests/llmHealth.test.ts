import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  decrypt: vi.fn(),
  checkLlmModel: vi.fn(),
}));

vi.mock('../src/utils/prisma.js', () => ({
  prisma: {
    aPI_Configurations: { findFirst: mocks.findFirst },
  },
}));

vi.mock('../src/utils/crypto.js', () => ({
  decrypt: mocks.decrypt,
  encrypt: vi.fn((value: string) => value),
  maskApiKey: vi.fn(() => '****'),
}));

vi.mock('../src/integrations/aiClient.js', () => ({
  aiClient: { checkLlmModel: mocks.checkLlmModel },
}));

vi.mock('../src/config/env.js', () => ({
  config: { storageRoot: process.cwd() },
}));

import {
  checkLlmHealth,
  startStartupLlmHealthCheck,
} from '../src/services/llmHealthService.js';
import { checkLlmHealthHandler } from '../src/controllers/adminController.js';

const SECRET_KEY = 'SUPER-SECRET-GEMINI-KEY-123456';
const STORED_CIPHER = 'iv:tag:encrypted-value';

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn() };
}

function loggedText(logger: ReturnType<typeof makeLogger>): string {
  return [...logger.info.mock.calls, ...logger.warn.mock.calls]
    .flat()
    .map((value) => String(value))
    .join('\n');
}

describe('core-api LLM health check', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findFirst.mockResolvedValue({
      config_id: 7,
      provider_name: 'gemini',
      api_key: STORED_CIPHER,
      is_active: true,
    });
    mocks.decrypt.mockReturnValue(SECRET_KEY);
  });

  it('checks the decrypted active key and reports ok with model and time', async () => {
    mocks.checkLlmModel.mockResolvedValue({
      llm_model: 'gemini-3.5-flash-lite',
      llm_model_status: 'ok',
      llm_model_message: "LLM_MODEL='gemini-3.5-flash-lite' tersedia.",
      llm_model_checked_at: '2026-12-15T10:00:00Z',
    });
    const logger = makeLogger();

    const result = await checkLlmHealth(logger);

    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { provider_name: { in: ['gemini', 'openai', 'llm'] }, is_active: true },
      orderBy: { config_id: 'desc' },
    });
    expect(mocks.decrypt).toHaveBeenCalledWith(STORED_CIPHER);
    expect(mocks.checkLlmModel).toHaveBeenCalledWith(SECRET_KEY);
    expect(result).toEqual({
      llm_model: 'gemini-3.5-flash-lite',
      llm_model_status: 'ok',
      llm_model_message: "LLM_MODEL='gemini-3.5-flash-lite' tersedia.",
      llm_model_checked_at: '2026-12-15T10:00:00Z',
    });
    const logs = loggedText(logger);
    expect(logs).toContain('status=ok');
    expect(logs).toContain('gemini-3.5-flash-lite');
    expect(logs).toContain('2026-12-15T10:00:00Z');
    expect(logs).not.toContain(SECRET_KEY);
    expect(JSON.stringify(result)).not.toContain(SECRET_KEY);
  });

  it('reports tidak ditemukan when ai-service says the model is missing', async () => {
    mocks.checkLlmModel.mockResolvedValue({
      llm_model: 'gemini-old',
      llm_model_status: 'tidak ditemukan',
      llm_model_message: "LLM_MODEL='gemini-old' tidak ditemukan untuk API key ini.",
      llm_model_checked_at: '2026-12-15T10:01:00Z',
    });
    const logger = makeLogger();

    const result = await checkLlmHealth(logger);

    expect(result.llm_model_status).toBe('tidak ditemukan');
    expect(result.llm_model).toBe('gemini-old');
    expect(result.llm_model_checked_at).toBe('2026-12-15T10:01:00Z');
    expect(loggedText(logger)).toContain('status=tidak ditemukan');
  });

  it('reports tidak dapat diperiksa when there is no active key and never calls ai-service', async () => {
    mocks.findFirst.mockResolvedValue(null);
    const logger = makeLogger();

    const result = await checkLlmHealth(logger);

    expect(mocks.decrypt).not.toHaveBeenCalled();
    expect(mocks.checkLlmModel).not.toHaveBeenCalled();
    expect(result.llm_model_status).toBe('tidak dapat diperiksa');
    expect(result.llm_model_message).toContain('tidak ditemukan');
    expect(result.llm_model_checked_at).toBeTruthy();
    expect(loggedText(logger)).toContain('status=tidak dapat diperiksa');
  });

  it('reports tidak dapat diperiksa when decryption fails without leaking stored data', async () => {
    mocks.decrypt.mockImplementation(() => {
      throw new Error(`cannot decrypt ${STORED_CIPHER}`);
    });
    const logger = makeLogger();

    const result = await checkLlmHealth(logger);

    expect(mocks.checkLlmModel).not.toHaveBeenCalled();
    expect(result.llm_model_status).toBe('tidak dapat diperiksa');
    expect(result.llm_model_message).toContain('gagal didekripsi');
    expect(loggedText(logger)).not.toContain(STORED_CIPHER);
  });

  it('reports tidak dapat diperiksa when ai-service is unreachable without throwing or leaking the key', async () => {
    mocks.checkLlmModel.mockRejectedValue(
      Object.assign(new Error(`request failed with key ${SECRET_KEY}`), {
        code: 'ECONNREFUSED',
      }),
    );
    const logger = makeLogger();

    const result = await checkLlmHealth(logger);

    expect(result.llm_model_status).toBe('tidak dapat diperiksa');
    expect(result.llm_model_message).toContain('ECONNREFUSED');
    expect(result.llm_model_checked_at).toBeTruthy();
    expect(JSON.stringify(result)).not.toContain(SECRET_KEY);
    expect(loggedText(logger)).not.toContain(SECRET_KEY);
  });

  it('redacts the key if ai-service ever echoes it back', async () => {
    mocks.checkLlmModel.mockResolvedValue({
      llm_model: 'gemini-test',
      llm_model_status: 'tidak dapat diperiksa',
      llm_model_message: `bad key ${SECRET_KEY}`,
      llm_model_checked_at: '2026-12-15T10:02:00Z',
    });
    const logger = makeLogger();

    const result = await checkLlmHealth(logger);

    expect(JSON.stringify(result)).not.toContain(SECRET_KEY);
    expect(loggedText(logger)).not.toContain(SECRET_KEY);
  });

  it('startup check never throws or rejects when the database fails', async () => {
    mocks.findFirst.mockRejectedValue(new Error('db down'));
    const logger = makeLogger();

    await expect(startStartupLlmHealthCheck(logger)).resolves.toBeUndefined();

    expect(loggedText(logger)).toContain('tidak dapat diperiksa');
  });

  it('admin handler returns the result without the key', async () => {
    mocks.checkLlmModel.mockResolvedValue({
      llm_model: 'gemini-3.5-flash-lite',
      llm_model_status: 'ok',
      llm_model_message: "LLM_MODEL='gemini-3.5-flash-lite' tersedia.",
      llm_model_checked_at: '2026-12-15T10:03:00Z',
    });
    const logger = makeLogger();
    const reply = { send: vi.fn((payload) => payload) };

    const payload = await checkLlmHealthHandler({ log: logger } as any, reply as any);

    expect(reply.send).toHaveBeenCalledTimes(1);
    expect(payload.llm_model_status).toBe('ok');
    expect(payload.llm_model).toBe('gemini-3.5-flash-lite');
    expect(payload.llm_model_checked_at).toBe('2026-12-15T10:03:00Z');
    expect(JSON.stringify(payload)).not.toContain(SECRET_KEY);
    expect(loggedText(logger)).not.toContain(SECRET_KEY);
  });
});
