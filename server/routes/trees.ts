import { Hono } from 'hono';
import {
  getDb,
  mapChatRow,
  mapNodeRow,
  mapPruningRow,
  mapSoilRow,
  mapSourceRow,
  mapTreeRow,
  newId,
  nowIso,
  touchTree,
} from '../db/client.js';
import {
  DEFAULT_STAGE_STATES,
  normalizeCognitiveLevel,
  normalizeStudyPace,
  type CalibrationResult,
  type CognitiveLevel,
  type MasteryLevel,
  type NodeTask,
  type NodeType,
  type OrganizeProposal,
  type QuickQuizItem,
  type StageKey,
  type StageStates,
  type StudyPace,
  type TreeActionSuggestion,
  type TreeDetail,
  type TreeNode,
  type TreeSummary,
} from '../../shared/types.js';
import type { DatabaseSync } from 'node:sqlite';
import { completeOnce, getRawSettings, isAIConfigured } from '../ai/providers.js';
import { extractJsonObject } from '../ai/structured.js';
import { cancelActiveTreeGenerationJob } from '../services/generationJobs.js';

export const treesRoutes = new Hono();

export function normalizeTitle(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\s\-_—:：,，.。()（）【】[\]《》"'`]+/g, '');
}

export function loadTreeDetail(db: DatabaseSync, treeId: string): TreeDetail | null {
  const row = db.prepare('SELECT * FROM trees WHERE id = ?').get(treeId) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;

  const tree = mapTreeRow(row);
  const nodes = (
    db
      .prepare('SELECT * FROM nodes WHERE tree_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(treeId) as Array<Record<string, unknown>>
  ).map(mapNodeRow);

  const pruningRecords = (
    db
      .prepare(
        'SELECT * FROM pruning_records WHERE tree_id = ? ORDER BY resolved ASC, created_at DESC',
      )
      .all(treeId) as Array<Record<string, unknown>>
  ).map(mapPruningRow);

  const soilSparks = (
    db
      .prepare('SELECT * FROM soil_sparks WHERE tree_id = ? ORDER BY created_at DESC')
      .all(treeId) as Array<Record<string, unknown>>
  ).map(mapSoilRow);

  const messages = (
    db
      .prepare('SELECT * FROM chat_messages WHERE tree_id = ? ORDER BY created_at ASC')
      .all(treeId) as Array<Record<string, unknown>>
  ).map(mapChatRow);

  const sources = (
    db
      .prepare(
        `SELECT ts.*, (SELECT COUNT(*) FROM source_chunks sc WHERE sc.source_id = ts.id) as chunk_count
         FROM tree_sources ts WHERE ts.tree_id = ? ORDER BY ts.created_at ASC`,
      )
      .all(treeId) as Array<Record<string, unknown>>
  ).map((r) => mapSourceRow(r));

  // Reconcile stale stage states cleanly for display when nodes already exist
  const reconciled = reconcileStageStates(tree.stageStates, tree, nodes, soilSparks, pruningRecords);
  if (JSON.stringify(reconciled) !== JSON.stringify(tree.stageStates)) {
    tree.stageStates = reconciled;
    db.prepare('UPDATE trees SET stage_states_json = ? WHERE id = ?').run(
      JSON.stringify(reconciled),
      treeId,
    );
  }

  return { tree, nodes, pruningRecords, soilSparks, messages, sources };
}

function reconcileStageStates(
  current: StageStates,
  tree: { rootGoal: string },
  nodes: TreeNode[],
  soilSparks: Array<{ status: string }>,
  pruningRecords: Array<{ resolved: boolean }>,
): StageStates {
  const next: StageStates = { ...current };
  if (tree.rootGoal.trim() && next.roots === 'todo') next.roots = 'verified';
  if (soilSparks.some((s) => s.status !== 'skipped') && next.soil === 'todo') {
    next.soil = 'verified';
  }
  const trunks = nodes.filter((n) => n.nodeType === 'trunk');
  if (trunks.length > 0) {
    if (trunks.every((t) => t.feynmanPassed)) next.trunk = 'verified';
    else if (next.trunk === 'todo') next.trunk = 'in_progress';
  }
  const branches = nodes.filter((n) => n.nodeType === 'branch');
  if (branches.length > 0 && next.branches === 'todo') {
    next.branches = branches.length >= 3 ? 'verified' : 'in_progress';
  }
  const suns = nodes.filter((n) => n.nodeType === 'sun_book' || n.nodeType === 'sun_expert');
  if (suns.length > 0 && next.sun === 'todo') next.sun = 'verified';
  const leaves = nodes.filter((n) => n.nodeType === 'leaf');
  if (leaves.length > 0 && next.leaves === 'todo') next.leaves = 'verified';
  if (pruningRecords.some((p) => p.resolved)) next.pruning = 'verified';
  else if (pruningRecords.length > 0 && next.pruning === 'todo') next.pruning = 'in_progress';
  return next;
}

treesRoutes.get('/trees', (c) => {
  const { db } = getDb();
  const rows = db
    .prepare('SELECT * FROM trees ORDER BY last_active_at DESC')
    .all() as Array<Record<string, unknown>>;

  const nowMs = Date.now();
  const summaries: TreeSummary[] = rows.map((row) => {
    const tree = mapTreeRow(row);
    const nodeCounts = db
      .prepare(
        `SELECT
          SUM(CASE WHEN node_type = 'trunk' THEN 1 ELSE 0 END) as trunks,
          SUM(CASE WHEN node_type = 'trunk' AND feynman_passed = 1 THEN 1 ELSE 0 END) as trunksVerified,
          SUM(CASE WHEN node_type = 'branch' THEN 1 ELSE 0 END) as branches,
          SUM(CASE WHEN node_type = 'leaf' THEN 1 ELSE 0 END) as leaves,
          SUM(CASE WHEN node_type IN ('sun_book', 'sun_expert') THEN 1 ELSE 0 END) as sunItems
         FROM nodes WHERE tree_id = ?`,
      )
      .get(tree.id) as Record<string, number | null>;

    const pruneCounts = db
      .prepare(
        `SELECT
          SUM(CASE WHEN resolved = 0 THEN 1 ELSE 0 END) as openPrunings,
          SUM(CASE WHEN resolved = 1 THEN 1 ELSE 0 END) as resolvedPrunings
         FROM pruning_records WHERE tree_id = ?`,
      )
      .get(tree.id) as Record<string, number | null>;

    const soilRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM soil_sparks WHERE tree_id = ? AND status != 'skipped'`)
      .get(tree.id) as { cnt: number };

    const dueRow = db
      .prepare(
        `SELECT COUNT(*) as cnt FROM nodes WHERE tree_id = ? AND next_review_at IS NOT NULL AND next_review_at <= ?`,
      )
      .get(tree.id, nowIso()) as { cnt: number };

    const srcRow = db
      .prepare('SELECT COUNT(*) as cnt FROM tree_sources WHERE tree_id = ?')
      .get(tree.id) as { cnt: number };

    const lastMs = Date.parse(tree.lastActiveAt) || nowMs;
    const daysSinceActive = Math.max(0, Math.floor((nowMs - lastMs) / 86400_000));

    return {
      tree,
      counts: {
        trunks: Number(nodeCounts.trunks ?? 0),
        trunksVerified: Number(nodeCounts.trunksVerified ?? 0),
        branches: Number(nodeCounts.branches ?? 0),
        leaves: Number(nodeCounts.leaves ?? 0),
        sunItems: Number(nodeCounts.sunItems ?? 0),
        openPrunings: Number(pruneCounts.openPrunings ?? 0),
        resolvedPrunings: Number(pruneCounts.resolvedPrunings ?? 0),
        soilSaved: Number(soilRow.cnt ?? 0),
        dueReviews: Number(dueRow.cnt ?? 0),
        sourceCount: Number(srcRow.cnt ?? 0),
      },
      daysSinceActive,
      needsWarmup: daysSinceActive >= 3,
    };
  });

  return c.json(summaries);
});

treesRoutes.post('/trees', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json()) as {
    title?: string;
    topic?: string;
    cognitiveLevel?: CognitiveLevel;
    studyPace?: StudyPace;
    priorKnowledgeNote?: string;
    calibration?: CalibrationResult | null;
    rootGoal?: string;
    rootDeadline?: string;
    rootProject?: string;
    sproutFromSoilId?: string;
  };

  const topic = (body.topic ?? body.title ?? '').trim();
  if (!topic) {
    return c.json({ error: '请输入想要学习的主题' }, 400);
  }
  const title = (body.title ?? topic).trim();
  const id = newId('tree');
  const now = nowIso();
  const cog: CognitiveLevel = normalizeCognitiveLevel(body.cognitiveLevel ?? 'novice');
  const pace: StudyPace = normalizeStudyPace(body.studyPace ?? 'auto');
  const states: StageStates = {
    ...DEFAULT_STAGE_STATES,
    roots: body.rootGoal?.trim() ? 'verified' : 'in_progress',
  };

  db.prepare(
    `INSERT INTO trees (
      id, title, topic, cognitive_level, study_pace, prior_knowledge_note, calibration_json,
      root_goal, root_deadline, root_project,
      root_stuck_points_json, root_stuck_done_json, current_stage, stage_states_json,
      cycle_count, created_at, updated_at, last_active_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', 'roots', ?, 1, ?, ?, ?)`,
  ).run(
    id,
    title,
    topic,
    cog,
    pace,
    (body.priorKnowledgeNote ?? '').trim(),
    JSON.stringify(body.calibration ?? null),
    (body.rootGoal ?? '').trim(),
    (body.rootDeadline ?? '').trim(),
    (body.rootProject ?? '').trim(),
    JSON.stringify(states),
    now,
    now,
    now,
  );

  if (body.sproutFromSoilId) {
    db.prepare(
      `UPDATE soil_sparks SET status = 'sprouted', sprouted_tree_id = ? WHERE id = ?`,
    ).run(id, body.sproutFromSoilId);
  }

  return c.json(loadTreeDetail(db, id), 201);
});

treesRoutes.get('/trees/:id', (c) => {
  const { db } = getDb();
  const detail = loadTreeDetail(db, c.req.param('id'));
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);
  return c.json(detail);
});

treesRoutes.patch('/trees/:id', async (c) => {
  const { db } = getDb();
  const id = c.req.param('id');
  const existing = db.prepare('SELECT * FROM trees WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return c.json({ error: '找不到该知识树' }, 404);

  const current = mapTreeRow(existing);
  const body = (await c.req.json()) as Partial<{
    title: string;
    topic: string;
    cognitiveLevel: CognitiveLevel;
    studyPace: StudyPace;
    priorKnowledgeNote: string;
    calibration: CalibrationResult | null;
    rootGoal: string;
    rootDeadline: string;
    rootProject: string;
    rootStuckPoints: string[];
    rootStuckDone: boolean[];
    artifactDraft: string;
    currentStage: StageKey;
    stageStates: Partial<StageStates>;
    cycleCount: number;
  }>;

  const nextStates: StageStates = body.stageStates
    ? { ...current.stageStates, ...body.stageStates }
    : current.stageStates;
  const nextPoints = body.rootStuckPoints ?? current.rootStuckPoints;
  const nextDoneRaw = body.rootStuckDone ?? current.rootStuckDone;
  const nextDone = nextPoints.map((_, i) => Boolean(nextDoneRaw[i]));
  const nextCog: CognitiveLevel =
    body.cognitiveLevel !== undefined
      ? normalizeCognitiveLevel(body.cognitiveLevel)
      : current.cognitiveLevel;
  const nextPace: StudyPace =
    body.studyPace !== undefined
      ? normalizeStudyPace(body.studyPace)
      : current.studyPace;

  const now = nowIso();
  db.prepare(
    `UPDATE trees SET
      title = ?, topic = ?, cognitive_level = ?, study_pace = ?, prior_knowledge_note = ?, calibration_json = ?,
      root_goal = ?, root_deadline = ?, root_project = ?,
      root_stuck_points_json = ?, root_stuck_done_json = ?, artifact_draft = ?,
      current_stage = ?, stage_states_json = ?,
      cycle_count = ?, updated_at = ?, last_active_at = ?
     WHERE id = ?`,
  ).run(
    body.title !== undefined ? body.title.trim() || current.title : current.title,
    body.topic !== undefined ? body.topic.trim() || current.topic : current.topic,
    nextCog,
    nextPace,
    body.priorKnowledgeNote !== undefined ? body.priorKnowledgeNote : current.priorKnowledgeNote,
    JSON.stringify(body.calibration !== undefined ? body.calibration : current.calibration),
    body.rootGoal !== undefined ? body.rootGoal : current.rootGoal,
    body.rootDeadline !== undefined ? body.rootDeadline : current.rootDeadline,
    body.rootProject !== undefined ? body.rootProject : current.rootProject,
    JSON.stringify(nextPoints),
    JSON.stringify(nextDone),
    body.artifactDraft !== undefined ? body.artifactDraft : current.artifactDraft,
    body.currentStage ?? current.currentStage,
    JSON.stringify(nextStates),
    body.cycleCount ?? current.cycleCount,
    now,
    now,
    id,
  );

  return c.json(loadTreeDetail(db, id));
});

treesRoutes.delete('/trees/:id', (c) => {
  const { db } = getDb();
  const id = c.req.param('id');
  cancelActiveTreeGenerationJob(db, id, '知识树已删除');
  const res = db.prepare('DELETE FROM trees WHERE id = ?').run(id);
  if (res.changes === 0) return c.json({ error: '找不到该知识树' }, 404);
  return c.json({ ok: true });
});

treesRoutes.post('/trees/:id/cycle', async (c) => {
  const { db } = getDb();
  const id = c.req.param('id');
  const existing = db.prepare('SELECT * FROM trees WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return c.json({ error: '找不到该知识树' }, 404);

  const current = mapTreeRow(existing);
  const body = (await c.req.json().catch(() => ({}))) as { targetStage?: StageKey };
  const targetStage: StageKey = body.targetStage ?? 'trunk';
  const now = nowIso();

  const nextStates: StageStates = {
    ...current.stageStates,
    [targetStage]: 'in_progress',
  };

  db.prepare(
    `UPDATE trees SET cycle_count = ?, current_stage = ?, stage_states_json = ?, updated_at = ?, last_active_at = ? WHERE id = ?`,
  ).run(current.cycleCount + 1, targetStage, JSON.stringify(nextStates), now, now, id);

  return c.json(loadTreeDetail(db, id));
});

treesRoutes.post('/trees/:id/nodes', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json()) as {
    nodeType: NodeType;
    title: string;
    summary?: string;
    example?: string;
    parentId?: string | null;
    mastery?: MasteryLevel;
    thisWeekFocus?: boolean;
    tasks?: NodeTask[];
  };

  const title = (body.title ?? '').trim();
  if (!title) return c.json({ error: '节点标题不能为空' }, 400);

  const maxOrderRow = db
    .prepare(
      'SELECT COALESCE(MAX(sort_order), 0) as m FROM nodes WHERE tree_id = ? AND node_type = ?',
    )
    .get(treeId, body.nodeType) as { m: number };

  const id = newId(`node_${body.nodeType}`);
  const now = nowIso();

  db.prepare(
    `INSERT INTO nodes (
      id, tree_id, parent_id, node_type, title, summary, example,
      mastery, sort_order, this_week_focus, tasks_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    treeId,
    body.parentId ?? null,
    body.nodeType,
    title,
    (body.summary ?? '').trim(),
    (body.example ?? '').trim(),
    body.mastery ?? 'none',
    Number(maxOrderRow.m) + 1,
    body.thisWeekFocus ? 1 : 0,
    JSON.stringify(body.tasks ?? []),
    now,
    now,
  );

  touchTree(db, treeId);
  const created = db.prepare('SELECT * FROM nodes WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return c.json(mapNodeRow(created), 201);
});

treesRoutes.patch('/nodes/:nodeId', async (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const existing = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return c.json({ error: '找不到该节点' }, 404);

  const cur = mapNodeRow(existing);
  const body = (await c.req.json()) as Partial<{
    title: string;
    summary: string;
    example: string;
    parentId: string | null;
    mastery: MasteryLevel;
    cognitiveOverride: CognitiveLevel | null;
    sortOrder: number;
    thisWeekFocus: boolean;
    tasks: NodeTask[];
    quizHistory: QuickQuizItem[];
    feynmanTranscript: string;
    feynmanFeedback: string;
    feynmanPassed: boolean;
    nextReviewAt: string | null;
  }>;

  const nextOverride: CognitiveLevel | null =
    body.cognitiveOverride === undefined
      ? cur.cognitiveOverride
      : body.cognitiveOverride === null
        ? null
        : normalizeCognitiveLevel(body.cognitiveOverride);

  const now = nowIso();
  db.prepare(
    `UPDATE nodes SET
      title = ?, summary = ?, example = ?, parent_id = ?, mastery = ?, cognitive_override = ?,
      sort_order = ?, this_week_focus = ?, tasks_json = ?, quiz_history_json = ?,
      feynman_transcript = ?, feynman_feedback = ?, feynman_passed = ?,
      next_review_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    body.title !== undefined ? body.title.trim() || cur.title : cur.title,
    body.summary !== undefined ? body.summary : cur.summary,
    body.example !== undefined ? body.example : cur.example,
    body.parentId !== undefined ? body.parentId : cur.parentId,
    body.mastery ?? cur.mastery,
    nextOverride,
    body.sortOrder ?? cur.sortOrder,
    body.thisWeekFocus !== undefined ? (body.thisWeekFocus ? 1 : 0) : cur.thisWeekFocus ? 1 : 0,
    JSON.stringify(body.tasks ?? cur.tasks),
    JSON.stringify(body.quizHistory ?? cur.quizHistory),
    body.feynmanTranscript !== undefined ? body.feynmanTranscript : cur.feynmanTranscript,
    body.feynmanFeedback !== undefined ? body.feynmanFeedback : cur.feynmanFeedback,
    body.feynmanPassed !== undefined ? (body.feynmanPassed ? 1 : 0) : cur.feynmanPassed ? 1 : 0,
    body.nextReviewAt !== undefined ? body.nextReviewAt : cur.nextReviewAt,
    now,
    nodeId,
  );

  touchTree(db, cur.treeId);
  const updated = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as Record<
    string,
    unknown
  >;
  return c.json(mapNodeRow(updated));
});

treesRoutes.post('/nodes/:nodeId/tasks/:taskId/to-leaf', async (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const taskId = c.req.param('taskId');
  const existing = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return c.json({ error: '找不到所属节点' }, 404);

  const cur = mapNodeRow(existing);
  const task = cur.tasks.find((t) => t.id === taskId);
  if (!task) return c.json({ error: '找不到该微任务' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    title?: string;
    reflection?: string;
  };
  const reflection = (body.reflection ?? task.reflection ?? '').trim();
  const leafTitle = (body.title?.trim() || task.text).slice(0, 60);
  const leafId = newId('node_leaf');
  const now = nowIso();

  const maxRow = db
    .prepare(`SELECT COALESCE(MAX(sort_order), 0) as m FROM nodes WHERE tree_id = ? AND node_type = 'leaf'`)
    .get(cur.treeId) as { m: number };

  db.prepare(
    `INSERT INTO nodes (
      id, tree_id, parent_id, node_type, title, summary, example,
      mastery, sort_order, this_week_focus, created_at, updated_at
    ) VALUES (?, ?, ?, 'leaf', ?, ?, ?, 'solid', ?, 1, ?, ?)`,
  ).run(
    leafId,
    cur.treeId,
    cur.id,
    leafTitle,
    reflection || `完成分枝「${cur.title}」微任务后的实操沉淀`,
    `来自微任务：${task.text}`,
    Number(maxRow.m) + 1,
    now,
    now,
  );

  const nextTasks = cur.tasks.map((t) =>
    t.id === taskId ? { ...t, done: true, reflection, convertedLeafId: leafId } : t,
  );
  db.prepare('UPDATE nodes SET tasks_json = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(nextTasks),
    now,
    cur.id,
  );

  touchTree(db, cur.treeId);
  return c.json({ leafId, detail: loadTreeDetail(db, cur.treeId) }, 201);
});

treesRoutes.delete('/nodes/:nodeId', (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const existing = db.prepare('SELECT tree_id FROM nodes WHERE id = ?').get(nodeId) as
    | { tree_id: string }
    | undefined;
  if (!existing) return c.json({ error: '找不到该节点' }, 404);
  db.prepare('DELETE FROM nodes WHERE id = ?').run(nodeId);
  touchTree(db, existing.tree_id);
  return c.json({ ok: true });
});

treesRoutes.post('/nodes/:nodeId/review-done', (c) => {
  const { db } = getDb();
  const nodeId = c.req.param('nodeId');
  const existing = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return c.json({ error: '找不到该节点' }, 404);
  const cur = mapNodeRow(existing);
  const nextCount = cur.reviewCount + 1;
  const SR_DAYS = [3, 10, 30, 60];
  const days = SR_DAYS[Math.min(nextCount - 1, SR_DAYS.length - 1)];
  const nextReviewAt = new Date(Date.now() + days * 86400_000).toISOString();
  const now = nowIso();

  db.prepare(
    `UPDATE nodes SET review_count = ?, next_review_at = ?, updated_at = ? WHERE id = ?`,
  ).run(nextCount, nextReviewAt, now, nodeId);
  touchTree(db, cur.treeId);
  const updated = db.prepare('SELECT * FROM nodes WHERE id = ?').get(nodeId) as Record<
    string,
    unknown
  >;
  return c.json({ intervalDays: days, node: mapNodeRow(updated) });
});

treesRoutes.post('/trees/:id/warmup-done', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json().catch(() => ({}))) as { reviewedNodeIds?: string[] };
  const SR_DAYS = [3, 10, 30, 60];
  const now = nowIso();

  for (const nodeId of body.reviewedNodeIds ?? []) {
    const row = db
      .prepare('SELECT * FROM nodes WHERE id = ? AND tree_id = ?')
      .get(nodeId, treeId) as Record<string, unknown> | undefined;
    if (!row) continue;
    const node = mapNodeRow(row);
    const nextCount = node.reviewCount + 1;
    const days = SR_DAYS[Math.min(nextCount - 1, SR_DAYS.length - 1)];
    const nextReviewAt = new Date(Date.now() + days * 86400_000).toISOString();
    db.prepare(
      `UPDATE nodes SET review_count = ?, next_review_at = ?, updated_at = ? WHERE id = ?`,
    ).run(nextCount, nextReviewAt, now, nodeId);
  }

  touchTree(db, treeId);
  return c.json(loadTreeDetail(db, treeId));
});

treesRoutes.post('/trees/import-seed', async (c) => {
  const { db } = getDb();
  const body = (await c.req.json()) as {
    title?: string;
    topic?: string;
    rootGoalHint?: string;
    trunks?: Array<{ title: string; summary?: string; example?: string }>;
    branches?: Array<{ title: string; summary?: string; parentTitle?: string }>;
    books?: Array<{ title: string; summary?: string }>;
  };

  const topic = (body.topic ?? body.title ?? '').trim();
  if (!topic) return c.json({ error: '无效的树种文件：缺少主题字段' }, 400);

  const treeId = newId('tree');
  const now = nowIso();
  const title = (body.title ?? topic).trim();
  const states: StageStates = {
    ...DEFAULT_STAGE_STATES,
    roots: 'in_progress',
    trunk: (body.trunks?.length ?? 0) > 0 ? 'in_progress' : 'todo',
    branches: (body.branches?.length ?? 0) > 0 ? 'in_progress' : 'todo',
    sun: (body.books?.length ?? 0) > 0 ? 'verified' : 'todo',
  };

  db.prepare(
    `INSERT INTO trees (
      id, title, topic, root_goal, root_deadline, root_project,
      root_stuck_points_json, root_stuck_done_json, artifact_draft,
      current_stage, stage_states_json, cycle_count, created_at, updated_at, last_active_at
    ) VALUES (?, ?, ?, '', '', '', '[]', '[]', '', 'roots', ?, 1, ?, ?, ?)`,
  ).run(treeId, `${title}（树种导入）`, topic, JSON.stringify(states), now, now, now);

  const insertNode = db.prepare(
    `INSERT INTO nodes (
      id, tree_id, parent_id, node_type, title, summary, example,
      mastery, sort_order, this_week_focus, tasks_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'none', ?, 0, '[]', ?, ?)`,
  );

  const trunkIdByTitle = new Map<string, string>();
  (body.trunks ?? []).slice(0, 8).forEach((t, idx) => {
    if (!t.title?.trim()) return;
    const id = newId('node_trunk');
    trunkIdByTitle.set(normalizeTitle(t.title), id);
    insertNode.run(
      id,
      treeId,
      null,
      'trunk',
      t.title.trim(),
      (t.summary ?? '').trim(),
      (t.example ?? '').trim(),
      idx + 1,
      now,
      now,
    );
  });

  (body.branches ?? []).slice(0, 12).forEach((b, idx) => {
    if (!b.title?.trim()) return;
    const parentId = b.parentTitle ? trunkIdByTitle.get(normalizeTitle(b.parentTitle)) ?? null : null;
    insertNode.run(
      newId('node_branch'),
      treeId,
      parentId,
      'branch',
      b.title.trim(),
      (b.summary ?? '').trim(),
      '',
      idx + 1,
      now,
      now,
    );
  });

  (body.books ?? []).slice(0, 10).forEach((bk, idx) => {
    if (!bk.title?.trim()) return;
    insertNode.run(
      newId('node_sun_book'),
      treeId,
      null,
      'sun_book',
      bk.title.trim(),
      (bk.summary ?? '').trim(),
      '',
      idx + 1,
      now,
      now,
    );
  });

  return c.json(loadTreeDetail(db, treeId), 201);
});

treesRoutes.post('/trees/:id/nodes/reorder', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const body = (await c.req.json()) as { orderedIds: string[] };
  if (!Array.isArray(body.orderedIds)) {
    return c.json({ error: 'orderedIds 必须为数组' }, 400);
  }
  const stmt = db.prepare('UPDATE nodes SET sort_order = ? WHERE id = ? AND tree_id = ?');
  body.orderedIds.forEach((nodeId, idx) => {
    stmt.run(idx + 1, nodeId, treeId);
  });
  touchTree(db, treeId);
  return c.json(loadTreeDetail(db, treeId));
});

