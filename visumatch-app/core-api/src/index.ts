import dotenv from 'dotenv';
dotenv.config({ override: true });
import { buildApp } from './app.js';
import { config } from './config/env.js';
import { verifySmtp } from './integrations/mailer.js';
import { startStartupLlmHealthCheck } from './services/llmHealthService.js';
import { startExportCleanup } from './services/exportService.js';
import fs from 'fs/promises';

async function start() {
  // Ensure storage directories exist
  await fs.mkdir(config.storageRoot, { recursive: true });

  // Verify SMTP readiness on startup
  await verifySmtp();

  const app = await buildApp();

  try {
    await app.listen({ port: config.port, host: config.host });
    console.log(`Core API running at http://${config.host}:${config.port}`);
    console.log(`OpenAPI Swagger documentation at http://${config.host}:${config.port}/docs`);
    // Non-blocking LLM model check: validates the active key from
    // API_Configurations via ai-service without delaying or failing startup.
    void startStartupLlmHealthCheck(app.log);
    startExportCleanup(app.log);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

start();
