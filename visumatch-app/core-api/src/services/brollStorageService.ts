import fsp from 'fs/promises';
import path from 'path';
import { prisma } from '../utils/prisma.js';
import { config } from '../config/env.js';

const BROLL_ROOT = path.join(config.storageRoot, 'broll');
const TEMP_DIR_NAME = '.tmp';

interface BrollRef {
  b_roll_id: number;
  storage_path: string | null;
  preview_path: string | null;
}

export function brollRootDir(): string {
  return BROLL_ROOT;
}

export async function collectProjectBrollIds(projectIds: number[]): Promise<number[]> {
  if (!projectIds.length) return [];
  const rows = await prisma.timeline_EDL.findMany({
    where: { project_id: { in: projectIds }, b_roll_id: { not: null } },
    select: { b_roll_id: true },
    distinct: ['b_roll_id'],
  });
  return rows
    .map((row) => row.b_roll_id)
    .filter((id): id is number => typeof id === 'number');
}

/**
 * Delete B-Roll catalog rows that are no longer referenced by any timeline.
 * Shared rows stay alive while at least one other project still uses them.
 */
export async function deleteUnreferencedBrollRows(brollIds: number[]): Promise<number> {
  let deleted = 0;
  for (const brollId of Array.from(new Set(brollIds))) {
    const ref = await prisma.timeline_EDL.findFirst({
      where: { b_roll_id: brollId },
      select: { edl_id: true },
    });
    if (ref) continue;
    try {
      await prisma.external_BRoll.delete({ where: { b_roll_id: brollId } });
      deleted += 1;
    } catch {
      // Row may already be gone; ignore.
    }
  }
  return deleted;
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  const files: string[] = [];
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === TEMP_DIR_NAME) continue;
      files.push(...(await listFilesRecursive(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Remove files under storage/broll that no External_BRoll row references.
 * Because downloaded clips are content-addressed and shared, this is the only
 * safe way to delete them: never delete a file that a row still points to.
 */
export async function removeOrphanBrollFiles(): Promise<number> {
  let rows: BrollRef[];
  try {
    rows = await prisma.external_BRoll.findMany({
      where: { OR: [{ storage_path: { not: null } }, { preview_path: { not: null } }] },
      select: { b_roll_id: true, storage_path: true, preview_path: true },
    });
  } catch {
    // Table/columns unavailable (migration not applied): do not delete files.
    return 0;
  }

  const root = path.resolve(BROLL_ROOT);
  const referenced = new Set<string>();
  for (const row of rows) {
    for (const relative of [row.storage_path, row.preview_path]) {
      if (!relative) continue;
      referenced.add(path.resolve(config.storageRoot, relative));
    }
  }

  const files = await listFilesRecursive(root);
  let removed = 0;
  for (const file of files) {
    const absolute = path.resolve(file);
    if (absolute !== root && !absolute.startsWith(`${root}${path.sep}`)) continue;
    if (referenced.has(absolute)) continue;
    try {
      await fsp.rm(absolute, { force: true });
      removed += 1;
    } catch {
      // Best-effort cleanup.
    }
  }

  // Remove empty provider directories left behind.
  try {
    const entries = await fsp.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === TEMP_DIR_NAME) continue;
      const dir = path.join(root, entry.name);
      const remaining = await fsp.readdir(dir).catch(() => ['keep']);
      if (remaining.length === 0) await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  } catch {
    // ignore
  }

  return removed;
}

/**
 * Cleanup entry point for project/account deletion. Call with the B-Roll ids
 * collected BEFORE the timeline rows are deleted.
 */
export async function cleanupBrollAfterDeletion(brollIds: number[]): Promise<void> {
  await deleteUnreferencedBrollRows(brollIds).catch(() => 0);
  await removeOrphanBrollFiles().catch(() => 0);
}
