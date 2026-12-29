import { Hono } from 'hono';
import { getDb, mapSoilRow, newId, nowIso, touchTree } from '../db/client.js';
import { DEFAULT_STAGE_STATES } from '../../shared/types.js';
import { loadTreeDetail } from './trees.js';

export const soilRoutes = new Hono();

soilRoutes.get('/soil', (c) => {
  const { db } = getDb();
  const treeId = c.req.query('treeId');
  const rows = treeId
    ? (db
        .prepare('SELECT * FROM soil_sparks WHERE tree_id = ? OR tree_id IS NULL ORDER BY created_at DESC')
        .all(treeId) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM soil_sparks ORDER BY created_at DESC')
        .all() as Array<Record<string, unknown>>);

  return c.json(rows.map(mapSoilRow));
});

soilRoutes.post('/soil', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json()) as {
    treeId?: string | null;
    topic: string;
    summary?: string;
    surprisingFact?: string;
    connectionNote?: string;
    status?: 'exploring' | 'saved' | 'skipped';
  };

  const topic = (body.topic ?? '').trim();
  if (!topic) return c.json({ error: '请填写土壤探索主题' }, 400);

  const id = newId('soil');
  const now = nowIso();
  db.prepare(
    `INSERT INTO soil_sparks (
      id, tree_id, topic, summary, surprising_fact, connection_note, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    body.treeId ?? null,
    topic,
    (body.summary ?? '').trim(),
    (body.surprisingFact ?? '').trim(),
    (body.connectionNote ?? '').trim(),
    body.status ?? 'saved',
    now,
  );

  if (body.treeId) touchTree(db, body.treeId);
  const row = db.prepare('SELECT * FROM soil_sparks WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return c.json(mapSoilRow(row), 201);
});

soilRoutes.patch('/soil/:sparkId', async (c) => {
  const { db } = getDb();
  const sparkId = c.req.param('sparkId');
  const existing = db.prepare('SELECT * FROM soil_sparks WHERE id = ?').get(sparkId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return c.json({ error: '找不到该土壤记录' }, 404);

  const cur = mapSoilRow(existing);
  const body = (await c.req.json()) as Partial<{
    topic: string;
    summary: string;
    surprisingFact: string;
    connectionNote: string;
    status: 'exploring' | 'saved' | 'sprouted' | 'skipped';
  }>;

  db.prepare(
    `UPDATE soil_sparks SET topic = ?, summary = ?, surprising_fact = ?, connection_note = ?, status = ? WHERE id = ?`,
  ).run(
    body.topic ?? cur.topic,
    body.summary ?? cur.summary,
    body.surprisingFact ?? cur.surprisingFact,
    body.connectionNote ?? cur.connectionNote,
    body.status ?? cur.status,
    sparkId,
  );

  const updated = db.prepare('SELECT * FROM soil_sparks WHERE id = ?').get(sparkId) as Record<
    string,
    unknown
  >;
  return c.json(mapSoilRow(updated));
});

soilRoutes.delete('/soil/:sparkId', (c) => {
  const { db } = getDb();
  const sparkId = c.req.param('sparkId');
  const res = db.prepare('DELETE FROM soil_sparks WHERE id = ?').run(sparkId);
  if (res.changes === 0) return c.json({ error: '找不到该土壤记录' }, 404);
  return c.json({ ok: true });
});

soilRoutes.post('/soil/:sparkId/sprout', (c) => {
  const { db } = getDb();
  const sparkId = c.req.param('sparkId');
  const existing = db.prepare('SELECT * FROM soil_sparks WHERE id = ?').get(sparkId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return c.json({ error: '找不到该土壤种子' }, 404);

  const spark = mapSoilRow(existing);
  const treeId = newId('tree');
  const now = nowIso();

  db.prepare(
    `INSERT INTO trees (
      id, title, topic, root_goal, root_deadline, root_project,
      root_stuck_points_json, current_stage, stage_states_json,
      cycle_count, created_at, updated_at, last_active_at
    ) VALUES (?, ?, ?, '', '', '', '[]', 'roots', ?, 1, ?, ?, ?)`,
  ).run(treeId, spark.topic, spark.topic, JSON.stringify(DEFAULT_STAGE_STATES), now, now, now);

  db.prepare(`UPDATE soil_sparks SET status = 'sprouted', sprouted_tree_id = ? WHERE id = ?`).run(
    treeId,
    sparkId,
  );

  return c.json(loadTreeDetail(db, treeId), 201);
});
