import { FastifyInstance } from 'fastify';
import {
  autoBrollHandler,
  undoAutoBrollHandler,
  getAutoBrollJobHandler,
  cancelAutoBrollJobHandler,
  moveAutoBrollToV1Handler,
  undoMoveAutoBrollHandler,
  audioAnalysisStatusHandler,
} from '../controllers/aiBrollController.js';
import { authenticate, authorizeRole, checkProjectOwnership } from '../middlewares/auth.js';

/**
 * Multimodal Audio-Context B-Roll Matcher.
 *
 * The project uses Fastify + @fastify/multipart (already registered globally),
 * so this route streams multipart uploads without multer.
 */
export function registerAiBrollRoutes(app: FastifyInstance) {
  app.post(
    '/projects/:id/auto-broll',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description:
          'Analisis audio/video (ID3, mood, tempo, transkrip opsional) lalu sinkronkan B-Roll AI ke track V1.',
        tags: ['AI B-Roll'],
        summary: 'Multimodal Audio-Context B-Roll Matcher',
        security: [{ Bearer: [] }],
        consumes: ['multipart/form-data', 'application/json'],
        params: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string', description: 'ID Proyek' },
          },
        },
        // NOTE: multipart bodies are parsed manually in the controller, so we
        // intentionally do not declare a JSON body schema here (Fastify would
        // otherwise reject multipart/form-data with "body must be object").
      },
    },
    autoBrollHandler
  );

  app.post(
    '/projects/:id/auto-broll/undo',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description: 'Mengurungkan generate B-Roll AI terakhir (mengembalikan klip yang diganti).',
        tags: ['AI B-Roll'],
        summary: 'Urungkan generate B-Roll terakhir',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        body: {
          type: 'object',
          required: ['token'],
          properties: { token: { type: 'string' } },
        },
      },
    },
    undoAutoBrollHandler,
  );

  app.post(
    '/projects/:id/auto-broll/move-to-v1',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description:
          'Pindahkan klip B-Roll otomatis (project lama) dari V2+ ke V1 bila ada ruang kosong. Manual, per project.',
        tags: ['AI B-Roll'],
        summary: 'Pindahkan klip otomatis ke V1',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
      },
    },
    moveAutoBrollToV1Handler,
  );

  app.post(
    '/projects/:id/auto-broll/move-to-v1/undo',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description: 'Urungkan pemindahan klip otomatis ke V1.',
        tags: ['AI B-Roll'],
        summary: 'Urungkan pindah ke V1',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        body: {
          type: 'object',
          required: ['token'],
          properties: { token: { type: 'string' } },
        },
      },
    },
    undoMoveAutoBrollHandler,
  );

  app.get(
    '/projects/:id/audio-analysis/status',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description:
          'Cek apakah transkripsi file sumber sudah di-cache dan estimasi waktu transkripsi (perkiraan, dari file penuh).',
        tags: ['AI B-Roll'],
        summary: 'Status analisis audio',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string' } },
        },
        querystring: {
          type: 'object',
          properties: {
            mediaId: { type: 'string' },
            language: { type: 'string' },
          },
        },
      },
    },
    audioAnalysisStatusHandler,
  );

  app.get(
    '/projects/:id/auto-broll/:jobId',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description: 'Status job generate B-Roll AI (hanya pemilik proyek).',
        tags: ['AI B-Roll'],
        summary: 'Status job B-Roll AI',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id', 'jobId'],
          properties: { id: { type: 'string' }, jobId: { type: 'string' } },
        },
      },
    },
    getAutoBrollJobHandler,
  );

  app.post(
    '/projects/:id/auto-broll/:jobId/cancel',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description: 'Batalkan job generate B-Roll AI.',
        tags: ['AI B-Roll'],
        summary: 'Batalkan job B-Roll AI',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id', 'jobId'],
          properties: { id: { type: 'string' }, jobId: { type: 'string' } },
        },
      },
    },
    cancelAutoBrollJobHandler,
  );
}
