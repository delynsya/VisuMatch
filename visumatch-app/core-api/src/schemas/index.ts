import { z } from 'zod';

export const registerSchema = z.object({
  username: z
    .string()
    .min(3, 'Username must be at least 3 characters')
    .max(50, 'Username cannot exceed 50 characters')
    .regex(/^[a-zA-Z0-9_]+$/, 'Username must be alphanumeric or underscore'),
  email: z.string().email('Invalid email address').max(255),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/^(?=.*[a-zA-Z])(?=.*\d)/, 'Password must contain both letters and numbers'),
});

export const verifyEmailSchema = z.object({
  email: z.string().email('Invalid email address'),
  code: z.string().min(1, 'Verification code is required'),
});

export const resendCodeSchema = z.object({
  email: z.string().email('Invalid email address'),
});

export const loginSchema = z.object({
  username: z.string().optional(),
  email: z.string().optional(),
  password: z.string().min(1, 'Password is required'),
}).refine((data) => data.username || data.email, {
  message: 'Username or email is required',
  path: ['username'],
});

export const createProjectSchema = z.object({
  project_name: z.string().trim().min(1, 'Project name is required').max(100, 'Project name cannot exceed 100 characters'),
  resolution: z.string().default('1080p'),
});

export const updateProjectSchema = z.object({
  project_name: z.string().trim().min(1, 'Project name is required').max(100, 'Project name cannot exceed 100 characters'),
});

export const updateAISettingsSchema = z.object({
  language: z.string().min(2).max(10).default('id'),
  sensitivity_level: z.number().int().min(1).max(5).default(3),
});

export const searchBrollSchema = z.object({
  q: z.string().trim().min(1, 'Query cannot be empty').max(100, 'Query must be under 100 characters'),
  source: z
    .enum([
      'all',
      'external',
      'internal',
      'pixabay',
      'pexels',
      'wikimedia',
      'internet_archive',
    ])
    .default('all'),
  page: z.coerce.number().int().min(1, 'Page must be at least 1').default(1),
  per_page: z.coerce.number().int().min(3, 'per_page must be at least 3').max(200, 'per_page cannot exceed 200').default(12),
  orientation: z.enum(['landscape', 'portrait', 'square']).default('landscape'),
});

export const searchSuggestionsSchema = z.object({
  q: z
    .string()
    .trim()
    .min(2, 'Query must be at least 2 characters')
    .max(100, 'Query must be under 100 characters'),
});

export const timelineFromSearchSchema = z.object({
  source: z.enum(['external', 'internal', 'user_clip']),
  provider: z.string().optional(),
  external_id: z.string().optional(),
  external_file: z.string().max(1000).optional(),
  thumbnail_url: z.string().url().optional(),
  title: z.string().max(255).optional(),
  tags: z.array(z.string()).optional(),
  asset_id: z.number().int().optional(),
  user_clip_id: z.number().int().optional(),
  preview_url: z.string().url().optional(),
  q: z.string().optional(),
  start_pos: z.number().min(0, 'Start position must be non-negative'),
  end_pos: z.number().positive().optional(),
  track_layer: z.string().default('V2'),
});

export const renameUserClipSchema = z.object({
  display_name: z
    .string()
    .trim()
    .min(1, 'Nama klip wajib diisi')
    .max(150, 'Nama klip maksimal 150 karakter'),
});

export const patchTimelineSchema = z.object({
  start_pos: z.number().min(0).optional(),
  end_pos: z.number().positive().optional(),
  track_layer: z.string().optional(),
});

export const regenerateTimelineSchema = z.object({
  keyword: z.string().optional(),
  preview_url: z.string().url().optional(),
  provider: z.string().optional(),
  external_id: z.string().optional(),
  external_file: z.string().max(1000).optional(),
  tags: z.array(z.string()).optional(),
  search_query: z.string().optional(),
});

export const localAssetTimelineSchema = z.object({
  asset_id: z.number().int(),
  start_pos: z.number().min(0),
  end_pos: z.number().positive(),
  track_layer: z.string().default('V2'),
});

export const createAssetSchema = z.object({
  title: z.string({ required_error: 'title is required' }).min(1, 'title is required').max(100),
  description: z.string().optional().default(''),
  tags: z.string().optional().default(''),
});

export const updateAssetSchema = z.object({
  title: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  tags: z.string().optional(),
});

export const createApiKeySchema = z.object({
  provider_name: z.string().min(1).max(50),
  api_key: z.string().min(1).max(255),
  is_active: z.boolean().default(true),
});

export const exportTimelineSchema = z.object({
  format: z.enum(['xml', 'edl']).default('xml'),
});

export const exportVideoSchema = z.object({
  resolution: z.enum(['720p', '1080p']),
  file_name: z.string().trim().min(1, 'Nama file wajib diisi').max(120, 'Nama file maksimal 120 karakter').optional(),
  format: z.literal('mp4').default('mp4'),
});

const strongPasswordSchema = z
  .string()
  .min(8, 'Kata sandi minimal 8 karakter')
  .max(128, 'Kata sandi maksimal 128 karakter')
  .regex(/^(?=.*[a-zA-Z])(?=.*\d)/, 'Kata sandi harus memuat kombinasi huruf dan angka');

export const updateProfileSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username minimal 3 karakter')
    .max(50, 'Username maksimal 50 karakter')
    .regex(/^[a-zA-Z0-9_]+$/, 'Username hanya boleh berisi huruf, angka, atau garis bawah'),
});

export const changePasswordSchema = z.object({
  current_password: z.string().min(1, 'Kata sandi saat ini wajib diisi'),
  new_password: strongPasswordSchema,
});

export const changeEmailCurrentSchema = z.object({
  current_email: z.string().trim().email('Format email tidak valid').max(255),
});

export const changeEmailRequestSchema = z.object({
  current_email: z.string().trim().email('Format email tidak valid').max(255),
  new_email: z.string().trim().email('Format email tidak valid').max(255),
});

export const changeEmailVerifySchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Kode verifikasi harus 6 digit angka'),
});

export const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Kata sandi wajib diisi'),
});

export const billingCheckoutSchema = z.object({
  months: z.number().int().refine((value) => [1, 2, 3].includes(value), {
    message: 'Durasi paket harus 1, 2, atau 3 bulan',
  }),
  auto_renew: z.boolean().default(false),
});

const midtransAmount = z.union([z.string(), z.number()]).transform((value) => String(value));

export const billingNotificationSchema = z.object({
  order_id: z.string().min(1).max(64),
  status_code: z.union([z.string(), z.number()]).transform((value) => String(value)),
  gross_amount: midtransAmount,
  signature_key: z.string().min(1),
  transaction_status: z.string().min(1),
  fraud_status: z.string().optional().nullable(),
  transaction_id: z.string().optional().nullable(),
  payment_type: z.string().optional().nullable(),
});

