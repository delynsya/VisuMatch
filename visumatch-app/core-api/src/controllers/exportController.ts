import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { exportTimelineSchema, exportVideoSchema } from '../schemas/index.js';
import { AppError } from '../utils/errors.js';
import { checkFfmpeg } from '../utils/ffmpeg.js';
import {
  enqueueExportJob,
  cancelExportJob,
  inspectExportRequest,
  estimateExportMs,
  guardExportResolution,
  ratioFromProjectResolution,
  dimensionsFor,
  sanitizeExportFileName,
  type ExportResolution,
} from '../services/exportService.js';
import {
  assertHeavyQueueCapacity,
  getHeavyQueueInfo,
  HeavyQueueFullError,
} from '../services/heavyQueue.js';
import { getEffectivePlanForUser, getQuotaForUser } from '../services/subscriptionService.js';
import {
  collectCreditItems,
  collectCreditWarnings,
  formatCreditHtml,
  formatCreditText,
} from '../services/creditsService.js';

const FFMPEG_MISSING_MESSAGE =
  'FFmpeg tidak ditemukan di server. Pasang FFmpeg dan pastikan ada di PATH, atau set FFMPEG_PATH. Lihat README untuk cara pasang di Windows.';

function parseProjectId(raw: string): number {
  const projectId = parseInt(raw, 10);
  if (Number.isNaN(projectId)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'Project ID must be a valid number');
  }
  return projectId;
}

function parseJobId(raw: string): number {
  const jobId = parseInt(raw, 10);
  if (Number.isNaN(jobId)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'Job ID must be a valid number');
  }
  return jobId;
}

async function getPlanForUser(userId: number): Promise<'free' | 'premium'> {
  return getEffectivePlanForUser(userId);
}

export async function getExportOptionsHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseProjectId(id);

  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
    select: { project_id: true, project_name: true, resolution: true },
  });
  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  const plan = await getPlanForUser(request.user!.userId);
  const quota = await getQuotaForUser(request.user!.userId);
  const ratio = ratioFromProjectResolution(project.resolution);
  const dims720 = dimensionsFor(ratio, '720p');
  const dims1080 = dimensionsFor(ratio, '1080p');
  const inspection = await inspectExportRequest(projectId, request.log);
  const defaultResolution = inspection.limits.defaultResolution;
  const allow1080 = plan === 'premium' && inspection.limits.maxResolution === '1080p';

  return reply.send({
    plan,
    ratio,
    format: 'mp4',
    watermark: plan === 'free',
    upgrade_available: plan === 'free',
    quota,
    project_name: project.project_name,
    default_resolution: defaultResolution,
    default_file_name: sanitizeExportFileName(
      `${project.project_name}-${defaultResolution}`,
      project.project_name,
    ),
    limits: {
      max_duration_sec: inspection.limits.maxDurationSec,
      max_resolution: inspection.limits.maxResolution,
      max_clips: inspection.limits.maxClips,
      max_layers: inspection.limits.maxLayers,
      max_text_clips: inspection.limits.maxTextClips,
    },
    project_stats: inspection.stats,
    warnings: inspection.violations,
    resolutions: [
      {
        value: '720p',
        width: dims720.width,
        height: dims720.height,
        allowed: true,
      },
      {
        value: '1080p',
        width: dims1080.width,
        height: dims1080.height,
        allowed: allow1080,
        note: allow1080 ? null : 'Dibatasi oleh batas server.',
      },
    ],
  });
}

