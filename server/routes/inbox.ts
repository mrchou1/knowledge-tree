import { Hono } from 'hono';
import { extractText } from 'unpdf';
import { getDb, mapInboxRow, mapNodeRow, mapTreeRow, newId, nowIso, touchTree } from '../db/client.js';
import { fetchCleanUrlText } from './trees.js';
import { completeOnce, getRawSettings, isAIConfigured } from '../ai/providers.js';
import { buildInboxDiagnosePrompt } from '../ai/prompts.js';
import { extractJsonObject } from '../ai/structured.js';
import type { InboxDiagnosis, InboxSuggestedItem } from '../../shared/types.js';

export const inboxRoutes = new Hono();

inboxRoutes.get('/inbox', (c) => {
  const { db } = getDb();
  const status = c.req.query('status');
  const rows = status
    ? (db
        .prepare('SELECT * FROM leaf_inbox WHERE status = ? ORDER BY created_at DESC')
        .all(status) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT * FROM leaf_inbox ORDER BY CASE status WHEN \'pending\' THEN 0 WHEN \'processed\' THEN 1 ELSE 2 END, created_at DESC')
        .all() as Array<Record<string, unknown>>);

  return c.json(rows.map(mapInboxRow));
});

inboxRoutes.post('/inbox/text', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json()) as {
    title?: string;
    content: string;
    sourceType?: 'text' | 'voice';
    treeId?: string | null;
  };
  const rawContent = (body.content ?? '').trim();
  if (!rawContent) return c.json({ error: '请输入要收集的笔记或文本内容' }, 400);

  const title =
    (body.title ?? '').trim() ||
    rawContent.split(/\n/)[0].replace(/^#+\s*/, '').slice(0, 40) ||
    '随手笔记';
  const id = newId('inb');
  const now = nowIso();

  db.prepare(
    `INSERT INTO leaf_inbox (id, tree_id, source_type, title, source_ref, raw_content, ai_diagnosis_json, status, created_at)
     VALUES (?, ?, ?, ?, '', ?, 'null', 'pending', ?)`,
  ).run(id, body.treeId ?? null, body.sourceType === 'voice' ? 'voice' : 'text', title, rawContent.slice(0, 24_000), now);

  const row = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as Record<string, unknown>;
  return c.json(mapInboxRow(row), 201);
});

inboxRoutes.post('/inbox/url', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json()) as { url: string; treeId?: string | null };
  try {
    const fetched = await fetchCleanUrlText(body.url ?? '');
    const id = newId('inb');
    const now = nowIso();
    db.prepare(
      `INSERT INTO leaf_inbox (id, tree_id, source_type, title, source_ref, raw_content, ai_diagnosis_json, status, created_at)
       VALUES (?, ?, 'url', ?, ?, ?, 'null', 'pending', ?)`,
    ).run(id, body.treeId ?? null, fetched.title.slice(0, 80), fetched.url, fetched.text, now);

    const row = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    return c.json(mapInboxRow(row), 201);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
  }
});

inboxRoutes.post('/inbox/pdf', async (c) => {
  const { db } = getDb();
  const formData = await c.req.formData();
  const file = formData.get('file');
  const treeId = formData.get('treeId') ? String(formData.get('treeId')) : null;

  if (!file || !(file instanceof File)) {
    return c.json({ error: '请上传 PDF 文件' }, 400);
  }
  if (file.size > 15 * 1024 * 1024) {
    return c.json({ error: '单个 PDF 文件大小请控制在 15MB 以内' }, 400);
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const extracted = await extractText(bytes, { mergePages: true });
    const rawText = (Array.isArray(extracted.text) ? extracted.text.join('\n\n') : String(extracted.text ?? ''))
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (!rawText) {
      return c.json({ error: '未能从该 PDF 提取出可读文字（可能是纯扫描图片型 PDF）' }, 400);
    }

    const id = newId('inb');
    const now = nowIso();
    const title = file.name.replace(/\.pdf$/i, '').slice(0, 80) || 'PDF 文档';

    db.prepare(
      `INSERT INTO leaf_inbox (id, tree_id, source_type, title, source_ref, raw_content, ai_diagnosis_json, status, created_at)
       VALUES (?, ?, 'pdf', ?, ?, ?, 'null', 'pending', ?)`,
    ).run(id, treeId, title, `${file.name} (${extracted.totalPages} 页)`, rawText.slice(0, 24_000), now);

    const row = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    return c.json(mapInboxRow(row), 201);
  } catch (err) {
    return c.json(
      { error: `解析 PDF 失败：${err instanceof Error ? err.message : String(err)}` },
      400,
    );
  }
});