function applySingleAction(
  db: DatabaseSync,
  treeId: string,
  act: TreeActionSuggestion,
): { merged: boolean } {
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return { merged: false };
  const payload = act.payload ?? {};
  const now = nowIso();

  const findParentByTitle = (titleRaw: unknown, allowedTypes: NodeType[] = ['trunk', 'branch']): string | null => {
    if (typeof titleRaw !== 'string' || !titleRaw.trim()) return null;
    const needle = normalizeTitle(titleRaw);
    const candidates = detail.nodes.filter((n) => allowedTypes.includes(n.nodeType));
    const exact = candidates.find((n) => normalizeTitle(n.title) === needle);
    if (exact) return exact.id;
    const fuzzy = candidates.find((n) => {
      const nt = normalizeTitle(n.title);
      return nt && needle && (nt.includes(needle) || needle.includes(nt));
    });
    return fuzzy ? fuzzy.id : null;
  };

  const inferTrunkParent = (text: string): string | null => {
    const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
    if (trunks.length === 0) return null;
    const clean = normalizeTitle(text);
    for (const t of trunks) {
      const tt = normalizeTitle(t.title);
      if (tt.length >= 2 && clean.includes(tt)) return t.id;
    }
    return null;
  };

  const parseTasksInput = (rawTasks: unknown, fallbackTask?: string): NodeTask[] => {
    const list: string[] = [];
    if (Array.isArray(rawTasks)) {
      for (const item of rawTasks) {
        const s = String(item).trim();
        if (s) list.push(s);
      }
    } else if (typeof rawTasks === 'string' && rawTasks.trim()) {
      list.push(rawTasks.trim());
    }
    if (list.length === 0 && fallbackTask && fallbackTask.trim()) {
      list.push(fallbackTask.trim());
    }
    return list.map((text) => ({ id: newId('tsk'), text, done: false }));
  };

  let merged = false;

  switch (act.kind) {
    case 'update_root': {
      const nextStates: StageStates = {
        ...detail.tree.stageStates,
        roots: 'verified',
      };
      const stuck = Array.isArray(payload.rootStuckPoints)
        ? payload.rootStuckPoints.map(String).filter(Boolean)
        : detail.tree.rootStuckPoints;
      const doneFlags = stuck.map((_, i) => Boolean(detail.tree.rootStuckDone[i]));
      db.prepare(
        `UPDATE trees SET root_goal = ?, root_deadline = ?, root_project = ?, root_stuck_points_json = ?, root_stuck_done_json = ?, stage_states_json = ?, updated_at = ?, last_active_at = ? WHERE id = ?`,
      ).run(
        typeof payload.rootGoal === 'string' && payload.rootGoal.trim()
          ? payload.rootGoal.trim()
          : detail.tree.rootGoal,
        typeof payload.rootDeadline === 'string' && payload.rootDeadline.trim()
          ? payload.rootDeadline.trim()
          : detail.tree.rootDeadline,
        typeof payload.rootProject === 'string' && payload.rootProject.trim()
          ? payload.rootProject.trim()
          : detail.tree.rootProject,
        JSON.stringify(stuck),
        JSON.stringify(doneFlags),
        JSON.stringify(nextStates),
        now,
        now,
        treeId,
      );
      break;
    }

    case 'add_soil': {
      db.prepare(
        `INSERT INTO soil_sparks (id, tree_id, topic, summary, surprising_fact, connection_note, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'saved', ?)`,
      ).run(
        newId('soil'),
        treeId,
        String(payload.topic ?? payload.title ?? '跨界发现').trim(),
        String(payload.summary ?? '').trim(),
        String(payload.surprisingFact ?? '').trim(),
        String(payload.connectionNote ?? '').trim(),
        now,
      );
      break;
    }

    case 'add_task': {
      const targetId =
        (typeof payload.nodeId === 'string' && payload.nodeId) ||
        findParentByTitle(payload.nodeTitle ?? payload.title, ['branch', 'trunk']);
      const targetNode = targetId ? detail.nodes.find((n) => n.id === targetId) : detail.nodes.find((n) => n.nodeType === 'branch');
      if (targetNode) {
        const incoming = parseTasksInput(
          payload.tasks,
          typeof payload.task === 'string' ? payload.task : typeof payload.example === 'string' ? payload.example : undefined,
        );
        const existingNorm = new Set(targetNode.tasks.map((t) => normalizeTitle(t.text)));
        const deduped = incoming.filter((t) => !existingNorm.has(normalizeTitle(t.text)));
        const nextTasks = [...targetNode.tasks, ...deduped];
        db.prepare('UPDATE nodes SET tasks_json = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(nextTasks),
          now,
          targetNode.id,
        );
        merged = true;
      }
      break;
    }

    case 'add_trunk':
    case 'add_branch':
    case 'add_sun_book':
    case 'add_sun_expert':
    case 'add_leaf': {
      const typeMap: Record<string, NodeType> = {
        add_trunk: 'trunk',
        add_branch: 'branch',
        add_sun_book: 'sun_book',
        add_sun_expert: 'sun_expert',
        add_leaf: 'leaf',
      };
      const nodeType = typeMap[act.kind];
      const title = String(payload.title ?? '未命名节点').trim();
      const summary = String(payload.summary ?? '').trim();
      const example = String(payload.example ?? '').trim();

      let parentId: string | null =
        typeof payload.parentId === 'string' && payload.parentId
          ? payload.parentId
          : findParentByTitle(
              payload.parentTitle,
              nodeType === 'branch' ? ['trunk'] : ['trunk', 'branch'],
            );
      if (!parentId && nodeType === 'branch') {
        parentId = inferTrunkParent(`${title} ${summary} ${example}`);
      }

      // Smart dedup & merge: check if same nodeType + normalized title already exists!
      const normTitle = normalizeTitle(title);
      const existingSame = detail.nodes.find(
        (n) => n.nodeType === nodeType && normalizeTitle(n.title) === normTitle,
      );

      if (existingSame) {
        merged = true;
        const incomingTasks =
          nodeType === 'branch'
            ? parseTasksInput(payload.tasks, payload.microTask ? String(payload.microTask) : example && example !== existingSame.example ? example : undefined)
            : [];
        const existingTaskSet = new Set(existingSame.tasks.map((t) => normalizeTitle(t.text)));
        const mergedTasks = [
          ...existingSame.tasks,
          ...incomingTasks.filter((t) => !existingTaskSet.has(normalizeTitle(t.text))),
        ];
        const nextSummary =
          summary && summary !== existingSame.summary
            ? existingSame.summary
              ? `${existingSame.summary}\n${summary}`
              : summary
            : existingSame.summary;
        const nextExample =
          example && example !== existingSame.example
            ? existingSame.example
              ? `${existingSame.example}\n${example}`
              : example
            : existingSame.example;

        db.prepare(
          `UPDATE nodes SET
            summary = ?, example = ?, parent_id = ?, tasks_json = ?,
            this_week_focus = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          nextSummary,
          nextExample,
          parentId ?? existingSame.parentId,
          JSON.stringify(mergedTasks),
          payload.thisWeekFocus ? 1 : existingSame.thisWeekFocus ? 1 : 0,
          now,
          existingSame.id,
        );
      } else {
        const maxRow = db
          .prepare(
            'SELECT COALESCE(MAX(sort_order), 0) as m FROM nodes WHERE tree_id = ? AND node_type = ?',
          )
          .get(treeId, nodeType) as { m: number };
        const masteryRaw = String(payload.mastery ?? 'none');
        const mastery: MasteryLevel =
          masteryRaw === 'solid' || masteryRaw === 'partial' ? masteryRaw : 'none';
        const initialTasks =
          nodeType === 'branch'
            ? parseTasksInput(payload.tasks, typeof payload.microTask === 'string' ? payload.microTask : undefined)
            : [];

        db.prepare(
          `INSERT INTO nodes (
            id, tree_id, parent_id, node_type, title, summary, example,
            mastery, sort_order, this_week_focus, tasks_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          newId(`node_${nodeType}`),
          treeId,
          parentId,
          nodeType,
          title,
          summary,
          example,
          mastery,
          Number(maxRow.m) + 1,
          payload.thisWeekFocus ? 1 : 0,
          JSON.stringify(initialTasks),
          now,
          now,
        );
      }
      break;
    }

    case 'add_pruning': {
      const nodeId = findParentByTitle(payload.parentTitle);
      db.prepare(
        `INSERT INTO pruning_records (
          id, tree_id, node_id, source, before_text, critique_raw,
          weakness_summary, verify_method, after_text, resolved, created_at
        ) VALUES (?, ?, ?, 'ai_redteam', ?, ?, ?, ?, '', 0, ?)`,
      ).run(
        newId('prune'),
        treeId,
        nodeId,
        String(payload.beforeText ?? '').trim(),
        String(payload.critiqueRaw ?? payload.weaknessSummary ?? '').trim(),
        String(payload.weaknessSummary ?? '待修剪认知弱点').trim(),
        String(payload.verifyMethod ?? '').trim(),
        now,
      );
      break;
    }
  }

  return { merged };
}

treesRoutes.post('/trees/:id/apply-action', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json()) as {
    messageId?: string;
    actionId?: string;
    action: TreeActionSuggestion;
  };
  const act = body.action;
  if (!act || !act.kind) return c.json({ error: '无效的沉淀动作' }, 400);

  applySingleAction(db, treeId, act);

  if (body.messageId && body.actionId) {
    const msgRow = db
      .prepare('SELECT actions_json FROM chat_messages WHERE id = ? AND tree_id = ?')
      .get(body.messageId, treeId) as { actions_json: string } | undefined;
    if (msgRow) {
      try {
        const list = JSON.parse(msgRow.actions_json) as TreeActionSuggestion[];
        const updatedList = list.map((item) =>
          item.id === body.actionId ? { ...item, applied: true } : item,
        );
        db.prepare('UPDATE chat_messages SET actions_json = ? WHERE id = ?').run(
          JSON.stringify(updatedList),
          body.messageId,
        );
      } catch {
        // ignore
      }
    }
  }

  touchTree(db, treeId);
  return c.json(loadTreeDetail(db, treeId));
});

