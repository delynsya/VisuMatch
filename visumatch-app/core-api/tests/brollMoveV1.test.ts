import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  timelineFromSearchSchema,
  localAssetTimelineSchema,
} from '../src/schemas/index.js';

// Minimal in-memory timeline for the move-to-V1 handler.
const store = {
  rows: [] as any[],
  projects: new Set<number>(),
};

vi.mock('../src/utils/prisma.js', () => {
  const timeline_EDL = {
    findMany: async ({ where }: any = {}) =>
      store.rows
        .filter((row) => (where?.project_id == null || row.project_id === where.project_id))
        .map((row) => ({
          ...row,
          b_roll: row._b_roll || null,
        })),
    update: async ({ where, data }: any) => {
      const row = store.rows.find((r) => r.edl_id === where.edl_id);
      if (row) Object.assign(row, data);
      return row;
    },
  };
  const projects = {
    update: async ({ where }: any) => ({ project_id: where.project_id }),
  };
  const tx = { timeline_EDL, projects };
  return {
    prisma: {
      timeline_EDL,
      projects,
      $transaction: async (fn: any) => fn(tx),
    },
  };
});

import {
  moveAutoBrollToV1Handler,
  undoMoveAutoBrollHandler,
} from '../src/controllers/aiBrollController.js';
import { clearUndoSnapshots } from '../src/services/brollUndoStore.js';

function fakeReply() {
  const reply: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      reply.statusCode = code;
      return reply;
    },
    send(payload: unknown) {
      reply.body = payload;
      return reply;
    },
  };
  return reply;
}

function seed(edl_id: number, track: string, start: number, end: number, origin: 'auto' | 'manual') {
  store.rows.push({
    edl_id,
    project_id: 1,
    track_layer: track,
    start_pos: start,
    end_pos: end,
    b_roll_id: edl_id,
    asset_id: null,
    user_clip_id: null,
    _b_roll: { b_roll_id: edl_id, origin, mood: origin === 'auto' ? 'high energy' : null },
  });
}

describe('Manual timeline placement defaults to V1', () => {
  it('search add defaults to V1 when no track is given', () => {
    const parsed = timelineFromSearchSchema.parse({ source: 'internal', asset_id: 1, start_pos: 0 });
    expect(parsed.track_layer).toBe('V1');
  });

  it('local asset add defaults to V1 when no track is given', () => {
    const parsed = localAssetTimelineSchema.parse({ asset_id: 1, start_pos: 0, end_pos: 5 });
    expect(parsed.track_layer).toBe('V1');
  });

  it('keeps an explicitly provided track (user-selected V2)', () => {
    const parsed = timelineFromSearchSchema.parse({
      source: 'internal',
      asset_id: 1,
      start_pos: 0,
      track_layer: 'V2',
    });
    expect(parsed.track_layer).toBe('V2');
  });
});

describe('Move auto clips to V1 (legacy projects)', () => {
  beforeEach(() => {
    clearUndoSnapshots();
    store.rows = [];
    store.projects = new Set([1]);
  });

  it('moves only auto clips with a free V1 gap and skips conflicts', async () => {
    // V1 already has a clip at 0-10.
    seed(1, 'V1', 0, 10, 'auto');
    // Auto clip on V2 with a free gap on V1 -> moved.
    seed(2, 'V2', 20, 25, 'auto');
    // Auto clip on V2 overlapping V1 0-10 -> skipped.
    seed(3, 'V2', 5, 8, 'auto');
    // Manual clip on V2 -> never moved.
    seed(4, 'V2', 30, 35, 'manual');

    const reply = fakeReply();
    await moveAutoBrollToV1Handler({ params: { id: '1' }, body: {} } as any, reply);

    expect(reply.body.moved).toBe(1);
    expect(reply.body.skipped).toBe(1);
    const byId = Object.fromEntries(store.rows.map((r) => [r.edl_id, r.track_layer]));
    expect(byId[2]).toBe('V1');
    expect(byId[3]).toBe('V2'); // conflict skipped
    expect(byId[4]).toBe('V2'); // manual untouched
  });

  it('can undo the move back to the original track', async () => {
    seed(2, 'V2', 20, 25, 'auto');
    const reply = fakeReply();
    await moveAutoBrollToV1Handler({ params: { id: '1' }, body: {} } as any, reply);
    expect(store.rows.find((r) => r.edl_id === 2)?.track_layer).toBe('V1');
    const token = reply.body.undo_token;
    expect(token).toBeTruthy();

    const undoReply = fakeReply();
    await undoMoveAutoBrollHandler(
      { params: { id: '1' }, body: { token } } as any,
      undoReply,
    );
    expect(undoReply.body.restored).toBe(1);
    expect(store.rows.find((r) => r.edl_id === 2)?.track_layer).toBe('V2');
  });

  it('reports zero moves when nothing is on V2+', async () => {
    seed(1, 'V1', 0, 10, 'auto');
    const reply = fakeReply();
    await moveAutoBrollToV1Handler({ params: { id: '1' }, body: {} } as any, reply);
    expect(reply.body.moved).toBe(0);
    expect(reply.body.undo_token).toBeNull();
  });
});
