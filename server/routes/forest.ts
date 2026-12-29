import { Hono } from 'hono';
import {
  getDb,
  mapNodeRow,
  mapPruningRow,
  mapSoilRow,
  mapTreeRow,
  newId,
  nowIso,
} from '../db/client.js';
import { completeOnce, getRawSettings, isAIConfigured } from '../ai/providers.js';
import { extractJsonObject } from '../ai/structured.js';
import type {
  CrossTreeLink,
  ForestData,
  GlobalPruningEvent,
  SearchResultItem,
} from '../../shared/types.js';
import type { DatabaseSync } from 'node:sqlite';

export const forestRoutes = new Hono();

export function loadForestData(db: DatabaseSync): ForestData {
  const treeRows = db
    .prepare('SELECT * FROM trees ORDER BY last_active_at DESC')
    .all() as Array<Record<string, unknown>>;

  const treeTitleMap = new Map<string, string>();
  const nodeTitleMap = new Map<string, string>();

  const trees = treeRows.map((row) => {
    const tree = mapTreeRow(row);
    treeTitleMap.set(tree.id, tree.title);
    const allNodes = (
      db
        .prepare('SELECT * FROM nodes WHERE tree_id = ? ORDER BY sort_order ASC, created_at ASC')
        .all(tree.id) as Array<Record<string, unknown>>
    ).map(mapNodeRow);
    allNodes.forEach((n) => nodeTitleMap.set(n.id, n.title));

    const trunks = allNodes.filter((n) => n.nodeType === 'trunk');
    const branches = allNodes.filter((n) => n.nodeType === 'branch');
    const leaves = allNodes.filter((n) => n.nodeType === 'leaf');
    const suns = allNodes.filter((n) => n.nodeType === 'sun_book' || n.nodeType === 'sun_expert');
    const pruneCounts = db
      .prepare(
        `SELECT
          SUM(CASE WHEN resolved = 0 THEN 1 ELSE 0 END) as openP,
          SUM(CASE WHEN resolved = 1 THEN 1 ELSE 0 END) as resP
         FROM pruning_records WHERE tree_id = ?`,
      )
      .get(tree.id) as Record<string, number | null>;
    const soilCount = db
      .prepare(`SELECT COUNT(*) as cnt FROM soil_sparks WHERE tree_id = ? AND status != 'skipped'`)
      .get(tree.id) as { cnt: number };
    const dueCount = db
      .prepare(
        `SELECT COUNT(*) as cnt FROM nodes WHERE tree_id = ? AND next_review_at IS NOT NULL AND next_review_at <= ?`,
      )
      .get(tree.id, nowIso()) as { cnt: number };

    return {
      tree,
      counts: {
        trunks: trunks.length,
        trunksVerified: trunks.filter((t) => t.feynmanPassed).length,
        branches: branches.length,
        leaves: leaves.length,
        sunItems: suns.length,
        openPrunings: Number(pruneCounts.openP ?? 0),
        resolvedPrunings: Number(pruneCounts.resP ?? 0),
        soilSaved: Number(soilCount.cnt ?? 0),
        dueReviews: Number(dueCount.cnt ?? 0),
      },
      trunks: trunks.map((t) => ({
        id: t.id,
        nodeType: t.nodeType,
        title: t.title,
        feynmanPassed: t.feynmanPassed,
        mastery: t.mastery,
      })),
      branches: branches.map((b) => ({
        id: b.id,
        nodeType: b.nodeType,
        title: b.title,
        feynmanPassed: b.feynmanPassed,
        mastery: b.mastery,
      })),
    };
  });

  const linkRows = db
    .prepare('SELECT * FROM cross_tree_links ORDER BY created_at DESC')
    .all() as Array<Record<string, unknown>>;
  const links: CrossTreeLink[] = linkRows.map((r) => ({
    id: String(r.id),
    sourceTreeId: String(r.source_tree_id),
    sourceTreeTitle: treeTitleMap.get(String(r.source_tree_id)) ?? '知识树',
    sourceNodeId: String(r.source_node_id),
    sourceNodeTitle: nodeTitleMap.get(String(r.source_node_id)) ?? '核心概念',
    targetTreeId: String(r.target_tree_id),
    targetTreeTitle: treeTitleMap.get(String(r.target_tree_id)) ?? '知识树',
    targetNodeId: String(r.target_node_id),
    targetNodeTitle: nodeTitleMap.get(String(r.target_node_id)) ?? '核心概念',
    metaphorNote: String(r.metaphor_note ?? ''),
    createdBy: String(r.created_by) === 'user' ? 'user' : 'ai',
    createdAt: String(r.created_at),
  }));

  const pruneRows = db
    .prepare('SELECT * FROM pruning_records ORDER BY COALESCE(resolved_at, created_at) DESC')
    .all() as Array<Record<string, unknown>>;
  const pruningTimeline: GlobalPruningEvent[] = pruneRows.map((r) => {
    const p = mapPruningRow(r);
    return {
      ...p,
      treeTitle: treeTitleMap.get(p.treeId) ?? '知识树',
      nodeTitle: p.nodeId ? nodeTitleMap.get(p.nodeId) ?? null : null,
    };
  });

  const soilSparks = (
    db.prepare('SELECT * FROM soil_sparks ORDER BY created_at DESC').all() as Array<
      Record<string, unknown>
    >
  ).map(mapSoilRow);

  return { trees, links, pruningTimeline, soilSparks };
}

