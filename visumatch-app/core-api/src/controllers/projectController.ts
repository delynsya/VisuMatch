import { FastifyRequest, FastifyReply } from 'fastify';
import fs from 'fs/promises';
import path from 'path';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';
import { createProjectSchema, updateProjectSchema, updateAISettingsSchema } from '../schemas/index.js';
import { getQuotaForUser } from '../services/subscriptionService.js';
import {
  cleanupBrollAfterDeletion,
  collectProjectBrollIds,
} from '../services/brollStorageService.js';
import { removeTranscriptionCacheForProject } from '../services/transcriptionService.js';

export async function createProjectHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = createProjectSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { project_name, resolution } = parseResult.data;
  const userId = request.user!.userId;

  const quota = await getQuotaForUser(userId);
  if (quota.projects.used >= quota.projects.limit) {
    const planLabel = quota.plan === 'premium' ? 'Premium' : 'Free';
    throw new AppError(
      403,
      'PLAN_PROJECT_LIMIT',
      `Batas jumlah project paket ${planLabel} (${quota.projects.limit} project) sudah tercapai. Hapus project lama atau upgrade ke Premium.`,
    );
  }

  const project = await prisma.projects.create({
    data: {
      user_id: userId,
      project_name,
      resolution,
      ai_settings: {
        create: {
          language: 'id',
          sensitivity_level: 3,
        },
      },
      pipeline_status: {
        create: {
          stage: 'idle',
          status: 'idle',
        },
      },
    },
    include: {
      ai_settings: true,
      pipeline_status: true,
    },
  });

  return reply.status(201).send({ project });
}

export async function getProjectsHandler(request: FastifyRequest, reply: FastifyReply) {
  const userId = request.user!.userId;

  // Strict ownership: always filter by user_id = request.user.userId
  const projects = await prisma.projects.findMany({
    where: { user_id: userId },
    include: {
      ai_settings: true,
      pipeline_status: true,
      media_aroll: {
        select: {
          media_id: true,
          file_name: true,
          duration: true,
          uploaded_at: true,
        },
      },
    },
    orderBy: { updated_at: 'desc' },
  });

  return reply.send({ projects });
}

export async function getProjectDetailHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);

  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
    include: {
      ai_settings: true,
      pipeline_status: true,
      media_aroll: {
        include: {
          transcripts: {
            include: {
              keywords: true,
            },
          },
        },
      },
      timeline_edl: {
        include: {
          b_roll: true,
          asset: true,
          user_clip: true,
        },
        orderBy: [{ track_layer: 'asc' }, { start_pos: 'asc' }],
      },
    },
  });

  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  const mediaWithStream = project.media_aroll.map((m) => ({
    ...m,
    stream_url: `/api/v1/projects/${projectId}/aroll/stream`,
  }));

  return reply.send({
    project: {
      ...project,
      media_aroll: mediaWithStream,
    },
  });
}

export async function updateProjectHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);

  const parseResult = updateProjectSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { project_name } = parseResult.data;

  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
  });

  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  const updatedProject = await prisma.projects.update({
    where: { project_id: projectId },
    data: {
      project_name,
      updated_at: new Date(),
    },
  });

  return reply.send({ project: updatedProject });
}

export async function deleteProjectHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);

  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
  });

  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  // Delete physical files under storage /aroll/<projectId>/
  const projectStorageDir = path.join(config.storageRoot, 'aroll', String(projectId));
  try {
    await fs.rm(projectStorageDir, { recursive: true, force: true });
  } catch (err) {
    request.log.warn(`Could not delete physical directory: ${projectStorageDir}`);
  }

  // Uploaded clips live under storage/user-clips/<userId>/<projectId>/
  const userClipDir = path.join(
    config.storageRoot,
    'user-clips',
    String(project.user_id),
    String(projectId),
  );
  try {
    await fs.rm(userClipDir, { recursive: true, force: true });
  } catch (err) {
    request.log.warn(`Could not delete uploaded clip directory: ${userClipDir}`);
  }

  // Cached transcripts contain lyrics; remove them with the project.
  await removeTranscriptionCacheForProject(project.user_id, projectId);

  // Editor state (including stored subtitle sessions with lyrics) lives in
  // storage/project-editor/<id>.json and must not outlive the project.
  await fs
    .rm(path.join(config.storageRoot, 'project-editor', `${projectId}.json`), { force: true })
    .catch(() => undefined);

  // Delete timeline rows first so the user_clip FK (RESTRICT) cannot block
  // the project cascade when uploaded clips are still referenced.
  // Collect B-Roll references before the timeline rows disappear so their
  // downloaded files can be garbage-collected afterwards.
  const brollIds = await collectProjectBrollIds([projectId]).catch(() => []);

  await prisma.$transaction([
    prisma.timeline_EDL.deleteMany({ where: { project_id: projectId } }),
    prisma.projects.delete({ where: { project_id: projectId } }),
  ]);

  // Shared clips stay on disk while another project still references them.
  await cleanupBrollAfterDeletion(brollIds).catch((err) => {
    request.log.warn({ err, projectId }, 'B-Roll storage cleanup failed');
  });

  return reply.send({ success: true, message: 'Project deleted successfully' });
}

export async function updateAISettingsHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);

  const parseResult = updateAISettingsSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { language, sensitivity_level } = parseResult.data;

  const aiSettings = await prisma.aI_Settings.upsert({
    where: { project_id: projectId },
    update: { language, sensitivity_level },
    create: {
      project_id: projectId,
      language,
      sensitivity_level,
    },
  });

  return reply.send({ ai_settings: aiSettings });
}
