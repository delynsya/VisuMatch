import { FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../utils/prisma.js';
import { aiClient } from '../integrations/aiClient.js';
import { dynamicExternalSearchProvider } from '../integrations/externalSearchProvider.js';
import { AppError } from '../utils/errors.js';
import { patchTimelineSchema, regenerateTimelineSchema, localAssetTimelineSchema } from '../schemas/index.js';
import { decrypt } from '../utils/crypto.js';
import { config } from '../config/env.js';
import {
  buildBroadenedQueries,
  getRelevanceMetrics,
  isRelevantBrollResult,
  rankBrollResults,
} from '../services/brollRelevance.js';
import { getDisambiguation } from '../services/queryDisambiguation.js';
import {
  buildAutoUsage,
  clipIdentityKey,
  incrementUsage,
  pickLeastUsedCandidate,
} from '../services/brollSelection.js';
import type { BRollSearchResult } from '../integrations/pexelsClient.js';
import {
  ensureLocalBrollClip,
  isLocalBrollProvider,
} from '../services/brollAssetService.js';

export async function getTimelineHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id } = request.params as { id: string };
  const projectId = parseInt(id, 10);

  const timeline = await prisma.timeline_EDL.findMany({
    where: { project_id: projectId },
    include: {
      b_roll: true,
      asset: true,
      user_clip: true,
    },
    orderBy: [{ track_layer: 'asc' }, { start_pos: 'asc' }],
  });

  return reply.send({ timeline });
}

export async function patchTimelineHandler(request: FastifyRequest, reply: FastifyReply) {
  const { id, edlId } = request.params as { id: string; edlId: string };
  const projectId = parseInt(id, 10);
  const edlItemId = parseInt(edlId, 10);

  const parseResult = patchTimelineSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const existing = await prisma.timeline_EDL.findUnique({
    where: { edl_id: edlItemId },
    include: { project: { include: { media_aroll: { orderBy: { uploaded_at: 'desc' }, take: 1 } } } },
  });

  if (!existing || existing.project_id !== projectId) {
    throw new AppError(404, 'EDL_NOT_FOUND', 'Timeline item not found');
  }

  const arollDuration = existing.project.media_aroll[0]?.duration || 3600;
  const newStart = parseResult.data.start_pos !== undefined ? parseResult.data.start_pos : existing.start_pos;
  const newEnd = parseResult.data.end_pos !== undefined ? parseResult.data.end_pos : existing.end_pos;
  const newTrack = parseResult.data.track_layer || existing.track_layer;

  if (newStart >= newEnd) {
    throw new AppError(422, 'INVALID_POSITION', 'End position must be strictly greater than start position');
  }

  if (newEnd > arollDuration) {
    throw new AppError(422, 'INVALID_POSITION', 'End position exceeds A-Roll duration');
  }

  // Check overlap excluding itself
  const overlappingClips = await prisma.timeline_EDL.findMany({
    where: {
      project_id: projectId,
      track_layer: newTrack,
      edl_id: { not: edlItemId },
      AND: [
        { start_pos: { lt: newEnd } },
        { end_pos: { gt: newStart } },
      ],
    },
  });

  if (overlappingClips.length > 0) {
    return reply.status(409).send({
      error: {
        code: 'TIMELINE_OVERLAP',
        message: 'Modified clip overlaps with existing clip on the same track',
        conflicts: overlappingClips,
      },
    });
  }

  const updated = await prisma.timeline_EDL.update({
    where: { edl_id: edlItemId },
    data: {
      start_pos: newStart,
      end_pos: newEnd,
      track_layer: newTrack,
    },
    include: {
      b_roll: true,
      asset: true,
      user_clip: true,
    },
  });

  await prisma.projects.update({
    where: { project_id: projectId },
    data: { updated_at: new Date() },
  });

  return reply.send({ timeline_item: updated });
}