inboxRoutes.post('/inbox/:id/diagnose', async (c) => {
  const { db } = getDb();
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return c.json({ error: '找不到该收集箱素材' }, 404);

  const item = mapInboxRow(row);
  const treeRows = db
    .prepare('SELECT * FROM trees ORDER BY last_active_at DESC')
    .all() as Array<Record<string, unknown>>;

  const treesWithNodes = treeRows.map((tr) => {
    const t = mapTreeRow(tr);
    const nodes = (
      db
        .prepare('SELECT * FROM nodes WHERE tree_id = ? ORDER BY sort_order ASC')
        .all(t.id) as Array<Record<string, unknown>>
    ).map(mapNodeRow);
    return {
      treeId: t.id,
      treeTitle: t.title,
      topic: t.topic,
      rootProject: t.rootProject,
      nodes: nodes.map((n) => ({ id: n.id, nodeType: n.nodeType, title: n.title })),
    };
  });

  const validTreeMap = new Map(treesWithNodes.map((t) => [t.treeId, t]));
  const settings = getRawSettings(db);
  let diagnosis: InboxDiagnosis | null = null;
  let usedAI = false;

  if (isAIConfigured(settings)) {
    try {
      const prompt = buildInboxDiagnosePrompt(item, treesWithNodes);
      const raw = await completeOnce({
        settings,
        systemPrompt: prompt.system,
        userPrompt: prompt.user,
      });
      const parsed = extractJsonObject<{
        verdict?: string;
        reason?: string;
        suggestedItems?: Array<Partial<InboxSuggestedItem>>;
      }>(raw);

      if (parsed && parsed.reason) {
        const verdict: InboxDiagnosis['verdict'] =
          parsed.verdict === 'mount' || parsed.verdict === 'soil' || parsed.verdict === 'ignore'
            ? parsed.verdict
            : 'mount';
        const suggestedItems: InboxSuggestedItem[] = (parsed.suggestedItems ?? [])
          .slice(0, 5)
          .filter((s) => s.title)
          .map((s) => {
            const matchedTree = s.targetTreeId ? validTreeMap.get(s.targetTreeId) : undefined;
            const matchedNode = matchedTree?.nodes.find((n) => n.id === s.parentNodeId);
            return {
              id: newId('sug'),
              kind: s.kind === 'soil' ? 'soil' : 'leaf',
              title: String(s.title).trim(),
              summary: String(s.summary ?? '').trim(),
              example: String(s.example ?? '').trim(),
              targetTreeId: matchedTree?.treeId ?? item.treeId ?? treesWithNodes[0]?.treeId ?? null,
              targetTreeTitle: matchedTree?.treeTitle ?? s.targetTreeTitle ?? treesWithNodes[0]?.treeTitle,
              parentNodeId: matchedNode?.id ?? null,
              parentNodeTitle: matchedNode?.title ?? s.parentNodeTitle,
              thisWeekFocus: s.thisWeekFocus !== false,
              applied: false,
            };
          });
        diagnosis = {
          verdict,
          reason: String(parsed.reason).trim(),
          suggestedItems,
        };
        usedAI = true;
      }
    } catch {
      // fall through to local keyword matching
    }
  }

  if (!diagnosis) {
    const contentLower = `${item.title} ${item.rawContent}`.toLowerCase();
    let bestTree = treesWithNodes.find((t) => t.treeId === item.treeId) ?? null;
    let bestNode: { id: string; title: string } | null = null;

    if (!bestTree) {
      for (const t of treesWithNodes) {
        if (contentLower.includes(t.topic.toLowerCase()) || contentLower.includes(t.treeTitle.toLowerCase())) {
          bestTree = t;
          break;
        }
      }
    }
    if (bestTree) {
      const candidates = bestTree.nodes.filter((n) => n.nodeType === 'branch' || n.nodeType === 'trunk');
      bestNode =
        candidates.find((n) => contentLower.includes(n.title.toLowerCase())) ??
        candidates[0] ??
        null;
    }

    const firstPara = item.rawContent.split(/\n+/).find((p) => p.trim().length > 10)?.trim() ?? item.rawContent.slice(0, 140);
    if (bestTree) {
      diagnosis = {
        verdict: 'mount',
        reason: `（离线初筛）内容与你的《${bestTree.treeTitle}》相关，建议提炼关键细节挂入对应树枝；配置 AI 密钥后可做深度防囤积过滤。`,
        suggestedItems: [
          {
            id: newId('sug'),
            kind: 'leaf',
            title: item.title.slice(0, 36),
            summary: firstPara.slice(0, 180),
            example: item.sourceRef ? `来源：${item.sourceRef}` : '',
            targetTreeId: bestTree.treeId,
            targetTreeTitle: bestTree.treeTitle,
            parentNodeId: bestNode?.id ?? null,
            parentNodeTitle: bestNode?.title,
            thisWeekFocus: true,
            applied: false,
          },
        ],
      };
    } else {
      diagnosis = {
        verdict: 'soil',
        reason: '（离线初筛）暂未匹配到现有知识树主题，建议先收入跨界土壤池以免分散本周主线注意力。',
        suggestedItems: [
          {
            id: newId('sug'),
            kind: 'soil',
            title: item.title.slice(0, 36),
            summary: firstPara.slice(0, 180),
            example: '',
            targetTreeId: null,
            applied: false,
          },
        ],
      };
    }
  }

  db.prepare('UPDATE leaf_inbox SET ai_diagnosis_json = ? WHERE id = ?').run(
    JSON.stringify(diagnosis),
    id,
  );
  const updated = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return c.json({ usedAI, item: mapInboxRow(updated) });
});

