import dotenv from 'dotenv';
dotenv.config({ override: true });
import { buildApp } from './app.js';
import { config } from './config/env.js';
import { verifySmtp } from './integrations/mailer.js';
import { checkFfmpeg } from './utils/ffmpeg.js';
import { startExportCleanup } from './services/exportService.js';
import { startPlanMaintenance } from './services/subscriptionService.js';
import fs from 'fs/promises';

async function start() {
  // Ensure storage directories exist
  await fs.mkdir(config.storageRoot, { recursive: true });

  // Verify SMTP readiness on startup
  await verifySmtp();

  // Verify FFmpeg availability for video export
  const ffmpeg = await checkFfmpeg();
  if (!ffmpeg.available) {
    console.warn(`[export] FFmpeg tidak ditemukan (${ffmpeg.binary}): ${ffmpeg.error}`);
    console.warn('[export] Ekspor video akan gagal sampai FFmpeg terpasang. Lihat README.');
  } else {
    console.log(`[export] FFmpeg tersedia: ${ffmpeg.version}`);
  }

  const app = await buildApp();
  startExportCleanup(app.log);
  startPlanMaintenance(app.log);

  try {
    await app.listen({ port: config.port, host: config.host });
    console.log(`Core API running at http://${config.host}:${config.port}`);
    console.log(`OpenAPI Swagger documentation at http://${config.host}:${config.port}/docs`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

start();