forestRoutes.get('/forest', (c) => {
  const { db } = getDb();
  return c.json(loadForestData(db));
});

forestRoutes.post('/forest/links', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json()) as {
    sourceNodeId: string;
    targetNodeId: string;
    metaphorNote: string;
  };
  if (!body.sourceNodeId || !body.targetNodeId || !body.metaphorNote?.trim()) {
    return c.json({ error: '请选择两个跨树节点并写下跨界类比说明' }, 400);
  }
  const src = db
    .prepare('SELECT id, tree_id FROM nodes WHERE id = ?')
    .get(body.sourceNodeId) as { id: string; tree_id: string } | undefined;
  const dst = db
    .prepare('SELECT id, tree_id FROM nodes WHERE id = ?')
    .get(body.targetNodeId) as { id: string; tree_id: string } | undefined;
  if (!src || !dst) return c.json({ error: '找不到指定的树干或分枝节点' }, 404);
  if (src.tree_id === dst.tree_id) {
    return c.json({ error: '跨树土壤连接需要选择两棵不同知识树中的节点' }, 400);
  }

  const id = newId('xlink');
  db.prepare(
    `INSERT INTO cross_tree_links (id, source_tree_id, source_node_id, target_tree_id, target_node_id, metaphor_note, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'user', ?)`,
  ).run(id, src.tree_id, src.id, dst.tree_id, dst.id, body.metaphorNote.trim(), nowIso());

  return c.json(loadForestData(db), 201);
});

forestRoutes.delete('/forest/links/:linkId', (c) => {
  const { db } = getDb();
  db.prepare('DELETE FROM cross_tree_links WHERE id = ?').run(c.req.param('linkId'));
  return c.json(loadForestData(db));
});

forestRoutes.post('/forest/discover-links', async (c) => {
  const { db } = getDb();
  const forest = loadForestData(db);
  const eligible = forest.trees.filter((t) => t.trunks.length > 0);
  if (eligible.length < 2) {
    return c.json({
      addedCount: 0,
      usedAI: false,
      message: '至少需要 2 棵已建立「树干」的知识树，才能在地下土壤层发现跨界隐喻连接。',
      forest,
    });
  }

  const existingPairs = new Set(
    forest.links.map((l) => [l.sourceNodeId, l.targetNodeId].sort().join('::')),
  );
  const nodeTreeMap = new Map<string, string>();
  eligible.forEach((t) => {
    t.trunks.forEach((n) => nodeTreeMap.set(n.id, t.tree.id));
    t.branches.forEach((n) => nodeTreeMap.set(n.id, t.tree.id));
  });

  const settings = getRawSettings(db);
  let addedCount = 0;
  let usedAI = false;

  if (isAIConfigured(settings)) {
    try {
      const desc = eligible
        .map(
          (t) =>
            `树《${t.tree.title}》（${t.tree.topic}）：\n` +
            t.trunks.map((n) => `  - [${n.id}] 树干：${n.title}`).join('\n'),
        )
        .join('\n\n');
      const raw = await completeOnce({
        settings,
        systemPrompt: `你是《知树》系统的“地下土壤跨界连接师”。请观察用户不同领域知识树的树干核心概念，找出 1–3 对真正具有底层第一性原理相通性（跨界隐喻/同构机制）的跨树概念组合。不要牵强附会。
严格输出合法 JSON：
{
  "links": [
    {
      "sourceNodeId": "树A的节点id",
      "targetNodeId": "树B的节点id",
      "metaphorNote": "一句话精妙点破两个不同领域概念共享的底层规律（40-90字）"
    }
  ]
}`,
        userPrompt: desc,
      });

      const parsed = extractJsonObject<{
        links?: Array<{ sourceNodeId?: string; targetNodeId?: string; metaphorNote?: string }>;
      }>(raw);

      for (const item of (parsed?.links ?? []).slice(0, 3)) {
        const sId = item.sourceNodeId ?? '';
        const tId = item.targetNodeId ?? '';
        const sTree = nodeTreeMap.get(sId);
        const tTree = nodeTreeMap.get(tId);
        const note = (item.metaphorNote ?? '').trim();
        const pairKey = [sId, tId].sort().join('::');
        if (sTree && tTree && sTree !== tTree && note && !existingPairs.has(pairKey)) {
          db.prepare(
            `INSERT INTO cross_tree_links (id, source_tree_id, source_node_id, target_tree_id, target_node_id, metaphor_note, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'ai', ?)`,
          ).run(newId('xlink'), sTree, sId, tTree, tId, note, nowIso());
          existingPairs.add(pairKey);
          addedCount++;
        }
      }
      usedAI = true;
    } catch {
      // fall through
    }
  }

  // Deterministic offline fallback if AI wasn't configured or returned 0
  if (addedCount === 0 && !usedAI) {
    const a = eligible[0];
    const b = eligible[1];
    const nA = a.trunks[0];
    const nB = b.trunks[0];
    const pairKey = [nA.id, nB.id].sort().join('::');
    if (!existingPairs.has(pairKey)) {
      db.prepare(
        `INSERT INTO cross_tree_links (id, source_tree_id, source_node_id, target_tree_id, target_node_id, metaphor_note, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ai', ?)`,
      ).run(
        newId('xlink'),
        a.tree.id,
        nA.id,
        b.tree.id,
        nB.id,
        `（跨界探索起点）比较《${a.tree.title}》中的「${nA.title}」与《${b.tree.title}》中的「${nB.title}」：两者都在系统里扮演“关键约束与反馈边界”的角色。`,
        nowIso(),
      );
      addedCount++;
    }
  }

  return c.json({
    addedCount,
    usedAI,
    forest: loadForestData(db),
  });
});