export async function exportVideoHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseProjectId(id);

  const parseResult = exportVideoSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { resolution, file_name } = parseResult.data;

  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
    select: { project_id: true, project_name: true, resolution: true },
  });
  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  const inspection = await inspectExportRequest(projectId, request.log);
  if (inspection.violations.length > 0) {
    throw new AppError(422, 'EXPORT_LIMITS_EXCEEDED', inspection.violations.join(' '));
  }

  const plan = await getPlanForUser(request.user!.userId);
  if (plan === 'free' && resolution !== '720p') {
    throw new AppError(
      403,
      'PLAN_RESOLUTION_NOT_ALLOWED',
      'Akun free hanya dapat mengekspor 720p dengan watermark. Upgrade ke Premium untuk 1080p tanpa watermark.',
    );
  }

  const guarded = guardExportResolution(resolution, inspection.limits);
  const effectiveResolution: ExportResolution = guarded.resolution;
  const adjustmentNotice = guarded.adjusted
    ? `Resolusi 1080p diturunkan otomatis ke 720p karena batas maksimum server (${inspection.limits.maxResolution}).`
    : null;

  const quota = await getQuotaForUser(request.user!.userId);
  if (quota.exports_today.used >= quota.exports_today.limit) {
    const planLabel = plan === 'premium' ? 'Premium' : 'Free';
    throw new AppError(
      403,
      'PLAN_EXPORT_LIMIT',
      `Batas ekspor harian paket ${planLabel} (${quota.exports_today.limit} ekspor) sudah tercapai. Coba lagi besok atau upgrade ke Premium.`,
    );
  }

  try {
    assertHeavyQueueCapacity();
  } catch (err) {
    if (err instanceof HeavyQueueFullError) {
      throw new AppError(503, 'HEAVY_QUEUE_FULL', err.message);
    }
    throw err;
  }

  const ffmpeg = await checkFfmpeg();
  if (!ffmpeg.available) {
    request.log.error(
      { binary: ffmpeg.binary, error: ffmpeg.error },
      'FFmpeg is not available on this server',
    );
    throw new AppError(503, 'FFMPEG_NOT_FOUND', FFMPEG_MISSING_MESSAGE);
  }

  const ratio = ratioFromProjectResolution(project.resolution);
  const watermark = plan === 'free';
  const fallbackName = `${project.project_name}-${effectiveResolution}`;
  const safeFileName = sanitizeExportFileName(file_name || fallbackName, fallbackName);
  const bitrate = effectiveResolution === '1080p' ? '8M' : '5M';

  const job = await prisma.exportJob.create({
    data: {
      project_id: projectId,
      type: 'video',
      resolution: effectiveResolution,
      ratio,
      bitrate,
      status: 'queued',
      progress: 0,
      file_name: safeFileName,
      watermark,
    },
  });

  enqueueExportJob(job.job_id, request.log, estimateExportMs(inspection.stats.durationSec));
  request.log.info(
    {
      jobId: job.job_id,
      projectId,
      plan,
      resolution: effectiveResolution,
      resolutionAdjusted: guarded.adjusted,
      ratio,
      watermark,
    },
    'Export job queued',
  );

  return reply.status(202).send({
    jobId: job.job_id,
    adjusted_resolution: guarded.adjusted ? effectiveResolution : null,
    notice: adjustmentNotice,
    queue: getHeavyQueueInfo(`export:${job.job_id}`),
    job: {
      ...job,
      download_available: false,
    },
  });
}

export async function getExportJobHandler(request: FastifyRequest, reply: FastifyReply) {
  const { jobId } = request.params as { jobId: string };
  const id = parseJobId(jobId);

  const job = await prisma.exportJob.findUnique({
    where: { job_id: id },
    include: {
      project: { select: { user_id: true } },
    },
  });

  if (!job) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Export job not found');
  }
  if (job.project.user_id !== request.user!.userId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this export job');
  }

  const { project, ...jobData } = job;
  void project;

  return reply.send({
    job: {
      ...jobData,
      download_available: Boolean(jobData.file_path),
      queue: getHeavyQueueInfo(`export:${jobData.job_id}`),
    },
  });
}

