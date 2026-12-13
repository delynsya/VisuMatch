import { FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { searchService } from '../services/searchService.js';
import { suggestKeywordsForQuery } from '../services/searchSuggestions.js';
import { searchBrollSchema, searchSuggestionsSchema, timelineFromSearchSchema } from '../schemas/index.js';
import { AppError } from '../utils/errors.js';
import { decrypt } from '../utils/crypto.js';
import {
  ensureLocalBrollClip,
  isLocalBrollProvider,
} from '../services/brollAssetService.js';

export async function searchBrollHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = searchBrollSchema.safeParse(request.query);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { q, source, page, per_page, orientation } = parseResult.data;

  // Retrieve LLM api key if available for query normalization
  let llmApiKey: string | undefined;
  const configRow = await prisma.aPI_Configurations.findFirst({
    where: { provider_name: { in: ['gemini', 'openai', 'llm'] }, is_active: true },
    orderBy: { config_id: 'desc' },
  });
  if (configRow) {
    try {
      llmApiKey = decrypt(configRow.api_key);
    } catch {
      llmApiKey = configRow.api_key;
    }
  }

  const result = await searchService.searchBroll({
    query: q,
    source,
    page,
    perPage: per_page,
    orientation,
    language: 'id',
    llmApiKey,
  });

  return reply.send(result);
}

export async function suggestBrollKeywordsHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = searchSuggestionsSchema.safeParse(request.query);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  // Never fail the user's search because suggestions are unavailable: the
  // service returns [] on missing key / AI failure.
  const keywords = await suggestKeywordsForQuery(parseResult.data.q);
  return reply.send({ keywords });
}

export async function addTimelineFromSearchHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);

  const parseResult = timelineFromSearchSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const data = parseResult.data;
  // Manual add defaults to V1 (the user's base video track). V2+ is only used
  // when the client explicitly passes the track the user added/selected.
  const trackLayer = data.track_layer || 'V1';
  const startPos = data.start_pos;
  let endPos = data.end_pos;

  // Get project & A-Roll duration to validate boundaries
  const project = await prisma.projects.findUnique({
    where: { project_id: projectId },
    include: { media_aroll: { orderBy: { uploaded_at: 'desc' }, take: 1 } },
  });

  if (!project) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'Project not found');
  }

  const arollDuration = project.media_aroll[0]?.duration || 3600;

  if (startPos >= arollDuration) {
    throw new AppError(422, 'INVALID_POSITION', 'Start position cannot exceed A-Roll duration');
  }

  if (endPos === undefined) {
    // Default 5 seconds or clipped to aroll duration
    endPos = Math.min(startPos + 5.0, arollDuration);
  }

  if (endPos <= startPos) {
    throw new AppError(422, 'INVALID_POSITION', 'End position must be greater than start position');
  }

  if (endPos > arollDuration) {
    endPos = arollDuration;
  }

  // Check overlap on the same track
  const overlappingClips = await prisma.timeline_EDL.findMany({
    where: {
      project_id: projectId,
      track_layer: trackLayer,
      AND: [
        { start_pos: { lt: endPos } },
        { end_pos: { gt: startPos } },
      ],
    },
  });

  if (overlappingClips.length > 0) {
    return reply.status(409).send({
      error: {
        code: 'TIMELINE_OVERLAP',
        message: 'Clip overlaps with existing clip on the same track',
        conflicts: overlappingClips,
      },
    });
  }

  let bRollId: number | null = null;
  let assetId: number | null = null;
  let userClipId: number | null = null;

  if (data.source === 'external') {
    let resolvedProvider = data.provider || 'pexels';
    if (!data.provider) {
      // If not passed explicitly, determine from active config
      const activeConfigs = await prisma.aPI_Configurations.findMany({
        where: {
          provider_name: { in: ['pexels', 'pixabay'] },
          is_active: true,
        },
      });
      const names = activeConfigs.map((c) => c.provider_name.toLowerCase());
      if (names.includes('pexels')) {
        resolvedProvider = 'pexels';
      } else if (names.includes('pixabay')) {
        resolvedProvider = 'pixabay';
      }
    }

    if (isLocalBrollProvider(resolvedProvider)) {
      if (!data.external_id) {
        throw new AppError(400, 'MISSING_EXTERNAL_ID', 'ID klip sumber wajib dikirim.');
      }
      // Download synchronously to server storage and store license metadata.
      // The browser-supplied preview_url is intentionally ignored here.
      const localRow = await ensureLocalBrollClip({
        provider: resolvedProvider,
        externalId: data.external_id,
        externalFile: data.external_file || null,
        searchQuery: data.q || '',
      });
      bRollId = localRow.b_roll_id;
    } else {
      const externalBRoll = await prisma.external_BRoll.create({
        data: {
          source_url: data.preview_url || '',
          provider: resolvedProvider,
          search_query: data.q || '',
          external_id: data.external_id ? String(data.external_id).slice(0, 255) : null,
          tags:
            Array.isArray(data.tags) && data.tags.length > 0
              ? data.tags.join(', ').slice(0, 2000)
              : null,
        },
      });
      bRollId = externalBRoll.b_roll_id;
    }
  } else if (data.source === 'internal') {
    if (!data.asset_id) {
      throw new AppError(400, 'MISSING_ASSET_ID', 'asset_id is required for internal source');
    }
    const asset = await prisma.internal_Assets.findUnique({
      where: { asset_id: data.asset_id },
    });
    if (!asset) {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'Internal asset not found');
    }
    assetId = asset.asset_id;
  } else if (data.source === 'user_clip') {
    if (!data.user_clip_id) {
      throw new AppError(400, 'MISSING_USER_CLIP_ID', 'user_clip_id is required for user_clip source');
    }
    const userClip = await prisma.userClip.findUnique({
      where: { clip_id: data.user_clip_id },
    });
    if (
      !userClip ||
      userClip.user_id !== request.user!.userId ||
      userClip.project_id !== projectId
    ) {
      throw new AppError(404, 'CLIP_NOT_FOUND', 'Klip unggahan tidak ditemukan');
    }
    userClipId = userClip.clip_id;
  }

  const timelineItem = await prisma.timeline_EDL.create({
    data: {
      project_id: projectId,
      track_layer: trackLayer,
      start_pos: startPos,
      end_pos: endPos,
      b_roll_id: bRollId,
      asset_id: assetId,
      user_clip_id: userClipId,
    },
    include: {
      b_roll: true,
      asset: true,
      user_clip: true,
    },
  });

  // Update project updated_at
  await prisma.projects.update({
    where: { project_id: projectId },
    data: { updated_at: new Date() },
  });

  return reply.status(201).send({ timeline_item: timelineItem });
}