treesRoutes.post('/trees/:id/apply-actions-batch', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const exists = db.prepare('SELECT id FROM trees WHERE id = ?').get(treeId);
  if (!exists) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json()) as {
    messageId: string;
  };
  const msgRow = db
    .prepare('SELECT actions_json FROM chat_messages WHERE id = ? AND tree_id = ?')
    .get(body.messageId, treeId) as { actions_json: string } | undefined;
  if (!msgRow) return c.json({ error: '找不到该对话消息' }, 404);

  const list = JSON.parse(msgRow.actions_json) as TreeActionSuggestion[];
  let appliedCount = 0;
  let mergedCount = 0;
  const updatedList = list.map((act) => {
    if (act.applied) return act;
    const res = applySingleAction(db, treeId, act);
    appliedCount++;
    if (res.merged) mergedCount++;
    return { ...act, applied: true };
  });

  db.prepare('UPDATE chat_messages SET actions_json = ? WHERE id = ?').run(
    JSON.stringify(updatedList),
    body.messageId,
  );
  touchTree(db, treeId);

  return c.json({
    appliedCount,
    mergedCount,
    detail: loadTreeDetail(db, treeId),
  });
});

function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) {
    return true;
  }
  return false;
}

export async function fetchCleanUrlText(rawUrl: string): Promise<{
  title: string;
  text: string;
  url: string;
}> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('请输入合法的 http/https 网址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http 或 https 协议');
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new Error('出于安全考虑，不允许抓取本地或内网地址');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(parsed.toString(), {
      signal: controller.signal,
      headers: {
        'User-Agent': 'KnowledgeTree/1.2 (+local-reader)',
        Accept: 'text/html,text/plain,text/markdown;q=0.9,*/*;q=0.5',
      },
    });
    if (!res.ok) {
      throw new Error(`网页返回状态码 ${res.status}`);
    }
    const html = await res.text();
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : parsed.hostname;
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<(?:br|p|div|li|h[1-6]|tr)[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, 16_000);

    return { title, text, url: parsed.toString() };
  } finally {
    clearTimeout(timer);
  }
}

