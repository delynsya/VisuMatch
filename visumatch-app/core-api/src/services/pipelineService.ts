import path from 'path';
import { prisma } from '../utils/prisma.js';
import { aiClient } from '../integrations/aiClient.js';
import { decrypt } from '../utils/crypto.js';
import { config } from '../config/env.js';
import { debugLog } from '../utils/debugLog.js';

export class PipelineService {
  async getLlmApiKey(): Promise<string | undefined> {
    const configRow = await prisma.aPI_Configurations.findFirst({
      where: {
        provider_name: { in: ['gemini', 'openai', 'llm'] },
        is_active: true,
      },
      // Always use the newest active row, never a stale/inactive one.
      orderBy: { config_id: 'desc' },
    });

    if (!configRow) {
      debugLog('llm-key', 'key tidak ditemukan (tidak ada baris API_Configurations aktif)');
      return undefined;
    }

    try {
      const decrypted = decrypt(configRow.api_key).trim();
      if (!decrypted) {
        debugLog('llm-key', 'key gagal didekripsi', {
          config_id: configRow.config_id,
          reason: 'hasil kosong',
        });
        return undefined;
      }
      debugLog('llm-key', 'key ditemukan', { config_id: configRow.config_id });
      return decrypted;
    } catch {
      // Never log the stored value or the encryption key.
      debugLog('llm-key', 'key gagal didekripsi', { config_id: configRow.config_id });
      return undefined;
    }
  }

  async runPipeline(projectId: number): Promise<void> {
    // Stage tracker helper
    const setStatus = async (stage: string, status: 'processing' | 'completed' | 'failed', errorMessage?: string) => {
      await prisma.pipelineStatus.upsert({
        where: { project_id: projectId },
        update: { stage, status, error_message: errorMessage || null },
        create: { project_id: projectId, stage, status, error_message: errorMessage || null },
      });
    };

    try {
      // 1. Get project, media, and settings
      const project = await prisma.projects.findUnique({
        where: { project_id: projectId },
        include: {
          media_aroll: { orderBy: { uploaded_at: 'desc' }, take: 1 },
          ai_settings: true,
        },
      });

      if (!project || project.media_aroll.length === 0) {
        await setStatus('init', 'failed', 'Project or A-Roll media not found');
        return;
      }

      const media = project.media_aroll[0];
      const language = project.ai_settings?.language || 'id';
      const aspectRatio =
        project.resolution === '720p' ? '9:16' : project.resolution === '1:1' ? '1:1' : '16:9';

      debugLog('pipeline', 'runPipeline delegated to audio-context matcher (title + mood + lyrics)', {
        projectId,
        mediaFile: media.file_name,
        mediaPath: media.file_path,
        language,
        aspectRatio,
      });

      // The upload flow now uses the multimodal audio-context matcher instead
      // of the legacy transcribe -> keyword -> fetch chain (which could fall
      // back to canned/mock nature keywords).
      await setStatus('transcribe', 'processing');
      const { audioContextMatcher } = await import('./audioContextMatcher.js');
      const absoluteFilePath = path.resolve(config.storageRoot, media.file_path);

      const result = await audioContextMatcher.match({
        projectId,
        absoluteFilePath,
        relativeFilePath: media.file_path,
        originalFileName: media.file_name,
        aspectRatio,
        durationHint: media.duration || 60,
        language,
      });

      debugLog('pipeline', 'audio-context matcher finished', {
        song_title: result.analysis.song_title,
        mood: result.analysis.mood,
        llm_source: result.analysis.llm_source,
        segments: result.analysis.segments.length,
        clips: result.clips.length,
      });

      await setStatus('completed', 'completed');
    } catch (err: any) {
      console.error('Pipeline execution error:', err);
      await setStatus('failed', 'failed', err.message || 'Pipeline failed');
    }
  }

  // Trigger stages independently for manual endpoints
  async runTranscribe(projectId: number, language?: string) {
    const project = await prisma.projects.findUnique({
      where: { project_id: projectId },
      include: { media_aroll: { orderBy: { uploaded_at: 'desc' }, take: 1 }, ai_settings: true },
    });
    if (!project || project.media_aroll.length === 0) throw new Error('A-Roll media not found');
    const media = project.media_aroll[0];
    const res = await aiClient.transcribe(
      media.file_path,
      language || project.ai_settings?.language || 'id'
    );
    
    await prisma.transcripts.deleteMany({ where: { media_id: media.media_id } });
    for (const seg of res.segments) {
      await prisma.transcripts.create({
        data: {
          media_id: media.media_id,
          text_content: seg.text,
          start_time: seg.start,
          end_time: seg.end,
        },
      });
    }

    return res;
  }

  async runExtractKeywords(projectId: number): Promise<void> {
    const project = await prisma.projects.findUnique({
      where: { project_id: projectId },
      include: {
        media_aroll: {
          orderBy: { uploaded_at: 'desc' },
          take: 1,
          include: { transcripts: true },
        },
        ai_settings: true,
      },
    });
    if (!project || project.media_aroll.length === 0) throw new Error('A-Roll media not found');
    const transcripts = project.media_aroll[0].transcripts;
    const llmKey = await this.getLlmApiKey();

    const res = await aiClient.extractKeywords(
      transcripts.map((t) => ({ start: t.start_time, end: t.end_time, text: t.text_content })),
      project.ai_settings?.language || 'id',
      project.ai_settings?.sensitivity_level || 3,
      llmKey
    );

    for (const kw of res.keywords) {
      const tr = transcripts[kw.segment_index] || transcripts[0];
      if (tr) {
        await prisma.extracted_Keywords.create({
          data: {
            transcript_id: tr.transcript_id,
            keyword: kw.keyword.slice(0, 50),
          },
        });
      }
    }
  }
}

export const pipelineService = new PipelineService();