export async function cancelExportHandler(request: FastifyRequest, reply: FastifyReply) {
  const { jobId } = request.params as { jobId: string };
  const id = parseJobId(jobId);

  const job = await prisma.exportJob.findUnique({
    where: { job_id: id },
    include: { project: { select: { user_id: true } } },
  });
  if (!job) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Export job not found');
  }
  if (job.project.user_id !== request.user!.userId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this export job');
  }
  if (job.status !== 'queued' && job.status !== 'rendering') {
    throw new AppError(
      409,
      'EXPORT_NOT_CANCELLABLE',
      'Ekspor ini sudah selesai atau tidak sedang berjalan.',
    );
  }

  await cancelExportJob(id);
  const updated = await prisma.exportJob.findUnique({ where: { job_id: id } });
  return reply.send({
    job: updated
      ? {
          ...updated,
          download_available: Boolean(updated.file_path),
          queue: getHeavyQueueInfo(`export:${id}`),
        }
      : null,
  });
}

export async function getExportJobsHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseProjectId(id);

  const jobs = await prisma.exportJob.findMany({
    where: { project_id: projectId },
    orderBy: { created_at: 'desc' },
    take: 50,
  });

  return reply.send({
    jobs: jobs.map((job) => ({
      ...job,
      download_available: Boolean(job.file_path),
      queue:
        job.status === 'queued' || job.status === 'rendering'
          ? getHeavyQueueInfo(`export:${job.job_id}`)
          : null,
    })),
  });
}

export async function downloadExportHandler(request: FastifyRequest, reply: FastifyReply) {
  const { jobId } = request.params as { jobId: string };
  const id = parseJobId(jobId);

  const job = await prisma.exportJob.findUnique({
    where: { job_id: id },
    include: {
      project: { select: { user_id: true } },
    },
  });

  if (!job) {
    throw new AppError(404, 'JOB_NOT_FOUND', 'Export job not found');
  }
  if (job.project.user_id !== request.user!.userId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this export job');
  }
  if (!job.file_path) {
    throw new AppError(
      410,
      'EXPORT_FILE_EXPIRED',
      'File ekspor sudah dibersihkan dari server. Jalankan ekspor ulang untuk mengunduh file baru.',
    );
  }

  const root = path.resolve(config.storageRoot);
  const absolutePath = path.resolve(root, job.file_path);
  if (absolutePath !== root && !absolutePath.startsWith(`${root}${path.sep}`)) {
    throw new AppError(403, 'FORBIDDEN', 'Invalid export file path');
  }

  let stat;
  try {
    stat = await fsp.stat(absolutePath);
  } catch {
    throw new AppError(
      410,
      'EXPORT_FILE_EXPIRED',
      'File ekspor sudah tidak tersedia di server. Jalankan ekspor ulang untuk mengunduh file baru.',
    );
  }

  const downloadName = String(job.file_name || `visumatch-export-${job.job_id}.mp4`)
    .replace(/["\r\n]/g, '_');

  reply.header('Content-Type', 'video/mp4');
  reply.header('Content-Length', stat.size);
  reply.header('Content-Disposition', `attachment; filename="${downloadName}"`);
  reply.header('Cache-Control', 'no-store');

  return reply.send(fs.createReadStream(absolutePath));
}

async function loadProjectCredits(projectId: number) {
  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
    select: {
      project_name: true,
      timeline_edl: {
        select: {
          b_roll: {
            select: {
              b_roll_id: true,
              title: true,
              creator: true,
              license_name: true,
              license_url: true,
              source_page_url: true,
              provider: true,
              attribution_required: true,
              share_alike: true,
              public_domain: true,
              search_query: true,
            },
          },
        },
      },
    },
  });

  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  const rows = (project.timeline_edl || [])
    .map((clip) => clip.b_roll)
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  const items = collectCreditItems(rows);
  return {
    project_name: project.project_name,
    items,
    text: formatCreditText(project.project_name, items),
    html: formatCreditHtml(project.project_name, items),
    warnings: collectCreditWarnings(items),
  };
}

export async function getExportCreditsHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseProjectId(id);
  const credits = await loadProjectCredits(projectId);
  return reply.send(credits);
}

