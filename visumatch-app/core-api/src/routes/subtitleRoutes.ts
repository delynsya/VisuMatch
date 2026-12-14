import { FastifyInstance } from 'fastify';
import {
  startAutoSubtitleHandler,
  getAutoSubtitleHandler,
  cancelAutoSubtitleHandler,
} from '../controllers/subtitleController.js';
import { authenticate, authorizeRole, checkProjectOwnership } from '../middlewares/auth.js';

/**
 * Auto-subtitle (Whisper transcript + optional Gemini cleanup) and paste-lyrics
 * alignment (align the user's own lines to Whisper word timestamps).
 *
 * Start returns 202 with a job id; the client polls the status endpoint. Jobs
 * are scoped to the owning project and user.
 */
export function registerSubtitleRoutes(app: FastifyInstance) {
  app.post(
    '/projects/:id/auto-subtitle',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description:
          'Mulai pembuatan subtitle otomatis dari transkripsi Whisper (opsional dirapikan Gemini).',
        tags: ['Auto Subtitle'],
        summary: 'Mulai auto subtitle',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        body: {
          type: 'object',
          properties: {
            audioLanguage: { type: 'string' },
            subtitleLanguage: { type: 'string' },
            // Used parts of the song (source/timeline windows). Cues are
            // filtered and returned in timeline time when provided.
            audioWindows: { type: 'array' },
          },
        },
      },
    },
    startAutoSubtitleHandler,
  );

  app.get(
    '/projects/:id/auto-subtitle/:jobId',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description: 'Status job auto subtitle / penyejajaran lirik (hanya pemilik proyek).',
        tags: ['Auto Subtitle'],
        summary: 'Status auto subtitle',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id', 'jobId'],
          properties: { id: { type: 'string' }, jobId: { type: 'string' } },
        },
      },
    },
    getAutoSubtitleHandler,
  );

  app.post(
    '/projects/:id/auto-subtitle/:jobId/cancel',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description: 'Batalkan job auto subtitle.',
        tags: ['Auto Subtitle'],
        summary: 'Batalkan auto subtitle',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id', 'jobId'],
          properties: { id: { type: 'string' }, jobId: { type: 'string' } },
        },
      },
    },
    cancelAutoSubtitleHandler,
  );
}
