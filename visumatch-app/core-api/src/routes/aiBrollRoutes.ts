import { FastifyInstance } from 'fastify';
import { autoBrollHandler } from '../controllers/aiBrollController.js';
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
          'Analisis audio/video (ID3, mood, tempo, transkrip opsional) lalu sinkronkan B-Roll AI ke track V2.',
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
}