export async function downloadExportCreditsHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseProjectId(id);
  const credits = await loadProjectCredits(projectId);

  const baseName = String(credits.project_name || 'visumatch')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, '-')
    .slice(0, 80);
  const fileName = `${baseName || 'visumatch'}-kredit.txt`;

  reply.header('Content-Type', 'text/plain; charset=utf-8');
  reply.header('Content-Disposition', `attachment; filename="${fileName}"`);
  reply.header('Cache-Control', 'no-store');
  return reply.send(credits.text);
}

export async function exportTimelineHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);

  const parseResult = exportTimelineSchema.safeParse(request.query);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { format } = parseResult.data;

  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
    include: {
      media_aroll: true,
      timeline_edl: {
        include: { b_roll: true, asset: true, user_clip: true },
        orderBy: [{ track_layer: 'asc' }, { start_pos: 'asc' }],
      },
    },
  });

  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  if (format === 'edl') {
    // Generate CMX3600 EDL
    let edlContent = `TITLE: ${project.project_name.toUpperCase()}\nFCM: NON-DROP FRAME\n\n`;
    project.timeline_edl.forEach((clip, index) => {
      const eventNum = String(index + 1).padStart(3, '0');
      const reel = clip.b_roll ? 'BROLL' : clip.user_clip ? 'UPLD' : 'ASSET';
      const track = clip.track_layer === 'V2' ? 'V' : clip.track_layer;

      const formatTime = (secs: number) => {
        const h = Math.floor(secs / 3600);
        const m = Math.floor((secs % 3600) / 60);
        const s = Math.floor(secs % 60);
        const f = Math.floor((secs % 1) * 25);
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
      };

      const srcIn = formatTime(0);
      const srcOut = formatTime(clip.end_pos - clip.start_pos);
      const dstIn = formatTime(clip.start_pos);
      const dstOut = formatTime(clip.end_pos);

      edlContent += `${eventNum}  ${reel}    ${track}     C        ${srcIn} ${srcOut} ${dstIn} ${dstOut}\n`;
      const clipName = clip.b_roll
        ? clip.b_roll.search_query
        : clip.user_clip?.display_name || clip.asset?.title || 'Clip';
      edlContent += `* FROM CLIP NAME: ${clipName}\n\n`;
    });

    reply.header('Content-Type', 'text/plain');
    reply.header('Content-Disposition', `attachment; filename="${project.project_name}.edl"`);
    return reply.send(edlContent);
  }

  // Final Cut Pro XML (FCPXML/Premiere-compatible)
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5">\n`;
  xml += `  <project>\n    <name>${project.project_name}</name>\n    <children>\n      <sequence>\n        <name>${project.project_name}</name>\n        <media>\n          <video>\n            <track>\n`;

  project.timeline_edl.forEach((clip, index) => {
    const clipName = clip.b_roll
      ? clip.b_roll.search_query
      : clip.user_clip?.display_name || clip.asset?.title || 'Clip';
    const clipUrl = clip.b_roll
      ? clip.b_roll.source_url
      : clip.user_clip?.file_path || clip.asset?.file_path || '';
    const startFrame = Math.round(clip.start_pos * 25);
    const endFrame = Math.round(clip.end_pos * 25);

    xml += `              <clipitem id="clipitem-${index + 1}">\n`;
    xml += `                <name>${clipName}</name>\n`;
    xml += `                <start>${startFrame}</start>\n`;
    xml += `                <end>${endFrame}</end>\n`;
    xml += `                <file id="file-${index + 1}">\n`;
    xml += `                  <name>${clipName}</name>\n`;
    xml += `                  <pathurl>${clipUrl}</pathurl>\n`;
    xml += `                </file>\n`;
    xml += `              </clipitem>\n`;
  });

  xml += `            </track>\n          </video>\n        </media>\n      </sequence>\n    </children>\n  </project>\n</xmeml>\n`;

  reply.header('Content-Type', 'application/xml');
  reply.header('Content-Disposition', `attachment; filename="${project.project_name}.xml"`);
  return reply.send(xml);
}
