import crypto from 'crypto';

/**
 * In-memory snapshot of the last auto-B-Roll generation so a replace can be
 * undone. Deliberately small and TTL-bounded: it only needs to survive long
 * enough for the user to press "Urungkan" after a generation.
 */

export interface DeletedTimelineRow {
  track_layer: string;
  start_pos: number;
  end_pos: number;
  b_roll_id: number | null;
  asset_id: number | null;
  user_clip_id: number | null;
}

export interface UndoSnapshot {
  projectId: number;
  createdAt: number;
  deleted: DeletedTimelineRow[];
  createdEdlIds: number[];
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;
const store = new Map<string, UndoSnapshot>();

// Separate store for "move auto clips to V1" so it does not collide with the
// generate/undo snapshot above.
export interface MoveSnapshot {
  projectId: number;
  createdAt: number;
  moves: { edl_id: number; from_track: string }[];
}

const moveStore = new Map<string, MoveSnapshot>();

function prune(now = Date.now(), ttlMs = DEFAULT_TTL_MS): void {
  for (const [token, snapshot] of store) {
    if (now - snapshot.createdAt > ttlMs) store.delete(token);
  }
}

export function saveUndoSnapshot(
  snapshot: Omit<UndoSnapshot, 'createdAt'>,
  ttlMs = DEFAULT_TTL_MS,
): string {
  prune(Date.now(), ttlMs);
  const token = crypto.randomUUID();
  store.set(token, { ...snapshot, createdAt: Date.now() });
  return token;
}

/**
 * Return and consume a snapshot. Returns null when the token is unknown, was
 * already used, expired, or belongs to a different project.
 */
export function takeUndoSnapshot(
  token: string,
  projectId: number,
  ttlMs = DEFAULT_TTL_MS,
): UndoSnapshot | null {
  prune(Date.now(), ttlMs);
  const key = String(token || '').trim();
  if (!key) return null;
  const snapshot = store.get(key);
  if (!snapshot) return null;
  if (snapshot.projectId !== projectId) return null;
  store.delete(key);
  return snapshot;
}

/** Test helper. */
export function clearUndoSnapshots(): void {
  store.clear();
  moveStore.clear();
}

export function saveMoveSnapshot(
  snapshot: Omit<MoveSnapshot, 'createdAt'>,
  ttlMs = DEFAULT_TTL_MS,
): string {
  const now = Date.now();
  for (const [token, entry] of moveStore) {
    if (now - entry.createdAt > ttlMs) moveStore.delete(token);
  }
  const token = crypto.randomUUID();
  moveStore.set(token, { ...snapshot, createdAt: now });
  return token;
}

/** Return and consume a move snapshot (null when unknown/expired/other project). */
export function takeMoveSnapshot(
  token: string,
  projectId: number,
  ttlMs = DEFAULT_TTL_MS,
): MoveSnapshot | null {
  const now = Date.now();
  for (const [key, entry] of moveStore) {
    if (now - entry.createdAt > ttlMs) moveStore.delete(key);
  }
  const key = String(token || '').trim();
  if (!key) return null;
  const snapshot = moveStore.get(key);
  if (!snapshot) return null;
  if (snapshot.projectId !== projectId) return null;
  moveStore.delete(key);
  return snapshot;
}