export async function regenerateTimelineHandler(request: FastifyRequest, reply: FastifyReply) {
  const { edlId } = request.params as { edlId: string };
  const edlItemId = parseInt(edlId, 10);

  if (isNaN(edlItemId)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'edlId must be a valid number');
  }

  const parseResult = regenerateTimelineSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const edlItem = await prisma.timeline_EDL.findUnique({
    where: { edl_id: edlItemId },
    include: {
      b_roll: true,
      project: {
        include: {
          ai_settings: true,
          media_aroll: {
            include: { transcripts: true },
          },
        },
      },
    },
  });

  if (!edlItem) {
    throw new AppError(404, 'EDL_NOT_FOUND', 'Timeline item not found');
  }

  // Ownership check: Creator can only regenerate their own project clips
  if (edlItem.project.user_id !== request.user!.userId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this timeline item');
  }

  const directPreviewUrl = parseResult.data.preview_url;
  if (directPreviewUrl) {
    const directQuery =
      (parseResult.data.search_query || parseResult.data.keyword || 'b-roll').trim().slice(0, 100);
    const provider = parseResult.data.provider || 'pixabay';

    let newBRoll;
    if (isLocalBrollProvider(provider)) {
      if (!parseResult.data.external_id) {
        throw new AppError(400, 'MISSING_EXTERNAL_ID', 'ID klip sumber wajib dikirim.');
      }
      newBRoll = await ensureLocalBrollClip({
        provider,
        externalId: parseResult.data.external_id,
        externalFile: parseResult.data.external_file || null,
        searchQuery: directQuery,
      });
    } else {
      newBRoll = await prisma.external_BRoll.create({
        data: {
          source_url: directPreviewUrl.slice(0, 1000),
          provider,
          search_query: directQuery,
          origin: 'auto',
          external_id: parseResult.data.external_id
            ? String(parseResult.data.external_id).slice(0, 255)
            : null,
          tags:
            Array.isArray(parseResult.data.tags) && parseResult.data.tags.length > 0
              ? parseResult.data.tags.join(', ').slice(0, 2000)
              : null,
        },
      });
    }

    const updated = await prisma.timeline_EDL.update({
      where: { edl_id: edlItemId },
      data: { b_roll_id: newBRoll.b_roll_id, asset_id: null },
      include: { b_roll: true, asset: true, user_clip: true },
    });

    return reply.send({
      message: 'Timeline clip replaced with selected alternative',
      keyword: directQuery,
      timeline_item: updated,
    });
  }

  let searchQuery = parseResult.data.keyword;

  if (!searchQuery) {
    // Find transcript segment matching start_pos
    const transcript = edlItem.project.media_aroll[0]?.transcripts?.find(
      (t) => t.start_time <= edlItem.start_pos && t.end_time >= edlItem.start_pos
    );
    const segmentText = transcript?.text_content || 'Pemandangan alam';
    const prevKeyword = edlItem.b_roll?.search_query || 'video';

    // Retrieve LLM api key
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

    const alt = await aiClient.suggestAlternative(
      segmentText,
      prevKeyword,
      edlItem.project.ai_settings?.language || 'id',
      llmApiKey
    );
    searchQuery = alt.search_query_en || alt.keyword;
  }

  // Search active external provider. Broadened candidates are only accepted
  // when the result still matches the ORIGINAL keyword, so fallback phrases
  // cannot replace an empty search with unrelated clips.
  const queries = [searchQuery, ...buildBroadenedQueries(searchQuery)].slice(0, 5);
  const { negatives } = getDisambiguation(searchQuery);
  let chosen: BRollSearchResult | null = null;
  let usedQuery = searchQuery;
  let usedScore = 0;

  // "Ganti B-Roll" is part of the auto-generated flow: do not introduce a clip
  // that already appears maxReuse times elsewhere on the SAME track (auto clips
  // now live on V1). Manual clips (without an origin=auto marker) are ignored
  // by buildAutoUsage.
  const maxReuse = Math.max(1, Math.floor(Number(config.brollAutoMaxReuse) || 2));
  const existingAutoClips = await prisma.timeline_EDL.findMany({
    where: {
      project_id: edlItem.project.project_id,
      track_layer: edlItem.track_layer || 'V1',
      b_roll_id: { not: null },
      edl_id: { not: edlItemId },
    },
    include: { b_roll: true },
  });
  const usage = buildAutoUsage(
    existingAutoClips.map((row) => ({
      provider: row.b_roll?.provider,
      external_id: row.b_roll?.external_id,
      source_url: row.b_roll?.source_url,
      origin: row.b_roll?.origin,
      mood: row.b_roll?.mood,
    })),
  );

  for (const query of queries) {
    let results: BRollSearchResult[] = [];
    try {
      results = await dynamicExternalSearchProvider.search(query, 1, 12, 'landscape');
    } catch (err) {
      if (query === searchQuery) {
        throw new AppError(500, 'PROVIDER_ERROR', 'Failed to search video provider');
      }
      break;
    }

    const relevant = (results || []).filter((result) =>
      isRelevantBrollResult(searchQuery, result, { negatives }),
    );
    if (relevant.length === 0) continue;

    const ranked = rankBrollResults(searchQuery, relevant);
    const candidates = ranked
      .map((entry) => ({
        item: entry.result,
        score: entry.score,
        key: clipIdentityKey({
          provider: entry.result.provider,
          externalId: entry.result.id,
          url: entry.result.preview_url,
        }),
      }))
      .filter((entry) => Boolean(entry.key));

    const best = pickLeastUsedCandidate(candidates, usage, maxReuse);
    if (!best) continue;

    chosen = best.item;
    usedQuery = query;
    usedScore = getRelevanceMetrics(
      searchQuery,
      best.item.tags?.length ? best.item.tags : [best.item.title],
    ).coverage;
    incrementUsage(usage, best.key);
    break;
  }

  if (!chosen) {
    throw new AppError(
      404,
      'VIDEO_NOT_FOUND',
      'Tidak ada video yang relevan untuk kata kunci tersebut. Coba kata kunci lain.',
    );
  }

  const newBRoll = await prisma.external_BRoll.create({
    data: {
      source_url: chosen.preview_url.slice(0, 1000),
      provider: chosen.provider || 'pexels',
      search_query: usedQuery.slice(0, 100),
      origin: 'auto',
      external_id: chosen.id ? String(chosen.id).slice(0, 255) : null,
      tags:
        Array.isArray(chosen.tags) && chosen.tags.length > 0
          ? chosen.tags.join(', ').slice(0, 2000)
          : null,
    },
  });

  const updated = await prisma.timeline_EDL.update({
    where: { edl_id: edlItemId },
    data: {
      b_roll_id: newBRoll.b_roll_id,
      asset_id: null,
    },
    include: {
      b_roll: true,
      asset: true,
      user_clip: true,
    },
  });

  return reply.send({
    message: 'Timeline clip regenerated successfully',
    keyword: usedQuery,
    relevance_score: usedScore,
    timeline_item: updated,
  });
}

