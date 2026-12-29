import { Hono } from 'hono';
import { getDb, mapPruningRow, newId, nowIso, touchTree } from '../db/client.js';
import { loadTreeDetail } from './trees.js';
import { completeOnce, getRawSettings, isAIConfigured } from '../ai/providers.js';
import { buildCritiqueDecomposePrompt } from '../ai/prompts.js';
import { extractJsonObject } from '../ai/structured.js';

export const pruningRoutes = new Hono();

pruningRoutes.post('/trees/:id/pruning', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json()) as {
    nodeId?: string | null;
    source?: 'ai_redteam' | 'human_feedback';
    beforeText?: string;
    critiqueRaw?: string;
    weaknessSummary: string;
    verifyMethod?: string;
    afterText?: string;
    resolved?: boolean;
  };

  const weakness = (body.weaknessSummary ?? '').trim();
  if (!weakness) return c.json({ error: '请填写发现的弱点或误区' }, 400);

  const id = newId('prune');
  const now = nowIso();
  const resolved = Boolean(body.resolved);

  db.prepare(
    `INSERT INTO pruning_records (
      id, tree_id, node_id, source, before_text, critique_raw,
      weakness_summary, verify_method, after_text, resolved, created_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    treeId,
    body.nodeId ?? null,
    body.source === 'human_feedback' ? 'human_feedback' : 'ai_redteam',
    (body.beforeText ?? '').trim(),
    (body.critiqueRaw ?? '').trim(),
    weakness,
    (body.verifyMethod ?? '').trim(),
    (body.afterText ?? '').trim(),
    resolved ? 1 : 0,
    now,
    resolved ? now : null,
  );

  touchTree(db, treeId);
  const created = db
    .prepare('SELECT * FROM pruning_records WHERE id = ?')
    .get(id) as Record<string, unknown>;
  return c.json(mapPruningRow(created), 201);
});

pruningRoutes.patch('/pruning/:recordId', async (c) => {
  const { db } = getDb();
  const recordId = c.req.param('recordId');
  const existing = db
    .prepare('SELECT * FROM pruning_records WHERE id = ?')
    .get(recordId) as Record<string, unknown> | undefined;
  if (!existing) return c.json({ error: '找不到该修剪记录' }, 404);

  const cur = mapPruningRow(existing);
  const body = (await c.req.json()) as Partial<{
    nodeId: string | null;
    beforeText: string;
    critiqueRaw: string;
    weaknessSummary: string;
    verifyMethod: string;
    afterText: string;
    resolved: boolean;
  }>;

  const nextResolved = body.resolved !== undefined ? body.resolved : cur.resolved;
  const resolvedAt =
    nextResolved && !cur.resolved ? nowIso() : !nextResolved ? null : cur.resolvedAt;

  db.prepare(
    `UPDATE pruning_records SET
      node_id = ?, before_text = ?, critique_raw = ?, weakness_summary = ?,
      verify_method = ?, after_text = ?, resolved = ?, resolved_at = ?
     WHERE id = ?`,
  ).run(
    body.nodeId !== undefined ? body.nodeId : cur.nodeId,
    body.beforeText !== undefined ? body.beforeText : cur.beforeText,
    body.critiqueRaw !== undefined ? body.critiqueRaw : cur.critiqueRaw,
    body.weaknessSummary !== undefined ? body.weaknessSummary : cur.weaknessSummary,
    body.verifyMethod !== undefined ? body.verifyMethod : cur.verifyMethod,
    body.afterText !== undefined ? body.afterText : cur.afterText,
    nextResolved ? 1 : 0,
    resolvedAt,
    recordId,
  );

  touchTree(db, cur.treeId);
  const updated = db
    .prepare('SELECT * FROM pruning_records WHERE id = ?')
    .get(recordId) as Record<string, unknown>;
  return c.json(mapPruningRow(updated));
});

pruningRoutes.delete('/pruning/:recordId', (c) => {
  const { db } = getDb();
  const recordId = c.req.param('recordId');
  const existing = db
    .prepare('SELECT tree_id FROM pruning_records WHERE id = ?')
    .get(recordId) as { tree_id: string } | undefined;
  if (!existing) return c.json({ error: '找不到该修剪记录' }, 404);
  db.prepare('DELETE FROM pruning_records WHERE id = ?').run(recordId);
  touchTree(db, existing.tree_id);
  return c.json({ ok: true });
});

pruningRoutes.post('/trees/:id/pruning/parse-feedback', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json()) as {
    beforeText?: string;
    critiqueRaw: string;
  };
  const critiqueRaw = (body.critiqueRaw ?? '').trim();
  if (!critiqueRaw) return c.json({ error: '请先粘贴收到的外部批评或反馈原文' }, 400);

  const settings = getRawSettings(db);
  const now = nowIso();
  const createdIds: string[] = [];

  if (isAIConfigured(settings)) {
    try {
      const prompt = buildCritiqueDecomposePrompt(
        detail.tree,
        detail.nodes,
        body.beforeText ?? '',
        critiqueRaw,
      );
      const raw = await completeOnce({
        settings,
        modelOverride: settings.pruningModel || undefined,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
      });
      const parsed = extractJsonObject<{
        items?: Array<{
          weaknessSummary?: string;
          verifyMethod?: string;
          nodeId?: string | null;
        }>;
      }>(raw);

      const items = (parsed?.items ?? []).slice(0, 3).filter((i) => i.weaknessSummary?.trim());
      if (items.length > 0) {
        const validNodeIds = new Set(detail.nodes.map((n) => n.id));
        for (const item of items) {
          const id = newId('prune');
          const safeNodeId = item.nodeId && validNodeIds.has(item.nodeId) ? item.nodeId : null;
          db.prepare(
            `INSERT INTO pruning_records (
              id, tree_id, node_id, source, before_text, critique_raw,
              weakness_summary, verify_method, after_text, resolved, created_at
            ) VALUES (?, ?, ?, 'human_feedback', ?, ?, ?, ?, '', 0, ?)`,
          ).run(
            id,
            treeId,
            safeNodeId,
            (body.beforeText ?? '').trim(),
            critiqueRaw,
            item.weaknessSummary!.trim(),
            (item.verifyMethod ?? '').trim(),
            now,
          );
          createdIds.push(id);
        }
      }
    } catch {
      // Fall through to deterministic local split if AI fails
    }
  }

  // Deterministic local fallback if AI wasn't configured or returned no structured items
  if (createdIds.length === 0) {
    const id = newId('prune');
    const summary = critiqueRaw.split(/[。\n!?！？]/).find((s) => s.trim().length > 4)?.trim() || critiqueRaw.slice(0, 80);
    db.prepare(
      `INSERT INTO pruning_records (
        id, tree_id, node_id, source, before_text, critique_raw,
        weakness_summary, verify_method, after_text, resolved, created_at
      ) VALUES (?, ?, NULL, 'human_feedback', ?, ?, ?, ?, '', 0, ?)`,
    ).run(
      id,
      treeId,
      (body.beforeText ?? '').trim(),
      critiqueRaw,
      summary,
      '针对该批评修改一处真实产出，再请对方看一次确认是否改善。',
      now,
    );
    createdIds.push(id);
  }

  touchTree(db, treeId);
  return c.json({
    createdCount: createdIds.length,
    usedAI: isAIConfigured(settings),
    detail: loadTreeDetail(db, treeId),
  });
});