treesRoutes.post('/fetch-url', async (c) => {
  const body = (await c.req.json()) as { url?: string };
  try {
    const res = await fetchCleanUrlText(body.url ?? '');
    return c.json(res);
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : String(err) },
      400,
    );
  }
});

treesRoutes.post('/trees/:id/organize/preview', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);

  const trunks = detail.nodes.filter((n) => n.nodeType === 'trunk');
  const branches = detail.nodes.filter((n) => n.nodeType === 'branch');
  const leaves = detail.nodes.filter((n) => n.nodeType === 'leaf');

  // 1. Detect duplicate nodes (same nodeType + normalized title)
  const duplicates: OrganizeProposal['duplicates'] = [];
  const dropSet = new Set<string>();
  const childCountMap = new Map<string, number>();
  detail.nodes.forEach((n) => {
    if (n.parentId) childCountMap.set(n.parentId, (childCountMap.get(n.parentId) ?? 0) + 1);
  });

  const groups = new Map<string, TreeNode[]>();
  for (const n of detail.nodes) {
    const key = `${n.nodeType}::${normalizeTitle(n.title)}`;
    const arr = groups.get(key) ?? [];
    arr.push(n);
    groups.set(key, arr);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Keep the richest node (most children + tasks + summary length)
    const sorted = [...group].sort((a, b) => {
      const scoreA =
        (childCountMap.get(a.id) ?? 0) * 10 + a.tasks.length * 5 + a.summary.length + (a.feynmanPassed ? 20 : 0);
      const scoreB =
        (childCountMap.get(b.id) ?? 0) * 10 + b.tasks.length * 5 + b.summary.length + (b.feynmanPassed ? 20 : 0);
      return scoreB - scoreA;
    });
    const keep = sorted[0];
    for (const drop of sorted.slice(1)) {
      dropSet.add(drop.id);
      duplicates.push({
        nodeType: drop.nodeType,
        title: drop.title,
        keepId: keep.id,
        dropId: drop.id,
        reason: `与已有节点同名，将把其微任务、叶子和笔记无损合并到主节点后再移除冗余副本`,
      });
    }
  }

  // 2. Find unlinked branches & floating leaves (excluding duplicates to be dropped)
  const unlinkedBranches = branches.filter((b) => !b.parentId && !dropSet.has(b.id));
  const floatingLeaves = leaves.filter((l) => !l.parentId && !dropSet.has(l.id));
  const relinks: OrganizeProposal['relinks'] = [];
  let usedAI = false;

  const validTrunks = trunks.filter((t) => !dropSet.has(t.id));
  const validParentsForLeaves = [...validTrunks, ...branches.filter((b) => !dropSet.has(b.id))];
  const nodeMap = new Map(detail.nodes.map((n) => [n.id, n]));

  if ((unlinkedBranches.length > 0 && validTrunks.length > 0) || (floatingLeaves.length > 0 && validParentsForLeaves.length > 0)) {
    const settings = getRawSettings(db);
    if (isAIConfigured(settings)) {
      try {
        const raw = await completeOnce({
          settings,
          systemPrompt: `你是《知树》语义结构整理师。请为悬空的分枝选择最契合的父「树干」，为浮叶选择最契合的父「树干或分枝」。
严格输出合法 JSON：
{
  "relinks": [
    { "nodeId": "待挂靠节点id", "parentId": "推荐父节点id", "reason": "15-35字归属理由" }
  ]
}`,
          userPrompt: `树干列表：
${validTrunks.map((t) => `- [${t.id}] ${t.title}：${t.summary}`).join('\n') || '无'}

分枝列表：
${branches.filter((b) => !dropSet.has(b.id)).map((b) => `- [${b.id}] ${b.title}：${b.summary}`).join('\n') || '无'}

待归属的悬空分枝（父节点必须从树干列表选）：
${unlinkedBranches.map((b) => `- [${b.id}] ${b.title}：${b.summary}`).join('\n') || '无'}

待归属的浮叶（父节点可从树干或分枝选）：
${floatingLeaves.map((l) => `- [${l.id}] ${l.title}：${l.summary}`).join('\n') || '无'}`,
        });
        const parsed = extractJsonObject<{
          relinks?: Array<{ nodeId?: string; parentId?: string; reason?: string }>;
        }>(raw);
        for (const r of parsed?.relinks ?? []) {
          const child = r.nodeId ? nodeMap.get(r.nodeId) : undefined;
          const parent = r.parentId ? nodeMap.get(r.parentId) : undefined;
          if (!child || !parent || child.id === parent.id || dropSet.has(parent.id)) continue;
          if (child.nodeType === 'branch' && parent.nodeType !== 'trunk') continue;
          relinks.push({
            nodeId: child.id,
            nodeType: child.nodeType,
            nodeTitle: child.title,
            suggestedParentId: parent.id,
            suggestedParentTitle: parent.title,
            reason: (r.reason ?? '语义强相关').trim(),
          });
        }
        usedAI = true;
      } catch {
        // fallback below
      }
    }

    // Deterministic keyword/bigram overlap fallback for anything still unlinked
    const linkedIds = new Set(relinks.map((r) => r.nodeId));
    const bestMatch = (child: TreeNode, pool: TreeNode[]): TreeNode | null => {
      if (pool.length === 0) return null;
      const text = normalizeTitle(`${child.title}${child.summary}${child.example}`);
      let best = pool[0];
      let bestScore = -1;
      for (const cand of pool) {
        const ref = normalizeTitle(`${cand.title}${cand.summary}`);
        let score = 0;
        for (let i = 0; i < ref.length - 1; i++) {
          if (text.includes(ref.slice(i, i + 2))) score++;
        }
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      return best;
    };

    for (const b of unlinkedBranches) {
      if (linkedIds.has(b.id)) continue;
      const match = bestMatch(b, validTrunks);
      if (match) {
        relinks.push({
          nodeId: b.id,
          nodeType: 'branch',
          nodeTitle: b.title,
          suggestedParentId: match.id,
          suggestedParentTitle: match.title,
          reason: '按核心概念语义匹配归属到该树干',
        });
      }
    }
    for (const l of floatingLeaves) {
      if (linkedIds.has(l.id)) continue;
      const match = bestMatch(l, validParentsForLeaves);
      if (match) {
        relinks.push({
          nodeId: l.id,
          nodeType: 'leaf',
          nodeTitle: l.title,
          suggestedParentId: match.id,
          suggestedParentTitle: match.title,
          reason: '按细节相关性挂载到该节点',
        });
      }
    }
  }

  const proposal: OrganizeProposal = { duplicates, relinks, usedAI };
  return c.json(proposal);
});