export async function deleteTimelineHandler(request: FastifyRequest, reply: FastifyReply) {
  const { edlId } = request.params as { edlId: string };
  const edlItemId = parseInt(edlId, 10);

  if (isNaN(edlItemId)) {
    throw new AppError(400, 'INVALID_PARAMETER', 'edlId must be a valid number');
  }

  const existing = await prisma.timeline_EDL.findUnique({
    where: { edl_id: edlItemId },
    include: { project: true },
  });

  if (!existing) {
    throw new AppError(404, 'EDL_NOT_FOUND', 'Timeline item not found');
  }

  // Check project ownership: Creator can only delete within their own project
  if (existing.project.user_id !== request.user?.userId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have access to this timeline item');
  }

  await prisma.timeline_EDL.delete({
    where: { edl_id: edlItemId },
  });

  await prisma.projects.update({
    where: { project_id: existing.project_id },
    data: { updated_at: new Date() },
  });

  return reply.status(200).send({
    success: true,
    edl_id: edlItemId,
    message: 'Timeline item deleted successfully',
  });
}

export async function addLocalAssetTimelineHandler(request: FastifyRequest, reply: FastifyReply) {
  const parseResult = localAssetTimelineSchema.safeParse(request.body);
  if (!parseResult.success) {
    throw parseResult.error;
  }

  const { asset_id, start_pos, end_pos, track_layer } = parseResult.data;

  const asset = await prisma.internal_Assets.findUnique({
    where: { asset_id },
  });

  if (!asset) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Internal asset not found');
  }

  // Default project: find latest active project of the user
  const userProject = await prisma.projects.findFirst({
    where: { user_id: request.user!.userId },
    orderBy: { updated_at: 'desc' },
  });

  if (!userProject) {
    throw new AppError(404, 'PROJECT_NOT_FOUND', 'No active project found for current user');
  }

  if (end_pos <= start_pos) {
    throw new AppError(422, 'INVALID_POSITION', 'End position must be greater than start position');
  }

  const timelineItem = await prisma.timeline_EDL.create({
    data: {
      project_id: userProject.project_id,
      track_layer,
      start_pos,
      end_pos,
      asset_id,
      b_roll_id: null,
    },
    include: {
      asset: true,
    },
  });

  return reply.status(201).send({ timeline_item: timelineItem });
}
