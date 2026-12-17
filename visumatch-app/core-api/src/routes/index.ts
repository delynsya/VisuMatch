import { FastifyInstance } from 'fastify';
import {
  registerHandler,
  verifyEmailHandler,
  resendCodeHandler,
  loginHandler,
  meHandler,
  upgradePremiumHandler,
} from '../controllers/authController.js';
import {
  createProjectHandler,
  getProjectsHandler,
  getProjectDetailHandler,
  updateProjectHandler,
  deleteProjectHandler,
  updateAISettingsHandler,
} from '../controllers/projectController.js';
import { uploadARollHandler, streamARollHandler } from '../controllers/uploadController.js';
import {
  uploadUserClipHandler,
  listUserClipsHandler,
  renameUserClipHandler,
  deleteUserClipHandler,
  streamUserClipHandler,
  thumbnailUserClipHandler,
} from '../controllers/userClipController.js';
import {
  getPipelineStatusHandler,
  manualExtractKeywordsHandler,
  manualFetchBrollHandler,
  manualSyncTimelineHandler,
} from '../controllers/pipelineController.js';
import {
  searchBrollHandler,
  suggestBrollKeywordsHandler,
  addTimelineFromSearchHandler,
} from '../controllers/searchController.js';
import {
  getBrollStreamTokenHandler,
  streamBrollHandler,
} from '../controllers/brollController.js';
import {
  getTimelineHandler,
  patchTimelineHandler,
  deleteTimelineHandler,
  regenerateTimelineHandler,
  addLocalAssetTimelineHandler,
} from '../controllers/timelineController.js';
import {
  exportVideoHandler,
getExportJobHandler,
  getExportJobsHandler,
  cancelExportHandler,
  downloadExportHandler,
  getExportOptionsHandler,
  exportTimelineHandler,
  getExportCreditsHandler,
  downloadExportCreditsHandler,
} from '../controllers/exportController.js';
import {
  updateProfileHandler,
  uploadAvatarHandler,
  deleteAvatarHandler,
  getAvatarHandler,
  changePasswordHandler,
  logoutAllHandler,
  verifyCurrentEmailHandler,
  requestEmailChangeHandler,
  verifyEmailChangeHandler,
  cancelEmailChangeHandler,
  getSubscriptionHandler,
  cancelSubscriptionHandler,
  deleteAccountHandler,
} from '../controllers/accountController.js';
import { getEditorStateHandler, saveEditorStateHandler } from '../controllers/editorStateController.js';
import {
  getAssetsHandler,
  createAssetHandler,
  updateAssetHandler,
  deleteAssetHandler,
  getApiKeysHandler,
  createApiKeyHandler,
  checkLlmHealthHandler,
} from '../controllers/adminController.js';
import {
  getPlansHandler,
  getBillingConfigHandler,
  checkoutHandler,
  startTrialHandler,
  getTrialEligibilityHandler,
  listTransactionsHandler,
  getTransactionHandler,
  notificationHandler,
  syncTransactionHandler,
  cancelTransactionHandler,
} from '../controllers/billingController.js';
import { authenticate, authorizeRole, checkProjectOwnership } from '../middlewares/auth.js';
import { registerAiBrollRoutes } from './aiBrollRoutes.js';
import { registerSubtitleRoutes } from './subtitleRoutes.js';