inboxRoutes.post('/inbox/:id/apply-item', async (c) => {
  const { db } = getDb();
  const id = c.req.param('id');
  const row = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!row) return c.json({ error: '找不到该收集箱素材' }, 404);

  const item = mapInboxRow(row);
  if (!item.diagnosis) return c.json({ error: '请先执行 AI 挂载诊断' }, 400);

  const body = (await c.req.json()) as {
    suggestionId: string;
    overrideTreeId?: string;
    overrideParentNodeId?: string | null;
  };

  const targetSug = item.diagnosis.suggestedItems.find((s) => s.id === body.suggestionId);
  if (!targetSug) return c.json({ error: '找不到该建议条目' }, 404);

  const now = nowIso();
  if (targetSug.kind === 'soil') {
    db.prepare(
      `INSERT INTO soil_sparks (id, tree_id, topic, summary, surprising_fact, connection_note, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'saved', ?)`,
    ).run(
      newId('soil'),
      body.overrideTreeId ?? targetSug.targetTreeId ?? null,
      targetSug.title,
      targetSug.summary,
      targetSug.summary,
      targetSug.example ?? '',
      now,
    );
  } else {
    const targetTreeId = body.overrideTreeId || targetSug.targetTreeId;
    if (!targetTreeId) return c.json({ error: '请先选择要挂载的目标知识树' }, 400);
    const parentId =
      body.overrideParentNodeId !== undefined
        ? body.overrideParentNodeId
        : targetSug.parentNodeId ?? null;

    const maxRow = db
      .prepare(`SELECT COALESCE(MAX(sort_order), 0) as m FROM nodes WHERE tree_id = ? AND node_type = 'leaf'`)
      .get(targetTreeId) as { m: number };

    db.prepare(
      `INSERT INTO nodes (
        id, tree_id, parent_id, node_type, title, summary, example,
        mastery, sort_order, this_week_focus, created_at, updated_at
      ) VALUES (?, ?, ?, 'leaf', ?, ?, ?, 'partial', ?, ?, ?, ?)`,
    ).run(
      newId('node_leaf'),
      targetTreeId,
      parentId,
      targetSug.title,
      targetSug.summary,
      targetSug.example || (item.sourceRef ? `来源：${item.sourceRef}` : ''),
      Number(maxRow.m) + 1,
      targetSug.thisWeekFocus ? 1 : 0,
      now,
      now,
    );
    touchTree(db, targetTreeId);
  }

  const nextItems = item.diagnosis.suggestedItems.map((s) =>
    s.id === body.suggestionId ? { ...s, applied: true } : s,
  );
  const allApplied = nextItems.every((s) => s.applied);
  const nextDiagnosis: InboxDiagnosis = { ...item.diagnosis, suggestedItems: nextItems };

  db.prepare('UPDATE leaf_inbox SET ai_diagnosis_json = ?, status = ? WHERE id = ?').run(
    JSON.stringify(nextDiagnosis),
    allApplied ? 'processed' : item.status,
    id,
  );

  const updated = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return c.json(mapInboxRow(updated));
});

inboxRoutes.patch('/inbox/:id', async (c) => {
  const { db } = getDb();
  const id = c.req.param('id');
  const body = (await c.req.json()) as { status?: 'pending' | 'processed' | 'archived' };
  const status = body.status ?? 'archived';
  const res = db.prepare('UPDATE leaf_inbox SET status = ? WHERE id = ?').run(status, id);
  if (res.changes === 0) return c.json({ error: '找不到该素材' }, 404);
  const updated = db.prepare('SELECT * FROM leaf_inbox WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return c.json(mapInboxRow(updated));
});

inboxRoutes.delete('/inbox/:id', (c) => {
  const { db } = getDb();
  const res = db.prepare('DELETE FROM leaf_inbox WHERE id = ?').run(c.req.param('id'));
  if (res.changes === 0) return c.json({ error: '找不到该素材' }, 404);
  return c.json({ ok: true });
});
