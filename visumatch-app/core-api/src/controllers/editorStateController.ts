import { FastifyRequest, FastifyReply } from 'fastify';
import fsp from 'fs/promises';
import path from 'path';
import { config } from '../config/env.js';
import { AppError } from '../utils/errors.js';

const MAX_STATE_BYTES = 2 * 1024 * 1024;

function stateFilePath(projectId: number): string {
  return path.join(config.storageRoot, 'project-editor', `${projectId}.json`);
}

function parseProjectId(raw: string): number {
  const projectId = parseInt(raw, 10);
  if (Number.isNaN(projectId)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'Project ID must be a valid number');
  }
  return projectId;
}

export async function getEditorStateHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseProjectId(id);

  try {
    const raw = await fsp.readFile(stateFilePath(projectId), 'utf8');
    return reply.send({ state: JSON.parse(raw) });
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      return reply.send({ state: null });
    }
    throw new AppError(500, 'EDITOR_STATE_READ_FAILED', 'Gagal membaca state editor proyek');
  }
}

export async function saveEditorStateHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseProjectId(id);

  const body = request.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError(422, 'INVALID_EDITOR_STATE', 'State editor harus berupa objek JSON');
  }

  const serialized = JSON.stringify(body);
  if (serialized.length > MAX_STATE_BYTES) {
    throw new AppError(413, 'EDITOR_STATE_TOO_LARGE', 'State editor melebihi batas 2 MB');
  }

  const filePath = stateFilePath(projectId);
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, serialized, 'utf8');

  return reply.send({ success: true, project_id: projectId });
}