export async function appRoutes(app: FastifyInstance) {
  // Auth Routes
  app.post(
    '/auth/register',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '1 hour',
        },
      },
      schema: {
        description: 'Registrasi akun baru (Role selalu Creator). Mengirimkan OTP 6 digit ke email.',
        tags: ['Auth'],
        summary: 'Register akun Creator',
        body: {
          type: 'object',
          required: ['username', 'email', 'password'],
          properties: {
            username: { type: 'string', minLength: 3, maxLength: 50 },
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 8 },
          },
        },
        response: {
          201: {
            type: 'object',
            properties: {
              message: { type: 'string' },
              email: { type: 'string' },
            },
          },
        },
      },
    },
    registerHandler
  );

  app.post(
    '/auth/verify-email',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '10 minutes',
        },
      },
      schema: {
        description: 'Verifikasi alamat email dengan 6 digit OTP. Langsung mengembalikan token JWT dan user data.',
        tags: ['Auth'],
        summary: 'Verifikasi OTP Email',
        body: {
          type: 'object',
          required: ['email', 'code'],
          properties: {
            email: { type: 'string', format: 'email' },
            code: { type: 'string' },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              token: { type: 'string' },
              user: {
                type: 'object',
                properties: {
                  user_id: { type: 'number' },
                  username: { type: 'string' },
                  masked_email: { type: ['string', 'null'] },
                  masked_pending_email: { type: ['string', 'null'] },
                  role: { type: 'string' },
                  plan: { type: 'string' },
                  plan_expires_at: { type: ['string', 'null'] },
                  avatar_updated_at: { type: ['string', 'null'] },
                  has_pending_email: { type: 'boolean' },
                  auto_renew: { type: 'boolean' },
                  trial_used: { type: 'boolean' },
                  trial_used_at: { type: ['string', 'null'] },
                  trial_started_at: { type: ['string', 'null'] },
                  trial_ends_at: { type: ['string', 'null'] },
                  ever_purchased: { type: 'boolean' },
                },
              },
            },
          },
        },
      },
    },
    verifyEmailHandler
  );

  app.post(
    '/auth/resend-code',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '1 hour',
        },
      },
      schema: {
        description: 'Kirim ulang kode OTP verifikasi email (jeda minimal 60 detik, maks 5 per jam).',
        tags: ['Auth'],
        summary: 'Kirim ulang OTP',
        body: {
          type: 'object',
          required: ['email'],
          properties: {
            email: { type: 'string', format: 'email' },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              message: { type: 'string' },
            },
          },
        },
      },
    },
    resendCodeHandler
  );

  app.post(
    '/auth/login',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '10 minutes',
        },
      },
      schema: {
        description: 'Login pengguna dengan username atau email. Menolak akun yang belum verifikasi email.',
        tags: ['Auth'],
        summary: 'Login',
        body: {
          type: 'object',
          required: ['password'],
          properties: {
            username: { type: 'string' },
            email: { type: 'string' },
            password: { type: 'string' },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              token: { type: 'string' },
              user: {
                type: 'object',
                properties: {
                  user_id: { type: 'number' },
                  username: { type: 'string' },
                  masked_email: { type: ['string', 'null'] },
                  masked_pending_email: { type: ['string', 'null'] },
                  role: { type: 'string' },
                  plan: { type: 'string' },
                  plan_expires_at: { type: ['string', 'null'] },
                  avatar_updated_at: { type: ['string', 'null'] },
                  has_pending_email: { type: 'boolean' },
                  auto_renew: { type: 'boolean' },
                  trial_used: { type: 'boolean' },
                  trial_used_at: { type: ['string', 'null'] },
                  trial_started_at: { type: ['string', 'null'] },
                  trial_ends_at: { type: ['string', 'null'] },
                  ever_purchased: { type: 'boolean' },
                },
              },
            },
          },
        },
      },
    },
    loginHandler
  );

  app.get(
    '/auth/me',
    {
      preHandler: [authenticate],
      schema: {
        description: 'Mendapatkan data pengguna yang sedang login',
        tags: ['Auth'],
        summary: 'Profil User',
        security: [{ Bearer: [] }],
        response: {
          200: {
            type: 'object',
            properties: {
              user: {
                type: 'object',
                properties: {
                  user_id: { type: 'number' },
                  username: { type: 'string' },
                  masked_email: { type: ['string', 'null'] },
                  masked_pending_email: { type: ['string', 'null'] },
                  role: { type: 'string' },
                  plan: { type: 'string' },
                  plan_expires_at: { type: ['string', 'null'] },
                  avatar_updated_at: { type: ['string', 'null'] },
                  has_pending_email: { type: 'boolean' },
                  auto_renew: { type: 'boolean' },
                  trial_used: { type: 'boolean' },
                  trial_used_at: { type: ['string', 'null'] },
                  trial_started_at: { type: ['string', 'null'] },
                  trial_ends_at: { type: ['string', 'null'] },
                  ever_purchased: { type: 'boolean' },
                  created_at: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    meHandler
  );

  // Internal bypass: upgrade tanpa pembayaran khusus Admin.
  // Creator wajib melalui checkout Midtrans + webhook.
  app.post(
    '/auth/upgrade-premium',
    { preHandler: [authenticate, authorizeRole(['Admin'])] },
    upgradePremiumHandler,
  );
  app.post(
    '/auth/subscription/upgrade',
    { preHandler: [authenticate, authorizeRole(['Admin'])] },
    upgradePremiumHandler,
  );

  // Account settings (Creator & Admin)
  app.patch('/auth/profile', { preHandler: [authenticate] }, updateProfileHandler);
  app.post(
    '/auth/avatar',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
    },
    uploadAvatarHandler,
  );
  app.delete('/auth/avatar', { preHandler: [authenticate] }, deleteAvatarHandler);
  app.get('/auth/me/avatar', { preHandler: [authenticate] }, getAvatarHandler);
  app.post(
    '/auth/change-password',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
    },
    changePasswordHandler,
  );
  app.post('/auth/logout-all', { preHandler: [authenticate] }, logoutAllHandler);
  app.post(
    '/auth/change-email/verify-current',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
    },
    verifyCurrentEmailHandler,
  );
  app.post(
    '/auth/change-email/request',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
    },
    requestEmailChangeHandler,
  );
  app.post(
    '/auth/change-email/verify',
    {
      preHandler: [authenticate],
      config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
    },
    verifyEmailChangeHandler,
  );
  app.delete('/auth/change-email', { preHandler: [authenticate] }, cancelEmailChangeHandler);
  app.get('/auth/subscription', { preHandler: [authenticate] }, getSubscriptionHandler);
  app.post(
    '/auth/subscription/cancel',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    cancelSubscriptionHandler,
  );
  app.delete(
    '/auth/account',
    {
      preHandler: [authenticate, authorizeRole(['Creator'])],
      config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
    },
    deleteAccountHandler,
  );

  // Billing & Premium (Midtrans sandbox)
  app.get('/billing/plans', getPlansHandler);
  app.get('/billing/config', { preHandler: [authenticate] }, getBillingConfigHandler);
  app.post(
    '/billing/checkout',
    {
      preHandler: [authenticate, authorizeRole(['Creator'])],
      config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
    },
    checkoutHandler,
  );
  app.get(
    '/billing/trial/eligibility',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    getTrialEligibilityHandler,
  );
  app.post(
    '/billing/trial',
    {
      preHandler: [authenticate, authorizeRole(['Creator'])],
      config: { rateLimit: { max: 3, timeWindow: '1 hour' } },
    },
    startTrialHandler,
  );
  app.get(
    '/billing/transactions',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    listTransactionsHandler,
  );
  app.get(
    '/billing/transactions/:orderId',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    getTransactionHandler,
  );
  // Webhook publik dari Midtrans; keamanan lewat verifikasi signature.
  app.post('/billing/notification', notificationHandler);
  // Fallback polling saat webhook tidak bisa menjangkau localhost.
  app.post(
    '/billing/transactions/:orderId/sync',
    {
      preHandler: [authenticate, authorizeRole(['Creator'])],
      config: { rateLimit: { max: 120, timeWindow: '1 hour' } },
    },
    syncTransactionHandler,
  );
  app.post(
    '/billing/transactions/:orderId/cancel',
    {
      preHandler: [authenticate, authorizeRole(['Creator'])],
      config: { rateLimit: { max: 30, timeWindow: '1 hour' } },
    },
    cancelTransactionHandler,
  );

  // Projects (Creator Only)
  app.post('/projects', { preHandler: [authenticate, authorizeRole(['Creator'])] }, createProjectHandler);
  app.get('/projects', { preHandler: [authenticate, authorizeRole(['Creator'])] }, getProjectsHandler);
  app.get('/projects/:id', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, getProjectDetailHandler);
  app.patch(
    '/projects/:id',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description: 'Mengubah nama proyek yang dimiliki Creator',
        tags: ['Projects'],
        summary: 'Update nama proyek',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string', description: 'ID Proyek' },
          },
        },
        body: {
          type: 'object',
          required: ['project_name'],
          properties: {
            project_name: { type: 'string', minLength: 1, maxLength: 100, description: 'Nama proyek baru' },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              project: {
                type: 'object',
                properties: {
                  project_id: { type: 'number' },
                  user_id: { type: 'number' },
                  project_name: { type: 'string' },
                  resolution: { type: 'string' },
                  created_at: { type: 'string' },
                  updated_at: { type: 'string' },
                },
              },
            },
          },
          400: {
            type: 'object',
            properties: {
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
          403: {
            type: 'object',
            properties: {
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
          404: {
            type: 'object',
            properties: {
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
          422: {
            type: 'object',
            properties: {
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    updateProjectHandler
  );
  app.delete('/projects/:id', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, deleteProjectHandler);
  app.put('/projects/:id/ai-settings', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, updateAISettingsHandler);

  // Editor state (audio track edits, fades) (Creator Only)
  app.get('/projects/:id/editor-state', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, getEditorStateHandler);
  app.put('/projects/:id/editor-state', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, saveEditorStateHandler);

  // Upload & Stream A-Roll (Creator Only)
  app.post('/projects/:id/aroll', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, uploadARollHandler);
  app.get(
    '/projects/:id/aroll/stream',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      schema: {
        description: 'Menyajikan streaming file A-Roll video/audio dengan dukungan HTTP Range dan auth query token',
        tags: ['Upload'],
        summary: 'Stream media A-Roll',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['id'],
          properties: {
            id: { type: 'string', description: 'ID Proyek' },
          },
        },
        querystring: {
          type: 'object',
          properties: {
            token: { type: 'string', description: 'JWT token autentikasi alternatif untuk player video/audio' },
          },
        },
      },
    },
    streamARollHandler
  );

  // Pipeline Status & Manual stages (Creator Only)
  app.get('/projects/:id/pipeline-status', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, getPipelineStatusHandler);
  app.post('/projects/:id/keywords/extract', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, manualExtractKeywordsHandler);
  app.post('/projects/:id/broll/fetch', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, manualFetchBrollHandler);
  app.post('/projects/:id/timeline/sync', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, manualSyncTimelineHandler);

  // Uploaded B-Roll clips ("Klip saya") (Creator Only)
  app.post(
    '/projects/:id/user-clips',
    {
      preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership],
      config: { rateLimit: { max: 30, timeWindow: '1 hour' } },
    },
    uploadUserClipHandler,
  );
  app.get(
    '/projects/:id/user-clips',
    { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] },
    listUserClipsHandler,
  );
  app.get(
    '/user-clips/:clipId/stream',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    streamUserClipHandler,
  );
  app.get(
    '/user-clips/:clipId/thumbnail',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    thumbnailUserClipHandler,
  );
  app.patch(
    '/user-clips/:clipId',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    renameUserClipHandler,
  );
  app.delete(
    '/user-clips/:clipId',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    deleteUserClipHandler,
  );

  // Search (Creator Only)
  app.get('/search/broll', { preHandler: [authenticate, authorizeRole(['Creator'])] }, searchBrollHandler);
  app.get(
    '/search/broll/suggestions',
    {
      preHandler: [authenticate, authorizeRole(['Creator'])],
      config: { rateLimit: { max: 60, timeWindow: '1 hour' } },
    },
    suggestBrollKeywordsHandler,
  );
  app.post('/projects/:id/timeline/from-search', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, addTimelineFromSearchHandler);

  // B-Roll local playback (short-lived signed token; <video> cannot send Bearer)
  app.get(
    '/b-roll/:id/stream-token',
    { preHandler: [authenticate, authorizeRole(['Creator'])] },
    getBrollStreamTokenHandler,
  );
  app.get(
    '/b-roll/:id/stream',
    {
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
    },
    streamBrollHandler,
  );

  // Timeline (Creator Only)
  app.get('/projects/:id/timeline', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, getTimelineHandler);
  app.patch('/projects/:id/timeline/:edlId', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, patchTimelineHandler);
  app.delete(
    '/timeline/:edlId',
    {
      preHandler: [authenticate, authorizeRole(['Creator'])],
      schema: {
        description: 'Menghapus satu klip dari timeline EDL berdasarkan edlId',
        tags: ['Timeline'],
        summary: 'Hapus klip timeline',
        security: [{ Bearer: [] }],
        params: {
          type: 'object',
          required: ['edlId'],
          properties: {
            edlId: { type: 'string', description: 'ID klip EDL yang ingin dihapus' },
          },
        },
        response: {
          200: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              edl_id: { type: 'number' },
              message: { type: 'string' },
            },
          },
          403: {
            type: 'object',
            properties: {
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
          404: {
            type: 'object',
            properties: {
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    deleteTimelineHandler
  );
  app.post('/timeline/:edlId/regenerate', { preHandler: [authenticate, authorizeRole(['Creator'])] }, regenerateTimelineHandler);
  app.post('/timeline/local-asset', { preHandler: [authenticate, authorizeRole(['Creator'])] }, addLocalAssetTimelineHandler);

  // Export (Creator Only)
  app.get('/projects/:id/export/options', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, getExportOptionsHandler);
  app.get('/projects/:id/export/credits', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, getExportCreditsHandler);
  app.get('/projects/:id/export/credits/download', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, downloadExportCreditsHandler);
  app.post('/projects/:id/export/video', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, exportVideoHandler);
  app.get('/projects/:id/exports', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, getExportJobsHandler);
app.get('/exports/:jobId', { preHandler: [authenticate, authorizeRole(['Creator'])] }, getExportJobHandler);
  app.post('/exports/:jobId/cancel', { preHandler: [authenticate, authorizeRole(['Creator'])] }, cancelExportHandler);
  app.get('/exports/:jobId/download', { preHandler: [authenticate, authorizeRole(['Creator'])] }, downloadExportHandler);
  app.get('/projects/:id/export/timeline', { preHandler: [authenticate, authorizeRole(['Creator']), checkProjectOwnership] }, exportTimelineHandler);

  // Creator Assets Tab (Creator Only)
  app.get('/assets', { preHandler: [authenticate, authorizeRole(['Creator'])] }, getAssetsHandler);

  // Admin Assets (Admin Only)
  app.post('/admin/assets', { preHandler: [authenticate, authorizeRole(['Admin'])] }, createAssetHandler);
  app.get('/admin/assets', { preHandler: [authenticate, authorizeRole(['Admin'])] }, getAssetsHandler);
  app.put('/admin/assets/:id', { preHandler: [authenticate, authorizeRole(['Admin'])] }, updateAssetHandler);
  app.delete('/admin/assets/:id', { preHandler: [authenticate, authorizeRole(['Admin'])] }, deleteAssetHandler);

  // Admin API Keys (Admin Only)
  app.get('/admin/api-keys', { preHandler: [authenticate, authorizeRole(['Admin'])] }, getApiKeysHandler);
  app.post('/admin/api-keys', { preHandler: [authenticate, authorizeRole(['Admin'])] }, createApiKeyHandler);
  app.post('/admin/llm-check', { preHandler: [authenticate, authorizeRole(['Admin'])] }, checkLlmHealthHandler);

  // Multimodal Audio-Context B-Roll Matcher (Creator Only)
  registerAiBrollRoutes(app);

  // Auto subtitle (Whisper + optional Gemini cleanup) (Creator Only)
  registerSubtitleRoutes(app);
}