treesRoutes.post('/trees/:id/organize/apply', async (c) => {
  const { db } = getDb();
  const treeId = c.req.param('id');
  const detail = loadTreeDetail(db, treeId);
  if (!detail) return c.json({ error: '找不到该知识树' }, 404);

  const body = (await c.req.json()) as {
    merges?: Array<{ keepId: string; dropId: string }>;
    relinks?: Array<{ nodeId: string; parentId: string }>;
  };

  const now = nowIso();
  let mergedCount = 0;
  let relinkedCount = 0;

  for (const m of body.merges ?? []) {
    const keepRow = db
      .prepare('SELECT * FROM nodes WHERE id = ? AND tree_id = ?')
      .get(m.keepId, treeId) as Record<string, unknown> | undefined;
    const dropRow = db
      .prepare('SELECT * FROM nodes WHERE id = ? AND tree_id = ?')
      .get(m.dropId, treeId) as Record<string, unknown> | undefined;
    if (!keepRow || !dropRow || m.keepId === m.dropId) continue;

    const keep = mapNodeRow(keepRow);
    const drop = mapNodeRow(dropRow);

    // Re-point children, pruning records, and focused chat messages before deleting duplicate
    db.prepare('UPDATE nodes SET parent_id = ? WHERE parent_id = ? AND tree_id = ?').run(
      keep.id,
      drop.id,
      treeId,
    );
    db.prepare('UPDATE pruning_records SET node_id = ? WHERE node_id = ? AND tree_id = ?').run(
      keep.id,
      drop.id,
      treeId,
    );
    db.prepare('UPDATE chat_messages SET node_id = ? WHERE node_id = ? AND tree_id = ?').run(
      keep.id,
      drop.id,
      treeId,
    );

    // Merge tasks and non-empty notes
    const seenTasks = new Set(keep.tasks.map((t) => normalizeTitle(t.text)));
    const mergedTasks = [
      ...keep.tasks,
      ...drop.tasks.filter((t) => !seenTasks.has(normalizeTitle(t.text))),
    ];
    const nextSummary =
      drop.summary && !keep.summary.includes(drop.summary)
        ? keep.summary
          ? `${keep.summary}\n${drop.summary}`
          : drop.summary
        : keep.summary;

    db.prepare('UPDATE nodes SET summary = ?, tasks_json = ?, updated_at = ? WHERE id = ?').run(
      nextSummary,
      JSON.stringify(mergedTasks),
      now,
      keep.id,
    );
    db.prepare('DELETE FROM nodes WHERE id = ?').run(drop.id);
    mergedCount++;
  }

  for (const r of body.relinks ?? []) {
    if (!r.nodeId || !r.parentId || r.nodeId === r.parentId) continue;
    const res = db
      .prepare('UPDATE nodes SET parent_id = ?, updated_at = ? WHERE id = ? AND tree_id = ?')
      .run(r.parentId, now, r.nodeId, treeId);
    if (res.changes > 0) relinkedCount++;
  }

  touchTree(db, treeId);
  return c.json({ mergedCount, relinkedCount, detail: loadTreeDetail(db, treeId) });
});