forestRoutes.get('/search', (c) => {
  const { db } = getDb();
  const q = (c.req.query('q') ?? '').trim().toLowerCase();
  const treeRows = db
    .prepare('SELECT id, title, topic, root_goal FROM trees ORDER BY last_active_at DESC')
    .all() as Array<{ id: string; title: string; topic: string; root_goal: string }>;
  const treeMap = new Map(treeRows.map((t) => [t.id, t.title]));
  const results: SearchResultItem[] = [];

  for (const t of treeRows) {
    if (!q || `${t.title} ${t.topic} ${t.root_goal}`.toLowerCase().includes(q)) {
      results.push({
        kind: 'tree',
        id: t.id,
        treeId: t.id,
        treeTitle: t.title,
        title: t.title,
        snippet: t.root_goal || `主题：${t.topic}`,
      });
    }
  }

  const nodeRows = db
    .prepare('SELECT id, tree_id, node_type, title, summary, example FROM nodes ORDER BY updated_at DESC')
    .all() as Array<{
    id: string;
    tree_id: string;
    node_type: string;
    title: string;
    summary: string;
    example: string;
  }>;
  for (const n of nodeRows) {
    if (!q || `${n.title} ${n.summary} ${n.example}`.toLowerCase().includes(q)) {
      results.push({
        kind: 'node',
        id: n.id,
        treeId: n.tree_id,
        treeTitle: treeMap.get(n.tree_id) ?? '知识树',
        title: n.title,
        snippet: (n.summary || n.example || '').slice(0, 80),
        nodeType: n.node_type as SearchResultItem['nodeType'],
      });
    }
  }

  if (q) {
    const pruneRows = db
      .prepare('SELECT id, tree_id, weakness_summary, after_text FROM pruning_records')
      .all() as Array<{ id: string; tree_id: string; weakness_summary: string; after_text: string }>;
    for (const p of pruneRows) {
      if (`${p.weakness_summary} ${p.after_text}`.toLowerCase().includes(q)) {
        results.push({
          kind: 'pruning',
          id: p.id,
          treeId: p.tree_id,
          treeTitle: treeMap.get(p.tree_id) ?? '知识树',
          title: p.weakness_summary,
          snippet: p.after_text || '待修剪项',
        });
      }
    }

    const soilRows = db
      .prepare('SELECT id, tree_id, topic, surprising_fact FROM soil_sparks')
      .all() as Array<{ id: string; tree_id: string | null; topic: string; surprising_fact: string }>;
    for (const s of soilRows) {
      if (`${s.topic} ${s.surprising_fact}`.toLowerCase().includes(q)) {
        results.push({
          kind: 'soil',
          id: s.id,
          treeId: s.tree_id,
          treeTitle: s.tree_id ? treeMap.get(s.tree_id) ?? '跨界土壤' : '全局土壤库',
          title: s.topic,
          snippet: s.surprising_fact.slice(0, 80),
        });
      }
    }
  }

  return c.json(results.slice(0, 24));
});
