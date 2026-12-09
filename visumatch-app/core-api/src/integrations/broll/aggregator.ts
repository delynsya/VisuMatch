import { config } from '../../config/env.js';
import { providerPriority } from './types.js';
import type { AggregatedBrollSearch, BrollSourceTask, NormalizedBrollClip } from './types.js';

export interface AggregateOptions {
  timeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function dedupeKey(clip: NormalizedBrollClip): string {
  const id = String(clip.id || '').trim();
  if (id) return `id:${id.toLowerCase()}`;
  const url = String(clip.preview_url || '').split('?')[0].toLowerCase();
  return url ? `url:${url}` : '';
}

/**
 * Merge provider results without duplicates and order them by the default
 * source priority (Pixabay, Pexels, Wikimedia, Internet Archive).
 */
export function dedupeAndOrder(clips: NormalizedBrollClip[]): NormalizedBrollClip[] {
  const seen = new Set<string>();
  const unique: NormalizedBrollClip[] = [];

  for (const clip of clips) {
    const key = dedupeKey(clip);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    unique.push(clip);
  }

  return unique
    .map((clip, index) => ({ clip, index }))
    .sort((a, b) => {
      const priorityDiff = providerPriority(a.clip.provider) - providerPriority(b.clip.provider);
      return priorityDiff !== 0 ? priorityDiff : a.index - b.index;
    })
    .map((entry) => entry.clip);
}

/**
 * Run every source in isolation. A failing or slow source never fails the
 * whole search: it only contributes a warning so the UI can mark that source.
 */
export async function aggregateBrollSources(
  tasks: BrollSourceTask[],
  options: AggregateOptions = {},
): Promise<AggregatedBrollSearch> {
  const timeoutMs = options.timeoutMs ?? config.brollHttpTimeoutMs;
  const settled = await Promise.allSettled(
    tasks.map((task) => withTimeout(task.run(), timeoutMs, task.name)),
  );

  const collected: NormalizedBrollClip[] = [];
  const warnings: string[] = [];
  const failedSources: string[] = [];

  settled.forEach((outcome, index) => {
    const task = tasks[index];
    if (outcome.status === 'fulfilled') {
      collected.push(...(outcome.value || []));
      return;
    }

    failedSources.push(task.name);
    const message = String(outcome.reason?.message || outcome.reason || 'unknown error');
    if (task.name === 'stock') {
      if (message === 'EXTERNAL_PROVIDER_NOT_CONFIGURED') {
        warnings.push('EXTERNAL_PROVIDER_NOT_CONFIGURED');
      } else {
        warnings.push(`EXTERNAL_SEARCH_FAILED: ${message}`);
      }
    } else {
      warnings.push(`SOURCE_FAILED:${task.name}`);
    }
  });

  return {
    results: dedupeAndOrder(collected),
    warnings: Array.from(new Set(warnings)),
    failedSources,
  };
}
